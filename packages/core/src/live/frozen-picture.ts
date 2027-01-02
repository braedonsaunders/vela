import type { PlaybackPlan } from '../wire';

// The host reports what it sees. Only media presentation moves the clock here.
const STILL_MS = 6_000;
const HEALTHY_SECONDS = 10;
const CONTINUOUS_MS = 2500;
export const LIVE_PICTURE_REPORT_GRACE_MS = 2500;
export const LIVE_PICTURE_TRIAL_MS = 12_000;
/** A source that publishes nothing gets this long before its session is replaced: most gaps are shorter. */
export const LIVE_DRAINED_MS = 30_000;
const STEADY_VIDEO_MS = 5_000;
const VIDEO_STILL_MS = 10_000;
const MIN_FRAMES_PER_SECOND = 5;
const MIN_ADVANCE = 0.05;
const MAX_REWIND_SKIP = 6;
/** Long enough to look past a segment that arrives late and past the steps in which a playlist slides. */
const PACE_MS = 30_000;
const MIN_PACE = 0.3;
const HEALTHY_PACE = 0.5;
/** What a player may leave unplayed when it has run out of media: part of a segment, or of an audio frame. */
const DRAINED_SECONDS = 1;
/** A player may go on saying that it plays when there is nothing left. Its clock has then stood this long. */
const DRAINED_STILL_MS = 1000;
const MAX_SLIDE = 15;
const LIVE_LATENCY = 6;
const LOCAL_RESTS = [0, 2, 4, 8, 15, 30] as const;

type Step = 'seek' | 'reopen' | 'replace' | 'lost';
type Range = { start: number; end: number };

export interface LivePictureSample {
  state?: string;
  position?: number;
  presented?: boolean;
  frames?: number;
  timeline: string;
  session?: string;
  seeking?: boolean;
  /** Viewer intent, visibility, and explicit interruptions all suspend the clock. */
  blocked?: boolean;
  bufferAhead?: number | null;
  ranges?: readonly Range[] | null;
  /** An empty list explicitly means that the host cannot seek there yet. */
  seekable?: readonly Range[];
  edge?: number | null;
  published?: boolean;
  targetLatency?: number;
  rewound?: boolean;
  bytes?: number | null;
  sourceQuiet?: boolean;
}

export interface LivePictureAction {
  step: Step;
  position: number;
  stillSeconds: number;
  bufferedAhead: number | null;
  target?: number;
  rewound?: boolean;
}

interface LivePictureReport {
  state?: string;
  position?: number;
  videoPresented?: boolean;
  presentedFrames?: number;
  seekTarget?: number | null;
  bufferAheadSeconds?: number | null;
  playable?: readonly Range[] | null;
  liveRecoverySeekable?: readonly Range[];
  receivedMediaBytes?: number | null;
  live?: {
    edgeSeconds?: number | null;
    windowStartSeconds?: number | null;
    edgeSource?: string | null;
    canCatchUp: boolean;
    delivery: string;
  } | null;
}

export function livePictureDiagnostic({ step, position, stillSeconds, bufferedAhead }: LivePictureAction): string {
  return `Live picture ${step}, position=${position.toFixed(3)}s, still=${stillSeconds.toFixed(1)}s, bufferedAhead=${bufferedAhead?.toFixed(1) ?? 'unknown'}`;
}

/** Include growing Start over playlists. Finite catch-up uses the on-demand policy. */
export function hasLivePictureRecovery(plan?: PlaybackPlan | null): boolean {
  return !!plan?.live && (!plan.catchUp || plan.live.mode === 'startOver') &&
    plan.purpose !== 'preview' && plan.media !== 'audio';
}

function validRanges(ranges?: readonly Range[] | null): Range[] {
  return (ranges ?? []).filter(({ start, end }) => Number.isFinite(start) && end > start);
}

function seekTarget(sample: LivePictureSample, position: number, ahead: number | null): number | undefined {
  const playable = validRanges(sample.ranges);
  const ranges = validRanges(sample.seekable ?? sample.ranges);
  if (sample.seekable && !ranges.length) return;
  const last = Math.max(...ranges.map(range => range.end));
  const edge = sample.edge != null && Number.isFinite(sample.edge) ? sample.edge : last;
  // Near live, leave the normal holdback. If that lands at or behind the frozen
  // clock, step forward into the media already available instead.
  const next = position + 1;
  const goal = sample.rewound ? next : Math.max(next, edge - (sample.targetLatency ?? 3));
  // In a rewind window prefer the nearest playable island before considering a
  // broader seekable window (which may include the broken point).
  const candidates = sample.rewound && playable.some(range => range.start <= position + MAX_REWIND_SKIP &&
    range.end > next + MIN_ADVANCE) ? playable : ranges;
  let target: number | undefined;
  let distance = Infinity;
  for (const { start, end } of candidates) {
    if (end - MIN_ADVANCE <= position + MIN_ADVANCE) continue;
    const moment = Math.max(start, Math.min(goal, end - MIN_ADVANCE));
    if (sample.rewound && moment - position > MAX_REWIND_SKIP) continue;
    if (Math.abs(moment - goal) < distance) {
      target = moment;
      distance = Math.abs(moment - goal);
    }
  }
  if (target !== undefined || sample.seekable) return target;
  // Everything there is has been played: a player holds such a seek inside its window, which is a step back.
  if (sample.edge != null && sample.edge <= position + MIN_ADVANCE) return;
  if (sample.rewound) return ahead != null && ahead > MIN_ADVANCE * 2 ? Math.min(next, position + ahead - MIN_ADVANCE) : next;
  return Number.isFinite(goal) ? goal : next;
}

export class FrozenLivePicture {
  private timeline?: string;
  private session?: string;
  private previous?: { position: number; at: number };
  private lastPositionAdvance = -Infinity;
  private frameSample?: { count: number; at: number };
  private frameQuietFrom?: number;
  private steadyVideoMs = 0;
  private replacementFrameAt?: number;
  /** When the replacement's present run of frames, without a pause between them, began. */
  private replacementFramesFrom?: number;
  private localRecovery = false;
  private localTries = 0;
  private localSeekAt?: number;
  private videoProven = false;
  private frameRepair = false;
  private bufferedAhead: number | null = null;
  private movedAt?: number;
  private step?: Step;
  private resume?: { position: number; rewound?: boolean };
  /** Whether the viewer was behind live when the picture last moved. A standing picture falls behind by
   * itself, which is no choice of the viewer's. */
  private rewound?: boolean;
  /** Where live was last read, and when that moved: a reader that stopped with the picture reports an old edge. */
  private live?: { edge: number; at: number; latency: number; grows: boolean };
  private actedAt?: number;
  private advanced = 0;
  private ready = false;
  private deliveryAt = -Infinity;
  private edge?: number | null;
  private bytes?: number | null;
  /** Where the present stretch of playback began, and what the viewer has seen of it. */
  private pace?: { at: number; behind?: number; edge?: number; played: number };
  private stood?: { position: number; from: number };
  /** Since when the player has shown everything the source published, or undefined while there is more. */
  drainedSince?: number;
  /** True while the ordinary watchdog should leave this stall to the ladder. */
  owned = false;
  /** The player's own word that the viewer paused. The server learns of it a moment later. */
  paused = false;
  /** When the viewer last played on from a pause. */
  private resumedAt = -Infinity;

  get repairing(): boolean { return this.step === 'seek' || this.step === 'reopen'; }
  get replacing(): boolean { return this.step === 'replace'; }
  get retrying(): boolean { return this.step === 'lost' && this.localRecovery; }

  tryReplacement(): void {
    this.suspend();
    this.step = 'replace';
    this.localRecovery = false;
    this.replacementFrameAt = undefined;
  }

  waitForRecovery(): void { this.step = 'lost'; this.localRecovery = true; }

  /** Give a returning picture time to satisfy the healthy rule before spending another session. */
  recoveringPresentation(now: number): boolean {
    if (now - this.resumedAt <= CONTINUOUS_MS) return true;
    return this.advanced > 0 && now - (this.movedAt ?? -Infinity) <= CONTINUOUS_MS &&
      (!this.frameRepair || this.steadyVideoMs >= STEADY_VIDEO_MS);
  }

  /** Whether the viewer sees movement now. A clock that runs over a still image does not count. */
  moving(now: number): boolean {
    return this.advanced > 0 && now - (this.movedAt ?? -Infinity) <= CONTINUOUS_MS && (!this.frameRepair || this.steadyVideoMs > 0);
  }

  /** Whether the picture has stood long enough to say so. One that only just started to play again has not. */
  standing(now: number): boolean {
    return !this.moving(now) && this.movedAt !== undefined && now - this.movedAt >= CONTINUOUS_MS;
  }

  /** A repair keeps a deadline even if a failed player never reports again. */
  repairDeadline(): number | undefined {
    if (!this.repairing || !this.owned || this.actedAt === undefined || this.movedAt === undefined) return;
    return Math.max(this.actedAt, this.movedAt) + STILL_MS;
  }

  expireRepair(now: number): LivePictureAction | undefined {
    const due = this.repairDeadline();
    if (due === undefined || now < due || !this.resume) return;
    return this.takeStep(this.step === 'seek' ? 'reopen' : 'replace', this.resume.position, now);
  }

  suspend(): void {
    this.previous = undefined;
    this.lastPositionAdvance = -Infinity;
    this.frameSample = undefined;
    this.frameQuietFrom = undefined;
    this.steadyVideoMs = 0;
    this.movedAt = undefined;
    this.actedAt = undefined;
    this.advanced = 0;
    this.owned = false;
    this.deliveryAt = -Infinity;
    this.edge = this.bytes = undefined;
    this.pace = undefined;
  }

  report(plan: PlaybackPlan, report: LivePictureReport, now: number,
    options: { blocked?: boolean; rewound?: boolean } = {}): LivePictureAction | undefined {
    const live = plan.live;
    if (!live || !hasLivePictureRecovery(plan)) return;
    const edge = report.live?.edgeSeconds ?? live.liveEdgeSeconds;
    const rewound = live.mode === 'startOver' || !!live.timeshift && (options.rewound ?? (report.live?.canCatchUp === true ||
      report.position !== undefined && edge != null &&
        edge - report.position > Math.max(20, (plan.livePolicy?.targetLatencySeconds ?? 6) * 2)));
    return this.sample({
      position: report.position, frames: report.presentedFrames, presented: report.videoPresented,
      state: report.state, seeking: report.seekTarget != null,
      session: plan.sessionId,
      timeline: `${plan.sessionId}:${plan.sourceGeneration}:${plan.seekGeneration}`,
      blocked: options.blocked || !!live.interruption || plan.state === 'paused' || plan.state === 'ended',
      bufferAhead: report.bufferAheadSeconds, ranges: report.playable, seekable: report.liveRecoverySeekable,
      bytes: report.receivedMediaBytes, edge,
      published: (report.live?.edgeSource === 'playlist' || report.live?.edgeSource === 'seekable') &&
        report.live.windowStartSeconds != null && edge != null && edge > report.live.windowStartSeconds,
      targetLatency: plan.livePolicy?.targetLatencySeconds, rewound,
      sourceQuiet: plan.cause === 'source_silent' || report.live?.delivery === 'upstream-gap' ||
        report.live?.delivery === 'waiting-for-publication' && !(report.bufferAheadSeconds && report.bufferAheadSeconds > 0),
    }, now);
  }

  sample(sampled: LivePictureSample, now: number): LivePictureAction | undefined {
    let input = sampled;
    if (this.paused && input.state !== 'paused') this.resumedAt = now;
    this.paused = input.state === 'paused';
    if (this.step === 'lost' && !this.localRecovery) return;
    const { state } = input;
    const frames = typeof input.frames === 'number' && Number.isFinite(input.frames) && input.frames >= 0
      ? input.frames : undefined;
    const position = input.position !== undefined && Number.isFinite(input.position)
      ? input.position : this.replacing || state === 'failed' && (this.repairing || this.retrying) ? this.resume?.position : undefined;
    if (this.timeline !== input.timeline) {
      const newSession = (input.session ?? input.timeline) !== this.session;
      this.session = input.session ?? input.timeline;
      this.timeline = input.timeline;
      this.previous = undefined;
      this.frameSample = undefined;
      this.steadyVideoMs = 0;
      if (newSession) {
        this.live = undefined;
        if (!this.step) this.rewound = undefined;
        this.lastPositionAdvance = -Infinity;
        if (!this.frameRepair) {
          this.videoProven = false;
          this.frameQuietFrom = undefined;
        }
      }
      this.advanced = 0;
      this.deliveryAt = -Infinity;
      this.edge = this.bytes = undefined;
      this.pace = undefined;
      if (newSession && this.step === 'replace') {
        this.replacementFrameAt = undefined;
        this.movedAt = this.actedAt = undefined;
      } else if (newSession && !this.step) {
        this.ready = false;
        this.movedAt = undefined;
      }
    }
    if (input.edge != null && Number.isFinite(input.edge) && !(this.live && input.edge <= this.live.edge + MIN_ADVANCE &&
        input.edge >= this.live.edge - MAX_SLIDE)) {
      // Without a broadcast clock the edge stays where it is while the window slides: nothing to count on then.
      this.live = { edge: input.edge, at: now, latency: input.targetLatency ?? LIVE_LATENCY,
        grows: !!this.live && input.edge > this.live.edge };
    }
    if (position !== undefined && !(this.stood && Math.abs(position - this.stood.position) <= MIN_ADVANCE)) {
      this.stood = { position, from: now };
    }
    // The player has shown all the source has published. There is nothing to repair until more arrives.
    const drained = position !== undefined && !!input.published && input.edge != null &&
      Math.max(input.edge, ...validRanges(input.ranges).map(range => range.end)) - position < DRAINED_SECONDS &&
      (input.bufferAhead ?? 0) < DRAINED_SECONDS &&
      (state !== 'playing' || now - this.stood!.from >= DRAINED_STILL_MS);
    this.drainedSince = drained ? this.drainedSince ?? now : undefined;
    if (input.blocked || state === 'paused' || state === 'ended' || input.sourceQuiet || drained) {
      // A pause is the viewer's own way to fall behind.
      if (state === 'paused') this.rewound = input.rewound;
      this.suspend();
      return;
    }
    if (position === undefined || (!this.step && input.seeking)) {
      if (input.seeking) this.rewound = undefined;
      this.suspend();
      return;
    }
    const running = state === 'playing' || state === 'buffering' || state === 'recovering';
    const previous = this.previous;
    const elapsed = (now - (previous?.at ?? now)) / 1000;
    const delta = position - (previous?.position ?? position);
    const positionAdvancing = !!(running && !input.seeking && previous && elapsed < STILL_MS / 1000 &&
      delta > MIN_ADVANCE && delta <= 1 + 4 * elapsed);
    if (positionAdvancing) this.lastPositionAdvance = now;
    const ahead = input.bufferAhead != null && Number.isFinite(input.bufferAhead) ? input.bufferAhead : null;
    this.bufferedAhead = ahead;
    const beyond = validRanges(input.ranges).some(range => range.end > position + MIN_ADVANCE);
    if ((input.bytes != null && this.bytes != null && input.bytes > this.bytes) ||
        (input.edge != null && this.edge != null && input.edge > this.edge + MIN_ADVANCE)) this.deliveryAt = now;
    // Without a broadcast clock the position counts from the start of the window, so
    // it steps back whenever the playlist drops a segment. The edge stays where it is.
    const slid = delta < -MIN_ADVANCE && delta >= -MAX_SLIDE && input.edge != null && this.edge != null &&
      Math.abs(input.edge - this.edge) <= MIN_ADVANCE;
    this.bytes = input.bytes;
    this.edge = input.edge;
    const publishedAhead = input.published && input.edge != null && input.edge > position + MIN_ADVANCE;
    const hasData = (ahead !== null && ahead > MIN_ADVANCE) || beyond || publishedAhead || now - this.deliveryAt < STILL_MS;
    const supplied = ahead === null || hasData;
    const frameAdvanceMs = this.observeFrames(running && !input.seeking ? frames : undefined, now);
    const framesAdvancing = frameAdvanceMs > 0;
    if (framesAdvancing && this.replacing) {
      if (now - (this.replacementFrameAt ?? -Infinity) > CONTINUOUS_MS) this.replacementFramesFrom = now;
      this.replacementFrameAt = now;
    }
    if (!hasData || frames === undefined || now - this.lastPositionAdvance > CONTINUOUS_MS) this.frameQuietFrom = undefined;
    else if (framesAdvancing || this.frameQuietFrom === undefined) this.frameQuietFrom = now;
    const frameStill = now - (this.frameQuietFrom ?? now);
    const videoFrozen = positionAdvancing && this.videoProven &&
      frameStill >= VIDEO_STILL_MS;
    const advancing = framesAdvancing || (positionAdvancing && !videoFrozen);
    const moved = !this.step && (delta < -MAX_SLIDE || delta > 1 + 4 * elapsed);
    if (this.rewound === undefined || advancing || moved) this.rewound = input.rewound;
    input = { ...input, rewound: this.rewound };
    const { share, crawling } = this.observePace(running && !input.seeking && supplied, now, {
      behind: input.published && input.edge != null ? input.edge - position : undefined,
      edge: input.edge ?? undefined,
      jumped: delta < -MAX_SLIDE || delta > 1 + 4 * elapsed,
      played: Math.max(positionAdvancing ? Math.min(delta, elapsed) : 0, frameAdvanceMs / 1000),
    });
    if (running && !input.seeking && (input.presented === true ||
        (input.presented !== false && (state === 'playing' || advancing)))) this.ready = true;
    if (!this.step && !this.ready) {
      this.previous = running ? { position, at: now } : undefined;
      return;
    }
    if (running && !input.seeking && input.presented !== false && (!this.step || advancing)) {
      this.resume = { position, rewound: input.rewound };
    }
    if (advancing) {
      if (now - (this.movedAt ?? now) > CONTINUOUS_MS) this.advanced = 0;
      this.movedAt = now;
      this.advanced += positionAdvancing ? Math.min(delta, elapsed) : frameAdvanceMs / 1000;
      if (this.advanced >= HEALTHY_SECONDS && share >= HEALTHY_PACE && (!this.frameRepair || this.steadyVideoMs >= STEADY_VIDEO_MS ||
          (frames === undefined && this.step !== 'replace'))) {
        this.step = undefined;
        this.localRecovery = false;
        this.localTries = 0;
        this.localSeekAt = undefined;
        if (this.frameRepair && frames === undefined) this.videoProven = false;
        this.frameRepair = false;
        this.actedAt = undefined;
      }
    } else if (input.seeking || !running || (previous && ((delta < -MIN_ADVANCE && !slid) || delta > 1 + 4 * elapsed))) {
      this.advanced = 0;
    }
    // Keep a clock baseline across small deltas so slow but genuine movement still counts.
    if (input.seeking || !running) this.previous = undefined;
    else if (!previous || positionAdvancing || elapsed >= STILL_MS / 1000 || delta < -MIN_ADVANCE || delta > 1 + 4 * elapsed) {
      this.previous = { position, at: now };
    }
    // A reload or a local seek can briefly empty the host buffer. Once started,
    // grant that step its own deadline unless the source actually signals quiet.
    this.owned = this.step !== undefined || supplied;
    if (!this.owned) {
      this.movedAt = undefined;
      this.advanced = 0;
      return;
    }
    this.movedAt ??= now;
    if (this.step) this.actedAt ??= now;
    const still = now - this.movedAt;
    const waited = now - (this.actedAt ?? now);
    const recentReplacementFrame = now - (this.replacementFrameAt ?? -Infinity) <= CONTINUOUS_MS;
    if (this.replacing && this.frameRepair && recentReplacementFrame && waited >= LIVE_PICTURE_TRIAL_MS &&
        now - (this.replacementFramesFrom ?? now) >= HEALTHY_SECONDS * 1000 && now - this.lastPositionAdvance <= CONTINUOUS_MS && this.advanced >= HEALTHY_SECONDS && this.steadyVideoMs === 0) {
      // Slow but regular frames under a running clock: the channel switched to a still card.
      // One or two frames after a restart are not that, the picture has stopped again.
      this.step = undefined;
      this.frameRepair = false;
      this.actedAt = undefined;
      this.movedAt = now;
      return;
    }
    if (this.retrying) {
      if (!hasData || advancing) return;
      const delay = LOCAL_RESTS[Math.min(this.localTries, LOCAL_RESTS.length - 1)]! * 1000;
      if (now - (this.localSeekAt ?? now) < delay) return;
      const target = seekTarget(input, position, ahead);
      if (target === undefined) return;
      this.localTries++;
      this.localSeekAt = now;
      return { step: 'seek', target, position, stillSeconds: (videoFrozen ? frameStill : still) / 1000, bufferedAhead: ahead, rewound: input.rewound };
    }
    const wait = this.step === 'replace' ? LIVE_PICTURE_TRIAL_MS : STILL_MS;
    const replacementStalled = this.replacing && this.frameRepair && !recentReplacementFrame && waited >= LIVE_PICTURE_TRIAL_MS;
    if ((!replacementStalled && !videoFrozen && !crawling && still < STILL_MS) || (this.step && waited < wait)) return;
    // The ordinary clock has stayed still for six seconds, or a proven video
    // stream has produced no new frame for ten while its media clock runs. Or it
    // flickers in place: single frames, or the same seconds over and over.
    if (!this.step) this.frameRepair = videoFrozen;
    const step = this.step === 'seek' ? 'reopen' : this.step === 'reopen' ? 'replace' : this.step === 'replace' ? 'lost' : 'seek';
    const action = this.takeStep(step, position, now, videoFrozen ? frameStill : still);
    if (step === 'seek') action.target = seekTarget(input, position, ahead);
    return action;
  }

  private takeStep(step: Step, position: number, now: number, still = now - (this.movedAt ?? now)): LivePictureAction {
    this.resume ??= { position };
    this.step = step;
    this.actedAt = now;
    this.previous = undefined;
    this.pace = undefined;
    this.advanced = 0;
    const from = this.resume?.position ?? position;
    return { step, position: step === 'reopen' && !this.resume?.rewound ? this.livePlace(from, now) : from,
      stillSeconds: still / 1000, bufferedAhead: this.bufferedAhead, rewound: this.resume?.rewound };
  }

  /** Where a viewer at live belongs now. The picture's old place is as far behind as the repair took. */
  private livePlace(position: number, now: number): number {
    if (!this.live) return position;
    const since = this.live.grows ? (now - this.live.at) / 1000 : 0;
    return Math.max(position, this.live.edge + since - this.live.latency);
  }

  /** How much of the time playback really covered, however often it seemed to start again. */
  private observePace(counting: boolean, now: number, seen: { behind?: number; edge?: number; jumped: boolean; played: number }):
    { share: number; crawling: boolean } {
    const pace = this.pace;
    const elapsed = now - (pace?.at ?? now);
    if (!counting || !pace || !elapsed || seen.jumped || (seen.behind === undefined) !== (pace.behind === undefined)) {
      this.pace = counting ? { at: now, behind: seen.behind, edge: seen.edge, played: 0 } : undefined;
      return { share: 1, crawling: false };
    }
    pace.played += seen.played;
    // The distance to the live edge holds on either clock. Without an edge, count what was shown.
    // What a source publishes at once after a gap adds to the distance, and the picture ran all the same.
    const burst = pace.behind === undefined ? 0 : Math.max(0, seen.edge! - pace.edge! - elapsed / 1000);
    const covered = pace.behind === undefined ? pace.played : elapsed / 1000 - (seen.behind! - pace.behind) + burst;
    const share = covered * 1000 / elapsed;
    if (elapsed < PACE_MS) return { share, crawling: false };
    this.pace = { at: now, behind: seen.behind, edge: seen.edge, played: 0 };
    return { share, crawling: share < MIN_PACE };
  }

  private observeFrames(count: number | undefined, now: number): number {
    const previous = this.frameSample;
    this.frameSample = count === undefined ? undefined : { count, at: now };
    const elapsed = previous ? now - previous.at : 0;
    const delta = count !== undefined && previous ? count - previous.count : 0;
    const advanced = elapsed > 0 && elapsed <= CONTINUOUS_MS && delta > 0;
    if (elapsed > CONTINUOUS_MS) this.frameQuietFrom = undefined;
    // The source may restart its counter on a reload. The counter moving
    // backwards is neither a new frame nor a reason to renew a repair deadline.
    if (advanced && delta * 1000 >= MIN_FRAMES_PER_SECOND * elapsed) {
      this.steadyVideoMs += elapsed;
      if (this.steadyVideoMs >= STEADY_VIDEO_MS) {
        this.videoProven = true;
      }
    } else this.steadyVideoMs = 0;
    return advanced ? elapsed : 0;
  }
}
