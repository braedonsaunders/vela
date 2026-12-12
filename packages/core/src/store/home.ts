// Home: the server's heroes and rows, more rows as the viewer scrolls, more items as a row pages,
// and the libraries the shell lists as destinations.
import type * as V from '../wire';
import { libraryExperience } from '../library-presentation';
import { mediaClass } from '../media';
import { hasClientDeclaration, hasLateLibraries, needsHomeChannelProbe, type LateLibraries } from '../adapter/capabilities';
import { advertise } from '../adapter/advertise';
import { supersededRow, VelaError } from '../adapter/errors';
import { artworkURL } from '../discovery/artwork';
import { card, entry, feedRow, homeModel, isSurfaceRow } from '../discovery/models';
import { adoptHome, homeWatched, matchRows, progressRow, reconcileShelves, recorded, type Watched } from '../discovery/progress';
import { decide, later, observations, place, project, type Mark, type Stop } from './home-progress';
import { homeWatch, type Change } from './watch-state';
import type { Card, Destination, HomeModel, Row } from '../models';
import type { Connection } from '../adapter/connection';
import type { ServerAdapter } from '../adapter';
import type { Session } from './session';
import { failed, idle, loading, ready, type Load, type Loadable, type StateBox } from './state';
import type { VelaState } from './index';
import { withReadRetry, type ReadRetryOptions } from './read-retry';
import { shownHeroCards, withNamedLibraries, withoutHiddenLibraries } from '../library-order';
import { homeHiddenLibraries } from './library-orders';

export interface HomeState extends Loadable<HomeModel> {
  /** Ether can advertise Live TV with no channels. Unknown after an unsuccessful probe. */
  liveChannels?: 'checking' | 'empty' | 'present';
  /** The first Home answer has taken long enough that the viewer needs choices, not only a skeleton. */
  slow: boolean;
  /** Rows whose next items are being read. */
  rowsLoading: string[];
  /** The next page of rows: being read, failed, or none left. */
  moreRows: Load | 'end';
  /** Advances after a stop is reconciled so mounted library progress rows can refresh. */
  progressRevision: number;
}

export const initialHome: HomeState = { ...idle<HomeModel>(), slow: false, rowsLoading: [], moreRows: 'idle', progressRevision: 0 };

const PAGE_ITEMS = 20;
const LIBRARY_PAGES = 100;
const RECONCILE_RETRIES = 2;
const RECONCILE_DELAY_MS = 500;
/** A fresh Home read covers at most this many pages of rows (what the viewer scrolled through). */
const HOME_PAGES = 10;
/** A row's next page holding only items already shown reads on, at most this many pages. */
const ROW_SKIP_PAGES = 5;
/**
 * After a Home progress read starts, the next one waits this long. Every read issues the server's
 * ranking receipts for what it returns, so stops in a row (skipping through audiobook parts,
 * zapping between titles) share one read instead of one each; the first after a quiet spell runs
 * at once. The watched position itself is drawn locally at once (`watched`).
 */
export const RECONCILE_SPACING_MS = 30_000;
export const HOME_REFRESH_SPACING_MS = 60_000;
/** After an ambient Home read that failed, the next ambient read waits this long from the failure instead. */
export const HOME_REFRESH_FAILURE_FLOOR_MS = 5_000;
export const HOME_SLOW_MS = 7_000;
/** Cleanup age for inactive values and stops with no reconcile request. */
export const LEDGER_MS = 120_000;
/** A Home read that has not finished by then is cancelled (two 60-second bootstrap waits plus the requests). */
const READ_LIFETIME_MS = 180_000;
/** A stop's identity: its title and the confirmed values it carries. */
const stopKey = (watched: Watched) =>
  JSON.stringify([watched.titleId, watched.positionSeconds, watched.finished, watched.played ?? null, watched.viewedAt ?? null, watched.sequence ?? null]);
/** A reconcile that takes the server's answer as it is. */
const ANY_PROGRESS: Watched = { titleId: '', positionSeconds: 0, finished: false };

/** What Home's progress shelves show of the viewer's progress: each shelf's purpose and, in order,
 * its cards and where the viewer is in each. Row ids, receipts and cursors are not progress. */
function progressShown(home: HomeModel): string {
  return JSON.stringify(home.rows.filter(progressRow).map(row => [row.purpose, row.items.map(card =>
    [card.id, card.progressSeconds, card.played, card.episodeContext, card.media?.readingFraction, card.media?.readingLocator])]));
}

/** Whether a stop of this media class can change Home's progress shelves. Music (a track, a
 * concert's audio) and photos never enter Continue, so their stops leave Home alone; an unknown
 * class (a video title the caller did not describe) does. */
export function reconcilesHome(media?: V.MediaClass): boolean {
  return media !== 'music' && media !== 'photo';
}

export type HomePresentation = 'skeleton' | 'slow' | 'ready' | 'failed';

/** Home's time/state transition is pure so behaviour tests do not need to wait seven seconds. */
export function homePresentation(load: Load, hasValue: boolean, elapsedMs: number): HomePresentation {
  if (hasValue || load === 'ready') return 'ready';
  if (load === 'failed') return 'failed';
  return elapsedMs >= HOME_SLOW_MS ? 'slow' : 'skeleton';
}

export class Home {
  private slowTimer: ReturnType<typeof setTimeout> | undefined;
  private reading: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private refreshController: AbortController | undefined;
  private liveProbe?: AbortController;
  private refreshedAt = Number.NEGATIVE_INFINITY;
  // Only whole layout adoption advances published. A shown stop supersedes a load's failure.
  private publication = 0;
  private published = 0;
  private superseded = 0;
  // A load started before the last shown stop or confirmed change, or before the read whose
  // layout is shown, adopts nothing.
  private stopped = 0;
  private readonly reads = new Map<number, AbortController>();
  private ambient?: AbortController;
  private readonly ledger = new Map<string, Stop>();
  // The stops shown per title while it has an entry, by value: callers need not pass one object.
  private readonly shownStops = new Map<string, Set<string>>();
  private confirmed = 0;
  private dirty = 0;
  private readonly marks = new Map<string, Mark>();
  private readonly removed = new Map<string, number>();
  private reconcilePending: Watched | undefined;
  private reconcileReading: Promise<void> | undefined;
  private reconcileController: AbortController | undefined;
  private reconcileGeneration = 0;
  /** When the last progress read started, and the wait before the next one (RECONCILE_SPACING_MS). */
  private reconciledAt = Number.NEGATIVE_INFINITY;
  private reconcileSpacing: AbortController | undefined;
  /** The adapter whose library answers Home follows (followLibraries), and what stops it. */
  private naming: { adapter: ServerAdapter & LateLibraries; stop: () => void } | undefined;
  /** Full Home reads committed (a load, a refresh, a progress read of Home itself), the same as the
   * last or not: each grants a hidden shelf one more read-on (readOnHidden). */
  private fullReads = 0;
  /** Each hidden shelf's read-on (readOnHidden), by its id: the Home read and hidden libraries it
   * was granted for, and whether it still reads. */
  private readonly readOns = new Map<string, { generation: string; running: boolean }>();
  /** Which libraries named so far Home trusts: one more each time the viewer hides a first library
   * after Home was read with none hidden (distrustLibraries). A read started before commits nothing. */
  private trusted = 0;
  /** Whether the viewer hid a library at the last change of the store (distrustLibraries). */
  private hiding = false;
  /** The See all pages opened from Home (Rows.seed, Rows.load), by id. */
  private readonly homePages = new Set<string>();

  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly artWidth: () => number,
    private readonly slowDelayMs = HOME_SLOW_MS,
    private readonly reconcileDelayMs = RECONCILE_DELAY_MS,
    private readonly reconcileSpacingMs = RECONCILE_SPACING_MS,
    /** Waits between attempts of a refused bootstrap read (ReadRetryOptions.sleep); injected by tests. */
    private readonly retrySleep?: ReadRetryOptions['sleep'],
    /** A monotonic clock in milliseconds for the ledger's expiry; injected by tests. */
    private readonly clock: () => number = () => performance.now(),
  ) {
    session.onReset(() => {
      if (this.slowTimer) clearTimeout(this.slowTimer);
      this.artworkReads.clear();
      this.cancelReads();
      this.naming?.stop();
      this.naming = undefined;
      this.homePages.clear();
      this.trusted++;
      this.box.update('home', () => initialHome);
      this.box.update('libraries', () => idle());
    });
    // A first library hidden, as the viewer hides it or as their stored choice arrives.
    box.subscribe(() => this.distrustLibraries());
  }

  private update(change: (home: HomeState) => HomeState): void {
    this.box.update('home', change);
  }

  private cancelReads(): void {
    for (const controller of this.reads.values()) controller.abort();
    this.reads.clear();
    this.reading = this.controller = undefined;
    this.resolving = undefined;
    this.refreshController = this.ambient = undefined;
    this.liveProbe?.abort();
    this.liveProbe = undefined;
    this.refreshedAt = this.reconciledAt = Number.NEGATIVE_INFINITY;
    this.reconcilePending = this.reconcileReading = undefined;
    this.reconcileGeneration++;
    this.reconcileController?.abort();
    this.reconcileSpacing?.abort();
    this.reconcileController = this.reconcileSpacing = undefined;
    this.ledger.clear();
    this.shownStops.clear();
    this.confirmed = this.dirty = 0;
    this.marks.clear();
    this.removed.clear();
    this.readOns.clear();
  }

  // A ticket pins progress until its last observation. Bound even transports that ignore abort,
  // allowing two 60-second bootstrap retry waits plus time for the requests themselves.
  private begin(controller = new AbortController()) {
    const start = ++this.publication, epoch = this.session.epoch, trust = this.trusted;
    this.reads.set(start, controller);
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), READ_LIFETIME_MS);
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Home read cancelled')), { once: true });
    });
    const current = () => epoch === this.session.epoch && trust === this.trusted;
    return {
      start, epoch, signal, controller, current,
      wait: <T>(answer: Promise<T>) => Promise.race([answer, cancelled]),
      relocate: (connection: Connection, error: unknown) => !signal.aborted &&
        Promise.race([this.session.relocatePlex?.(connection, epoch, error, signal), cancelled]).catch(() => false),
      end: () => { clearTimeout(timer); this.reads.delete(start); },
    };
  }

  private revoke(): void {
    this.superseded = ++this.publication;
    this.refreshController?.abort();
    this.refreshController = this.ambient = undefined;
  }

  /** A See all page opened from Home, as Home's See all seeds it or its address says so. */
  openedFromHome(id: string): void {
    this.homePages.add(id);
  }

  /** Whether a See all page held came from Home: one opened from Home, one of a shelf on Home
   * (`shelves`), or any whose id is not a library's own (`library:<id>:<row>`), as pages held
   * before Home marked them were told apart. A library's own pages name their titles by it. */
  private homePage(id: string, shelves: ReadonlySet<string>): boolean {
    return this.homePages.has(id) || shelves.has(id) || !/^library:[^:]+:/.test(id);
  }

  /** Which libraries named so far Home trusts (trusted): See all pages read before it changed are read again. */
  libraryTrust(): number {
    return this.trusted;
  }

  /** Once a first library is hidden, discard Home and its pages and reload with library lookups enabled. */
  private distrustLibraries(): void {
    const state = this.box.get();
    // A store without sign-in state (some tests build one) hides nothing.
    if (!state.auth) return;
    const hiding = !!homeHiddenLibraries(state)?.length;
    const first = hiding && !this.hiding;
    this.hiding = hiding;
    const naming = this.naming;
    if (!first || !naming?.adapter.forgetLibraries) return;
    this.trusted++;
    naming.adapter.forgetLibraries();
    this.cancelReads();
    // Every See all page from Home goes (homePage), whether Home lists its shelf now or not; a
    // library's own pages stay. One being read shows nothing until it reads again when it lands
    // (Rows.load).
    const reread = state.home.load !== 'idle';
    // Home loads again from nothing (a read that fails shows Try again), in the same change as its pages.
    const now = this.box.get();
    const shelves = new Set(now.home.value?.rows.map(row => row.id));
    const rows = Object.fromEntries(Object.entries(now.rows).flatMap(([id, page]) =>
      !this.homePage(id, shelves) ? [[id, page]] : page.load === 'loading' ? [[id, loading<Row>()]] : []));
    this.box.replace({ ...now, rows, home: reread ? { ...initialHome, progressRevision: now.home.progressRevision } : now.home });
    if (reread) void this.load();
  }

  /** Read home unless it is already read or being read. */
  ensure(): Promise<void> {
    if (this.box.get().home.load === 'idle') return this.load();
    return this.reading ?? Promise.resolve();
  }

  /** Read home again when the viewer asks. */
  load(): Promise<void> {
    if (this.reading) return this.reading;
    const controller = new AbortController();
    this.controller = controller;
    this.refreshedAt = Date.now();
    this.revoke();
    const reading = this.read(controller).finally(() => {
      controller.abort();
      if (this.reading !== reading) return;
      this.reading = undefined;
      this.controller = undefined;
    });
    this.reading = reading;
    this.update(home => ({ ...home, code: undefined, status: undefined, failure: undefined, ...loading(home), slow: false }));
    return reading;
  }

  /** The viewer explicitly asked to try again. Stop this read, then start one replacement. */
  async retry(): Promise<void> {
    const reading = this.reading;
    if (reading) {
      this.controller?.abort();
      this.controller = undefined;
      await reading;
    }
    await this.load();
  }

  private async read(controller: AbortController): Promise<void> {
    const ticket = this.begin(controller);
    const { start: generation, epoch, signal } = ticket;
    if (this.slowTimer) clearTimeout(this.slowTimer);
    const slowTimer = setTimeout(() => {
      if (!ticket.current() || signal.aborted) return;
      this.update(home => homePresentation(home.load, home.value !== undefined, HOME_SLOW_MS) === 'slow'
        ? { ...home, slow: true }
        : home);
    }, this.slowDelayMs);
    this.slowTimer = slowTimer;
    let connection: Connection | undefined;
    try {
      connection = await ticket.wait(this.session.ready());
      if (signal.aborted) return;
      const api = connection.adapter;
      this.followLibraries(api);
      const declaration = this.session.negotiate(api);
      if (!hasClientDeclaration(api) || !api.independentHomeBootstrap) await ticket.wait(declaration);
      // The Home answer can arrive while a server checks the declaration and warms playback.
      // Publication still waits for the compatibility check to succeed.
      const [home] = await ticket.wait(Promise.all([this.readBootstrap(connection, false, signal), declaration]));
      const bootstrap = { ...home, capabilities: advertise(api, home.capabilities) };
      if (signal.aborted) return;
      this.session.check(epoch, 'home');
      const images = await ticket.wait(connection.images());
      const model = homeModel(bootstrap, images, this.artWidth());
      if (signal.aborted || !ticket.current()) return;
      if ((generation < this.stopped || generation < this.published) && this.box.get().home.value) {
        this.settle();
        return;
      }
      this.published = generation;
      this.session.adoptCapabilities(bootstrap.capabilities);
      this.session.searchCapabilities = bootstrap.capabilities;
      this.settleExperiences();
      if (model.liveAvailable) this.checkLiveChannels(connection, true);
      if (!ticket.current()) return;
      this.fullReads++;
      this.update(home => this.withLate({ ...home, ...ready(this.project(model, generation, observations(model.rows, model.hero))), slow: false, rowsLoading: [], moreRows: 'idle' }));
      if (!model.liveAvailable) this.checkLiveChannels(connection, false);
      this.readOnHidden();
    } catch (error) {
      if (!ticket.current() || controller !== this.controller) return;
      // A failed read that something newer superseded fails nothing: Home stays as shown, settled.
      if (this.keptOver(generation)) return;
      if (connection && await ticket.relocate(connection, error)) return;
      if (!ticket.current() || controller !== this.controller || this.keptOver(generation)) return;
      this.update(home => ({ ...home, ...failed(error, home), slow: false }));
    } finally {
      ticket.end();
      clearTimeout(slowTimer);
      if (this.slowTimer === slowTimer) this.slowTimer = undefined;
    }
  }

  /** Whether a load under `generation` was superseded (a read started or a stop was shown since)
   * while Home has a value: if so, Home keeps what it shows and settles ready, with no error. */
  private keptOver(generation: number): boolean {
    if (generation >= this.superseded || !this.box.get().home.value) return false;
    this.settle();
    return true;
  }

  /** Home keeps what it shows and settles ready, with no error. */
  private settle(): void {
    this.update(home => home.value
      ? { ...home, ...ready(home.value), code: undefined, status: undefined, failure: undefined, slow: false }
      : home);
  }

  /** Takes each library a server names (Jellyfin's lookups, whichever read asked them and however
   * late) to Home on show, heroes and shelves, and to the See all pages held. */
  private followLibraries(adapter: ServerAdapter): void {
    if (this.naming?.adapter === adapter || !hasLateLibraries(adapter)) return;
    this.naming?.stop();
    const epoch = this.session.epoch;
    const stop = adapter.onLibrariesNamed(named => {
      if (epoch !== this.session.epoch) return;
      this.update(home => this.withLate(home));
      this.box.update('rows', rows => {
        let changed = false;
        const next = Object.fromEntries(Object.entries(rows).map(([id, page]) => {
          const items = page.value && withNamedLibraries(page.value.items, named);
          if (!page.value || items === page.value.items) return [id, page];
          changed = true;
          return [id, { ...page, value: { ...page.value, items } }];
        }));
        return changed ? next : rows;
      });
      this.readOnHidden();
    });
    // Reads wait for the server's library lookups only while the viewer hides a library; the
    // lookups run on behind the read either way and reach Home above.
    adapter.waitForLibraries?.(() => !!homeHiddenLibraries(this.box.get())?.length);
    this.naming = { adapter, stop: () => { stop(); adapter.waitForLibraries?.(undefined); } };
  }

  /** The libraries the server has named for the viewer so far (LateLibraries.namedLibraries). */
  private namedLibraries(): ReadonlyMap<string, string> {
    return this.naming?.adapter.namedLibraries() ?? new Map();
  }

  /** Home with the libraries the server has named on its heroes and shelves (a read commits the
   * cards it brought against them, so one named while it ran stays); the same Home when none changes. */
  private withLate(home: HomeState): HomeState {
    const named = this.namedLibraries();
    if (!home.value || !named.size) return home;
    const hero = withNamedLibraries(home.value.hero, named);
    let changed = hero !== home.value.hero;
    const rows = home.value.rows.map(row => {
      const items = withNamedLibraries(row.items, named);
      if (items === row.items) return row;
      changed = true;
      return { ...row, items };
    });
    return changed ? { ...home, value: { ...home.value, hero, rows } } : home;
  }

  private checkLiveChannels({ adapter }: Connection, offered: boolean): void {
    if (!offered) {
      this.liveProbe?.abort();
      this.liveProbe = undefined;
      this.update(home => home.liveChannels === undefined ? home : { ...home, liveChannels: undefined });
      return;
    }
    if (!needsHomeChannelProbe(adapter) || this.liveProbe) return;
    const probe = new AbortController();
    this.liveProbe = probe;
    if (!this.box.get().home.liveChannels) this.update(home => ({ ...home, liveChannels: 'checking' }));
    const settle = (result?: 'empty' | 'present') => {
      if (this.liveProbe !== probe) return;
      this.liveProbe = undefined;
      this.update(home => {
        const liveChannels = result ?? (home.liveChannels === 'checking' ? undefined : home.liveChannels);
        return liveChannels === home.liveChannels ? home : { ...home, liveChannels };
      });
    };
    const timeout = setTimeout(() => { probe.abort(); settle(); }, 10_000);
    void adapter.channels(undefined, 1, probe.signal).then(
      page => settle(!Array.isArray(page?.items) ? undefined
        : page.items.length ? 'present' : page.continuation === 'exhausted' ? 'empty' : undefined),
      () => settle(),
    ).finally(() => clearTimeout(timeout));
  }

  /** A quiet Home read, shared by lifecycle events and confirmed viewer mutations. */
  async refresh(reason: 'ambient' | 'mutation', now = Date.now()): Promise<void> {
    const trust = this.trusted;
    const change = reason === 'mutation' ? this.dirty : 0;
    if (change) this.dirty = 0;
    if (reason === 'mutation' && this.reading) await this.reading;
    if (change && (this.published > change || change !== this.confirmed && !this.dirty)) return;
    if (trust !== this.trusted || this.reading || !this.box.get().home.value) return;
    // A stop being confirmed (its reconcile asked for, waiting, retrying or reading) is read by
    // that reconcile, not here. Both fields are cleared on session reset.
    if (reason === 'ambient' && (this.refreshController || this.reconcilePending || this.reconcileController || now - this.refreshedAt < HOME_REFRESH_SPACING_MS)) return;

    this.revoke();
    const controller = new AbortController();
    this.refreshController = controller;
    this.refreshedAt = now;
    if (reason === 'ambient') this.ambient = controller;
    const ticket = this.begin(controller);
    const generation = ticket.start;
    const started = Date.now();
    try {
      const connection = await ticket.wait(this.session.ready());
      const { home: fresh, capabilities } = await ticket.wait(this.readFresh(connection, controller.signal, true));
      if (!ticket.current() || controller.signal.aborted || generation < this.published || !this.box.get().home.value) return;
      this.published = generation;
      this.session.adoptCapabilities(capabilities);
      if (fresh.liveAvailable) this.checkLiveChannels(connection, true);
      if (controller.signal.aborted) return;
      this.update(home => {
        if (!home.value) return home;
        const current = home.value.liveAvailable === fresh.liveAvailable ? home.value : { ...home.value, liveAvailable: fresh.liveAvailable };
        const value = this.project(adoptHome(current, fresh), generation, observations(fresh.rows, fresh.hero));
        if (value === home.value) return home;
        // Progress moved on another device: library pages' progress rows read again, as after a
        // stop (reconcile). A confirmed mutation already tells them itself.
        const moved = reason === 'ambient' && progressShown(value) !== progressShown(home.value);
        return this.withLate({ ...home, value, ...this.paged(home, value), ...(moved ? { progressRevision: home.progressRevision + 1 } : {}) });
      });
      // A Home read the same as the last still counts: a read-on that failed is tried again.
      if (controller.signal.aborted) return;
      this.fullReads++;
      if (!fresh.liveAvailable) this.checkLiveChannels(connection, false);
      this.readOnHidden();
    } catch {
      // Time the short retry floor from failure, even for a device that woke before its network.
      if (reason === 'ambient' && generation >= this.published && !controller.signal.aborted) {
        const failedAt = now + Date.now() - started;
        this.refreshedAt = failedAt - HOME_REFRESH_SPACING_MS + HOME_REFRESH_FAILURE_FLOOR_MS;
      }
    } finally {
      ticket.end();
      if (this.ambient === controller) this.ambient = undefined;
      if (this.refreshController === controller) this.refreshController = undefined;
      // Only a displaced confirmed write needs repair. A covering load or newer write wins.
      if (change && controller.signal.aborted && ticket.current() && this.confirmed === change) {
        if (this.reading) await this.reading;
        if (ticket.current() && this.confirmed === change && this.published < change && !this.refreshController) void this.refresh('mutation');
      }
    }
  }

  private readonly artworkReads = new Map<string, Promise<Card>>();

  /**
   * Refresh one hero's signed art (its grant was refused) from the hero's own title, without
   * replacing the carousel, progress or paged rows. Never a Home read: that issues a ranking
   * receipt for every entry, and a hero whose images keep failing (an image service under load)
   * would ask once per carousel turn. Concurrent asks for one hero share a read.
   */
  async refreshArtwork(id: string): Promise<{ backdrop: string; poster: string } | undefined> {
    const epoch = this.session.epoch;
    let read = this.artworkReads.get(id);
    if (!read) {
      const next = (async () => {
        const connection = await this.session.ready();
        const detail = await connection.adapter.detail(id, true);
        return card(detail.title, '', await connection.images(), this.artWidth());
      })();
      read = next;
      this.artworkReads.set(id, next);
      void next.finally(() => { if (this.artworkReads.get(id) === next) this.artworkReads.delete(id); }).catch(() => {});
    }
    const fresh = await read;
    this.session.check(epoch, 'hero artwork');
    this.update(home => !home.value ? home : ({ ...home, value: {
      ...home.value, hero: home.value.hero.map(hero => hero.id === id ? { ...hero, backdrop: fresh.backdrop, backdropFit: fresh.backdropFit,
        poster: fresh.poster, posterFit: fresh.posterFit, logo: fresh.logo } : hero),
    } }));
    return fresh;
  }

  /** Where the viewer left a title, applied at once to Continue Watching and the hero. A stop
   * whose reconcile follows (`kept`: not music or photos) is kept over overlapping reads. */
  watched(watched: Watched, kept = true): void {
    this.revoke();
    this.stopped = this.publication;
    this.retire();
    if (kept) {
      this.ledger.set(watched.titleId, { origin: watched, winner: watched, at: this.publication, expires: this.clock() + LEDGER_MS });
      const shown = this.shownStops.get(watched.titleId) ?? new Set<string>();
      this.shownStops.set(watched.titleId, shown.add(stopKey(watched)));
    }
    this.update(home => {
      if (!home.value) return home;
      const value = kept ? project(home.value, this.publication, this.ledger, new Map([[watched.titleId, watched]]), this.marks, this.removed)
        : homeWatched(home.value, watched);
      return value === home.value ? home : { ...home, value };
    });
  }

  changed(id: string, change: Change): void {
    this.revoke();
    this.stopped = this.publication;
    this.retire();
    const at = this.confirmed = this.dirty = this.publication;
    if (change.played !== undefined) this.marks.set(id, { at, played: change.played, season: change.season });
    if (change.continueWatching === false) this.removed.set(id, at);
    const { played, season, continueWatching, ...metadata } = change;
    this.update(home => {
      if (!home.value) return home;
      const base = Object.keys(metadata).length ? homeWatch(home.value, id, metadata) : home.value;
      return { ...home, value: project(base, at - 1, this.ledger, new Map(), this.marks, this.removed) };
    });
  }

  private retire(): void {
    const oldest = Math.min(...this.reads.keys());
    const now = this.clock();
    let dependent = oldest;
    for (const [id, stop] of this.ledger) {
      if (stop.expires <= now && (stop.settled ? oldest > stop.settled : !stop.requestedBatch)) this.ledger.delete(id);
      else dependent = Math.min(dependent, stop.at);
    }
    for (const id of this.shownStops.keys()) if (!this.ledger.has(id)) this.shownStops.delete(id);
    for (const [id, mark] of this.marks) if (mark.at < dependent) this.marks.delete(id);
    for (const [id, at] of this.removed) if (at < oldest) this.removed.delete(id);
  }

  // Select from the raw response, then project onto the assembled layout exactly once.
  private project(model: HomeModel, start: number, incoming: Map<string, Card>, own?: Watched): HomeModel {
    this.retire();
    const places = new Map<string, Watched>();
    for (const [id, stop] of this.ledger) {
      const card = incoming.get(id);
      if (!card) {
        if (!stop.settled || start < stop.settled) places.set(id, stop.winner);
        continue;
      }
      const next = decide(stop, card, start, own);
      if (!next) continue;
      if (next !== stop.winner) {
        stop.winner = next;
        stop.accepted = start;
      }
      places.set(id, next);
    }
    return project(model, start, this.ledger, places, this.marks, this.removed);
  }

  /**
   * Re-read the progress shelves once, with no position to wait for: reading progress (a book's
   * place is a locator, not seconds) changes Continue rows the way a playback stop does.
   */
  refreshProgress(): Promise<void> {
    return this.reconcile(ANY_PROGRESS);
  }

  /**
   * Re-read only the server-owned progress presentation after a confirmed playback stop: the
   * progress shelves Home shows, each on its own, when the title is on one; otherwise Home. A
   * newer stop replaces one waiting or in flight, and reads are spaced (RECONCILE_SPACING_MS).
   */
  reconcile(watched: Watched): Promise<void> {
    this.ambient?.abort();
    const stop = this.ledger.get(watched.titleId);
    if (stop && !stop.settled) {
      const key = stopKey(watched);
      // The shown stop's own reconcile joins its batch. An earlier shown stop's is obsolete; one
      // never shown (playback could not confirm it) replaces the entry and reads.
      if (stopKey(stop.origin) === key) {
        watched = stop.origin;
        stop.requestedBatch = this.reconcileGeneration + 1;
      } else if (this.shownStops.get(watched.titleId)?.has(key)) return Promise.resolve();
      else this.ledger.delete(watched.titleId);
    }
    this.reconcilePending = watched;
    this.reconcileGeneration++;
    this.reconcileController?.abort();
    return this.drain();
  }

  /** The session's reconcile drain, started unless one runs. */
  private drain(): Promise<void> {
    if (!this.reconcileReading) {
      const reading = this.drainReconciles().finally(() => {
        if (this.reconcileReading !== reading) return;
        this.reconcileReading = undefined;
        if (this.reconcilePending) return this.drain();
      });
      this.reconcileReading = reading;
    }
    return this.reconcileReading;
  }

  private async drainReconciles(): Promise<void> {
    const epoch = this.session.epoch;
    while (this.reconcilePending && epoch === this.session.epoch) {
      const due = this.reconciledAt + this.reconcileSpacingMs - Date.now();
      if (due > 0) {
        const spacing = new AbortController();
        this.reconcileSpacing = spacing;
        // A session reset ends the wait (and clears what was pending); a newer stop only replaces it.
        await wait(due, spacing.signal).catch(() => {});
        if (this.reconcileSpacing === spacing) this.reconcileSpacing = undefined;
        continue;
      }
      const watched = this.reconcilePending;
      this.reconcilePending = undefined;
      const generation = this.reconcileGeneration;
      const controller = new AbortController();
      this.reconcileController = controller;
      this.reconciledAt = Date.now();
      await this.reconcileOne(watched, generation, controller.signal);
      if (generation === this.reconcileGeneration) {
        const at = ++this.publication;
        for (const stop of this.ledger.values()) {
          if (stop.requestedBatch && stop.requestedBatch <= generation) stop.settled ??= at;
        }
      }
      if (this.reconcileController === controller) this.reconcileController = undefined;
    }
  }

  private async reconcileOne(watched: Watched, generation: number, signal: AbortSignal): Promise<void> {
    const epoch = this.session.epoch;
    const entry = this.ledger.get(watched.titleId);
    for (let attempt = 0; attempt <= RECONCILE_RETRIES; attempt++) {
      // Each read starts a generation: what it adopts beyond the title is guarded like any read's.
      const ticket = this.begin(this.reconcileController);
      let start = ticket.start;
      try {
        const connection = await ticket.wait(this.session.ready());
        // A title Home already shows on a progress shelf is brought up to date by reading those
        // shelves alone. Anything else (the first stop of a title, an audiobook part whose book is
        // the card, a book's reading place) may need a shelf Home does not show yet: Home itself.
        const shown = this.box.get().home.value?.rows.filter(progressRow) ?? [];
        const holding = watched === ANY_PROGRESS ? [] : shown.filter(row => row.items.some(card => card.id === watched.titleId));
        const read = holding.length ? await ticket.wait(this.readShelves(connection, shown)) : { rows: [], superseded: false };
        // The shelves that show the title must all have answered; otherwise Home itself. A shelf
        // whose id the server no longer knows (it re-minted Home's row ids when the feed
        // recomputed) means every row id on show is old: Home itself, so none is kept.
        const shelves = !read.superseded && holding.every(row => read.rows.some(fresh => fresh.id === row.id)) ? read.rows : [];
        if (signal.aborted || generation !== this.reconcileGeneration) return;
        let incoming: Map<string, Card>;
        let merge: (home: HomeModel) => HomeModel;
        if (shelves.length) {
          incoming = observations(shelves, [], watched);
          merge = home => reconcileShelves(home, shelves);
        } else {
          if (holding.length) start = ++this.publication;
          const { home: fresh } = await ticket.wait(this.readFresh(connection, signal));
          incoming = observations(fresh.rows, fresh.hero, watched);
          merge = home => adoptHome(home, fresh);
        }
        this.session.check(epoch, 'home progress');
        if (signal.aborted || generation !== this.reconcileGeneration) return;
        // Retry a lagging position, but accept absence and a demonstrably newer rewind.
        const value = incoming.get(watched.titleId);
        const behind = watched !== ANY_PROGRESS && value !== undefined && !recorded(value, watched)
          && !later(value.lastViewedAt, entry?.winner.viewedAt ?? watched.viewedAt);
        if (behind && attempt < RECONCILE_RETRIES) {
          await wait(this.reconcileDelayMs * (attempt + 1), signal);
          continue;
        }
        if (behind) return;
        // A read adopts layout only if it started after the read whose layout is shown.
        const whole = start > this.confirmed && start > this.published && !!this.box.get().home.value;
        if (whole && !shelves.length) {
          this.published = start;
          this.fullReads++;
        }
        this.superseded = ++this.publication;
        if (value && (!entry || entry.settled) && this.ledger.get(value.id) === entry && whole) {
          const winner = place(value);
          this.ledger.set(value.id, { origin: winner, winner, at: start, settled: this.publication, expires: this.clock() + LEDGER_MS });
        }
        if (!whole) incoming = value ? new Map([[value.id, value]]) : new Map();
        this.update(home => {
          const next = home.value && this.project(whole ? merge(home.value) : home.value, start, incoming, watched);
          return this.withLate({ ...home, value: next, progressRevision: home.progressRevision + 1, ...(next !== home.value ? this.paged(home, next) : {}) });
        });
        // Shelves read again may now be all hidden: a read-on, without a new Home read for it.
        if (whole) this.readOnHidden();
        return;
      } catch {
        return;
      } finally { ticket.end(); }
    }
  }

  /** Progress shelves read again one by one; one that cannot be read is left out (it keeps what it
   * shows). `superseded`: the server no longer knows one of the ids (404, 409). */
  private async readShelves(connection: Connection, rows: Row[]): Promise<{ rows: Row[]; superseded: boolean }> {
    if (!rows.length) return { rows: [], superseded: false };
    let superseded = false;
    const read = await Promise.all(rows.map(row => connection.adapter.row(row.id, undefined, PAGE_ITEMS).catch(error => {
      if (supersededRow(error)) superseded = true;
      return undefined;
    })));
    const images = await connection.images();
    return { rows: read.filter((row): row is V.Row => !!row).map(row => feedRow(row, images, this.artWidth())), superseded };
  }

  private readBootstrap(connection: Connection, fresh: boolean, signal: AbortSignal) {
    return withReadRetry(() => connection.adapter.home(fresh, signal), {
      signal,
      sleep: this.retrySleep,
      maxWaitSeconds: 60,
      retryTransient: error => error instanceof VelaError
        ? (error.status >= 500 && error.status < 600) || (error.status === 409 && error.detail.code === 'bootstrap_changed')
        : error instanceof TypeError,
    });
  }

  /**
   * Home read afresh as the server has it now: its first page, and further pages until as many
   * rows as Home shows are covered (the viewer scrolled through them), at most HOME_PAGES. A
   * further page that cannot be read ends the read there; its cursor is kept for the next page.
   * Returns the capabilities it brought too, which a caller adopts only if it publishes the read.
   */
  private async readFresh(connection: Connection, signal: AbortSignal, keepDepth = false): Promise<{ home: HomeModel; capabilities: V.ServerCapabilities }> {
    // Ether answers 409 bootstrap_changed (retry allowed) while its feed is being rebuilt, which
    // is exactly when a re-read happens: asked again on the server's terms before giving up.
    const bootstrap = await this.readBootstrap(connection, true, signal);
    signal.throwIfAborted();
    const images = await connection.images();
    signal.throwIfAborted();
    const capabilities = advertise(connection.adapter, bootstrap.capabilities);
    let fresh = homeModel({ ...bootstrap, capabilities }, images, this.artWidth());
    const shown = this.box.get().home.value?.rows ?? [];
    const coversShown = () => keepDepth ? matchRows(shown, fresh.rows).size >= shown.length : fresh.rows.length >= shown.length;
    for (let page = 1; page < HOME_PAGES && fresh.nextCursor && !coversShown(); page++) {
      if (signal.aborted) break;
      const cursor = fresh.nextCursor;
      const data = await connection.adapter.rows({ cursor, placement: 'home' }, true).catch(() => undefined);
      if (!data || data.continuation === 'more' && (!data.nextCursor || data.nextCursor === cursor)) break;
      fresh = { ...fresh, rows: [...fresh.rows, ...this.pageRows(fresh, data.items, images)], nextCursor: data.nextCursor ?? '' };
    }
    if (!keepDepth || signal.aborted) return { home: fresh, capabilities };
    const matched = matchRows(shown, fresh.rows);
    const featured = this.shownHeroIds(fresh);
    const rows = await Promise.all(fresh.rows.map(async row => {
      const count = matched.get(row)?.items.length ?? 0;
      let next = row;
      const seen = new Set(row.items.map(card => card.id));
      const cursors = new Set<string>();
      while (!signal.aborted && next.items.length < count && next.continuation === 'more' && next.nextCursor && !cursors.has(next.nextCursor)) {
        cursors.add(next.nextCursor);
        const data = await connection.adapter.row(row.id, next.nextCursor, PAGE_ITEMS).catch(() => undefined);
        if (!data || data.id !== row.id || data.continuation === 'more' && !data.nextCursor) break;
        const items = data.items
          .filter(item => row.purpose === 'watchlist' || item.kind !== 'title' || !featured.has(item.title.id))
          .map(item => entry(item, images, this.artWidth()))
          .filter(item => !seen.has(item.id) && !!seen.add(item.id));
        next = { ...next, items: [...next.items, ...items], nextCursor: data.nextCursor ?? '', continuation: data.continuation };
      }
      return next;
    }));
    return { home: { ...fresh, rows }, capabilities };
  }

  /** The titles of the heroes Home shows (the first six the viewer sees), which its rows' later
   * pages leave out; a candidate ranked after them keeps its card. */
  private shownHeroIds(model: HomeModel): Set<string> {
    return new Set(shownHeroCards(model.hero, homeHiddenLibraries(this.box.get())).map(card => card.id));
  }

  /** A further page of Home's rows: without the heroes' titles and without rows already listed. */
  private pageRows(model: HomeModel, rows: (V.Row | V.SurfaceRow)[], images: Awaited<ReturnType<Connection['images']>>): Row[] {
    const featured = this.shownHeroIds(model);
    const known = new Set(model.rows.map(row => row.id));
    return rows
      .filter(row => !known.has(row.id) && !!known.add(row.id))
      .map(row => {
        if (isSurfaceRow(row) || row.purpose === 'watchlist') return feedRow(row, images, this.artWidth());
        const items = row.items.filter(item => item.kind !== 'title' || !featured.has(item.title.id));
        return feedRow({ ...row, items }, images, this.artWidth());
      })
      // A plugin's surface row has no items of its own; it keeps its place.
      .filter(row => row.surface || row.items.length > 0);
  }

  /** Home's paging state for an adopted read: its next page from the new cursor; rows being paged
   * that are no longer on show (their id was re-minted) are no longer loading. */
  private paged(home: HomeState, value: HomeModel | undefined): Pick<HomeState, 'moreRows' | 'rowsLoading'> {
    const ids = new Set(value?.rows.map(row => row.id));
    return {
      moreRows: value?.nextCursor ? (home.moreRows === 'loading' ? 'loading' : 'idle') : 'end',
      rowsLoading: home.rowsLoading.filter(id => ids.has(id)),
    };
  }

  /**
   * The row on show as `row` (an id the server may since have re-minted) in Home read afresh now,
   * which Home then shows: for a See all whose row answered 404 or 409. Undefined when the fresh
   * Home has no such row (matched as matchRows does: key, else surface or purpose, name and
   * library). Concurrent asks share one read.
   */
  resolveRow(row: Row): Promise<Row | undefined> {
    const read = this.resolving ??= this.readResolved().finally(() => { if (this.resolving === read) this.resolving = undefined; });
    return read.then(rows => rows && [...matchRows([row], rows).keys()][0]);
  }

  private resolving: Promise<Row[] | undefined> | undefined;

  private async readResolved(): Promise<Row[] | undefined> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready();
    const trusted = this.trusted;
    const { home: fresh } = await this.readFresh(connection, new AbortController().signal);
    this.session.check(epoch, 'home rows');
    if (trusted !== this.trusted) return undefined;
    // Not a Home read that grants a read-on: a shelf found under a new id keeps the one it had.
    const shown = this.box.get().home.value;
    if (shown) for (const [next, row] of matchRows(shown.rows, fresh.rows)) {
      const granted = this.readOns.get(row.id);
      if (granted && !this.readOns.has(next.id)) this.readOns.set(next.id, granted);
    }
    this.box.update('home', home => {
      if (!home.value) return home;
      const value = adoptHome(home.value, fresh);
      return value === home.value ? home : this.withLate({ ...home, value, ...this.paged(home, value) });
    });
    return fresh.rows;
  }

  /** The next page of rows, without the heroes' titles and without rows already shown. */
  async moreRows(): Promise<void> {
    const state = this.box.get().home;
    const model = state.value;
    if (!model || !model.nextCursor || state.moreRows === 'loading' || state.moreRows === 'end') return;
    const epoch = this.session.epoch;
    const cursor = model.nextCursor;
    const trusted = this.trusted;
    this.box.update('home', home => ({ ...home, moreRows: 'loading' }));
    let connection: Connection | undefined;
    try {
      connection = await this.session.ready();
      const data = await connection.adapter.rows({ cursor, placement: 'home' });
      if (data.continuation === 'more' && (!data.nextCursor || data.nextCursor === cursor)) {
        throw new Error('Invalid home row continuation');
      }
      const images = await connection.images();
      this.session.check(epoch, 'home rows');
      this.box.update('home', home => {
        // Home was read afresh meanwhile: its own cursor pages on (paged).
        if (!home.value || home.value.nextCursor !== cursor || trusted !== this.trusted) return home.moreRows === 'loading' ? { ...home, moreRows: home.value?.nextCursor ? 'idle' : 'end' } : home;
        const rows = this.pageRows(home.value, data.items, images);
        const value = { ...home.value, rows: [...home.value.rows, ...rows], nextCursor: data.nextCursor ?? '' };
        return this.withLate({ ...home, value, moreRows: data.continuation === 'more' ? 'idle' : 'end' });
      });
      // A shelf on this page may be all hidden: it reads on within the Home read it came with.
      this.readOnHidden();
    } catch (error) {
      if (epoch !== this.session.epoch) return;
      if (connection && await this.session.relocatePlex?.(connection, epoch, error)) return;
      if (epoch === this.session.epoch) this.box.update('home', home => ({ ...home, moreRows: 'failed' }));
    }
  }

  /**
   * The next items of one row, appended in the server's order. A page holding only items already
   * shown (a row read afresh keeps items the viewer paged to) reads on, a few pages at most. A row
   * whose id the server no longer knows (404, 409: re-minted) is found again in Home read afresh
   * (resolveRow), once, and pages on from there with the page requests it has left (`pages`). A
   * read-on (`owned`) stops, without adding what it read, once it no longer owns the shelf.
   */
  async rowItems(rowId: string, resolved = false, owned?: () => boolean, pages = ROW_SKIP_PAGES): Promise<void> {
    const state = this.box.get().home;
    const row = state.value?.rows.find(r => r.id === rowId);
    if (!state.value || !row || !row.nextCursor || row.continuation !== 'more' || state.rowsLoading.includes(rowId)) return;
    const epoch = this.session.epoch;
    const featured = this.shownHeroIds(state.value);
    const trusted = this.trusted;
    this.setRowLoading(rowId, true);
    let again: Row | undefined;
    let asked = 0;
    let connection: Connection | undefined;
    try {
      connection = await this.session.ready();
      for (let cursor = row.nextCursor; asked < pages && cursor;) {
        // A read-on that no longer owns the shelf, or any paging once Home stopped trusting the
        // libraries it was read with (distrustLibraries), asks for no more.
        if ((owned && !owned()) || trusted !== this.trusted) break;
        asked++;
        const data = await connection.adapter.row(rowId, cursor, PAGE_ITEMS);
        if (data.id !== rowId) throw new Error('Wrong row returned');
        if (data.continuation === 'more' && (!data.nextCursor || data.nextCursor === cursor)) {
          throw new Error('Invalid home item continuation');
        }
        const images = await connection.images();
        this.session.check(epoch, 'home row');
        if ((owned && !owned()) || trusted !== this.trusted) break;
        let added = 0;
        const read = cursor;
        this.box.update('home', home => {
          const current = home.value?.rows.find(r => r.id === rowId);
          if (!home.value || !current || current.nextCursor !== read || trusted !== this.trusted) return home;
          const seen = new Set(current.items.map(item => item.id));
          const items = data.items
            .filter(item => current.purpose === 'watchlist' || item.kind !== 'title' || !featured.has(item.title.id))
            .map(item => entry(item, images, this.artWidth()))
            .filter(item => !seen.has(item.id) && !!seen.add(item.id));
          // Cards a library was named for while the page was read take it.
          const named = withNamedLibraries(items, this.namedLibraries());
          // A page of titles only from libraries the viewer hid adds nothing they see: read on.
          added = withoutHiddenLibraries(named, homeHiddenLibraries(this.box.get())).length;
          const next: Row = {
            ...current,
            items: [...current.items, ...named],
            nextCursor: data.nextCursor ?? '',
            continuation: data.continuation,
          };
          const rows = home.value.rows.map(r => (r.id === rowId ? next : r));
          return { ...home, value: { ...home.value, rows } };
        });
        const now = this.box.get().home.value?.rows.find(r => r.id === rowId);
        if (added || !now || now.continuation !== 'more') break;
        cursor = now.nextCursor;
      }
    } catch (error) {
      // The row keeps its cursor; the viewer can page again.
      if (!resolved && supersededRow(error) && epoch === this.session.epoch) again = await this.resolveRow(row).catch(() => undefined);
      else if (connection && epoch === this.session.epoch) await this.session.relocatePlex?.(connection, epoch, error);
    } finally {
      // Paging Home stopped trusting (distrustLibraries) leaves the shelf's loading to a read started since.
      if (epoch === this.session.epoch && trusted === this.trusted) this.setRowLoading(rowId, false);
    }
    if (again && again.id !== rowId && asked < pages) await this.rowItems(again.id, true, owned, pages - asked);
    // The viewer's own paging ended: a read-on that waited for the shelf may start.
    else if (!owned) this.readOnHidden();
  }

  /** What a read-on is granted for: the full Home reads so far and the libraries the viewer hid. */
  private readOnGeneration(): string | undefined {
    const hidden = homeHiddenLibraries(this.box.get());
    return hidden?.length ? [this.fullReads, ...hidden].join('\n') : undefined;
  }

  /** Read past hidden cards once per shelf, full read and hidden library selection.
   * A grant earned while paging waits for the current page to finish. */
  readOnHidden(): void {
    const home = this.box.get().home;
    const generation = this.readOnGeneration();
    const hidden = homeHiddenLibraries(this.box.get());
    if (!home.value || generation === undefined || !hidden) return;
    const ids = new Set(home.value.rows.map(row => row.id));
    for (const [id, granted] of this.readOns) if (!granted.running && !ids.has(id)) this.readOns.delete(id);
    for (const row of home.value.rows) {
      const granted = this.readOns.get(row.id);
      if (granted?.running || granted?.generation === generation || home.rowsLoading.includes(row.id)) continue;
      if (!row.items.length || row.continuation !== 'more' || !row.nextCursor || withoutHiddenLibraries(row.items, hidden).length) continue;
      const next = { generation, running: true };
      this.readOns.set(row.id, next);
      void this.rowItems(row.id, false, () => this.readOnGeneration() === generation).catch(() => {}).finally(() => {
        next.running = false;
        this.readOnHidden();
      });
    }
  }

  private setRowLoading(rowId: string, on: boolean): void {
    this.update(home => {
      const rowsLoading = home.rowsLoading.filter(id => id !== rowId);
      if (on) rowsLoading.push(rowId);
      return { ...home, rowsLoading };
    });
  }

  /** Every library, as shell destinations; a list the server cannot finish is a failure, not a partial list. */
  async libraries(): Promise<void> {
    const epoch = this.session.epoch;
    this.box.update('libraries', libraries => loading(libraries));
    let connection: Connection | undefined;
    try {
      connection = await this.session.ready();
      const images = await connection.images();
      const items: Destination[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let n = 0; n < LIBRARY_PAGES; n++) {
        const page = await connection.adapter.libraries({ cursor, limit: 100 });
        for (const { id, name, kind, artwork, dateDisplay = 'year', media, presentation, tabs, experience, browse } of page.items) {
          const image = artwork.find(a => a.kind === 'backdrop');
          items.push({ id, name, kind, dateDisplay, ...(media ? { media: mediaClass(media) } : {}), ...(presentation ? { presentation } : {}), ...(tabs ? { tabs } : {}),
            ...(browse ? { browse } : {}),
            ...(experience ? { declaredExperience: experience } : {}),
            experience: libraryExperience({ media, kind, experience }, this.session.features?.libraryExperiences), backdrop: image ? artworkURL(image, 960, 540, images) ?? '' : '' });
        }
        if (page.continuation === 'exhausted') {
          this.session.check(epoch, 'libraries');
          this.box.update('libraries', () => ready(items));
          // A server that does not declare its library tabs is probed for library views, which
          // reads a collections route some servers answer in tens of seconds: the shell never
          // waits on it. The list is published again once the probe answers, so library pages
          // drawn meanwhile learn whether they can recommend.
          const first = items.find(item => item.kind !== 'live');
          const adapter = connection.adapter;
          if (first && 'probeLibraryViews' in adapter && typeof adapter.probeLibraryViews === 'function') {
            void (adapter.probeLibraryViews(first.id) as Promise<void>).then(() => {
              if (epoch === this.session.epoch && this.box.get().libraries.value === items) this.box.update('libraries', () => ready([...items]));
            }, () => { /* Library browsing remains usable if probing fails. */ });
          }
          return;
        }
        if (page.continuation !== 'more' || !page.nextCursor || seen.has(page.nextCursor)) {
          throw new Error('Library list is incomplete');
        }
        cursor = page.nextCursor;
        seen.add(cursor);
      }
      throw new Error('Library list exceeds page limit');
    } catch (error) {
      if (epoch !== this.session.epoch) return;
      if (connection && await this.session.relocatePlex?.(connection, epoch, error)) return;
      if (epoch === this.session.epoch) this.box.update('libraries', libraries => failed(error, libraries));
    }
  }

  /** Libraries listed before the server's features were known chose by class alone: choose again. */
  private settleExperiences(): void {
    const libraries = this.box.get().libraries;
    const feature = this.session.features?.libraryExperiences;
    const chosen = (item: Destination) => libraryExperience({ media: item.media, kind: item.kind, experience: item.declaredExperience }, feature);
    if (!libraries.value?.some(item => item.experience !== chosen(item))) return;
    this.box.update('libraries', current => current.value
      ? { ...current, value: current.value.map(item => ({ ...item, experience: chosen(item) })) }
      : current);
  }

  ensureLibraries(): void {
    if (this.box.get().libraries.load === 'idle') void this.libraries();
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() { signal.removeEventListener('abort', aborted); resolve(); }
    function aborted() { clearTimeout(timer); signal.removeEventListener('abort', aborted); reject(signal.reason); }
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}
