import { VelaError } from '../adapter/errors';
import { serverRefused } from './start-retry';

const HOUR = 60 * 60_000;
const RETRY_INTERVAL = 30_000;

export function liveRecoveryRest(seconds: number): number {
  return Math.min(seconds, 2);
}

export function sourceSilent(cause: unknown): boolean {
  return cause === 'source_silent';
}

export interface SilentSourceAttempt {
  active(): boolean;
  canSend(): boolean;
  signal: AbortSignal;
  finish(): void;
}

/** One interrupted watch, with a wall-clock deadline even while hidden or awaiting a reply. */
export class SilentSource {
  private visible = true;
  private recovery?: { cancel(): void; visibilityChanged(): void };

  get active(): boolean { return this.recovery !== undefined; }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.recovery?.visibilityChanged();
  }

  cancel(): void {
    this.recovery?.cancel();
  }

  start(quickRests: readonly number[], ask: (attempt: SilentSourceAttempt) => Promise<void>, interrupted: () => void): void {
    this.cancel();
    const until = Date.now() + HOUR;
    const controller = new AbortController();
    let quick = 0;
    let onScreen = false;
    let asking = false;
    let resumed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout>;
    const show = () => {
      if (onScreen) return;
      onScreen = true;
      interrupted();
    };
    const active = () => this.recovery === recovery && Date.now() < until;
    const cancel = () => {
      if (this.recovery !== recovery) return;
      this.recovery = undefined;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(expiry);
    };
    const finish = () => {
      if (this.recovery !== recovery) return;
      cancel();
      show();
    };
    const schedule = (delay: number) => {
      if (!active() || !this.visible || asking || Date.now() + delay >= until) return;
      timer = setTimeout(() => { void request(); }, delay);
    };
    const request = async () => {
      if (!active() || !this.visible) return;
      asking = true;
      resumed = false;
      let deferred = false;
      let delay = RETRY_INTERVAL;
      try {
        await ask({
          active, signal: controller.signal, finish,
          canSend: () => {
            deferred = !this.visible;
            return !deferred;
          },
        });
      } catch (error) {
        if (!active()) return;
        if (error instanceof VelaError) {
          // A transient class is no answer from the server itself (a gateway while it restarts).
          if (serverRefused(error) && !sourceSilent(error.detail.cause)) {
            finish();
            return;
          }
          const seconds = error.detail.retryAfterSeconds;
          if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) delay = seconds * 1000;
        }
      } finally {
        asking = false;
      }
      if (!active()) return;
      if (!deferred && quick < quickRests.length) quick++;
      if (quick === quickRests.length) show();
      schedule(resumed ? 0 : onScreen ? delay : quickRests[quick] * 1000);
    };
    const recovery = {
      cancel,
      visibilityChanged: () => {
        clearTimeout(timer);
        resumed = this.visible;
        if (resumed) schedule(0);
      },
    };
    this.recovery = recovery;
    expiry = setTimeout(finish, HOUR);
    schedule(quickRests[0] * 1000);
  }
}
