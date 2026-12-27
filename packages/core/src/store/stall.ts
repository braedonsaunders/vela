// When a playback that is not moving is stalled: the policy behind core's session recovery.
// A slow start or seek (a cheap stick decoding in software, weak Wi-Fi, a server transcode spinning
// up) is not a stall while anything still moves: the position, the buffered range, the bytes
// arriving (the engine's loadProgress), its preparation stage, the server preparing media or making it
// ready. What an engine does to recover on its own is not progress: switching between waiting states
// while it reconnects or reloads, or a path switch or fallback it asks the server for (a new plan and
// new generations, not a position the viewer asked for). Nor is the server echoing the player: every
// observation the player sends gives the plan a new revision (and "buffering" makes it "recovering"),
// so only what the server prepares counts, never the revision or state alone. Only quiet that
// outlasts the attempt's budget is a stall; each restart gets a longer one, and after the last the
// viewer is told (with Try again) instead of being kept in a loop. Pure: the caller owns the clock.
//
// A dropped session events stream is followed again. Before the first advance, startup evidence
// still counts. After playback has advanced, only playing forward proves the media alive: a network drop
// takes the media reads down too, and an engine reloading or refreshing its playlist behind a frozen
// picture still receives bytes. Until both the events and the picture are back, an attempt that has
// not played for its quiet budget is stalled, whatever else trickles in.

/** Per attempt (the first session, then each restart): how long nothing may move before it is a stall. */
export const QUIET_SECONDS = [10, 20, 40] as const;
/** A cold adaptive transcode may wait for several fragments and a display mode switch. */
const ADAPTIVE_TRANSCODE_START_MS = 30_000;
/**
 * However much keeps trickling in, an attempt that has not played (or reached a viewer's new
 * position) for this long is a stall too: a stream that drips forever never shows a picture.
 * Generous on purpose: a seek on an Android emulator fed at 100 kbit/s (a 2.5 Mbit/s film) took
 * 113 s to play, and a slow start that is still loading must be allowed to finish.
 */
export const PATIENCE_SECONDS = 180;
/** Playing on this far (in media seconds) proves the session healthy: its attempts start over. */
export const PLAYED_SECONDS = 60;

/** What an engine snapshot says about progress (the player API's Snapshot fields that matter). */
export interface StallSample {
  state?: string;
  position?: number;
  videoPresented?: boolean;
  audioPresented?: boolean;
  audioOnlyOutput?: boolean;
  seekTarget?: number | null;
  bufferAheadSeconds?: number | null;
  playable?: readonly { start: number; end: number }[] | null;
  throughputBps?: number | null;
  currentBitrateBps?: number | null;
  /** Grows while the engine gets somewhere loading: bytes received, packets demuxed, startup steps. */
  loadProgress?: number | null;
  receivedMediaBytes?: number | null;
  video?: { width: number; height: number } | null;
  preparation?: string | null;
  sourceGeneration?: number;
  seekGeneration?: number;
}

/** What the server's plan says: a session still preparing its media is progress on its side. */
export interface StallPlan {
  state?: string;
  revision?: number;
  sourceGeneration?: number;
  seekGeneration?: number;
  selectedPathId?: string;
  paths?: readonly { id: string; readiness?: string }[];
  fallback?: { state?: string } | null;
}

interface Marks {
  state: string;
  position: number | undefined;
  seekTarget: number | null;
  buffered: number;
  ahead: number;
  throughput: number | null;
  load: number;
  preparation: string | null;
  generations: string;
  sourceGeneration?: number;
  seekGeneration?: number;
  bitrate: number | null;
  video?: StallSample['video'];
  audioOnlyOutput?: boolean;
  mediaArrived?: boolean;
}

export interface StallWatch {
  /** 0 for the first session; each restart adds one. */
  attempt: number;
  /** The last sign of any progress (ms). */
  heard: number;
  /** The last time playback moved, or the viewer asked for a new position (ms). */
  moved: number;
  /** The engine began by loading and has yet to play forward in this attempt. */
  starting?: boolean;
  /** Paused or ended: the viewer is not waiting, so nothing is due. */
  idle: boolean;
  /** Playback has presented at the current source and seek generations. */
  presented?: boolean;
  /** When the source began opening, until its first picture. Seeks do not rearm it. */
  unpresentedSince: number | null;
  /** Last change to the media clock, including advances below the stall progress threshold. */
  tailMoved?: number;
  /** The server says the session's media is still being prepared. */
  serverPreparing: boolean;
  /** Where playback was first seen moving in this attempt, for PLAYED_SECONDS. */
  playedFrom: number | null;
  /** The last time the media was seen playing forward, or the viewer was not waiting (ms). */
  played: number;
  /** When the session's events stream dropped (ms), until the events are back and the media plays forward. */
  eventsLost: number | null;
  /** The events stream is down (it dropped and has not been connected again). */
  eventsDown: boolean;
  /** What the server last said it prepares and plays (serverMark), or null before its first plan. */
  serverMark: string | null;
  /** Session commands the engine sent on its own that the server has not answered yet. */
  engineCommands: number;
  /** The generations (`source:seek`) an engine command of its own moved the session to. */
  engineGenerations: string | null;
  /** First engine reconnect since it last presented. Repeated reconnects cannot extend it. */
  reconnectingSince?: number;
  /** A seek or resume can reopen once until playback advances steadily. Null means no steady run yet. */
  sourceRetryFrom?: number | null;
  retriedSource: boolean;
  triedRemux?: boolean;
  lastLoadAt?: number;
  /** A rendition that presented and advanced before a stall. */
  workingBitrateBps?: number;
  marks: Marks | null;
}

export type StallVerdict = 'restart' | 'give-up';

/** A new watch: a session that just started (attempt 0) or a restart's replacement. */
export function stallWatch(now: number, attempt = 0, workingBitrateBps?: number): StallWatch {
  return { attempt, heard: now, moved: now, idle: false, unpresentedSince: now, serverPreparing: false, playedFrom: null, played: now,
    eventsLost: null, eventsDown: false, serverMark: null, engineCommands: 0, engineGenerations: null,
    retriedSource: false, workingBitrateBps, marks: null };
}

const WAITING = new Set(['idle', 'loading', 'buffering', 'recovering']);
const EPSILON = 0.05;

function bufferedEnd(sample: StallSample): number {
  let end = Number.NEGATIVE_INFINITY;
  for (const range of sample.playable ?? []) if (Number.isFinite(range.end) && range.end > end) end = range.end;
  return end;
}

/** A hole this wide in front of the playhead is one it cannot play into on its own. */
const PARKED_GAP_SECONDS = 0.5;

/**
 * The playhead parked in front of media it cannot reach: outside every playable range, with one
 * starting beyond a gap ahead of it (a live start whose media begins later than its playlist says).
 * Media arriving beyond the gap is not progress for the viewer, who sees nothing.
 */
export function parkedBeforeGap(sample: Pick<StallSample, 'position' | 'playable'>): boolean {
  const position = sample.position;
  const ranges = sample.playable ?? [];
  if (position === undefined || !Number.isFinite(position) || !ranges.length) return false;
  if (ranges.some(r => position >= r.start - EPSILON && position <= r.end + EPSILON)) return false;
  return ranges.some(r => r.start > position + PARKED_GAP_SECONDS);
}

/**
 * A growing measure against its mark: the value it last counted as growth at. Growth is counted
 * from the mark, not the previous sample, so a buffer filling slowly over many snapshots still
 * counts. A measure that first appears, or falls (a new engine counting from zero), sets the mark.
 */
function measure(mark: number, value: number): { mark: number; grew: boolean } {
  if (!Number.isFinite(value)) return { mark, grew: false };
  if (!Number.isFinite(mark) || value < mark) return { mark: value, grew: false };
  return value > mark + EPSILON ? { mark: value, grew: true } : { mark, grew: false };
}

export type AudioClock = Pick<StallSample, 'sourceGeneration' | 'seekGeneration'> & { position: number };

/** Audio presents once its playing clock advances on the same timeline, outside a seek. */
export function audioClockProgress(previous: AudioClock | undefined, sample: StallSample) {
  const { position, sourceGeneration, seekGeneration } = sample;
  const clock = sample.state === 'playing' && sample.seekTarget == null && position !== undefined && Number.isFinite(position)
    ? { position, sourceGeneration, seekGeneration } : undefined;
  const advanced = !!clock && !!previous && previous.sourceGeneration === sourceGeneration &&
    previous.seekGeneration === seekGeneration && clock.position > previous.position;
  return { clock, advanced };
}

/** Explicit evidence from either active output, with undefined reserved for legacy reports. */
export function mediaPresented(sample: StallSample): boolean | undefined {
  return sample.audioPresented === true || sample.videoPresented === true
    ? true : sample.videoPresented ?? sample.audioPresented;
}

/** Fold an engine snapshot in. */
export function heardEngine(watch: StallWatch, sample: StallSample, now: number): StallWatch {
  const state = sample.state ?? watch.marks?.state ?? 'loading';
  const last = watch.marks;
  const generations = `${sample.sourceGeneration ?? ''}:${sample.seekGeneration ?? ''}`;
  // Both buffer marks belong to one source and seek. Keep them across missing samples
  // within that generation. After an unknown start, the first positive buffer buys
  // one waiting interval. Engine recovery must show growth beyond its first reading.
  const baseline = generations === last?.generations ? last : undefined;
  const buffered = measure(baseline?.buffered ?? -Infinity, bufferedEnd(sample));
  const ahead = measure(baseline?.ahead ?? -Infinity, sample.bufferAheadSeconds ?? -Infinity);
  const firstBuffer = baseline && generations !== watch.engineGenerations
    && !Number.isFinite(baseline.ahead) && !Number.isFinite(baseline.buffered)
    && ahead.mark > 0;
  const load = measure(last?.load ?? Number.NEGATIVE_INFINITY, sample.loadProgress ?? Number.NEGATIVE_INFINITY);
  const rate = sample.currentBitrateBps;
  const bytes = sample.receivedMediaBytes ?? 0;
  const loadProgress = sample.loadProgress ?? 0;
  const throughput = sample.throughputBps ?? 0;
  const marks: Marks = {
    state,
    position: sample.position ?? (generations === last?.generations && last.seekTarget === null ? last.position : undefined),
    seekTarget: sample.seekTarget ?? null,
    buffered: buffered.mark,
    ahead: ahead.mark,
    throughput: sample.throughputBps ?? null,
    load: load.mark,
    preparation: sample.preparation ?? null,
    generations,
    sourceGeneration: sample.sourceGeneration ?? last?.sourceGeneration,
    seekGeneration: sample.seekGeneration,
    bitrate: typeof rate === 'number' && Number.isSafeInteger(rate) && rate > 0 ? rate : null,
    video: sample.video ?? baseline?.video,
    audioOnlyOutput: sample.audioOnlyOutput ?? baseline?.audioOnlyOutput,
    // Some hosts report their byte counter as loadProgress. Require a substantial
    // count there so a handful of startup steps alone cannot prove media delivery.
    mediaArrived: baseline?.mediaArrived || (Number.isFinite(bytes) && bytes > 0) ||
      (Number.isFinite(loadProgress) && loadProgress >= 64 * 1024) || (Number.isFinite(throughput) && throughput > 0),
  };
  const newSeek = marks.seekTarget !== null && marks.seekTarget !== last?.seekTarget;
  const engineSwitch = !!last && marks.generations !== last.generations && marks.generations === watch.engineGenerations;
  const newSource = !!last && marks.sourceGeneration !== last.sourceGeneration && !engineSwitch;
  const next: StallWatch = {
    ...watch, idle: false, marks, starting: watch.starting ?? WAITING.has(state),
    presented: marks.seekTarget === null && (mediaPresented(sample) ?? (state === 'playing' ||
      (!watch.idle && marks.generations === last?.generations && watch.presented === true))),
    unpresentedSince: sample.videoPresented === true || sample.audioOnlyOutput === true ||
      (sample.videoPresented === undefined && state === 'playing') ? null
      : newSource ? now : watch.unpresentedSince,
    tailMoved: watch.idle || marks.position !== last?.position || marks.generations !== last?.generations ||
      marks.seekTarget !== last?.seekTarget ? now : watch.tailMoved,
    sourceRetryFrom: newSeek || last?.state === 'paused' ? null : watch.sourceRetryFrom,
    retriedSource: newSeek ? false : watch.retriedSource,
    triedRemux: newSeek ? false : watch.triedRemux,
    lastLoadAt: load.grew || (load.mark > 0 && !Number.isFinite(last?.load)) ? now : watch.lastLoadAt,
    workingBitrateBps: last?.sourceGeneration !== undefined && marks.sourceGeneration !== last.sourceGeneration
      ? undefined : watch.workingBitrateBps,
    reconnectingSince: state === 'recovering' ? watch.reconnectingSince ?? now : watch.reconnectingSince,
  };
  if (state === 'paused' || state === 'ended' || state === 'failed') {
    return { ...next, idle: true, sourceRetryFrom: undefined, retriedSource: false, reconnectingSince: undefined,
      heard: now, moved: now, played: now, playedFrom: null };
  }
  // Coming back from a pause, or a first sample: the clocks start now.
  if (watch.idle || !last) return { ...next, heard: now, moved: now, played: now };
  const positionChanged = marks.position !== undefined && last.position !== undefined && Math.abs(marks.position - last.position) > EPSILON;
  // The engine's own path switch or fallback moves the generations, and its new source may start a
  // moment off the old position: neither is a position the viewer asked for, nor progress.
  if (engineSwitch) return { ...next, playedFrom: null };
  const newIntent = marks.generations !== last.generations || newSeek;
  // The engine can report buffering while a presented picture advances. A seek
  // or a generation change may move the clock without playing any media.
  const presented = mediaPresented(sample);
  const playingState = state === 'playing' || (state === 'buffering' && presented === true);
  const advanced = !newIntent && marks.seekTarget === null && last.seekTarget === null
    && playingState && positionChanged && marks.position! > last.position!;
  if (advanced && next.starting) {
    next.starting = false;
    next.played = now;
    if (!watch.eventsDown) next.eventsLost = null;
  }
  const playing = advanced && presented !== false
    && (last.state === 'playing' || (last.state === 'buffering' && presented === true));
  if (playing) {
    const elapsed = (now - watch.moved) / 1000;
    // A clock jump can be reported without a new generation. Allow playback-rate and sampling
    // headroom, but require a series of advancing samples before forgiving a restart.
    const continuous = elapsed < QUIET_SECONDS[0]
      && marks.position! - last.position! <= 2 + 4 * elapsed;
    // A seek can land and briefly present before starving. A short burst of playback still
    // belongs to that seek or resume, even after the engine clears its seek target.
    const retryFrom = next.sourceRetryFrom === undefined ? undefined
      : continuous ? next.sourceRetryFrom ?? last.position! : null;
    if (continuous && state === 'playing' && last.state === 'playing' && marks.bitrate !== null && marks.bitrate === last.bitrate) {
      next.workingBitrateBps = marks.bitrate;
    }
    return { ...next, ...restartBudgetAfterProgress(watch, last.position!, marks.position!, continuous), heard: now, moved: now, played: now, reconnectingSince: undefined,
      sourceRetryFrom: retryFrom != null && marks.position! - retryFrom >= QUIET_SECONDS[0] ? undefined : retryFrom,
      eventsLost: watch.eventsDown ? watch.eventsLost : null };
  }
  if (next.sourceRetryFrom !== undefined && (state !== 'playing' || newIntent || positionChanged)) next.sourceRetryFrom = null;
  if (positionChanged || newIntent) return { ...next, heard: now, moved: now, playedFrom: null };
  // An engine that says it is waiting is believed while its buffer grows, bytes keep arriving or
  // it moves through its preparation, unless its playhead is parked in front of a gap that all of
  // that lands beyond. One that says it is playing must move its position.
  // Some engines report playing before the first advance. Real load growth
  // is still startup progress until the clock actually moves.
  const startupRead = next.starting && state === 'playing' && load.grew;
  // A pending seek can expose the requested clock with ranges from the old cursor. Bytes
  // arriving during that seek count even when those ranges appear to be beyond a hole.
  const waiting = WAITING.has(state) || marks.seekTarget !== null;
  const loading = !parkedBeforeGap(sample) && (startupRead || (waiting && (
    firstBuffer || buffered.grew || ahead.grew || load.grew ||
    (marks.throughput !== null && marks.throughput > 0 && marks.throughput !== last.throughput) ||
    marks.preparation !== last.preparation)));
  const seekRead = marks.seekTarget !== null && load.grew;
  // A move between playing and waiting is news; one between waiting states (an engine reconnecting,
  // reloading or re-preparing its source over and over) is not.
  const changedState = state !== last.state && !(WAITING.has(state) && WAITING.has(last.state));
  if (loading || seekRead || changedState) return { ...next, heard: now, playedFrom: null };
  if (marks.seekTarget !== null) return { ...next, playedFrom: null };
  return next;
}

/** Forgive earlier restarts once this replacement has played a sustained stretch. */
function restartBudgetAfterProgress(watch: StallWatch, previous: number, position: number, continuous: boolean): Pick<StallWatch, 'attempt' | 'playedFrom'> {
  if (!watch.attempt || !continuous) {
    return { attempt: watch.attempt, playedFrom: null };
  }
  const playedFrom = watch.playedFrom ?? previous;
  if (position - playedFrom >= PLAYED_SECONDS) return { attempt: 0, playedFrom: null };
  return { attempt: watch.attempt, playedFrom };
}

/** The session's events stream dropped: from now on only playing forward shows the media alive. */
export function eventsLost(watch: StallWatch, now: number): StallWatch {
  return { ...watch, eventsDown: true, eventsLost: watch.eventsLost ?? now };
}

/** The events stream is connected again; the drop is over once the media plays forward too. */
export function eventsBack(watch: StallWatch): StallWatch {
  return { ...watch, eventsDown: false };
}

/** A recent advancing clock and playable media on the current delivery are evidence that the
 * engine can outlast a control connection failure. A stale buffer from a seek cannot prove this. */
export function bufferedPlaybackContinues(watch: StallWatch | undefined, now: number): boolean {
  const marks = watch?.marks;
  return !!watch && !!marks && !watch.starting && marks.state === 'playing' &&
    marks.seekTarget === null && marks.ahead > EPSILON && now - watch.played < QUIET_SECONDS[0] * 1000;
}

/** The engine is sending a session command of its own (a recovery path switch, a fallback it
 * prepares): until the server answers, a changed plan is that command's doing, not progress. */
export function engineCommandSent(watch: StallWatch): StallWatch {
  return { ...watch, engineCommands: watch.engineCommands + 1 };
}

/** The server answered the engine's own command (`plan` is null when it refused): its plan and
 * generations are the engine's move, neither progress nor a position the viewer asked for. */
export function engineCommandAnswered(watch: StallWatch, plan: StallPlan | null): StallWatch {
  const engineCommands = Math.max(0, watch.engineCommands - 1);
  if (!plan) return { ...watch, engineCommands };
  return { ...watch, engineCommands, serverMark: serverMark(plan), engineGenerations: `${plan.sourceGeneration ?? ''}:${plan.seekGeneration ?? ''}` };
}

/** What the server prepares and plays: the selected path, each path's readiness, the fallback. Not
 * the revision, state or position, which follow the player's own observations. */
function serverMark(plan: StallPlan): string {
  return JSON.stringify([plan.selectedPathId ?? '', (plan.paths ?? []).map(path => `${path.id}=${path.readiness ?? ''}`), plan.fallback?.state ?? '']);
}

/** Fold the server's plan in: a change in what it prepares, or media it says it is still preparing. */
export function heardServer(watch: StallWatch, plan: StallPlan, now: number): StallWatch {
  const path = plan.paths?.find(p => p.id === plan.selectedPathId);
  const serverPreparing = path?.readiness === 'preparing' || plan.fallback?.state === 'preparing';
  const mark = serverMark(plan);
  // News only when what it prepares changed, and not by the engine's own command.
  const changed = watch.serverMark !== null && mark !== watch.serverMark && watch.engineCommands === 0;
  return { ...watch, serverPreparing, serverMark: mark, heard: changed || serverPreparing ? now : watch.heard };
}

/** When the current attempt is stalled (ms), or null while nothing is due (paused, ended). */
export function stallDeadline(watch: StallWatch, live = false, adaptiveTranscode = false): number | null {
  if (watch.idle) return null;
  const quiet = QUIET_SECONDS[Math.min(watch.attempt, QUIET_SECONDS.length - 1)]! * 1000;
  const patience = watch.moved + PATIENCE_SECONDS * 1000;
  // While the server says it is preparing, only patience bounds the wait.
  // An engine handling a read failure can spend up to 60 seconds on backoff.
  // Leave one quiet period for the last open while retaining the patience bound.
  const reconnectDeadline = watch.reconnectingSince === undefined ? -Infinity : watch.reconnectingSince + 60_000 + quiet;
  const openingDeadline = adaptiveTranscode && watch.unpresentedSince !== null
    ? watch.unpresentedSince + ADAPTIVE_TRANSCODE_START_MS : -Infinity;
  const deadline = watch.serverPreparing ? patience : Math.min(Math.max(watch.heard + quiet, reconnectDeadline, openingDeadline), patience);
  // A first frame has no playing clock yet. The startup deadline already
  // bounds quiet and preparation, even when the separate event stream is down.
  if (watch.starting || watch.eventsLost === null) return deadline;
  // A live session whose events are reachable again may still serve frozen media.
  // Give the session watchdog its usual deadline to replace that session.
  const eventDeadline = live && !watch.eventsDown ? watch.played + quiet : Math.max(watch.played + quiet, reconnectDeadline);
  return Math.min(deadline, eventDeadline);
}

/** An overrunning clock or a stationary playhead at the end of a finite title can finish before recovery. */
export function tailDeadline(watch: StallWatch, duration: number | undefined): number | null {
  const { marks } = watch;
  const position = marks?.position;
  if (watch.idle || !watch.presented || !marks || marks.seekTarget !== null ||
      (marks.state !== 'playing' && marks.state !== 'buffering') ||
      duration === undefined || !Number.isFinite(duration) || duration <= 0 ||
      position === undefined || !Number.isFinite(position)) return null;
  // Some engines keep advancing their clock after their last frame. Once past the title's
  // duration by more than a second, completion is due immediately.
  if (position > duration + 1) return 0;
  if (position < Math.max(duration / 2, duration - 2)) return null;
  return (watch.tailMoved ?? watch.moved) + 3_000;
}

/** At the deadline (or after a failure the engine could not ride out): restart, or tell the viewer. */
export function stallVerdict(watch: Pick<StallWatch, 'attempt'>): StallVerdict {
  return watch.attempt + 1 < QUIET_SECONDS.length ? 'restart' : 'give-up';
}

/** One in-place reopen for a stalled seek or resume, within the current session attempt. */
export function retryStalledSource(watch: StallWatch, now: number): StallWatch | undefined {
  if (watch.idle || watch.sourceRetryFrom === undefined || watch.retriedSource || watch.eventsLost !== null ||
      now >= watch.moved + PATIENCE_SECONDS * 1000 || now < (stallDeadline(watch) ?? Infinity)) return undefined;
  return { ...watch, heard: now, retriedSource: true };
}

export function stallReason(watch: StallWatch, now: number): string {
  const ago = (when: number) => `${Math.round((now - when) / 1000)}s`;
  const load = watch.marks?.load;
  return [
    'stalled', `progress quiet=${ago(watch.heard)}`, `position quiet=${ago(watch.moved)}`,
    `state=${watch.marks?.state ?? 'unknown'}`, `position=${watch.marks?.position ?? 'unknown'}`,
    `seekTarget=${watch.marks?.seekTarget ?? 'none'}`, `loadProgress=${load !== undefined && Number.isFinite(load) ? load : 'unknown'}`,
    `last load growth=${watch.lastLoadAt === undefined ? 'unknown' : ago(watch.lastLoadAt) + ' ago'}`,
    `source retried=${watch.retriedSource}`, `events lost=${watch.eventsLost === null ? 'no' : ago(watch.eventsLost) + ' ago'}`,
    `server preparing=${watch.serverPreparing}`,
  ].join(', ');
}
