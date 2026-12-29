import { hdResolutionLimit, resolutionLimit } from './display-limit';
import type { StreamingLimit } from './streaming';

interface Size { width?: number; height?: number }
interface Sample {
  position: number;
  dropped: number;
  total: number;
  at: number;
}

const SETTLE_MS = 3_000;
const HALF_WINDOW_MS = 5_000;
const MAX_SAMPLE_GAP_MS = 3_000;
const DROP_FRACTION = 0.10;

/** One automatic resolution fallback per watch, with a fresh baseline after each interruption. */
export class FrameDropFallback {
  private fired = false;
  private key = '';
  private since = 0;
  private previous?: Sample;
  private baseline?: Sample;
  private hadDrops = false;

  observe(key: string, display: Size | undefined, video: Size | undefined, automatic: boolean,
    position: number, dropped: number | null | undefined, total: number | null | undefined, at: number): StreamingLimit | undefined {
    if (this.fired) return;
    const width = display?.width ?? 0, height = display?.height ?? 0;
    const limit = automatic && Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
      (resolutionLimit(display, video) ?? hdResolutionLimit(video));
    if (!limit || dropped == null || total == null || !Number.isFinite(position) ||
        !Number.isSafeInteger(dropped) || !Number.isSafeInteger(total) || dropped < 0 || total < 0) {
      this.previous = this.baseline = undefined;
      this.hadDrops = false;
      return;
    }

    const sample = { at, position, dropped, total };
    const previous = this.previous;
    this.previous = sample;
    const elapsed = previous ? at - previous.at : 0;
    if (!previous || key !== this.key || elapsed < 0 || elapsed > MAX_SAMPLE_GAP_MS ||
        position < previous.position - 0.75 || position - previous.position > elapsed / 1000 + 2 ||
        dropped < previous.dropped || total < previous.total - 12) {
      this.key = key;
      this.since = at;
      this.baseline = undefined;
      this.hadDrops = false;
      return;
    }
    // A busy host can deliver ticks in a burst. Its estimated frame number can
    // also briefly step back with its clock. Large discontinuities still reset.
    if (at - this.since < SETTLE_MS) return;
    const baseline = this.baseline ??= sample;
    if (at - baseline.at < HALF_WINDOW_MS) return;

    const lost = dropped - baseline.dropped;
    const frames = total - baseline.total;
    // Require an advancing clock and excess drops in both halves of the observation.
    const excess = position - baseline.position >= 4 && lost <= frames && lost > frames * DROP_FRACTION;
    this.baseline = sample;
    if (excess && this.hadDrops) {
      this.fired = true;
      return limit;
    }
    this.hadDrops = excess;
  }
}
