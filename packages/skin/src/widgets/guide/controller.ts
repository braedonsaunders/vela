// Live TV's state, one per signed-in server: the minute clock, the guide's day of listings, the
// preview tile and channel flicking. Surfaces open it while they are on screen (the guide, a live
// home, live watch); with none open it holds no clock, loads nothing and keeps no session.
// React reads it through useSyncExternalStore (hooks.ts); documents read it as env.live.
import type { Snapshot } from '@vela/player-api';
import { beginGuideUpdate, followsGuideUpdates, guideLineupReading, guideListingsStale, guideUpdateImmediate, guideUpdatePending, guideViewportLineup, hasGuideUpdateSupport, subscribeGuideUpdates, calendarDay, localeContext, guideViewOf, launchDestination, liveTvDestination, refreshGuideLineup, sameGuideClockDay, type GuideView, type GuideViewChoice, type LaunchSettings, type LiveTvEntry } from '@vela/core';
import { guideClockEpoch, guideClockProgramme, guideClockRows, guideRowById, guideRowIndex, guideRowsBasis, restoredGuideRow } from '@vela/core';
import { advanceGuideClock, guideOpeningFrame, guideOpeningRows, loadGuide, loadGuideRunway, time, guideRetry, LiveRecordings, VelaError, warmGuideListings, type Images, type GuideChannel, type GuideModel, type GuideProgramme, type GuideRunwayModel, type RecordingOffer, type RecordingsApi, guideCalendarDays, guideFocus } from '@vela/core';
import type { Channel, LivePreviewMode } from '@vela/protocol/types';
import type { LiveSource } from './source';
import { guidePreviewModes, type GuideWatchOrigin } from './phone-activation';
import { Tile, type TileSurface, type TileView } from './tile';
import { Zap } from './zap';
import { guideFailure, navigationTiming } from './diagnostics';
import { guideClockWork } from './clock-work';
import { coversRange, guideRunwayHorizon, retainedGuideNearRange, timeWindow } from './navigation';
import { guideDayOffset, guideViewportDays, guideHandOffKey, guideProgrammeLanding, prependOffset, pendingGuideDay, requestedDays, timeline, timelineClock, type GuideCalendarBlock, type GuideDayBounds, type GuideFocus } from './timeline';
import { GUIDE_TIME_RESERVE, guideReadRows, guideVisibleMinutes, type GuideDrive } from './geometry';

/** Where Live TV is on screen. Multiview reads the lineup and listings but never tunes the preview tile. */
export type Surface = 'guide' | 'home' | 'watch' | 'multiview';

export interface LiveView {
  /** The shown day's listings: loading the first time or after a day change, then ready. */
  load: 'idle' | 'loading' | 'failed' | 'ready';
  guide: GuideModel | null;
  day: number;
  /** The selected day couldn't be read, so the guide still shows other days. */
  dayFailed?: boolean;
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

/** A native grid subscribes to listing deliveries directly. Its surrounding React UI
 * needs the clock, lineup, route and preview changes, even if a delivery happens to carry them. */
export function sameGuideChrome(before: LiveView, after: LiveView, nativeClock = false, followPreview = true): boolean {
  const old = before.guide, next = after.guide;
  // A retained native grid owns its cursor. Watch and preview may tune to a
  // different channel while the grid is covered. Only an active dial moves it.
  return before.load === after.load && before.day === after.day && before.dayFailed === after.dayFailed && (nativeClock || before.clock === after.clock)
    && before.zapping === after.zapping
    && (!(followPreview || after.zapping) || before.tunedId === after.tunedId && before.rememberedId === after.rememberedId)
    && (!followPreview || sameGuidePreview(before.tile, after.tile))
    && (old === next || !!old && !!next && old.tuneOrder === next.tuneOrder && old.startsAt === next.startsAt
      && old.minutes === next.minutes && old.day === next.day && old.partialLineup === next.partialLineup
      && old.dayStarts?.[after.day] === next.dayStarts?.[after.day]
      && (nativeClock ? sameGuideDays(old.days, next.days) && (old.nowMinute < 0) === (next.nowMinute < 0) : old.nowMinute === next.nowMinute));
}

export function sameGuidePreview(a: LiveView['tile'], b: LiveView['tile']): boolean {
  return a.state === b.state && a.channelId === b.channelId && a.presented === b.presented
    && a.fullscreen === b.fullscreen && a.muted === b.muted && a.viewerMuted === b.viewerMuted
    && a.plan === b.plan && a.command === b.command && a.failure === b.failure
    && a.retrying?.seconds === b.retrying?.seconds && a.retrying?.message === b.retrying?.message;
}

function sameGuideDays(before: GuideModel['days'], after: GuideModel['days']): boolean {
  // Listing projection rebuilds the small date strip even when its text and
  // order are unchanged. That must not invalidate the whole native guide page.
  return before === after || before.length === after.length && before.every((day, index) => {
    const other = after[index]!;
    return day.offset === other.offset && day.label === other.label && day.date === other.date;
  });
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
  rowBudgetMs?: number;
  nativeTvGuide?: boolean;
  nativeGuideTime?: boolean;
  source: LiveSource;
  /** Cache scope for listings: the server and viewer. */
  scope: string;
  images?: Images;
  /** Whether a guide may tune by itself, only after an explicit action, or not at all. */
  previewAudio?: import('./tile').PreviewAudio;
  previewMode?: LivePreviewMode;
  /** Where the viewer's current channel is remembered across launches. */
  memory: { get(key: string): string | null; set(key: string, value: string): void };
  openingMemory?: { read(): string | null; write(value: string): void; clear(): void };
  /** This viewer's remembered guide view on this server, if any (defaults when absent). */
  guideView?: GuideViewChoice;
  /** A guide view change made on screen, to be remembered for this viewer on this server. */
  onGuideView?(change: GuideViewChoice): void;
  /** The viewer moved or pressed in a native guide, whose input never reaches JavaScript's own handlers. */
  onActivity?(): void;
  watchLineup?(): () => void;
  /** Open full-screen live watch; `replace` swaps the watched channel in place. */
  openWatch(channelId: string, replace: boolean, promote?: boolean, origin?: GuideWatchOrigin): void;
  openGuide?(): void;
  /** Open a programme from the channel's archive full screen (features.liveCatchUp): an ended one, or
   * with `from: 'start'` the one on air from its beginning. Absent: the host has no catch-up. */
  openCatchUp?(channelId: string, programmeId: string, from: 'start' | undefined, replace: boolean, range?: import('@vela/core').ArchiveRange): void;
  /** What the server offers for catch-up and timeshift; absent: neither. */
  catchUp?: import('@vela/core').CatchUpOffer;
  /** Extra actions supplied by the live provider for this viewer. */
  programmeActions?(channel: GuideChannel, programme: GuideProgramme): {
    reminder?: import('./tv-programme-options').ProgrammeMenuCapability;
    hide?: import('./tv-programme-options').ProgrammeMenuCapability;
  };
  /** Recording from the guide (features.liveRecording); absent where this viewer cannot record. */
  recordings?: { offer: RecordingOffer; api: RecordingsApi };
}

interface TvGuideRunway {
  rows: Channel[];
  anchor: number;
  backward: boolean;
  from: number;
  until: number;
}

const TV_RUNWAY_MARGIN = 4;
const TV_RUNWAY_REFRESH = 12 * 60 * 60000;

function tvRunwayRows<T>(rows: readonly T[], first: number, last: number): T[] {
  return rows.slice(Math.max(0, first - TV_RUNWAY_MARGIN), last + TV_RUNWAY_MARGIN);
}

const MINUTE = 60000;
const DAYS = 7;
const HOME_ZAP_WAIT = 800;
const GUIDE_ZAP_WAIT = 350;
const GUIDE_HOLD_MS = 3000;
const ROW_REST_MS = 450;
const RUNWAY_IDLE_MS = 1500;
const LINEUP_REFRESH_MS = 60_000;
/** How long a tapped search hit may wait for its listings before the guide opens without them. */
const LANDING_WAIT_MS = 600;
type GuideRange = { from: number; to: number };
type PreparedGuide = { key: string; model: GuideModel; range: GuideRange; ids: string[]; until: number };

export class LiveController {
  private disposed = false;
  private refreshOnStart = true;
  private readonly backoff: ReturnType<typeof guideRetry>;
  private readonly timing: GuideTiming;
  private readonly clockWork: ReturnType<typeof guideClockWork>;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly guideVisibilityListeners = new Set<(visible: boolean) => void>();
  private readonly surfaces = new Map<Surface, { count: number; previews: number }>();
  private readonly tile: Tile;
  private readonly homeZap: Zap;
  private readonly watchZap: Zap;
  private previousTuningRows?: readonly GuideChannel[];
  private preserveRemovedPreview = false;
  private current: LiveView;
  private now = 0;
  private pendingRead: object | undefined;
  private clockUntil = 0;
  private readonly prefetchedClock = new Set<number>();
  private day = 0;
  private load: LiveView['load'] = 'idle';
  private guide: GuideModel | null = null;
  private preparedGuide?: PreparedGuide;
  private preparingGuide?: object;
  private readonly blocks = new Map<number, GuideModel>();
  private readonly loadedChannels = new WeakMap<readonly GuideChannel[], Set<string>>();
  private firstDay = 0;
  private lastDay = 0;
  private readEpoch = 0;
  private guideVisit = 0;
  private guideCovered = false;
  private retainCoveredPreview = false;

  get guidePreviewRetained(): boolean { return this.retainCoveredPreview; }

  retainGuidePreview(retain: boolean): void {
    if (this.retainCoveredPreview === retain) return;
    this.retainCoveredPreview = retain;
    this.sync();
  }
  private guideRevealing = false;
  private visibleRows?: string[];
  private calendar = 0;
  private nativeCalendar?: { day: number; first: number; locale: ReturnType<typeof localeContext>; blocks: GuideCalendarBlock[] };
  private calendarZone: string | undefined;
  private todayBounds: GuideDayBounds | undefined;
  private guideWidth: number | undefined;
  private pendingDay: ReturnType<typeof pendingGuideDay> | undefined;
  private precedingDay: ReturnType<typeof pendingGuideDay> | undefined;
  private readonly dayReads = new Set<string>();
  private readonly viewportReads = new Set<string>();
  private fetchQueued = false;
  private transportReads = 0;
  private readonly landingTransportQueue: (() => void)[] = [];
  private readonly transportQueue: (() => void)[] = [];
  private readonly refusedDays = new Set<number>();
  private failedDay: number | undefined;
  private readonly completed = new Map<number, { key: string; read?: object }>();
  private readonly viewportCompleted = new Map<number, { key: string; model: GuideModel }>();
  private rowMotion: { first: number; at: number; speed: number } | undefined;
  private rowRestTimer: ReturnType<typeof setTimeout> | undefined;
  private listingLatency = 300;
  private touchLanding?: { ids: string[]; key: string; revision: number };
  private touchLandingRevision = 0;
  private publishedTouchLanding = 0;
  private guideIds: string[] = [];
  private guideIdsKey = "";
  private guideRange: (GuideRange & { projectRequestedChannels: boolean }) | undefined;
  private guideLookahead: (GuideRange & { blockMinutes?: number }) | undefined;
  private runway: { key: string; from: number; end: number } | undefined;
  private horizontalGuideRows: string | undefined;
  private tvRunway: { request: TvGuideRunway; priority: Promise<void> } | undefined;
  private tvRunwayQueued: TvGuideRunway | undefined;
  private tvRunwayModels: { request: TvGuideRunway; model: GuideRunwayModel }[] = [];
  private tvRunwayPartial: GuideRunwayModel | undefined;
  private tvViewport: { rows: Channel[]; at: number; backward: boolean } | undefined;
  private tvVerticalPage: number | undefined;
  private tvBackward = false;
  private tvTimeHold: { done: Promise<void>; release(): void } | undefined;
  private guideMovingRight = false;
  private runwayTimer: ReturnType<typeof setTimeout> | undefined;
  private cancelRunwayIdle: (() => void) | undefined;
  private warmingRunway = false;
  private guideOpenedAt: number | undefined;
  private lastLineupCheck: number | undefined;
  private readonly unsubscribeUpdates: () => void;
  private stopLineupInterest?: () => void;
  private guidePresented = false;
  private shownLists = 0;
  private updateTimer?: ReturnType<typeof setTimeout>;
  private fallbackLineupTimer?: ReturnType<typeof setTimeout>;
  private updateDueAt?: number;
  private updateWork?: { read: NonNullable<ReturnType<typeof beginGuideUpdate>>; failed: boolean; retryAt: number };
  private guideMoving = false;
  private updateViewport?: { rows: readonly GuideChannel[]; first: number; count: number };
  private updateViewportAnchor?: { channel: string; count: number };
  private inputRestTimer?: ReturnType<typeof setTimeout>;
  private guideRest?: { done: Promise<void>; release(): void };
  private openingLineupReady = false;
  /** Counts the lineups this guide has started over from; a read that finishes for an older one says nothing about this one. */
  private lineupEpoch = 0;
  private openingTuneOrder: readonly string[] | undefined;
  private retainedIds: string[] = [];
  private unavailableTimer: ReturnType<typeof setTimeout> | undefined;
  private recordingListTime: number | undefined;
  private recordingsTimer: ReturnType<typeof setTimeout> | undefined;
  private viewportTimer: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ambientAllowed = true;
  private ambientForeground = true;
  private previewPipCandidate: string | undefined;
  private previewPipOwner: string | undefined;
  private previewPipTransition: ReturnType<typeof setTimeout> | undefined;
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
    this.unsubscribeUpdates = subscribeGuideUpdates(options.scope, () => this.scheduleGuideUpdate());
    this.tile = new Tile(
      options.source,
      () => this.emit(),
      (id, promote, origin) => this.watchNow(id, false, promote, origin),
      options.previewAudio,
    );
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
      undefined,
      (id, direction, rows) => {
        const previous = this.previousTuningRows;
        const row = previous ? guideRowIndex(previous, id) : -1;
        if (!previous || row < 0) return undefined;
        return rows[restoredGuideRow(previous, row, rows.length, channel => {
          const index = guideRowIndex(rows, channel);
          return index < 0 ? undefined : index;
        }, direction)]?.id;
      },
    );
    this.guideViewState = guideViewOf(options.guideView);
    this.current = this.compose();
    // A mode other than automatic publishes a view, which reads every field above.
    this.tile.setMode(this.guidePreviewMode, this.previewResumes);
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
    const openingGuide = surface === 'guide' && entry.count === 1;
    const runningClock = this.active && this.timer !== undefined;
    if (openingGuide) {
      const now = this.guideOpenedAt = this.timing.now();
      if (this.options.nativeTvGuide && this.guide) {
        const rows = guideClockRows(this.guide);
        const id = this.options.memory.get(this.rememberKey) ?? '';
        const first = Math.max(0, guideRowIndex(rows, id) - 1);
        this.setTvGuideViewport(rows, first, first + 5, now, undefined, false, true);
      }
      if (this.guide && !this.refreshOnStart && !this.pendingRead &&
          this.lastLineupCheck !== undefined && now - this.lastLineupCheck >= LINEUP_REFRESH_MS &&
          !this.backoff.remaining(now) && !followsGuideUpdates(this.options.scope)) {
        if (!this.options.watchLineup) this.refreshLineup(now);
        else this.fallbackLineupTimer = this.timing.set(() => {
          this.fallbackLineupTimer = undefined;
          if (this.active && this.surfaces.has('guide') && !followsGuideUpdates(this.options.scope)) this.refreshLineup(this.timing.now());
        }, 4000);
      }
      this.lastLineupCheck ??= now;
    }
    if (openingGuide && runningClock &&
        !this.guide && !this.backoff.remaining(this.timing.now())) {
      // Home's read may be waiting for the complete lineup. Give the visible guide
      // its own projection of the pages available so far.
      if (this.load === 'failed') this.retry();
      else this.fetch();
    } else {
      this.sync();
      // A native view can report its opening viewport while Home still owns
      // the live clock. Fetch that viewport once the guide owns the read.
      if (openingGuide && runningClock && this.guideIds.length) this.scheduleFetch(0);
    }
    if (openingGuide) {
      const reserved = this.reserveLiveDay();
      if (reserved || this.options.nativeGuideTime && this.blocks.size) {
        this.rebuildTimeline();
        if (reserved) this.fetch();
        this.emit();
      }
    }
    return () => {
      entry.count--;
      if (preview) entry.previews--;
      if (entry.count === 0) this.surfaces.delete(surface);
      if (surface === 'guide' && entry.count === 0) {
        this.guideCovered = false;
        this.guideRevealing = false;
        this.guideVisit++;
        this.opensUprightGuide = false;
        this.touchLanding = undefined;
        this.timing.clear(this.fallbackLineupTimer);
        this.fallbackLineupTimer = undefined;
        this.setGuideMotion(false);
        this.preserveRemovedPreview = false;
        this.guidePresented = false;
        this.updateViewport = undefined;
        this.updateViewportAnchor = undefined;
        this.tvRunwayQueued = undefined;
        this.tvRunwayModels = [];
        this.tvRunwayPartial = undefined;
        this.tvViewport = undefined;
        this.tvVerticalPage = undefined;
        this.tvBackward = false;
        this.releaseTvTimeHold();
        this.visibleRows = undefined;
        this.guideOpenedAt = undefined;
        this.clearRowMotion();
        this.cancelRunway();
        this.runway = undefined;
        this.horizontalGuideRows = undefined;
        this.guideMovingRight = false;
      }
      if (surface === 'home') this.homeZap.cancel();
      if (surface === 'watch') this.watchZap.cancel();
      this.sync();
    };
  }

  get guideInForeground(): boolean { return this.visible; }

  get guideIsCovered(): boolean { return this.guideCovered; }

  subscribeGuideVisibility = (show: (visible: boolean) => void): (() => void) => {
    this.guideVisibilityListeners.add(show);
    show(!this.guideCovered || this.guideRevealing);
    return () => this.guideVisibilityListeners.delete(show);
  };

  /** Reveal the native picture while JS still holds the guide's queries and preview. */
  revealGuide(): void {
    if (!this.guideCovered || this.guideRevealing) return;
    this.guideRevealing = true;
    this.publishGuideVisibility(true);
  }

  guideRevealed = (): void => {
    if (this.guideRevealing) this.setGuideCovered(false);
  };

  private publishGuideVisibility(visible: boolean): void {
    for (const show of this.guideVisibilityListeners) show(visible);
  }

  private coverGuide(): boolean {
    if (this.guideCovered && !this.guideRevealing) return false;
    this.guideCovered = true;
    this.touchLanding = undefined;
    this.guideRevealing = false;
    this.fetchQueued ||= this.dayReads.size > 0 || this.viewportTimer !== undefined;
    this.readEpoch++;
    this.timing.clear(this.viewportTimer); this.viewportTimer = undefined;
    this.timing.clear(this.unavailableTimer); this.unavailableTimer = undefined;
    this.clockWork.clear();
    this.clearRowMotion();
    this.cancelRunway();
    this.setGuideMotion(false);
    this.publishGuideVisibility(false);
    return true;
  }

  /** The guide remains mounted under a detail or player. Keep its viewport and cached listings. */
  setGuideCovered(covered: boolean): void {
    if (covered) {
      if (this.coverGuide()) this.sync();
      return;
    }
    if (!this.guideCovered) return;
    this.guideCovered = false;
    const revealed = this.guideRevealing;
    this.guideRevealing = false;
    if (!revealed) this.publishGuideVisibility(true);
    if (!this.active) return;
    if (Math.floor(this.now / MINUTE) !== Math.floor(this.timing.now() / MINUTE)) this.projectClock();
    if (this.fetchQueued) this.scheduleFetch(0);
    this.armUnavailableRows();
    this.sync();
  }

  /** The playing phone preview that the host can take into PiP. */
  setPreviewPipCandidate(sessionId: string | undefined): void {
    this.previewPipCandidate = sessionId;
  }

  get guidePictureInPictureHeld(): boolean {
    return this.previewPipOwner !== undefined || this.previewPipTransition !== undefined;
  }

  previewPictureInPicture(sessionId: string, active: boolean, closed: boolean): void {
    if (active) {
      if (!this.tile.ownsSurface('preview', sessionId)) return;
      this.clearPreviewPipTransition();
      this.previewPipOwner = sessionId;
    } else {
      if (this.previewPipOwner !== sessionId) return;
      this.previewPipOwner = undefined;
      if (!closed && !this.visible) this.awaitPreviewPip();
      if (!closed) this.viewerActive();
    }
    this.sync();
  }

  private clearPreviewPipTransition(): void {
    this.timing.clear(this.previewPipTransition);
    this.previewPipTransition = undefined;
  }

  private awaitPreviewPip(): void {
    this.clearPreviewPipTransition();
    // AppState and the OS PiP callback can arrive in either order.
    this.previewPipTransition = this.timing.set(() => {
      this.previewPipTransition = undefined;
      this.sync();
    }, 1500);
  }

  /** The app is in the foreground (the tab is visible). */
  setVisible(visible: boolean): void {
    if (visible && !this.visible) {
      if (this.guidePictureInPictureHeld) this.viewerActive();
      this.clearPreviewPipTransition();
    } else if (!visible && this.visible && this.previewPipCandidate &&
        this.tile.ownsSurface('preview', this.previewPipCandidate) && !this.previewPipOwner) {
      this.awaitPreviewPip();
    }
    this.visible = visible;
    if (!visible) {
      this.refreshOnStart = true;
      this.releaseTvTimeHold();
    }
    this.sync();
  }

  /** Only the ambient tile follows viewer idleness. The guide and full-screen watch stay open. */
  setAmbientAllowed(allowed: boolean, foreground = allowed): void {
    this.ambientAllowed = allowed;
    this.ambientForeground = foreground;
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
  get budgetedGuide(): boolean { return this.options.rowBudgetMs !== undefined; }

  /** Remember a guide view change (zoom, filter or named Guide) for this viewer; saved when made. */
  setGuideView(change: GuideViewChoice): void {
    const previous = this.guideViewState;
    this.guideViewState = guideViewOf({ ...previous, ...change });
    if (previous.filter !== this.guideViewState.filter || previous.tab !== this.guideViewState.tab) {
      this.invalidateReads();
      this.setGuideChannels([]);
      this.rememberOpening(this.options.memory.get(this.rememberKey) ?? '');
    }
    if (previous.zoom !== this.guideViewState.zoom) this.updateLiveWidth();
    this.options.onGuideView?.(change);
  }

  setGuideWidth(width: number): void {
    this.guideWidth = width;
    this.updateLiveWidth();
  }

  private updateLiveWidth(): void {
    if (this.reserveLiveDay()) {
      this.rebuildTimeline();
      this.scheduleFetch(0);
      this.emit();
    }
  }

  /** Search stays visible while we read the requested time. The ordinary guide stays where it was. */
  async prepareProgrammeGuide(channelId: string, programmeId: string, at: string): Promise<void> {
    const now = this.timing.now();
    const place = guideFocus(at, now, undefined, this.catchUpOffer.maxDays);
    if (!place.available || this.disposed) return;
    const focus = { channelId, programmeId, day: place.day, minute: place.minute };
    const request = this.preparingGuide = {};
    this.preparedGuide = undefined;
    const rows = this.channels();
    const index = guideRowIndex(rows, channelId);
    const ids = index === -1 ? [channelId] : rows.slice(Math.max(0, index - 8), index + 21).map(row => row.id);
    const range = { from: Math.max(0, place.minute - 120), to: place.minute + 300 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelled = () => this.disposed || this.preparingGuide !== request;
    try {
      const frame = await Promise.race([
        loadGuide(this.options.source, place.day, now, this.options.scope, this.options.images, undefined, ids, range, {
          clock: () => this.timing.now(), archive: this.catchUpOffer.archive, archiveDays: this.catchUpOffer.maxDays,
          separateDays: true, projectRequestedChannels: true, scheduleRequest: this.scheduleRequest, cancelled,
        }),
        new Promise<undefined>(resolve => { timer = this.timing.set(() => resolve(undefined), LANDING_WAIT_MS); }),
      ]);
      if (frame && !cancelled() && guideProgrammeLanding(frame, focus) !== undefined) {
        this.preparedGuide = { key: guideHandOffKey(focus), model: frame, ids, range, until: this.timing.now() + 15_000 };
      }
    } catch {
      // The route still opens. Its ordinary loading and retry path can handle a failed warmup.
    } finally {
      this.timing.clear(timer);
      if (this.preparingGuide === request) this.preparingGuide = undefined;
    }
  }

  programmeGuideFrame(focus: GuideFocus): GuideModel | undefined {
    const prepared = this.preparedGuide;
    return prepared?.key === guideHandOffKey(focus) && this.timing.now() <= prepared.until ? prepared.model : undefined;
  }

  adoptProgrammeGuide(focus: GuideFocus): boolean {
    if (!this.programmeGuideFrame(focus)) return false;
    const prepared = this.preparedGuide!;
    this.preparedGuide = undefined;
    this.selectDay(prepared.model.day, prepared);
    return true;
  }

  chooseDay(day: number): void { this.selectDay(day); }

  private selectDay(day: number, prepared?: PreparedGuide): void {
    const next = Math.max(this.firstArchiveDay, Math.min(DAYS - 1, Math.round(day)));
    if (next < this.firstDay - 1 || next > this.lastDay + 1) {
      this.blocks.clear();
      this.invalidateReads();
      this.pendingDay = undefined;
      this.precedingDay = undefined;
      this.guideRange = undefined;
      this.guideLookahead = undefined;
      this.firstDay = this.lastDay = next;
    }
    if (next !== this.day) {
      this.refusedDays.delete(next);
      this.failedDay = undefined;
    }
    this.day = next;
    this.firstDay = Math.min(this.firstDay, next);
    this.lastDay = Math.max(this.lastDay, next);
    if (next === 0) this.reserveLiveDay();
    if (prepared) {
      this.invalidateReads();
      this.blocks.set(next, prepared.model);
      this.guideIds = [...prepared.ids].sort();
      this.guideIdsKey = JSON.stringify(this.guideIds);
      this.guideLookahead = undefined;
      this.load = 'ready';
    }
    if (this.blocks.has(next)) this.rebuildTimeline();
    if (prepared) {
      const start = guideDayOffset(this.guide, next);
      this.guideRange = { from: start + prepared.range.from, to: start + prepared.range.to, projectRequestedChannels: true };
      this.updateTile();
    }
    this.fetch();
    this.emit();
  }

  setGuideChannels(ids: string[]): void {
    this.visibleRows = ids;
    if (this.options.watchLineup && ids[0]) {
      this.updateViewport = undefined;
      this.updateViewportAnchor = { channel: ids[0], count: ids.length };
      this.presentGuide();
    }
    this.clearRowMotion();
    this.setRequestedGuideChannels(ids);
  }

  private hasGuideListings(block: GuideModel, ids: readonly string[]): boolean {
    const rows = guideClockRows(block);
    if (guideRowsBasis(rows)) {
      return ids.every(id => {
        const row = guideRowById(rows, id);
        return row?.listingsLoaded && !row.listingsUnavailable;
      });
    }
    // Adapter and test models can still supply ordinary, unindexed arrays.
    let loaded = this.loadedChannels.get(rows);
    if (!loaded) {
      loaded = new Set();
      for (const row of rows) {
        if (row.listingsLoaded && !row.listingsUnavailable) loaded.add(row.id);
      }
      this.loadedChannels.set(rows, loaded);
    }
    return ids.every(id => loaded.has(id));
  }

  /** Read the destination once before continuing with the ordinary moving/rest runway. */
  prioritizeTouchGuideLanding(rows: readonly GuideChannel[], first: number, last: number): void {
    if (!this.surfaces.has('guide')) return;
    const ids = rows.slice(Math.max(0, first), last).map(row => row.id);
    if (!ids.length) return;
    const key = JSON.stringify(ids);
    if (this.touchLanding?.key === key) return;
    this.touchLanding = { ids, key, revision: ++this.touchLandingRevision };
    this.timing.clear(this.viewportTimer);
    this.viewportTimer = undefined;
    this.scheduleFetch(0);
  }

  cancelTouchGuideLanding(): void {
    if (!this.touchLanding) return;
    this.touchLanding = undefined;
    this.scheduleFetch(0);
  }

  private setRequestedGuideChannels(ids: string[]): void {
    const next = [...new Set(ids)].sort();
    const key = JSON.stringify(next);
    if (key === this.guideIdsKey) return;
    this.guideIds = next;
    this.guideIdsKey = key;
    this.scheduleFetch();
  }

  setGuideUpdateViewport(rows: readonly GuideChannel[], first: number, count: number): void {
    const ids = rows.slice(Math.max(0, first), first + count).map(row => row.id);
    if (ids.length !== this.visibleRows?.length || ids.some((id, index) => id !== this.visibleRows?.[index])) {
      this.visibleRows = ids;
      if (this.viewportDuringLineup()) this.scheduleFetch(0);
    }
    if (!this.options.watchLineup) return;
    this.updateViewport = { rows, first: Math.max(0, first), count };
    this.updateViewportAnchor = undefined;
    if (count > 0 && rows.length > 0) this.presentGuide();
  }

  /** Measure the moving edge from actual viewport reports, regardless of the input device. */
  setGuideViewport(rows: readonly GuideChannel[], first: number, visible: number, drive?: GuideDrive): void {
    this.setGuideUpdateViewport(rows, first, visible);
    if (drive) {
      const { start, end } = guideReadRows(first, rows.length, visible, 0, 0, drive);
      this.setRequestedGuideChannels(rows.slice(start, end).map(row => row.id));
      return;
    }
    const now = this.timing.now();
    const previous = this.rowMotion;
    let speed = previous?.speed ?? 0;
    if (!previous || now - previous.at > ROW_REST_MS) speed = 0;
    else if (first !== previous.first && now > previous.at) {
      const sample = (first - previous.first) * 1000 / (now - previous.at);
      speed = Math.sign(sample) === Math.sign(speed) ? 0.5 * (sample + speed) : sample;
    }
    if (!previous || first !== previous.first) this.rowMotion = { first, at: now, speed };
    const read = (speed: number) => {
      const { start, end } = guideReadRows(first, rows.length, visible, speed, this.listingLatency);
      this.setRequestedGuideChannels(rows.slice(start, end).map(row => row.id));
    };
    read(speed);
    if (previous && first === previous.first && speed) return;
    this.timing.clear(this.rowRestTimer);
    if (speed) this.rowRestTimer = this.timing.set(() => {
      this.clearRowMotion();
      read(0);
    }, ROW_REST_MS);
  }

  /** Fill the adjacent rows at the current guide time after a wide touch grid settles. */
  setSettledTouchGuideViewport(rows: readonly GuideChannel[], first: number, visible: number): boolean {
    const { start, end } = guideReadRows(first, rows.length, visible, 0, 0, 'rest');
    const capacity = this.options.source.guideWindowCapacity?.();
    if (!this.surfaces.has('guide') || end <= start) return false;
    this.clearRowMotion();
    if (capacity && end - start > capacity.maxChannels) return false;
    this.setGuideViewport(rows, first, visible, 'rest');
    return true;
  }

  tvGuideRunways(): readonly GuideRunwayModel[] {
    const models = this.tvRunwayModels.map(entry => entry.model);
    return this.tvRunwayPartial ? [...models, this.tvRunwayPartial] : models;
  }

  setTvGuideViewport(rows: readonly GuideChannel[], first: number, last: number, at: number, drive?: GuideDrive, pageTurn = false, opening = false): void {
    if (!this.options.nativeTvGuide) return;
    if (drive === 'left' || drive === 'right') {
      if (!this.tvTimeHold) {
        let release!: () => void;
        const done = new Promise<void>(resolve => { release = resolve; });
        this.tvTimeHold = { done, release };
      }
    } else this.releaseTvTimeHold();
    if (drive === 'up' || drive === 'down') {
      // The vertical lookahead already fetches the rows in a held direction.
      // A day of listings per viewport would compete with those near reads.
      if (!pageTurn) {
        this.tvViewport = undefined;
        this.tvRunwayQueued = undefined;
        return;
      }
      const page = Math.floor(first / Math.max(1, last - first));
      if (page === this.tvVerticalPage) return;
      this.tvVerticalPage = page;
    } else this.tvVerticalPage = undefined;
    if (drive === 'left' || drive === 'right') this.tvBackward = drive === 'left';
    const channels = tvRunwayRows(rows, first, last).map(row => ({
      id: row.id, kind: 'tv' as const, name: row.name, number: row.number, favorite: row.favorite, artwork: [], archiveDays: row.archiveDays,
      ...(row.failing && { failing: row.failing }),
    }));
    this.tvViewport = { rows: channels, at, backward: this.tvBackward };
    this.requestTvRunway(channels, at, this.tvBackward, opening);
  }

  private releaseTvTimeHold(): void {
    if (!this.tvTimeHold) return;
    this.tvTimeHold.release();
    this.tvTimeHold = undefined;
    if (this.active && this.fetchQueued) this.scheduleFetch(0);
  }

  private beforeTvLineupPage = (): Promise<void> | undefined => this.tvRunway
    ? this.tvRunway.priority.then(() => this.tvTimeHold?.done)
    : this.tvTimeHold?.done;

  private requestTvRunway(rows: Channel[], at: number, backward: boolean, opening = false): Promise<void> | undefined {
    if (!rows.length || !this.active || !this.surfaces.has('guide') || this.backoff.remaining(this.timing.now())) return;
    const anchor = Math.floor(at / MINUTE) * MINUTE;
    const from = anchor - (backward ? 1440 : 120) * MINUTE;
    const until = anchor + (backward ? 120 : 1440) * MINUTE;
    const covered = (request: TvGuideRunway) =>
      anchor >= request.from && anchor <= request.until && Math.abs(anchor - request.anchor) < TV_RUNWAY_REFRESH &&
      (backward ? anchor - request.from >= TV_RUNWAY_REFRESH : request.until - anchor >= TV_RUNWAY_REFRESH) &&
      rows.every(row => request.rows.some(previous => previous.id === row.id));
    if (this.tvRunwayModels.some(entry => this.timing.now() < entry.model.runwayValidUntil && covered(entry.request))) {
      this.tvRunwayQueued = undefined;
      return Promise.resolve();
    }
    if (this.tvRunway) {
      this.tvRunwayQueued = covered(this.tvRunway.request) ? undefined : { rows, anchor, backward, from, until };
      return this.tvRunway.priority;
    }
    const request = { rows, anchor, backward, from, until };
    const visit = this.guideVisit;
    const epoch = this.readEpoch;
    const cancelled = () => this.disposed || this.guideVisit !== visit || this.readEpoch !== epoch;
    const day = this.day;
    const now = this.timing.now();
    const measure = navigationTiming('TV priority runway', true);
    let publish!: () => void;
    const priority = new Promise<void>(resolve => { publish = resolve; });
    this.tvRunway = { request, priority };
    void loadGuideRunway(this.options.source, this.options.scope, now, day, { channels: rows, from, until, backward, opening },
      { archive: this.catchUpOffer.archive, archiveDays: this.catchUpOffer.maxDays, clock: () => this.timing.now(), cancelled,
        onVisible: model => {
          this.tvRunwayPartial = model;
          this.emit();
          publish();
        } }, this.options.images).then(model => {
      if (cancelled()) return;
      this.tvRunwayPartial = undefined;
      this.tvRunwayModels = [...this.tvRunwayModels.slice(-3), {
        request, model: { ...model, runwayValidUntil: Math.max(now + MINUTE, model.runwayValidUntil) },
      }];
      this.emit();
      measure?.();
    }, error => {
      if (!cancelled()) guideFailure(error);
    }).finally(() => {
      publish();
      this.tvRunway = undefined;
      const queued = this.tvRunwayQueued;
      this.tvRunwayQueued = undefined;
      if (queued) this.requestTvRunway(queued.rows, queued.anchor, queued.backward);
    });
    return priority;
  }

  /** Reserve future listings before they enter a native guide viewport. */
  setNativeGuideRunway(rows: readonly GuideChannel[], first: number, visible: number, right: number, drive?: GuideDrive, touch = false): boolean {
    const capacity = this.options.source.guideWindowCapacity?.();
    if (!capacity || capacity.maxWindowMinutes <= 0 || !this.guide?.startsAt || !this.surfaces.has('guide')) return false;
    this.cancelRunway();
    const window = touch ? guideReadRows(first, rows.length, visible, 0, 0, 'rest')
      : { start: Math.max(0, first - 10), end: first + visible + 10 };
    const ids = rows.slice(window.start, window.end).map(row => row.id);
    if (!ids.length || ids.length > capacity.maxChannels) return false;
    const key = JSON.stringify(ids);
    this.guideMovingRight = drive === 'right';
    if (drive === 'rest' && this.horizontalGuideRows === key) {
      // Releasing Right doesn't change the channel viewport. Keep its cached
      // narrow rows until a vertical move actually needs the wider batch.
      return true;
    }
    this.horizontalGuideRows = drive === 'right' ? key : undefined;
    // When a server would have to fan idle work out into several requests,
    // wait for Right and spend the normal two transport slots on actual travel.
    if (drive === 'rest' && capacity.maxWindowMinutes < 720) return false;
    // Demand and lookahead must use the same channel IDs so the foreground
    // can join an in-flight cache entry instead of splitting out a tail batch.
    const ownsViewport = drive === 'right';
    if (ownsViewport) this.setRequestedGuideChannels(ids);
    const edge = this.guide.startsAt + right * MINUTE;
    const previous = this.runway?.key === key && this.runway.from <= edge && this.runway.end >= edge
      ? this.runway : undefined;
    const horizon = guideRunwayHorizon(edge, previous?.end, drive);
    if (!horizon || this.warmingRunway) return ownsViewport;
    const warm = () => {
      this.cancelRunwayIdle = undefined;
      if (!this.active || !this.surfaces.has('guide') || this.disposed ||
          this.backoff.remaining(this.timing.now())) return;
      if (drive === 'rest' && (this.pendingRead || this.dayReads.size || this.transportReads)) {
        // Let the foreground projection fill the cache before asking for any
        // missing future windows. In particular, don't split its channel batch.
        this.runwayTimer = this.timing.set(queueIdle, RUNWAY_IDLE_MS);
        return;
      }
      this.warmingRunway = true;
      const epoch = this.readEpoch;
      void warmGuideListings(this.options.source, this.options.scope, this.timing.now(),
        previous?.end ?? edge, horizon, ids, this.scheduleRequest, () => this.timing.now(), ownsViewport).then(() => {
        if (this.readEpoch === epoch && this.surfaces.has('guide')) {
          this.runway = { key, from: previous?.from ?? edge, end: horizon };
          const origin = this.guide?.startsAt;
          if (this.guideMovingRight && this.horizontalGuideRows === key && origin !== undefined && this.guideRange) {
            // Publish the cached end before the viewport approaches it, including
            // across midnight. Later viewport reports keep that same end.
            this.guideLookahead = undefined;
            this.setRequestedGuideRange(this.guideRange.from,
              Math.max(this.guideRange.to, (horizon - origin) / MINUTE), true);
            this.scheduleFetch(0);
          }
        }
      }, () => {}).finally(() => { this.warmingRunway = false; });
    };
    const queueIdle = () => {
      this.runwayTimer = undefined;
      if (this.timing.idle) this.cancelRunwayIdle = this.timing.idle(warm);
      else warm();
    };
    if (drive === 'right') warm();
    else this.runwayTimer = this.timing.set(queueIdle, RUNWAY_IDLE_MS);
    return ownsViewport;
  }

  private cancelRunway(): void {
    this.timing.clear(this.runwayTimer);
    this.runwayTimer = undefined;
    this.cancelRunwayIdle?.();
    this.cancelRunwayIdle = undefined;
  }

  /** Legacy listings need the ordinary projection path. Give it a head start
   * once the touch grid settles and keep the published range on the first drag. */
  setLegacyAndroidTouchRange(near: GuideRange, horizon: GuideRange, drive?: GuideDrive): boolean {
    if (this.options.source.guideWindowCapacity?.()?.maxWindowMinutes) return false;
    this.cancelRunway();
    if (drive === 'left' || drive === 'right') {
      this.setGuideRange(horizon.from, horizon.to, {
        ...retainedGuideNearRange(near, horizon, this.guideRange), blockMinutes: drive === 'right' ? 360 : 180,
      });
      return true;
    }
    if (drive !== 'rest' || !this.guide) return false;
    const current = this.guideRange;
    if (!current || current.from > near.from || current.to < near.to) this.setGuideRange(near.from, near.to);
    const requested = this.guideLookahead ?? this.guideRange;
    if (requested && requested.from <= horizon.from && requested.to >= horizon.to) return true;
    const origin = this.guide.startsAt;
    const warm = () => {
      this.cancelRunwayIdle = undefined;
      if (!this.active || !this.surfaces.has('guide') || this.disposed ||
          this.guide?.startsAt !== origin || this.backoff.remaining(this.timing.now())) return;
      this.setGuideRange(horizon.from, horizon.to, {
        ...retainedGuideNearRange(near, horizon, this.guideRange), blockMinutes: 360,
      });
    };
    this.runwayTimer = this.timing.set(() => {
      this.runwayTimer = undefined;
      if (this.timing.idle) this.cancelRunwayIdle = this.timing.idle(warm);
      else warm();
    }, RUNWAY_IDLE_MS);
    return true;
  }

  private clearRowMotion(): void {
    this.timing.clear(this.rowRestTimer);
    this.rowRestTimer = undefined;
    this.rowMotion = undefined;
  }

  setGuideRange(from: number, to: number, near?: GuideRange & { blockMinutes?: number }): void {
    if (near) {
      const origin = this.guide?.startsAt;
      if (origin !== undefined && this.runway && this.runway.key === this.horizontalGuideRows &&
          this.runway.end >= origin + to * MINUTE) {
        this.guideLookahead = undefined;
        this.setRequestedGuideRange(from, (this.runway.end - origin) / MINUTE, true);
        return;
      }
      if (this.guideLookahead?.from === from && this.guideLookahead.to === to) return;
      if (this.guideRange?.from === from && this.guideRange.to === to) {
        this.setRequestedGuideRange(from, to, true);
        return;
      }
      this.guideLookahead = { from, to, blockMinutes: near.blockMinutes };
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
    if (!this.guide || !this.blocks.size || this.options.nativeGuideTime) return;
    const loaded = Object.keys(this.guide.dayStarts ?? {}).map(Number).sort((a, b) => a - b);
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

  private scheduleFetch(delay = 100): void {
    if (this.disposed || this.guideCovered) return;
    if (this.backoff.remaining(this.timing.now())) { this.armRetry(); return; }
    // Coalesce to the first deadline, rather than waiting for scrolling to stop.
    if (this.viewportDuringLineup()) delay = 0;
    if (this.viewportTimer !== undefined) {
      if (delay !== 0) return;
      this.timing.clear(this.viewportTimer);
    }
    this.viewportTimer = this.timing.set(() => { this.viewportTimer = undefined; this.fetch(); }, delay);
  }

  retry(): void {
    if (this.backoff.remaining(this.timing.now())) { this.armRetry(); return; }
    this.refusedDays.delete(this.day);
    this.failedDay = undefined;
    if (!this.guide) this.load = 'loading';
    this.fetch();
    this.emit();
  }

  // ---- The tile ----

  private get favouriteKey(): string { return `guide-favourites:${this.options.scope}`; }

  readGuideFavourites(): ReadonlyMap<string, boolean> {
    try {
      const stored: unknown = JSON.parse(this.options.memory.get(this.favouriteKey) ?? '[]');
      if (Array.isArray(stored)) return new Map(stored.filter(entry =>
        Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean'));
    } catch { /* Unreadable preference data leaves the source favourites in place. */ }
    return new Map();
  }

  favouriteGuideChannel(choices: ReadonlyMap<string, boolean>, channel: GuideChannel): ReadonlyMap<string, boolean> {
    const next = new Map(choices);
    next.set(channel.id, !channel.favorite);
    this.options.memory.set(this.favouriteKey, JSON.stringify([...next]));
    return next;
  }

  guideProgrammeActions(channel: GuideChannel, programme: GuideProgramme) {
    return this.options.programmeActions?.(channel, programme);
  }

  private get previewKey(): string { return `guide-preview:${this.options.scope}`; }
  private get favouritesFirstKey(): string { return `guide-favourites-first:${this.options.scope}`; }

  /** The preview behaviours this viewer can pick from; empty where the guide has no preview. */
  get guidePreviewModes(): readonly LivePreviewMode[] {
    return this.canPreview ? guidePreviewModes(this.options.previewMode ?? 'auto') : [];
  }

  /** The viewer's remembered behaviour while the server still allows it. Without one, a highlight
   * that only passes over channels never starts them. */
  get guidePreviewMode(): LivePreviewMode {
    const kept = this.options.memory.get(this.previewKey);
    const modes = guidePreviewModes(this.options.previewMode ?? 'auto');
    return modes.find(mode => mode === kept) ?? modes[0] ?? 'off';
  }

  /** A server that only allows previews a viewer starts gets no channel back on its own. */
  private get previewResumes(): boolean { return (this.options.previewMode ?? 'auto') === 'auto'; }

  setGuidePreview(mode: LivePreviewMode): void {
    if (!this.guidePreviewModes.includes(mode)) return;
    this.options.memory.set(this.previewKey, mode);
    this.tile.setMode(mode, this.previewResumes);
    this.sync();
  }

  get guideFavouritesFirst(): boolean { return this.options.memory.get(this.favouritesFirstKey) !== 'no'; }
  set guideFavouritesFirst(first: boolean) { this.options.memory.set(this.favouritesFirstKey, first ? 'yes' : 'no'); }

  get guidePreviewEnabled(): boolean { return this.canPreview && this.tile.previewEnabled; }

  /** Put a channel on the monitor; a live home remembers it as the viewer's current channel. */
  preview(channelId: string): void {
    this.tile.retune(channelId);
    if (!this.guideIds.includes(channelId)) this.scheduleFetch();
    this.remember(channelId);
  }

  /** Native or React grid focus can commit before the programme details are published. */
  focusGuideSelection(channelId: string): void {
    if (this.disposed || this.preserveRemovedPreview || !this.surfaces.get('guide')?.previews) return;
    this.tile.focusSelection(channelId, this.scheduleGuidePreview);
  }

  /** Acknowledge the focus move, or schedule a preview for selection changes without grid focus. */
  followGuideSelection(channelId: string, replaceFocus = false): void {
    if (this.disposed || this.preserveRemovedPreview || !this.surfaces.get('guide')?.previews) return;
    this.tile.followSelection(channelId, this.scheduleGuidePreview, replaceFocus);
  }

  private scheduleGuidePreview = (ready: () => void): (() => void) => {
    const timer = this.timing.set(ready, GUIDE_ZAP_WAIT);
    return () => this.timing.clear(timer);
  };

  private opensGuide = false;
  private entersGuide = false;
  private opensUprightGuide = false;
  private keepsGuideWatchPlace = false;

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

  /** The viewer chose Live TV: a guide kept from an earlier visit takes the remote again. */
  enterGuide(): void {
    this.entersGuide = true;
  }

  /** The viewer chose Live TV and the guide has not answered yet. */
  get guideChosen(): boolean { return this.entersGuide; }

  /** Whether the guide coming on show was chosen, rather than uncovered (answered once). */
  takeGuideEntry(): boolean {
    const enters = this.entersGuide;
    this.entersGuide = false;
    return enters;
  }

  /** Whether the guide coming on show is to open afresh (answered once). */
  takeGuideOpening(): boolean {
    const opens = this.opensGuide;
    this.opensGuide = false;
    return opens;
  }

  /** Keep the place even when a watch lasted past the ordinary return-to-now interval. */
  takeGuideWatchPlace(): boolean {
    const keep = this.keepsGuideWatchPlace;
    this.keepsGuideWatchPlace = false;
    return keep;
  }

  /** Show the owned live session full screen. */
  watch(channelId: string, retainGuide = false, promote?: boolean, origin?: GuideWatchOrigin): void {
    if (!channelId) return;
    this.keepsGuideWatchPlace = origin !== undefined;
    const covered = retainGuide && this.coverGuide();
    this.tile.watch(channelId, promote, origin);
    if (covered) this.sync();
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
    const programme = guideRowById(this.channels(), channelId)?.programmes.find(p => p.id === programmeId);
    const range = programme && guideClockProgramme(programme, guideClockEpoch(this.guide)).archiveRange;
    this.options.openCatchUp(channelId, programmeId, kind === 'startOver' ? 'start' : undefined, replace, range);
  }

  /** From a programme in the archive back to the channel live, in place. */
  backToLive(channelId: string): void {
    if (channelId) this.watchNow(channelId, true);
  }

  enterWatch(channelId: string): void {
    if (channelId && this.recentWatch[0] !== channelId) {
      this.recentWatch = [channelId, ...this.recentWatch.filter(id => id !== channelId)].slice(0, 12);
    }
    this.tile.enterWatch(channelId);
    this.releaseGuide();
  }

  takeUprightGuideOpening(): boolean {
    const opens = this.opensUprightGuide;
    this.opensUprightGuide = false;
    return opens;
  }

  leaveWatch(channelId: string, sidewaysGuide = false): void {
    if (this.tile.target !== channelId || !this.tile.view().fullscreen) return;
    if (sidewaysGuide) this.opensUprightGuide = true;
    this.tile.leaveWatch(!sidewaysGuide);
    this.sync();
  }

  updateWatchPlan(plan: import('@vela/protocol/types').PlaybackPlan): void {
    this.tile.updatePlan(plan);
  }

  tuneIn(): void {
    this.tile.tuneIn();
  }

  restorePreviewMute(choice: boolean | null): void { this.tile.restorePreviewMute(choice); }

  setListening(playing: boolean): void { this.tile.setListening(playing); }

  toggleMute(): void {
    this.tile.toggleMute();
  }

  retryPreview(): void {
    this.tile.retryStop();
    this.tile.retune(this.tile.target);
    this.tile.tuneIn();
  }

  tileSnapshot(snapshot: Snapshot, surface: TileSurface, reportSound = true): boolean {
    const playing = this.tile.snapshot(snapshot, surface, reportSound);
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
    this.tile.pictureFailed();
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
  guideInput(releaseOnQuiet = true): void {
    this.clockWork.input();
    if (!this.options.watchLineup) return;
    this.setGuideMotion(true);
    this.timing.clear(this.inputRestTimer);
    if (releaseOnQuiet) this.inputRestTimer = this.timing.set(() => this.setGuideMotion(false), 250);
  }

  setGuideMotion(moving: boolean): void {
    if (!this.options.watchLineup || moving === this.guideMoving) return;
    this.guideMoving = moving;
    if (moving) {
      this.preserveRemovedPreview = false;
      let release!: () => void;
      const done = new Promise<void>(resolve => { release = resolve; });
      this.guideRest = { done, release };
    } else {
      this.guideRest?.release();
      this.guideRest = undefined;
      this.scheduleGuideUpdate();
    }
  }

  /** A native guide moved its cursor: the viewer is here, so the preview keeps playing. */
  viewerActive(): void { this.options.onActivity?.(); }

  dispose(): void {
    this.releaseTvTimeHold();
    this.clearPreviewPipTransition();
    clearTimeout(this.heldTimer);
    this.clockWork.clear();
    this.disposed = true;
    this.unsubscribeUpdates();
    this.stopLineupInterest?.();
    this.timing.clear(this.updateTimer);
    this.timing.clear(this.fallbackLineupTimer);
    this.timing.clear(this.inputRestTimer);
    this.setGuideMotion(false);
    this.updateWork?.read.finish(false);
    this.updateWork = undefined;
    for (const request of [...this.landingTransportQueue.splice(0), ...this.transportQueue.splice(0)]) request();
    this.invalidateReads();
    this.clearRowMotion();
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
    this.guideVisibilityListeners.clear();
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
    if (this.options.memory.get(key) !== channelId) {
      this.options.memory.set(key, channelId);
      this.rememberOpening(channelId);
    }
  }

  private openingFilter(): string | undefined {
    const { filter, tab } = this.guideViewState;
    if (!tab && (filter === 'all' || filter.startsWith('group:'))) return filter;
  }

  private rememberOpening(anchor: string): void {
    const storage = this.options.openingMemory;
    const filter = this.openingFilter();
    if (!storage || !filter) return;
    const rows = guideOpeningRows(this.options.scope, anchor, filter === 'all' ? undefined : filter.slice(6));
    if (!rows) return;
    const value = JSON.stringify({ scope: this.options.scope, filter, anchor, rows });
    try { if (storage.read() !== value) storage.write(value); } catch { /* Opening memory is optional. */ }
  }

  private rememberedOpening(anchor: string): Channel[] | undefined {
    const storage = this.options.openingMemory;
    const filter = this.openingFilter();
    if (!storage || !filter) return;
    try {
      const raw = storage.read();
      if (raw === null || raw === 'null') return;
      const saved = JSON.parse(raw) as {
        scope?: string; filter?: string; anchor?: string; rows?: Channel[];
      } | null;
      if (typeof saved?.scope === 'string' && typeof saved.filter === 'string' && typeof saved.anchor === 'string' &&
          Array.isArray(saved.rows) && saved.rows.length > 0 && saved.rows.length <= 30 &&
          saved.rows.every(row => typeof row?.id === 'string' && typeof row.name === 'string' && Array.isArray(row.artwork))) {
        return saved.scope === this.options.scope && saved.filter === filter && saved.anchor === anchor ? saved.rows : undefined;
      }
    } catch { /* A damaged cache cannot prevent opening the server's lineup. */ }
    try { storage.clear(); } catch { /* The server read still proceeds. */ }
  }

  private recentWatch: string[] = [];

  recentWatchChannels(): readonly string[] { return this.recentWatch; }

  /** The channel last on show full screen: the one opened from the guide, or the one flicked to from there. */
  get watchedChannel(): string | undefined { return this.recentWatch[0]; }

  /** The time the guide's clock is set to when it runs. */
  clockNow(): number { return this.timing.now(); }

  openWatchGuide(): void { this.options.openGuide?.(); }

  pickWatchChannel(id: string, playing: string): void {
    this.watchZap.cancel();
    if (id !== playing && guideRowById(this.channels(), id)) this.watchNow(id, true);
  }

  private watchNow(channelId: string, replace: boolean, promote?: boolean, origin?: GuideWatchOrigin): void {
    this.recentWatch = [channelId, ...this.recentWatch.filter(id => id !== channelId)].slice(0, 12);
    this.remember(channelId);
    if (origin) this.options.openWatch(channelId, replace, promote, origin);
    else this.options.openWatch(channelId, replace, promote);
  }

  private get active(): boolean {
    return this.visible && this.surfaces.size > 0;
  }

  /** Start or stop the clock with the surfaces, and re-decide the tile. */
  private sync(): void {
    if (this.disposed) return;
    if (this.active && this.timer === undefined) {
      // In-app navigation can stop the clock when Home has no live surface.
      // The saved lineup is still valid for this session and the new viewport
      // will request its own listings. Revalidate after app backgrounding.
      if (this.refreshOnStart) {
        this.refreshOnStart = false;
        if (!hasGuideUpdateSupport(this.options.scope)) {
          this.pendingRead = {};
          this.invalidateReads();
        }
      }
      this.tick(true);
      this.fetch();
    }
    if (!this.active && this.timer !== undefined) {
      this.timing.clear(this.timer);
      this.timer = undefined;
    }
    if (!this.active) {
      this.clockWork.clear();
      this.timing.clear(this.updateTimer);
      this.updateTimer = undefined;
      this.updateDueAt = undefined;
      this.setGuideMotion(false);
      this.clearRowMotion();
      this.timing.clear(this.unavailableTimer); this.unavailableTimer = undefined;
      this.timing.clear(this.retryTimer); this.retryTimer = undefined;
      this.timing.clear(this.viewportTimer); this.viewportTimer = undefined;
    }
    const recordingGuideOpen = this.active && !this.guideCovered && this.surfaces.has('guide');
    this.recordings?.setActive(recordingGuideOpen);
    if (recordingGuideOpen) this.syncRecordingsWindow();
    else {
      this.timing.clear(this.recordingsTimer);
      this.recordingsTimer = undefined;
    }
    this.updateLineupInterest();
    this.scheduleGuideUpdate();
    this.updateTile();
    this.emit();
  }

  private presentGuide(): void {
    if (!this.options.watchLineup || this.guidePresented || !this.surfaces.has('guide')) return;
    this.guidePresented = true;
    this.updateLineupInterest();
  }

  /** A drawn channel list opens the shared lineup stream, for as long as it is drawn. It can be on
   * screen before its route opens the guide, and stay there while a launch or a covered route closes
   * and opens it again, so this holds across those and ends only with the list. */
  presentChannelList(): () => void {
    this.shownLists++;
    this.updateLineupInterest();
    let shown = true;
    return () => {
      if (!shown) return;
      shown = false;
      this.shownLists--;
      this.updateLineupInterest();
    };
  }

  private updateLineupInterest(): void {
    const guideOnly = this.surfaces.size === 1 && this.surfaces.has('guide');
    const presented = this.guide && (!guideOnly || this.guidePresented || this.shownLists > 0 || this.load === 'ready' && !this.guide.tuneOrder.length);
    if (this.active && presented) this.stopLineupInterest ??= this.options.watchLineup?.();
    else {
      this.stopLineupInterest?.();
      this.stopLineupInterest = undefined;
    }
  }

  private get channelListOpen(): boolean {
    return this.surfaces.has('watch') || this.surfaces.has('multiview');
  }

  private scheduleGuideUpdate(delay?: number): void {
    const scope = this.options.scope;
    if (this.disposed || !this.active || this.guideCovered && !this.channelListOpen || this.guideMoving || this.updateWork || !guideUpdatePending(scope)) return;
    const now = this.timing.now();
    const backoff = this.backoff.remaining(now);
    if (guideUpdateImmediate(scope) && (this.updateDueAt === undefined || this.updateDueAt > now + backoff)) {
      this.timing.clear(this.updateTimer);
      this.updateTimer = undefined;
      this.updateDueAt = now + backoff;
    }
    if (this.updateTimer !== undefined) return;
    // Channel lists can patch their rows around the current anchor. The server has
    // already coalesced lineup events, so a visible list can refresh at rest right away.
    const wait = delay ?? (this.shownLists > 0 ? 0 : Math.random() * 5000);
    this.updateDueAt ??= now + Math.max(wait, backoff);
    if (now >= this.updateDueAt && (this.dayReads.size || this.transportReads)) return;
    this.updateTimer = this.timing.set(() => {
      this.updateTimer = undefined;
      this.fetch();
    }, Math.max(this.updateDueAt - now, backoff, 0));
  }

  /** The small-screen On now list has no grid to report its range. */
  setRecordingListTime(now: number | undefined): void {
    this.recordingListTime = now;
    this.syncRecordingsWindow();
  }

  /** Wait for the grid's buffered range, and coalesce viewport updates before reading DVR state. */
  private syncRecordingsWindow(): void {
    if (!this.recordings || !this.active || this.guideCovered || !this.surfaces.has('guide')) return;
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
    if (this.guideCovered) return;
    const selected = this.blocks.get(this.day);
    if (!opening && selected && this.calendarZone === localeContext().timeZone && !sameGuideClockDay(selected, now)) this.clockWork.request();
    else this.projectClock();
  };

  private projectClock(): void {
    if (!this.active || this.disposed || this.guideCovered) return;
    const measure = navigationTiming('guide clock projection');
    this.now = this.timing.now();
    this.updateCalendar(this.now);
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
        const pendingToday = this.pendingDay && this.pendingDay.start <= this.now;
        this.lastDay = Math.max(this.day, ...advanced.keys(), pendingToday ? 0 : this.day);
        this.firstDay = Math.min(this.day, this.firstDay);
        if (!advanced.has(this.day) || pendingToday && !advanced.has(0)) this.scheduleFetch();
      }
      const selected = this.blocks.get(this.day);
      this.guide = retained && selected
        ? timelineClock(retained, selected, this.blocks.get(0), this.now)
        : timeline(this.blocks, this.day, this.pendingDay, this.precedingDay, this.nativeTravelCalendar());
    } else if (this.blocks.size) {
      this.blocks.clear();
      this.guide = null;
      this.touchLanding = undefined;
      this.load = 'loading';
      this.day = this.firstDay = this.lastDay = 0;
      this.clockUntil = 0;
      this.guideRange = undefined;
      this.guideLookahead = undefined;
      // The clock has left every retained day (for example after a long sleep).
      if (!this.pendingRead) this.scheduleFetch();
    }
    if (this.reserveLiveDay()) {
      this.rebuildTimeline();
      this.scheduleFetch();
    }
    this.prefetchClock();
    const viewport = this.tvViewport;
    if (viewport) this.requestTvRunway(viewport.rows, viewport.at, viewport.backward);
    this.emit();
    measure?.();
  }

  private refreshLineup(now: number): void {
    this.lastLineupCheck = now;
    void refreshGuideLineup(this.options.source, this.options.scope, () => this.timing.now(), this.scheduleRequest,
      this.options.nativeTvGuide ? this.beforeTvLineupPage : undefined).then(changed => {
      if (!changed || this.disposed) return;
      this.invalidateReads();
      // Keep the painted guide mounted until the new lineup has a listings
      // model. Old read completions are already fenced by the new epoch.
      this.blocks.clear();
      this.fetch();
    }, () => { if (!this.disposed) this.armRetry(); });
  }

  private invalidateReads(): void {
    this.releaseTvTimeHold();
    this.cancelRunway();
    this.runway = undefined;
    this.horizontalGuideRows = undefined;
    this.guideMovingRight = false;
    this.readEpoch++;
    this.tvRunwayQueued = undefined;
    this.tvRunwayModels = [];
    this.tvRunwayPartial = undefined;
    this.tvViewport = undefined;
    this.tvVerticalPage = undefined;
    this.openingLineupReady = false;
    this.lineupEpoch++;
    this.openingTuneOrder = undefined;
    this.completed.clear();
    this.viewportCompleted.clear();
    this.refusedDays.clear();
  }

  private updateCalendar(now: number): void {
    const zone = localeContext().timeZone;
    const today = calendarDay(now, zone);
    if (today === this.calendar && zone === this.calendarZone) return;
    if (this.calendarZone !== undefined && zone !== this.calendarZone) {
      this.blocks.clear();
      this.guide = null;
      this.touchLanding = undefined;
      this.load = 'loading';
      this.firstDay = this.lastDay = this.day;
      this.guideRange = undefined;
      this.guideLookahead = undefined;
      this.pendingDay = undefined;
      this.scheduleFetch(0);
    }
    this.calendarZone = zone;
    this.calendar = today;
    this.invalidateReads();
    this.todayBounds = undefined;
    this.precedingDay = undefined;
    // Keep reserved geometry across midnight while its listings are outstanding.
    if (this.pendingDay && (now < this.pendingDay.start || now >= this.pendingDay.end)) this.pendingDay = undefined;
    this.prefetchedClock.clear();
    this.clockUntil = 0;
  }

  private measuredGuideSpan: number | undefined;

  setGuideSpan(minutes: number): void {
    if (this.measuredGuideSpan === minutes) return;
    this.measuredGuideSpan = minutes;
    this.updateLiveWidth();
  }

  private get liveWindow(): number {
    return (this.measuredGuideSpan ?? guideVisibleMinutes(this.guideViewState.zoom, this.guideWidth)) + GUIDE_TIME_RESERVE;
  }

  /** Reserve calendar geometry before the adjacent listings arrive. */
  private reserveLiveDay(): boolean {
    const bounds = this.todayBounds;
    if (!bounds || !this.surfaces.has('guide') || this.day !== 0) return false;
    let changed = false;
    if (bounds.previousStart !== undefined && this.now >= bounds.start && this.now < bounds.start + 30 * MINUTE &&
      !this.precedingDay && !this.blocks.has(-1)) {
      this.precedingDay = pendingGuideDay({ end: bounds.previousStart, nextEnd: bounds.start });
      this.firstDay = Math.min(this.firstDay, -1);
      changed = true;
    }
    if (this.pendingDay?.start !== bounds.end && this.now + this.liveWindow * MINUTE >= bounds.end) {
      this.lastDay = Math.max(this.lastDay, 1);
      this.pendingDay = pendingGuideDay(bounds);
      changed = true;
    }
    return changed;
  }

  private nativeTravelCalendar(): GuideCalendarBlock[] | undefined {
    if (!this.options.nativeGuideTime || !this.surfaces.has('guide')) return;
    const first = Math.min(this.firstDay, 0);
    const locale = localeContext();
    const known = this.nativeCalendar;
    if (known?.day === this.calendar && known.first === first && known.locale === locale) return known.blocks;
    const days = guideCalendarDays(this.now, first, DAYS, locale);
    const blocks = days.slice(0, -1).map((day, index) => ({
      offset: day.offset,
      ...pendingGuideDay({ end: day.at, nextEnd: days[index + 1]!.at }),
    }));
    this.nativeCalendar = { day: this.calendar, first, locale, blocks };
    return blocks;
  }

  private rebuildTimeline(): void {
    if (!this.blocks.size) return;
    const before = this.guide;
    const next = timeline(this.blocks, this.day, this.pendingDay, this.precedingDay, this.nativeTravelCalendar());
    if (before && before.tuneOrder !== next.tuneOrder) {
      const old = guideClockRows(before), rows = guideClockRows(next);
      const playing = this.tile.target;
      if (playing && guideRowIndex(old, playing) >= 0 && guideRowIndex(rows, playing) < 0) {
        this.previousTuningRows = guideRowsBasis(old)?.base ?? old;
        this.preserveRemovedPreview = this.updateWork !== undefined;
      }
    }
    this.guide = next;
  }

  private yieldRows = (): Promise<void> => this.tvTimeHold?.done ??
    new Promise(resolve => this.timing.set(resolve, 0));

  /** Bound adapter calls as well as day reads. One day read can span several three-hour windows. */
  private scheduleRequest = <T>(request: () => Promise<T>, priority = false): Promise<T> => new Promise((resolve, reject) => {
    const run = () => {
      if (this.disposed) {
        reject(new VelaError({ class: 'transient', code: 'guide_closed', message: 'Guide closed', retry: { allowed: false } }, 499));
        return;
      }
      this.transportReads++;
      request().then(resolve, reject).finally(() => {
        this.transportReads--;
        (this.landingTransportQueue.shift() ?? this.transportQueue.shift())?.();
        this.scheduleGuideUpdate();
      });
    };
    if (this.transportReads < 2) run();
    else if (priority) this.landingTransportQueue.push(run);
    else this.transportQueue.push(run);
  });

  private viewportDuringLineup(): boolean {
    return this.surfaces.has('guide') && (!!this.updateWork || guideLineupReading(this.options.scope));
  }

  /** Read the newest viewport when a slot frees up. One read per day can land independently. */
  private fetch(foreground = false): void {
    if (this.disposed || !this.now || !this.active ||
        this.guideCovered && (!this.channelListOpen || this.guide && !this.updateWork && this.updateDueAt === undefined)) return;
    if (this.backoff.remaining(this.timing.now())) { this.armRetry(); return; }
    const readingGuide = this.surfaces.has('guide');
    const landing = readingGuide ? this.touchLanding : undefined;
    const viewportIds = landing?.ids ?? (this.visibleRows?.length ? this.visibleRows : this.guideIds);
    const viewportLineup = foreground ? guideViewportLineup(this.options.scope, viewportIds) : undefined;
    if (foreground && !viewportLineup) return;
    if (!foreground && readingGuide && (landing || this.viewportDuringLineup())) this.fetch(true);
    if (!foreground && this.tvTimeHold) { this.fetchQueued = true; return; }
    // A pending event leaves ordinary viewport reads alone until its deadline.
    // A viewport or retry wakeup at that deadline can start the same update.
    if (!foreground && !this.updateWork && !this.guideMoving && guideUpdatePending(this.options.scope)) this.scheduleGuideUpdate();
    if (!foreground && !this.updateWork && !this.guideMoving && this.updateDueAt !== undefined && this.timing.now() >= this.updateDueAt) {
      // A due refresh waits for the ordinary readers. The foreground has
      // already been dispatched from known channels, without waiting here.
      if (this.dayReads.size || this.transportReads) return;
      this.timing.clear(this.updateTimer);
      this.updateTimer = undefined;
      this.updateDueAt = undefined;
      const read = beginGuideUpdate(this.options.scope);
      if (read && !this.guideUpdateTouchesScreen(read.update)) {
        read.finish(true);
        this.scheduleGuideUpdate();
      } else if (read) {
        this.updateWork = { read, failed: false, retryAt: 0 };
        this.readEpoch++;
        if (read.update.channels !== undefined) this.lastLineupCheck = this.timing.now();
        this.cancelRunway();
        this.tvRunwayQueued = undefined;
        this.tvRunwayModels = [];
        this.tvRunwayPartial = undefined;
        this.runway = undefined;
        this.horizontalGuideRows = undefined;
        this.completed.clear();
        this.viewportCompleted.clear();
        this.refusedDays.clear();
      }
    }
    const update = foreground ? undefined : this.updateWork;
    if (!foreground) this.fetchQueued = false;
    const epoch = this.readEpoch;
    const read = foreground ? undefined : this.pendingRead;
    const visit = this.guideVisit;
    const budget = this.options.rowBudgetMs;
    const rowWindow = foreground ? '' : this.guideIdsKey;
    const reportedWindow = this.guideRange;
    const cancelled = () => this.disposed || this.readEpoch !== epoch || (readingGuide && (visit !== this.guideVisit ||
      foreground && (landing ? landing !== this.touchLanding && landing.revision !== this.publishedTouchLanding
        : viewportIds !== (this.visibleRows?.length ? this.visibleRows : this.guideIds)) ||
      !update && (foreground || budget !== undefined) && !this.windowStillNeeded(rowWindow, reportedWindow)));
    const channels = this.channels();
    const retained = [this.tile.target, this.options.memory.get(this.rememberKey) ?? '', this.homeZap.target, this.watchZap.target, ...this.retainedIds];
    for (const id of [this.homeZap.target, this.watchZap.target]) {
      const at = guideRowIndex(channels, id);
      if (at >= 0) retained.push(channels[(at + channels.length - 1) % channels.length]!.id, channels[(at + 1) % channels.length]!.id);
    }
    const landingWork = foreground ? landing : undefined;
    const landingRevision = this.touchLandingRevision;
    const base = foreground ? viewportIds : readingGuide && this.guideIds.length ? this.guideIds : channels.slice(0, 48).map(c => c.id);
    const ids = foreground ? base : [...new Set([...base, ...retained].filter(Boolean))].sort();
    const travelDays = readingGuide && this.options.nativeGuideTime && reportedWindow && this.guide?.dayStarts
      ? guideViewportDays(this.guide, reportedWindow) : undefined;
    const days = travelDays?.length ? [...travelDays] : [this.day];
    if (travelDays?.length) {
      const selected = this.blocks.get(this.day);
      if (!days.includes(this.day) && (!selected || selected.partialLineup && this.openingLineupReady || update)) days.push(this.day);
    } else {
      for (let offset = this.firstDay; offset <= this.lastDay; offset++) {
        if (offset === this.day || offset < this.firstArchiveDay && (offset !== -1 || !this.precedingDay)) continue;
        const block = this.blocks.get(offset);
        const start = guideDayOffset(this.guide, offset);
        if (!block || this.guideRange && start < this.guideRange.to && start + block.minutes > this.guideRange.from ||
            offset === 1 && this.pendingDay) days.push(offset);
      }
    }
    const viewportDay = travelDays?.[0] ?? this.day;
    const landingRead = () => {
      if (!landingWork || this.touchLanding !== landingWork) return;
      this.touchLanding = undefined;
      this.scheduleFetch(0);
    };
    const view = this.guideViewState;
    const lineupViewport = update?.read.update.channels === undefined ? undefined : () => ({
      ...(this.updateViewport ?? {
        rows: channels,
        first: Math.max(0, guideRowIndex(channels, this.updateViewportAnchor?.channel ?? '')),
        count: this.updateViewportAnchor?.count ?? 32,
      }),
      keep: view.tab || view.filter === 'favourites' || view.filter.startsWith('group:')
        ? (channel: Channel) => (!view.tab || !!channel.guides?.some(guide => guide.id === view.tab)) &&
          (view.filter === 'favourites' ? !!channel.favorite : !view.filter.startsWith('group:') || channel.group === view.filter.slice(6))
        : undefined,
    });
    const openingChannel = this.homeZap.target || this.tile.target || this.options.memory.get(this.rememberKey) || '';
    // A moving native viewport can read programmes for its already-known
    // channels before the rest of the lineup finishes paging.
    const useOpeningRows = (this.options.nativeTvGuide || this.options.nativeGuideTime) && !this.openingLineupReady;
    const opening = !foreground && readingGuide && (!this.guide || this.guide.partialLineup && (useOpeningRows || !this.blocks.has(this.day))) &&
      view.filter === 'all' && !view.tab
      ? useOpeningRows && this.guide?.partialLineup ? base
        : openingChannel ? [openingChannel] : []
      : undefined;
    const lineupEpoch = this.lineupEpoch;
    const onLineupReady = opening && useOpeningRows ? () => {
      // The rows this read was for may be off screen, or the guide behind a channel, by the time the whole
      // lineup is here. It is the same lineup all the same, and nothing asks for it a second time.
      if (this.disposed || this.lineupEpoch !== lineupEpoch || this.openingLineupReady) return;
      this.openingLineupReady = true;
      this.fetchQueued = true;
      this.scheduleFetch(0);
    } : undefined;
    const openingRows = !foreground && readingGuide && !this.guide ? this.rememberedOpening(openingChannel) : undefined;
    const previousGuide = this.guide;
    const lookahead = this.guideLookahead;
    const projectRequestedChannels = readingGuide && (this.guideIds.length > 0 || foreground);
    const slots = foreground ? this.viewportReads : this.dayReads;

    for (const offset of days) {
      if (foreground && !(travelDays?.length ? travelDays.includes(offset) : offset === viewportDay)) continue;
      if (this.refusedDays.has(offset)) continue;
      const block = this.blocks.get(offset);
      const pending = this.pendingDay;
      const reserved = pending && offset === (this.now < pending.start ? 1 : 0) ? pending : undefined;
      const preceding = offset === -1 ? this.precedingDay : undefined;
      const pendingBounds = reserved ?? preceding;
      const starts = this.options.nativeGuideTime ? this.guide?.dayStarts : undefined;
      const calendarMinutes = starts?.[offset] !== undefined
        ? (starts[offset + 1] ?? this.guide!.minutes) - starts[offset] : undefined;
      const minutes = block?.minutes ?? (pendingBounds ? (pendingBounds.end - pendingBounds.start) / MINUTE : calendarMinutes ?? 1440);
      const reported = readingGuide ? this.guideRange : undefined;
      const dayStart = reported && (!reserved || this.guide?.dayStarts?.[offset] !== undefined)
        ? guideDayOffset(this.guide, offset) : undefined;
      const liveEnd = reserved ? Math.min(minutes, Math.max(180, Math.ceil(((this.now - reserved.start) / MINUTE + this.liveWindow) / 180) * 180)) : 0;
      const range = dayStart !== undefined && reported ? timeWindow(reported.from, reported.to, dayStart, minutes)
        : reserved ? { from: 0, to: liveEnd } : preceding ? { from: minutes - 30, to: minutes } : { from: -1, to: 0 };
      if (reserved && range.from === 0) range.to = Math.max(range.to, liveEnd);
      const initialLineup = !foreground && readingGuide && (!base.length || this.guide?.partialLineup === true && this.openingLineupReady);
      const key = JSON.stringify([ids, range.from, Math.ceil(range.to / 180), this.clockUntil, projectRequestedChannels, opening, initialLineup]);
      const done = foreground ? undefined : this.completed.get(offset);
      const revalidate = read && done?.read !== read ? read : undefined;
      const available = block && (foreground || !block.partialLineup || opening && useOpeningRows) &&
        (!block.retryAt || this.timing.now() < block.retryAt);
      const painted = this.viewportCompleted.get(offset);
      if (foreground && available && painted?.model === block && painted.key === key) { landingRead(); continue; }
      if (!revalidate && available && done?.key === key) {
        if (offset === viewportDay) { landingRead(); this.advanceLookahead(lookahead, previousGuide); }
        continue;
      }
      if (!update && !revalidate && available && range.from >= 0 && (block.currentUntil ?? 0) >= this.clockUntil
        && !guideListingsStale(this.options.scope, (block.startsAt ?? 0) + range.from * MINUTE, (block.startsAt ?? 0) + range.to * MINUTE, ids)
        && coversRange(block.loadedRanges ?? [], range.from, range.to) && this.hasGuideListings(block, ids)) {
        if (offset === viewportDay) { landingRead(); this.advanceLookahead(lookahead, previousGuide); }
        continue;
      }
      const slot = `${landingWork ? 'landing' : foreground ? 'viewport' : readingGuide ? 'guide' : 'live'}:${offset}`;
      if (slots.size >= 2 || slots.has(slot)) { this.fetchQueued = true; continue; }
      slots.add(slot);
      const started = this.timing.now();
      const calendar = this.calendar;
      const zone = this.calendarZone;
      const onDayBounds = !foreground && offset === 0 ? (start: number, end: number, nextEnd: number, previousStart: number) => {
        this.todayBounds = { start, end, nextEnd, previousStart };
        if (this.reserveLiveDay()) {
          // Let the selected day's read acquire the lineup first.
          this.rebuildTimeline();
          this.scheduleFetch(0);
        }
      } : undefined;
      const onOpeningLineup = opening && offset === this.day && !this.guide ? (order: readonly string[]) => {
        if (this.disposed || epoch !== this.readEpoch || this.guide || offset !== this.day ||
          !this.surfaces.get('guide')?.previews) return;
        // Use only channels verified by the same opening lineup as the grid.
        // The server can establish the preview while listings are still loading.
        this.openingTuneOrder = order;
        this.updateTile();
      } : undefined;
      const apply = (model: GuideModel, complete = true) => {
        if (!foreground && readingGuide && !update && landingRevision < this.publishedTouchLanding) {
          this.fetchQueued = true;
          return;
        }
        if (foreground && (model.partialLineup && this.blocks.get(offset)?.partialLineup === false ||
            !model.partialLineup && viewportLineup !== guideViewportLineup(this.options.scope, viewportIds))) return;
        if (cancelled() || (!readingGuide && this.surfaces.has('guide') && this.guide)) return;
        const now = this.timing.now();
        if (zone !== localeContext().timeZone || calendar !== calendarDay(now, localeContext().timeZone)) {
          if (this.active) { this.projectClock(); this.fetchQueued = true; }
          return;
        }
        const measure = navigationTiming('guide listings applied', true);
        this.now = Math.max(this.now, Math.floor(now / MINUTE) * MINUTE);
        const current = advanceGuideClock(model, this.now);
        this.blocks.set(current.day, current);
        if (landingWork) this.publishedTouchLanding = landingWork.revision;
        if (current.day === 0 && current.startsAt === this.pendingDay?.start) this.pendingDay = undefined;
        if (!complete) {
          if (!this.blocks.has(this.day)) return;
          this.rebuildTimeline();
          this.load = 'ready';
          this.updateTile();
          this.emit();
          measure?.();
          return;
        }
        this.listingLatency = Math.max(100, now - started, this.listingLatency * 0.8);
        if (foreground) this.viewportCompleted.set(offset, { key, model: current });
        else this.completed.set(offset, { key, read });
        // The first visible model must have the selected day, even if tomorrow finishes first.
        if (!this.blocks.has(this.day)) return;
        this.rebuildTimeline();
        this.load = 'ready';
        this.openingTuneOrder = undefined;
        this.syncRecordingsWindow();
        this.clockUntil = Math.max(this.clockUntil, model.currentUntil ?? 0);
        this.updateLineupInterest();
        if (!foreground && offset === this.day && this.pendingRead === read) this.pendingRead = undefined;
        this.updateTile();
        if (!model.partialLineup && offset === this.day && (revalidate || !previousGuide || previousGuide.partialLineup)) {
          this.rememberOpening(this.options.memory.get(this.rememberKey) ?? '');
        }
        if (!foreground && (model.partialLineup ? !onLineupReady || this.openingLineupReady : !base.length && guideClockRows(model).length)) {
          this.scheduleFetch();
        }
        this.armUnavailableRows();
        if (offset === viewportDay) { landingRead(); this.advanceLookahead(lookahead, previousGuide); }
        this.prefetchClock();
        this.emit();
        measure?.();
      };
      const onFirstPage = readingGuide && this.options.nativeTvGuide && useOpeningRows && offset === this.day && !this.guide ? (rows: Channel[]) => {
        if (cancelled()) return;
        const ordered = rows.filter(row => row.favorite).concat(rows.filter(row => !row.favorite));
        const channel = ordered.findIndex(row => row.id === openingChannel);
        if (openingChannel && channel < 0) return;
        const first = Math.max(0, channel - 1);
        const now = this.timing.now();
        const anchor = this.day === 0 ? now : (this.todayBounds?.start ?? this.now) + this.day * 1440 * MINUTE;
        const priority = this.requestTvRunway(tvRunwayRows(ordered, first, first + 5), anchor, false, true);
        if (!this.guide && ordered.length) {
          // Mount the guide without the cost of allocating the opening page's
          // other rows twice. Their real model follows the visible window.
          const frame = guideOpeningFrame(ordered.slice(Math.max(0, first - 12), first + 36),
            now, this.day, this.catchUpOffer.maxDays ?? 0, this.options.images);
          const calendar = this.nativeTravelCalendar();
          this.guide = calendar ? timeline(new Map([[this.day, frame]]), this.day, undefined, undefined, calendar) : frame;
          this.emit();
        }
        return priority;
      } : undefined;
      const readDay = (cached: Channel[] | undefined) => loadGuide(this.options.source, offset, this.now, this.options.scope, this.options.images, undefined, ids, range,
        { clock: () => this.timing.now(), revalidate: read, currentUntil: this.clockUntil, archive: this.catchUpOffer.archive,
          archiveDays: this.catchUpOffer.maxDays, initialLineup, viewportLineup, opening: cached ? [openingChannel] : opening, openingRows: cached,
          onOpeningLineup, onLineupReady, onFirstPage,
          beforeLineupPage: this.options.nativeTvGuide ? this.beforeTvLineupPage : undefined, projectRequestedChannels, onDayBounds, previousHalfHour: Boolean(preceding),
          separateDays: readingGuide, scheduleRequest: foreground ? request => this.scheduleRequest(request, true) : this.scheduleRequest,
          yieldRows: this.yieldRows, cancelled, lineupViewport, retain: (foreground || done || update) && !revalidate ? block : undefined,
          rowBudgetMs: budget ?? (update ? 6 : undefined),
          ...(readingGuide && budget !== undefined && !update && { visibleRows: this.visibleRows, onVisible: (model: GuideModel) => apply(model, false) }),
        });
      const cached = offset === this.day ? openingRows : undefined;
      void readDay(cached).catch(error => {
        if (!cached || !(error instanceof VelaError) || error.status !== 400) throw error;
        return readDay(undefined);
      }).then(async model => {
        if (!foreground && this.tvTimeHold) await this.tvTimeHold.done;
        while (update && this.guideRest) await this.guideRest.done;
        if (update) {
          if (!this.active || cancelled()) update.failed = true;
          if (update.read.update.listings !== undefined && model.retryAt !== undefined) {
            update.failed = true;
            update.retryAt = Math.max(update.retryAt, model.retryAt);
          }
        }
        if (!update || this.active && !update.failed) apply(model);
      }, error => {
        if (this.disposed) return;
        const now = this.timing.now();
        const retryDelay = this.backoff.remaining(now);
        if (update) {
          update.failed = true;
          if (!cancelled()) update.retryAt = Math.max(update.retryAt, now + (retryDelay || 30_000));
        }
        if (retryDelay) {
          this.timing.clear(this.viewportTimer); this.viewportTimer = undefined;
          this.timing.clear(this.unavailableTimer); this.unavailableTimer = undefined;
          this.armRetry();
        }
        if (cancelled()) return;
        if (offset === this.day) this.guideReadFailed(error, readingGuide, retryDelay);
        else if (!retryDelay) this.refusedDays.add(offset);
        }).finally(() => {
          slots.delete(slot);
          if (this.fetchQueued && this.active && !update?.failed) this.fetch();
          this.finishGuideUpdate();
          this.scheduleGuideUpdate();
        });
    }
    this.finishGuideUpdate();
  }

  private guideUpdateTouchesScreen(update: NonNullable<ReturnType<typeof beginGuideUpdate>>['update']): boolean {
    const ranges = update.listings;
    const origin = this.guide?.startsAt;
    const visible = this.guideRange;
    if (update.channels !== undefined || !ranges || origin === undefined || !visible) return true;
    const from = origin + visible.from * MINUTE, until = origin + visible.to * MINUTE;
    const nowFrom = this.now - 180 * MINUTE, nowUntil = Math.max(this.clockUntil, this.now + 180 * MINUTE);
    if (ranges.some(range => range.from < until && range.until > from || range.from < nowUntil && range.until > nowFrom)) return true;
    for (const [day, block] of this.blocks) {
      const start = block.startsAt;
      if (start !== undefined && ranges.some(range => range.from < start + block.minutes * MINUTE && range.until > start)) this.completed.delete(day);
    }
    return false;
  }

  private finishGuideUpdate(): void {
    const work = this.updateWork;
    if (!work || this.dayReads.size) return;
    this.updateWork = undefined;
    work.read.finish(!work.failed);
    if (work.failed) this.scheduleGuideUpdate(work.retryAt ? Math.max(0, work.retryAt - this.timing.now()) : undefined);
  }

  private windowStillNeeded(rows: string, previous?: GuideRange): boolean {
    if (this.guideIdsKey !== rows && rows) return false;
    const next = this.guideRange;
    return !previous || !next || (Math.floor(previous.from / 180) === Math.floor(next.from / 180)
      && Math.ceil(previous.to / 180) === Math.ceil(next.to / 180));
  }

  private advanceLookahead(lookahead: typeof this.guideLookahead, previousGuide: GuideModel | null): void {
    const guide = this.guide;
    if (!lookahead || this.guideLookahead !== lookahead || !guide) return;
    const added = prependOffset(previousGuide?.dayStarts ?? {}, guide.dayStarts ?? {}, previousGuide?.startsAt, guide.startsAt);
    const target = { from: lookahead.from + added, to: lookahead.to + added };
    const block = lookahead.blockMinutes;
    const current = this.guideRange;
    const next = block && current ? {
      from: Math.max(target.from, current.from - block),
      to: Math.min(target.to, current.to + block),
    } : target;
    this.guideLookahead = next.from === target.from && next.to === target.to ? undefined : { ...target, blockMinutes: block };
    this.setRequestedGuideRange(next.from, next.to, true);
  }

  private armUnavailableRows(): void {
    this.timing.clear(this.unavailableTimer);
    this.unavailableTimer = undefined;
    const retryAt = Math.min(...[...this.blocks.values()].map(model => model.retryAt ?? Infinity));
    if (!Number.isFinite(retryAt) || !this.active) return;
    this.unavailableTimer = this.timing.set(() => {
      this.unavailableTimer = undefined;
      this.now = this.timing.now();
      this.fetch();
    }, Math.max(1000, retryAt - this.timing.now()));
  }

  private guideReadFailed(error: unknown, readingGuide: boolean, retryDelay: number): void {
    guideFailure(error);
    console.warn('Vela could not load the guide', error);
    if (!this.guide && !readingGuide && this.surfaces.has('guide') && this.active
        && !retryDelay) {
      this.fetchQueued = true;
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
      if (this.load === 'failed') {
        this.openingTuneOrder = undefined;
        this.updateTile();
      }
    } else if (readingGuide && !retryDelay && !this.blocks.has(this.day)) this.failedDay = this.day;
    this.emit();
  }

  /** A window is extended once before the local clock reaches its retained edge. */
  private prefetchClock(): void {
    if (!this.active || this.pendingRead || this.backoff.remaining(this.timing.now())) return;
    const until = Math.max(...[...this.blocks.values()].map(block => block.currentUntil ?? 0));
    if (this.surfaces.has('guide') && this.todayBounds && until >= this.todayBounds.end) return;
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
    const inGuide = (!this.guideCovered || this.retainCoveredPreview) && (this.surfaces.get('guide')?.previews ?? 0) > 0;
    const ambient = inGuide || (this.surfaces.get('home')?.previews ?? 0) > 0;
    // A foreground touch guide can sit under a dialog in another window of the same app.
    const allowed = inGuide && this.retainCoveredPreview ? this.ambientForeground : this.ambientAllowed;
    if (!inGuide) this.openingTuneOrder = undefined;
    const opening = this.load === 'loading' ? this.openingTuneOrder : undefined;
    const ready = ambient && this.visible && (this.load === 'ready' || Boolean(opening?.length));
    this.tile.update({
      open: this.guidePictureInPictureHeld || ready && allowed,
      resting: ready && !allowed,
      order: this.guide?.tuneOrder ?? opening ?? [],
      remembered: this.options.memory.get(this.rememberKey) ?? '',
      quiet: this.quiet,
      canPreview: this.canPreview,
    });
  }

  private compose(): LiveView {
    const tile = this.tile.view();
    const dialled = this.homeZap.target;
    const rows = this.channels();
    const zapped = dialled ? guideRowById(rows, dialled) : undefined;
    const remembered = this.options.memory.get(this.rememberKey) ?? '';
    const knownRemembered = !this.guide || this.guide.partialLineup || guideRowById(rows, remembered);
    return {
      load: this.load,
      guide: this.guide,
      day: this.day,
      dayFailed: this.failedDay === this.day && !this.blocks.has(this.day),
      clock: this.now ? time(this.now) : '',
      tile,
      tunedId: dialled || tile.channelId,
      rememberedId: knownRemembered ? remembered : '',
      zapping: zapped?.number ?? '',
      watchZap: this.watchZap.target,
    };
  }

  private emit(): void {
    this.current = this.compose();
    for (const listener of this.listeners) listener();
  }
}
