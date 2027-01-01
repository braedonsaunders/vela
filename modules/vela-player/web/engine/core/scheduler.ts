import { VideoBuffer } from './buffer';
import { MediaClock } from './clock';
import type { DecodedVideoFrame } from './types';

const RESYNC_LAG_US = 2_000_000;
const RESYNC_COOLDOWN_MS = 3_000;
const PRESENTATION_GAP_MS = 250;

/** Allow for display and audio-clock jitter when a frame's display interval has just passed. */
export function isLateVideoFrame(
  frame: Pick<DecodedVideoFrame, 'timestampUs' | 'durationUs'>,
  positionUs: number,
): boolean {
  return frame.timestampUs + frame.durationUs < positionUs - 50_000;
}

/** Vela's presentation scheduler; no upstream frame loop or playback controller. */
export class VideoScheduler<T extends DecodedVideoFrame> {
  readonly buffer = new VideoBuffer<T>(8);
  readonly dropEvents: {
    epoch: number;
    clockUs: number;
    targetUs: number;
    firstDroppedUs: number | null;
    selectedUs: number | null;
    presentedBefore: number;
  }[] = [];
  readonly metrics = { presented: 0, latePresented: 0, dropped: 0, preroll: 0, lastLagUs: 0, maxLagUs: 0 };
  private epoch = 0;
  private targetUs = 0;
  private request: number | null = null;
  private active = false;
  private preview = false;
  private lastPresented: { wallMs: number; timestampUs: number } | null = null;
  private displayedEndUs = 0;
  private lastTickMs: number | null = null;
  private waitForFreshUntilMs: number | null = null;
  private nextResyncMs = 0;
  private resyncRequested = false;
  bufferedEnd(positionUs: number) {
    return this.buffer.bufferedEnd(positionUs, this.displayedEndUs);
  }
  constructor(
    readonly clock: MediaClock,
    private readonly present: (frame: T, positionUs: number) => boolean,
    private readonly onFailure: (error: unknown) => void,
    private readonly onPresent: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  reset(epoch: number, targetUs: number, preview = false): void {
    this.stop();
    this.buffer.clear();
    this.epoch = epoch;
    this.targetUs = targetUs;
    this.preview = preview;
    this.lastPresented = null;
    this.nextResyncMs = 0;
    this.displayedEndUs = targetUs;
  }
  push(frame: T): void {
    if (frame.epoch !== this.epoch) {
      frame.release();
      return;
    }
    if (frame.timestampUs < this.targetUs && frame.timestampUs + frame.durationUs <= this.targetUs) {
      this.metrics.preroll++;
      frame.release();
      return;
    }
    this.buffer.push(frame, this.epoch);
    if (this.active) this.schedule();
  }
  setPreview(preview: boolean): void {
    if (preview === this.preview) return;
    this.preview = preview;
    this.lastTickMs = null;
    this.waitForFreshUntilMs = null;
    if (preview) this.resyncRequested = false;
  }
  takeResyncRequest(): boolean {
    const requested = this.resyncRequested;
    this.resyncRequested = false;
    if (requested) this.nextResyncMs = this.now() + RESYNC_COOLDOWN_MS;
    return requested;
  }
  start(): void {
    this.active = true;
    this.schedule();
  }
  stop(): void {
    this.active = false;
    this.lastTickMs = null;
    this.waitForFreshUntilMs = null;
    this.resyncRequested = false;
    if (this.request !== null) cancelAnimationFrame(this.request);
    this.request = null;
  }
  private schedule(): void {
    if (this.request !== null) return;
    this.request = requestAnimationFrame(() => {
      this.request = null;
      this.tick();
    });
  }
  private tick(): void {
    if (!this.active) return;
    try {
      const nowMs = this.now();
      const gap = this.lastTickMs !== null && nowMs - this.lastTickMs >= PRESENTATION_GAP_MS;
      this.lastTickMs = nowMs;
      // Give the decoder a chance to reach the clock after rendering was suspended.
      // Repeated slow ticks cannot extend this wait until a picture has landed.
      if (gap && !this.preview && this.lastPresented)
        this.waitForFreshUntilMs ??= nowMs + PRESENTATION_GAP_MS;
      const position = this.clock.time();
      const next = this.buffer.nextTimestampUs;
      const deadline =
        this.preview && !this.lastPresented && next !== null && next <= this.targetUs + 100000
          ? Math.max(position, next)
          : position;
      const { frame, dropped, firstDroppedUs } = this.buffer.takeDue(deadline, this.epoch, this.targetUs);
      const late = !!frame && !this.preview && !!this.lastPresented && isLateVideoFrame(frame, position);
      if (late && frame && !this.resyncRequested && nowMs >= this.nextResyncMs &&
          position - frame.timestampUs - frame.durationUs >= RESYNC_LAG_US) {
        this.resyncRequested = true;
      }
      const defer = late && nowMs < Math.max(
        (this.lastPresented?.wallMs ?? 0) + PRESENTATION_GAP_MS,
        this.waitForFreshUntilMs ?? 0,
      );
      // A decoder restart can rewind to a keyframe behind the picture on screen.
      const behindPicture = !!frame && !!this.lastPresented && frame.timestampUs < this.lastPresented.timestampUs;
      const retain = defer && !behindPicture && !this.buffer.full;
      const discarded = behindPicture || (defer && !retain);
      this.metrics.dropped += dropped + Number(discarded);
      if (dropped || discarded) {
        this.dropEvents.push({
          epoch: this.epoch,
          clockUs: position,
          targetUs: this.targetUs,
          firstDroppedUs: firstDroppedUs ?? frame?.timestampUs ?? null,
          selectedUs: defer || discarded ? null : frame?.timestampUs ?? null,
          presentedBefore: this.metrics.presented,
        });
        if (this.dropEvents.length > 8) this.dropEvents.shift();
      }
      // Keep one candidate while waiting for a fresh picture. If the decoder stays
      // behind, the newest due frame can still paint when the deadline expires.
      if (retain && frame) {
        this.buffer.push(frame, this.epoch);
      } else if (frame) {
        let kept = false;
        try {
          if (!discarded && this.present(frame, position)) {
            this.lastPresented = { wallMs: nowMs, timestampUs: frame.timestampUs };
            this.waitForFreshUntilMs = null;
            this.displayedEndUs = frame.timestampUs + frame.durationUs;
            this.metrics.presented++;
            this.metrics.latePresented += Number(late);
            this.metrics.lastLagUs = position - frame.timestampUs;
            this.metrics.maxLagUs = Math.max(this.metrics.maxLagUs, Math.abs(this.metrics.lastLagUs));
            this.onPresent();
          } else if (!discarded && !this.lastPresented) {
            // The renderer may still be getting ready. The clock waits for this first picture, and
            // every other one is due after it, so dropping it would leave playback waiting for good.
            kept = this.buffer.push(frame, this.epoch);
          }
        } finally {
          if (!kept) frame.release();
        }
      }
    } catch (error) {
      this.stop();
      this.onFailure(error);
      return;
    }
    this.schedule();
  }
  dispose(): void {
    this.stop();
    this.buffer.clear();
  }
}
