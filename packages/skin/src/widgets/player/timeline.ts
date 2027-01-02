// The playback source owns the pending remote seek. Button steps settle after
// a quiet period, while an explicitly grabbed timeline waits for Select. Holds
// move either preview; only Select commits a grabbed one, and every other way
// out drops it.
import type { TimelinePress } from './remote-actions';

type Direction = -1 | 1;
type Step = (direction: Direction, heldMs?: number) => void;
type Hold = {
  direction: Direction;
  start: number;
  timer?: ReturnType<typeof setInterval>;
  stale?: ReturnType<typeof setTimeout>;
};
type Preview = {
  position: number;
  windowStart: number;
  explicit: boolean;
  /** Stands there because a hold ran to the end of the line: it goes back by itself. */
  fleeting: boolean;
  direction?: Direction;
  kind: 'tap' | 'running' | 'quiet' | 'released';
  commit(offset: number): void;
  abandon(): void;
};

const SETTLE_MS = 650;
/** How long a thumb that ran to a channel's oldest moment waits for Select. */
const FLEETING_MS = 10_000;
const STALE_REPEAT_MS = 500;
/** A held key that Select stopped starts again once it has been quiet this long. */
const SELECTED_QUIET_MS = 1000;

/** One timeline per playback source. Controls can disappear while the watch
 * stays open. Every way out takes the same last step before calling the player. */
export function playbackTimeline(current = () => true, sessionBackground = false) {
  let pending: Preview | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let hold: Hold | undefined;
  let step: Step | undefined;
  let settling = false;
  /** A hold Select ended: its key may still be down, and a repeated long press must not restart it. */
  let selected: { direction: Direction; seen: number } | undefined;
  const pendingPress = { current: null as TimelinePress | null };

  function stopHold() {
    if (!hold) return;
    clearInterval(hold.timer);
    clearTimeout(hold.stale);
    hold = undefined;
    if (pending) pending.kind = 'released';
  }

  function stopRepeat(direction?: Direction) {
    if (!direction || selected?.direction === direction) selected = undefined;
    if (pendingPress.current && (!direction || pendingPress.current.direction === direction)) {
      pendingPress.current.state = 'interrupted';
      pendingPress.current = null;
    }
    if (!hold || (direction && hold.direction !== direction)) return;
    stopHold();
  }

  function take(reason: 'commit' | 'replace' | 'abandon') {
    const target = pending;
    pending = undefined;
    clearTimeout(settle);
    settle = undefined;
    if (reason === 'abandon') target?.abandon();
    return target;
  }

  // The target may belong to an earlier press than the one now down.
  function consume() {
    const valid = current();
    const target = take(valid ? 'commit' : 'abandon');
    if (!target || !valid) return;
    settling = true;
    try {
      target.commit(target.position - target.windowStart);
    } finally {
      settling = false;
    }
  }

  /** Leaving without Select: an ordinary preview commits, a grabbed one is dropped. */
  function settleOrDrop() {
    if (pending?.explicit) take('abandon');
    else consume();
  }

  function stopForBackground() {
    if (pendingPress.current) step?.(pendingPress.current.direction);
    stopRepeat();
  }

  function run(active: Hold) {
    const tick = () => step?.(active.direction, performance.now() - active.start);
    active.timer = setInterval(tick, 150);
    tick();
  }

  return {
    pendingPress,
    attach(report: Step, commitOnDetach: boolean) {
      step = report;
      return () => {
        if (step !== report) return;
        step = undefined;
        stopRepeat();
        if (commitOnDetach) settleOrDrop();
        else take('abandon');
      };
    },
    offset() {
      return pending && pending.position - pending.windowStart;
    },
    isScrubbing: () => pending?.explicit === true,
    isFleeting: () => pending?.fleeting === true,
    preview(seconds: number, windowStart: number, commit: Preview['commit'], abandon: Preview['abandon'], explicit = false, direction?: Direction, fleeting = false) {
      if (hold && direction && hold.direction !== direction) stopRepeat();
      take('replace');
      pending = { position: windowStart + seconds, windowStart, commit, abandon, explicit, fleeting, direction, kind: hold ? 'running' : 'tap' };
      if (!explicit) settle = setTimeout(consume, SETTLE_MS);
      else if (fleeting) settle = setTimeout(() => take('abandon'), FLEETING_MS);
    },
    startRepeat(direction: Direction) {
      if (hold?.direction === direction) return;
      if (selected?.direction === direction && performance.now() - selected.seen < SELECTED_QUIET_MS) {
        selected.seen = performance.now();
        return;
      }
      stopRepeat();
      hold = { direction, start: performance.now() };
      run(hold);
    },
    refreshRepeat(direction: Direction) {
      const active = hold;
      if (active?.direction !== direction) return;
      if (active.timer === undefined) run(active);
      clearTimeout(active.stale);
      active.stale = setTimeout(() => {
        clearInterval(active.timer);
        active.timer = undefined;
        if (pending) pending.kind = 'quiet';
      }, STALE_REPEAT_MS);
    },
    stopRepeat,
    /** Select: the running hold ends until its key is released; a press still down keeps its own release. */
    stopHold() {
      selected = hold && { direction: hold.direction, seen: performance.now() };
      stopHold();
    },
    /** Any other remote input ends what Select stopped. */
    otherInput() {
      selected = undefined;
    },
    cancelPress(direction: Direction) {
      stopRepeat(direction);
      if (pending?.direction === direction && !pending.explicit) consume();
    },
    consume,
    finishHold() {
      stopRepeat();
      settleOrDrop();
    },
    isSettling: () => settling,
    onBackground() {
      stopForBackground();
      if (pending?.explicit) take('abandon');
      else if (!sessionBackground) consume();
    },
    /** The restart position at Home. A grabbed preview was never chosen. */
    takeForBackground() {
      stopForBackground();
      const grabbed = pending?.explicit;
      const target = take('abandon');
      return target && !grabbed && current() ? target.position : undefined;
    },
    discard(reason: 'abandon' | 'replace' = 'abandon') {
      take(reason);
      stopRepeat();
    },
  };
}

export type PlaybackTimeline = ReturnType<typeof playbackTimeline>;

export function scrubStep(from: number, delta: number, duration: number): number {
  return Math.max(0, Math.min(duration, from + delta));
}
