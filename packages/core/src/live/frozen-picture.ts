import type { PlaybackPlan } from '../wire';

// The host reports what it sees. Only media presentation moves the clock here.
const STILL_MS = 6_000;
const HEALTHY_SECONDS = 10;
const CONTINUOUS_MS = 2500;
const NEW_SESSION_MS = 12_000;
const MIN_ADVANCE = 0.05;
const MAX_REWIND_SKIP = 6;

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
  if (sample.rewound) return ahead != null && ahead > MIN_ADVANCE * 2 ? Math.min(next, position + ahead - MIN_ADVANCE) : next;
  return Number.isFinite(goal) ? goal : next;
}

export class FrozenLivePicture {
  private timeline?: string;
  private session?: string;
  private previous?: { position: number; frames?: number; at: number };
  private movedAt?: number;
  private step?: Step;
  private resume?: { position: number; rewound?: boolean };
  private actedAt?: number;
  private advanced = 0;
  private ready = false;
  private deliveryAt = -Infinity;
  private edge?: number | null;
  private bytes?: number | null;
  /** True while the ordinary watchdog should leave this stall to the ladder. */
  owned = false;

  get repairing(): boolean { return this.step === 'seek' || this.step === 'reopen'; }
  get replacing(): boolean { return this.step === 'replace'; }

  suspend(): void {
    this.previous = undefined;
    this.movedAt = undefined;
    this.actedAt = undefined;
    this.advanced = 0;
    this.owned = false;
    this.deliveryAt = -Infinity;
    this.edge = this.bytes = undefined;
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

  sample(input: LivePictureSample, now: number): LivePictureAction | undefined {
    if (this.step === 'lost') return;
    const { state, position, frames } = input;
    if (this.timeline !== input.timeline) {
      const newSession = (input.session ?? input.timeline) !== this.session;
      this.session = input.session ?? input.timeline;
      this.timeline = input.timeline;
      this.previous = undefined;
      this.advanced = 0;
      this.deliveryAt = -Infinity;
      this.edge = this.bytes = undefined;
      if (newSession && this.step === 'replace') {
        this.movedAt = this.actedAt = undefined;
      } else if (newSession && !this.step) {
        this.ready = false;
        this.movedAt = undefined;
      }
    }
    if (input.blocked || state === 'paused' || state === 'ended' || input.sourceQuiet) {
      this.suspend();
      return;
    }
    if (position === undefined || !Number.isFinite(position) || (!this.step && input.seeking)) {
      this.suspend();
      return;
    }
    const running = state === 'playing' || state === 'buffering' || state === 'recovering';
    const previous = this.previous;
    const elapsed = (now - (previous?.at ?? now)) / 1000;
    const delta = position - (previous?.position ?? position);
    const comparableFrames = frames !== undefined && previous?.frames !== undefined;
    const advancing = running && !input.seeking && previous && elapsed < STILL_MS / 1000 &&
      (comparableFrames ? frames! > previous.frames! : delta > MIN_ADVANCE && delta <= 1 + 4 * elapsed);
    if (running && !input.seeking && (input.presented === true ||
        (input.presented !== false && (state === 'playing' || advancing)))) this.ready = true;
    if (!this.step && !this.ready) {
      // An older host may call this buffering even while its clock starts moving.
      // Keep only the baseline until there is evidence that the tune has played.
      this.previous = running ? { position, frames, at: now } : undefined;
      return;
    }
    if (running && !input.seeking && input.presented !== false && (!this.step || advancing)) {
      this.resume = { position, rewound: input.rewound };
    }
    if (advancing) {
      if (now - (this.movedAt ?? now) > CONTINUOUS_MS) this.advanced = 0;
      this.movedAt = now;
      // Count only advancing presentation intervals. A seek/clock jump cannot pay off the ladder.
      this.advanced += comparableFrames ? elapsed : Math.min(Math.max(0, delta), elapsed);
      if (this.advanced >= HEALTHY_SECONDS) {
        this.step = undefined;
        this.actedAt = undefined;
      }
    } else if (input.seeking || !running || (previous && (delta < -MIN_ADVANCE || delta > 1 + 4 * elapsed))) {
      this.advanced = 0;
    }
    // Keep a clock baseline across small deltas so slow but genuine movement still counts.
    if (input.seeking || !running) this.previous = undefined;
    else if (!previous || advancing || elapsed >= STILL_MS / 1000 || delta < -MIN_ADVANCE || delta > 1 + 4 * elapsed || comparableFrames) {
      this.previous = { position, frames, at: now };
    }
    const ahead = input.bufferAhead != null && Number.isFinite(input.bufferAhead) ? input.bufferAhead : null;
    const beyond = validRanges(input.ranges).some(range => range.end > position + MIN_ADVANCE);
    if ((input.bytes != null && this.bytes != null && input.bytes > this.bytes) ||
        (input.edge != null && this.edge != null && input.edge > this.edge + MIN_ADVANCE)) this.deliveryAt = now;
    this.bytes = input.bytes;
    this.edge = input.edge;
    const publishedAhead = input.published && input.edge != null && input.edge > position + MIN_ADVANCE;
    const supplied = ahead === null || ahead > MIN_ADVANCE || beyond || publishedAhead || now - this.deliveryAt < STILL_MS;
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
    const wait = this.step === 'replace' ? NEW_SESSION_MS : STILL_MS;
    if (still < STILL_MS || (this.actedAt !== undefined && now - this.actedAt < wait)) return;

    const step = this.step === 'seek' ? 'reopen' : this.step === 'reopen' ? 'replace' : this.step === 'replace' ? 'lost' : 'seek';
    this.step = step;
    this.actedAt = now;
    this.previous = undefined;
    this.advanced = 0;
    return { step, position: this.resume?.position ?? position, stillSeconds: still / 1000, bufferedAhead: ahead, rewound: this.resume?.rewound,
      ...(step === 'seek' ? { target: seekTarget(input, position, ahead) } : {}) };
  }
}
