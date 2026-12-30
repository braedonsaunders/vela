// Channel flicking: each step moves through the guide's order, wrapping at the ends.
// Home flicking dials a channel and tunes it only once the viewer pauses, so a held
// key never opens a session per channel passed. Watching (issue #228) tunes a single
// step at once, with no mini guide and no wait; only steps that arrive in quick
// succession dial, and those tune after a short pause instead.
import { guideRowIndex, type GuideChannel } from '@vela/core';

/** A step arriving within this of the previous one is a flick (or a held key repeating),
 * not a fresh single press: it dials instead of tuning at once. Longer than a held
 * remote's repeat interval, shorter than a deliberate second channel change. */
export const RAPID_STEP_MS = 600;
/** How long a dialled channel waits after the last step before it tunes: long enough
 * for a flick to finish passing channels, far shorter than the old 1.1 s pause. */
export const DIALLED_TUNE_DELAY_MS = 400;
/** How long a step still counts from the channel a tune was just asked for, while the
 * player has not reported it yet: a route change and first plan on a slow server fit
 * comfortably, and past it the tune is taken to have failed or been dropped, so the
 * next step counts from the channel the viewer is really on again. */
export const PENDING_TUNE_MS = 8000;

export interface ZapClock {
  now(): number;
  setTimer(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimer(timer: ReturnType<typeof setTimeout>): void;
}

const systemClock: ZapClock = {
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: timer => clearTimeout(timer),
};

export class Zap {
  target = '';
  /** The channel flicking started from; landing back on it tunes nothing. */
  private origin = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When the previous step arrived, and the channel a tune was last asked for (with
   * when), so a step can count from it before the player reports playing it. */
  private lastStepAt = Number.NEGATIVE_INFINITY;
  private pendingTune = '';
  private pendingAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly wait: number,
    private readonly channels: () => GuideChannel[],
    private readonly tune: (channelId: string) => void,
    private readonly changed: () => void,
    /** Watching only: a single step tunes at once (see the file comment). */
    private readonly tuneAtOnce = false,
    private readonly clock: ZapClock = systemClock,
    private readonly removedNeighbour?: (id: string, direction: number, rows: GuideChannel[]) => string | undefined,
  ) {}

  step(step: number, from: string): void {
    const rows = this.channels();
    if (rows.length === 0) return;
    const beside = (id: string) => {
      const at = guideRowIndex(rows, id);
      if (at < 0) return this.removedNeighbour?.(id, Math.sign(step) || 1, rows) ?? rows[0]!.id;
      return rows[(((at + step) % rows.length) + rows.length) % rows.length]!.id;
    };
    const now = this.clock.now();
    const base = this.base(from, now);
    if (this.tuneAtOnce && !this.target && now - this.lastStepAt > RAPID_STEP_MS) {
      // A single press while watching: tune the next channel at once. Nothing is
      // dialled, so the mini guide stays hidden.
      this.lastStepAt = now;
      const next = beside(base);
      // One channel only, and no tune under way: nowhere to step to. With a tune
      // under way, stepping back onto the playing channel tunes it again below.
      if (next === from && !this.pendingTune) return;
      this.pendingTune = next;
      this.pendingAt = now;
      this.tune(next);
      this.changed();
      return;
    }
    if (!this.target) this.origin = from;
    this.target = beside(this.target || base);
    this.lastStepAt = now;
    this.clock.clearTimer(this.timer!);
    this.timer = this.clock.setTimer(() => this.commit(), this.tuneAtOnce ? DIALLED_TUNE_DELAY_MS : this.wait);
    this.changed();
  }

  /** The channel a step counts from: the one a tune was just asked for, until the
   * player reports it (the step's `from` catches up) or the pending bound passes
   * (the tune failed or was dropped, so `from` is the truth again). */
  private base(from: string, now: number): string {
    if (!this.pendingTune) return from;
    if (from === this.pendingTune || now - this.pendingAt > PENDING_TUNE_MS) {
      this.pendingTune = '';
      return from;
    }
    return this.pendingTune;
  }

  /** Tune the dialled channel now (Enter, or the pause after the last step). */
  commit(): void {
    const target = this.target;
    const origin = this.origin;
    this.clear();
    if (!target) return;
    // Already on its way: asking again would only replace the tune under way.
    const alreadyTuning = target === this.pendingTune && target !== origin;
    // Landing back on the channel really playing tunes nothing, unless a tune to
    // another channel is already under way: stepping back must cancel that tune,
    // so the playing channel is asked for again rather than swallowed.
    if (!alreadyTuning && (target !== origin || (this.pendingTune && this.pendingTune !== target))) {
      this.pendingTune = target;
      this.pendingAt = this.clock.now();
      this.tune(target);
    }
    this.changed();
  }

  cancel(): void {
    if (!this.target) return;
    this.clear();
    this.changed();
  }

  private clear(): void {
    this.clock.clearTimer(this.timer!);
    this.timer = undefined;
    this.target = '';
    this.origin = '';
  }
}
