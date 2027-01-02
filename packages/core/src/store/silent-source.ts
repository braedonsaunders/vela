import { VelaError } from '../adapter/errors';
import { finalRefusal, serverRefused } from './start-retry';

const HOUR = 60 * 60_000;
const RETRY_INTERVAL = 30_000;
// Nobody else is served by a server that is away, and its first answer should bring the picture back soon.
const AWAY_INTERVAL = 10_000;
const SILENT_RESTS = [1, 2, 2];
// The first replacement is the ladder’s last step. The remaining four are the post-ladder budget.
const FROZEN_PICTURE_RESTS = [1, 15, 45, 120, 300] as const;

export function liveRecoveryRest(seconds: number): number {
  return Math.min(seconds, 2);
}

export function sourceSilent(cause: unknown): boolean {
  return cause === 'source_silent';
}

export interface LiveReconnectAttempt {
  active(): boolean;
  canSend(): boolean;
  signal: AbortSignal;
  finish(): void;
  waitForPicture(): void;
  defer(milliseconds: number): void;
}

/** Serial live tune attempts shared by silent sources, a stalled picture and a server that went away. */
export class LiveReconnect {
  private visible = true;
  private recovery?: { cancel(): void; visibilityChanged(): void; retry(immediate: boolean): void };

  get active(): boolean { return this.recovery !== undefined; }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.recovery?.visibilityChanged();
  }

  cancel(): void {
    this.recovery?.cancel();
  }

  retry(immediate = false): void {
    this.recovery?.retry(immediate);
  }

  start(ask: (attempt: LiveReconnectAttempt) => Promise<void>, finishInterrupted: (error?: VelaError) => void,
    options: { bounded?: boolean; away?: boolean; first?: number; slow?: () => void } = {}): void {
    const { bounded, away, first, slow } = options;
    const interval = away ? AWAY_INTERVAL : RETRY_INTERVAL;
    const rests = bounded ? FROZEN_PICTURE_RESTS : SILENT_RESTS;
    this.cancel();
    const until = bounded ? Infinity : Date.now() + HOUR;
    const controller = new AbortController();
    let quick = 0;
    let trial = false;
    let slowed = false;
    let asking = false;
    let resumed = false;
    let dueAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const active = () => this.recovery === recovery && Date.now() < until;
    const cancel = () => {
      if (this.recovery !== recovery) return;
      this.recovery = undefined;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(expiry);
    };
    const finish = (error?: VelaError) => {
      if (this.recovery !== recovery) return;
      cancel();
      if (!slowed || bounded) finishInterrupted(error);
    };
    const schedule = (delay: number, manual = false) => {
      dueAt = Date.now() + delay;
      if (!active() || !this.visible || asking) return;
      clearTimeout(timer);
      if (!trial && !(bounded && quick >= rests.length && !manual) && Date.now() + delay < until) {
        timer = setTimeout(() => { void request(); }, delay);
      }
    };
    const request = async () => {
      if (!active() || !this.visible) return;
      asking = true;
      resumed = false;
      let deferred = false;
      let deferredDelay: number | undefined;
      let delay = interval;
      try {
        await ask({
          active, signal: controller.signal, finish,
          waitForPicture: () => { trial = true; },
          defer: milliseconds => { deferred = true; deferredDelay = milliseconds; },
          canSend: () => {
            if (!this.visible) deferred = true;
            return this.visible;
          },
        });
      } catch (error) {
        if (!active()) return;
        if (error instanceof VelaError) {
          // A transient class is no answer from the server itself (a gateway while it restarts).
          // One that was away can also refuse while its Live TV is still starting.
          if ((away ? finalRefusal(error) : serverRefused(error) || bounded && finalRefusal(error)) && !sourceSilent(error.detail.cause)) {
            finish(error);
            return;
          }
          const seconds = error.detail.retryAfterSeconds;
          if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) delay = seconds * 1000;
        }
      } finally {
        asking = false;
      }
      if (!active()) return;
      if (!deferred && quick < rests.length) quick++;
      if (!trial && !slowed && quick === rests.length) {
        slowed = true;
        slow?.();
      }
      schedule(deferredDelay ?? (resumed && !bounded ? 0 : quick < rests.length ? rests[quick]! * 1000 : delay));
    };
    const recovery = {
      cancel,
      retry: (immediate: boolean) => {
        trial = false;
        schedule(immediate ? 0 : quick < rests.length ? rests[quick]! * 1000 : interval, immediate);
      },
      visibilityChanged: () => {
        clearTimeout(timer);
        resumed = this.visible;
        if (resumed) schedule(bounded ? Math.max(0, dueAt - Date.now()) : 0);
      },
    };
    this.recovery = recovery;
    if (!bounded) expiry = setTimeout(finish, HOUR);
    schedule(first ?? rests[0] * 1000);
  }
}
