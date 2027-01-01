// Plugin screens and surfaces (docs/plugin-screens.md: Data, records and live updates): documents
// by href (revalidated when shown), pages by canonical key (one data read per param set, re-read by
// `deps`), the shared record pool, plugin actions with optimistic patches, and ONE /live/stream
// connection following the topics of the pages on show. Hosts open a page while they show it; a
// page released stays a little while (a param change seeds the next one from it, a quick re-show
// draws at once) and is then forgotten with the records nobody else reads.
import type * as V from '../wire';
import { hasPluginScreens, type PluginScreens } from '../adapter/capabilities';
import { VelaError } from '../adapter/errors';
import { localeContext, msg } from '../i18n';
import { backoffMs } from '../live/events';
import { eagerSources, isLazy, sourcesToReread } from '../screens/deps';
import { changedParams, cleanParams, pageKey, sameScreenPlugin, sameTarget, serverContext, type PageRequest, type ScreenTarget } from '../screens/keys';
import { linkHrefs, recordRefs, RecordStore, sameJSON, setPath } from '../screens/records';
import { LocalSources, type LocalServer, type LocalStores } from '../screens/local';
import { appendScreenSourcePage, screenPagingProblem, sourcePageCursor } from '../screens/paging';
import { sourceArgs, sourceDependencies, type LocalScope } from '../screens/local-records';
import { chooseTopics, connectionKey, emptyQuery, readScreenMessage, streamQuery, type ScreenStreamQuery } from '../screens/stream';
import type { ScreenPageState } from '../screens/types';
import type { Session } from './session';
import { failed, loading, message, previewExpired, ready, type Loadable, type StateBox } from './state';
import type { VelaState } from './index';

export type LiveStreamPhase = 'idle' | 'connecting' | 'open' | 'retrying';

export interface ScreensState {
  /** Documents by href, with the last known published version. */
  documents: Record<string, Loadable<V.ScreenDocument>>;
  /** Pages and surfaces by `pageKey`. */
  pages: Record<string, ScreenPageState>;
  /** Controls whose plugin action is in flight, by `busyKey(page, control)`. */
  busy: Record<string, true>;
  /** Alerts not yet dismissed, oldest first (toast surfaces draw them). */
  alerts: V.AlertFrame[];
  stream: LiveStreamPhase;
  /** Surface switches changed here (surface id → enabled), until bootstrap says the same. */
  settings: Record<string, boolean>;
  /** Ether Studio's live preview while this tab previews drafts: `expired` once Ether refuses the
   *  token ("Preview expired, reload from Studio"). */
  preview: { token: string; expired: boolean } | null;
}

export const initialScreens: ScreensState = { documents: {}, pages: {}, busy: {}, alerts: [], stream: 'idle', settings: {}, preview: null };
export const busyKey = (page: string, control: string) => `${page}#${control}`;

/** One client-only patch while a plugin action is in flight: a record's or a source's value at `path`. */
export interface OptimisticPatch { record?: string; source?: string; path: string; value: unknown }
/** `args` go to Ether as given: pass each in its declared type (a plugin action's `bool` must be
 * true/false, an `int` a number; Ether's built-ins also take "true"/"false"). */
export interface ScreenActionCall { name: string; args?: Record<string, V.ScreenActionArg>; optimistic?: OptimisticPatch; control?: string }
export interface PageHandle { key: string; release(): void }

/** A page released this recently and opened again is not read again (a remount, StrictMode). */
const RESHOW_GRACE_MS = 2000;
/** Pages released and kept for a quick return or a param change. */
const KEEP_HIDDEN = 6;
const SETTLE_MS = 120;
const MAX_ALERTS = 5;
const RECENT_ALERT_IDS = 50;
const MIN_REFRESH_S = 60;
const MAX_SOURCES = 16;
/** The open pages are read again for fresh topics at most this often after the stream ends or is refused. */
const RENEW_MIN_MS = 60_000;
/** A source whose error allows a retry is read again after these waits, then keeps its error. */
export const TIMEOUT_RETRY_MS = [1500, 3000, 6000];

interface Entry {
  request: Required<Pick<PageRequest, 'target' | 'href'>> & { params: Record<string, string>; context?: V.SurfaceContext };
  opened: number;
  /** Order of the last show and hide (a counter: two in one millisecond still order), and the
   *  time of the last hide (the re-show grace). */
  shownAt: number;
  hiddenOrder: number;
  hiddenAt: number;
  /** Per-source sequence of the latest read asking for it; `whole` for reads that named none. */
  seq: Map<string, number>;
  whole: number;
  /** Reject reads that started before a successful plugin mutation or a document replacement. */
  invalidatedAt?: number;
  stale?: 'answer' | 'refresh';
  refreshingAt?: number;
  /** Lazy sources asked for (they join refreshes). */
  lazy: Set<string>;
  /** Source revs as read or pushed: a frame for an older rev is dropped. */
  revs: Map<string, number>;
  /** Record keys the page's sources reach (through records too). */
  refs: Set<string>;
  timer?: ReturnType<typeof setInterval>;
  /** Timed-out sources being read again: attempts so far, and the pending timers. */
  timeouts: Map<string, number>;
  openingAttempts?: number;
  openingRetry?: ReturnType<typeof setTimeout>;
  openingRead?: AbortController;
  retryTimers: Set<ReturnType<typeof setTimeout>>;
  /** Live `vela.*` sources this page follows while shown (source name -> stop following). */
  live: Map<string, () => void>;
  /** `vela.*` sources waiting for the sources their `{src.…}` holes read, and the arguments each
   *  local source was last read with (a dependency's new value re-reads it only if they change). */
  waiting: Set<string>;
  argsRead: Map<string, string>;
  continuations?: Map<string, { first: unknown; seen: Set<string> }>;
  pinReads?: Set<string>;
}

/** A built-in page document's href: `vela:<experience>/<page>` (bundled, never fetched). */
export const isBuiltInHref = (href: string) => href.startsWith('vela:');

export class Screens {
  readonly records = new RecordStore();
  private readonly entries = new Map<string, Entry>();
  private readonly documentReads = new Map<string, { read: Promise<void>; signal?: AbortSignal }>();
  private openingActive = true;
  private seq = 0;
  private order = 0;
  private alertFollowers = 0;
  private readonly recentAlerts = new Set<string>();
  private controller: AbortController | undefined;
  private alertStream: AbortController | undefined;
  private connected = '';
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private renewedAt = 0;
  /** Set when Ether refused the stream with a plain 400: no reconnecting until a page opens. */
  private refused: string | undefined;
  private gcQueued = false;
  /** Vela's own sources and actions (`vela.*`), answered on the device. */
  private local: LocalSources | undefined;
  /** The bundled built-in documents, by `vela:` href. */
  private builtIns: ((href: string) => V.ScreenDocument | undefined) | undefined;

  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    /** The renderer this client draws: a document needing more is refused whole. */
    private readonly rendererVersion = Number.POSITIVE_INFINITY,
    /** Seam for tests: the reconnection delay after consecutive failures. */
    private readonly backoff: (failures: number) => number = backoffMs,
    /** Seam for tests: the waits before a timed-out source is read again. */
    private readonly timeoutRetryMs: readonly number[] = TIMEOUT_RETRY_MS,
  ) {
    session.onReset(() => this.reset());
  }

  // Vela's own pages

  /** Answer `vela.*` sources and actions through these stores (createVela attaches the app's). */
  attachLocal(stores: LocalStores, server: LocalServer): LocalSources {
    this.local = new LocalSources(stores, server, this.records, keys => this.localChanged(keys));
    return this.local;
  }

  /** The `vela.*` answerer, for the app's glue (the visualizer setting). */
  localSources(): LocalSources | undefined { return this.local; }

  /** The bundled built-in documents (`vela:<experience>/<page>`), looked up instead of fetched. */
  provideDocuments(lookup: ((href: string) => V.ScreenDocument | undefined) | undefined): void {
    this.builtIns = lookup;
    // A built-in page opened before the lookup arrived reads now.
    if (!lookup) return;
    for (const [key, entry] of this.entries) {
      if (!isBuiltInHref(entry.request.href) || this.box.get().screens.documents[entry.request.href]?.load === 'ready') continue;
      if (!this.builtIn(entry.request.href)) continue;
      this.setPage(key, page => ({ ...page, load: 'loading' }));
      void this.read(key);
      if (entry.opened) this.bindLive(key, entry);
    }
  }

  /** A built-in document into `documents` at once (it is bundled), or false when there is none. */
  private builtIn(href: string): boolean {
    if (!isBuiltInHref(href)) return false;
    if (this.box.get().screens.documents[href]?.load === 'ready') return true;
    const document = this.builtIns?.(href);
    const problem = document ? documentProblem(document, this.rendererVersion) : 'This page is not part of this app.';
    if (problem) {
      this.set('documents', documents => ({ ...documents, [href]: failed(new Error(problem)) }));
      return false;
    }
    this.set('documents', documents => ({ ...documents, [href]: ready(document!) }));
    return true;
  }

  // Availability

  available(): boolean {
    return this.session.hasServer() && hasPluginScreens(this.session.selected().adapter);
  }

  private async api(): Promise<PluginScreens> {
    const adapter = (await this.session.ready()).adapter;
    if (!hasPluginScreens(adapter)) throw new Error('Plugin screens are not offered by this server');
    return adapter;
  }

  private set<K extends keyof ScreensState>(key: K, change: (value: ScreensState[K]) => ScreensState[K]): void {
    this.box.update('screens', state => {
      const value = change(state[key]);
      return value === state[key] ? state : { ...state, [key]: value };
    });
  }

  private page(key: string): ScreenPageState | undefined {
    return this.box.get().screens.pages[key];
  }

  private setPage(key: string, change: (page: ScreenPageState) => ScreenPageState): void {
    this.set('pages', pages => {
      const page = pages[key];
      if (!page) return pages;
      const next = change(page);
      return next === page ? pages : { ...pages, [key]: next };
    });
  }

  // Documents

  /** Revalidate on entry and foregrounding. Keep the resolved tree while the server answers. */
  loadDocument(href: string, revalidate = false, signal?: AbortSignal): Promise<void> {
    if (isBuiltInHref(href)) { this.builtIn(href); return Promise.resolve(); }
    revalidate = revalidate && !this.session.screenPreview;
    if (this.box.get().screens.documents[href]?.load === 'ready' && !revalidate) return Promise.resolve();
    const pending = this.documentReads.get(href);
    if (pending && !pending.signal?.aborted) return pending.read;
    const read = this.readDocument(href, revalidate, signal).finally(() => {
      if (this.documentReads.get(href)?.read === read) this.documentReads.delete(href);
    });
    this.documentReads.set(href, { read, signal });
    return read;
  }

  revalidateOpenDocuments(): Promise<void[]> {
    const hrefs = new Set([...this.entries.values()].filter(entry => entry.opened).map(entry => entry.request.href));
    // Failed documents get their quiet read through the foreground opening probe.
    return Promise.all([...hrefs].filter(href => this.box.get().screens.documents[href]?.load !== 'failed')
      .map(href => this.loadDocument(href, true)));
  }

  private async readDocument(href: string, revalidate: boolean, signal?: AbortSignal): Promise<void> {
    const epoch = this.session.epoch;
    const preview = this.session.screenPreview;
    const previous = this.box.get().screens.documents[href];
    const current = () => !signal?.aborted && epoch === this.session.epoch && preview === this.session.screenPreview;
    if (!previous?.value && !signal && previous?.load !== 'failed') this.set('documents', documents => ({ ...documents, [href]: loading(previous) }));
    try {
      const api = await this.api();
      if (!current()) return;
      const document = await api.screenDocument(href, signal, revalidate);
      if (!current()) return;
      const problem = documentProblem(document, this.rendererVersion);
      if (problem && document?.renderer > this.rendererVersion) {
        throw new VelaError({ class: 'not-found', code: 'update_required', message: problem, retry: { allowed: false } }, 404);
      }
      if (problem) throw new Error(problem);
      if (revalidate && previous?.value && previous.value.version === document.version && sameJSON(previous.value, document)) return;
      this.set('documents', documents => ({ ...documents, [href]: ready(document) }));
      // Pages opened before their document arrived start their refresh now, and read the `vela.*`
      // sources Ether skipped (it answers them with nothing).
      for (const [key, entry] of this.entries) {
        if (entry.request.href !== href) continue;
        if (previous?.value) {
          if (entry.timer) clearInterval(entry.timer);
          entry.timer = undefined;
          this.unbindLive(entry);
          this.invalidateRead(key, entry, 'refresh');
          if (entry.opened) this.refreshStale(key, entry);
          this.bindLive(key, entry);
        }
        if (entry.opened) this.startRefresh(key, entry);
        if (previous?.value) continue;
        const locals = eagerSources(document, entry.lazy).filter(name => LocalSources.isLocal(document.sources[name]));
        if (locals.length) void this.readLocal(key, entry, locals);
      }
    } catch (error) {
      if (!current()) return;
      if (previewExpired(error)) this.expirePreview();
      if (!previous?.value) {
        this.set('documents', documents => ({ ...documents, [href]: failed(error, previous, msg('screen.unavailable')) }));
        for (const [key, entry] of this.entries) if (entry.request.href === href) this.retryOpening(key, entry);
      }
    }
  }

  // Studio live preview

  /**
   * Preview drafts from Ether Studio with this token (X-Vela-Screen-Preview on every screen call),
   * or stop with null/''. Documents and the pages on show are read again under the new mode.
   */
  setPreview(token: string | null | undefined): Promise<void> {
    const next = token || undefined;
    if (next === this.session.screenPreview && !this.box.get().screens.preview?.expired) return Promise.resolve();
    this.session.screenPreview = next;
    this.set('preview', () => next ? { token: next, expired: false } : null);
    this.connected = '';
    this.schedule();
    return this.reload();
  }

  /**
   * Studio's reload: read the documents of a screen (and page), or every document, past every
   * cache, then the data of the pages showing them. A document that now fails (refused, or not
   * compiling) keeps the last good one, with the failure in its `error`; params, the page state
   * and the records stay, so the host keeps scroll and focus.
   */
  async reload(screen?: string, page?: string): Promise<void> {
    if (this.box.get().screens.preview?.expired) this.set('preview', preview => preview ? { ...preview, expired: false } : preview);
    const documents = this.box.get().screens.documents;
    const hrefs = Object.keys(documents).filter(href => documentMatches(href, screen, page));
    const epoch = this.session.epoch;
    await Promise.all(hrefs.map(async href => {
      const previous = this.box.get().screens.documents[href];
      try {
        const document = await (await this.api()).screenDocument(href, undefined, true);
        if (epoch !== this.session.epoch) return;
        const problem = documentProblem(document, this.rendererVersion);
        if (problem) throw new Error(problem);
        this.set('documents', all => ({ ...all, [href]: ready(document) }));
      } catch (error) {
        if (previewExpired(error)) this.expirePreview();
        if (epoch !== this.session.epoch) return;
        const failure = failed<V.ScreenDocument>(error, previous);
        // The last good document keeps drawing; the failure is told beside it.
        this.set('documents', all => ({ ...all, [href]: previous?.value ? { ...failure, load: 'ready' } : failure }));
      }
    }));
    if (epoch !== this.session.epoch) return;
    const changed = new Set(hrefs);
    for (const [key, entry] of this.entries) {
      if (!entry.opened || !(changed.has(entry.request.href) || documentMatches(entry.request.href, screen, page))) continue;
      if (entry.timer) { clearInterval(entry.timer); entry.timer = undefined; }
      this.startRefresh(key, entry);
      this.refresh(key);
    }
  }

  /** The preview token this tab previews with, if any. */
  preview(): string | undefined {
    return this.session.screenPreview;
  }

  /** The connected Ether server's origin (Studio's reload messages must come from it). */
  origin(): string | undefined {
    try { return this.session.hasServer() ? this.session.selected().record.origin : undefined; } catch { return undefined; }
  }

  /** Ether refused the preview token: say so, and stop following the stream until a new one or a reload. */
  private expirePreview(): void {
    if (!this.session.screenPreview || this.box.get().screens.preview?.expired) return;
    this.set('preview', preview => preview ? { ...preview, expired: true } : preview);
    this.disconnect();
  }

  private documentOf(entry: Entry): V.ScreenDocument | undefined {
    return this.box.get().screens.documents[entry.request.href]?.value;
  }

  // Pages

  /**
   * Show a page or surface until `release`. A new page reads its document and every source that is
   * not lazy; one shown before draws what it had and reads again; `from` (the page this replaces
   * after a param change, same target) seeds it, so only the sources whose deps name a changed
   * param are read again while the rest stay as they are.
   */
  open(request: PageRequest, from?: string): PageHandle {
    // A page opened (or its params changed): a refused stream may be tried again.
    this.refused = undefined;
    if (isBuiltInHref(request.href)) this.builtIn(request.href);
    const params = cleanParams(request.params);
    const key = pageKey(request.target, params, request.context);
    const prior = from ? this.entries.get(from) : undefined;
    const switchingParams = key !== from && prior?.request.href === request.href && sameTarget(prior.request.target, request.target);
    let entry = this.entries.get(key);
    let refreshing = false;
    const now = Date.now();
    if (!entry) {
      entry = { request: { target: request.target, href: request.href, params, ...(request.context ? { context: request.context } : {}) },
        opened: 0, shownAt: 0, hiddenOrder: 0, hiddenAt: 0, seq: new Map(), whole: 0, lazy: new Set(), revs: new Map(), refs: new Set(), timeouts: new Map(), retryTimers: new Set(), live: new Map(), waiting: new Set(), argsRead: new Map() };
      this.entries.set(key, entry);
      const seed = switchingParams ? prior : undefined;
      const seeded = seed && this.page(from!)?.load === 'ready';
      if (seeded) this.seed(key, entry, from!, seed, request.pinnedParams);
      else this.fresh(key, entry);
    } else {
      // A surface's client-only context (chrome, pictureTime) moves without a new key.
      if (request.context) entry.request.context = request.context;
      if (entry.request.href !== request.href) {
        if (entry.timer) clearInterval(entry.timer);
        entry.timer = undefined;
        this.unbindLive(entry);
        entry.request.href = request.href;
        this.invalidateRead(key, entry, 'refresh');
        this.setPage(key, page => ({ ...page, href: request.href }));
      }
      if (entry.stale === 'refresh' || entry.stale === 'answer' && this.page(key)?.changing?.length) {
        this.refreshStale(key, entry);
        refreshing = true;
      } else if (!entry.opened && entry.hiddenAt && now - entry.hiddenAt > RESHOW_GRACE_MS && this.page(key)?.load === 'ready') {
        const errors = this.page(key)?.errors ?? {};
        this.refresh(key, Object.values(errors).some(permanentOpeningFailure));
        refreshing = true;
      } else if (switchingParams && prior.pinReads?.size) {
        // A tap can return to an already cached address, including the implicit default.
        // Keep its correct cached rows while the viewer's request supersedes the pin.
        const page = this.page(key);
        const changed = changedParams(prior.request.params, params).filter(name => !request.pinnedParams?.includes(name));
        const affected = sourcesToReread(this.documentOf(entry), changed, Object.keys(page?.sources ?? {}), entry.lazy);
        if (affected.length) void this.read(key, affected, true);
      }
    }
    const showing = !entry.opened;
    const entering = showing && !switchingParams && request.target.kind === 'screen';
    entry.opened++;
    if (entry.opened === 1) {
      entry.openingAttempts = 0;
      if (entry.timeouts.size && !entry.retryTimers.size) void this.read(key, [...entry.timeouts.keys()], true);
    }
    entry.shownAt = ++this.order;
    entry.hiddenAt = 0;
    if (this.box.get().screens.documents[request.href]?.load !== 'failed') void this.loadDocument(request.href, entering);
    if (showing) this.retryOpening(key, entry, 'visit', refreshing);
    this.bindLive(key, entry);
    this.startRefresh(key, entry);
    this.schedule();
    let released = false;
    return { key, release: () => { if (!released) { released = true; this.close(key); } } };
  }

  private fresh(key: string, entry: Entry): void {
    const { request } = entry;
    this.set('pages', pages => ({ ...pages, [key]: {
      href: request.href, key, params: request.params, sources: {}, pending: {}, errors: {}, load: 'loading', rev: 0,
      ...(request.context ? { context: request.context } : {}),
    } }));
    void this.read(key);
  }

  private seed(key: string, entry: Entry, from: string, seed: Entry, pins?: readonly string[]): void {
    const previous = this.page(from)!;
    for (const name of seed.lazy) entry.lazy.add(name);
    for (const [name, rev] of seed.revs) entry.revs.set(name, rev);
    const changed = changedParams(previous.params, entry.request.params);
    const document = this.documentOf(seed);
    const held = [...Object.keys(previous.sources), ...Object.keys(previous.errors), ...Object.keys(previous.pending)];
    const viewerChanged = pins?.length ? changed.filter(name => !pins.includes(name) || !!previous.params[name]) : changed;
    const byDeps = sourcesToReread(document, viewerChanged, held, entry.lazy);
    const pinReads = new Set(seed.pinReads);
    if (viewerChanged.length !== changed.length) {
      for (const name of sourcesToReread(document, changed, held, entry.lazy)) pinReads.add(name);
    }
    // What the previous page was still waiting for (a first read, a retry after a timeout) is
    // answered to that page's key, not this one: read it here too, as is any eager source the
    // previous page never got.
    const missing = document ? eagerSources(document, entry.lazy).filter(name => !(name in previous.sources) && !(name in previous.errors)) : [];
    const changing = [...new Set([...byDeps, ...(previous.changing ?? [])])];
    const all = seed.stale && document ? eagerSources(document, entry.lazy) : [];
    const visibleReads = [...new Set([...changing, ...Object.keys(previous.pending).filter(name => previous.pending[name]), ...missing])];
    const pending = Object.fromEntries(visibleReads.map(name => [name, true]));
    const errors = Object.fromEntries(Object.entries(previous.errors).filter(([name]) => !changing.includes(name)));
    for (const name of visibleReads) pinReads.delete(name);
    const wanted = [...new Set([...visibleReads, ...pinReads, ...all])].sort();
    this.set('pages', pages => ({ ...pages, [key]: { ...previous, key, params: entry.request.params, pending, changing, errors,
      continuations: undefined, ...(entry.request.context ? { context: entry.request.context } : {}) } }));
    // Keep this a single batch. Visible reads are already marked; a pin must never mark its reads.
    if (pinReads.size) entry.pinReads = pinReads;
    if (seed.stale && !document) void this.read(key, undefined, true);
    else if (wanted.length) void this.read(key, wanted, true);
    this.track(key);
  }

  private close(key: string): void {
    const entry = this.entries.get(key);
    if (!entry || entry.opened <= 0) return;
    entry.opened--;
    if (entry.opened) return;
    entry.hiddenAt = Date.now();
    entry.hiddenOrder = ++this.order;
    if (entry.timer) { clearInterval(entry.timer); entry.timer = undefined; }
    this.cancelOpening(entry);
    // A hidden page stops following its live sources (a re-show follows them again).
    this.unbindLive(entry);
    this.evict();
    this.schedule();
  }

  /** Keep the most recently hidden pages; forget older ones and the records only they read. */
  private evict(): void {
    const hidden = [...this.entries].filter(([, entry]) => !entry.opened).sort(([, a], [, b]) => b.hiddenOrder - a.hiddenOrder);
    const gone = hidden.slice(KEEP_HIDDEN).map(([key]) => key);
    if (!gone.length) return;
    for (const key of gone) { for (const timer of this.entries.get(key)!.retryTimers) clearTimeout(timer); this.entries.delete(key); }
    this.set('pages', pages => {
      const next = { ...pages };
      for (const key of gone) delete next[key];
      return next;
    });
    this.gcSoon();
  }

  private startRefresh(key: string, entry: Entry): void {
    if (entry.timer || !entry.opened) return;
    const seconds = this.documentOf(entry)?.refresh;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return;
    entry.timer = setInterval(() => { void this.refreshDocumentAndData(key, entry); }, Math.max(MIN_REFRESH_S, seconds) * 1000);
  }

  /** Revalidate the published document even when the host's bootstrap href stays the same.
   * A changed document restarts the source read itself, using the new declarations. */
  private async refreshDocumentAndData(key: string, entry: Entry): Promise<void> {
    if (!this.openingActive || this.page(key)?.load === 'failed') return;
    const href = entry.request.href;
    const before = this.documentOf(entry);
    await this.loadDocument(href, true);
    if (this.entries.get(key) === entry && entry.opened && entry.request.href === href &&
        (!before || this.documentOf(entry) === before)) this.refresh(key);
  }

  setOpeningActive(active: boolean): void {
    if (active === this.openingActive) return;
    this.openingActive = active;
    for (const [key, entry] of this.entries) {
      if (active) this.retryOpening(key, entry, 'visit');
      else this.cancelOpening(entry);
    }
  }

  /** A foreground page can immediately probe again when connectivity is restored. */
  wakeOpeningRetries(): void {
    if (!this.openingActive) return;
    for (const [key, entry] of this.entries) {
      clearTimeout(entry.openingRetry);
      entry.openingRetry = undefined;
      this.retryOpening(key, entry, 'wake');
    }
  }

  private cancelOpening(entry: Entry): void {
    clearTimeout(entry.openingRetry);
    entry.openingRetry = undefined;
    const read = entry.openingRead;
    entry.openingRead = undefined;
    read?.abort();
  }

  /** A visit also probes terminal failures once. Only transient opening failures use the timer. */
  private retryOpening(key: string, entry: Entry, trigger: 'backoff' | 'wake' | 'visit' = 'backoff', readingData = false): void {
    if (!this.openingActive || this.entries.get(key) !== entry || !entry.opened || entry.openingRetry ||
        entry.openingRead || isBuiltInHref(entry.request.href) || this.session.screenPreview) return;
    const document = this.box.get().screens.documents[entry.request.href];
    const page = this.page(key);
    const visit = trigger === 'visit';
    const docFailed = document?.load === 'failed' &&
      (visit || document.status === undefined || document.failure === 'temporary');
    const dataFailed = !readingData && page?.load === 'failed' && (visit || !permanentOpeningFailure(page.failure));
    const sources = !readingData && visit && page?.load === 'ready'
      ? Object.keys(page.errors).filter(name => permanentOpeningFailure(page.errors[name])) : [];
    if (!docFailed && !dataFailed && !sources.length) {
      if (document?.load === 'ready' && page?.load === 'ready') entry.openingAttempts = 0;
      return;
    }
    const attempt = entry.openingAttempts ?? 0;
    const probe = () => {
      entry.openingRetry = undefined;
      const controller = entry.openingRead = new AbortController();
      const signal = controller.signal;
      if (!visit) entry.openingAttempts = attempt + 1;
      const reads: Promise<void>[] = [];
      if (docFailed) reads.push(this.loadDocument(entry.request.href, true, signal));
      if (dataFailed || sources.length) reads.push(this.read(key, dataFailed ? undefined : sources, true, signal));
      void Promise.all(reads).finally(() => {
        if (entry.openingRead !== controller) return;
        entry.openingRead = undefined;
        this.retryOpening(key, entry);
      });
    };
    if (trigger !== 'backoff') { probe(); return; }
    const delay = this.timeoutRetryMs[attempt] ??
      Math.min(30_000, (this.timeoutRetryMs.at(-1) ?? 1500) * 2 ** Math.min(20, attempt - this.timeoutRetryMs.length + 1));
    entry.openingRetry = setTimeout(probe, delay);
  }

  /** Read again what the page shows: its eager sources and the lazy ones it asked for. */
  refresh(key: string, quiet = false): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const document = this.documentOf(entry);
    const page = this.page(key);
    if (page?.load === 'failed') { void this.retry(key); return; }
    const marker = entry.invalidatedAt;
    void this.read(key, document ? eagerSources(document, entry.lazy) : undefined, quiet).then(() => {
      if (entry.stale === 'answer' && entry.invalidatedAt === marker) entry.stale = undefined;
    });
    if (!document && entry.lazy.size) void this.read(key, [...entry.lazy]);
  }

  private invalidateRead(key: string, entry: Entry, stale: NonNullable<Entry['stale']>): void {
    entry.invalidatedAt = ++this.seq;
    entry.stale = stale;
    entry.continuations = undefined;
    entry.timeouts.clear();
    for (const timer of entry.retryTimers) clearTimeout(timer);
    entry.retryTimers.clear();
    this.setPage(key, page => ({
      ...page, continuations: undefined,
      pending: Object.fromEntries(Object.entries(page.pending).filter(([name]) => page.changing?.includes(name))),
    }));
  }

  private refreshStale(key: string, entry: Entry): void {
    const marker = entry.invalidatedAt;
    if (!entry.stale || entry.refreshingAt === marker) return;
    entry.refreshingAt = marker;
    const document = this.documentOf(entry);
    const names = document && [...entry.lazy].some(name => isLazy(document, name)) ? eagerSources(document, entry.lazy) : undefined;
    void this.read(key, names, true).then(() => {
      if (entry.invalidatedAt === marker) entry.stale = undefined;
    });
  }

  /** Lazy sources a block is about to draw (`needs`): read once, then followed like the rest. */
  need(key: string, sources: readonly string[]): Promise<void> {
    const entry = this.entries.get(key);
    const page = this.page(key);
    if (!entry || !page) return Promise.resolve();
    const wanted = [...new Set(sources)].filter(name => name && !entry.lazy.has(name));
    if (!wanted.length) return Promise.resolve();
    for (const name of wanted) entry.lazy.add(name);
    return this.read(key, wanted);
  }

  /** Read again what failed: the whole page when its first read did, else the given sources or every failed one. */
  async retry(key: string, sources?: readonly string[]): Promise<void> {
    const page = this.page(key);
    const entry = this.entries.get(key);
    if (!page || !entry) return;
    if (!sources?.length) this.cancelOpening(entry);
    const document = this.box.get().screens.documents[entry.request.href];
    const reads: Promise<void>[] = [];
    if (!sources?.length && document?.load === 'failed') reads.push(this.loadDocument(entry.request.href, true));
    if (page.load === 'failed') {
      // Keep the failure view mounted until this read has an answer.
      reads.push(this.read(key));
    } else {
      const names = sources?.length ? [...sources] : Object.keys(page.errors);
      if (names.length) reads.push(this.read(key, names));
    }
    await Promise.all(reads);
  }

  /**
   * One data read: the named sources, or every one that is not lazy. `vela.*` sources are answered
   * on the device; the rest go to Ether (never for a built-in page). Sources being read keep their
   * value with `pending`; an answer overtaken by a later read of the same source is dropped.
   */
  private async read(key: string, sources?: readonly string[], quiet = false, signal?: AbortSignal): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry || signal?.aborted) return;
    const document = this.documentOf(entry);
    const builtIn = isBuiltInHref(entry.request.href);
    if (builtIn && !document) {
      // No such built-in page in this app: nothing to read.
      const problem = this.box.get().screens.documents[entry.request.href]?.error || 'This page is not part of this app.';
      this.setPage(key, page => ({ ...page, pending: {}, load: 'failed', error: problem, failure: 'not_found' }));
      return;
    }
    if (!document) return this.readRemote(key, sources, quiet, signal);
    const wanted = sources ? [...new Set(sources)] : eagerSources(document, entry.lazy);
    const local = wanted.filter(name => builtIn || LocalSources.isLocal(document.sources[name]));
    const remote = wanted.filter(name => !local.includes(name));
    // A built-in page with nothing to read now (a shell, or only lazy sources) is ready at once.
    if (builtIn && !local.length) {
      if (this.page(key)?.load !== 'ready') this.setPage(key, page => ({ ...page, load: 'ready' }));
      return;
    }
    const reads: Promise<void>[] = [];
    if (local.length) reads.push(this.readLocal(key, entry, local, false, quiet));
    // A whole read stays whole for Ether (it skips `vela.*` sources), unless every source is local.
    if (sources ? remote.length : remote.length || (!local.length && !builtIn)) reads.push(this.readRemote(key, sources ? remote : undefined, quiet, signal));
    await Promise.all(reads);
  }

  /** Whether a page's source is answered on the device. */
  private isLocalSource(entry: Entry, name: string): boolean {
    return isBuiltInHref(entry.request.href) || LocalSources.isLocal(this.documentOf(entry)?.sources?.[name]);
  }

  /** The page's params and a surface's context, which a `vela.*` source's holes read. */
  private localScope(entry: Entry, key?: string): LocalScope {
    const context = serverContext(entry.request.context);
    // A param left out reads its declared default (Ether applies them for its own sources).
    const defaults: Record<string, string> = {};
    for (const [name, spec] of Object.entries(this.documentOf(entry)?.params ?? {})) if (typeof spec?.default === 'string' && spec.default !== '') defaults[name] = spec.default;
    const page = key ? this.page(key) : undefined;
    const sources = page?.changing?.length
      ? Object.fromEntries(Object.entries(page.sources).filter(([name]) => !page.changing?.includes(name)))
      : page?.sources;
    return { params: { ...defaults, ...entry.request.params }, ...(Object.keys(context).length ? { context } : {}),
      ...(sources ? { sources, record: (record: string) => this.records.get(record)?.value } : {}) };
  }

  /** `vela.*` sources answered on the device, each as soon as it is known. `again`: answered anew from
   * what the stores hold now (a store moved), without asking the server or showing it pending. */
  private async readLocal(key: string, entry: Entry, names: readonly string[], again = false, quiet = false): Promise<void> {
    const document = this.documentOf(entry);
    if (!document || !names.length) return;
    const epoch = this.session.epoch;
    const seq = ++this.seq;
    for (const name of names) entry.seq.set(name, seq);
    const held = this.page(key)?.sources ?? {};
    if (!again && !quiet) this.setPage(key, page => ({ ...page, pending: { ...page.pending, ...Object.fromEntries(names.map(name => [name, true])) } }));
    const current = (name: string) => Math.max(entry.seq.get(name) ?? 0, entry.invalidatedAt ?? 0) <= seq;
    // A page with no Ether source is ready with its first local answer; one with some waits for Ether's.
    const onlyLocal = isBuiltInHref(entry.request.href) || Object.entries(document.sources).every(([, spec]) => spec?.lazy || LocalSources.isLocal(spec));
    await Promise.all(names.map(async name => {
      const spec = document.sources[name];
      // A source reading others' values (`{src.…}`) is read once they have answered: it waits,
      // still pending, and is read by readDependents; a failed dependency fails it the same way.
      const deps = spec ? sourceDependencies(spec).filter(dep => dep !== name && dep in document.sources) : [];
      const holding = this.page(key);
      const failedDep = deps.find(dep => holding?.errors[dep]);
      if (!failedDep && deps.some(dep => !(dep in (holding?.sources ?? {})) || holding?.changing?.includes(dep))) { entry.waiting.add(name); return; }
      entry.waiting.delete(name);
      const scope = this.localScope(entry, key);
      if (spec) entry.argsRead.set(name, JSON.stringify(sourceArgs(spec, scope)));
      const answer = failedDep ? { error: holding!.errors[failedDep]! }
        : this.local && spec && LocalSources.isLocal(spec)
          ? await this.local.read(spec, scope, !again && name in held)
          : { error: 'unsupported' as const };
      if (epoch !== this.session.epoch || this.entries.get(key) !== entry || !current(name)) return;
      entry.pinReads?.delete(name);
      // The records first, then the value reaching them, then tracking: one turn, nothing released between.
      if ('value' in answer) this.local?.write(answer.records);
      this.setPage(key, page => {
        const pending = { ...page.pending };
        delete pending[name];
        if ('error' in answer) return { ...page, pending, errors: { ...page.errors, [name]: answer.error }, ...(onlyLocal ? { load: 'ready' as const } : {}) };
        const { [name]: _gone, ...errors } = page.errors;
        const sources = sameJSON(page.sources[name], answer.value) ? page.sources : { ...page.sources, [name]: answer.value };
        return { ...page, pending, errors, sources, changing: page.changing?.filter(source => source !== name),
          ...(onlyLocal ? { load: 'ready' as const } : {}) };
      });
      this.track(key);
      this.readDependents(key, entry, [name]);
    }));
    if (entry.opened && this.entries.get(key) === entry) this.bindLive(key, entry);
  }

  /** Read the local sources whose `{src.…}` holes read a source that just answered (or failed):
   * those waiting for it, and those whose filled arguments now differ from their last read. */
  private readDependents(key: string, entry: Entry, changed: readonly string[]): void {
    const document = this.documentOf(entry);
    const page = this.page(key);
    if (!document || !page || this.entries.get(key) !== entry || !changed.length) return;
    const scope = this.localScope(entry, key);
    const due = Object.entries(document.sources).filter(([name, spec]) => spec && LocalSources.isLocal(spec)
      && (!spec.lazy || entry.lazy.has(name) || name in page.sources || entry.waiting.has(name))
      && sourceDependencies(spec).some(dep => dep !== name && changed.includes(dep))
      && (entry.waiting.has(name) || JSON.stringify(sourceArgs(spec, scope)) !== entry.argsRead.get(name)))
      .map(([name]) => name);
    if (due.length) void this.readLocal(key, entry, due);
  }

  /** Follow the page's live `vela.*` sources (the queue, Now Playing), and the stores behind the
   * others it holds, while it is shown. */
  private bindLive(key: string, entry: Entry): void {
    const document = this.documentOf(entry);
    if (!this.local || !document || !entry.opened) return;
    const page = this.page(key);
    for (const [name, spec] of Object.entries(document.sources)) {
      if (entry.live.has(name) || !LocalSources.isLocal(spec)) continue;
      if (LocalSources.isLive(spec)) {
        if (spec.lazy && !entry.lazy.has(name) && !(page && name in page.sources)) continue;
        entry.live.set(name, this.local.bind(spec.from));
        continue;
      }
      // A source the page holds follows the store it reads: a playlist reordered, a like, a title read
      // again elsewhere answer it anew.
      if (!page || !(name in page.sources)) continue;
      entry.live.set(name, this.local.watch(spec, this.localScope(entry, key), () => { void this.readLocal(key, entry, [name], true); }));
    }
  }

  private unbindLive(entry: Entry): void {
    for (const stop of entry.live.values()) stop();
    entry.live.clear();
  }

  /** Records core wrote on its own (a live source moved): the pages reaching them keep them. */
  private localChanged(keys: readonly string[]): void {
    for (const [key, entry] of this.entries) if (keys.some(changed => entry.refs.has(changed))) this.track(key);
  }

  /** Read a continuation without changing the screen key, URL or any other source. */
  async nextSourcePage(key: string, source: string): Promise<void> {
    const entry = this.entries.get(key);
    const page = this.page(key);
    if (!entry?.opened || !page || page.pending[source] || page.continuations?.[source] === 'loading') return;
    const paging = this.documentOf(entry)?.sources[source]?.paging;
    if (!paging) return;
    const value = page.sources[source];
    const cursor = sourcePageCursor(value, paging);
    if (!cursor) return;
    const epoch = this.session.epoch;
    const history = entry.continuations?.get(source);
    const seen = new Set(history?.seen);
    seen.add(cursor);
    const invalidatedAt = entry.invalidatedAt;
    const isCurrent = () => epoch === this.session.epoch && this.entries.get(key) === entry && entry.invalidatedAt === invalidatedAt;
    this.setPage(key, page => ({ ...page, continuations: { ...page.continuations, [source]: 'loading' } }));
    try {
      const response = await (await this.api()).screenData(entry.request.target, {
        sources: [source], params: { ...entry.request.params, [paging.cursorParam]: cursor },
        context: serverContext(entry.request.context), tz: localeContext().timeZone,
      });
      if (!isCurrent()) return;
      const answer = appendScreenSourcePage(value, response.sources?.[source], paging, seen);
      if (!answer || response.errors?.[source]) throw new Error('The next page could not be read');
      if (this.page(key)?.sources[source] === value) {
        this.records.merge(response.records);
        (entry.continuations ??= new Map()).set(source, { first: history?.first ?? value, seen });
        this.setPage(key, page => ({ ...page, sources: { ...page.sources, [source]: answer },
          continuations: { ...page.continuations, [source]: undefined } }));
        this.track(key);
      } else {
        this.setPage(key, page => ({ ...page, continuations: { ...page.continuations, [source]: undefined } }));
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (previewExpired(error)) this.expirePreview();
      this.setPage(key, page => ({ ...page,
        continuations: { ...page.continuations, [source]: page.sources[source] === value ? 'failed' : undefined } }));
    }
  }

  /** Ether's half of a read. */
  private async readRemote(key: string, sources?: readonly string[], quiet = false, signal?: AbortSignal): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry || signal?.aborted) return;
    // Ether reads at most 16 sources at once.
    if (sources && sources.length > MAX_SOURCES) {
      const names = [...new Set(sources)];
      const reads: Promise<void>[] = [];
      for (let at = 0; at < names.length; at += MAX_SOURCES) reads.push(this.readRemote(key, names.slice(at, at + MAX_SOURCES), quiet, signal));
      await Promise.all(reads);
      return;
    }
    const epoch = this.session.epoch;
    const seq = ++this.seq;
    const named = sources ? [...new Set(sources)] : undefined;
    if (named) for (const name of named) entry.seq.set(name, seq); else entry.whole = seq;
    const before = this.page(key);
    const marked = named ?? [...new Set([...Object.keys(before?.sources ?? {}), ...(before?.changing ?? [])])]
      .filter(name => !isLazy(this.documentOf(entry), name) && !this.isLocalSource(entry, name));
    if (marked.length && !quiet) this.setPage(key, page => ({ ...page, pending: { ...page.pending, ...Object.fromEntries(marked.map(name => [name, true])) } }));
    const valid = () => !signal?.aborted && epoch === this.session.epoch && this.entries.get(key) === entry && seq > (entry.invalidatedAt ?? 0);
    // An answer for a source is current unless a later read asked for it (by name, or as a whole
    // read covering every source that is not lazy).
    const current = (name: string) => Math.max(entry.seq.get(name) ?? 0, isLazy(this.documentOf(entry), name) || this.isLocalSource(entry, name) ? 0 : entry.whole) <= seq;
    try {
      const api = await this.api();
      if (!valid()) return;
      const data = await api.screenData(entry.request.target, {
        ...(named ? { sources: named } : {}), params: entry.request.params, context: serverContext(entry.request.context), tz: localeContext().timeZone,
      }, signal);
      if (!valid()) return;
      this.records.merge(data?.records);
      const answered = data?.sources && typeof data.sources === 'object' ? data.sources : {};
      const errors = data?.errors && typeof data.errors === 'object' ? data.errors : {};
      const rev = typeof data?.rev === 'number' && Number.isFinite(data.rev) ? data.rev : 0;
      // A source whose error allows a retry (a timeout, whose late answer Ether keeps, or a
      // transient unavailable) is read again shortly, up to three times; it stays pending
      // meanwhile and keeps what it drew.
      const retrying = new Set<string>();
      for (const [name, error] of Object.entries(errors)) {
        if (!current(name)) continue;
        const attempts = entry.timeouts.get(name) ?? 0;
        if (error?.retry === true && attempts < this.timeoutRetryMs.length) {
          entry.timeouts.set(name, attempts + 1);
          retrying.add(name);
        } else entry.timeouts.delete(name);
      }
      for (const name of Object.keys(answered)) if (current(name) && !retrying.has(name)) entry.timeouts.delete(name);
      for (const name of marked) if (current(name) && !retrying.has(name)) entry.pinReads?.delete(name);
      this.setPage(key, page => {
        const values = { ...page.sources }, pending = { ...page.pending }, failures = { ...page.errors };
        let continuations = page.continuations;
        for (const [name, value] of Object.entries(answered)) {
          // Ether can answer with a partial value alongside its error. A changed source is
          // usable once the replacement succeeds, so keep its picker options and mask its rows.
          if (!current(name) || (page.changing?.includes(name) && Object.hasOwn(errors, name))) continue;
          // An unchanged answer keeps the value's identity, so nothing reading it draws again.
          const first = entry.continuations?.get(name);
          if (!(first && sameJSON(first.first, value)) && !sameJSON(values[name], value)) {
            values[name] = value;
            entry.continuations?.delete(name);
            if (continuations?.[name] === 'failed') continuations = { ...continuations, [name]: undefined };
          }
          delete failures[name];
          entry.revs.set(name, Math.max(entry.revs.get(name) ?? 0, rev));
        }
        for (const [name, error] of Object.entries(errors)) {
          if (!current(name) || retrying.has(name)) continue;
          failures[name] = typeof error?.code === 'string' && error.code ? error.code : 'unavailable';
        }
        for (const name of marked) if (current(name) && page.changing?.includes(name) &&
          !Object.hasOwn(answered, name) && !Object.hasOwn(errors, name)) failures[name] = 'unavailable';
        for (const name of [...marked, ...Object.keys(answered), ...Object.keys(errors)]) if (current(name)) delete pending[name];
        // What a page held before the viewer's change says something untrue (no games for a team
        // followed since): while its reread is being retried, the document can tell that it is waiting.
        for (const name of retrying) if (!quiet || entry.stale || page.pending[name] || page.changing?.includes(name)) pending[name] = true;
        const topic = typeof data?.live?.topic === 'string' && data.live.topic ? data.live.topic : page.topic;
        const changing = page.changing?.filter(name => !Object.hasOwn(answered, name) || Object.hasOwn(errors, name) || !current(name));
        return { ...page, sources: values, pending, errors: failures, continuations, changing, load: 'ready', rev: Math.max(page.rev, rev), ...(topic ? { topic } : {}) };
      });
      this.track(key);
      this.schedule();
      this.readDependents(key, entry, [...Object.keys(answered), ...Object.keys(errors)]);
      if (retrying.size) this.retrySoon(key, entry, [...retrying], quiet);
    } catch (error) {
      if (!valid()) return;
      if (previewExpired(error)) this.expirePreview();
      const code = failureCode(error);
      this.setPage(key, page => {
        const pending = { ...page.pending }, failures = { ...page.errors };
        for (const name of marked) if (current(name)) {
          entry.pinReads?.delete(name);
          delete pending[name];
          failures[name] = code;
        }
        // The first read failing fails the page (its `failure` node draws); later ones fail their
        // sources. A 404 (the page no longer visible to the viewer, or no variant for this
        // renderer) fails the page whenever it comes.
        if ((page.load !== 'ready' && !named) || code === 'not_found' || code === 'update_required' || code === 'preview_expired') return { ...page, pending, load: 'failed', error: message(error, msg('screen.unavailable')), failure: code };
        return { ...page, pending, errors: failures };
      });
      this.readDependents(key, entry, marked);
      this.retryOpening(key, entry);
    }
  }

  /** Read timed-out sources again after the backoff for their attempt (one timer per batch). */
  private retrySoon(key: string, entry: Entry, names: string[], quiet = false): void {
    const attempt = Math.max(...names.map(name => entry.timeouts.get(name) ?? 1));
    const timer = setTimeout(() => {
      entry.retryTimers.delete(timer);
      // Only for the page on show: a page a param change replaced was seeded into the shown one,
      // which reads what this was waiting for itself (a re-show reads it again anyway).
      if (this.entries.get(key) !== entry || !entry.opened) return;
      // Only those still waiting: a read in between may have answered them.
      const still = names.filter(name => entry.timeouts.has(name));
      if (still.length) void this.read(key, still, quiet);
    }, this.timeoutRetryMs[attempt - 1]);
    entry.retryTimers.add(timer);
  }

  /** The record keys a page reaches, kept for the stream's revs and for releasing records. */
  private track(key: string): void {
    const entry = this.entries.get(key);
    const page = this.page(key);
    if (!entry || !page) return;
    entry.refs = recordRefs(page.sources, this.records.get);
    this.gcSoon();
  }

  /** Every https href that reached this page inside a `$link` envelope: the only ones openLink opens. */
  links(key: string, read = this.records.get): ReadonlySet<string> {
    const page = this.page(key);
    return page ? linkHrefs(page.sources, read) : new Set();
  }

  private gcSoon(): void {
    if (this.gcQueued) return;
    this.gcQueued = true;
    queueMicrotask(() => {
      this.gcQueued = false;
      const keep = new Set<string>();
      for (const [key, entry] of this.entries) {
        if (!this.page(key)) continue;
        for (const ref of entry.refs) keep.add(ref);
      }
      this.records.release(keep);
    });
  }

  // Actions

  /**
   * A plugin action (`plugin` press): POST with an idempotency key; the optimistic patch shows at
   * once and is dropped when the answer lands or fails. The answer's records and sources patch the
   * store and its `refresh` sources are read again; the answer is returned for the caller to show
   * its `toast` and follow its `navigate`. Throws when the action fails.
   */
  async action(key: string, call: ScreenActionCall): Promise<V.ScreenActionAnswer> {
    const entry = this.entries.get(key);
    const page = this.page(key);
    if (!entry || !page) throw new Error('This page is not open');
    const epoch = this.session.epoch;
    const control = call.control ? busyKey(key, call.control) : '';
    if (control) this.set('busy', busy => ({ ...busy, [control]: true }));
    const undo = call.optimistic ? this.patch(key, call.optimistic) : undefined;
    if (call.name.startsWith('vela.')) {
      // Vela's own action, answered on the device with the same answer shape.
      try {
        if (!this.local) throw new Error('This action is not available here');
        const document = this.documentOf(entry);
        const result = await this.local.action(call.name, call.args ?? {}, { specs: document?.sources ?? {}, values: page.sources, scope: this.localScope(entry) });
        undo?.();
        if (epoch !== this.session.epoch) return result.answer;
        this.local.write(result.records);
        this.apply(key, result.answer);
        return result.answer;
      } catch (error) {
        undo?.();
        throw error;
      } finally {
        if (control) this.set('busy', busy => { const { [control]: _gone, ...rest } = busy; return rest; });
      }
    }
    try {
      const target = entry.request.target;
      const context = serverContext(entry.request.context);
      const answer = await (await this.api()).screenAction(target, call.name, {
        page: target.kind === 'screen' ? target.page : 'main', params: entry.request.params, args: call.args ?? {},
        ...(Object.keys(context).length ? { context } : {}), tz: localeContext().timeZone,
      }, { idempotencyKey: this.session.key() });
      undo?.();
      if (epoch !== this.session.epoch) return answer ?? {};
      const affected = [...this.entries].filter(([, other]) => sameScreenPlugin(target, other.request.target));
      const refreshed = actionRefresh(answer);
      const named = [...new Set([...refreshed, ...Object.keys(answer?.sources ?? {})])];
      for (const [otherKey, other] of affected) {
        this.invalidateRead(otherKey, other, otherKey === key ? 'answer' : 'refresh');
        // Only what the answer names is known to be out of date; the rest stays drawn while it
        // is read again, so a star pressed on a game does not empty the page behind it.
        const own = otherKey === key && other.opened;
        this.setPage(otherKey, page => {
          const stale = named.filter(name => own ? refreshed.includes(name)
            : (name in page.sources || name in page.errors) && !this.isLocalSource(other, name));
          const changing = [...new Set([...(page.changing ?? []), ...stale])];
          if (!changing.length) return page;
          return { ...page, changing, pending: { ...page.pending, ...Object.fromEntries(changing.map(name => [name, true])) } };
        });
      }
      this.apply(key, answer ?? {});
      this.shareAnswer(entry, affected, answer ?? {});
      for (const [otherKey, other] of affected) if (other.opened && otherKey !== key) this.refreshStale(otherKey, other);
      return answer ?? {};
    } catch (error) {
      undo?.();
      if (previewExpired(error)) this.expirePreview();
      throw error;
    } finally {
      if (control) this.set('busy', busy => { const { [control]: _gone, ...rest } = busy; return rest; });
    }
  }

  /** Apply an optimistic patch; the returned function undoes it unless something newer replaced it. */
  private patch(key: string, patch: OptimisticPatch): (() => void) | undefined {
    const value = typeof patch.value === 'string' && (patch.value === 'true' || patch.value === 'false') ? patch.value === 'true' : patch.value;
    if (patch.record) {
      const recordKey = patch.record;
      const before = this.records.get(recordKey);
      if (!before) return undefined;
      const patched = { rev: before.rev, value: patch.path ? setPath(before.value, patch.path, value) : value };
      this.records.put(recordKey, patched);
      return () => { if (this.records.get(recordKey) === patched) this.records.put(recordKey, before); };
    }
    if (patch.source) {
      const name = patch.source;
      const before = this.page(key)?.sources[name];
      if (before === undefined) return undefined;
      const patched = patch.path ? setPath(before, patch.path, value) : value;
      this.setPage(key, page => ({ ...page, sources: { ...page.sources, [name]: patched } }));
      return () => this.setPage(key, page => page.sources[name] === patched ? { ...page, sources: { ...page.sources, [name]: before } } : page);
    }
    return undefined;
  }

  /** The same page under other params holds the answered sources too, where they read none of the
   * params that differ: the viewer's followed teams do not depend on the day picked. They are still
   * read again, but until then (or if that fails) they no longer show what was true before. */
  private shareAnswer(from: Entry, affected: readonly (readonly [string, Entry])[], answer: V.ScreenActionAnswer): void {
    const sources = answer.sources && typeof answer.sources === 'object' ? answer.sources : {};
    const document = this.documentOf(from);
    if (!document || !Object.keys(sources).length || Object.keys(serverContext(from.request.context)).length) return;
    for (const [key, entry] of affected) {
      const page = this.page(key);
      if (entry === from || !page || entry.request.href !== from.request.href ||
          !sameTarget(entry.request.target, from.request.target) || Object.keys(serverContext(entry.request.context)).length) continue;
      const names = Object.keys(sources);
      const differing = new Set(sourcesToReread(document, changedParams(from.request.params, entry.request.params), names, entry.lazy));
      const shared = names.filter(name => !differing.has(name) && (name in page.sources || name in page.errors));
      if (!shared.length) continue;
      this.setPage(key, page => ({ ...page,
        sources: { ...page.sources, ...Object.fromEntries(shared.map(name => [name, sameJSON(page.sources[name], sources[name]) ? page.sources[name] : sources[name]])) },
        changing: page.changing?.filter(name => !shared.includes(name)),
        pending: Object.fromEntries(Object.entries(page.pending).filter(([name]) => !shared.includes(name))),
        errors: Object.fromEntries(Object.entries(page.errors).filter(([name]) => !shared.includes(name))),
      }));
      this.track(key);
    }
  }

  private apply(key: string, answer: V.ScreenActionAnswer): void {
    this.records.merge(answer.records);
    const sources = answer.sources && typeof answer.sources === 'object' ? answer.sources : {};
    if (Object.keys(sources).length) {
      // Ether answers every source of the page, lazy ones too: those are now read and followed.
      const entry = this.entries.get(key);
      if (entry) for (const name of Object.keys(sources)) entry.lazy.add(name);
      this.setPage(key, page => ({
        ...page, sources: { ...page.sources, ...Object.fromEntries(Object.entries(sources).map(([name, value]) =>
          [name, sameJSON(page.sources[name], value) ? page.sources[name] : value])) },
        changing: page.changing?.filter(name => !Object.hasOwn(sources, name)),
        pending: Object.fromEntries(Object.entries(page.pending).filter(([name]) => !Object.hasOwn(sources, name))),
        errors: Object.fromEntries(Object.entries(page.errors).filter(([name]) => !Object.hasOwn(sources, name))),
      }));
      this.track(key);
      if (entry) this.readDependents(key, entry, Object.keys(sources));
    }
    const refresh = actionRefresh(answer);
    if (refresh.length) void this.read(key, refresh);
  }

  /** A surface's player-menu switch, remembered per viewer by Ether. */
  async setSurfaceEnabled(id: string, enabled: boolean): Promise<void> {
    const epoch = this.session.epoch;
    const before = this.box.get().screens.settings[id];
    this.set('settings', settings => ({ ...settings, [id]: enabled }));
    try {
      const api = await this.api();
      if (epoch !== this.session.epoch) return;
      await api.setSurfaceSetting(id, enabled, { idempotencyKey: this.session.key() });
    } catch (error) {
      if (epoch === this.session.epoch) this.set('settings', settings => {
        const { [id]: _gone, ...rest } = settings;
        return before === undefined ? rest : { ...rest, [id]: before };
      });
      throw error;
    }
  }

  // Alerts

  /** A toast host is mounted: the stream carries alerts until the returned function is called. */
  followAlerts(): () => void {
    this.refused = undefined;
    this.alertFollowers++;
    this.schedule();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.alertFollowers--;
      this.schedule();
    };
  }

  dismissAlert(id: string): void {
    this.set('alerts', alerts => alerts.some(alert => alert.id === id) ? alerts.filter(alert => alert.id !== id) : alerts);
  }

  // The stream

  /** The query the connection follows now: the topics of the most recently shown open pages (at
   * most 4), since the lowest of their revs, and alerts while a toast host follows them. */
  query(): ScreenStreamQuery {
    const interests = [...this.entries].flatMap(([key, entry]) => {
      const page = this.page(key);
      return entry.opened && page?.topic ? [{ topic: page.topic, rev: page.rev, shownAt: entry.shownAt }] : [];
    });
    return streamQuery(chooseTopics(interests), this.alertFollowers > 0);
  }

  private schedule(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined;
      this.sync();
    }, SETTLE_MS);
  }

  private sync(): void {
    const query = this.query();
    const key = connectionKey(query);
    if (key === this.connected && this.controller) return;
    if (emptyQuery(query) || !this.available() || this.box.get().screens.preview?.expired) {
      this.disconnect();
      return;
    }
    // Keep receiving alerts on the established stream until its replacement can deliver them.
    // Unlike records and sources, alerts have no `since` replay after a topic change.
    if (!query.alerts) this.stopAlertStream();
    if (this.refused !== undefined) return;
    if (this.controller !== this.alertStream) this.controller?.abort();
    this.connected = key;
    const controller = new AbortController();
    this.controller = controller;
    // Failures carry over: a new topic after a refusal waits its backoff (Ether issues a fresh
    // topic token on every read, so a refused stream must never reconnect at once).
    void this.run(controller);
  }

  private stopAlertStream(): void {
    const stream = this.alertStream;
    this.alertStream = undefined;
    stream?.abort();
  }

  private disconnect(): void {
    const controller = this.controller;
    this.controller = undefined;
    this.connected = '';
    this.stopAlertStream();
    if (controller && !controller.signal.aborted) controller.abort();
    if (this.box.get().screens.stream !== 'idle') this.set('stream', () => 'idle');
  }

  /** One connection, reopened with backoff (since = the pages' revs then) until its topics change. */
  private async run(controller: AbortController): Promise<void> {
    const epoch = this.session.epoch;
    const current = () => this.controller === controller && !controller.signal.aborted && epoch === this.session.epoch;
    try {
      while (current()) {
        if (this.failures) {
          this.set('stream', () => 'retrying');
          await sleep(this.backoff(this.failures), controller.signal);
          if (!current()) return;
        }
        this.set('stream', () => this.failures ? 'retrying' : 'connecting');
        try {
          const api = await this.api();
          if (!current()) return;
          const query = this.query();
          if (emptyQuery(query)) return;
          await api.streamScreens(query, event => {
            if (event.event === 'alert') {
              if (!this.alertFollowers || this.alertStream !== controller ||
                  controller.signal.aborted || epoch !== this.session.epoch) return;
            } else if (!current()) return;
            if (current()) {
              if (this.box.get().screens.stream !== 'open') this.set('stream', () => 'open');
              this.failures = 0;
            }
            this.receive(event.event, event.data);
          }, controller.signal, () => {
            if (!current() || !query.alerts || !this.alertFollowers || this.alertStream === controller) return;
            this.stopAlertStream();
            this.alertStream = controller;
          });
          // Ether ends the stream when a topic's page is no longer visible to the viewer: read the
          // open pages again (fresh topics, or their failure) and reopen.
          if (!current()) return;
          this.renewPages();
          this.failures = Math.max(this.failures, 1);
        } catch (error) {
          if (!current()) return;
          if (previewExpired(error)) { this.expirePreview(); return; }
          this.failures++;
          const status = (error as { status?: number })?.status;
          const code = (error as { detail?: { code?: string } })?.detail?.code;
          if (status === 400 && code === 'invalid_topic') {
            // Read the pages for fresh topics, then back off.
            this.renewPages();
          } else if (status === 400) {
            // A client bug: stop following until a page opens again or its params change.
            console.warn(`Vela: /live/stream refused (${code ?? 'invalid_request'}); not following it until a page opens`);
            this.refused = this.connected;
            return;
          } else if (status === 404 || status === 410) {
            this.renewPages();
          }
        } finally {
          // A finished transport relinquishes alert delivery even if it was already retiring.
          if (this.alertStream === controller) this.alertStream = undefined;
        }
      }
    } finally {
      // Every terminal exit of the current run also closes any transport it was replacing.
      if (this.controller === controller) this.disconnect();
    }
  }

  /** Read the open pages again for fresh topics after the stream ended or was refused: at most once
   * a minute, so a stream Ether keeps refusing never turns into a loop of data reads. */
  private renewPages(): void {
    const now = Date.now();
    if (now - this.renewedAt < RENEW_MIN_MS) return;
    this.renewedAt = now;
    for (const [key, entry] of this.entries) {
      if (!entry.opened) continue;
      if (this.page(key)?.load === 'failed') this.retryOpening(key, entry);
      else this.refresh(key);
    }
  }

  /** One frame: records into the pool (the pages reaching them move their rev), a source into
   * the open page it belongs to (newer rev only), an alert into the stack. */
  receive(name: string, data: string): void {
    const message = readScreenMessage(name, data);
    if (message.kind === 'records') {
      const changed = this.records.merge(message.records);
      if (!changed.length) return;
      // A pushed record no page reaches is not kept.
      this.gcSoon();
      const highest = Math.max(...changed.map(key => this.records.get(key)?.rev ?? 0));
      for (const [key, entry] of this.entries) {
        if (!changed.some(changedKey => entry.refs.has(changedKey))) continue;
        this.setPage(key, page => highest > page.rev ? { ...page, rev: highest } : page);
        // A record that now reaches others (a row's new entity) is kept for this page.
        this.track(key);
      }
    } else if (message.kind === 'source') {
      const frame = message.frame;
      const owner = ([key, entry]: [string, Entry]) => {
        const target = entry.request.target;
        return entry.opened > 0 && !!this.page(key) && (frame.surface !== undefined
          ? target.kind === 'surface' && target.id === frame.surface
          : target.kind === 'screen' && target.id === frame.screen && target.page === frame.page);
      };
      const owners = [...this.entries].filter(owner);
      // A surface frame carries only its document id. For contextual instances the data
      // read has the channel/event, so use the frame as a signal to re-read that source.
      // Score changes still arrive immediately as record frames keyed by event.
      if (frame.surface !== undefined && owners.some(([key]) => key !== `surface:${frame.surface}`)) {
        for (const [key, entry] of owners) {
          const page = this.page(key);
          if (page?.load !== 'ready' || page.pending[frame.source] ||
              !(frame.source in page.sources || frame.source in page.errors) ||
              frame.rev <= (entry.revs.get(frame.source) ?? 0) || sameJSON(page.sources[frame.source], frame.value)) continue;
          void this.read(key, [frame.source]);
        }
        return;
      }
      const match = owners.sort(([, a], [, b]) => b.shownAt - a.shownAt)[0];
      if (!match) return;
      const [key, entry] = match;
      if (entry.stale === 'refresh' || this.page(key)?.changing?.includes(frame.source) ||
          frame.rev <= (entry.revs.get(frame.source) ?? 0)) return;
      entry.revs.set(frame.source, frame.rev);
      this.setPage(key, page => ({ ...page, sources: sameJSON(page.sources[frame.source], frame.value) ? page.sources : { ...page.sources, [frame.source]: frame.value }, rev: Math.max(page.rev, frame.rev) }));
      this.track(key);
      this.readDependents(key, entry, [frame.source]);
    } else if (message.kind === 'alert') {
      const alert = message.alert;
      if (this.recentAlerts.has(alert.id)) return;
      this.recentAlerts.add(alert.id);
      if (this.recentAlerts.size > RECENT_ALERT_IDS) this.recentAlerts.delete(this.recentAlerts.values().next().value!);
      this.set('alerts', alerts => alerts.some(known => known.id === alert.id) ? alerts : [...alerts, alert].slice(-MAX_ALERTS));
    }
  }

  // Session

  /** Another viewer or server: nothing read stays. Pages still on show read again under the new session. */
  private reset(): void {
    this.disconnect();
    this.recentAlerts.clear();
    this.refused = undefined;
    for (const entry of this.entries.values()) {
      if (entry.timer) clearInterval(entry.timer);
      this.cancelOpening(entry);
      for (const timer of entry.retryTimers) clearTimeout(timer);
      this.unbindLive(entry);
    }
    this.local?.reset();
    const open = [...this.entries].filter(([, entry]) => entry.opened > 0);
    this.entries.clear();
    this.documentReads.clear();
    this.records.clear();
    const preview = this.box.get().screens.preview;
    this.box.update('screens', () => ({ ...initialScreens, preview }));
    for (const [key, entry] of open) {
      const fresh: Entry = { ...entry, seq: new Map(), whole: 0, invalidatedAt: undefined, stale: undefined, refreshingAt: undefined, openingRetry: undefined, openingRead: undefined, openingAttempts: undefined,
        lazy: new Set(), revs: new Map(), refs: new Set(), timer: undefined, timeouts: new Map(), retryTimers: new Set(), live: new Map(), waiting: new Set(), argsRead: new Map(), continuations: undefined };
      this.entries.set(key, fresh);
      if (isBuiltInHref(entry.request.href)) this.builtIn(entry.request.href);
      this.fresh(key, fresh);
      void this.loadDocument(entry.request.href);
      this.bindLive(key, fresh);
    }
    this.schedule();
  }
}

/** Whether a document href is the given screen's (and page's) or surface's; any document when no screen is named. */
export function documentMatches(href: string, screen?: string, page?: string): boolean {
  if (!screen) return true;
  const path = href.split('?')[0]!;
  const id = encodeURIComponent(screen);
  if (path.includes(`/surfaces/${id}/document`)) return true;
  return path.includes(`/screens/${id}/pages/`) && (!page || path.includes(`/screens/${id}/pages/${encodeURIComponent(page)}/document`));
}

/** Why a served document cannot be drawn here, or '' when it can. */
export function documentProblem(document: unknown, rendererVersion: number): string {
  const doc = document as Partial<V.ScreenDocument> | null;
  if (!doc || typeof doc !== 'object') return 'The server sent an unreadable screen document.';
  if (doc.schema !== 1 || doc.kind !== 'screen' || !doc.tree || typeof doc.tree !== 'object' || !doc.sources || typeof doc.sources !== 'object')
    return 'The server sent an unreadable screen document.';
  if (typeof doc.renderer !== 'number' || !Number.isFinite(doc.renderer)) return 'The screen document names no renderer.';
  if (doc.renderer > rendererVersion) return `This screen needs renderer ${doc.renderer}; this app draws ${rendererVersion}. Update the app.`;
  return screenPagingProblem(doc as V.ScreenDocument);
}

function permanentOpeningFailure(code: string | undefined): boolean {
  return code === 'not_found' || code === 'update_required' || code === 'preview_expired';
}

/** Ether's code for a failed read: `update_required` (no variant for this renderer: "update the
 * app"), `not_found` for any other 404 (a surface the viewer may not see), else its code. */
function failureCode(error: unknown): string {
  const status = (error as { status?: number })?.status;
  const code = (error as { detail?: { code?: string } })?.detail?.code;
  if (code === 'update_required') return code;
  if (status === 404) return 'not_found';
  return typeof code === 'string' && code ? code : 'unavailable';
}

function actionRefresh(answer: V.ScreenActionAnswer | undefined): string[] {
  return Array.isArray(answer?.refresh) ? answer.refresh.filter(name => typeof name === 'string' && !!name) : [];
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
  });
}

export type { ScreenTarget, PageRequest };
