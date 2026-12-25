// The playing session's scrub thumbnails: its sprite sheets read on demand, as the viewer scrubs,
// and held as image URIs for the renderer. A few sheets are kept (each covers a hundred
// thumbnails; of single-image sheets, about as many thumbnails); a new session or source
// generation drops them all, and a sheet the server has republished (a new offer revision) or that has aged is read again with its ETag while the copy
// held stays on screen. A sheet the server lacks or a failed read is asked again only later.
// Drawing has nothing made: the server is asked for new thumbnails (`ask`) only where the viewer
// rests and there is none.
import type * as V from '../wire';
import type { TrickplaySheet } from '../adapter/capabilities';
import { cellOfSlot, drawnSlot, sheetURI, trickplaySlot, type TrickplayFrame } from '../protocol/trickplay';

/** Sheets held at once (one of a hundred thumbnails is about 3200 by 1800 pixels). */
const KEEP = 4;
/** Thumbnails held at once when sheets are small (a server that sends one image per sheet). */
const KEEP_THUMBNAILS = 120;
/** A missing sheet or failed read is asked again after this long, and so are a sheet's missing thumbnails. */
const RETRY_MS = 15_000;
/** A held sheet is revalidated when used after this long: frames can arrive under one revision. */
const STALE_MS = 60_000;

/** Reads sheet `index` of the offer; `etag` revalidates the copy held. `made`: only what the server
 * has already, so that it asks the title's source for nothing. */
export type SheetRead = (index: number, etag: string | undefined, signal: AbortSignal, made: boolean) => Promise<TrickplaySheet | null>;

interface Sheet {
  /** The offer revision this sheet was (or is being) read for. */
  revision: number;
  /** The offer the copy held was read for: the slots it announced are real in it. */
  offer?: V.TrickplayMetadata;
  uri: string | null;
  etag?: string;
  loading: boolean;
  /** When the last read finished, successfully or not; null before the first. */
  readAt: number | null;
  usedAt: number;
}

export class TrickplayCache {
  private owner = '';
  private keep = KEEP;
  private sheets = new Map<number, Sheet>();
  /** When a sheet's missing thumbnails were last asked for. */
  private asked = new Map<number, number>();
  private abort = new AbortController();
  private listeners = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Called whenever a sheet arrives, so a renderer asks for its frame again. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The thumbnail for title time `seconds` of a session's offer, or null until its sheet is held
   * (the read starts here; subscribers hear when it lands) or where the offer has no frame.
   */
  frame(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata, seconds: number, read: SheetRead): TrickplayFrame | null {
    this.own(sessionId, sourceGeneration, offer);
    const slot = drawnSlot(offer, seconds);
    if (slot === null) return null;
    const index = cellOfSlot(offer, slot).sheet;
    const now = this.now();
    let sheet = this.sheets.get(index);
    if (!sheet) {
      sheet = { revision: offer.revision, uri: null, loading: false, readAt: null, usedAt: now };
      this.sheets.set(index, sheet);
    }
    sheet.usedAt = now;
    const age = sheet.readAt === null ? Number.POSITIVE_INFINITY : now - sheet.readAt;
    const due = sheet.revision !== offer.revision || age >= (sheet.uri ? STALE_MS : RETRY_MS);
    if (due && !sheet.loading) this.load(index, sheet, offer, read);
    if (!sheet.uri) return null;
    // A slot announced since the copy was read is a stand-in in it: until the new copy is here, an
    // earlier frame shows if one is near enough.
    const held = offer.slots === undefined || !sheet.offer ? slot : drawnSlot(sheet.offer, seconds);
    const cell = held === null ? null : cellOfSlot(offer, held);
    if (cell?.sheet !== index) return null;
    return { ...cell, uri: sheet.uri, columns: offer.cols, rows: offer.rows, width: offer.width, height: offer.height };
  }

  /** The viewer rests at `seconds`: where the offer has no frame, have the server make those of that sheet. */
  ask(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata, seconds: number, read: SheetRead): void {
    this.own(sessionId, sourceGeneration, offer);
    const slot = trickplaySlot(offer, seconds);
    if (!offer.onDemand || slot === null || drawnSlot(offer, seconds) !== null) return;
    const index = cellOfSlot(offer, slot).sheet;
    const now = this.now();
    if (now - (this.asked.get(index) ?? Number.NEGATIVE_INFINITY) < RETRY_MS) return;
    this.asked.set(index, now);
    // The answer has none of them yet. The next offer announces them, and `frame` reads them then.
    void read(index, this.sheets.get(index)?.etag, this.abort.signal, false).catch(() => undefined);
  }

  private own(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata): void {
    const owner = `${sessionId}\n${sourceGeneration}\n${offer.width}x${offer.height}/${offer.cols}x${offer.rows}/${offer.intervalMs}`;
    if (owner !== this.owner) {
      this.reset(owner);
      this.keep = Math.max(KEEP, Math.floor(KEEP_THUMBNAILS / Math.max(1, offer.cols * offer.rows)));
    }
  }

  /** Forget every sheet and stop reads in flight (the session ended or changed). */
  clear(): void {
    this.reset('');
  }

  private reset(owner: string): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.owner = owner;
    this.sheets.clear();
    this.asked.clear();
  }

  private load(index: number, sheet: Sheet, offer: V.TrickplayMetadata, read: SheetRead): void {
    const owner = this.owner;
    const { signal } = this.abort;
    sheet.loading = true;
    sheet.revision = offer.revision;
    const settle = (change: () => void) => {
      if (this.owner !== owner || signal.aborted || this.sheets.get(index) !== sheet) return;
      sheet.loading = false;
      sheet.readAt = this.now();
      change();
      this.trim();
      for (const listener of [...this.listeners]) listener();
    };
    read(index, sheet.uri ? sheet.etag : undefined, signal, offer.slots !== undefined).then(
      result => settle(() => {
        if (result === 'unchanged') sheet.offer = offer;
        if (result === 'unchanged' || result === null) return;
        const uri = sheetURI(result.bytes, result.mimeType);
        if (!uri) return;
        sheet.uri = uri;
        sheet.offer = offer;
        if (result.etag) sheet.etag = result.etag;
        else delete sheet.etag;
      }),
      () => settle(() => undefined),
    );
  }

  /** Keep the most recently used sheets. */
  private trim(): void {
    if (this.sheets.size <= this.keep) return;
    const oldest = [...this.sheets.entries()].filter(([, sheet]) => !sheet.loading).sort((a, b) => a[1].usedAt - b[1].usedAt);
    for (const [index] of oldest.slice(0, this.sheets.size - this.keep)) this.sheets.delete(index);
  }
}
