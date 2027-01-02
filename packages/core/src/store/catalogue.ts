// The catalogue beyond home: a title's details and related rows, a library browsed with a sort
// and filters, and a collection read page by page. Each is kept by key for the current session
// and dropped when the session or server changes.
import type * as V from '../wire';
import type { CollectionOrder } from '../adapter';
import { isEtherNetwork } from '../adapter/ether/network-id';
import { mediaClass } from '../media';
import { libraryBrowseFacets, libraryCardArtwork } from '../library-presentation';
import { pluginLevelsOf, type PluginLevels } from '../plugin-levels';
import { ClientLaunchPreparation, clientLaunchTitleAction } from '../client-launch';
import { VelaError } from '../adapter/errors';
import { hasTitleManagement, hasTitleOpening } from '../adapter/capabilities';
import { hasClientAppLaunch, hasSeasonEpisodes, hasLibraryLevels, type LibraryLevels } from '../adapter/capabilities';
import { trailerEmbedAllowed } from '../trailer-embed';
import { capabilitiesOf } from '../adapter/advertise';
import { hasDiscMenus, supportsDiscMenu } from '../adapter/capabilities';
import { hasLibraryFacets, hasLibraryJumpIndex, hasLibraryJumpKeys, supportsLibraryBrowse, hasLibraryLive, hasLibraryRecommendations, hasPersonFilmography, hasVersions } from '../adapter/capabilities';
import { personDates } from '../discovery/person-date';
import { adoptRows, refreshRows } from '../discovery/progress';
import { artworkURL, type Images } from '../discovery/artwork';
import { detailModel, entry, feedRow, knownPlaybackDuration, libraryLiveCard, pluginVideoItem, withDateDisplay, withPluginChildren } from '../discovery/models';
import { detailCard, detailWatched, recorded, watchedProgressCard, watchedCard, type Watched } from '../discovery/progress';
import type { Card, Choice, CollectionModel, CollectionRowsModel, DetailModel, LibraryJumpBucket, LibraryLiveModel, LibraryModel, Row } from '../models';
import type { Connection } from '../adapter/connection';
import { msg } from '../i18n';
import { Lane } from './lane';
import { PendingTitles } from './pending';
import type { Session } from './session';
import { failed, idle, loading, ready, StateBox, type Loadable } from './state';
import type { Home } from './home';
import type { VelaState } from './index';
import { optimisticTitleWatch, optimisticWatchState, watchRow, type Change } from './watch-state';
import { WATCHLIST_ID } from '../watchlist';
import { adjustWatchlist, watchlistAvailable } from './watchlist';
import { readRetryDelay, wait, withReadRetry, type ReadRetryOptions } from './read-retry';
import { HOME_REFRESH_FAILURE_FLOOR_MS, HOME_REFRESH_SPACING_MS, WATCH_WRITE_MS } from './home';

/** A library view: sort, direction and filters; absent fields are the server's defaults. */
export interface LibraryQuery {
  tab?: string;
  query?: string;
  facets?: Record<string, string[]>;
  collectionId?: string;
  sort?: V.LibrarySort;
  direction?: V.SortDirection;
  kind?: V.TitleKind;
  availability?: V.WatchlistAvailability;
  genre?: string;
  year?: number;
  played?: boolean;
  favorite?: boolean;
  /** Zero-based starting offset for a letter-jumped library window (absent or 0 from the start). */
  start?: number;
  /** Titles per page, when the view asks other than 100 (the music app's albums asks 50). */
  limit?: number;
}

/** Whether a title detail page needs shelves from the rows endpoint. */
export function needsRelatedRows(detail: DetailModel | undefined): boolean {
  return !!detail && !detail.relatedPending && !detail.relatedFromTitle && !detail.pluginContainer && !detail.related.length;
}

function normalizedStart(start: number | undefined): number | undefined {
  return typeof start === 'number' && Number.isSafeInteger(start) && start > 0 ? start : undefined;
}

/** The key a library view is kept under in state (`state.library`). */
export function libraryKey(id: string, query: LibraryQuery): string {
  const { tab, sort, direction, kind, availability, genre, year, played, favorite, collectionId, limit } = query;
  const start = normalizedStart(query.start);
  const facets = Object.entries(query.facets ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([field, values]) => [field, [...new Set(values)].sort()]);
  const key: unknown[] = [id, tab, sort, direction, kind, genre, year, played, favorite, collectionId, query.query, facets];
  if (limit !== undefined || start !== undefined) key.push(limit);
  if (start !== undefined) key.push(start);
  if (availability !== undefined) key.push(availability);
  return JSON.stringify(key);
}

/** Where a library window starts: a numeric offset, and on a keyed server the bucket key with it. */
interface LibraryJump { start?: number; from?: string; total?: number }

/** A listing a bucket key can start: no search, filter, tab or collection, sorted by title ascending
 * as asked or, when the query leaves it out, as the library sorts by default. */
function keyedJumpQuery(query: Omit<LibraryQuery, 'start'>, defaults: { sort?: string; direction?: string }): boolean {
  // Any filter present, even an empty search, is sent with the read, and the server refuses `from` with it.
  if (query.query !== undefined || query.kind !== undefined || query.genre !== undefined || query.year !== undefined
    || query.played !== undefined || query.favorite !== undefined || query.collectionId !== undefined || query.tab !== undefined
    || Object.values(query.facets ?? {}).some(values => values.length)) return false;
  return (query.sort ?? defaults.sort) === 'title' && (query.direction ?? defaults.direction) === 'asc';
}

const PAGE = 100;
/** Reads of a title page after watching, before the server's answer stands as it is. */
const RECONCILE_ATTEMPTS = 3;
const INCOMPLETE_SEASON = new Error('Season episodes are not ready');

function preserveSeasonCounts(model: DetailModel, previous?: DetailModel): DetailModel {
  if (!previous?.seasons.length || !model.seasons.length) return model;
  const counts = new Map(previous.seasons.map(season => [season.id, season.itemCount]));
  return { ...model, seasons: model.seasons.map(season => {
    const count = counts.get(season.id);
    return season.itemCount === undefined && count !== undefined ? { ...season, itemCount: count } : season;
  }) };
}

interface PageRows {
  rows: Row[];
  collection?: CollectionRowsModel;
}

interface HeldPart<T = unknown> {
  epoch: number;
  progressRevision: number;
  load: 'loading' | 'ready' | 'failed';
  value?: T;
  readAt?: number;
}

const collectionRowsKey = (id: string, row: string) => `rows\u0000${JSON.stringify(['collection', id, row])}`;

/** Waits between the reads of an open title whose versions are still being found: about a minute in all. */
const LATER_VERSION_READS_MS = [4_000, 5_000, 8_000, 15_000, 25_000];

export class Catalogue {
  private readonly launchPreparation = new ClientLaunchPreparation();
  private progressEpoch = -1;
  private readonly progress = new Map<string, Watched>();

  prepareClientApp(id: string, parentOrigin?: string): (() => void) | undefined {
    return this.launchPreparation.prepare(this.launchKey(id, parentOrigin), signal => this.launchClientApp(id, { parentOrigin, intent: 'prefetch' }, signal));
  }

  claimClientAppPreparation(id: string, parentOrigin?: string): void {
    this.launchPreparation.claim(this.launchKey(id, parentOrigin));
  }

  private launchKey(id: string, parentOrigin?: string): string {
    return JSON.stringify([this.session.epoch, parentOrigin, id]);
  }

  async launchClientApp(id: string, request: V.ClientLaunchRequest, signal?: AbortSignal, usePrepared = false): Promise<V.ClientLaunch & { intent: 'play' | 'prefetch' }> {
    const epoch = this.session.epoch;
    const { adapter } = await this.session.ready();
    if (!this.platformLaunchesApps || !hasClientAppLaunch(adapter)) throw new Error('Interactive apps are unavailable');
    this.session.check(epoch, 'client launch');
    if (usePrepared && !request.retry) {
      const prepared = await this.launchPreparation.take(this.launchKey(id, request.parentOrigin), signal);
      this.session.check(epoch, 'client launch');
      if (prepared) return { ...prepared, intent: 'prefetch' };
    }
    const intent = request.intent ?? 'play';
    const launch = await adapter.launchClientApp(id, { ...request, intent }, signal);
    this.session.check(epoch, 'client launch');
    return { ...launch, intent };
  }

  progressCard = (card: Card): Card => {
    const watched = this.progressEpoch === this.session.epoch ? this.progress.get(card.id) : undefined;
    if (!watched || Date.parse(card.lastViewedAt ?? '') > Date.parse(watched.viewedAt ?? '')) return card;
    return watchedProgressCard(card, watched);
  };

  private projectDetail(model: DetailModel, answer: V.TitleDetail): DetailModel {
    const cards = [...model.title, ...model.episodes, ...(model.nextUp ?? [])];
    const wire = new Map([answer.title, ...(answer.episodes ?? []), ...(answer.nextUp ? [answer.nextUp] : [])]
      .map(title => [title.id, title]));
    for (const card of cards) {
      const watched = this.progress.get(card.id);
      if (!watched || this.progressCard(card) === card) continue;
      const persisted = wire.get(card.id)?.watch;
      const durationSeconds = !watched.pending && persisted?.positionSeconds === watched.positionSeconds
        ? knownPlaybackDuration(persisted.durationSeconds) ?? watched.durationSeconds : watched.durationSeconds;
      model = detailWatched(model, { ...watched, durationSeconds });
    }
    return model;
  }

  async titleVersions(id: string, signal?: AbortSignal): Promise<V.TitleVersions | null> {
    const { adapter } = await this.session.ready();
    const capabilities = await capabilitiesOf(adapter);
    if (capabilities.features.versions?.available !== true || !hasVersions(adapter)) return null;
    const answer = await this.retrying(() => adapter.titleVersions(id), signal);
    const feature = capabilities.features.discMenus;
    const canOpenDisc = hasDiscMenus(adapter, feature);
    return { ...answer, versions: answer.versions.map(version =>
      version.disc && !(canOpenDisc && supportsDiscMenu(feature, version.disc))
        ? { ...version, disc: undefined }
        : version) };
  }
  /** Reads an open title's versions again while the server may still be finding them. Answers once there
   * is a choice, or null when the reads are used up or the page closed. */
  async laterTitleVersions(id: string, signal?: AbortSignal): Promise<V.TitleVersions | null> {
    const { adapter } = await this.session.ready();
    if (!hasVersions(adapter) || !adapter.findsVersionsLater) return null;
    const epoch = this.session.epoch;
    const sleep = this.retryOptions.sleep ?? wait;
    for (const delay of LATER_VERSION_READS_MS) {
      try { await sleep(delay, signal); } catch { return null; }
      if (signal?.aborted || epoch !== this.session.epoch) return null;
      const answer = await this.titleVersions(id, signal).catch(() => null);
      if (signal?.aborted || epoch !== this.session.epoch) return null;
      if ((answer?.versions.length ?? 0) > 1) return answer;
    }
    return null;
  }
  async clearVersionChoice(id: string, scope: 'all' | 'title' | 'show' = 'all'): Promise<V.ClearVersionChoiceResponse> {
    const api = (await this.session.ready()).adapter;
    if (!hasVersions(api)) throw new Error('Versions are unavailable');
    return api.clearVersionChoice(id, { scope, idempotencyKey: this.session.key() });
  }
  /** A title was pressed: its answer is on its way while the page is still being drawn. */
  opening(id: string): void {
    if (this.box.get().titles[id]?.value) return;
    void this.session.ready().then(({ adapter }) => { if (hasTitleOpening(adapter)) adapter.titleOpening(id); }, () => {});
  }

  async titleActions(id: string, opening = false) {
    const api = (await this.session.ready()).adapter;
    return hasTitleManagement(api) ? api.titleActions(id, opening) : null;
  }
  /** The watchlist changed: a page on show reads itself again behind what it holds. Without an exact
   * count the first page is read here, which settles whether the tab stays. */
  private watchlistChanged(): void {
    this.box.update('watchlist', current => ({ ...current, revision: current.revision + 1 }));
    if (this.box.get().watchlist.count === undefined && watchlistAvailable(this.box.get())) {
      void this.library(WATCHLIST_ID, {}, 1, true).catch(() => {});
    }
  }

  async setTitleWatch(id: string, change: Omit<V.WatchRequest, 'idempotencyKey'>, title?: Pick<Card, 'kind' | 'showId' | 'seasonNumber'>) {
    const epoch = this.session.epoch;
    const watchlistBefore = change.watchlisted !== undefined ? this.box.get().watchlist : undefined;
    let watchlistAfter: ReturnType<typeof adjustWatchlist> | undefined;
    if (watchlistBefore && change.watchlisted !== undefined) {
      const known = [...Object.values(this.box.get().titles).flatMap(k => k.value?.title ?? []),
        ...(this.box.get().home.value?.hero ?? []),
        ...Object.values(this.box.get().library).flatMap(k => k.value?.items ?? [])].find(card => card.id === id);
      if (known?.watchlisted !== change.watchlisted) {
        watchlistAfter = adjustWatchlist(watchlistBefore, change.watchlisted);
        this.box.update('watchlist', () => watchlistAfter!);
      }
    }
    const api = (await this.session.ready()).adapter;
    this.session.check?.(epoch, 'watch action');
    if (change.favorite !== undefined && this.box.get().ownerFeatures?.favoritesAllowed === false) throw new Error(msg('cardMenu.actionFailed'));
    if (!hasTitleManagement(api)) throw new Error('Title actions are unavailable');
    const feedbackChange = change.notInterested !== undefined || change.thumbsUp !== undefined;
    if (feedbackChange) {
      const actions = await api.titleActions(id);
      this.session.check?.(epoch, 'title feedback');
      if (!actions?.notInterested || change.thumbsUp !== undefined && !actions.thumbsUp) {
        throw new Error(msg('cardMenu.actionFailed'));
      }
    }
    const optimisticChange = title?.kind === 'season' && change.played === false ? { ...change, season: title } : change;
    const { next, rollback } = optimisticTitleWatch(this.box.get(), id, optimisticChange, !this.home);
    const homeChange = title?.kind === 'season' && change.played !== undefined ? { ...change, season: title } : change;
    const operation = this.home?.operation(id, homeChange, next);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Error('Watch request expired');
    try {
      if (operation) operation.publish();
      else this.box.replace(next);
      const answer = api.setTitleWatch(id, { ...change, idempotencyKey: this.session.key() });
      const result = operation?.bounded ? await Promise.race([answer, new Promise<never>((_, reject) => {
        timer = this.schedule(() => reject(expired), WATCH_WRITE_MS);
      })]) : await answer;
      if (epoch !== this.session.epoch) return;
      if (feedbackChange && result?.watch) {
        const { notInterested, thumbsUp } = result.watch;
        const feedback = { notInterested, thumbsUp };
        const state = optimisticWatchState(this.box.get(), id, feedback, !this.home);
        if (this.home) this.home.feedback(id, feedback, state);
        else this.box.replace(state);
      }
      if (change.played !== undefined || change.continueWatching === false) {
        for (const watchedId of this.progress.keys()) {
          const card = this.box.get().titles[watchedId]?.value?.title[0];
          if (watchedId === id || card?.showId === id || card?.seasonId === id) this.progress.delete(watchedId);
        }
      }
      void this.title(id, true);
      if (feedbackChange && this.box.get().titleFeedback) {
        this.box.update('titleFeedback', state => ({ ...state, revision: state.revision + 1 }));
      }
      if (change.watchlisted !== undefined || change.favorite !== undefined || change.played !== undefined || change.continueWatching === false || feedbackChange) {
        const feedback = feedbackChange && result?.watch ? { notInterested: result.watch.notInterested, thumbsUp: result.watch.thumbsUp } : {};
        this.refreshHome(id, { ...change, ...feedback, ...(title?.kind === 'season' && change.played !== undefined ? { season: title } : {}) });
      }
      // Patch held shelves immediately and let on-screen recommendations refresh.
      if (change.played !== undefined || change.continueWatching === false || feedbackChange) {
        this.parts.update('held', held => {
          const next = new Map(held);
          for (const [key, part] of held) {
            const value = part.value as PageRows | null | undefined;
            if (!key.startsWith('rows\u0000') || !value) continue;
            next.set(key, { ...part, value: { ...value, rows: value.rows.map(row => watchRow(row, id, optimisticChange)) } });
          }
          return next;
        });
        this.home?.progressed();
      }
      if (change.watchlisted !== undefined) this.watchlistChanged();
      operation?.settle(false, this.box.get());
    } catch (error) {
      if (epoch === this.session.epoch) {
        if (watchlistBefore && watchlistAfter) this.box.update('watchlist', current => current === watchlistAfter ? watchlistBefore : current);
        if (operation) operation.settle(true, rollback(this.box.get()), error === expired);
        else this.box.updateState(rollback);
      }
      throw new Error(msg('cardMenu.actionFailed'), { cause: error });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async libraryFacets(id: string, field: string, query = '', cursor?: string, signal?: AbortSignal, tab?: string): Promise<V.Page<V.FacetValue>> {
    const adapter = (await this.session.ready()).adapter;
    if (!hasLibraryFacets(adapter)) throw new Error('Library facets are unavailable');
    return this.retrying(() => adapter.libraryFacets(id, field, query, cursor, tab), signal);
  }
  async personDetails(id: string): Promise<{ name: string; portrait: string; knownFor: string; biography: string; birthday: string } | undefined> {
    const connection = await this.session.ready();
    const adapter = connection.adapter;
    if (!('personDetails' in adapter) || typeof adapter.personDetails !== 'function') return undefined;
    const person = await adapter.personDetails(id) as V.PersonDetail;
    const images = await connection.images();
    return { name: person.name, portrait: person.photo ? artworkURL(person.photo, 480, 480, images) ?? '' : '', knownFor: person.knownFor || person.roles?.[0] || '', biography: person.biography ?? '', birthday: personDates(person.birthday, person.deathday ?? person.deathDate) };
  }
  /** A person's titles, in a library's scope when `libraryId` names one: that library's dates and
   * card shape (a landscape library's thumbnails), as its own pages draw them. */
  async personTitles(id: string | undefined, libraryId?: string, cursor?: string, signal?: AbortSignal): Promise<{ items: Card[]; cursor?: string }> {
    const connection = await this.session.ready();
    const adapter = connection.adapter;
    if (!id || !hasPersonFilmography(adapter)) throw new Error('Person filmography is unavailable');
    const result = await this.retrying(() => adapter.personTitles(id, libraryId, cursor), signal);
    const images = await connection.images();
    const display = this.dateDisplay(libraryId);
    const card = this.libraryPresentation(libraryId)?.card;
    const items = result.items.map(item => libraryCardArtwork(withDateDisplay(entry(item, images, this.artWidth()), display), card));
    return { items, cursor: result.nextCursor };
  }
  private dateDisplay(id?: string): 'year' | 'date' {
    if (!id) return 'year';
    const state = this.box.get();
    return Object.values(state.library ?? {}).find(view => view.value?.id === id)?.value?.dateDisplay
      ?? state.libraries?.value?.find(library => library.id === id)?.dateDisplay ?? 'year';
  }
  /** What the session knows of a library (its kind, media and declared card shape), from a view
   * of it already read or the server's library list. */
  libraryScope(id?: string): LibraryScope | undefined {
    if (!id) return undefined;
    const state = this.box.get();
    const known = Object.values(state.library ?? {}).find(view => view.value?.id === id)?.value
      ?? state.libraries?.value?.find(library => library.id === id);
    return known ? { kind: known.kind, media: known.media, presentation: known.presentation } : undefined;
  }
  private libraryPresentation(id?: string): V.Library['presentation'] | undefined {
    return this.libraryScope(id)?.presentation;
  }
  /** A read asked again while the server calls its refusal temporary (read-retry.ts), never
   * after the session moved on or the reader aborted. */
  private retrying<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const epoch = this.session.epoch;
    return withReadRetry(read, { ...this.retryOptions, signal, wanted: () => epoch === this.session.epoch });
  }

  async libraryLive(id: string, tab: string, search = '', filter = '', cursor?: string, signal?: AbortSignal): Promise<LibraryLiveModel> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready();
    const adapter = connection.adapter;
    const available = this.session.features?.libraryLive?.available === true;
    if (!available || !hasLibraryLive(adapter)) throw new Error('Library live is unavailable');
    try {
      const result = await this.retrying(() => adapter.libraryLive(id, { tab, query: search || undefined, filter: filter || undefined, cursor, limit: 50 }), signal);
      const images = await connection.images();
      return { items: result.items.map(item => libraryLiveCard(item, images, this.artWidth())), filters: result.filters,
        cursor: result.nextCursor ?? '', continuation: result.continuation };
    } catch (error) {
      if (!signal?.aborted && epoch === this.session.epoch) await this.session.relocatePlex?.(connection, epoch, error, signal);
      throw error;
    }
  }
  /** Available before a library's asynchronous rows arrive. */
  get libraryRecommendationsAvailable(): boolean {
    try { return hasLibraryRecommendations(this.session.selected().adapter); }
    catch { return false; }
  }
  /** Whether the selected adapter can supply first-character jump buckets for a title-sorted library. */
  get libraryJumpIndexAvailable(): boolean {
    try { return hasLibraryJumpIndex(this.session.selected().adapter); }
    catch { return false; }
  }
  private readonly libraryReads = new Map<string, { pages: number; promise: Promise<void> }>();
  /** Each library part's last answer in this session (a few dozen at most), so a section drawn
   * again or prefetched shows it at once. Recommendations carry the progress revision they were
   * read at; collections revalidate on show, and genres and jump indices are held for the session. */
  private readonly parts = new StateBox({ held: new Map<string, HeldPart>() });
  subscribeParts = this.parts.subscribe;
  /** Part reads in flight, shared by a prefetch and the page that then opens. A shared read stops
   * retrying only once every reader that joined it has left (`join`). */
  private readonly partReads = new Map<string, { epoch: number; progressRevision: number; promise: Promise<unknown>; join(signal?: AbortSignal): boolean }>();
  /** When each recommended rows part may next be read quietly as the viewer returns
   * (refreshLibraryRecommendations): Home's ambient spacing and failure floor, per library and tab. */
  private readonly rowsDue = new Map<string, { at: number; failed: boolean }>();
  /** Collections are a side read some servers answer in tens of seconds: they wait in a lane of
   * their own, so they never hold every connection to the server (lane.ts). */
  private readonly sideLane = new Lane(SIDE_READS);
  /** Open title views; closing one aborts its read and stops keeping any relocation search alive. */
  private readonly viewControllers = new Set<AbortController>();

  /** The server answers a recommended tab's own rows (features.pluginLevels.tabRows). */
  get libraryTabRowsAvailable(): boolean {
    return pluginLevelsOf(this.session.features).tabRows;
  }
  /** A tab's own card shapes its rows and items (features.pluginLevels). */
  get libraryTabCardsAvailable(): boolean {
    return pluginLevelsOf(this.session.features).tabCards;
  }
  /** Every plugin-level flag as the session knows it now (pages follow bootstrap's: settledPluginLevels). */
  pluginLevels(): PluginLevels {
    return pluginLevelsOf(this.session.features);
  }
  /** The session's last recommendations for a library (or one recommended tab, recommendationTab()),
   * with the progress revision they were read at. */
  cachedLibraryRecommendations(id: string, tab?: string): { progressRevision: number; value: Row[] } | undefined {
    const held = this.heldPart<PageRows>(partKey('rows', id, this.rowsTab(tab)));
    return held && { progressRevision: held.progressRevision, value: held.value.rows };
  }
  /** A tab is sent, and keys the rows, only when the server answers tab rows. */
  private rowsTab(tab: string | undefined): string | undefined {
    return tab && this.libraryTabRowsAvailable ? tab : undefined;
  }
  /** The session's first page of a library's collections (or people) for a tab and search. */
  cachedLibraryCollections(id: string, tab?: string, search?: string): CollectionPage | undefined {
    return this.heldPart<CollectionPage>(partKey('collections', id, tab, search))?.value;
  }
  /** The session's genres for a library. */
  cachedLibraryGenres(id: string): Choice[] | undefined {
    return this.heldPart<Choice[]>(partKey('genres', id))?.value;
  }
  /** The session's first-character jump buckets for a library. */
  cachedLibraryJumpIndex(id: string): LibraryJumpBucket[] | undefined {
    return this.heldPart<LibraryJumpBucket[]>(partKey('jump', id))?.value;
  }
  private partState<T>(key: string): HeldPart<T> | undefined {
    const part = this.parts.get().held.get(key);
    return part?.epoch === this.session.epoch ? part as HeldPart<T> : undefined;
  }
  private heldPart<T>(key: string): { progressRevision: number; value: T } | undefined {
    const held = this.partState<T>(key);
    return held?.value !== undefined ? { progressRevision: held.progressRevision, value: held.value } : undefined;
  }
  private setPart(key: string, part?: HeldPart): void {
    this.parts.update('held', held => {
      const next = new Map(held);
      next.delete(key);
      if (part) next.set(key, part);
      for (const old of next.keys()) {
        if (next.size <= PARTS_HELD) break;
        if (next.get(old)?.load !== 'loading') next.delete(old);
      }
      return next;
    });
  }
  private readonly librarySnapshots = new Map<string, { cursor?: string; seen: Set<string>; indices: Map<string, number>; library: string; jump: LibraryJump }>();
  /** Moves on each time a library's jump keys are dropped: a keyed read begun before it is stale. */
  private readonly jumpGenerations = new Map<string, number>();
  private readonly collectionOrders = new Map<string, CollectionOrder>();
  private readonly collectionRequests = new Map<string, AbortController>();
  /** What each collection has read so far, and where the server said to continue. */
  private readonly collectionReads = new Map<string, { items: V.RowEntry[]; cursor?: string; continuation: string; order?: CollectionOrder }>();
  /** Titles on screen whose answer was partial, read again until complete. */
  private readonly reconcileTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pending = new PendingTitles((id, signal) => void this.refreshTitle(id, signal, true),
    (fn, ms) => this.schedule(fn, ms));
  private readonly pendingRelated = new PendingTitles((id, signal) => void this.related(id, signal),
    (fn, ms) => this.schedule(fn, ms));

  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly artWidth: () => number,
    private readonly retryOptions: Pick<ReadRetryOptions, 'sleep'> = {},
    /** Home reads again after a confirmed mutation; a played/unplayed change names its title and change. */
    private readonly refreshHome: (id?: string, change?: Change) => void = () => {},
    /** This device plays YouTube trailers in the privacy-enhanced embed (VelaPlatform.trailerEmbed). */
    private readonly platformEmbedsTrailers = false,
    private readonly platformLaunchesApps?: boolean,
    private readonly home?: Pick<Home, 'operation' | 'feedback' | 'progressed'>,
    // Browsers refuse setTimeout called as a method of another object (Illegal invocation).
    private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = (fn, ms) => setTimeout(fn, ms),
  ) {
    session.onReset(() => {
      this.launchPreparation.clear();
      for (const controller of this.viewControllers) controller.abort();
      this.viewControllers.clear();
      this.libraryReads.clear();
      this.librarySnapshots.clear();
      this.jumpGenerations.clear();
      for (const request of this.collectionRequests.values()) request.abort();
      this.collectionRequests.clear();
      this.collectionOrders.clear();
      this.collectionReads.clear();
      this.progress.clear();
      this.parts.update('held', () => new Map());
      this.rowsDue.clear();
      this.pending.clear();
      this.pendingRelated.clear();
      for (const timer of this.reconcileTimers) clearTimeout(timer);
      this.reconcileTimers.clear();
      this.box.update('titleFeedback', () => ({ hidden: new Set(), revision: 0 }));
      this.box.update('titles', () => ({}));
      this.box.update('related', () => ({}));
      this.box.update('library', () => ({}));
      this.box.update('collections', () => ({}));
    });
  }

  /** Older Ether servers omit episode counts on the season cards. Read those counts off
   * the critical path, one season at a time, while the viewer is on the show page. */
  async countSeasonEpisodes(showId: string, signal: AbortSignal): Promise<void> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready().catch(() => undefined);
    const adapter = connection?.adapter;
    if (!adapter || !hasSeasonEpisodes(adapter)) return;
    const seasons = this.box.get().titles[showId]?.value?.seasons ?? [];
    for (const season of seasons) {
      if (signal.aborted || epoch !== this.session.epoch) return;
      if (season.kind !== 'season' || season.itemCount !== undefined) continue;
      const count = await withReadRetry(async () => {
        const episodes = await adapter.seasonEpisodes(season.id, signal);
        if (episodes === undefined) throw INCOMPLETE_SEASON;
        return episodes.length;
      }, {
        ...this.retryOptions, signal,
        wanted: () => epoch === this.session.epoch,
        retryTransient: error => error === INCOMPLETE_SEASON,
      }).catch(() => undefined);
      if (count === undefined || signal.aborted || epoch !== this.session.epoch) continue;
      this.box.update('titles', titles => {
        const known = titles[showId];
        if (!known?.value) return titles;
        return { ...titles, [showId]: { ...known, value: { ...known.value,
          seasons: known.value.seasons.map(card => card.id === season.id && card.itemCount === undefined
            ? { ...card, itemCount: count } : card),
        } } };
      });
    }
  }

  /** A title's details, read once per session unless `refresh` asks again (after playback, say). */
  async title(id: string, refresh = false, signal?: AbortSignal): Promise<void> {
    const known = this.box.get().titles[id];
    if (known && known.load !== 'failed' && !refresh) return;
    await this.read('titles', id, async connection => {
      const { model, answer } = await this.detail(connection, id, signal);
      return preserveSeasonCounts(this.projectDetail(model, answer), this.box.get().titles[id]?.value);
    }, false, signal);
  }

  /**
   * A title page is on screen: its details are read, and a partial answer (parts the server is
   * still making) is read again in place until complete. The opening read reports when it settles.
   * Call the returned function when the page leaves.
   */
  view(id: string, onOpened?: () => void): () => void {
    const release = this.pending.view(id);
    const controller = new AbortController();
    this.viewControllers.add(controller);
    const known = this.box.get().titles[id];
    const work = known?.load === 'ready'
      ? this.refreshTitle(id, controller.signal)
      : this.title(id, false, controller.signal);
    void work.finally(() => {
      this.viewControllers.delete(controller);
      if (!controller.signal.aborted) onOpened?.();
    });
    return () => {
      controller.abort();
      this.viewControllers.delete(controller);
      release();
    };
  }

  /** Read a title again in place: no loading state, and a failure keeps the page as drawn. */
  private async refreshTitle(id: string, signal?: AbortSignal, fresh = false): Promise<void> {
    const epoch = this.session.epoch;
    let connection: Connection | undefined;
    try {
      connection = await this.session.ready();
      if (signal?.aborted) return;
      const { model, answer } = await this.detail(connection, id, signal, fresh);
      if (epoch === this.session.epoch && !signal?.aborted) this.box.update('titles', titles => ({
        ...titles, [id]: ready(preserveSeasonCounts(this.projectDetail(model, answer), titles[id]?.value)),
      }));
    } catch (error) {
      if (signal?.aborted || epoch !== this.session.epoch) return;
      if (connection) await this.session.relocatePlex?.(connection, epoch, error, signal);
      // The page keeps what it shows; a later read brings it up to date.
    }
  }

  /** One read of a title's details; a partial answer is followed while the title is on screen. */
  private async detail(connection: Connection, id: string, signal?: AbortSignal, fresh = false): Promise<{ model: DetailModel; answer: V.TitleDetail }> {
    const epoch = this.session.epoch;
    const answer = await this.titleDetail(connection, id, signal, fresh);
    // Capability decoration is secondary metadata. A temporary describe failure must not discard
    // a complete title answer that is already available.
    const capabilities = await capabilitiesOf(connection.adapter).catch(() => ({ features: this.session.features ?? {} } as V.ServerCapabilities));
    const images = await connection.images();
    const features = capabilities.features;
    let model = detailModel(
      answer,
      images,
      this.artWidth(),
      features.extraPlayback?.available === true,
      features.themeMusic?.available === true,
      hasPersonFilmography(connection.adapter),
      trailerEmbedAllowed(this.platformEmbedsTrailers, features.trailerEmbed),
    );
    if (hasDiscMenus(connection.adapter, features.discMenus) &&
      supportsDiscMenu(features.discMenus, answer.title.disc)) model.canOpenDiscMenu = true;
    if (answer.title.clientLaunch !== undefined) {
      const action = hasClientAppLaunch(connection.adapter)
        ? clientLaunchTitleAction(answer.title.clientLaunch, this.platformLaunchesApps)
        : undefined;
      model.canPlay = action === 'play';
      model.playTarget = model.canPlay ? `${id}|app` : '';
      if (action === 'unavailable') model.clientLaunchUnavailable = true;
    }
    const { libraryId, level } = answer.title;
    const cardKind = model.title[0]?.kind;
    const videoSeries = !model.pluginContainer && (cardKind === 'show' || cardKind === 'season');
    if (!videoSeries && hasLibraryLevels(connection.adapter) && (model.pluginContainer || (libraryId && level))) {
      const adapter = connection.adapter;
      const levels = libraryId && level ? await adapter.libraryLevels(libraryId).catch(() => []) : [];
      const children = levels.filter(child => child.parent === level);
      try {
        const groups = children.length ? children
          : model.pluginContainer ? [{ label: msg('media.ui.titles') }] : [];
        if (groups.length) {
          const videoContainer = !model.title[0]?.media;
          const rows = await this.childRows(adapter, id, libraryId, groups, images, videoContainer, signal);
          if (rows.length) model = withPluginChildren(model, rows, videoContainer);
        }
      } catch {
        signal?.throwIfAborted();
        // Keep any child preview from the detail response when paging is unavailable.
      }
    }
    if (!signal?.aborted && epoch === this.session.epoch) this.pending.answered(id, answer);
    return { model, answer };
  }

  private async childRows(
    adapter: LibraryLevels, id: string, library: string | undefined, levels: { key?: string; label: string }[],
    images: Images, videoContainer: boolean, signal?: AbortSignal,
  ): Promise<Row[]> {
    return (await Promise.all(levels.map(async level => {
      const items = new Map<string, V.RowEntry>();
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 100; page++) {
        const result = await adapter.children(id, cursor, 100, undefined, signal, false, level.key);
        for (const title of result.items) items.set(title.id, {
          id: title.id, kind: 'title',
          title: videoContainer ? pluginVideoItem(title) : title,
          receiptToken: '',
        });
        if (result.pending?.some(part => part === 'seasons' || part === 'episodes')) throw new Error('Plugin children are still loading');
        if (result.continuation !== 'more') break;
        if (!result.nextCursor || seen.has(result.nextCursor)) throw new Error('Invalid title children continuation');
        cursor = result.nextCursor;
        seen.add(cursor);
      }
      return feedRow({
        id: `${id}:${level.key ?? 'items'}`, library, name: level.label, purpose: 'recommendation',
        continuation: 'exhausted', receiptToken: '', items: [...items.values()],
      }, images, this.artWidth());
    }))).filter(row => row.items.length > 0);
  }

  private titleDetail(connection: Connection, id: string, signal?: AbortSignal, fresh = false): Promise<V.TitleDetail> {
    return this.retrying(() => connection.adapter.detail(id, fresh), signal);
  }

  /** Where the viewer left a title, applied at once to every title page drawn that shows it. */
  watched(watched: Watched): boolean {
    if (this.progressEpoch !== this.session.epoch) {
      this.progress.clear();
      this.progressEpoch = this.session.epoch;
    }
    const latest = this.progress.get(watched.titleId);
    if ((latest?.sequence ?? 0) > (watched.sequence ?? 0) ||
        (watched.pending === false && latest?.sequence !== watched.sequence)) return false;
    this.progress.set(watched.titleId, watched);
    this.box.update('titles', titles => {
      let changed = false;
      const next: typeof titles = {};
      for (const [id, known] of Object.entries(titles)) {
        const value = known.value;
        const shows = !!value && !!detailCard(value, watched.titleId);
        next[id] = shows ? { ...known, value: detailWatched(value!, watched) } : known;
        changed ||= shows;
      }
      return changed ? next : titles;
    });
    return true;
  }

  /**
   * Read every title page that shows the watched title again, in place. An answer that does not
   * yet record where the viewer left it keeps the page as drawn and is asked again (after 2, 4
   * and 8 seconds); after that the server's answer stands.
   */
  reconcile(watched: Watched, publish: (saved: Watched) => void, attempt = 0): void {
    const titles = this.box.get().titles;
    const ids = Object.keys(titles).filter(id => {
      const value = titles[id]?.value;
      return value && detailCard(value, watched.titleId);
    });
    if (watched.pending && !ids.includes(watched.titleId)) ids.push(watched.titleId);
    for (const id of ids) void this.reconcileTitle(id, watched, publish, attempt, this.session.epoch);
  }

  private async reconcileTitle(id: string, watched: Watched, publish: (saved: Watched) => void, attempt: number, epoch: number): Promise<void> {
    const current = () => epoch === this.session.epoch && this.progress.get(watched.titleId) === watched;
    if (!current()) return;
    const retry = () => {
      if (!current() || attempt >= RECONCILE_ATTEMPTS) return false;
      const timer = setTimeout(() => {
        this.reconcileTimers.delete(timer);
        void this.reconcileTitle(id, watched, publish, attempt + 1, epoch);
      }, 2000 * 2 ** attempt);
      this.reconcileTimers.add(timer);
      return true;
    };
    try {
      const connection = await this.session.ready();
      if (!current()) return;
      const { model, answer } = await this.detail(connection, id, undefined, true);
      if (!current()) return;
      const card = detailCard(model, watched.titleId);
      if (!recorded(card, watched) && retry()) return;
      if (watched.pending && card && id === watched.titleId) {
        publish({ ...watchedCard(card), played: card.played, sequence: watched.sequence, pending: false,
          durationSeconds: knownPlaybackDuration(answer.title.watch?.durationSeconds) ?? watched.durationSeconds ?? card.durationSeconds });
      }
      this.box.update('titles', titles => ({
        ...titles, [id]: ready(preserveSeasonCounts(this.projectDetail(model, answer), titles[id]?.value)),
      }));
    } catch {
      if (watched.pending) retry();
    }
  }

  /** Show fallback rows while the detail page is focused, following partial answers in place. */
  viewRelated(id: string): () => void {
    if (!needsRelatedRows(this.box.get().titles[id]?.value)) return () => {};
    const release = this.pendingRelated.view(id);
    const request = new AbortController();
    this.viewControllers.add(request);
    void this.related(id, request.signal).finally(() => this.viewControllers.delete(request));
    return () => {
      request.abort();
      this.viewControllers.delete(request);
      release();
    };
  }

  /** The rows the server relates to a title. Partial rows remain visible and retryable. */
  async related(id: string, signal?: AbortSignal): Promise<void> {
    const known = this.box.get().related[id];
    if (known?.load === 'ready' || known?.load === 'loading') return;
    const epoch = this.session.epoch;
    let partial = false;
    await this.read('related', id, async connection => {
      const data = await this.retrying(() =>
        connection.adapter.rows({ placement: 'detail', titleId: id }, known?.value !== undefined), signal);
      const images = await connection.images();
      const rows = data.items.map(row => feedRow(row, images, this.artWidth())).filter(row => row.items.length > 0);
      partial = data.pending?.includes('related') === true || data.continuation === 'unknown';
      if (epoch === this.session.epoch && !signal?.aborted) this.pendingRelated.answered(id, {
        pending: partial ? ['related'] : [],
        refreshAfterMs: data.refreshAfterMs,
      });
      return rows;
    }, false, signal, undefined, () => !partial);
  }

  /**
   * A library's recommended rows on their own: a view shows them as soon as they arrive, never
   * waiting on its collections or genres. Undefined when the server has no library views. One
   * read serves a prefetch and the page that opens; the answer is held for the session at the
   * progress revision it was read at.
   */
  async libraryRecommendations(id: string, kind: V.Library['kind'], freshRows = false, tab?: string, signal?: AbortSignal, refresh = false): Promise<Row[] | undefined> {
    const rowsTab = this.rowsTab(tab);
    const page = await this.readPageRows(partKey('rows', id, rowsTab), refresh, signal, async (connection, shared) => {
      const adapter = connection.adapter;
      if (!hasLibraryRecommendations(adapter)) return undefined;
      const [value, images] = await Promise.all([
        this.retrying(() => rowsTab ? adapter.libraryRows(id, kind, freshRows, rowsTab) : adapter.libraryRows(id, kind, freshRows), shared),
        connection.images(),
      ]);
      const display = this.dateDisplay(id);
      return { rows: value.map(row => { const model = feedRow(row, images, this.artWidth()); return { ...model, items: model.items.map(item => withDateDisplay(item, display)) }; }) };
    }, refreshRows);
    return page?.rows;
  }

  /**
   * A library's recommended rows on show, read again quietly as the viewer returns to them (the app
   * foregrounded; store.ambient): the policy Home's ambient refresh follows,
   * per library and tab. Any read of the rows spaces the next by HOME_REFRESH_SPACING_MS, a failed
   * one by HOME_REFRESH_FAILURE_FLOOR_MS from its failure, and a return while one is read asks
   * nothing more. An ambient read updates the rows already held in place.
   * `moved`: the page's rows are behind the progress revision (a stop, a confirmed change), so
   * they read at once, held or not, held back only by a failure's floor. Undefined when nothing was read.
   */
  async refreshLibraryRecommendations(id: string, kind: V.Library['kind'], tab?: string, moved = false): Promise<Row[] | undefined> {
    const key = partKey('rows', id, this.rowsTab(tab));
    const due = this.rowsDue.get(key);
    // Rows that moved read even if the session's cache dropped them (the page still shows its own).
    if (!moved && !this.heldPart(key) || due && Date.now() < due.at && (!moved || due.failed)) return undefined;
    return this.libraryRecommendations(id, kind, true, tab, undefined, !moved);
  }

  /** Library Recommended and designed collections share their held rows and read lifecycle. */
  private readPageRows(key: string, refresh: boolean, signal: AbortSignal | undefined,
    work: (connection: Connection, signal: AbortSignal) => Promise<PageRows | null | undefined>, mergeRows = adoptRows) {
    const revision = this.box.get().home?.progressRevision ?? 0;
    return this.part('rows', key, revision, refresh, signal, async (connection, shared) => {
      const page = await work(connection, shared);
      const previous = this.heldPart<PageRows | null>(key)?.value;
      return page && previous ? { ...page, rows: mergeRows(previous.rows, page.rows) } : page;
    });
  }

  /**
   * The first page of a library's collections (or a people tab), read only when a view shows
   * them, in the side lane. Revalidate the held page at most once a minute unless `refresh`
   * asks (the viewer's Try again). A server still preparing the view
   * (503, retry allowed) is asked again on its terms while the view stays loading; the lane's
   * place is given up while waiting.
   */
  async libraryCollectionPage(id: string, tab?: string, search?: string, refresh = false, signal?: AbortSignal): Promise<CollectionPage | undefined> {
    const key = partKey('collections', id, tab, search);
    return this.part('collections', key, 0, refresh, signal, async (connection, shared) => {
      const adapter = connection.adapter;
      if (!hasLibraryRecommendations(adapter)) return undefined;
      const [page, images] = await Promise.all([this.retrying(() => this.sideLane.run(() => adapter.libraryCollections(id, undefined, tab, search)), shared), connection.images()]);
      const display = this.dateDisplay(id);
      const next = { items: page.items.map(item => withDateDisplay(entry(item, images, this.artWidth()), display)), cursor: page.nextCursor ?? '' };
      const held = this.heldPart<CollectionPage>(key)?.value;
      return held && JSON.stringify(held) === JSON.stringify(next) ? held : next;
    });
  }

  /** A library's genres, read when a view lists them and held for the session. */
  async libraryGenreChoices(id: string, refresh = false, signal?: AbortSignal): Promise<Choice[] | undefined> {
    return this.part('genres', partKey('genres', id), 0, refresh, signal, async (connection, shared) => {
      const adapter = connection.adapter;
      return hasLibraryRecommendations(adapter) ? this.retrying(() => adapter.libraryGenres(id), shared) : undefined;
    });
  }

  /** A library's first-character jump buckets for title-ascending browsing. An empty index can
   * mean the server's tally is not ready, so a later read tries again. */
  async libraryJumpIndex(id: string, refresh = false, signal?: AbortSignal): Promise<LibraryJumpBucket[] | undefined> {
    const generation = this.jumpGenerations.get(id) ?? 0;
    const retryEmpty = generation === 0 && this.cachedLibraryJumpIndex(id)?.length === 0;
    const value = await this.part('jump', partKey('jump', id), 0, refresh || retryEmpty, signal, async (connection, shared) => {
      const adapter = connection.adapter;
      return hasLibraryJumpIndex(adapter)
        ? this.retrying(() => adapter.libraryJumpIndex(id, { sort: 'title', direction: 'asc' }), shared)
        : undefined;
    });
    // A read in flight when the letters were dropped answers with what was dropped.
    return (this.jumpGenerations.get(id) ?? 0) === generation ? value : this.cachedLibraryJumpIndex(id);
  }

  /** The library's sort when a query leaves it out: as a window of it was answered (from the top,
   * or this one read before), else as the library list declares it. */
  private libraryDefaults(id: string, query: Omit<LibraryQuery, 'start'>, start?: number): { sort?: string; direction?: string } {
    const state = this.box.get();
    const top = state.library[libraryKey(id, query)]?.value ?? state.library[libraryKey(id, { ...query, start })]?.value;
    const declared = state.libraries?.value?.find(library => library.id === id)?.browse;
    return { sort: top?.sort ?? declared?.defaultSort, direction: top?.direction ?? declared?.defaultDirection };
  }

  /** Holds an empty index for the rest of the session, so the letters for `id` go away, and forgets
   * every window of `id` that started at a key, so none sends it again. */
  private dropLibraryJumpIndex(id: string): void {
    this.jumpGenerations.set(id, (this.jumpGenerations.get(id) ?? 0) + 1);
    // An index read still in flight no longer lands in the part.
    this.partReads.delete(partKey('jump', id));
    this.setPart(partKey('jump', id), { epoch: this.session.epoch, progressRevision: 0, load: 'ready', value: [], readAt: Date.now() });
    for (const [key, snapshot] of this.librarySnapshots) if (snapshot.library === id && snapshot.jump.from) this.librarySnapshots.delete(key);
  }

  /** Where a jumped window starts on a server that starts one only by bucket key: the bucket at
   * `offset` in the held index (read now if it is not held), for an unfiltered title-ascending
   * listing. Anything else (no index, a failed read, an offset off a bucket start) is the top. */
  private async keyedJump(id: string, query: Omit<LibraryQuery, 'start'>, offset: number | undefined): Promise<LibraryJump> {
    if (offset === undefined || !keyedJumpQuery(query, this.libraryDefaults(id, query, offset))) return {};
    const buckets = await this.libraryJumpIndex(id).catch(() => undefined);
    const bucket = buckets?.find(candidate => candidate.startOffset === offset && candidate.from);
    if (!bucket) return {};
    const last = buckets!.at(-1)!;
    return { start: offset, from: bucket.from, total: last.startOffset + last.count };
  }

  /** One part read, shared while in flight. Only successful values are cached. The
   * read's own signal aborts (no further retry) once every reader's `signal` has; a reader
   * without one keeps it going. */
  private async part<T>(name: 'rows' | 'collections' | 'genres' | 'jump', key: string, progressRevision: number, refresh: boolean, signal: AbortSignal | undefined,
    work: (connection: Connection, signal: AbortSignal) => Promise<T | undefined>): Promise<T | undefined> {
    const epoch = this.session.epoch;
    const previous = this.partState<T>(key);
    const held = previous?.value !== undefined ? previous : undefined;
    const stale = name === 'collections' && Date.now() - (held?.readAt ?? -Infinity) >= COLLECTIONS_REVALIDATE_MS;
    if (held && !refresh && !stale && (name !== 'rows' || held.progressRevision === progressRevision)) return held.value;
    const shared = this.partReads.get(key);
    if (shared && shared.epoch === epoch && shared.progressRevision === progressRevision && shared.join(signal)) return shared.promise as Promise<T | undefined>;
    const controller = new AbortController();
    let readers = 0;
    const join = (reader?: AbortSignal) => {
      if (controller.signal.aborted || reader?.aborted) return false;
      if (!reader) { readers = Infinity; return true; }
      readers++;
      reader.addEventListener('abort', () => { if (--readers <= 0) controller.abort(reader.reason); }, { once: true });
      return true;
    };
    signal?.throwIfAborted();
    join(signal);
    const promise = (async () => {
      let connection: Connection | undefined;
      try {
        connection = await this.session.ready();
        return await work(connection, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted && epoch === this.session.epoch && connection) {
          await this.session.relocatePlex?.(connection, epoch, error, controller.signal);
        }
        throw error;
      }
    })();
    this.partReads.set(key, { epoch, progressRevision, promise, join });
    if (name === 'rows') this.rowsDue.set(key, { at: Date.now() + HOME_REFRESH_SPACING_MS, failed: false });
    if (!held) this.setPart(key, { epoch, progressRevision, load: 'loading' });
    const current = () => epoch === this.session.epoch && this.partReads.get(key)?.promise === promise;
    try {
      const value = await promise;
      if (current()) {
        if (controller.signal.aborted || value === undefined) this.setPart(key, held ? previous : undefined);
        else this.setPart(key, { epoch, progressRevision, load: 'ready', value, readAt: name === 'collections' ? Date.now() : undefined });
      }
      return value;
    } catch (error) {
      if (current()) {
        if (controller.signal.aborted) this.setPart(key, held ? previous : undefined);
        else {
          this.setPart(key, { epoch, progressRevision: held?.progressRevision ?? progressRevision, load: 'failed', value: held?.value, readAt: name === 'collections' ? Date.now() : undefined });
          if (name === 'rows') this.rowsDue.set(key, { at: Date.now() + HOME_REFRESH_FAILURE_FLOOR_MS, failed: true });
        }
      }
      throw error;
    } finally {
      if (this.partReads.get(key)?.promise === promise) this.partReads.delete(key);
    }
  }

  async moreLibraryCollections(id: string, cursor: string, tab?: string, search?: string, signal?: AbortSignal): Promise<{ items: Card[]; cursor: string }> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready();
    if (!hasLibraryRecommendations(connection.adapter)) return { items: [], cursor: '' };
    const adapter = connection.adapter;
    try {
      const [page, images] = await Promise.all([this.retrying(() => this.sideLane.run(() => adapter.libraryCollections(id, cursor, tab, search)), signal), connection.images()]);
      return { items: page.items.map(item => withDateDisplay(entry(item, images, this.artWidth()), this.dateDisplay(id))), cursor: page.nextCursor ?? '' };
    } catch (error) {
      if (!signal?.aborted && epoch === this.session.epoch) await this.session.relocatePlex?.(connection, epoch, error, signal);
      throw error;
    }
  }

  async moreLibraryRow(id: string, cursor: string, libraryId?: string): Promise<Row> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready();
    try {
      const data = await this.retrying(() => connection.adapter.row(id, cursor));
      const row = feedRow(data, await connection.images(), this.artWidth());
      const display = this.dateDisplay(libraryId);
      return { ...row, items: row.items.map(item => withDateDisplay(item, display)) };
    } catch (error) {
      if (epoch === this.session.epoch) await this.session.relocatePlex?.(connection, epoch, error);
      throw error;
    }
  }

  /** One library view, `pages` pages deep (100 items a page, or the query's `limit`). A background revisit
   * keeps a cached view ready, including if the refresh fails. Concurrent reads share work. */
  library(id: string, query: LibraryQuery = {}, pages = 1, background = false): Promise<void> {
    const key = libraryKey(id, query);
    const active = this.libraryReads.get(key);
    if (active) {
      if (pages <= active.pages) return active.promise;
      const epoch = this.session.epoch;
      return active.promise.then(() => epoch === this.session.epoch ? this.library(id, query, pages, background) : undefined);
    }
    const epoch = this.session.epoch;
    const generation = this.jumpGenerations.get(id) ?? 0;
    const held = this.box.get().library[key]?.value;
    const snapshot = this.librarySnapshots.get(key);
    const extend = !background && held && held.pages < pages && snapshot?.cursor ? { held, snapshot } : undefined;
    // The key the last built window started at; one dropped before it is published is read again.
    let builtFrom: string | undefined;
    const publishable = () => !builtFrom || (this.jumpGenerations.get(id) ?? 0) === generation;
    const reading = this.read('library', key, async connection => {
      const api = connection.adapter;
      const { start, ...browseQuery } = query;
      const startOffset = normalizedStart(start);
      // Plex starts a jumped window at its numeric offset. A server that starts one only by bucket key
      // (Ether's `from`) gets the key on every page, or the top when no key fits. Later pages keep the
      // jump their snapshot started with.
      let keyed: Promise<LibraryJump> | undefined;
      let sentKey = false;
      const load = async (previous: typeof extend, fresh: boolean, pinned?: LibraryJump) => {
        const jump = pinned ?? previous?.snapshot.jump ?? (!hasLibraryJumpKeys(api) ? { start: startOffset }
          : await (keyed ??= this.keyedJump(id, browseQuery, startOffset)));
        sentKey = !!jump.from;
        // A key dropped since this read began (another window was refused) is neither sent again nor
        // published: the window loads from the top instead.
        const stale = () => !!jump.from && (this.jumpGenerations.get(id) ?? 0) !== generation;
        if (stale()) return load(undefined, true, {});
        const browse: V.LibraryBrowseQuery = { ...browseQuery, limit: browseQuery.limit ?? PAGE,
          ...(jump.from ? { from: jump.from, sort: 'title', direction: 'asc' } : {}) };
        const seen = new Set(previous?.snapshot.seen);
        const entries = new Map<string, V.RowEntry>();
        let cursor = previous?.snapshot.cursor ?? (jump.start !== undefined && !jump.from ? String(jump.start) : undefined);
        let read = previous?.held.pages ?? 0;
        let result: V.LibraryContents;
        do {
          if (cursor && seen.has(cursor)) throw new Error('Invalid library continuation');
          if (cursor) seen.add(cursor);
          const page = cursor;
          // Retries ask again too, so each request checks the key first.
          const answer = await this.retrying(() => stale() ? Promise.resolve(undefined)
            : api.library(id, { ...browse, cursor: page }, { snapshot: true, fresh }));
          if (!answer || stale()) return load(undefined, true, {});
          result = answer;
          for (const item of result.items) entries.set(item.id, item);
          read++;
          cursor = result.continuation === 'more' ? result.nextCursor : undefined;
          if (result.continuation === 'more' && (!cursor || seen.has(cursor))) throw new Error('Invalid library continuation');
        } while (cursor && read < Math.max(1, Math.floor(pages)));

        const images = await connection.images();
        if (stale()) return load(undefined, true, {});
        // A `from` read counts its total from the bucket; the model keeps the whole library's.
        // Without a listing total, the index's stands in (it can miss titles added since it was read).
        const whole = jump.from ? { ...result, total: result.total !== undefined ? result.total + jump.start! : jump.total } : result;
        const model = libraryModel(whole, [...entries.values()], read, { ...query, start: jump.start }, images, this.artWidth());
        const cards = [...(previous?.held.items ?? [])];
        const indices = new Map(previous?.snapshot.indices);
        let index = 0;
        for (const id of entries.keys()) {
          const position = indices.get(id) ?? cards.length;
          indices.set(id, position);
          cards[position] = model.items[index++]!;
        }
        // A key dropped while the model was built is not held as a snapshot either.
        if (stale()) return load(undefined, true, {});
        if (epoch === this.session.epoch) this.librarySnapshots.set(key, { cursor, seen, indices, library: id, jump });
        builtFrom = jump.from;
        if (id === WATCHLIST_ID && !browseQuery.kind && !browseQuery.availability && epoch === this.session.epoch) {
          const count = model.total ?? (cursor ? undefined : cards.length);
          this.box.update('watchlist', current => ({ ...current, count, any: cards.length > 0 }));
        }
        return { ...model, items: cards, canSearch: id !== WATCHLIST_ID && supportsLibraryBrowse(api, result.library) };
      };
      // A server that refuses the key after all (the library no longer qualifies) loses its letters
      // for the session, and the window loads once from the top.
      const refused = (error: unknown) => sentKey && error instanceof VelaError && (error.status === 400 || error.status === 404);
      const fromTop = () => {
        this.dropLibraryJumpIndex(id);
        return load(undefined, true, {});
      };
      try {
        return await load(extend, false);
      } catch (error) {
        if (epoch !== this.session.epoch) throw error;
        if (refused(error)) return fromTop();
        if (!(error instanceof VelaError && error.status === 409 && error.detail.code === 'cursor_expired')) throw error;
        try {
          // The restart keeps the key its window started with.
          return await load(undefined, true, extend?.snapshot.jump);
        } catch (retry) {
          if (epoch === this.session.epoch && refused(retry)) return fromTop();
          throw retry;
        }
      }
    }, background, undefined, publishable);
    this.libraryReads.set(key, { pages, promise: reading });
    void reading.finally(() => {
      if (this.libraryReads.get(key)?.promise === reading) this.libraryReads.delete(key);
    });
    return reading;
  }

  collectionRows(id: string, row: string) {
    return this.partState<PageRows | null>(collectionRowsKey(id, row));
  }

  /** Revalidate a designed page on open. A missing layout uses the ordinary grid. */
  async openCollection(id: string, row?: string, signal?: AbortSignal): Promise<PageRows | null> {
    const epoch = this.session.epoch;
    let result: PageRows | null | undefined;
    if (row) {
      result = await this.readPageRows(collectionRowsKey(id, row), true, signal, async (connection, shared) => {
        const page = await this.retrying(() => connection.adapter.collectionPage?.(id, row, shared) ?? Promise.resolve(null), shared);
        if (!page) return null;
        const path = /^\/vela\/v0\/collections\/([^/?#]+)$/.exec(page.seeAll.href);
        if (!path) throw new Error('Invalid collection grid link');
        const images = await connection.images();
        const network = isEtherNetwork(page.collection.id) ? {
          logo: entry({ ...page.collection, targetId: id, receiptToken: '', artwork: page.collection.artwork ?? [] },
            images, this.artWidth()).logo,
        } : undefined;
        return {
          rows: page.rows.map(row => feedRow({ ...row, purpose: row.purpose ?? 'collection' }, images, this.artWidth())),
          collection: { name: page.collection.name, summary: page.collection.summary, gridId: decodeURIComponent(path[1]!), ...(network ? { network } : {}) },
        };
      });
    }
    signal?.throwIfAborted();
    this.session.check?.(epoch, 'collection page');
    if (!result) await this.collection(id);
    return result ?? null;
  }

  sortCollection(id: string, sort: string, direction?: string): Promise<void> | undefined {
    const browse = this.box.get().collections[id]?.value?.browse;
    const option = browse?.sorts.find(choice => choice.id === sort);
    if (!browse || !option) return;
    const requested = direction ?? browse.direction;
    const nextDirection = option.directions.find(value => value === requested) ?? option.directions[0];
    if (!nextDirection) return;
    const active = this.collectionOrders.get(id);
    if ((active?.sort ?? browse.sort) === sort && (active?.direction ?? browse.direction) === nextDirection) return;
    this.collectionOrders.set(id, { sort: option.id, direction: nextDirection });
    return this.collection(id, false, true);
  }

  /** A collection's first page, or its next page with the same ordering. */
  async collection(id: string, more = false, restart = false): Promise<void> {
    const known = this.box.get().collections[id];
    if (!restart && (known?.load === 'loading' || (known?.load === 'ready' && !more))) return;
    const previous = more ? this.collectionReads.get(id) : undefined;
    if (more && (previous?.continuation !== 'more' || !known?.value)) return;
    this.collectionRequests.get(id)?.abort();
    const request = new AbortController();
    this.collectionRequests.set(id, request);
    const epoch = this.session.epoch;
    const order = previous ? previous.order : this.collectionOrders.get(id);
    const cursor = previous?.cursor;
    try {
      await this.read('collections', id, async connection => {
        const data = await this.retrying(() => connection.adapter.collection(id, cursor, PAGE, order), request.signal);
        if (data.continuation === 'more' && (!data.nextCursor || data.nextCursor === cursor)) {
          throw new Error('Invalid collection continuation');
        }
        const items = [...(previous?.items ?? []), ...data.items];
        const images = await connection.images();
        const seen = new Set<string>();
        const unique = items.filter(item => !seen.has(item.id) && !!seen.add(item.id));
        const browse = more ? known?.value?.browse : data.browse && {
          sorts: data.browse.sorts.map(choice => ({ ...choice, label: msg(`library.sort.${choice.id}`) })),
          sort: order?.sort ?? data.browse.defaultSort,
          direction: order?.direction ?? data.browse.defaultDirection,
        };
        const model = {
          name: data.collection.name,
          items: unique.map(item => entry(item, images, this.artWidth())),
          more: data.continuation === 'more',
          complete: data.continuation === 'exhausted',
          browse,
        };
        if (epoch === this.session.epoch && !request.signal.aborted) {
          this.collectionReads.set(id, { items, cursor: data.nextCursor, continuation: data.continuation, order });
          if (!browse) this.collectionOrders.delete(id);
        }
        return model;
      }, false, request.signal);
    } finally {
      if (this.collectionRequests.get(id) === request) this.collectionRequests.delete(id);
    }
  }

  /** Read one keyed value into its slice, dropping the answer if the session moved on meanwhile. */
  private async read<K extends 'titles' | 'related' | 'library' | 'collections'>(
    slice: K,
    key: string,
    work: (connection: Connection) => Promise<SliceValue<K>>,
    background = false,
    signal?: AbortSignal,
    /** Whether the value just built may still be published; when not, it is built again. */
    publishable?: () => boolean,
    /** A partial value can be shown but remains eligible for another read. */
    complete?: () => boolean,
  ): Promise<void> {
    if (signal?.aborted) return;
    const epoch = this.session.epoch;
    const set = (value: Loadable<SliceValue<K>>) => {
      this.box.update(slice, map => ({ ...map, [key]: value }) as VelaState[K]);
    };
    const previous = this.box.get()[slice][key] as Loadable<SliceValue<K>> | undefined;
    const quiet = background && !!previous?.value;
    const pending = quiet ? undefined : loading(previous);
    if (pending) set(pending);
    // A replacement view can mount immediately after aborting this one. Clear only the loading
    // state this request owns so the new view can start its read instead of finding a stuck load.
    const cancel = () => {
      if (!pending || epoch !== this.session.epoch) return;
      this.box.update(slice, map => {
        if (map[key] !== pending) return map;
        if (previous && previous.load !== 'loading') return { ...map, [key]: previous } as VelaState[K];
        const next = { ...map };
        delete next[key];
        return next as VelaState[K];
      });
    };
    signal?.addEventListener('abort', cancel, { once: true });
    let connection: Connection | undefined;
    try {
      connection = await this.session.ready();
      if (signal?.aborted) return;
      let value = await work(connection);
      while (publishable && !publishable() && epoch === this.session.epoch && !signal?.aborted) value = await work(connection);
      if (epoch === this.session.epoch && !signal?.aborted) {
        set(complete && !complete() ? { ...idle(), value } : ready(value));
      }
    } catch (error) {
      if (signal?.aborted || epoch !== this.session.epoch) return;
      if (connection && await this.session.relocatePlex?.(connection, epoch, error, signal)) return;
      if (!signal?.aborted && epoch === this.session.epoch && !quiet) set(failed(error, previous));
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
}

/** Retry only protocol-declared temporary title reads (read-retry.ts). */
export const titleRetryDelay = readRetryDelay;

type SliceValue<K extends 'titles' | 'related' | 'library' | 'collections'> = {
  titles: DetailModel;
  related: Row[];
  library: LibraryModel;
  collections: CollectionModel;
}[K];

function libraryModel(
  result: V.LibraryContents,
  items: V.RowEntry[],
  pages: number,
  query: LibraryQuery,
  images: Images,
  artWidth: number,
): LibraryModel {
  const library = result.library;
  const filters = library.browse.filters;
  const image = library.artwork.find(a => a.kind === 'backdrop');
  const cards: Card[] = items.map(item => {
    const card = withDateDisplay(entry(item, images, artWidth), library.dateDisplay);
    return libraryCardArtwork(card, library.presentation?.card);
  });
  const media = mediaClass(library.media);
  const startOffset = normalizedStart(query.start);
  return {
    presentation: library.presentation ?? (media === 'music' || media === 'audiobook' || media === 'podcast' ? { card: 'square' } : undefined),
    media,
    tabs: library.tabs,
    browseFilters: filters,
    facets: libraryBrowseFacets(filters.facets),
    query: query.query,
    facetFilters: query.facets,
    id: library.id,
    name: library.name,
    kind: library.kind,
    dateDisplay: library.dateDisplay ?? 'year',
    backdrop: image ? artworkURL(image, artWidth, Math.ceil(artWidth * 9 / 16), images) ?? '' : '',
    sorts: library.browse.sorts.map(s => ({ id: s.id, label: msg(library.id === WATCHLIST_ID && s.id === 'added' ? 'watchlist.sort.added' : media === 'photo' && s.id === 'released' ? 'gallery.dateTaken' : `library.sort.${s.id}`), directions: s.directions })),
    sort: result.sort,
    direction: result.direction,
    kinds: (filters.kind ?? []).map(k => ({ id: k, label: msg(`library.kind.${k}`) })),
    genres: (filters.genre ? filters.genres ?? [] : []).map(g => ({ id: g, label: g })),
    kindFilter: query.kind ?? '',
    genreFilter: query.genre ?? '',
    playedFilter: query.played === undefined ? '' : String(query.played),
    favoriteFilter: query.favorite === true,
    yearFilter: query.year ?? 0,
    canYear: !!filters.year,
    canCollectionId: !!filters.collectionId,
    canPlayed: !!filters.played,
    canFavorite: !!filters.favorite,
    availabilityFilter: query.availability ?? '',
    canAvailability: result.library.id === WATCHLIST_ID,
    items: cards,
    more: result.continuation === 'more',
    ...(Number.isSafeInteger(result.total) && result.total! >= 0 ? { total: result.total } : {}),
    ...(startOffset ? { startOffset } : {}),
    pages,
  };
}

/** A library as a page scoped to it (a person opened from it) needs it. */
export interface LibraryScope { kind: string; media?: V.MediaClass; presentation?: V.Library['presentation'] }

/**
 * The i18n keys heading a person's movie-kind and other titles on a page in a library's scope.
 * Only a video library of posters holds movies and TV shows: a landscape (or square) library of
 * movie-kind items holds clips, scenes or home videos, and a book or audio library holds books;
 * their titles are just "Titles". A movies library never calls its titles TV shows, nor a shows
 * library its titles movies. Without a library, "Movies" and "TV Shows".
 */
export function personSectionLabels(scope: LibraryScope | undefined): { movies: string; tv: string } {
  if (!scope) return { movies: 'person.movies', tv: 'person.tvShows' };
  const video = (scope.media ?? 'video') === 'video' && (scope.presentation?.card ?? 'poster') === 'poster';
  return {
    movies: video && scope.kind !== 'shows' ? 'person.movies' : 'person.titles',
    tv: video && scope.kind !== 'movies' ? 'person.tvShows' : 'person.titles',
  };
}

/** A library's collections page: its cards and the server's cursor for the next ('' at the end). */
export interface CollectionPage { items: Card[]; cursor: string }

const PARTS_HELD = 48;
const COLLECTIONS_REVALIDATE_MS = 60_000;
/** Collections reads running at once; more wait in the side lane. */
const SIDE_READS = 2;
function partKey(part: 'rows' | 'collections' | 'genres' | 'jump', id: string, tab?: string, search?: string): string {
  if (part === 'collections') return `${part}\u0000${id}\u0000${tab ?? ''}\u0000${search ?? ''}`;
  // Rows: one key per recommended tab that has its own (recommendationTab()); the library's own otherwise.
  return part === 'rows' && tab ? `${part}\u0000${id}\u0000${tab}` : `${part}\u0000${id}`;
}
