import { VelaError } from '../errors';
import { createPlexPin, plexAuthUrl, pollPlexPin, type PlexDevice, type PlexPin } from './auth';

const POLL_MS = 2000;
const REQUEST_MS = 8000;
type Foreground = (poll: () => void) => () => void;
type PendingPin = { pin: PlexPin; expires: number; next: number; polling: boolean };
type Result = { state: 'approved'; token: string } | { state: 'expired' | 'cancelled' } | { state: 'failed'; error: unknown };

export function validPlexPin(pin: PlexPin): boolean {
  return Number.isInteger(pin.id) && typeof pin.code === 'string' && !!pin.code && Number.isFinite(Date.parse(pin.expiresAt));
}

/** One native approval attempt. Both PINs share the cloud's cooldown, but expire independently. */
export class PlexApproval {
  private readonly abort = new AbortController();
  private pins: PendingPin[] = [];
  private retryAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private unsubscribe?: () => void;
  private resolve?: (result: Result) => void;

  constructor(private readonly device: PlexDevice, private readonly onForeground: Foreground, private readonly now = Date.now) {}

  async start(): Promise<{ code: string; expiresAt: string; approvalUrl?: string }> {
    const { signal } = this.abort;
    try {
      const options = { signal, timeoutMs: REQUEST_MS };
      const [short, strong] = await Promise.all([
        createPlexPin(this.device, false, options),
        createPlexPin(this.device, true, options).catch(error => {
          this.waitAfter(error);
          return undefined;
        }),
      ]);
      if (signal.aborted) throw signal.reason;
      if (!validPlexPin(short)) throw new Error('Plex returned an invalid link code');
      const approval = strong && validPlexPin(strong) && strong.id !== short.id ? strong : undefined;
      const next = this.now() + POLL_MS;
      this.pins = (approval ? [short, approval] : [short]).map(pin =>
        ({ pin, expires: Date.parse(pin.expiresAt), next, polling: false }));
      return { code: short.code, expiresAt: new Date(Math.max(...this.pins.map(pin => pin.expires))).toISOString(),
        approvalUrl: approval && plexAuthUrl(this.device.id, approval.code) };
    } catch (error) {
      this.cancel();
      throw error;
    }
  }

  wait(): Promise<Result> {
    if (this.abort.signal.aborted) return Promise.resolve({ state: 'cancelled' });
    return new Promise(resolve => {
      this.resolve = resolve;
      this.unsubscribe = this.onForeground(this.tick);
      this.tick();
    });
  }

  cancel(): void { this.finish({ state: 'cancelled' }); }

  private finish(result: Result): void {
    clearTimeout(this.timer);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.pins = [];
    this.abort.abort();
    const resolve = this.resolve;
    this.resolve = undefined;
    resolve?.(result);
  }

  private waitAfter(error: unknown): boolean {
    if (!(error instanceof VelaError) || (error.status !== 429 && !(error.status >= 500 && error.retryAfter))) return false;
    const at = this.now();
    const header = error.retryAfter?.trim() ?? '';
    const delay = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - at;
    this.retryAt = Math.max(this.retryAt, at + (Number.isFinite(delay) ? Math.max(POLL_MS, delay) : 30_000));
    return true;
  }

  private tick = (): void => {
    clearTimeout(this.timer);
    if (this.abort.signal.aborted) return;
    const at = this.now();
    this.pins = this.pins.filter(pin => pin.expires > at);
    if (!this.pins.length) { this.finish({ state: 'expired' }); return; }
    let wake = Infinity;
    for (const pin of this.pins) {
      if (!pin.polling && at >= Math.max(pin.next, this.retryAt)) {
        pin.next = at + POLL_MS;
        pin.polling = true;
        void this.poll(pin);
      }
      wake = Math.min(wake, pin.expires, pin.polling ? Infinity : Math.max(pin.next, this.retryAt));
    }
    this.timer = setTimeout(this.tick, Math.min(wake - at, 2_147_483_647));
  };

  private async poll(entry: PendingPin): Promise<void> {
    try {
      const result = await pollPlexPin(this.device, entry.pin, { signal: this.abort.signal, timeoutMs: REQUEST_MS });
      if (this.pins.includes(entry) && entry.expires > this.now() && result.authToken) {
        this.finish({ state: 'approved', token: result.authToken });
      }
    } catch (error) {
      if (!this.pins.includes(entry)) return;
      if (!this.waitAfter(error)) {
        if (error instanceof VelaError && error.detail.code === 'plex_pin_expired') {
          this.pins = this.pins.filter(pin => pin !== entry);
        } else if (this.pins.length === 1) {
          this.finish({ state: 'failed', error });
        }
      }
    } finally {
      entry.polling = false;
      this.tick();
    }
  }
}
