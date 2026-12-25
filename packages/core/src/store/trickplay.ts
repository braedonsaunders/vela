// The playing session's scrub thumbnails: its sprite sheets read on demand, as the viewer scrubs,
// and held as image URIs for the renderer. A few sheets are kept (of small ones, as many as hold
// about a hundred thumbnails); a new session or source generation drops them all, and a sheet the
// server has republished (a new offer revision) or that has aged is read again with its ETag while
// the copy held stays on screen. A sheet the server lacks or a failed read is asked again only later.
// Drawing has nothing made: the server is asked for new thumbnails (`ask`) only where the viewer
// rests on a place that has none of its own, and no more often than it can help.
import type * as V from '../wire';
import type { TrickplaySheet } from '../adapter/capabilities';
import { cellOfSlot, drawnSlots, realSlots, sameTrickplay, sheetURI, trickplaySlot, type RealSlots, type TrickplayFrame } from '../protocol/trickplay';

/** Sheets held at once (one of a hundred thumbnails is about 3200 by 1800 pixels). */
const KEEP = 4;
/** Thumbnails held at once when sheets are small (a server that sends one image per sheet). */
const KEEP_THUMBNAILS = 120;
/** A missing sheet or failed read is asked again after this long, and so are a sheet's missing thumbnails. */
const RETRY_MS = 15_000;
/** Between any two requests to have thumbnails made, whatever sheet. */
const ASK_MS = 5000;
/** A place that was asked for this often and still has none gets none. */
const MAX_ASKS = 3;
/** A held sheet is revalidated when used after this long: frames can arrive under one revision. */
const STALE_MS = 60_000;

/** Reads sheet `index` of the offer; `etag` revalidates the copy held. `made`: only what the server
 * has already, so that it asks the title's source for nothing. Else `slot` is the one to make first. */
export type SheetRead = (index: number, etag: string | undefined, signal: AbortSignal, made: boolean, slot?: number) => Promise<TrickplaySheet | null>;

/** A place's own thumbnail: its sheet, the frame if the copy held has it, and whether that sheet is being read. */
export interface OwnThumbnail {
  sheet: number;
  frame: TrickplayFrame | null;
  reading: boolean;
}

interface Sheet {
  /** The offer revision this sheet was (or is being) read for. */
  revision: number;
  /** The slots that are real in the copy held: those of the offer it was read for. */
  real: RealSlots | null;
  uri: string | null;
  etag?: string;
  loading: boolean;
  /** The last read brought nothing. */
  failed: boolean;
  /** When the last read finished, successfully or not; null before the first. */
  readAt: number | null;
  usedAt: number;
}

export class TrickplayCache {
  private owner = '';
  /** The newest offer, and the slots it has a real frame for. */
  private offer: V.TrickplayMetadata | undefined;
  private real: RealSlots | null = null;
  private keep = KEEP;
  private sheets = new Map<number, Sheet>();
  /** When a sheet's missing thumbnails were last asked for. */
  private asked = new Map<number, number>();
  /** How often each slot was asked for. */
  private asks = new Map<number, number>();
  /** When any were last asked for, of whatever title. */
  private askedAt = Number.NEGATIVE_INFINITY;
  private abort = new AbortController();
  private listeners = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Called whenever a sheet arrives, so a renderer asks for its frame again. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The thumbnail for title time `seconds` of a session's offer: its own, else the nearest one shortly
   * before it, of those that a copy held is sure to have. The nearest one's sheet is read when it is
   * missing or old (subscribers hear when it lands), so an earlier one may show meanwhile.
   */
  frame(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata, seconds: number, read: SheetRead): TrickplayFrame | null {
    const real = this.enter(sessionId, sourceGeneration, offer);
    const slots = real ? drawnSlots(offer, real, seconds) : [];
    if (slots.length) this.want(cellOfSlot(offer, slots[0]!).sheet, offer, read);
    for (const slot of slots) {
      const frame = this.held(offer, slot, offer.slots !== undefined);
      if (frame) return frame;
    }
    return null;
  }

  /** The thumbnail of the very place of `seconds`, or null where the offer has none. Without `read`
   * only a look at what is held. */
  exact(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata, seconds: number, read: SheetRead | null): OwnThumbnail | null {
    const real = this.enter(sessionId, sourceGeneration, offer);
    const slot = trickplaySlot(offer, seconds);
    if (slot === null || !real?.(slot)) return null;
    const { sheet } = cellOfSlot(offer, slot);
    if (read) this.want(sheet, offer, read);
    return { sheet, frame: this.held(offer, slot, true), reading: !!this.sheets.get(sheet)?.loading };
  }

  /** The viewer rests at `seconds`: where the offer has no frame of that very place, have the server
   * make those of the sheet, also when an earlier one shows meanwhile. The server may have given the
   * sheet up. The milliseconds to wait when it is too early for that, else 0. */
  ask(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata, seconds: number, read: SheetRead): number {
    const real = this.enter(sessionId, sourceGeneration, offer);
    const slot = trickplaySlot(offer, seconds);
    if (!offer.onDemand || !real || slot === null || real(slot)) return 0;
    const asks = this.asks.get(slot) ?? 0;
    if (asks >= MAX_ASKS) return 0;
    const index = cellOfSlot(offer, slot).sheet;
    const now = this.now();
    const from = Math.max(this.askedAt + ASK_MS, (this.asked.get(index) ?? Number.NEGATIVE_INFINITY) + RETRY_MS);
    if (now < from) return from - now;
    this.askedAt = now;
    this.asked.set(index, now);
    this.asks.set(slot, asks + 1);
    // The answer has none of them yet. The next offer announces them, and `frame` reads them then.
    void read(index, this.sheets.get(index)?.etag, this.abort.signal, false, slot).catch(() => undefined);
    return 0;
  }

  /** Takes the offer in, and forgets the sheets of another source. The slots it has a real frame for. */
  private enter(sessionId: string, sourceGeneration: number, offer: V.TrickplayMetadata): RealSlots | null {
    const owner = `${sessionId}\n${sourceGeneration}\n${offer.width}x${offer.height}/${offer.cols}x${offer.rows}/${offer.intervalMs}`;
    if (owner !== this.owner) {
      this.reset(owner);
      this.keep = Math.max(KEEP, Math.floor(KEEP_THUMBNAILS / Math.max(1, offer.cols * offer.rows)));
    }
    if (offer !== this.offer) {
      if (!sameTrickplay(offer, this.offer)) this.real = realSlots(offer);
      this.offer = offer;
    }
    return this.real;
  }

  /** Reads a sheet that is missing, old, or of an earlier offer. */
  private want(index: number, offer: V.TrickplayMetadata, read: SheetRead): void {
    const now = this.now();
    let sheet = this.sheets.get(index);
    if (!sheet) {
      sheet = { revision: offer.revision, real: null, uri: null, loading: false, failed: false, readAt: null, usedAt: now };
      this.sheets.set(index, sheet);
    }
    sheet.usedAt = now;
    const age = sheet.readAt === null ? Number.POSITIVE_INFINITY : now - sheet.readAt;
    const due = sheet.revision !== offer.revision || age >= (sheet.failed ? RETRY_MS : STALE_MS);
    if (due && !sheet.loading) this.load(index, sheet, offer, read);
  }

  /** The frame of `slot` from the copy held. One made since that was read is a stand-in in it: with
   * `certain` it does not count. */
  private held(offer: V.TrickplayMetadata, slot: number, certain: boolean): TrickplayFrame | null {
    const cell = cellOfSlot(offer, slot);
    const sheet = this.sheets.get(cell.sheet);
    if (!sheet?.uri || (certain && !sheet.real?.(slot))) return null;
    sheet.usedAt = this.now();
    return { ...cell, uri: sheet.uri, columns: offer.cols, rows: offer.rows, width: offer.width, height: offer.height };
  }

  /** Forget every sheet and stop reads in flight (the session ended or changed). */
  clear(): void {
    this.reset('');
  }

  private reset(owner: string): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.owner = owner;
    this.offer = undefined;
    this.sheets.clear();
    this.asked.clear();
    this.asks.clear();
  }

  private load(index: number, sheet: Sheet, offer: V.TrickplayMetadata, read: SheetRead): void {
    const owner = this.owner;
    const { signal } = this.abort;
    const { real } = this;
    sheet.loading = true;
    sheet.revision = offer.revision;
    const settle = (change: () => void) => {
      if (this.owner !== owner || signal.aborted || this.sheets.get(index) !== sheet) return;
      sheet.loading = false;
      sheet.readAt = this.now();
      sheet.failed = true;
      change();
      this.trim();
      for (const listener of [...this.listeners]) listener();
    };
    read(index, sheet.uri ? sheet.etag : undefined, signal, offer.slots !== undefined).then(
      result => settle(() => {
        const uri = result === 'unchanged' ? sheet.uri : result && sheetURI(result.bytes, result.mimeType);
        if (!uri) return;
        sheet.uri = uri;
        sheet.real = real;
        sheet.failed = false;
        if (result === 'unchanged' || !result) return;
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
