// Live TV's state, one per signed-in server: the minute clock, the guide's day of listings, the
// preview tile and channel flicking. Surfaces open it while they are on screen (the guide, a live
// home, live watch); with none open it holds no clock, loads nothing and keeps no session.
// React reads it through useSyncExternalStore (hooks.ts); documents read it as env.live.
import type { Snapshot } from '@vela/player-api';
import { guideViewOf, launchDestination, liveTvDestination, sameGuideClockDay, type GuideView, type GuideViewChoice, type LaunchSettings, type LiveTvEntry } from '@vela/core';
import { guideClockEpoch, guideClockProgramme, guideClockRows } from '@vela/core';
import { advanceGuideClock, loadGuide, time, guideRetry, LiveRecordings, VelaError, type Images, type GuideChannel, type GuideModel, type RecordingOffer, type RecordingsApi } from '@vela/core';
import type { LiveSource } from './source';
import { Tile, type TileSurface, type TileView } from './tile';
import { Zap } from './zap';
import { guideFailure, navigationTiming } from './diagnostics';
import { guideClockWork } from './clock-work';
import { coversRange, timeWindow } from './navigation';
import { guideDayOffset, prependOffset, requestedDays, timeline, timelineClock } from './timeline';

/** Where Live TV is on screen. Multiview reads the lineup and listings but never tunes the preview tile. */
export type Surface = 'guide' | 'home' | 'watch' | 'multiview';

export interface LiveView {
  /** The shown day's listings: loading the first time or after a day change, then ready. */
  load: 'idle' | 'loading' | 'failed' | 'ready';
  guide: GuideModel | null;
  day: number;
  /** The minute clock, locale-formatted (env.clock). */
  clock: string;
  tile: TileView;
  /** The channel on the monitor, or the one being dialled while flicking. */
  tunedId: string;
  /** The channel this viewer last had on, here or on an earlier visit; empty before the first. */
  rememberedId: string;
  /** The number being dialled on a live home's monitor. */
  zapping: string;
  /** The channel being dialled in live watch, before it retunes. */
  watchZap: string;
}

interface GuideTiming {
  now(): number;
  set(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
  clear(timer: ReturnType<typeof setTimeout> | undefined): void;
  idle?(callback: () => void): () => void;
}
const REAL_TIME: GuideTiming = {
  now: () => Date.now(),
  set: (callback, delay) => setTimeout(callback, delay),
  clear: timer => clearTimeout(timer),
  idle(callback) {
    if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      const id = requestIdleCallback(callback);
      return () => cancelIdleCallback(id);
    }
    const timer = setTimeout(callback, 0);
    return () => clearTimeout(timer);
  },
};

export interface LiveOptions {
  /** Deterministic guide scheduling; hosts normally use the system clock. */
  timing?: GuideTiming;
  source: LiveSource;
  /** Cache scope for listings: the server and viewer. */
  scope: string;
  images?: Images;
  /** Whether a guide may tune by itself, only after an explicit action, or not at all. */
  previewMode?: import('@vela/protocol/types').LivePreviewMode;
  /** Where the viewer's current channel is remembered across launches. */
  memory: { get(key: string): string | null; set(key: string, value: string): void };
  /** This viewer's remembered guide view on this server, if any (defaults when absent). */
  guideView?: GuideViewChoice;
  /** A guide view change made on screen, to be remembered for this viewer on this server. */
  onGuideView?(change: GuideViewChoice): void;
  /** Open full-screen live watch; `replace` swaps the watched channel in place. */
  openWatch(channelId: string, replace: boolean): void;
  /** Open a programme from the channel's archive full screen (features.liveCatchUp): an ended one, or
   * with `from: 'start'` the one on air from its beginning. Absent: the host has no catch-up. */
  openCatchUp?(channelId: string, programmeId: string, from: 'start' | undefined, replace: boolean, range?: import('@vela/core').ArchiveRange): void;
  /** What the server offers for catch-up and timeshift; absent: neither. */
  catchUp?: import('@vela/core').CatchUpOffer;
  /** Recording from the guide (features.liveRecording); absent where this viewer cannot record. */
  recordings?: { offer: RecordingOffer; api: RecordingsApi };
}

const MINUTE = 60000;
const DAYS = 7;
const HOME_ZAP_WAIT = 800;
const GUIDE_HOLD_MS = 3000;
type GuideRange = { from: number; to: number };

export class LiveController {
  private disposed = false;
  private readonly backoff: ReturnType<typeof guideRetry>;
  private readonly timing: GuideTiming;
  private readonly clockWork: ReturnType<typeof guideClockWork>;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly surfaces = new Map<Surface, { count: number; previews: number }>();
  private readonly tile: Tile;
  private readonly homeZap: Zap;
  private readonly watchZap: Zap;
  private current: LiveView;
  private now = 0;
  private pendingRead: object | undefined;
  private clockUntil = 0;
  private readonly prefetchedClock = new Set<number>();
  private day = 0;
  private load: LiveView['load'] = 'idle';
  private guide: GuideModel | null = null;
  private readonly blocks = new Map<number, GuideModel>();
  private readonly loadedChannels = new WeakMap<GuideModel, Set<string>>();
  private firstDay = 0;
  private lastDay = 0;
  private loadGeneration = 0;
  private guideIds: string[] = [];
  private guideIdsKey = "";
  private guideRange: (GuideRange & { projectRequestedChannels: boolean }) | undefined;
  private guideLookahead: GuideRange | undefined;
  private guideOpenedAt: number | undefined;
  private retainedIds: string[] = [];
  private unavailableTimer: ReturnType<typeof setTimeout> | undefined;
  private recordingListTime: number | undefined;
  private recordingsTimer: ReturnType<typeof setTimeout> | undefined;
  private viewportTimer: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ambientAllowed = true;
  private visible = true;
  private quiet = false;
  private canPreview = false;
  private guideViewState: GuideView;
  /** This viewer's recordings over the guide's window; absent where they cannot record. */
  readonly recordings: LiveRecordings | undefined;

  constructor(private readonly options: LiveOptions) {
    this.timing = options.timing ?? REAL_TIME;
    this.recordings = options.recordings ? new LiveRecordings(options.recordings.api, options.recordings.offer, this.timing) : undefined;
    this.clockWork = guideClockWork(this.timing, () => this.projectClock());
    this.backoff = guideRetry(options.scope);
    this.tile = new Tile(
      options.source,
      () => this.emit(),
      id => this.watchNow(id, false),
    );
    this.tile.setMode(options.previewMode ?? 'auto');
    this.homeZap = new Zap(
      HOME_ZAP_WAIT,
      () => this.channels(),
      id => this.preview(id),
      () => { this.scheduleFetch(); this.emit(); },
    );
    this.watchZap = new Zap(
      // Watching tunes a single step at once, so this pause only ever applies to
      // a dialled flick, which tunes after DIALLED_TUNE_DELAY_MS instead (zap.ts).
      0,
      () => this.channels(),
      // The focused watch route enters the new channel after navigation commits.
      // Keep its current session alive if the navigation is delayed or dropped.
      id => this.watchNow(id, true),
      () => { this.scheduleFetch(); this.emit(); },
      true,
    );
    this.guideViewState = guideViewOf(options.guideView);
    this.current = this.compose();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  view = (): LiveView => this.current;

  /** A surface is on screen until the returned function runs. */
  open(surface: Surface, preview = true): () => void {
    if (this.disposed) return () => {};
    const entry = this.surfaces.get(surface) ?? { count: 0, previews: 0 };
    entry.count++;
    if (preview) entry.previews++;
    this.surfaces.set(surface, entry);
    if (surface === 'guide' && entry.count === 1) this.guideOpenedAt = this.timing.now();
    if (surface === 'guide' && entry.count === 1 && this.active && this.timer !== undefined &&
        this.load === 'failed' && !this.backoff.remaining(this.timing.now())) {
      // Home can keep the controller active after its preview read fails.
      // The first explicit visit to Live TV still needs its own read.
      this.retry();
    } else this.sync();
    return () => {
      entry.count--;
      if (preview) entry.previews--;
      if (entry.count === 0) this.surfaces.delete(surface);
      if (surface === 'guide' && entry.count === 0) this.guideOpenedAt = undefined;
      if (surface === 'home') this.homeZap.cancel();
      if (surface === 'watch') this.watchZap.cancel();
      this.sync();
    };
  }

  /** The app is in the foreground (the tab is visible). */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.sync();
  }

  /** Only the ambient tile follows viewer idleness. The guide and full-screen watch stay open. */
  setAmbientAllowed(allowed: boolean): void {
    this.ambientAllowed = allowed;
    this.sync();
  }

  /** Reduced motion or Save-Data: the tile waits for tuneIn. */
  setQuiet(quiet: boolean): void {
    this.quiet = quiet;
    this.sync();
  }

  /** Whether the app has a player view to draw the tile's picture. */
  setCanPreview(canPreview: boolean): void {
    this.canPreview = canPreview;
    this.sync();
  }

  /** The remembered guide view for this controller's server and viewer. */
  get guideView(): GuideView { return this.guideViewState; }

  /** Remember a guide view change (zoom, filter or named Guide) for this viewer; saved when made. */
  setGuideView(change: GuideViewChoice): void {
    this.guideViewState = guideViewOf({ ...this.guideViewState, ...change });
    this.options.onGuideView?.(change);
  }

  chooseDay(day: number): void {
    const next = Math.max(this.firstArchiveDay, Math.min(DAYS - 1, Math.round(day)));
    if (next < this.firstDay - 1 || next > this.lastDay + 1) {
      this.blocks.clear();
      this.guideRange = undefined;
      this.guideLookahead = undefined;
      this.firstDay = this.lastDay = next;
    }
    this.day = next;
    this.firstDay = Math.min(this.firstDay, next);
    this.lastDay = Math.max(this.lastDay, next);
    if (this.blocks.has(next)) this.guide = timeline(this.blocks, this.day);
    this.fetch();
    this.emit();
  }

  setGuideChannels(ids: string[]): void {
    const next = [...new Set(ids)].sort();
    const key = next.join("|");
    if (key === this.guideIdsKey) return;
    this.guideIds = next;
    this.guideIdsKey = key;
    this.scheduleFetch();
  }

  setGuideRange(from: number, to: number, near?: GuideRange): void {
    if (near) {
      if (this.guideLookahead?.from === from && this.guideLookahead.to === to) return;
      if (this.guideRange?.from === from && this.guideRange.to === to) {
        this.setRequestedGuideRange(from, to, true);
        return;
      }
      this.guideLookahead = { from, to };
      this.setRequestedGuideRange(near.from, near.to, true);
      // Advancing to the full range needs a completion even if the near
      // request fits inside the current three-hour query boundaries.
      this.scheduleFetch();
      return;
    }
    this.guideLookahead = undefined;
    this.setRequestedGuideRange(from, to);
  }

  private setRequestedGuideRange(from: number, to: number, projectRequestedChannels = false): void {
    const previous = this.guideRange;
    this.guideRange = { from, to, projectRequestedChannels };
    this.syncRecordingsWindow();
    if (!previous || previous.projectRequestedChannels !== projectRequestedChannels ||
        Math.floor(previous.from / 180) !== Math.floor(from / 180) || Math.ceil(previous.to / 180) !== Math.ceil(to / 180)) this.scheduleFetch();
    if (!this.guide || !this.blocks.size) return;
    const loaded = [...this.blocks.keys()].sort((a, b) => a - b);
    let changed = false;
    for (const day of requestedDays(loaded[0]!, loaded[loaded.length - 1]!, from, to, this.guide.minutes, this.firstArchiveDay)) {
      if (day < this.firstDay) { this.firstDay = day; changed = true; }
      if (day > this.lastDay) { this.lastDay = day; changed = true; }
    }
    if (changed) this.scheduleFetch();
  }

  setRetainedChannels(ids: string[]): void {
    const next = [...new Set(ids.filter(Boolean))].sort();
    if (next.join("|") === this.retainedIds.join("|")) return;
    const added = next.filter(id => !this.retainedIds.includes(id) && !this.guideIds.includes(id));
    this.retainedIds = next;
    if (added.length) this.scheduleFetch();
  }

  private scheduleFetch(): void {
    if (this.disposed) return;
    if (this.backoff.remaining(this.timing.now())) { this.armRetry(); return; }
    // Coalesce to the first deadline, rather than waiting for scrolling to stop.
    // In-flight coverage is still useful until a newer read actually starts.
    if (this.viewportTimer !== undefined) return;
    this.viewportTimer = this.timing.set(() => { this.viewportTimer = undefined; this.fetch(); }, 100);
  }

  retry(): void {
    if (this.backoff.remaining(this.timing.now())) { this.armRetry(); return; }
    this.load = 'loading';
    this.fetch();
    this.emit();
  }

  // ---- The tile ----

  /** Put a channel on the monitor; a live home remembers it as the viewer's current channel. */
  preview(channelId: string): void {
    this.tile.retune(channelId);
    if (!this.guideIds.includes(channelId)) this.scheduleFetch();
    this.remember(channelId);
  }

  /** Native or React grid focus can commit before the programme details are published. */
  focusGuideSelection(channelId: string): void {
    if (this.disposed || !this.surfaces.get('guide')?.previews) return;
    this.tile.focusSelection(channelId);
  }

  /** Tune only after the settled guide selection has had time to change again. */
  followGuideSelection(channelId: string): void {
    if (this.disposed || !this.surfaces.get('guide')?.previews) return;
    this.tile.followSelection(channelId, ready => {
      const timer = this.timing.set(ready, HOME_ZAP_WAIT);
      return () => this.timing.clear(timer);
    });
  }

  private opensGuide = false;

  private held = false;
  private heldTimer: ReturnType<typeof setTimeout> | undefined;

  /** The guide's page stays empty: a channel is about to cover it. A guide takes a second or more to draw
   * on a TV, and the page before it would show until then once the channel closes. */
  get guideHeld(): boolean { return this.held; }

  /** Hold the guide's page empty until the channel is on show, or for a moment if it never comes. */
  holdGuide(): void {
    clearTimeout(this.heldTimer);
    this.heldTimer = setTimeout(() => this.releaseGuide(), GUIDE_HOLD_MS);
    if (this.held) return;
    this.held = true;
    this.emit();
  }

  private releaseGuide(): void {
    clearTimeout(this.heldTimer);
    if (!this.held) return;
    this.held = false;
    this.emit();
  }

  /** Open a channel full screen over a guide the viewer has not seen yet. Leaving the channel opens
   * that guide as choosing Live TV would: at now, on the channel. */
  watchOverGuide(channelId: string): void {
    this.opensGuide = true;
    this.watch(channelId);
  }

  /** Whether the guide coming on show is to open afresh (answered once). */
  takeGuideOpening(): boolean {
    const opens = this.opensGuide;
    this.opensGuide = false;
    return opens;
  }

  /** Show the owned live session full screen. */
  watch(channelId: string): void {
    if (!channelId) return;
    this.tile.watch(channelId);
  }

  /** What the server offers for catch-up and timeshift; the archive only where the host can open it. */
  get catchUpOffer(): import('@vela/core').CatchUpOffer {
    const offer = this.options.catchUp;
    const archive = !!offer?.archive && !!this.options.openCatchUp;
    return { archive, maxDays: archive ? offer?.maxDays : undefined, timeshift: !!offer?.timeshift };
  }

  private get firstArchiveDay(): number {
    return -Math.max(0, Math.min(30, Math.floor(this.catchUpOffer.maxDays ?? 0)));
  }

  /** Play a programme from the channel's archive: an ended one (catch-up), or the one on air from its start. */
  playProgramme(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver', replace = false): void {
    if (!channelId || !programmeId || !this.options.openCatchUp) return;
    const programme = this.channels().find(channel => channel.id === channelId)?.programmes.find(p => p.id === programmeId);
    const range = programme && guideClockProgramme(programme, guideClockEpoch(this.guide)).archiveRange;
    this.options.openCatchUp(channelId, programmeId, kind === 'startOver' ? 'start' : undefined, replace, range);
  }

  /** From a programme in the archive back to the channel live, in place. */
  backToLive(channelId: string): void {
    if (channelId) this.watchNow(channelId, true);
  }

  enterWatch(channelId: string): void {
    this.tile.enterWatch(channelId);
    this.releaseGuide();
  }

  leaveWatch(channelId: string): void {
    if (this.tile.target !== channelId) return;
    this.tile.leaveWatch();
    this.sync();
  }

  updateWatchPlan(plan: import('@vela/protocol/types').PlaybackPlan): void {
    this.tile.updatePlan(plan);
  }

  tuneIn(): void {
    this.tile.tuneIn();
  }

  toggleMute(): void {
    this.tile.toggleMute();
  }

  retryPreview(): void {
    this.tile.retryStop();
    this.tile.retune(this.tile.target);
    this.tile.tuneIn();
  }

  tileSnapshot(snapshot: Snapshot, surface: TileSurface): boolean {
    const playing = this.tile.snapshot(snapshot, surface);
    if (playing) this.remember(this.tile.target);
    return playing;
  }

  /** Live watch's Try again: the channel is asked for afresh, whether the server refused it or the engine failed. */
  retryWatch(channelId: string): void {
    if (!channelId) return;
    this.tile.retryStop();
    this.tile.restart(channelId);
  }

  tileFailed(sessionId: string, refusedRevision?: number): void {
    if (!this.tile.ownsSurface('preview', sessionId)) return;
    if (refusedRevision !== undefined && this.tile.view().plan?.revision !== refusedRevision) return;
    this.tile.fail();
  }

  // ---- Flicking ----

  /** A live home's monitor: move the dialled channel; it retunes once the viewer pauses. */
  zapHome(step: number): void {
    if (this.surfaces.has('home') || this.surfaces.has('guide')) this.homeZap.step(step, this.tile.target);
  }

  /** Live watch: the same, from the channel being watched. */
  zapWatch(step: number, playingId: string): void {
    if (this.surfaces.has('watch')) this.watchZap.step(step, playingId);
  }

  commitWatchZap(): void {
    this.watchZap.commit();
  }

  cancelWatchZap(): void {
    this.watchZap.cancel();
  }

  /** Remote movement takes precedence over rebasing the retained timeline at local midnight. */
  guideInput(): void { this.clockWork.input(); }

  dispose(): void {
    clearTimeout(this.heldTimer);
    this.clockWork.clear();
    this.disposed = true;
    ++this.loadGeneration;
    this.surfaces.clear();
    this.timing.clear(this.timer);
    this.timing.clear(this.viewportTimer);
    this.timing.clear(this.recordingsTimer);
    this.timing.clear(this.unavailableTimer);
    this.timing.clear(this.retryTimer);
    this.homeZap.cancel();
    this.watchZap.cancel();
    this.tile.dispose();
    this.recordings?.dispose();
    this.listeners.clear();
  }

  // ---- Inside ----

  private channels(): GuideChannel[] {
    return this.guide ? guideClockRows(this.guide) : [];
  }

  launchDestination(settings: LaunchSettings) {
    return launchDestination(settings, this.options.source, () => this.options.memory.get(this.rememberKey));
  }

  /** Where an in-app Live TV entry goes for the saved entry choice, within a short bound. */
  liveTvDestination(entry: LiveTvEntry) {
    return liveTvDestination(entry, this.options.source, () => this.options.memory.get(this.rememberKey));
  }

  private get rememberKey(): string {
    return `vela.live.channel.${this.options.scope}`;
  }

  private remember(channelId: string): void {
    const key = this.rememberKey;
    if (this.options.memory.get(key) !== channelId) this.options.memory.set(key, channelId);
  }

  private watchNow(channelId: string, replace: boolean): void {
    this.remember(channelId);
    this.options.openWatch(channelId, replace);
  }

  private get active(): boolean {
    return this.visible && this.surfaces.size > 0;
  }

  /** Start or stop the clock with the surfaces, and re-decide the tile. */
  private sync(): void {
    if (this.disposed) return;
    if (this.active && this.timer === undefined) {
      this.pendingRead = {};
      this.tick(true);
      this.fetch();
    }
    if (!this.active && this.timer !== undefined) {
      this.timing.clear(this.timer);
      this.timer = undefined;
    }
    if (!this.active) {
      this.clockWork.clear();
      this.timing.clear(this.unavailableTimer); this.unavailableTimer = undefined;
      this.timing.clear(this.retryTimer); this.retryTimer = undefined;
      this.timing.clear(this.viewportTimer); this.viewportTimer = undefined;
    }
    const recordingGuideOpen = this.active && this.surfaces.has('guide');
    this.recordings?.setActive(recordingGuideOpen);
    if (recordingGuideOpen) this.syncRecordingsWindow();
    else {
      this.timing.clear(this.recordingsTimer);
      this.recordingsTimer = undefined;
    }
    this.updateTile();
    this.emit();
  }

  /** The small-screen On now list has no grid to report its range. */
  setRecordingListTime(now: number | undefined): void {
    this.recordingListTime = now;
    this.syncRecordingsWindow();
  }

  /** Wait for the grid's buffered range, and coalesce viewport updates before reading DVR state. */
  private syncRecordingsWindow(): void {
    if (!this.recordings || !this.active || !this.surfaces.has('guide')) return;
    this.timing.clear(this.recordingsTimer);
    this.recordingsTimer = undefined;
    const origin = this.guide?.startsAt;
    const range = this.guideRange;
    const now = this.recordingListTime;
    if (now === undefined && (!range || origin === undefined)) return;
    this.recordingsTimer = this.timing.set(() => {
      this.recordingsTimer = undefined;
      if (now !== undefined) this.recordings?.setWindow(now, now + 180 * MINUTE);
      else if (range && origin !== undefined) {
        this.recordings?.setWindow(origin + range.from * MINUTE, origin + range.to * MINUTE);
      }
    }, 100);
  }

  private tick = (opening = false): void => {
    const now = this.timing.now();
    this.timer = this.timing.set(this.tick, MINUTE - (now % MINUTE) + 50);
    const selected = this.blocks.get(this.day);
    if (!opening && selected && !sameGuideClockDay(selected, now)) this.clockWork.request();
    else this.projectClock();
  };

  private projectClock(): void {
    if (!this.active || this.disposed) return;
    const measure = navigationTiming('guide clock projection');
    this.now = this.timing.now();
    if (this.load === 'idle') this.load = 'loading';
    const advanced = new Map<number, GuideModel>();
    let shift = 0;
    for (const [day, block] of this.blocks) {
      const next = advanceGuideClock(block, this.now);
      shift = day - next.day;
      if (next.day >= Math.min(-1, this.firstArchiveDay) && next.day < DAYS) advanced.set(next.day, next);
    }
    if (advanced.size) {
      const retained = shift === 0 && advanced.size === this.blocks.size ? this.guide : null;
      this.blocks.clear(); for (const [day, block] of advanced) this.blocks.set(day, block);
      this.day = Math.max(this.firstArchiveDay, this.day - shift);
      // The viewport can request a neighbouring day before the coalesced read
      // starts. Reopening or ticking within the same day must keep that request.
      if (shift !== 0) {
        this.firstDay = Math.min(...advanced.keys());
        this.lastDay = Math.max(...advanced.keys());
      }
      const selected = this.blocks.get(this.day);
      this.guide = retained && selected
        ? timelineClock(retained, selected, this.blocks.get(0), this.now)
        : timeline(this.blocks, this.day);
    } else if (this.blocks.size) {
      this.blocks.clear();
      this.day = this.firstDay = this.lastDay = 0;
      this.clockUntil = 0;
      this.guideRange = undefined;
      this.guideLookahead = undefined;
      // The clock has left every retained day (for example after a long sleep).
      if (!this.pendingRead) this.scheduleFetch();
    }
    this.prefetchClock();
    this.emit();
    measure?.();
  }

  /** Load missing coverage or explicitly revalidate an open/resume; never a clock tick. */
  private fetch(): void {
    if (this.disposed || !this.now || !this.active) return;
    if (this.backoff.remaining(this.timing.now())) { this.armRetry(); return; }
    const generation = ++this.loadGeneration;
    const read = this.pendingRead;
    const lookahead = this.guideLookahead;
    const previousGuide = this.guide;
    const readingGuide = this.surfaces.has('guide');
    const channels = this.channels();
    const retained = [this.tile.target, this.options.memory.get(this.rememberKey) ?? '', this.homeZap.target, this.watchZap.target, ...this.retainedIds];
    for (const id of [this.homeZap.target, this.watchZap.target]) {
      const at = channels.findIndex(c => c.id === id);
      if (at >= 0) retained.push(channels[(at + channels.length - 1) % channels.length]!.id, channels[(at + 1) % channels.length]!.id);
    }
    const base = this.surfaces.has('guide') && this.guideIds.length ? this.guideIds : channels.slice(0, 48).map(c => c.id);
    const ids = [...new Set([...base, ...retained].filter(Boolean))].sort();
    const days = Array.from({ length: this.lastDay - this.firstDay + 1 }, (_, i) => this.firstDay + i).filter(day => {
      if (day < this.firstArchiveDay) return false;
      if (!this.guideRange || !this.blocks.has(day) || day === this.day) return true;
      const start = this.guide?.dayStarts?.[day] ?? day * 1440;
      return start < this.guideRange.to && start + this.blocks.get(day)!.minutes > this.guideRange.from;
    });
    Promise.all(days.map(offset => {
      const block = this.blocks.get(offset);
      const range = this.surfaces.has('guide') && this.guideRange
        ? timeWindow(this.guideRange.from, this.guideRange.to, guideDayOffset(this.guide, offset), block?.minutes ?? 1440)
        : { from: -1, to: 0 };
      let loaded = block && this.loadedChannels.get(block);
      if (block && !loaded) {
        loaded = new Set(guideClockRows(block).filter(channel => channel.listingsLoaded && !channel.listingsUnavailable).map(channel => channel.id));
        this.loadedChannels.set(block, loaded);
      }
      if (!read && block && range.from >= 0 && (block.currentUntil ?? 0) >= this.clockUntil
        && coversRange(block.loadedRanges ?? [], range.from, range.to)
        && ids.every(id => loaded?.has(id))) {
        return Promise.resolve(advanceGuideClock(block, this.now));
      }
      return loadGuide(this.options.source, offset, this.now, this.options.scope, this.options.images, undefined, ids, range,
        { clock: () => this.timing.now(), revalidate: read, currentUntil: this.clockUntil, archive: this.catchUpOffer.archive,
          archiveDays: this.catchUpOffer.maxDays, initialLineup: this.surfaces.has('guide') && !base.length,
          projectRequestedChannels: this.surfaces.has('guide') && this.guideRange?.projectRequestedChannels });
    })).then(
      models => {
        if (generation !== this.loadGeneration) return;
        this.now = Math.max(this.now, Math.floor(this.timing.now() / MINUTE) * MINUTE);
        for (const model of models) {
          const current = advanceGuideClock(model, this.now);
          this.blocks.set(current.day, current);
        }
        // A request started before midnight can finish on the next day. Load today's
        // missing block before giving initial focus to a programme from yesterday.
        if (this.day === 0 && !this.blocks.has(0)) {
          this.firstDay = Math.min(0, ...this.blocks.keys()); this.lastDay = Math.max(0, ...this.blocks.keys());
          this.scheduleFetch();
          if (!this.guide) return;
        }
        const guide = timeline(this.blocks, this.day);
        this.guide = guide;
        this.load = 'ready';
        this.syncRecordingsWindow();
        this.clockUntil = Math.max(this.clockUntil, ...models.map(model => model.currentUntil ?? 0));
        if (this.pendingRead === read) this.pendingRead = undefined;
        if (this.backoff.remaining(this.timing.now())) this.armRetry();
        else { this.timing.clear(this.retryTimer); this.retryTimer = undefined; }
        this.timing.clear(this.unavailableTimer);
        this.updateTile();
        if (!base.length && models[0]?.channels.length) this.scheduleFetch();
        this.unavailableTimer = undefined;
        const retryAt = Math.min(...models.map(model => model.retryAt ?? Infinity));
        if (Number.isFinite(retryAt) && this.active) {
          this.unavailableTimer = this.timing.set(() => {
            this.unavailableTimer = undefined;
            this.now = this.timing.now();
            this.fetch();
          }, Math.max(1000, retryAt - this.timing.now()));
        }
        if (lookahead && this.guideLookahead === lookahead) {
          const added = prependOffset(previousGuide?.dayStarts ?? {}, guide.dayStarts,
            previousGuide?.startsAt, guide.startsAt);
          this.guideLookahead = undefined;
          this.setRequestedGuideRange(lookahead.from + added, lookahead.to + added, true);
        }
        this.prefetchClock();
        this.emit();
      },
      error => {
        if (this.disposed) return;
        const retryDelay = this.backoff.remaining(this.timing.now());
        if (retryDelay) {
          this.timing.clear(this.viewportTimer); this.viewportTimer = undefined;
          this.timing.clear(this.unavailableTimer); this.unavailableTimer = undefined;
          this.armRetry();
        }
        if (generation !== this.loadGeneration) return;
        guideFailure(error);
        console.warn('Vela could not load the guide', error);
        if (!this.guide && !readingGuide && this.surfaces.has('guide') && this.active
            && !retryDelay) {
          this.retry();
          return;
        }
        if (!this.guide) {
          // A preparing response is still a pending read. The shared retry
          // timer already owns the next request and honors Retry-After.
          const preparing = retryDelay > 0 && error instanceof VelaError
            && error.detail.code === 'preparing' && error.detail.retry?.allowed === true;
          // A gateway may return Retry-After without a Vela problem body.
          // Keep a short initial retry in the loading UI, with a deadline for
          // a gateway that keeps returning the same answer.
          const gatewayRetry = retryDelay > 0 && this.guideOpenedAt !== undefined && error instanceof VelaError
            && error.status === 503 && error.detail.code === 'http_error' && error.retryAfter !== null
            && this.timing.now() + retryDelay <= this.guideOpenedAt + 15000;
          this.load = preparing || gatewayRetry ? 'loading' : 'failed';
        }
        this.emit();
      },
    );
  }

  /** A window is extended once before the local clock reaches its retained edge. */
  private prefetchClock(): void {
    if (!this.active || this.pendingRead || this.backoff.remaining(this.timing.now())) return;
    const until = Math.max(...[...this.blocks.values()].map(block => block.currentUntil ?? 0));
    if (!Number.isFinite(until) || until <= 0 || until - this.now >= 60 * MINUTE || this.prefetchedClock.has(until)) return;
    this.prefetchedClock.add(until);
    this.clockUntil = until + 180 * MINUTE;
    this.scheduleFetch();
  }

  /** One wakeup for the whole scope; clock, focus and routes cannot bypass it. */
  private armRetry(): void {
    if (!this.active || this.retryTimer !== undefined) return;
    const delay = this.backoff.remaining(this.timing.now());
    if (!delay) return;
    this.retryTimer = this.timing.set(() => {
      this.retryTimer = undefined;
      this.now = this.timing.now();
      this.fetch();
    }, delay);
  }

  private updateTile(): void {
    const ambient = (this.surfaces.get('guide')?.previews ?? 0) > 0 || (this.surfaces.get('home')?.previews ?? 0) > 0;
    this.tile.update({
      open: ambient && this.ambientAllowed && this.visible && this.load === 'ready',
      order: this.guide?.tuneOrder ?? [],
      remembered: this.options.memory.get(this.rememberKey) ?? '',
      quiet: this.quiet,
      canPreview: this.canPreview,
    });
  }

  private compose(): LiveView {
    const tile = this.tile.view();
    const dialled = this.homeZap.target;
    const zapped = dialled ? this.channels().find(c => c.id === dialled) : undefined;
    return {
      load: this.load,
      guide: this.guide,
      day: this.day,
      clock: this.now ? time(this.now) : '',
      tile,
      tunedId: dialled || tile.channelId,
      rememberedId: this.options.memory.get(this.rememberKey) ?? '',
      zapping: zapped?.number ?? '',
      watchZap: this.watchZap.target,
    };
  }

  private emit(): void {
    this.current = this.compose();
    for (const listener of this.listeners) listener();
  }
}
