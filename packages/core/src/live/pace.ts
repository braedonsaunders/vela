/**
 * Brings a live channel that fell back to the distance it is meant to have.
 *
 * Every stall, and every burst a server publishes at once, leaves live playback a little further behind
 * the newest media, and at normal speed that time never comes back. The distance to hold is learned
 * while the channel settles, or after the viewer paused or moved it: a distance somebody chose stays.
 * What is lost after that is made up by playing slightly faster, only while enough is buffered.
 */

export interface LivePaceReading {
  /** Milliseconds, any steady clock. */
  now: number;
  /** Newest published media and the playhead, on the engine's one timeline. */
  edge: number;
  position: number;
  buffered: number;
  playing: boolean;
  /** Out of media while it should play. */
  waiting: boolean;
}

export interface LivePaceDecision {
  rate: number;
  /** The picture stands for want of media, and speed cannot close the gap: go on from here instead. */
  rejoinAt?: number;
}

/** How long the learned distance may still grow: an engine builds its reserve over its first minute and a half. */
const SETTLE_MS = 100_000;
/** The distance swings by a segment with each publication; its low point over this long is steady. */
const WINDOW_MS = 15_000;
/** A channel nobody moved never settles further back than this, whatever a preview lost before. */
const USUAL_LIMIT = 20;
const START_SLACK = 2.5, STOP_SLACK = 0.5;
/** Seconds that must be buffered to start and to go on; a channel held closer to live needs less. */
const START_BUFFER = 6, STOP_BUFFER = 4;
/** AVPlayer offers less than it has loaded, and ends a channel that reaches that place faster than live. */
const EDGE_ROOM = 2;
const FAR = 6, GENTLE = 1.03, BRISK = 1.05;
/** Room added after stalls, so the way back does not end where the last stall was. It wears off. */
const MARGIN_LIMIT = 8, MARGIN_HALF_LIFE_MS = 10 * 60_000;
/** Faster playback that gains nothing for this long is not being honoured (a bitstream to a receiver). It is tried
 * again later: the sound may have gone elsewhere since. */
const TRIAL_MS = 60_000, TRIAL_GAIN = 0.8, REFUSED_MS = 10 * 60_000;
/** The newest media still arriving after an outage: the distance only seems to grow under faster playback. */
const TRIAL_RISE = 0.5;
const REJOIN_REFUSED = 6, REJOIN_FAR = 30, REJOIN_EVERY_MS = 60_000;

export class LivePace {
  private usual: number | null = null;
  private chosen = false;
  private settledFrom: number | null = null;
  private recent: { at: number; distance: number }[] = [];
  private margin = 0;
  private marginAt = 0;
  private waitingSince: number | null = null;
  private played = false;
  private rate = 1;
  private trial: { at: number; distance: number } | null = null;
  private refusedAt = -Infinity;
  private rejoinedAt = -Infinity;

  /** The viewer paused, moved or went live: wherever playback now settles is where it belongs. */
  viewerMoved(): void {
    this.usual = null;
    this.chosen = true;
    this.settledFrom = null;
    this.restart();
  }

  /** The engine loaded again or jumped by itself. The distance to hold stays as it was. */
  restart(): void {
    this.recent = [];
    this.waitingSince = null;
    this.played = false;
    this.rate = 1;
    this.trial = null;
  }

  /** The distance being held, for diagnostics. */
  get goal(): number | null {
    return this.usual === null ? null : this.usual + this.margin;
  }

  sample(reading: LivePaceReading): LivePaceDecision {
    const { now, buffered } = reading;
    // An engine may call the newest place it would seek to the edge (AVPlayer keeps its hold-back) and play past it.
    const distance = Math.max(reading.edge - reading.position, buffered);
    if (!Number.isFinite(distance) || reading.edge < reading.position && buffered <= 0) return this.normal();
    if (!reading.playing) return this.idle(reading, distance);

    if (this.waitingSince !== null) {
      const lost = (now - this.waitingSince) / 1000;
      this.waitingSince = null;
      this.recent = [];
      if (this.played) {
        // What a stall cost is not a reserve: from here on the distance only comes back.
        if (this.usual !== null) this.settledFrom = -Infinity;
        this.margin = Math.min(MARGIN_LIMIT, this.margin + Math.min(3, lost));
        this.marginAt = now;
      }
    }
    this.played = true;
    this.wearOff(now);
    this.recent.push({ at: now, distance });
    while (this.recent[0]!.at < now - WINDOW_MS) this.recent.shift();
    if (now - this.recent[0]!.at < WINDOW_MS * 0.8) return this.normal();
    const low = Math.min(...this.recent.map(entry => entry.distance));

    this.settledFrom ??= now;
    if (this.usual === null || now - this.settledFrom < SETTLE_MS && low > this.usual && this.rate === 1) {
      const limit = this.chosen ? Infinity : this.usual === null ? USUAL_LIMIT : Math.min(USUAL_LIMIT, this.usual + 6);
      this.usual = Math.min(limit, low);
    }
    const over = low - this.usual - this.margin;
    const faster = this.rate > 1;
    const room = reading.edge - reading.position;
    const wanted = room > (faster ? EDGE_ROOM : EDGE_ROOM + 1) && (faster ? over > STOP_SLACK && buffered >= Math.min(STOP_BUFFER, this.usual * 0.5)
      : over > START_SLACK && buffered >= Math.min(START_BUFFER, Math.max(1, this.usual * 0.7)));
    if (!wanted || this.refused(now)) return this.normal();
    this.rate = over > FAR ? BRISK : GENTLE;
    if (!this.trial || low > this.trial.distance + TRIAL_RISE) this.trial = { at: now, distance: low };
    if (now - this.trial.at >= TRIAL_MS) {
      if (this.trial.distance - low < TRIAL_GAIN) {
        this.refusedAt = now;
        return this.normal();
      }
      this.trial = { at: now, distance: low };
    }
    return { rate: this.rate };
  }

  private refused(now: number): boolean {
    return now - this.refusedAt < REFUSED_MS;
  }

  private normal(): LivePaceDecision {
    this.rate = 1;
    this.trial = null;
    return { rate: 1 };
  }

  private idle(reading: LivePaceReading, distance: number): LivePaceDecision {
    if (!reading.waiting) return this.normal();
    if (this.played) this.waitingSince ??= reading.now;
    const over = this.usual === null ? 0 : distance - this.usual - this.margin;
    if (this.played && over >= (this.refused(reading.now) ? REJOIN_REFUSED : REJOIN_FAR) && reading.now - this.rejoinedAt >= REJOIN_EVERY_MS) {
      this.rejoinedAt = reading.now;
      const rejoinAt = reading.edge - this.usual! - this.margin;
      this.restart();
      return { rate: 1, rejoinAt };
    }
    return this.normal();
  }

  private wearOff(now: number): void {
    if (this.margin <= 0) return;
    this.margin *= 0.5 ** ((now - this.marginAt) / MARGIN_HALF_LIFE_MS);
    this.marginAt = now;
    if (this.margin < 0.05) this.margin = 0;
  }
}
