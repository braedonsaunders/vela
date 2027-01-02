import { calendarDay, dateText } from '../i18n/date';
import { copyGuideChannelClock, guideClockRows, guideClockSnapshot, guideClockSource, trackGuideChannel, trackGuideProgramme, type GuideProgrammeFacts } from './guide-clock';
import { readGuideWindow } from './bulk';
import { guideRetry, guideRetryable } from './retry';
import { guideWindows } from './window';
import { guideModelTrace } from './diagnostics';
import { copyGuideRows, guideLineup, guideRowsBasis, lazyGuideRows, restoredGuideRow, setGuideRowsBasis } from './guide-rows';
import { guideProgrammeKey, programmeCatchUp, type ArchiveRange, type CatchUpKind } from './timeshift';
import { GuideUpdates, type GuideUpdate, type ListingChange } from './guide-updates';
import { guidePagesExpired, readGuidePages, readLineupPages, type ChannelPage, type LineupRevision } from './pages';
import { artworkURL, type Images } from '../discovery/artwork';
import { VelaError } from '../adapter/errors';
import { localeContext, minute, msg, number, numeral, time, withLocale, type LocaleContext } from '../i18n';
import type { ArtworkRef, Channel, GuideQuery, LineupEvent, GuideResponse, GuideWindowRequest, GuideWindowResponse, Programme, ServerCapabilities } from '../wire';

/** A single bounded guide window. Times remain the server's original timestamps. */
export interface GuideApi {
  channels(cursor?: string, limit?: number): Promise<ChannelPage>;
  /** The whole lineup in large pages; `first` gets the first of them while the rest are read. */
  guideLineup?(first?: (channels: Channel[]) => void, prefix?: (channels: readonly Channel[]) => void,
    beforePage?: GuideReadOptions['beforeLineupPage'], revision?: LineupRevision): Promise<Channel[] | null>;
  guide(query: GuideQuery): Promise<GuideResponse>;
  guideWindow?(query: GuideWindowRequest): Promise<GuideWindowResponse | null>;
  guideWindowCapacity?(): ServerCapabilities['liveGuideWindow'];
}

export interface GuideProgramme {
  id: string; name: string; summary: string; airing: boolean; ended: boolean; startsInLabel: string;
  startLabel: string; endLabel: string;
  /** Minutes from the window start, clamped to the window; the skin multiplies by its own scale. */
  at: number; span: number;
  /** Percent elapsed while airing, otherwise 0. */
  progress: number; remainingLabel: string; durationLabel: string;
  /** A future programme's start for people: minutes within the hour, else its clock time and day. */
  startsLabel: string;
  seriesEligible?: boolean;
  /** The server filled unlisted time with this; only an `event:` one stands for something that starts. */
  guideGap?: boolean;
  episode: string; rating: string; genre: string; tone: number; art: string; artFit?: ArtworkRef['fit'];
  /** Plays from the channel's archive if the server offers catch-up: ended (catchUp), or on air from its
   * start (startOver); '' otherwise. Projected with the clock, so a cached page moves along. */
  replay: CatchUpKind | '';
  archiveRange?: ArchiveRange;
}
export interface GuideChannel {
  id: string; number: string; listingsUnavailable?: boolean; name: string; favorite: boolean; logo: string; group: string; listed: boolean; listingsLoaded: boolean;
  failing?: Channel['failing'];
  /** The owner-defined Guides this channel belongs to, by id; empty when none or unknown. */
  guideIds: string[];
  now: string; next: string; nowId: string; nowProgress: number; nowRemaining: string; nextLabel: string;
  /** The airing programme's still, episode line and first genre (a live home shows them without the day's grid). */
  nowArt: string; nowEpisode: string; nowGenre: string;
  /** The airing programme's end, as clock time. */
  nowEnds: string;
  programmes: GuideProgramme[];
  /** Days of provider archive; 0 when none. */
  archiveDays: number;
  /** The programme on air can Start over (from the archive). */
  nowStartOver: boolean;
}
export interface GuideModel {
  /** Only the first page of the lineup so far; the whole one is on its way. */
  partialLineup?: boolean;
  /** Minutes from the start of the loaded timeline to each day. */
  dayStarts?: Record<number, number>;
  /** Completed listing coverage, in timeline minutes. */
  loadedRanges?: { from: number; to: number }[];
  retryAt?: number;
  /** End of locally retained now/next coverage (epoch milliseconds). */
  currentUntil?: number;
  /** Absolute timeline origin, so local midnight cannot displace programme focus. */
  startsAt?: number;
  day: number; dayLabel: string; fromLabel: string; untilLabel: string; minutes: number; nowMinute: number; nowLabel: string; landing: number;
  ticks: { id: string; label: string; minute: number; hour: boolean }[];
  days: { offset: number; label: string; date: string }[];
  groups: string[];
  /** Named Guides for tabs: first appearance in server channel order, one per id. */
  guides: { id: string; name: string }[];
  /** Channel ids in the server's own order, for choosing what a preview tunes to. */
  tuneOrder: string[];
  channels: GuideChannel[];
}

const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;
/** The day picker reaches a week ahead; the server says what each day actually holds. */
const DAYS = 7;
/** Legacy validity for failed coverage; ready data only revalidates on open/resume. */
const FRESH = 5 * MINUTE;

export async function readLineup(api: Pick<GuideApi, 'channels' | 'guideLineup'>, first?: (channels: Channel[]) => void,
  prefix?: (channels: readonly Channel[]) => void, beforePage?: GuideReadOptions['beforeLineupPage'], revision?: LineupRevision): Promise<Channel[]> {
  const batch = api.guideLineup ? await api.guideLineup(first, prefix, beforePage, revision) : null;
  return batch ?? readLineupPages(cursor => api.channels(cursor, 100), first, prefix, beforePage, revision);
}

interface ChannelListings { archiveDays?: number; programmes: Programme[]; ready: boolean; expires: number }
interface Listings { channels: Channel[]; archiveDays: Map<string, number>; programmes: Programme[]; loaded: Set<string>; unavailable: Set<string>; retryAt?: number; validUntil: number }
// Viewport channel sets overlap. Reuse each channel's completed pages within
// the same window, so expanding the initial 30 channels to 48 does not reissue
// the first 30 channels' listings (and their image grants).
interface ListingEntry { at: number; expires: number; lastReady?: Programme[]; archiveDays?: number; ready?: boolean; read?: object; revision?: object; value: Promise<ChannelListings> }

// Some adapters return fresh objects for identical JSON, even when a listing
// envelope only changed its validity time. Keep the facts and projections.
function sameGuideWireValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameGuideWireValue(value, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameGuideWireValue(left[key], right[key]));
}

class GuideScope {
  constructor(readonly id: string) {}

  readonly updates = new GuideUpdates();
  updateStreamOpen = false;
  updateImmediately = false;
  readonly listingRevisions = new WeakMap<Map<string, ListingEntry>, object>();
  listingChanges?: ListingChange[] | null;
  lineup?: LineupEntry;
  readonly cache = new Map<string, { at: number; read?: object; value: Promise<Listings> }>();
  readonly listings = new Map<string, Map<string, ListingEntry>>();
  readonly projections = new Map<number, Map<string, Projection>>();
}

const guideScopes = new Map<string, GuideScope>();
function guideScope(id: string): GuideScope {
  const scope = guideScopes.get(id) ?? new GuideScope(id);
  guideScopes.delete(id);
  guideScopes.set(id, scope);
  if (guideScopes.size > 2) guideScopes.delete(guideScopes.keys().next().value!);
  return scope;
}

/** Pending work holds its original cache object and cannot restore a dropped scope. */
export function dropGuideScopes(serverId?: string): void {
  if (serverId === undefined) guideScopes.clear();
  else for (const id of guideScopes.keys()) if (id.startsWith(`${serverId}|`)) guideScopes.delete(id);
}

const updateListeners = new Map<string, Set<() => void>>();

export function subscribeGuideUpdates(id: string, listener: () => void): () => void {
  const listeners = updateListeners.get(id) ?? new Set();
  updateListeners.set(id, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) updateListeners.delete(id);
  };
}

export function receiveGuideUpdate(id: string, event: LineupEvent, snapshot: boolean, immediate = false): void {
  const scope = guideScope(id);
  scope.updateStreamOpen = true;
  // A cold opening already reading its first listings can use that answer.
  const cachedListings = snapshot && [...scope.listings.values()].some(rows => {
    for (const entry of rows.values()) if (entry.ready !== undefined || entry.lastReady) return true;
    return false;
  });
  const opening = snapshot && !scope.updates.supported && scope.lineup?.opening ? scope.lineup : undefined;
  if (opening) opening.initialSnapshot = { revision: event.channelsRevision, immediate };
  // The first stream snapshot establishes a baseline while the first cursor chain is
  // in flight. A later event still queues normally; an explicit page revision is
  // reconciled when the chain completes. A page ETag is not a lineup revision.
  const queued = scope.updates.receive(event, snapshot, { channels: !!scope.lineup && !opening, listings: cachedListings });
  if (immediate && scope.updates.pending) scope.updateImmediately = true;
  if (queued || scope.updateImmediately) updateListeners.get(id)?.forEach(listener => listener());
}

export function closeGuideUpdateStream(id: string): void {
  const scope = guideScopes.get(id);
  if (scope) scope.updateStreamOpen = false;
}

export function followsGuideUpdates(id: string): boolean {
  return guideScopes.get(id)?.updateStreamOpen ?? false;
}

export function hasGuideUpdateSupport(id: string): boolean {
  return guideScopes.get(id)?.updates.supported ?? false;
}

export function guideUpdateImmediate(id: string): boolean {
  return guideScopes.get(id)?.updateImmediately ?? false;
}

export function guideUpdatePending(id: string): boolean {
  return guideScopes.get(id)?.updates.pending ?? false;
}

/** Invalidate at the start of the coalesced read. Keep the last listing facts for painting
 * and conditional requests, and mark windows rather than walking the channel lineup. */
export function beginGuideUpdate(id: string): { update: GuideUpdate; finish(success: boolean): void } | undefined {
  const scope = guideScopes.get(id);
  const update = scope?.updates.take();
  if (!scope || !update) return;
  scope.updateImmediately = false;
  if (update.channels !== undefined && scope.lineup) scope.lineup.dirty = true;
  if (update.listings !== undefined) {
    const ranges = update.listings;
    const remembered = ranges && scope.listingChanges !== null ? [...scope.listingChanges ?? [], ...ranges] : null;
    scope.listingChanges = remembered && remembered.length <= 8 ? remembered : null;
    for (const [key, entries] of scope.listings) {
      const [from, until] = key.split('|').map(Number) as [number, number];
      if (!ranges || ranges.some(range => range.from < until && range.until > from)) scope.listingRevisions.set(entries, {});
    }
  }
  scope.cache.clear();
  return { update, finish: success => scope.updates.finish(update, success,
    success || !!scope.lineup?.last && !scope.lineup.dirty && !scope.lineup.refreshing) };
}

/** The controller can reuse its painted coverage only if the requested rows are still current. */
export function guideListingsStale(id: string, from: number, until: number, channels: readonly string[]): boolean {
  const scope = guideScopes.get(id);
  if (!scope || scope.listingChanges === undefined) return false;
  const affected = scope.listingChanges ?? [{ from, until }];
  const spans = affected.filter(range => range.from < until && range.until > from);
  if (!spans.length) return false;
  const windows = [...scope.listings].map(([key, rows]) => {
    const [a, b] = key.split('|').map(Number) as [number, number];
    return { from: a, until: b, rows, revision: scope.listingRevisions.get(rows) };
  }).filter(window => window.from < until && window.until > from).sort((a, b) => a.from - b.from);
  // Painted day blocks can outlive evicted raw windows. Require fresh backing coverage
  // just for the affected span when reusing a former viewport's projected rows.
  return channels.some(channel => spans.some(span => {
    let edge = Math.max(from, span.from);
    const end = Math.min(until, span.until);
    for (const window of windows) {
      if (window.from > edge) break;
      if (window.until <= edge) continue;
      const entry = window.rows.get(channel);
      if (!entry?.ready || entry.revision !== window.revision) continue;
      edge = window.until;
      if (edge >= end) return false;
    }
    return true;
  }));
}

function retainedListings(scope: GuideScope, id: string, from: number, until: number, read?: object): ChannelListings | undefined {
  const pieces: { from: number; until: number; row: ListingEntry }[] = [];
  for (const [key, rows] of scope.listings) {
    const [a, b] = key.split('|').map(Number);
    const row = rows.get(id);
    if (a === undefined || b === undefined || !row?.ready || row.revision !== scope.listingRevisions.get(rows) || read && row.read !== read || b <= from || a >= until) continue;
    pieces.push({ from: a, until: b, row });
  }
  pieces.sort((a, b) => a.from - b.from || b.until - a.until);
  let covered = from;
  for (const piece of pieces) {
    if (piece.from > covered) return;
    covered = Math.max(covered, piece.until);
    if (covered >= until) {
      const programmes = [...new Map(pieces.sort((a, b) => a.row.at - b.row.at).flatMap(p => p.row.lastReady ?? [])
        .filter(p => Date.parse(p.end) > from && Date.parse(p.start) < until).map(p => [guideProgrammeKey(p), p])).values()].sort(byStart);
      return { archiveDays: pieces.findLast(p => p.row.archiveDays !== undefined)?.row.archiveDays,
        programmes, ready: true, expires: Math.min(...pieces.map(p => p.row.expires)) };
    }
  }
}
/** Every page of one window, shared by the minute-by-minute re-projections of that window. */
function listings(api: GuideApi, scope: GuideScope, from: number, until: number, now: number, ids?: string[], read?: object,
  initialLineup = false, opening?: { channels: Channel[]; anchor?: string }, warmOnly = false, work?: GuideReadOptions, runwayRows?: Channel[]): Promise<Listings> {
  const { cache, listings: channelListings } = scope;
  const key = `${from}|${until}|${ids?.join(",") ?? "*"}|${initialLineup}|${runwayRows ? 'runway' : opening ? 'opening' : ''}`;
  const hit = cache.get(key);
  if (!opening && ids === undefined && hit && (!read || hit.read === read)) return hit.value;
  const value = (async () => {
    const channels = runwayRows ?? opening?.channels ?? await channelMetadata(api, scope, now, read, false, undefined, work?.beforeLineupPage);
    const lineup = guideLineup(channels);
    const anchor = opening?.anchor ? lineup.index.get(opening.anchor) ?? 0 : 0;
    const start = Math.max(0, Math.min(anchor - 2, lineup.ordered.length - 30));
    const firstRows = opening && !work?.viewportLineup || initialLineup || ids?.length === 0
      ? lineup.ordered.slice(start, start + 30).map(c => c.id)
      : [];
    const requested = opening
      ? [...new Set([...firstRows, ...(ids ?? []).filter(id => lineup.index.has(id))])]
      : ids && [...new Set([...firstRows, ...ids.filter(id => lineup.index.has(id))])];
    const windowKey = `${from}|${until}`;
    let entries = channelListings.get(windowKey);
    if (!entries) {
      entries = new Map();
      channelListings.set(windowKey, entries);
      for (const [old, rows] of channelListings) {
        if (channelListings.size <= 8) break;
        if (old !== windowKey && [...rows.values()].every(entry => entry.ready !== undefined)) channelListings.delete(old);
      }
    }
    const revision = scope.listingRevisions.get(entries);
    const wanted = requested ?? channels.map(channel => channel.id);
    for (const id of wanted) if (!runwayRows && !entries.has(id)) {
      const retained = retainedListings(scope, id, from, until, read);
      if (retained) entries.set(id, { at: now, expires: retained.expires, lastReady: retained.programmes, ready: true, read, revision, value: Promise.resolve(retained) });
    }
    const missing = wanted.filter(id => {
      const hit = entries.get(id);
      return !hit || hit.revision !== revision || Boolean(read && hit.read !== read) ||
        now >= hit.expires && (hit.ready === false || !!runwayRows && hit.ready === true);
    });
    const batches = Array.from({ length: Math.ceil(missing.length / 100) }, (_, i) => missing.slice(i * 100, (i + 1) * 100));
    // Preserve the server's unfiltered query when no channel filter was requested.
    const queries: (string[] | undefined)[] = requested === undefined && missing.length === wanted.length ? [undefined] : batches;
    const reads: Promise<Map<string, ChannelListings>>[] = [];
    for (const batch of queries) {
      const ids = batch ?? wanted;
      const page = (async (): Promise<Map<string, ChannelListings>> => {
        const fromISO = new Date(from).toISOString(), untilISO = new Date(until).toISOString();
        const bulk = batch && (runwayRows || warmOnly || until - from <= 3 * HOUR) ? await readGuideWindow(api, { channelIds: batch, from: fromISO, until: untilISO }) : null;
        if (bulk) return new Map(bulk.channels.map(row => [row.channelId, { archiveDays: row.archiveDays, programmes: row.programmes, ready: row.state === 'ready', expires: Date.parse(bulk.validUntil) }]));
        if (warmOnly) throw new VelaError({ class: 'request', code: 'guide_window_unavailable', message: 'Guide window unavailable for background prefetch', retry: { allowed: false } }, 400);
        const windows = runwayRows ? guideWindows(from, until, from, until, 6 * HOUR) : [{ from, until }];
        const programmes: Programme[] = [];
        for (const window of windows) {
          programmes.push(...await readGuidePages(cursor => {
            if (process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1') {
              const root = globalThis as typeof globalThis & { __velaGuideQueries?: number };
              root.__velaGuideQueries = (root.__velaGuideQueries ?? 0) + 1;
            }
            return api.guide({ from: new Date(window.from).toISOString(), until: new Date(window.until).toISOString(), cursor, limit: 100, channelIds: batch });
          }));
        }
        const byChannel = group(programmes);
        return new Map(ids.map(id => [id, { programmes: byChannel.get(id) ?? [], ready: true, expires: now + FRESH }]));
      })();
      reads.push(page);
      for (const id of ids) {
        const previous = entries.get(id);
        const value = page.then(rows => {
          const answer = rows.get(id);
          if (!answer) throw new Error('Missing channel in guide window');
          if (answer.ready) {
            const prior = previous?.lastReady;
            return prior && prior !== answer.programmes && sameGuideWireValue(prior, answer.programmes)
              ? { ...answer, programmes: prior } : answer;
          }
          if (!previous?.lastReady?.length) return answer;
          const programmes = new Map([...previous.lastReady, ...answer.programmes].map(p => [guideProgrammeKey(p), p]));
          return { ...answer, programmes: [...programmes.values()].sort(byStart) };
        });
        const entry: ListingEntry = { at: now, expires: now + FRESH, lastReady: previous?.lastReady, read, revision, value };
        entries.set(id, entry);
        value.then(answer => {
          if (entries.get(id) !== entry) return;
          entry.expires = answer.expires;
          entry.archiveDays = answer.archiveDays;
          Object.assign(entry, { ready: answer.ready });
          if (answer.ready) entry.lastReady = answer.programmes;
        }, () => { if (entries.get(id) === entry) entries.delete(id); });
      }
    }
    const pending = wanted.map(id => entries.get(id)!.value);
    const wantedIds = new Set(wanted);
    // Keep scrolling caches bounded independently of the total channel count.
    for (const id of entries.keys()) if (entries.size > 256 && entries.get(id)?.ready !== undefined && !wantedIds.has(id)) entries.delete(id);
    await Promise.all(reads);
    const answers = await Promise.all(pending);
    const measure = guideTiming('listings');
    // Moving the viewport must not blank rows already read in this same window.
    // Reuse only completed, allowed channel entries; an explicit revalidation's
    // read identity still isolates the previous session/policy's data.
    const retained = new Map(wanted.map((id, index) => [id, answers[index]!]));
    const allowed = lineup.index;
    for (const [id, entry] of entries) {
      if (!retained.has(id) && allowed.has(id) && entry.ready && entry.lastReady && (!read || entry.read === read))
        retained.set(id, { archiveDays: entry.archiveDays, programmes: entry.lastReady, ready: true, expires: entry.expires });
    }
    const archiveDays = new Map<string, number>();
    const programmes: Programme[] = [];
    const loaded = new Set<string>();
    const unavailable = new Set<string>();
    let retryAt = Infinity;
    const budget = work?.rowBudgetMs;
    let deadline = budget === undefined ? Infinity : performance.now() + budget;
    for (const [id, answer] of retained) {
      if (answer.archiveDays !== undefined) archiveDays.set(id, answer.archiveDays);
      for (const programme of answer.programmes) programmes.push(programme);
      if (answer.ready) loaded.add(id);
      else if (wantedIds.has(id)) {
        unavailable.add(id);
        retryAt = Math.min(retryAt, answer.expires);
      }
      if (budget !== undefined && performance.now() >= deadline) {
        await yieldGuideRows(work);
        deadline = performance.now() + budget;
      }
    }
    const validUntil = answers.reduce((earliest, answer) => Math.min(earliest, answer.expires), Infinity);
    const result = { channels, archiveDays, programmes, loaded, unavailable, validUntil, retryAt: Number.isFinite(retryAt) ? retryAt : undefined };
    measure?.();
    return result;
  })();
  cache.set(key, { at: now, read, value });
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
  for (const old of cache.keys()) if (cache.size > 8 && old !== key) cache.delete(old);
  return value;
}

class OpeningLineup {
  private prefix: readonly Channel[] = [];
  private readers = new Set<(prefix: readonly Channel[]) => void>();
  private priorityReaders = new Set<(channels: Channel[]) => Promise<void> | undefined>();

  known(ids: readonly string[]): Channel[] | undefined {
    const wanted = new Set(ids);
    for (const row of this.prefix) {
      wanted.delete(row.id);
      if (!wanted.size) return [...this.prefix];
    }
  }

  priority(ready: (channels: Channel[]) => Promise<void> | undefined): void {
    if (!this.prefix.length || !ready([...this.prefix])) this.priorityReaders.add(ready);
  }

  update(prefix: readonly Channel[]) {
    this.prefix = prefix;
    this.finishPriority(prefix);
    for (const reader of this.readers) reader(prefix);
  }

  finishPriority(channels: readonly Channel[]) {
    for (const reader of this.priorityReaders) {
      if (reader([...channels])) this.priorityReaders.delete(reader);
    }
  }

  async read(whole: Promise<Channel[]>, needs: readonly string[]) {
    let publish: ((prefix: readonly Channel[]) => void) | undefined;
    const opening = new Promise<Channel[]>(resolve => {
      publish = channels => {
        if (channels.length < 8) return;
        // Include neighbours past the opening row when it is near the end of a page.
        if (needs.some(id => {
          const index = channels.findIndex(channel => channel.id === id);
          return index < 0 || index + 2 >= channels.length;
        })) return;
        this.readers.delete(publish!);
        resolve([...channels]);
      };
      this.readers.add(publish);
      publish(this.prefix);
    });
    try { return await Promise.race([opening, whole]); }
    finally { if (publish) this.readers.delete(publish); }
  }
}

type LineupEntry = { at: number; value: Promise<Channel[]>; last?: Channel[]; opening?: OpeningLineup; read?: object;
  dirty?: boolean; reading?: boolean; refreshing?: boolean; initialSnapshot?: { revision: string; immediate: boolean } };

export function guideLineupReading(id: string): boolean {
  return guideScopes.get(id)?.lineup?.reading === true;
}

/** The painted rows have already been verified, either by a complete lineup or its opening pages. */
export function guideViewportLineup(id: string, requested: readonly string[]): Channel[] | undefined {
  if (!requested.length) return;
  const entry = guideScopes.get(id)?.lineup;
  if (entry?.last && requested.every(channel => guideLineup(entry.last!).index.has(channel))) return entry.last;
  return entry?.opening?.known(requested);
}

/** Keep only a small screenful of channel metadata around a previously focused row. */
export function guideOpeningRows(scope: string, anchor: string, group?: string): Channel[] | undefined {
  const channels = guideScopes.get(scope)?.lineup?.last;
  if (!channels) return undefined;
  const lineup = guideLineup(channels);
  const index = lineup.index.get(anchor);
  if (!group && index === undefined) return undefined;
  const rows = group ? lineup.ordered.filter(channel => channel.group === group) : lineup.ordered;
  const position = group ? Math.max(0, rows.findIndex(channel => channel.id === anchor)) : index ?? 0;
  const start = Math.max(0, Math.min(position - 8, rows.length - 30));
  return rows.length ? rows.slice(start, start + 30) : undefined;
}
function channelMetadata(api: GuideApi, scope: GuideScope, now: number, read?: object, refreshing = false, first?: GuideReadOptions['onFirstPage'], beforePage?: GuideReadOptions['beforeLineupPage']): Promise<Channel[]> {
  const hit = scope.lineup;
  // The visible window can use the last verified ordering while the background
  // refresh reads every page. Explicit revalidation still waits for its own read.
  if (!read && hit?.refreshing && hit.last) return Promise.resolve(hit.last);
  if (first) {
    if (hit?.last) first(hit.last);
    else if (hit?.opening) hit.opening.priority(first);
  }
  if (hit && !hit.dirty && (!read || hit.read === read)) return hit.value;
  // Ether revalidates each page with If-None-Match. An unchanged list keeps its
  // identity, and a transient revalidation failure cannot erase a usable lineup.
  const opening = hit?.last ? undefined : new OpeningLineup();
  if (first && !hit?.last && !hit?.opening) opening?.priority(first);
  const entry: LineupEntry = { at: now, last: hit?.last, read, value: Promise.resolve([]), opening, refreshing, reading: true };
  let revision: string | undefined;
  entry.value = readLineup(api, channels => {
    guideModelTrace('first lineup page', channels.length);
    opening?.update(channels);
  }, opening ? channels => opening.update(channels) : undefined, beforePage, value => { revision = value; }).then(async channels => {
    guideModelTrace('whole lineup', channels.length);
    opening?.finishPriority(channels);
    entry.opening = undefined;
    const previous = hit?.last;
    let unchanged = previous?.length === channels.length;
    let reused: Channel[] | undefined;
    if (previous) {
      let deadline = performance.now() + 8;
      for (let i = 0; i < Math.min(channels.length, previous.length); i++) {
        if (channels[i] === previous[i]) continue;
        if (sameGuideWireValue(previous[i], channels[i])) (reused ??= channels.slice())[i] = previous[i]!;
        else unchanged = false;
        if (i % 64 === 63 && performance.now() >= deadline) {
          await yieldGuideRows();
          deadline = performance.now() + 8;
        }
      }
    }
    entry.refreshing = undefined;
    entry.reading = false;
    entry.last = unchanged && previous ? previous : reused ?? channels;
    const snapshot = entry.initialSnapshot;
    if (guideScopes.get(scope.id) === scope && scope.lineup === entry && snapshot && scope.updates.reconcileOpening(snapshot.revision, revision)) {
      if (snapshot.immediate) scope.updateImmediately = true;
      updateListeners.get(scope.id)?.forEach(listener => listener());
    }
    return entry.last;
  }, error => {
    if (scope.lineup === entry) {
      if (hit?.last && (guideRetryable(error) || guidePagesExpired(error))) scope.lineup = { at: now - FRESH, value: Promise.resolve(hit.last), last: hit.last, dirty: true };
      else scope.lineup = undefined;
    }
    throw error;
  });
  scope.lineup = entry;
  return entry.value;
}

/** Revalidate metadata alone. An unchanged lineup leaves the programme windows intact. */
export async function refreshGuideLineup(api: GuideApi, scope: string, clock: () => number,
  schedule: GuideReadOptions['scheduleRequest'], beforePage?: GuideReadOptions['beforeLineupPage']): Promise<boolean> {
  if (!guideScopes.get(scope)?.lineup?.last) return false;
  const retained = guideScope(scope);
  const previous = retained.lineup?.last;
  if (!previous) return false;
  const current = await guideRetry(scope).run(api, clock,
    guarded => channelMetadata(guarded, retained, clock(), {}, true, undefined, beforePage), schedule);
  return current !== previous && guideScopes.get(scope) === retained && retained.lineup?.last === current;
}

/** Open as soon as the pages read so far can show the requested channel and its neighbours. */
async function openingLineup(api: GuideApi, scope: GuideScope, now: number, needs: string[], read?: object,
  onLineupReady?: () => void, onFirstPage?: GuideReadOptions['onFirstPage'], beforePage?: GuideReadOptions['beforeLineupPage']): Promise<Channel[]> {
  const whole = channelMetadata(api, scope, now, read, false, onFirstPage, beforePage);
  if (onLineupReady) void whole.then(onLineupReady, () => {});
  return scope.lineup?.opening?.read(whole, needs) ?? whole;
}

function cachedOpeningLineup(api: GuideApi, scope: GuideScope, now: number, rows: Channel[], read?: object,
  onLineupReady?: () => void, beforePage?: GuideReadOptions['beforeLineupPage']): Promise<Channel[]> {
  const whole = channelMetadata(api, scope, now, read, false, undefined, beforePage);
  // The partial projection can finish first. The controller requests the whole
  // lineup again after publishing it and shares this already running read.
  if (!scope.lineup?.last) void whole.then(onLineupReady, () => {});
  return scope.lineup?.last ? whole : Promise.resolve(rows);
}

const midnightCache = new Map<string, number>();
const zonedDates = new Map<string, Intl.DateTimeFormat>();
/** Local midnight in the viewer's zone, `days` after the day containing `ms`. */
function midnight(ms: number, days: number, zone = localeContext().timeZone): number {
  const wall = calendarDay(ms, zone) + days * DAY;
  const key = `${zone}|${wall}`;
  const cached = midnightCache.get(key);
  if (cached !== undefined) return cached;
  let formatter = zonedDates.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
    zonedDates.set(zone, formatter);
    if (zonedDates.size > 8) zonedDates.delete(zonedDates.keys().next().value!);
  }
  // The zone's offset at that wall-clock midnight, measured rather than assumed constant across DST.
  const offset = (at: number) => {
    const p = Object.fromEntries(formatter.formatToParts(at).map(q => [q.type, Number(q.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at;
  };
  const before = wall - offset(wall - 36 * HOUR);
  const after = wall - offset(wall + 36 * HOUR);
  let first = Math.min(before, after), last = Math.max(before, after);
  // At a repeated midnight both candidates match. Use the earlier one.
  if (first + offset(first) < wall) {
    // When midnight is skipped, find the first representable second of the date.
    while (last - first > 1000) {
      const middle = Math.floor((first + last) / 2000) * 1000;
      if (middle + offset(middle) < wall) first = middle;
      else last = middle;
    }
    first = last;
  }
  const result = first;
  midnightCache.set(key, result);
  if (midnightCache.size > 64) midnightCache.delete(midnightCache.keys().next().value!);
  return result;
}

/** Civil day boundaries for a renderer that can travel beyond the current listings. */
export function guideCalendarDays(now: number, first: number, last: number, locale = localeContext()) {
  const options = { timeZone: locale.timeZone };
  const weekday = new Intl.DateTimeFormat(locale.formatLocale, { ...options, weekday: 'short' });
  const long = guideDayFormat(locale);
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const offset = first + index;
    const at = midnight(now, offset, locale.timeZone);
    const noon = at + 12 * HOUR;
    return { offset, at, label: offset === 0 ? msg('live.today') : long.format(noon),
      shortLabel: guideShortDayLabel(offset, noon, weekday) };
  });
}

function guideDayFormat(locale: LocaleContext) {
  return new Intl.DateTimeFormat(locale.formatLocale, {
    timeZone: locale.timeZone, weekday: 'long', month: 'long', day: 'numeric',
  });
}

function guideShortDayLabel(offset: number, at: number, weekday: Intl.DateTimeFormat) {
  return offset === 0 ? msg('live.today') : offset === 1 ? msg('live.tomorrow') : weekday.format(at);
}

/** The loaded and reserved rulers mark hours by the viewer's local clock. */
export function guideTicks(start: number, end: number): GuideModel['ticks'] {
  const { timeZone } = localeContext();
  return Array.from({ length: Math.floor((end - start) / (30 * MINUTE)) }, (_, n) => {
    const at = start + n * 30 * MINUTE;
    const minutePart = dateText('en-US', { timeZone, minute: 'numeric' }, at, 'minute', 'parts')
      ?.find(part => part.type === 'minute');
    return { id: String(at), label: time(at), minute: n * 30, hour: minutePart ? Number(minutePart.value) === 0 : n % 2 === 0 };
  });
}

const TONES = ['news', 'sport', 'movie', 'kid', 'documentar', 'drama', 'comedy', 'music', 'lifestyle'];
/** A stable palette slot for a server genre; unknown genres share one neutral slot. */
function tone(genre: string): number {
  if (!genre) return -1;
  const name = genre.toLowerCase();
  const known = TONES.findIndex(t => name.includes(t));
  return known >= 0 ? known : TONES.length;
}

const picture = (artwork: ArtworkRef[], kinds: ArtworkRef['kind'][], width: number, height: number, images?: Images) => {
  for (const kind of kinds) {
    const art = artwork.find(a => a.kind === kind);
    if (art) return { url: artworkURL(art, width, height, images) ?? '', fit: art.fit };
  }
  return { url: '', fit: undefined };
};

// Channel objects are shared by the metadata cache. Keep image-provider variants separate.
// Connections can supply a new image provider on each visit. Keep only variants
// still referenced by a live model, along with the variant without a provider.
const noGuideImages = {};
const channelLogos = new WeakMap<Channel, WeakMap<object, string>>();
function channelLogo(channel: Channel, images?: Images): string {
  let variants = channelLogos.get(channel);
  if (!variants) { variants = new WeakMap(); channelLogos.set(channel, variants); }
  const key = images ?? noGuideImages;
  const cached = variants.get(key);
  if (cached !== undefined) return cached;
  const logo = picture(channel.artwork, ['logo', 'channel'], 160, 90, images).url;
  variants.set(key, logo);
  return logo;
}

interface Projection {
  channel: Channel; images: Images | undefined; locale: string; archive: boolean; archiveDays: number | undefined; loaded: boolean;
  compactFacts: boolean;
  entries: Programme[]; live: Programme[]; value: GuideChannel;
}

/** Rows kept for channels the viewport has left, per day. */
const KEPT_ROWS = 512;

// Every channel as a row without listings, shared by all days and answers of one lineup.
const blankRows = new WeakMap<Channel[], WeakMap<object, Promise<GuideChannel[]>>>();
const lazyBlankRows = new WeakMap<Channel[], WeakMap<object, Promise<GuideChannel[]>>>();
function blankGuideRows(channels: Channel[], images: Images | undefined, visible: ReadonlySet<string>,
  yieldRows = () => new Promise<void>(resolve => setTimeout(resolve, 0)), lazy = false): Promise<GuideChannel[]> {
  const cache = lazy ? lazyBlankRows : blankRows;
  let variants = cache.get(channels);
  if (!variants) { variants = new WeakMap(); cache.set(channels, variants); }
  const key = images ?? noGuideImages;
  let rows = variants.get(key);
  if (!rows) {
    const prepared = lazy
      ? Promise.resolve(lazyGuideRows(guideLineup(channels).ordered, channel => guideRow(channel, images, channel.archiveDays)))
      : prepareBlankGuideRows(channels, images, visible, yieldRows);
    variants.set(key, prepared);
    void prepared.catch(() => variants.delete(key));
    rows = prepared;
  }
  return rows;
}

async function prepareBlankGuideRows(channels: Channel[], images: Images | undefined, visible: ReadonlySet<string>,
  yieldRows: () => Promise<void>): Promise<GuideChannel[]> {
  const { ordered, index } = guideLineup(channels);
  const rows = new Array<GuideChannel>(ordered.length);
  const began = performance.now();
  let sliceStarted = began, longest = 0, slices = 1;
  let prioritized = 0;
  for (const id of visible) {
    const at = index.get(id);
    if (at === undefined) continue;
    const channel = ordered[at]!;
    rows[at] = guideRow(channel, images, channel.archiveDays);
    if (++prioritized === 96) break;
  }
  for (let at = 0; at < ordered.length; at++) {
    if (!rows[at]) {
      const channel = ordered[at]!;
      rows[at] = guideRow(channel, images, channel.archiveDays);
    }
    // Give input and already-open guide windows a turn before filling the rest of a large lineup.
    if ((at + 1) % 128 === 0 && at + 1 < ordered.length) {
      const elapsed = performance.now() - sliceStarted;
      if (elapsed >= 12) {
        longest = Math.max(longest, elapsed);
        slices++;
        await yieldRows();
        sliceStarted = performance.now();
      }
    }
  }
  const end = performance.now();
  guideModelTrace('blank guide row slices', channels.length, slices, Math.round(Math.max(longest, end - sliceStarted) * 10) / 10,
    Math.round((end - began) * 10) / 10);
  return rows;
}

function guideRow(channel: Channel, images: Images | undefined, archiveDays: number | undefined): GuideChannel {
  let guideIds: string[] | undefined;
  return {
    id: channel.id, number: channel.number, name: channel.name, favorite: channel.favorite, group: channel.group ?? '',
    ...(channel.failing && { failing: channel.failing }),
    // Outside the painted window, most rows need only their place in the lineup.
    get guideIds() { return guideIds ??= channel.guides?.length ? [...new Set(channel.guides.map(guide => guide.id))] : []; },
    get logo() { return channelLogo(channel, images); },
    listed: false, listingsLoaded: false, listingsUnavailable: false,
    now: '', next: '', nowId: '', nowProgress: 0, nowRemaining: '', nextLabel: '',
    nowArt: '', nowEpisode: '', nowEnds: '', nowGenre: '', nowStartOver: false, archiveDays: archiveDays ?? 0,
    programmes: [],
  };
}
const sameListings = (a: Programme[], b: Programme[]) => a.length === b.length && a.every((p, i) => p === b[i]);

const programmeTimes = new WeakMap<Programme, { from: number; until: number }>();
function times(programme: Programme) {
  let pair = programmeTimes.get(programme);
  if (!pair) {
    pair = { from: Date.parse(programme.start), until: Date.parse(programme.end) };
    programmeTimes.set(programme, pair);
  }
  return pair;
}
const byStart = (a: Programme, b: Programme) => times(a).from - times(b).from;

function group(programmes: Programme[]) {
  const grouped = new Map<string, Programme[]>();
  for (const programme of programmes) {
    const { from, until } = times(programme);
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from) continue;
    if (!grouped.has(programme.channelId)) grouped.set(programme.channelId, []);
    grouped.get(programme.channelId)!.push(programme);
  }
  for (const list of grouped.values()) list.sort(byStart);
  return grouped;
}

export interface GuideReadOptions {
  /** The caller no longer needs this projection. In-flight shared cache reads can still complete. */
  cancelled?: () => boolean;
  /** Budget background row projection and publish its visible rows before the runway. */
  rowBudgetMs?: number;
  visibleRows?: readonly string[];
  onVisible?(model: GuideModel): void;
  clock?: () => number;
  /** Calendar geometry is available synchronously, before any lineup or listings I/O. */
  onDayBounds?(start: number, end: number, nextEnd: number, previousStart: number): void;
  /** The tail of yesterday is visible on an early live opening, even when archive playback is disabled. */
  previousHalfHour?: boolean;
  /** Read the next calendar day independently of today's openings and now/next. */
  separateDays?: boolean;
  /** Include new channels that enter the old viewport when an event replaces its lineup. */
  lineupViewport?(): { rows: readonly GuideChannel[]; first: number; count: number; keep?: (channel: Channel) => boolean };
  /** Keep previously published rows with the same day and time coverage. */
  retain?: GuideModel;
  scheduleRequest?: <T>(request: () => Promise<T>) => Promise<T>;
  /** Use the caller's scheduler for cooperative lineup construction. */
  yieldRows?: () => Promise<void>;
  /** One shared identity per explicit open/resume revalidation, never a timer tick. */
  revalidate?: object;
  /** Retain now/next data through this epoch time, for one ahead-of-clock window. */
  currentUntil?: number;
  /** The server offers catch-up from channel archives (features.liveCatchUp): programmes carry `replay`. */
  archive?: boolean;
  archiveDays?: number;
  /** Use the verified visible lineup while its initial read or refresh is still paging. */
  viewportLineup?: Channel[];
  /** The first visible rows must arrive together, including when a hand-off pins one channel. */
  initialLineup?: boolean;
  /** Open on the lineup's first page when it holds these channels; the model then says `partialLineup`. */
  opening?: string[];
  /** App-local metadata from the previous visit. Fresh listings and the whole lineup still come from the server. */
  openingRows?: Channel[];
  /** The fresh opening lineup is known before the programme windows arrive. */
  onOpeningLineup?(tuneOrder: readonly string[]): void;
  /** Dispatch the visible TV runway as soon as metadata for its first rows is available. */
  onFirstPage?(channels: Channel[]): Promise<void> | undefined;
  /** Hold deeper lineup pages while the TV publishes its priority rows or handles a time hold. */
  beforeLineupPage?(): Promise<void> | undefined;
  /** Follow a partial opening projection with the already pending whole lineup. */
  onLineupReady?(): void;
  /** A held viewport only projects its requested rows. Other rows remain in the listings cache. */
  projectRequestedChannels?: boolean;
}
type GuideClock = { at: number; sameDay(now: number): boolean; update(now: number): GuideModel };
const clockModels = new WeakMap<GuideModel, GuideClock>();
/** Normal minute steps keep the same retained timeline. A calendar rollover may drop old blocks. */
export function sameGuideClockDay(model: GuideModel, now: number): boolean {
  return clockModels.get(model)?.sameDay(now) ?? true;
}

/** Recompute labels/progress from retained listings without reaching the adapter. */
export function advanceGuideClock(model: GuideModel, now: number): GuideModel {
  const clock = clockModels.get(model);
  if (!clock || clock.at === now) return model;
  const snapshot = clock.update(now);
  if (!clockModels.has(snapshot)) clockModels.set(snapshot, { ...clock, at: now });
  return snapshot;
}

/**
 * One local day of listings, every page fetched; incomplete pages are never presented as complete.
 * `day` counts days from today. Airing state and progress are projected at `now`.
 */
export async function loadGuide(api: GuideApi, day: number, now: number, scope: string, images?: Images, localeJSON?: string, channelIds?: string[], range?: { from: number; to: number }, options?: GuideReadOptions): Promise<GuideModel> {
  const started = Date.now();
  return guideRetry(scope).run(api, options?.clock ?? (() => now + Date.now() - started),
    guarded => projectGuide(guarded, day, now, guideScope(scope), images, localeJSON, channelIds, range, options), options?.scheduleRequest);
}

/** An opening TV frame mounts the canvas while the first listings are in flight. */
export function guideOpeningFrame(channels: Channel[], now: number, day: number, archiveDays: number, images?: Images): GuideModel {
  const locale = localeContext();
  const start = midnight(now, day), end = midnight(now, day + 1);
  const minutes = (end - start) / MINUTE;
  const nowMinute = now >= start && now < end ? (now - start) / MINUTE : -1;
  const date = new Intl.DateTimeFormat(locale.formatLocale, { timeZone: locale.timeZone, month: 'short', day: 'numeric' });
  const weekday = new Intl.DateTimeFormat(locale.formatLocale, { timeZone: locale.timeZone, weekday: 'short' });
  const long = new Intl.DateTimeFormat(locale.formatLocale, { timeZone: locale.timeZone, weekday: 'long' });
  const lineup = guideLineup(channels);
  const rows = lineup.ordered.map(channel => guideRow(channel, images, channel.archiveDays));
  setGuideRowsBasis(rows, { base: rows, changed: new Set(), index: lineup.index });
  return {
    partialLineup: true, startsAt: start, dayStarts: { [day]: 0 }, loadedRanges: [],
    day, minutes, nowMinute, nowLabel: time(now),
    dayLabel: day === 0 ? msg('live.today') : long.format(start), fromLabel: time(start), untilLabel: time(end),
    landing: (now - midnight(now, 0)) / MINUTE, ticks: guideTicks(start, end),
    days: visibleGuideDays(now, -archiveDays, weekday, date), groups: lineup.groups, guides: lineup.guides,
    tuneOrder: lineup.tuneOrder, channels: rows,
  };
}

interface GuideRunwayRead { channels: Channel[]; from: number; until: number }
interface GuideRunwayWindow extends GuideRunwayRead {
  parts: readonly { from: number; until: number }[];
  partReady?(index: number): void;
}
interface GuideRunwayFacts {
  runwayValidUntil: number;
  runwayRowCoverage: ReadonlyMap<string, NonNullable<GuideModel['loadedRanges']>>;
}
export type GuideRunwayModel = GuideModel & GuideRunwayFacts & { travelStartAt: number; travelEndAt: number };

/** A publication cheaper than this needs no rest before the next. */
const PREFIX_REST_FROM = 50;

/** Project a small group of known rows across midnight without waiting for the lineup or day reads. */
export async function loadGuideRunway(api: GuideApi, scope: string, now: number, day: number, read: GuideRunwayRead & { backward?: boolean; opening?: boolean },
  options: Pick<GuideReadOptions, 'archive' | 'archiveDays' | 'clock' | 'cancelled'> & { onVisible?(model: GuideRunwayModel): void },
  images?: Images): Promise<GuideRunwayModel> {
  const travelStartAt = midnight(now, -Math.max(1, Math.min(30, Math.floor(options.archiveDays ?? 0))));
  const travelEndAt = midnight(now, DAYS);
  const from = Math.max(travelStartAt, read.from), until = Math.min(travelEndAt, read.until);
  const capacity = api.guideWindowCapacity?.();
  const limit = capacity && read.channels.length <= capacity.maxChannels && capacity.maxWindowMinutes > 0
    ? capacity.maxWindowMinutes * MINUTE : 6 * HOUR;
  // The opening viewport is at most 4½ hours wide. Its left edge is up to
  // 90 minutes before now, so six hours from the existing start covers it.
  const openingEnd = read.opening && !read.backward ? Math.min(until, from + Math.min(limit, 6 * HOUR)) : from;
  const parts = Array.from({ length: Math.ceil((until - openingEnd) / limit) }, (_, i) => read.backward
    ? { from: Math.max(from, until - (i + 1) * limit), until: until - i * limit }
    : { from: openingEnd + i * limit, until: Math.min(until, openingEnd + (i + 1) * limit) });
  if (openingEnd > from) parts.unshift({ from, until: openingEnd });
  const atBounds = (model: GuideModel & Partial<GuideRunwayFacts>): GuideRunwayModel => ({
    ...guideClockSource(model), travelStartAt, travelEndAt, runwayValidUntil: model.runwayValidUntil ?? from,
    runwayRowCoverage: model.runwayRowCoverage ?? new Map(),
  });
  const runwayApi = api.guideWindow ? {
    ...api,
    guideWindow: async (query: GuideWindowRequest) => {
      try { return await api.guideWindow!(query); }
      catch (error) {
        // A rejected optional wide request must not back off the working paged endpoint.
        if (error instanceof VelaError && (error.status === 404 || error.status === 503)) return null;
        throw error;
      }
    },
  } : api;
  return guideRetry(scope).run(runwayApi, options.clock ?? Date.now, async guarded => {
    const retained = guideScope(scope);
    const ids = read.channels.map(channel => channel.id);
    const projectWindow = (window: GuideRunwayWindow) =>
      projectGuide(guarded, day, now, retained, images, undefined, ids, undefined, options, window);
    let complete = false;
    const ready = new Set<number>();
    let frontier = 0, delivered = 0, publishing = false;
    // Publish the confirmed prefix in travel order while distant requests are still pending. Each
    // prefix projects and paints its earlier parts again, so a slow device that answered every part
    // would spend seconds on listings nobody sees yet. Rest for twice what a publication cost; the
    // next one takes whatever arrived meanwhile.
    const publishPrefixes = async () => {
      if (publishing) return;
      publishing = true;
      try {
        while (!complete && frontier > delivered && frontier < parts.length && !options.cancelled?.()) {
          const started = performance.now();
          const count = frontier;
          const first = parts[0]!, last = parts[count - 1]!;
          const model = await projectWindow({ channels: read.channels, from: Math.min(first.from, last.from),
            until: Math.max(first.until, last.until), parts: parts.slice(0, count) });
          if (complete || count <= delivered || options.cancelled?.()) return;
          delivered = count;
          options.onVisible?.(atBounds(model));
          await yieldGuideRows();
          const cost = performance.now() - started;
          if (cost > PREFIX_REST_FROM) await new Promise<void>(resolve => setTimeout(resolve, cost * 2));
        }
      } catch { /* The whole read reports the failure. */ } finally { publishing = false; }
    };
    const partReady = options.onVisible && parts.length > 1 ? (index: number) => {
      ready.add(index);
      while (ready.has(frontier)) frontier++;
      void publishPrefixes();
    } : undefined;
    if (openingEnd > from && openingEnd < until && options.onVisible) {
      const first = projectWindow({ channels: read.channels, from, until: openingEnd, parts: parts.slice(0, 1) });
      const model = await first;
      delivered = 1;
      options.onVisible(atBounds(model));
    }
    const whole = projectWindow({ channels: read.channels, from, until, parts, partReady });
    try { return atBounds(await whole); }
    finally { complete = true; }
  });
}

/** Warm listing rows without building another lineup or guide snapshot. */
export async function warmGuideListings(api: GuideApi, scope: string, now: number, from: number, until: number,
  ids: string[], scheduleRequest: GuideReadOptions['scheduleRequest'], clock: () => number, moving = false): Promise<void> {
  const capacity = api.guideWindowCapacity?.();
  const endOfGuide = Math.min(until, midnight(now, DAYS));
  if (!capacity || capacity.maxWindowMinutes <= 0 || !ids.length || ids.length > capacity.maxChannels || endOfGuide <= from) return;
  await guideRetry(scope).run(api, clock, async guarded => {
    const cache = guideScope(scope);
    if (capacity.maxWindowMinutes >= 720 && endOfGuide - from <= capacity.maxWindowMinutes * MINUTE) {
      await listings(guarded, cache, from, endOfGuide, now, ids, undefined, false, undefined, true);
      return;
    }
    const windows = [];
    for (let day = from; day < endOfGuide;) {
      const start = midnight(day, 0);
      const end = midnight(day, 1);
      windows.push(...guideWindows(day, Math.min(end, endOfGuide), start, end, capacity.maxWindowMinutes * MINUTE));
      day = end;
    }
    const batchSize = moving ? 2 : 1;
    for (let at = 0; at < windows.length; at += batchSize) {
      await Promise.all(windows.slice(at, at + batchSize).map(({ from, until }) =>
        listings(guarded, cache, from, until, now, ids, undefined, false, undefined, true)));
    }
  }, scheduleRequest);
}

type GuideProgrammeDescription = ReturnType<typeof describeGuideProgramme>;
type GuideReplayOffer = { archive: boolean; timeshift: boolean };
type GuideProgrammeClock = {
  start: number; end: number; offer: GuideReplayOffer; locale: LocaleContext;
  compactFacts: boolean; weekday: Intl.DateTimeFormat; calendarAt: ReturnType<typeof guideCalendar>;
};

function guideMinutesLeft(ms: number) {
  return msg('live.minutesLeft', { minutes: number(Math.max(1, Math.ceil(ms / MINUTE))) });
}

function describeGuideProgramme(programme: Programme, locale: LocaleContext, images?: Images) {
  const { from, until } = times(programme);
  const genre = programme.genres?.[0] ?? '';
  let startLabel: string | undefined, endLabel: string | undefined, durationLabel: string | undefined;
  let episode: string | undefined;
  let art: ReturnType<typeof picture> | undefined;
  const artwork = () => art ??= picture(programme.artwork, ['still', 'backdrop', 'poster'], 640, 360, images);
  return {
    from, until,
    labels: {
      id: guideProgrammeKey(programme), name: programme.name, summary: programme.summary,
      get startLabel() { return startLabel ??= withLocale(locale, () => time(from)); },
      get endLabel() { return endLabel ??= withLocale(locale, () => time(until)); },
      get durationLabel() { return durationLabel ??= withLocale(locale, () => minute(Math.round((until - from) / MINUTE))); },
      get episode() {
        return episode ??= withLocale(locale, () => [
          programme.seasonNumber && programme.episodeNumber ? msg('live.seasonEpisode', { season: numeral(programme.seasonNumber), episode: numeral(programme.episodeNumber) }) : '',
          programme.episodeTitle ?? '',
        ].filter(Boolean).join(' · '));
      },
      // Ether's legacy guide omits media type. Use the classification evidence it does send.
      seriesEligible: programme.seriesEligible ?? ((programme.episodeNumber ?? 0) > 0 ||
        !programme.genres?.some(value => ['movie', 'movies', 'film'].includes(value.trim().toLowerCase()))),
      rating: programme.rating ?? '', genre, tone: tone(genre),
      get art() { return artwork().url; },
      get artFit() { return artwork().fit; },
    },
  };
}

function guideCalendar(today: number, now: number, locale: LocaleContext) {
  let calendar = { today, tomorrow: midnight(now, 1), dayAfterTomorrow: midnight(now, 2) };
  return (at: number) => {
    if (at < calendar.today || at >= calendar.tomorrow) {
      calendar = withLocale(locale, () => ({
        today: midnight(at, 0), tomorrow: midnight(at, 1), dayAfterTomorrow: midnight(at, 2),
      }));
    }
    return calendar;
  };
}

function visibleGuideDays(at: number, firstDay: number, weekday: Intl.DateTimeFormat, date: Intl.DateTimeFormat) {
  return Array.from({ length: DAYS - firstDay }, (_, index) => {
    const offset = firstDay + index;
    const noon = midnight(at, offset) + 12 * HOUR;
    const label = guideShortDayLabel(offset, noon, weekday);
    return { offset, label, date: date.format(noon) };
  });
}

function guideChannelClock(liveEntries: (GuideProgrammeDescription & { programme: Programme })[],
  archiveDays: number | undefined, offer: GuideReplayOffer, locale: LocaleContext) {
  return (at: number) => {
    let index = 0;
    while (index < liveEntries.length && liveEntries[index]!.from <= at) index++;
    const next = liveEntries[index];
    // Preserve provider ordering when listings overlap.
    const airing = liveEntries.find(entry => entry.from <= at && at < entry.until);
    return {
      now: airing?.programme.name ?? '', next: next?.programme.name ?? '', nowId: airing?.labels.id ?? '',
      nowProgress: airing ? Math.round((at - airing.from) / (airing.until - airing.from) * 1000) / 10 : 0,
      get nowRemaining() { return airing ? withLocale(locale, () => guideMinutesLeft(airing.until - at)) : ''; },
      get nextLabel() { return next ? withLocale(locale, () => msg('live.nextAt', { time: next.labels.startLabel, programme: next.programme.name })) : ''; },
      get nowArt() { return airing?.labels.art ?? ''; },
      get nowEpisode() { return airing?.labels.episode ?? ''; }, get nowEnds() { return airing?.labels.endLabel ?? ''; }, nowGenre: airing?.labels.genre ?? '',
      nowStartOver: !!airing?.programme.id && programmeCatchUp(airing.programme, archiveDays, at, offer) === 'startOver',
    };
  };
}

function projectGuideProgramme(p: Programme, { from: a, until: b, labels }: GuideProgrammeDescription,
  { start, end, offer, locale, compactFacts, weekday, calendarAt }: GuideProgrammeClock, archiveDays: number | undefined) {
  let raw: GuideProgrammeFacts | undefined;
  if (compactFacts) {
    const depth = Math.max(0, archiveDays ?? 0);
    const limit = a + depth * DAY;
    const indefinite = p.catchUp === true || p.catchUp == null && !depth && p.startOver === true;
    const replay = !offer.archive || p.guideGap || p.catchUp === false ? 0
      : indefinite ? Number.MAX_SAFE_INTEGER : limit >= b ? limit : 0;
    raw = [a, b, p.episodeTitle ?? '', p.seasonNumber ?? 0, p.episodeNumber ?? 0, replay];
  }
  const clockProgramme = (at: number) => {
    const airing = a <= at && at < b;
    const replay = programmeCatchUp(p, archiveDays, at, offer);
    const archiveRange = !p.id && replay === 'catchUp' ? { startAt: p.start, durationSeconds: (b - a) / 1000 } : undefined;
    return {
      airing, ended: b <= at,
      get startsInLabel() { return withLocale(locale, () => number(Math.max(0, Math.ceil((a - at) / MINUTE)))); },
      progress: airing ? Math.round((at - a) / (b - a) * 1000) / 10 : 0,
      get remainingLabel() { return airing ? withLocale(locale, () => guideMinutesLeft(b - at)) : ''; },
      get startsLabel() {
        if (a <= at) return '';
        const { tomorrow, dayAfterTomorrow } = calendarAt(at);
        return withLocale(locale, () => a - at < HOUR ? msg('live.startsIn', { minutes: number(Math.ceil((a - at) / MINUTE)) })
          : a < tomorrow ? msg('live.startsAt', { time: labels.startLabel }) : a < dayAfterTomorrow
            ? msg('live.startsTomorrow', { time: labels.startLabel }) : msg('live.startsOn', { day: weekday.format(a), time: labels.startLabel }));
      },
      replay: replay && (p.id || archiveRange) ? replay : '' as const,
      ...(archiveRange ? { archiveRange } : {}),
    };
  };
  return trackGuideProgramme({
    id: labels.id, name: labels.name, summary: labels.summary, rating: labels.rating, genre: labels.genre, tone: labels.tone,
    get startLabel() { return labels.startLabel; },
    get endLabel() { return labels.endLabel; },
    get durationLabel() { return labels.durationLabel; },
    get episode() { return labels.episode; },
    get art() { return labels.art; },
    get artFit() { return labels.artFit; },
    airing: false, ended: false, progress: 0, startsInLabel: '', remainingLabel: '', startsLabel: '', replay: '',
    seriesEligible: labels.seriesEligible, ...(p.guideGap ? { guideGap: true } : {}),
    at: (Math.max(a, start) - start) / MINUTE, span: (Math.min(b, end) - Math.max(a, start)) / MINUTE,
  }, clockProgramme, raw);
}

// A budgeted read can hand off hundreds of windows during a hold. Its live
// clock only needs the published rows and their locale. Capturing the read's
// projection would also keep its previous snapshot and the requests it replaced.
function attachBudgetedGuideClock(model: GuideModel, range: {
  start: number; end: number; firstDay: number; locale: LocaleContext;
}, at: number): GuideModel {
  const { start, end, firstDay, locale } = range;
  const todayAt = (now: number) => withLocale(locale, () => midnight(now, 0));
  let today = todayAt(at);
  let { day, dayLabel, days } = model;
  const update = (now: number) => withLocale(locale, () => {
    const currentDay = midnight(now, 0);
    if (today !== currentDay) {
      today = currentDay;
      day = Math.round((start - today) / DAY);
      const options = { timeZone: locale.timeZone };
      const weekday = new Intl.DateTimeFormat(locale.formatLocale, { ...options, weekday: 'short' });
      const date = new Intl.DateTimeFormat(locale.formatLocale, { ...options, month: 'short', day: 'numeric' });
      const long = guideDayFormat(locale);
      dayLabel = day === 0 ? msg('live.today') : long.format(start);
      days = visibleGuideDays(now, firstDay, weekday, date);
    }
    return guideClockSnapshot(model, now, {
      day, dayLabel, days, nowMinute: now >= start && now < end ? (now - start) / MINUTE : -1,
      nowLabel: time(now), landing: Math.max(0, Math.min(model.minutes, (now - today) / MINUTE)),
    });
  });
  const snapshot = guideClockSnapshot(model, at, model);
  clockModels.set(snapshot, { at, sameDay: now => todayAt(now) === today, update });
  return snapshot;
}

async function projectGuide(api: GuideApi, day: number, now: number, scope: GuideScope, images?: Images, localeJSON?: string, channelIds?: string[], range?: { from: number; to: number }, options?: GuideReadOptions, runway?: GuideRunwayWindow): Promise<GuideModel & Partial<GuideRunwayFacts>> {
  const checkCancelled = () => {
    if (options?.cancelled?.()) throw new VelaError({
      class: 'transient', code: 'guide_closed', message: 'Guide view no longer needs these listings', retry: { allowed: false },
    }, 499);
  };
  checkCancelled();
  const firstDay = -Math.max(0, Math.min(30, Math.floor(options?.archiveDays ?? 0)));
  const prelude = day === -1 && options?.previousHalfHour && firstDay === 0;
  if (!Number.isInteger(day) || (day < firstDay && !prelude) || day >= DAYS) throw new Error('Invalid guide day');
  const [dayStart, dayEnd, nextEnd, previousStart] = withLocale(localeJSON, () => [
    midnight(now, day), midnight(now, day + 1), midnight(now, day + 2),
    options?.onDayBounds ? midnight(now, day - 1) : 0,
  ] as const);
  options?.onDayBounds?.(dayStart, dayEnd, nextEnd, previousStart);
  const start = runway ? Math.min(dayStart, runway.from) : dayStart;
  const end = runway ? Math.max(dayEnd, runway.until) : dayEnd;
  if (prelude) {
    const minutes = (end - start) / MINUTE;
    range = { from: minutes - 30, to: minutes };
  }
  const splitDay = end - start > DAY;
  const initialMinute = Math.max(0, (now - withLocale(localeJSON, () => midnight(now, 0))) / MINUTE);
  if (range && range.from === -1) range = { from: Math.max(0, initialMinute - 150), to: initialMinute + 240 };
  const from = runway?.from ?? (range ? Math.max(start, start + Math.floor(range.from / 30) * 30 * MINUTE) : start);
  const until = runway?.until ?? (range ? Math.min(end, start + Math.ceil(range.to / 30) * 30 * MINUTE) : end);
  // All windows in this projection use the same lineup, even if pagination finishes while listings load.
  const cachedPriority = options?.openingRows && options.onFirstPage?.(options.openingRows);
  const opening = options?.viewportLineup ? { channels: options.viewportLineup, anchor: undefined } : options?.openingRows ? {
    channels: await cachedOpeningLineup(api, scope, now, options.openingRows, options.revalidate, options.onLineupReady, options.beforeLineupPage),
    anchor: options.opening?.[0],
  } : options?.opening && {
    channels: await openingLineup(api, scope, now, options.opening, options.revalidate, options.onLineupReady, options.onFirstPage, options.beforeLineupPage),
    anchor: options.opening[0],
  };
  if (cachedPriority) await cachedPriority;
  checkCancelled();
  if (opening && !options?.openingRows) {
    const priority = options?.onFirstPage?.(opening.channels);
    if (priority) await priority;
    checkCancelled();
    options?.onOpeningLineup?.(guideLineup(opening.channels).tuneOrder);
  }
  if (options?.lineupViewport && channelIds) {
    const lineup = guideLineup(await channelMetadata(api, scope, now, options.revalidate, false, undefined, options.beforeLineupPage));
    const viewport = options.lineupViewport();
    const anchor = restoredGuideRow(viewport.rows, viewport.first, lineup.ordered.length, id => lineup.index.get(id));
    const nearby: string[] = [];
    if (viewport.keep) {
      let deadline = performance.now() + 6;
      let start = Math.max(0, anchor);
      let before = 0;
      for (let at = start - 1; at >= 0 && before < 8; at--) {
        if (viewport.keep(lineup.ordered[at]!)) { start = at; before++; }
        if (at % 64 === 0 && performance.now() >= deadline) {
          await yieldGuideRows(options);
          checkCancelled();
          deadline = performance.now() + 6;
        }
      }
      for (let at = start; at < lineup.ordered.length && nearby.length < viewport.count + 16; at++) {
        const channel = lineup.ordered[at]!;
        if (viewport.keep(channel)) nearby.push(channel.id);
        if (at % 64 === 0 && performance.now() >= deadline) {
          await yieldGuideRows(options);
          checkCancelled();
          deadline = performance.now() + 6;
        }
      }
    } else {
      const start = Math.max(0, anchor - 8);
      for (const channel of lineup.ordered.slice(start, start + viewport.count + 16)) nearby.push(channel.id);
    }
    channelIds = [...new Set([...channelIds, ...nearby])];
    checkCancelled();
  }
  const requested = !opening && options?.projectRequestedChannels && !options.initialLineup && channelIds?.length
    ? new Set(channelIds) : undefined;
  const readAt = options?.clock?.() ?? now;
  const windowOrigin = prelude ? from : start;
  const readWindow = (from: number, until: number) =>
    listings(api, scope, from, until, readAt, channelIds, options?.revalidate, options?.initialLineup, opening, false, options, runway?.channels);
  const windowRead = runway ? Promise.all(runway.parts.map((part, index) => readWindow(part.from, part.until).then(window => {
    runway.partReady?.(index);
    return window;
  })))
    : range || splitDay ? Promise.all(guideWindows(from, until, windowOrigin, end).map(window =>
      readWindow(window.from, window.until))) : Promise.all([readWindow(from, Math.max(from + MINUTE, until))]);
  // Mobile now/next and the channel column stay current even while the grid browses another day.
  const currentStart = options?.currentUntil
    ? options.currentUntil - Math.ceil((options.currentUntil - now) / (3 * HOUR)) * 3 * HOUR
    : withLocale(localeJSON, () => midnight(now, 0));
  const desiredEnd = options?.currentUntil && options.currentUntil > now ? options.currentUntil : now + 2 * HOUR;
  const currentEnd = currentStart + Math.ceil((desiredEnd - currentStart) / (3 * HOUR)) * 3 * HOUR;
  const currentLimit = options?.separateDays ? withLocale(localeJSON, () => midnight(now, 1)) : Infinity;
  const currentWindows = guideWindows(now, desiredEnd, currentStart, currentEnd)
    .map(window => ({ ...window, until: Math.min(window.until, currentLimit) }))
    .filter(window => window.from < window.until);
  // The visible window and the current names usually share cached pages. If
  // they do not, let both use the existing transport slots without waiting
  // for a whole window's cursor chain to finish before starting the other.
  const currentRead = runway || !range && day === 0 ? undefined : Promise.all(currentWindows.map(w => readWindow(w.from, w.until)));
  const [windows, currentAnswers] = await Promise.all([windowRead, currentRead]);
  checkCancelled();
  const budget = options?.rowBudgetMs;
  let nextYield = budget === undefined ? Infinity : performance.now() + budget;
  const yieldIndex = async () => {
    await yieldGuideRows(options);
    checkCancelled();
    nextYield = performance.now() + budget!;
  };
  const collect = (parts: readonly Listings[]) => [...new Map(parts.flatMap(part => requested
    ? part.programmes.filter(p => requested.has(p.channelId)) : part.programmes).map(p => [guideProgrammeKey(p), p])).values()];
  const unique = async (parts: readonly Listings[]) => {
    const deduped = new Map<string, Programme>();
    let count = 0;
    for (const part of parts) for (const programme of part.programmes) {
      if (!requested || requested.has(programme.channelId)) deduped.set(guideProgrammeKey(programme), programme);
      if (budget !== undefined && ++count % 32 === 0 && performance.now() >= nextYield) await yieldIndex();
    }
    return [...deduped.values()];
  };
  const byChannel = async (programmes: Programme[], limitToDay: boolean) => {
    const result = new Map<string, Programme[]>();
    let count = 0;
    for (const p of programmes) {
      const { from, until } = times(p);
      if (Number.isFinite(from) && Number.isFinite(until) && from < until && (!limitToDay || from < end && until > start)) {
        const entries = result.get(p.channelId);
        if (entries) entries.push(p);
        else result.set(p.channelId, [p]);
      }
      if (++count % 32 === 0 && performance.now() >= nextYield) await yieldIndex();
    }
    for (const entries of result.values()) {
      entries.sort(byStart);
      if (performance.now() >= nextYield) await yieldIndex();
    }
    return result;
  };
  const runwayRowCoverage = runway && new Map<string, NonNullable<GuideModel['loadedRanges']>>();
  if (runway && runwayRowCoverage) {
    const slices = runway.parts.map((part, index) => ({ part, answer: windows[index]! }))
      .sort((a, b) => a.part.from - b.part.from);
    for (const { part, answer } of slices) {
      const range = { from: (part.from - start) / MINUTE, to: (part.until - start) / MINUTE };
      for (const id of answer.loaded) {
        const coverage = runwayRowCoverage.get(id);
        if (coverage) coverage.push(range);
        else runwayRowCoverage.set(id, [range]);
      }
    }
  }
  const listingsWindows = runway ? windows.map(answer => answer.unavailable.size
    ? { ...answer, programmes: answer.programmes.filter(programme => answer.loaded.has(programme.channelId)) }
    : answer) : windows;
  const window = { channels: windows[0]?.channels ?? await channelMetadata(api, scope, now, options?.revalidate),
    archiveDays: new Map(windows.flatMap(w => [...w.archiveDays])),
    programmes: budget === undefined ? collect(listingsWindows) : await unique(listingsWindows),
    loaded: new Set(runwayRowCoverage?.keys() ??
      [...windows[0]?.loaded ?? []].filter(id => (!requested || requested.has(id)) && windows.every(w => w.loaded.has(id)))),
    unavailable: new Set(windows.flatMap(w => [...w.unavailable].filter(id => !runwayRowCoverage?.has(id)))),
    retryAt: Math.min(...windows.map(w => w.retryAt ?? Infinity)),
    validUntil: Math.min(...windows.map(w => w.validUntil)) };
  if (opening) guideModelTrace('opening listings', window.loaded.size, window.programmes.length);
  const currentParts = currentAnswers ?? [window];
  checkCancelled();
  if (budget !== undefined) nextYield = performance.now() + budget;
  const partialLineup = !!opening && window.channels !== scope.lineup?.last;
  const current = { retryAt: Math.min(...currentParts.map(part => part.retryAt ?? Infinity)) };
  const coverageEnd = !range && day === 0 ? end : currentWindows.at(-1)?.until ?? now;
  const grouped = budget === undefined
    ? group(window.programmes.filter(p => times(p).from < end && times(p).until > start))
    : await byChannel(window.programmes, true);
  const currentByChannel = budget === undefined ? group(collect([window, ...currentParts]))
    : await byChannel(await unique([window, ...currentParts]), false);
  checkCancelled();
  const base = await blankGuideRows(window.channels, images, window.loaded, options?.yieldRows, budget !== undefined);
  checkCancelled();
  let factsLocale: string | undefined;
  let programmeFacts = new WeakMap<Programme, GuideProgrammeDescription>();
  const project = (now: number): GuideModel => {
    const work = projectRows(now);
    const complete = withLocale(localeJSON, () => work.next());
    if (!complete.done) throw new Error('Unexpected guide projection yield');
    return complete.value;
  };
  function* projectRows(now: number, budget?: number): Generator<GuideModel | undefined, GuideModel> {
    const today = midnight(now, 0);
    const day = Math.round((dayStart - today) / DAY);
    const minutes = Math.round((end - start) / MINUTE);
    const weekday = new Intl.DateTimeFormat(localeContext().formatLocale, { timeZone: localeContext().timeZone, weekday: 'short' });
    const date = new Intl.DateTimeFormat(localeContext().formatLocale, { timeZone: localeContext().timeZone, month: 'short', day: 'numeric' });
    const long = guideDayFormat(localeContext());
    const calendarAt = guideCalendar(today, now, localeContext());
    const visibleDays = (at: number) => visibleGuideDays(at, firstDay, weekday, date);
    const nowMinute = now >= start && now < end ? (now - start) / MINUTE : -1;
    const lineup = guideLineup(window.channels);
    const { projections } = scope;
    let projected = projections.get(start);
    if (!projected) {
      projected = new Map(); projections.set(start, projected);
      for (const key of projections.keys()) if (projections.size > 8 && key !== start) projections.delete(key);
    }
    const locale = localeContext();
    const projectionLocale = JSON.stringify(locale);
    // Clock ticks only change progress and airing state. Keep artwork and localized labels
    // attached to the retained listings, and rebuild them if the viewer changes locale.
    if (factsLocale !== projectionLocale) {
      factsLocale = projectionLocale;
      programmeFacts = new WeakMap();
    }
    const facts = (programme: Programme) => {
      const saved = programmeFacts.get(programme);
      if (saved) return saved;
      const description = describeGuideProgramme(programme, locale, images);
      programmeFacts.set(programme, description);
      return description;
    };
    const offer = { archive: !!options?.archive, timeshift: false };
    const compactFacts = budget !== undefined;
    const programmeClock = { start, end, offer, locale, compactFacts, weekday, calendarAt };
    const projectRow = (channel: Channel): GuideChannel => {
      const entries = grouped.get(channel.id) ?? [];
      const live = (currentByChannel.get(channel.id) ?? []);
      const loaded = window.loaded.has(channel.id);
      const archiveDays = window.archiveDays.get(channel.id) ?? channel.archiveDays;
      const cached = projected.get(channel.id);
      const previous = cached && cached.channel === channel && cached.images === images && cached.locale === projectionLocale
        && cached.archive === offer.archive && cached.archiveDays === archiveDays && (!compactFacts || cached.compactFacts)
        ? cached : undefined;
      const sameCells = previous && sameListings(previous.entries, entries);
      const sameLive = previous && sameListings(previous.live, live);
      const unavailable = window.unavailable.has(channel.id);
      if (sameCells && sameLive && previous.loaded === loaded && previous.value.listingsUnavailable === unavailable) return previous.value;
      // A longer/different window often overlaps the previous answer. The
      // earlier cells already have their labels, geometry and clock facts.
      const painted = !sameCells && previous
        ? new Map(previous.entries.map((programme, i) => [programme, previous.value.programmes[i]!])) : undefined;
      const value = Object.assign(guideRow(channel, images, archiveDays), {
        listingsUnavailable: unavailable, listed: entries.length > 0, listingsLoaded: loaded,
        programmes: sameCells ? previous.value.programmes
          : entries.map(p => painted?.get(p) ?? projectGuideProgramme(p, facts(p), programmeClock, archiveDays)),
      });
      if (sameLive) copyGuideChannelClock(previous.value, value);
      else if (entries.length || live.length) {
        const liveEntries = live.map(programme => ({ programme, ...facts(programme) }));
        trackGuideChannel(value, guideChannelClock(liveEntries, archiveDays, offer, locale));
      }
      projected.set(channel.id, { channel, images, locale: projectionLocale, archive: offer.archive, archiveDays, compactFacts, loaded, entries, live, value });
      return value;
    };
    const covered = new Set([...window.loaded, ...window.unavailable, ...grouped.keys(), ...currentByChannel.keys()]);
    const loadedRanges = runway ? [{ from: (from - start) / MINUTE, to: (until - start) / MINUTE }] : range ? guideWindows(from, until, windowOrigin, end).map(w => ({ from: (w.from - start) / MINUTE, to: (w.until - start) / MINUTE })) : [{ from: 0, to: minutes }];
    const halfHour = 30 * MINUTE;
    const tickStart = runway ? dayStart + Math.ceil((start - dayStart) / halfHour) * halfHour : start;
    const tickEnd = runway ? tickStart + Math.ceil((end - tickStart) / halfHour) * halfHour : end;
    const ticks = guideTicks(tickStart, tickEnd);
    if (tickStart !== start) for (const tick of ticks) tick.minute += (tickStart - start) / MINUTE;
    const retain = options?.retain;
    const retryAt = Math.min(window.retryAt ?? Infinity, current.retryAt ?? Infinity);
    const frame = {
      retryAt: Number.isFinite(retryAt) ? retryAt : undefined, currentUntil: coverageEnd, startsAt: start,
      loadedRanges,
      ...(runwayRowCoverage && { runwayValidUntil: window.validUntil, runwayRowCoverage }),
      ...(partialLineup ? { partialLineup } : {}),
      day, dayLabel: day === 0 ? msg('live.today') : long.format(start), fromLabel: time(start), untilLabel: time(end), minutes, nowMinute, nowLabel: time(now),
      // The time of day to land on: now today, the same clock time on a later day. The skin places it.
      landing: Math.max(0, Math.min(minutes, (now - today) / MINUTE)),
      ticks,
      days: visibleDays(now),
      groups: lineup.groups,
      guides: lineup.guides,
      tuneOrder: lineup.tuneOrder,
    };
    function snapshot(channels: GuideChannel[], changed: Set<number>): GuideModel {
      if (retain?.startsAt === start && retain.loadedRanges?.length === loadedRanges.length &&
          loadedRanges.every((range, i) => range.from === retain.loadedRanges![i]!.from && range.to === retain.loadedRanges![i]!.to)) {
        const previous = guideClockRows(retain);
        const basis = guideRowsBasis(previous);
        if (basis?.base === base && changed.size < KEPT_ROWS) {
          const retained = [...basis.changed].filter(at => !changed.has(at) && previous[at]?.listingsLoaded && !previous[at]?.listingsUnavailable)
            .slice(-(KEPT_ROWS - changed.size));
          for (const at of retained) channels[at] = previous[at]!;
          changed = new Set([...retained, ...changed]);
        }
      }
      setGuideRowsBasis(channels, { base, changed, index: lineup.index });
      const model: GuideModel = { ...frame, channels };
      if (compactFacts) return attachBudgetedGuideClock(model, { start, end, firstDay, locale }, now);
      let shown = { today, day, dayLabel: model.dayLabel, days: model.days };
      const update = (now: number) => {
        if (!localeJSON && localeContext() !== locale) return project(now);
        const { today } = calendarAt(now);
        if (shown.today !== today) {
          const day = Math.round((dayStart - today) / DAY);
          shown = withLocale(localeJSON, () => ({ today, day,
            dayLabel: day === 0 ? msg('live.today') : long.format(start), days: visibleDays(now),
          }));
        }
        return guideClockSnapshot(model, now, {
          day: shown.day, dayLabel: shown.dayLabel, days: shown.days,
          nowMinute: now >= start && now < end ? (now - start) / MINUTE : -1,
          nowLabel: withLocale(localeJSON, () => time(now)),
          landing: Math.max(0, Math.min(minutes, (now - today) / MINUTE)),
        });
      };
      const initial = guideClockSnapshot(model, now, model);
      clockModels.set(initial, { at: now, sameDay: at => calendarAt(at).today === shown.today, update });
      return initial;
    }
    // Keep the same base and cached row objects across both deliveries. Only the
    // working array changes while the runway is projected.
    const channels = copyGuideRows(base, true);
    const changed = new Set<number>();
    const anchor = opening?.anchor ? lineup.index.get(opening.anchor) ?? 0 : 0;
    const visible = budget === undefined ? []
      : options?.visibleRows ?? lineup.ordered.slice(Math.max(0, anchor - 1), anchor + 12).map(channel => channel.id);
    const priority = new Set(visible.filter(id => covered.has(id)));
    const ordered = priority.size ? new Set([...priority, ...covered]) : covered;
    let remaining = priority.size;
    let deadline = budget === undefined ? Infinity : performance.now() + budget;
    for (const id of ordered) {
      const at = lineup.index.get(id);
      if (at !== undefined) {
        channels[at] = projectRow(lineup.ordered[at]!);
        changed.add(at);
      }
      if (--remaining === 0 && priority.size < covered.size && options?.onVisible) {
        yield snapshot(copyGuideRows(channels), new Set(changed));
      } else if (budget !== undefined && performance.now() >= deadline) {
        yield;
      } else {
        continue;
      }
      deadline = performance.now() + budget!;
    }
    if (projected.size > KEPT_ROWS) for (const id of projected.keys()) if (!covered.has(id)) projected.delete(id);
    return snapshot(channels, changed);
  }
  const measure = guideTiming('project');
  if (budget === undefined) {
    const model = project(now);
    measure?.();
    return model;
  }
  const locale = withLocale(localeJSON, localeContext);
  const work = projectRows(now, budget);
  for (;;) {
    checkCancelled();
    const slice = guideTiming('project slice');
    const step = withLocale(locale, () => work.next());
    slice?.();
    if (step.done) { measure?.(); return step.value; }
    await yieldGuideRows(options);
    if (step.value) {
      checkCancelled();
      const publish = guideTiming('publish visible rows');
      options?.onVisible?.(step.value);
      publish?.();
      await yieldGuideRows(options);
    }
  }
}

function yieldGuideRows(options?: GuideReadOptions): Promise<void> {
  return options?.yieldRows?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0));
}

/** Diagnostic builds log what one listings answer costs on the device. */
function guideTiming(phase: string) {
  if (process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS !== '1') return;
  const started = performance.now();
  return () => guideModelTrace(phase, Math.round((performance.now() - started) * 10) / 10);
}

/**
 * Where a server timestamp falls in the guide: its local day offset from today (-1 outside
 * the guide's week or unparseable) and its minute from that day's local midnight.
 */
export function guideFocus(at: string, now: number, localeJSON?: string, archiveDays = 0) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return { day: -1, minute: 0, available: false };
  return withLocale(localeJSON, () => {
    const start = midnight(ms, 0), day = Math.round((start - midnight(now, 0)) / DAY);
    const available = day >= -archiveDays && day < DAYS;
    return { day: available ? day : -1, minute: (ms - start) / MINUTE, available };
  });
}

export async function liveIdentity(api: GuideApi, channelId: string, now: number, localeJSON?: string, scope?: string) {
  if (scope) {
    const started = Date.now();
    return guideRetry(scope).run(api, () => now + Date.now() - started, guarded => identity(guarded, channelId, now, localeJSON, guideScope(scope)));
  }
  return identity(api, channelId, now, localeJSON);
}

async function identity(api: GuideApi, channelId: string, now: number, localeJSON?: string, scope?: GuideScope) {
  const known = scope && scope.lineup?.last?.find(channel => channel.id === channelId);
  if (known && scope) {
    for (const [key, entries] of scope.listings) {
      const [from, until] = key.split('|').map(Number);
      const row = entries.get(channelId);
      if (!row?.ready || from === undefined || until === undefined || now < from || now >= until) continue;
      const programme = row.lastReady?.find(p => Date.parse(p.start) <= now && now < Date.parse(p.end));
      return { title: programme ? `${known.name} · ${programme.name}` : known.name };
    }
  }
  const channels = scope ? await channelMetadata(api, scope, now) : await readLineup(api);
  const channel = channels.find(c => c.id === channelId);
  if (!channel) return withLocale(localeJSON, () => ({ title: msg('ui.liveTelevisionTitle') }));
  const programmes = await readGuidePages(cursor => api.guide({ from: new Date(now).toISOString(), until: new Date(now + 60000).toISOString(), channelIds: [channelId], cursor, limit: 100 }));
  const current = programmes.find(p => Date.parse(p.start) <= now && now < Date.parse(p.end));
  return { title: current ? `${channel.name} · ${current.name}` : channel.name };
}
