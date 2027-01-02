// Search: lanes for one query, shown as one list (search-list.ts). The fast lane (titles by name,
// plus live channels and programmes) answers every keystroke; the descriptive lane ("films about a
// heist in Lisbon") is a fallback: it starts once typing pauses, only on a server that offers it,
// and only when the list will show it (the fast lane found no titles, or the query reads as a
// description that names none), and shows its answer once final. Each query is a new generation:
// answers for an older one are dropped. The AI discovery lane is not run and stays idle.
// A server offering unified search (features.unifiedSearch) ranks the one list itself: the fast
// lane asks it in `auto` mode and asks again while it reports slower lookups pending. Its first
// page sets the display order. Later answers refine those cards and add new ones. A type-ahead
// server separates that local page from supplemental sources, which arrive through one cursor.
import type * as V from '../wire';
import { capabilitiesOf } from '../adapter/advertise';
import { hasDescriptiveSearch, hasTypeAheadSearch, hasUnifiedSearch, type TypeAheadSearch } from '../adapter/capabilities';
import { VelaError } from '../adapter/errors';
import type { Connection } from '../adapter/connection';
import type { ServerAdapter } from '../adapter';
import { card } from '../discovery/models';
import { canOpenCard, canOpenExperience } from '../library-visibility';
import { liveSearch } from '../live/search';
import { randomId } from '../protocol/id';
import type { Card } from '../models';
import { LIVE_TV_DESTINATION_ID, manageableLibraries, offersLiveTv } from './library-orders';
import { resultKey, resultViewer, searchDeadline, searchServer, searchServers, SearchTimeout, type SearchSection } from './multi-search';
import { searchList, wantsDescription } from './search-list';
import { mergeSearchUpdates, typeAheadCard, type SearchSource, type SearchUpdates } from './search-updates';
import { markSearchTiming, searchProfileEnabled, searchStartedAt } from './search-timing';
import { narrowResults, reconcileResults, retryDelay, SearchCache } from './search-preview';
import type { Session } from './session';
import { message, type Load, type StateBox } from './state';
import type { VelaState } from './index';

// Preserve the editor's text while treating runs of whitespace as a single query separator.
const requestText = (query: string): string => query.trim().replace(/\s+/g, ' ');

type LiveResults = ReturnType<typeof liveSearch>;
export type LiveChannelResult = LiveResults['liveChannels'][number];
export type LiveProgrammeResult = LiveResults['liveProgrammes'][number];

export interface SearchLane {
  /** `unavailable` when the server does not offer this lane. The AI lane reports its job's own
   * states (`queued`, `running`, `partial`, `complete`, `cancelled`, `failed`). */
  status: Load | 'unavailable' | V.AISearchJob['status'];
  items: Card[];
  nextCursor?: string;
  loadingMore?: boolean;
  error: string;
}

export interface SearchState extends V.SearchOptions {
  searchSorts?: V.ServerCapabilities['searchSorts'];
  searchKinds?: V.SearchKindCapability[];
  searchLibraries?: boolean;
  query: string;
  sections?: SearchSection[];
  sources?: SearchSource[];
  typeAhead?: true;
  generation: number;
  fast: SearchLane & { liveChannels: LiveChannelResult[]; liveProgrammes: LiveProgrammeResult[] };
  /** While the server is still working, it is asked again on its terms; after a failure it
   * allows retrying, `canRetry` turns true once its backoff has passed. */
  descriptive: SearchLane & { canRetry: boolean };
  ai: SearchLane;
  /** The first page or a refinement is still outstanding. */
  refreshing?: boolean;
  /** A changed filter is waiting for its replacement page. */
  filtering?: boolean;
  /** This exact query has a settled empty answer in the session cache. */
  cachedEmpty?: boolean;
  /** Local-only input timestamp, captured for development diagnostics. */
  startedAt?: number;
  /** What the server's ranked page matched. */
  match?: NonNullable<V.SearchResponse['match']>;
}

/** Update every result lane while retaining ranks, cursors and unchanged result identities. */
export function searchProgress(state: SearchState, project: (card: Card) => Card, serverId?: string): SearchState {
  const items = (cards: Card[]) => {
    const next = cards.map(project);
    return next.every((card, index) => card === cards[index]) ? cards : next;
  };
  const lane = <T extends SearchLane | SearchSource>(value: T): T => {
    const next = items(value.items);
    return next === value.items ? value : { ...value, items: next };
  };
  const fast = lane(state.fast), descriptive = lane(state.descriptive), ai = lane(state.ai);
  const sources = state.sources?.map(lane);
  const sections = state.sections?.map(section => {
    if (section.id !== serverId) return section;
    const results = section.results.map(result => {
      const card = project(result.card);
      return card === result.card ? result : { ...result, card };
    });
    return results.every((result, index) => result === section.results[index]) ? section : { ...section, results };
  });
  if (fast === state.fast && descriptive === state.descriptive && ai === state.ai &&
      sources?.every((source, index) => source === state.sources?.[index]) !== false &&
      sections?.every((section, index) => section === state.sections?.[index]) !== false) return state;
  return { ...state, fast, descriptive, ai, sources, sections };
}

/** The state slices a search answers in: the app's search, and the audio app's own (musicSearch),
 * which runs beside it without touching the query the app's field and address show. */
export type SearchSlice = 'search' | 'musicSearch';

const emptyLane: SearchLane = { status: 'idle', items: [], error: '' };

export const initialSearch: SearchState = {
  query: '',
  generation: 0,
  fast: { ...emptyLane, liveChannels: [], liveProgrammes: [] },
  descriptive: { ...emptyLane, canRetry: false },
  ai: emptyLane,
};

/** How long typing must pause before the slower lanes start. */
const PAUSE_MS = 600;
/** Limit the rate of title requests during rapid input. The first request starts immediately. */
export const SEARCH_INTERVAL_MS = 160;

let lastGeneration = 0;

// Ether remembers the latest generation for a viewer and device after the app exits, and answers a
// lower one empty for some seconds. Every query, on whichever screen and lane, starts above earlier
// visits and keeps advancing when edits share a timestamp.
function nextGeneration(): number {
  lastGeneration = Math.max(Date.now(), lastGeneration + 1);
  return lastGeneration;
}
const MAX_SEARCH_ART_WIDTH = 2560;
/** A unified server that keeps reporting slower lookups pending is asked again at most this often
 * per query; its last answer then stands. */
const MAX_REASKS = 20;

export class Search {
  private controller = new AbortController();
  private pause: ReturnType<typeof setTimeout> | undefined;
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private queued?: { run: () => Promise<unknown>; immediate: boolean };
  private inFlight?: AbortSignal;
  private lastSend = -Infinity;
  private readonly cache = new SearchCache<{ items: Card[]; match?: SearchState['match'] }>();
  private readonly sectionCache = new SearchCache<SearchSection[]>();
  private previewScope = '';
  private confirmed = false;
  /** Typing has paused on this generation: a description search may start. */
  private paused = 0;
  /** The generation a unified-search server answers (its pages and re-asks stay in `auto` mode). */
  private unifiedFor = 0;
  private typeAheadFor = 0;
  private typeAheadGeneration = 0;
  private submitRequested = false;
  private submitted = false;
  private updates: SearchUpdates = { sources: [], deliveries: new Set() };
  /** Re-asks of a pending unified answer for the current generation. */
  private reasks = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  /**
   * Makes each generation's idempotency keys unique to this run and session: a key the server has
   * already seen with another query is refused as reused ("heat" collided with an earlier launch's
   * "inception" when both were generation 2).
   */
  private scope = randomId();
  /** The library every query is kept to (scopeTo), where the server can restrict search to one. */
  private all = false;
  private openReturn?: { query: string; epoch: number; focus: string };
  private scoped: string | undefined;
  private liveRefresh?: AbortController;
  private liveRefreshed?: object;

  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly artWidth: () => number,
    private readonly requestIntervalMs = SEARCH_INTERVAL_MS,
    /** The state slice it answers in: the app's search, or the audio app's (kept to one library). */
    private readonly slice: SearchSlice = 'search',
    private readonly progressCard?: (card: Card) => Card,
    private readonly blockedLibraries?: () => ReadonlySet<string>,
  ) {
    session.onReset(() => {
      this.stopTimers();
      this.controller.abort();
      this.all = false;
      this.openReturn = undefined;
      this.cache.clear();
      this.sectionCache.clear();
      this.previewScope = '';
      this.lastSend = -Infinity;
      this.scope = randomId();
      this.write(() => initialSearch);
    });
    if (slice === 'search') {
      let { home, libraries } = box.get();
      let blocked = this.blockedLibraries?.();
      box.subscribe(() => {
        const state = box.get();
        const nextBlocked = this.blockedLibraries?.();
        if (state.home === home && state.libraries === libraries && blocked === nextBlocked) return;
        // Home clears these slices before Search resets. Only reconcile against a settled read.
        if (state.auth.phase !== 'signed-in' || state.auth.revision !== session.epoch
          || state.home.load !== 'ready' || !state.home.value || state.home.liveChannels === 'checking') return;
        const selected = state.search.library;
        // Home alone can rule out the synthetic Live TV scope. Other changes need a fresh lineup
        // of libraries, so keep the selection through an idle, in-flight or failed libraries read.
        const liveGone = selected === LIVE_TV_DESTINATION_ID && !offersLiveTv(state.home);
        if (selected && !liveGone && (state.libraries.load !== 'ready' || !state.libraries.value)) return;
        ({ home, libraries } = state);
        const visibilityChanged = blocked !== nextBlocked;
        blocked = nextBlocked;
        if ((selected && this.options(state.search).library !== selected) || (visibilityChanged && state.search.query)) {
          this.setQuery(state.search.query, true);
        }
      });
    }
    session.onServerSessionChange?.(id => {
      this.cache.clear();
      this.sectionCache.clear();
      this.previewScope = '';
      if (slice !== 'search') return;
      this.box.update('search', state => {
        const sections = state.sections?.filter(section => section.id !== id);
        return sections?.length !== state.sections?.length ? { ...state, sections } : state;
      });
    });
  }

  private keepLiveResultOrder<T extends { id: string }>(previous: T[], next: T[]): T[] {
    const pending = new Map(next.map(hit => [hit.id, hit]));
    const retained = previous.flatMap(hit => {
      const updated = pending.get(hit.id);
      if (!updated) return [];
      pending.delete(hit.id);
      return [updated];
    });
    return retained.concat([...pending.values()]);
  }

  /** A lineup change replaces the live lane in place, keeping the query, ranks and cursors. */
  watchLineup(watch: (changed: () => void) => () => void): () => void {
    const release = watch(() => { void this.refreshLiveLineup(); });
    return () => {
      release();
      this.liveRefresh?.abort();
    };
  }

  private async refreshLiveLineup(): Promise<void> {
    const { query: text, generation, sections } = this.box.get()[this.slice];
    const query = requestText(text);
    if (!query || sections) return;
    this.liveRefresh?.abort();
    const request = this.liveRefresh = new AbortController();
    const epoch = this.session.epoch;
    const current = () => !request.signal.aborted && epoch === this.session.epoch && this.current(generation);
    try {
      const connection = await this.session.ready();
      if (!current()) return;
      // Ether includes channel and programme hits in the unscoped fast reply.
      const answer = await connection.adapter.search({ query, generation, idempotencyKey: this.session.key() }, request.signal);
      const images = await connection.images();
      if (!current() || answer.generation !== generation) return;
      const live = liveSearch(answer.live, images, Date.now());
      this.liveRefreshed = {};
      this.write(state => ({ ...state, cachedEmpty: undefined, fast: {
        ...state.fast,
        liveChannels: this.keepLiveResultOrder(state.fast.liveChannels, live.liveChannels),
        liveProgrammes: this.keepLiveResultOrder(state.fast.liveProgrammes, live.liveProgrammes),
      } }));
    } catch { /* The last successful result stays available if the refresh fails. */ }
  }

  setAll(all: boolean): void {
    if (this.all === all) return;
    this.all = all;
    const state = this.box.get()[this.slice];
    // A library belongs to the current server. Drop it when opening other servers to the query.
    this.setQuery(state.query, true, all && state.library ? { ...state, library: undefined } : undefined);
  }

  /** Validate the press against the live query and both stored identities before changing server. */
  async openResult(ref: string, open: (card: Card) => void): Promise<void> {
    const state = this.box.get().search;
    const section = state.sections?.find(group => group.results.some(result => result.ref === ref));
    const result = section?.results.find(result => result.ref === ref);
    if (!section || !result) return;
    try {
      const epoch = this.session.epoch;
      const source = this.session.selected();
      const target = this.session.connection(section.id);
      const [sourceTokens, targetTokens] = await Promise.all([this.session.tokens(source), this.session.tokens(target)]);
      const now = this.box.get();
      if (epoch !== this.session.epoch || source !== this.session.selected() || target !== this.session.connection(section.id)
        || now.auth.revision !== epoch || sourceTokens?.viewer.id !== now.auth.viewerId
        || !searchServers(now).some(server => server.id === section.id) || !resultViewer(result, targetTokens?.viewer)
        || !now.search.sections?.some(group => group.results.includes(result))) return;
      if (source !== target) {
        this.session.select(section.id);
        this.openReturn = { query: state.query, epoch: this.session.epoch, focus: resultKey(section.id, result) };
      }
      open(result.card);
    } catch { /* A server or session was removed while opening. */ }
  }

  /** The search screen calls this when it is visible again after opening a title. */
  returnToResults(): string | undefined {
    const saved = this.openReturn;
    const state = this.box.get();
    if (!saved || saved.epoch !== this.session.epoch || state.auth.revision !== saved.epoch || state.auth.phase !== 'signed-in') return;
    this.openReturn = undefined;
    this.all = true;
    this.setQuery(saved.query, true);
    return this.box.get().search.sections ? saved.focus : undefined;
  }

  serverPage(id: string): void {
    const state = this.box.get().search;
    const section = state.sections?.find(group => group.id === id);
    if (!section || section.status === 'loading' || (section.status === 'ready' && !section.nextCursor)) return;
    void this.searchSection(section, requestText(state.query), state.generation);
  }

  private async searchSection(section: SearchSection, query: string, generation: number, replacingFilter = false): Promise<void> {
    const { kind } = this.box.get()[this.slice];
    const signal = this.controller.signal;
    const epoch = this.session.epoch;
    const patch = (change: Partial<SearchSection>) => {
      if (signal.aborted || this.session.epoch !== epoch || !this.current(generation)) return;
      this.write(state => {
        const group = state.sections?.find(entry => entry.id === section.id);
        if (!group || (Object.keys(change) as (keyof SearchSection)[]).every(key => group[key] === change[key])) return state;
        const sections = state.sections!.map(entry => entry === group ? { ...group, ...change } : entry);
        return { ...state, sections, filtering: state.filtering && sections.some(entry => entry.status === 'loading') };
      }, 'section');
    };
    patch({ status: 'loading' });
    try {
      const connection = this.session.connection(section.id);
      const { page, images, viewer, policy } = await searchDeadline(signal, 5000, request =>
        searchServer(connection, query, generation, this.session.key(), section.nextCursor, kind, request));
      if (this.session.connection(section.id) !== connection) return;
      if (section.nextCursor && section.results.some(result => result.viewer !== viewer || result.policy !== policy)) {
        patch({ status: 'failed', results: [], nextCursor: undefined });
        return;
      }
      const old = new Map(section.results.map(result => [resultKey(section.id, result), result]));
      const found = new Map(section.nextCursor ? old : undefined);
      for (const title of page.items) {
        const result = { ref: randomId(), card: card(title, '', images, this.searchArtWidth(), this.searchBackdropWidth()), viewer, policy };
        const key = resultKey(section.id, result);
        if (found.has(key)) continue;
        const previous = old.get(key);
        if (previous?.policy === policy) {
          result.ref = previous.ref;
          result.card = reconcileResults([previous.card], [result.card], false)[0]!;
        }
        found.set(key, previous?.policy === policy && previous.card === result.card ? previous : result);
      }
      patch({ status: 'ready', results: [...found.values()], nextCursor: page.nextCursor });
    } catch (error) {
      patch({ status: error instanceof SearchTimeout ? 'timed-out' : 'failed',
        ...(replacingFilter ? { results: [] } : {}) });
    }
  }

  /** A new query: a new generation, with every lane started again. An empty query clears search.
   * A changed filter bypasses the request interval. */
  setQuery(query: string, immediate = false, changedOptions?: V.SearchOptions): void {
    const previous = this.box.get()[this.slice];
    const text = requestText(query);
    if (!immediate && query !== previous.query && text === requestText(previous.query)) {
      this.write(state => ({ ...state, query }));
      return;
    }
    const generation = nextGeneration();
    const startedAt = searchStartedAt(query);
    markSearchTiming(startedAt, generation, 'store', { queryLength: text.length });
    this.stopTimers();
    this.controller.abort();
    this.controller = new AbortController();
    const { searchLibraries, searchKinds, searchSorts } = this.session.searchCapabilities ?? previous;
    const caps = { searchLibraries, searchKinds, searchSorts };
    const options = this.options(changedOptions ?? previous, caps);
    const filtering = changedOptions !== undefined;
    this.confirmed = false;
    this.typeAheadFor = 0;
    this.submitRequested = false;
    this.submitted = false;
    this.updates = { sources: [], deliveries: new Set() };
    this.reasks = 0;
    if (!text) {
      this.lastSend = -Infinity;
      this.previewScope = '';
      this.write(() => ({ ...initialSearch, ...options, library: undefined, ...caps, query, generation }));
      return;
    }
    const current = this.box.get();
    const servers = this.slice === 'search' && this.all && !options.library
      && current.auth.revision === this.session.epoch ? searchServers(current) : [];
    if (servers.length >= 2) {
      const serverIds = servers.map(server => server.id);
      const scope = JSON.stringify([this.cacheScope(options), serverIds]);
      const keep = filtering && this.previewScope === JSON.stringify([this.cacheScope(previous), serverIds]);
      const key = this.cacheKey(scope, text);
      const cached = this.sectionCache.get(key);
      const sections: SearchSection[] = servers.map(({ id, name, origin }) => {
        const old = previous.sections?.find(section => section.id === id);
        const matches = old && this.previewScope === scope ? new Set(narrowResults(previous.query, text, old.results.map(result => result.card))) : undefined;
        return {
          id,
          name: servers.some(other => other.id !== id && other.name === name) ? `${name} · ${new URL(origin).host}` : name,
          status: 'loading',
          results: (keep ? old?.results : undefined) ?? cached?.find(section => section.id === id)?.results
            ?? old?.results.filter(result => matches?.has(result.card)) ?? [],
        };
      });
      this.previewScope = scope;
      this.write(() => ({ ...initialSearch, ...options, ...caps, query, generation, startedAt, sections, filtering }), 'input');
      this.enqueue(async () => {
        const signal = this.controller.signal;
        await Promise.all(sections.map(section => this.searchSection(section, text, generation, filtering)));
        const live = this.box.get().search.sections;
        if (!signal.aborted && this.current(generation) && live?.length === sections.length && live.every(section => section.status === 'ready')) {
          this.sectionCache.set(key, live);
        }
      }, immediate);
      return;
    }
    this.all = false;
    // A lane the server does not offer says so at once; one it offers waits for typing to pause
    // and for the list to need it.
    const unified = this.offersUnified();
    const liveOnly = this.liveLibrary(options.library);
    const descriptive = !liveOnly && !unified && this.offersDescriptive();
    const scope = this.cacheScope(options);
    const cached = this.cache.get(this.cacheKey(scope, text));
    const previousList = searchList(previous);
    const keep = filtering && this.previewScope === this.cacheScope(previous);
    const narrowed = !keep && this.previewScope !== scope ? [] : requestText(previous.query) === text
      ? previousList.items : narrowResults(previous.query, text, previousList.items);
    const items = requestText(previous.query) === text && narrowed.length ? narrowed : cached?.items ?? narrowed;
    this.previewScope = scope;
    this.write(() => ({
      ...options,
      ...caps,
      query,
      generation,
      refreshing: true,
      filtering,
      sources: keep ? previous.sources : undefined,
      cachedEmpty: cached && !items.length ? true : undefined,
      startedAt,
      match: keep ? previous.match : cached?.match,
      fast: { ...initialSearch.fast, ...(keep ? {
        liveChannels: previous.fast.liveChannels, liveProgrammes: previous.fast.liveProgrammes,
      } : {}), status: 'loading', items },
      descriptive: { ...initialSearch.descriptive, status: descriptive ? 'idle' : 'unavailable' },
      ai: emptyLane,
    }), 'input');
    this.enqueue(() => this.fast(text, generation), immediate);
    if (liveOnly) return;
    // Armed even when no description search is offered yet: the server's features may only be
    // known once the first page is asked (a search opened before home has loaded).
    this.pause = setTimeout(() => {
      this.pause = undefined;
      this.paused = generation;
      this.submitRequested = true;
      this.submitTypeAhead(text, generation);
      this.describeIfWanted(text, generation);
    }, PAUSE_MS);
  }

  /** The kind filter options advertised by the selected server, even before a query is open. */
  availableKinds(): readonly V.SearchKindCapability[] | undefined {
    return this.session.searchCapabilities?.searchKinds ?? this.box.get()[this.slice].searchKinds;
  }

  /** Run a saved search with its query and filters in a single generation.
   * When scoped filters are requested before capabilities have loaded, fetch capabilities
   * first so valid saved filters are not dropped before validation. */
  apply(query: string, options?: Pick<V.SearchOptions, 'kind' | 'library'>): void {
    const text = requestText(query);
    if (!text) return;
    const previous = this.box.get()[this.slice];
    const hasFilter = !!(options?.kind || options?.library);
    const hasCaps = !!(this.session.searchCapabilities ?? previous.searchKinds ?? previous.searchLibraries);
    if (hasFilter && !hasCaps) {
      const api = this.session.selected().adapter;
      const pendingGeneration = nextGeneration();
      this.stopTimers();
      this.controller.abort();
      this.controller = new AbortController();
      const signal = this.controller.signal;
      this.write(state => ({ ...state, query, generation: pendingGeneration, refreshing: true }));
      void capabilitiesOf(api).catch(() => undefined).then(fetched => {
        if (signal.aborted || !this.current(pendingGeneration)) return;
        if (fetched && !this.session.searchCapabilities) {
          const { searchSorts, searchKinds, searchLibraries } = fetched;
          this.write(search => ({ ...search, searchSorts, searchKinds, searchLibraries }));
        }
        const current = this.box.get()[this.slice];
        this.setQuery(query, true, { ...current, kind: options?.kind, library: options?.library });
        this.submit(query);
      });
      return;
    }
    this.setQuery(query, true, { ...previous, kind: options?.kind, library: options?.library });
    this.submit(query);
  }

  /** Keyboard Search or Enter promotes the active generation and asks for supplemental results. */
  submit(query = this.box.get()[this.slice].query): void {
    const text = requestText(query);
    if (!text) return;
    if (requestText(this.box.get()[this.slice].query) !== text) this.setQuery(query, true);
    if (this.sendTimer) {
      clearTimeout(this.sendTimer);
      this.sendTimer = undefined;
    }
    if (this.queued) {
      this.queued.immediate = true;
      this.sendQueued();
    }
    this.submitRequested = true;
    this.submitTypeAhead(text, this.box.get()[this.slice].generation);
  }

  private submitTypeAhead(query: string, generation: number): void {
    const state = this.box.get()[this.slice];
    if (this.typeAheadFor !== generation || this.submitted || state.fast.status !== 'ready' || this.liveLibrary(state.library)) return;
    this.submitted = true;
    this.enqueue(() => this.fast(query, generation, undefined, 'submit'), true);
  }

  private enqueue(run: () => Promise<unknown>, immediate: boolean): void {
    this.queued = { run, immediate };
    this.sendQueued();
  }

  private sendQueued(): void {
    if (this.inFlight || !this.queued) return;
    const { run, immediate } = this.queued;
    const delay = this.lastSend + this.requestIntervalMs - Date.now();
    if (!immediate && delay > 0) {
      this.sendTimer = setTimeout(() => {
        this.sendTimer = undefined;
        this.sendQueued();
      }, delay);
      return;
    }
    this.queued = undefined;
    const signal = this.controller.signal;
    this.inFlight = signal;
    this.lastSend = Date.now();
    const finish = () => {
      signal.removeEventListener('abort', finish);
      if (this.inFlight !== signal) return;
      this.inFlight = undefined;
      this.sendQueued();
    };
    // Some preparatory work shares promises with other store callers. It can outlive a
    // cancelled query, but its completion must not dictate when the latest query can send.
    signal.addEventListener('abort', finish, { once: true });
    void run().finally(finish);
  }

  private tileWidth?: number;

  /** The host's search-grid cell width in physical pixels. */
  setTileWidth(width: number): void {
    if (Number.isFinite(width) && width > 0) this.tileWidth = Math.ceil(width);
  }

  private searchArtWidth(): number {
    return this.tileWidth === undefined ? Math.min(this.artWidth(), MAX_SEARCH_ART_WIDTH) : Math.min(3600, this.tileWidth * 6);
  }

  private searchBackdropWidth(): number {
    return this.tileWidth === undefined ? this.searchArtWidth() : Math.min(600, this.tileWidth);
  }

  private cacheScope({ library, sort, direction, kind }: V.SearchOptions): string {
    return JSON.stringify([this.session.epoch, this.scoped, library, sort, direction, kind, this.searchArtWidth()]);
  }

  private cacheKey(scope: string, query: string): string {
    return JSON.stringify([scope, requestText(query)]);
  }

  private remember(query: string): void {
    const state = this.box.get()[this.slice];
    const list = searchList(state);
    if (state.refreshing || list.state !== 'ready' || state.fast.liveChannels.length || state.fast.liveProgrammes.length) return;
    this.cache.set(this.cacheKey(this.cacheScope(state), query), {
      items: list.items, match: list.byDescription ? 'description' : state.match,
    });
  }

  /** Start the description search once typing has paused, if the list will show it. */
  private describeIfWanted(query: string, generation: number): void {
    const state = this.box.get()[this.slice];
    if (this.paused !== generation || !this.current(generation) || state.descriptive.status !== 'idle') return;
    if (wantsDescription(query, state.fast)) void this.descriptive(query, generation);
  }

  private liveLibrary(library: string | undefined): boolean {
    return this.slice === 'search' && !!library &&
      manageableLibraries(this.box.get()).some(item => item.id === library && item.kind === 'live');
  }

  /** Accept advertised options and the local guide destination. */
  private options(value: V.SearchOptions, caps = this.session.searchCapabilities ?? this.box.get()[this.slice]): V.SearchOptions {
    const selected = this.scoped ?? value.library;
    const state = this.box.get();
    const libraries = selected && caps?.searchLibraries
      ? this.slice === 'search' ? manageableLibraries(state) : state.libraries.value
      : undefined;
    const library = libraries?.find(item => item.id === selected)
      ?? (selected === LIVE_TV_DESTINATION_ID ? libraries?.find(item => item.kind === 'live') : undefined);
    const sort = caps?.searchSorts?.find(s => s.id === value.sort) ?? caps?.searchSorts?.[0];
    return {
      ...(library ? { library: library.id } : {}),
      ...(sort ? { sort: sort.id, ...(sort.directions.length ? { direction: sort.directions.includes(value.direction!) ? value.direction : sort.directions[0] } : {}) } : {}),
      ...(caps?.searchKinds?.some(k => (typeof k === 'string' ? k : k.id) === value.kind) ? { kind: value.kind } : {}),
    };
  }

  setOptions(change: V.SearchOptions): void {
    const state = this.box.get()[this.slice];
    const options = this.options({ ...state, ...change });
    if (state.sort === options.sort && state.direction === options.direction && state.kind === options.kind && state.library === options.library) return;
    this.setQuery(state.query, true, options);
  }

  /** Clear the filters in one generation, keeping the open query. */
  clearFilters(): void {
    const state = this.box.get()[this.slice];
    const options = this.options({});
    if (!this.all && state.sort === options.sort && state.direction === options.direction && !state.kind && state.library === options.library) return;
    this.all = false;
    this.setQuery(state.query, true, options);
  }

  /** The list's next page, from the lane the list shows. Each cursor belongs to its lane and generation. */
  more(): void {
    const state = this.box.get()[this.slice];
    if (this.queued || (state.refreshing && this.typeAheadFor !== state.generation)) return;
    const lane = searchList(state).more;
    if (!lane) return;
    if (!state[lane].nextCursor || state[lane].loadingMore) return;
    this.patch(lane, { loadingMore: true });
    if (lane === 'fast') this.enqueue(() => this.fast(requestText(state.query), state.generation, state.fast.nextCursor), true);
    else void this.descriptive(requestText(state.query), state.generation, state.descriptive.nextCursor);
  }

  /**
   * Which lanes this generation runs, decided once its first page is asked, from the server's
   * features (asked for here when home has not loaded them yet): a unified server's one list, or
   * the fast lane with a description fallback where it is offered. Undefined when the query moved on.
   */
  private async lanes(api: ServerAdapter, generation: number, signal: AbortSignal): Promise<boolean | undefined> {
    const known = this.session.features;
    const fetched = known ? undefined : await capabilitiesOf(api).catch(() => undefined);
    const features = known ?? fetched?.features;
    if (signal.aborted || !this.current(generation)) return undefined;
    // The controls too, when home has not brought them yet (the request itself went without).
    if (fetched && !this.session.searchCapabilities) {
      const { searchSorts, searchKinds, searchLibraries } = fetched;
      this.write(search => ({ ...search, searchSorts, searchKinds, searchLibraries }));
    }
    const feature = features?.typeAheadSearch;
    const typeAhead = feature?.available === true && feature.version === 1 && hasTypeAheadSearch(api);
    this.typeAheadFor = typeAhead ? generation : 0;
    const unified = !typeAhead && !!features?.unifiedSearch?.available && hasUnifiedSearch(api);
    const describes = !typeAhead && !unified && !this.liveLibrary(this.box.get()[this.slice].library)
      && !!features?.descriptiveSearch.available && hasDescriptiveSearch(api);
    this.unifiedFor = unified ? generation : 0;
    const status = this.box.get()[this.slice].descriptive.status;
    if (status === 'idle' || status === 'unavailable') this.patch('descriptive', { status: describes ? 'idle' : 'unavailable' });
    return unified;
  }

  /** The selected server ranks one list itself: stated in its features and implemented by its adapter. */
  private offersUnified(): boolean {
    return !!this.session.features?.unifiedSearch?.available && hasUnifiedSearch(this.session.selected().adapter);
  }

  /** The selected server offers descriptive search: stated in its features and implemented by its adapter. */
  private offersDescriptive(): boolean {
    return !!this.session.features?.descriptiveSearch.available && hasDescriptiveSearch(this.session.selected().adapter);
  }

  clear(): void {
    this.openReturn = undefined;
    this.setQuery('');
  }

  /**
   * Keep every query to one library (the audio app's search); `undefined` lets go. The scope is
   * asked for only where the server can restrict search (searchLibraries) to a library it lists;
   * elsewhere queries go unscoped and the state's `library` stays unset, so the view can tell and
   * keep to the library's own kinds itself. A changed scope starts the open query again.
   */
  scopeTo(library: string | undefined): void {
    if (this.scoped === library) return;
    this.scoped = library;
    const { query } = this.box.get()[this.slice];
    if (requestText(query)) this.setQuery(query, true);
  }

  private current(generation: number): boolean {
    return this.box.get()[this.slice].generation === generation;
  }

  private async fast(query: string, generation: number, cursor?: string, phase: 'initial' | 'reask' | 'submit' = 'initial'): Promise<void> {
    const epoch = this.session.epoch;
    const signal = this.controller.signal;
    const liveAtStart = this.liveRefreshed;
    const liveResults = (results: V.SearchResponse['live'], images: Awaited<ReturnType<Connection['images']>>) => {
      const live = this.box.get()[this.slice].fast;
      return liveAtStart === this.liveRefreshed
        ? liveSearch(results, images, Date.now())
        : { liveChannels: live.liveChannels, liveProgrammes: live.liveProgrammes };
    };
    let connection: Connection | undefined;
    try {
      connection = await this.session.ready();
      if (!this.current(generation) || signal.aborted) return;
      const api = connection.adapter;
      const unified = cursor || phase !== 'initial' ? this.unifiedFor === generation : await this.lanes(api, generation, signal);
      if (unified === undefined) return;
      // Read once the server's controls are known (lanes asks for them when home has not), so a
      // first query still goes scoped; the state says which library it went to.
      const asked = this.box.get()[this.slice];
      const options = this.options(asked, this.session.searchCapabilities ?? asked);
      if (this.box.get()[this.slice].library !== options.library) this.write(search => ({ ...search, library: options.library }));
      const liveOnly = this.liveLibrary(options.library);
      // A first page is asked once per generation; asking again (a pending answer) is a new request.
      const idempotencyKey = cursor || phase !== 'initial' ? this.session.key() : `search-${this.scope}-${generation}`;
      // Live hits are returned alongside an unscoped fast page, independently of its title filters.
      const request = { ...(liveOnly ? {} : options), query, generation, cursor, idempotencyKey };
      const trace = (event: string, fields?: Record<string, number | string | boolean>) => markSearchTiming(asked.startedAt, generation, event, fields);
      if (this.typeAheadFor === generation && hasTypeAheadSearch(api)) {
        const intent = phase === 'submit' || (cursor && this.submitted) ? 'submitted' : 'typing';
        if (phase === 'initial' && !cursor) this.typeAheadGeneration = nextGeneration();
        const wireGeneration = this.typeAheadGeneration;
        trace('send', { phase, mode: 'typeahead' });
        const result = await api.searchTypeAhead({ ...request, generation: wireGeneration, intent }, signal);
        trace('response', { count: result.items.length, pending: !!result.updates });
        if (signal.aborted || !this.current(generation) || result.generation !== wireGeneration) return;
        const images = await connection.images();
        if (signal.aborted || !this.current(generation)) return;
        const date = this.dateDisplay(options.library);
        const project = (title: V.TypeAheadCard) => typeAheadCard(title, this.searchArtWidth(), images, date, this.searchBackdropWidth());
        if (phase !== 'submit') {
          const live = liveResults(result.live, images);
          this.write(state => {
            const items = reconcileResults(state.fast.items, liveOnly ? [] : result.items.map(project), !!cursor);
            this.updates = mergeSearchUpdates(this.updates, items, [], project);
            return {
              ...state,
              typeAhead: true,
              filtering: false,
              ...(liveOnly ? { refreshing: false } : {}),
              cachedEmpty: items.length || live.liveChannels.length || live.liveProgrammes.length ? undefined : state.cachedEmpty,
              match: liveOnly ? undefined : result.match ?? (cursor ? state.match : items.length ? 'title' : 'none'),
              sources: state.sources && this.updates.sources,
              fast: { ...state.fast, ...live, status: 'ready', items, nextCursor: liveOnly ? undefined : result.nextCursor, loadingMore: false, error: '' },
            };
          });
          if (liveOnly) this.remember(query);
          else if (!cursor && this.submitRequested) this.submitTypeAhead(query, generation);
        } else if (result.updates?.sources.length) {
          this.updates = { deliveries: new Set(), sources: result.updates.sources.map(source => ({ ...source, state: 'loading', items: [] })) };
          this.write(state => ({ ...state, cachedEmpty: undefined, sources: this.updates.sources }));
          void this.pollUpdates(api, result.updates.handle, generation, signal, project);
        } else this.finishTypeAhead(query);
        return;
      }
      trace('send', { phase, mode: unified ? 'auto' : 'fast' });
      const result = await (unified && !liveOnly && hasUnifiedSearch(api) ? api.searchAuto(request, signal) : api.search(request, signal));
      trace('response', { count: result.items.length, pending: result.state === 'pending', retrySeconds: result.retry?.afterSeconds ?? 0 });
      if (signal.aborted || !this.current(generation) || result.generation !== generation) return;
      const images = await connection.images();
      if (signal.aborted || !this.current(generation) || result.generation !== generation) return;
      const live = liveResults(result.live, images);
      const dateDisplay = this.dateDisplay(options.library);
      const items = liveOnly ? [] : result.items.map(title => card({ ...title, dateDisplay: title.dateDisplay ?? (dateDisplay === 'date' ? 'date' : undefined) }, '', images, this.searchArtWidth(), this.searchBackdropWidth()));
      trace('projected', { count: items.length });
      if (unified && !liveOnly && !cursor) return this.ranked(query, generation, result, items, live);
      this.write(state => ({
        ...state,
        refreshing: false,
        filtering: false,
        sources: undefined,
        cachedEmpty: undefined,
        fast: { status: 'ready', items: reconcileResults(state.fast.items, items, !!cursor), nextCursor: liveOnly ? undefined : result.nextCursor, loadingMore: false, error: '', ...live },
      }));
      if (!cursor) {
        this.describeIfWanted(query, generation);
        this.remember(query);
      }
    } catch (error) {
      if (signal.aborted || epoch !== this.session.epoch || !this.current(generation)) return;
      if (cursor && this.typeAheadFor === generation && error instanceof VelaError
        && error.status === 409 && error.detail.code === 'cursor_expired') {
        const submitted = this.submitted;
        this.setQuery(query, true);
        if (submitted) this.submit(query);
        return;
      }
      if (phase === 'submit') {
        this.finishTypeAhead(query);
        return;
      }

      if (connection && await this.session.relocatePlex?.(connection, epoch, error, signal)) return;
      if (!signal.aborted && epoch === this.session.epoch && this.current(generation)) {
        this.write(state => ({
          ...state, refreshing: false, filtering: false, cachedEmpty: undefined,
          sources: state.filtering ? undefined : state.sources,
          fast: { ...(state.filtering ? initialSearch.fast : state.fast), loadingMore: false, status: !state.filtering && state.fast.items.length ? 'ready' : 'failed', error: message(error) },
        }));
      }
    }
  }

  private finishTypeAhead(query: string): void {
    this.write(state => ({ ...state, refreshing: false, cachedEmpty: undefined }));
    this.remember(query);
  }

  private async pollUpdates(
    api: TypeAheadSearch, handle: string, generation: number, signal: AbortSignal,
    project: (title: V.TypeAheadCard) => Card, after?: string, failures = 0,
  ): Promise<void> {
    while (!signal.aborted && this.current(generation)) {
      // One request owns the aggregate cursor. A missing or expired handle closes its sections.
      let answer: V.TypeAheadUpdatesResponse | undefined;
      try {
        answer = await searchDeadline(signal, 18_000, request => api.searchUpdates(handle, after, request));
        failures = 0;
      } catch (error) {
        if (signal.aborted || !this.current(generation)) return;
        const gone = error instanceof VelaError && (error.status === 404 || error.status === 410);
        if (!gone && failures < 2) {
          this.later(200 * (failures + 1), generation, () => void this.pollUpdates(api, handle, generation, signal, project, after, failures + 1));
          return;
        }
      }
      if (signal.aborted || !this.current(generation)) return;
      const state = this.box.get()[this.slice];
      const matching = answer?.generation === this.typeAheadGeneration ? answer : undefined;
      const terminal = !matching || matching.terminal;
      this.updates = mergeSearchUpdates(this.updates, state.fast.items, matching?.batches ?? [], project, terminal);
      if (terminal || this.updates.sources !== state.sources) this.write(current => ({
        ...current,
        sources: this.updates.sources,
        ...(terminal ? { refreshing: false, cachedEmpty: undefined } : {}),
      }), 'updates');
      if (terminal) {
        this.remember(state.query);
        return;
      }
      after = matching?.after ?? after;
    }
  }

  private async descriptive(query: string, generation: number, cursor?: string): Promise<void> {
    const epoch = this.session.epoch;
    const signal = this.controller.signal;
    let connection: Connection | undefined;
    try {
      const options = this.options(this.box.get()[this.slice]);
      connection = await this.session.ready();
      if (!this.current(generation) || signal.aborted) return;
      const api = connection.adapter;
      if (!hasDescriptiveSearch(api)) {
        this.patch('descriptive', { status: 'unavailable' });
        return;
      }
      if (!cursor) this.patch('descriptive', { status: 'loading', canRetry: false });
      const result = await api.searchByDescription({ ...options, query, generation, cursor, idempotencyKey: this.session.key() }, signal);
      const images = await connection.images();
      if (signal.aborted || !this.current(generation) || result.generation !== generation) return;
      const dateDisplay = this.dateDisplay(options.library);
      const items = result.items.map(title => card({ ...title, dateDisplay: title.dateDisplay ?? (dateDisplay === 'date' ? 'date' : undefined) }, '', images, this.searchArtWidth(), this.searchBackdropWidth()));
      this.patch('descriptive', { nextCursor: result.nextCursor, loadingMore: false });
      this.described(query, generation, result.descriptive, cursor ? [...this.box.get()[this.slice].descriptive.items, ...items] : items, cursor);
    } catch (error) {
      if (signal.aborted || epoch !== this.session.epoch || !this.current(generation)) return;
      if (connection && await this.session.relocatePlex?.(connection, epoch, error, signal)) return;
      if (!signal.aborted && epoch === this.session.epoch && this.current(generation)) {
        this.patch('descriptive', { loadingMore: false, status: 'failed', error: message(error), canRetry: false });
      }
    }
  }

  /** Show the first useful answer and preserve confirmed card positions during refinement. */
  private ranked(query: string, generation: number, result: V.SearchResponse, items: Card[], live: Pick<SearchState['fast'], 'liveChannels' | 'liveProgrammes'>): void {
    const retry = result.retry;
    const pending = result.state === 'pending' && retry?.allowed === true && this.reasks < MAX_REASKS;
    const described = result.descriptive?.state;
    const describing = described === 'pending' || described === 'busy' || described === 'partial';
    const descriptionRetry = result.descriptive?.retry;
    const descriptionStatus = !described ? 'unavailable' : pending && describing ? 'loading'
      : described === 'failed' || (describing && !descriptionRetry?.allowed) ? 'failed' : 'ready';
    this.write(search => {
      const next = pending && items.length === 0 && !search.filtering ? search.fast.items : reconcileResults(search.fast.items, items, this.confirmed);
      const hasResults = next.length > 0 || live.liveChannels.length > 0 || live.liveProgrammes.length > 0;
      const status = !pending || hasResults ? 'ready' : 'loading';
      const nextCursor = pending ? undefined : result.nextCursor;
      const match = result.match ?? (next.length ? 'title' : 'none');
      const cachedEmpty = pending && !hasResults ? search.cachedEmpty : undefined;
      const before = search.fast;
      const sameLive = (before.liveChannels.length || live.liveChannels.length || before.liveProgrammes.length || live.liveProgrammes.length)
        ? JSON.stringify([before.liveChannels, before.liveProgrammes]) === JSON.stringify([live.liveChannels, live.liveProgrammes]) : true;
      const sameFast = before.status === status && before.items === next && before.nextCursor === nextCursor
        && !before.loadingMore && !before.error && sameLive;
      const sameDescription = search.descriptive.status === descriptionStatus && !search.descriptive.canRetry;
      if (!search.filtering && sameFast && sameDescription && search.refreshing === pending && search.cachedEmpty === cachedEmpty && search.match === match) return search;
      return {
        ...search, refreshing: pending, filtering: false, cachedEmpty, match,
        sources: undefined,
        fast: sameFast ? before : { status, items: next, nextCursor, error: '', ...live },
        descriptive: sameDescription ? search.descriptive : { ...search.descriptive, status: descriptionStatus, canRetry: false },
      };
    }, 'auto');
    this.confirmed ||= items.length > 0;
    if (descriptionStatus === 'failed' && descriptionRetry?.allowed) {
      this.later(retryDelay(descriptionRetry), generation, () => this.patch('descriptive', { canRetry: true }));
    }
    if (pending) {
      this.reasks++;
      this.later(retryDelay(retry), generation, () => this.enqueue(() => this.fast(query, generation, undefined, 'reask'), true));
    } else this.remember(query);
  }

  /** The lane's honest state for an answer, asking again while the server keeps working and allows it. */
  private described(query: string, generation: number, state: V.DescriptiveSearchState | undefined, items: Card[], cursor?: string): void {
    const status = state?.state ?? 'ready';
    const allowed = state?.retry?.allowed === true;
    const wait = retryDelay(state?.retry);
    const still = status === 'pending' || status === 'busy';
    if (status === 'failed' || (still && !allowed)) {
      this.patch('descriptive', { status: 'failed', items, error: '', canRetry: false });
      if (allowed) this.later(wait, generation, () => this.patch('descriptive', { canRetry: true }));
      return;
    }
    // While the server keeps working and will be asked again, the lane keeps waiting rather than
    // showing each partial answer in turn; the final answer (or the last one allowed) shows once.
    const more = (still || status === 'partial') && allowed;
    if (more) this.patch('descriptive', { status: 'loading', error: '', canRetry: false });
    else this.patch('descriptive', { status: 'ready', items, error: '', canRetry: false });
    if (more) this.later(wait, generation, () => void this.descriptive(query, generation, cursor));
    else if (!cursor) this.remember(query);
  }

  /** Ask the descriptive lane again, once the server has allowed it (a unified server: the whole list). */
  retryDescriptive(): void {
    const { query, generation, descriptive, match } = this.box.get()[this.slice];
    const text = requestText(query);
    if (!text || !descriptive.canRetry) return;
    if (match !== undefined) {
      this.write(state => ({
        ...state,
        refreshing: true,
        descriptive: { ...state.descriptive, status: 'loading', canRetry: false },
      }));
      this.enqueue(() => this.fast(text, generation, undefined, 'reask'), true);
    } else void this.descriptive(text, generation);
  }

  private later(ms: number, generation: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.current(generation)) run();
    }, ms);
    this.timers.add(timer);
  }

  private dateDisplay(library: string | undefined): 'year' | 'date' {
    return this.box.get().libraries.value?.find(item => item.id === library)?.dateDisplay ?? 'year';
  }

  private stopTimers(): void {
    this.liveRefresh?.abort();
    if (this.pause) clearTimeout(this.pause);
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    this.queued = undefined;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.pause = undefined;
  }

  refreshProgress(): void {
    this.write(state => state);
  }

  private visibleResults(state: SearchState): SearchState {
    const support = this.session.librarySupport;
    if (!support) return state;
    const blocked = this.blockedLibraries?.();
    const visible = (card: Card) => canOpenCard(support, card, blocked);
    const lane = <T extends { items: Card[] }>(value: T): T => {
      const items = value.items.filter(visible);
      return items.length === value.items.length ? value : { ...value, items };
    };
    const sources = state.sources?.map(lane);
    const selected = this.box.get().servers.selectedId;
    const sections = state.sections?.map(section => {
      const results = section.results.filter(({ card }) => canOpenCard(support, card, section.id === selected ? blocked : undefined));
      return results.length === section.results.length ? section : { ...section, results };
    });
    let fast = lane(state.fast);
    if (!canOpenExperience(support, 'live') && (fast.liveChannels.length || fast.liveProgrammes.length)) {
      fast = { ...fast, liveChannels: [], liveProgrammes: [] };
    }
    const descriptive = lane(state.descriptive);
    const ai = lane(state.ai);
    if (fast === state.fast && descriptive === state.descriptive && ai === state.ai
      && !sources?.some((source, index) => source !== state.sources?.[index])
      && !sections?.some((section, index) => section !== state.sections?.[index])) return state;
    return { ...state, fast, descriptive, ai, sources, sections };
  }

  private write(change: (state: SearchState) => SearchState, reason = 'lane'): void {
    const apply = (state: SearchState) => {
      const next = this.visibleResults(change(state));
      return this.progressCard ? searchProgress(next, this.progressCard, this.box.get().servers.selectedId) : next;
    };
    if (!searchProfileEnabled) {
      this.box.update(this.slice, apply);
      return;
    }
    const before = this.box.get()[this.slice];
    const started = performance.now();
    this.box.update(this.slice, apply);
    const after = this.box.get()[this.slice];
    markSearchTiming(after.startedAt, after.generation, 'store-write', {
      reason, changed: after !== before, publishMs: Math.round(performance.now() - started),
    });
  }

  private patch<K extends 'fast' | 'descriptive'>(lane: K, change: Partial<SearchState[K]>): void {
    this.write(search => {
      const current = search[lane];
      if ((Object.keys(change) as (keyof SearchState[K])[]).every(key => current[key] === change[key])) return search;
      return { ...search, [lane]: { ...current, ...change } };
    });
  }
}
