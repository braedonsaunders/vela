// Same policy as Android MediaFailure.kt and iOS ScopedMediaHTTP.swift.
const READ_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 15000, 15000];
const READ_BUDGET_MS = 60000;

export function transientMediaHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function mediaRetryAfter(value: string | null, now = Date.now()): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  // Date.parse also accepts plain numbers and other non-HTTP date strings.
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /i.test(raw)) return undefined;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

export class MediaReadError extends TypeError {
  readonly kind = 'network';
}

export function isMediaReadError(error: unknown): boolean {
  for (let depth = 0; error instanceof Error && depth < 8; depth++, error = error.cause) {
    if (error instanceof MediaReadError || (error instanceof DOMException && error.name === 'TimeoutError'))
      return true;
  }
  return false;
}

export class MediaHttpError extends Error {
  constructor(readonly httpStatus: number, readonly retryAfterMs?: number, reason?: string) {
    super(reason ? `HTTP ${httpStatus}: ${reason}` : `Media HTTP ${httpStatus}`);
  }

  static from(response: Response, reason?: string) {
    return new MediaHttpError(response.status, mediaRetryAfter(response.headers.get('Retry-After')), reason);
  }
}

/** Parsers may attach the original transport error as their cause. */
export function mediaHttpError(error: unknown): MediaHttpError | undefined {
  for (let depth = 0; error instanceof Error && depth < 8; depth++, error = error.cause) {
    if (error instanceof MediaHttpError) return error;
  }
  return undefined;
}

/** A single interruption has a wall-clock budget, including time spent opening. */
export class ReadRetryBudget {
  private started: number | undefined;
  private attempt = 0;
  private progressingSince: number | undefined;
  progress(now: number) {
    this.progressingSince ??= now;
    if (now - this.progressingSince >= 10000) { this.started = undefined; this.attempt = 0; }
  }
  constructor(readonly key: string, private readonly live = false) {}
  next(now: number, retryAfterMs = 0): number | null {
    this.progressingSince = undefined;
    this.started ??= now;
    const attempt = this.attempt++;
    const delay = this.live ? (attempt === 0 ? 1000 : 2000) : READ_DELAYS_MS[attempt];
    if (delay === undefined) return null;
    const wait = Math.max(delay, retryAfterMs);
    return wait <= READ_BUDGET_MS - (now - this.started) ? wait : null;
  }
}
export function transientReadFailure(message: string, kind?: string): boolean {
  if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden|unsupported|decode(?!mux)|codec/i.test(message)) return false;
  const status = /\bHTTP\s+(\d{3})\b/i.exec(message);
  if (status) return transientMediaHttpStatus(Number(status[1]));
  return kind === 'network' || /MEDIA_ERR_NETWORK|PIPELINE_ERROR_READ|data[ -]source error|stalled|failed to fetch|network|timed? ?out|connection reset/i.test(message);
}

// A file read that broke off is asked for again at once, then after short pauses.
const OUTAGE_DELAYS_MS = [0, 250, 500, 1000];
/** How long playback may stand without buffer before the read is given up. */
const STARVED_LIMIT_MS = 6000;

/** One interruption of a file read. It lasts while playback still has something to show: only a
 * picture that has stood for a while, or an outage longer than any other media read may take, ends it.
 * Same rule as `mediaCutWait` in iOS ScopedMediaHTTP.swift; Media3 behaves this way by itself. */
export class ReadOutage {
  private since: number | undefined;
  private starvedSince: number | undefined;
  private attempt = 0;
  /** A body broke off during this outage, so giving up means that the file was lost. */
  cut = false;
  constructor(private readonly starved: () => boolean) {}
  get active() { return this.since !== undefined; }
  progress() {
    this.since = this.starvedSince = undefined;
    this.attempt = 0;
    this.cut = false;
  }
  /** The pause before the next request, or null when the read is given up. */
  next(now: number): number | null {
    this.since ??= now;
    this.starvedSince = this.starved() ? this.starvedSince ?? now : undefined;
    if (now - this.since >= READ_BUDGET_MS) return null;
    if (this.starvedSince !== undefined && now - this.starvedSince >= STARVED_LIMIT_MS) return null;
    return OUTAGE_DELAYS_MS[Math.min(this.attempt++, OUTAGE_DELAYS_MS.length - 1)];
  }
}
