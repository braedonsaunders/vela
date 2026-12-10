import { localMediaURL } from '../../local-media';

export class SubtitleHTTPError extends Error {
  constructor(readonly status: number) {
    super(`Subtitle document HTTP ${status}`);
  }
}
const subtitleWindowRetryDelays = [1000, 2000, 4000];
const subtitleWindowRecoveryDelay = 30_000;
const subtitleWindowLength = 120_000;

/** Schedule required reads and speculative reads independently. */
export class SubtitleWindowPoll {
  private failures = 0;
  private nextPoll = 0;
  private complete = false;
  private current?: AbortController;
  private ahead?: AbortController;
  private base: number;

  constructor(
    start: number,
    private readonly live: AbortSignal,
    private readonly read: (from: number, base: number, signal: AbortSignal) => Promise<boolean>,
    private readonly fail: (error: unknown) => void,
    private readonly now = () => performance.now(),
    private readonly replaceWindow?: () => void,
  ) {
    this.base = start;
  }

  get isComplete() {
    return this.complete;
  }

  async poll(stamp: number, positioning = false) {
    if (this.complete || this.live.aborted) return;
    // The media clock can still report the departure point during startup.
    stamp = positioning ? this.base : Math.max(0, stamp);
    if (stamp < this.base || stamp >= this.base + subtitleWindowLength) {
      // Rolling into the prefetched window keeps the loaded cues; only a jump drops them.
      const jumped = stamp < this.base || stamp >= this.base + 2 * subtitleWindowLength;
      this.ahead?.abort();
      this.current?.abort();
      this.ahead = this.current = undefined;
      this.base = stamp;
      this.failures = this.nextPoll = 0;
      if (jumped) this.replaceWindow?.();
    }
    if (this.current || this.now() < this.nextPoll) return;

    const current = new AbortController();
    const signal = AbortSignal.any([this.live, current.signal]);
    const base = this.base;
    this.current = current;
    try {
      const complete = await this.read(base, base, signal);
      if (signal.aborted || this.complete) return;
      this.received(complete);
      if (complete) {
        this.ahead?.abort();
      } else if (!this.ahead && stamp >= base + 100_000) {
        void this.lookAhead(base);
      }
    } catch (error) {
      if (signal.aborted || this.complete) return;
      const delay = error instanceof SubtitleHTTPError && error.status === 503
        ? subtitleWindowRetryDelays[this.failures]
        : undefined;
      if (delay === undefined) {
        this.failures = subtitleWindowRetryDelays.length;
        this.nextPoll = this.now() + subtitleWindowRecoveryDelay;
        this.ahead?.abort();
        this.fail(error);
      } else {
        this.failures++;
        this.nextPoll = this.now() + delay;
      }
    } finally {
      if (this.current === current) this.current = undefined;
    }
  }

  private received(complete: boolean) {
    this.failures = 0;
    this.nextPoll = this.now() + 1000;
    this.complete = complete;
  }

  private async lookAhead(base: number) {
    const ahead = new AbortController();
    const signal = AbortSignal.any([this.live, ahead.signal]);
    this.ahead = ahead;
    try {
      const complete = await this.read(base + subtitleWindowLength, base, signal);
      if (signal.aborted || this.complete) return;
      this.received(complete);
      if (complete) this.current?.abort();
    } catch {
      // The speculative window will become required when the playhead reaches it.
    } finally {
      if (this.ahead === ahead) this.ahead = undefined;
    }
  }
}

export interface SubtitleDocumentResponse {
  bytes: Uint8Array;
  complete: boolean | null;
}
/** Completeness is authoritative only on HTTP200; older servers remain unknown. */
export async function readSubtitleDocumentResponse(
  url: string,
  signal: AbortSignal,
  max = 8 * 1024 * 1024,
  policy?: import('../../media-auth').MediaRequestPolicy,
): Promise<SubtitleDocumentResponse> {
  const parsed = new URL(url, location.href);
  const local = !!localMediaURL(url) && policy?.allows(parsed);
  if (
    (!local && !['https:', 'http:'].includes(parsed.protocol)) ||
    (policy ? !policy.allows(parsed) : parsed.origin !== location.origin) ||
    parsed.username ||
    parsed.password
  )
    throw new Error('Subtitle URL is outside its authorization');
  const response = await (policy?.fetch ?? fetch)(parsed, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    credentials: 'same-origin',
    redirect: 'error',
  });
  if (!response.ok) throw new SubtitleHTTPError(response.status);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Subtitle response has no body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      signal.throwIfAborted();
      size += next.value.length;
      if (size > max) throw new Error('Subtitle document exceeds size bound');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  const marker = response.status === 200 ? response.headers.get('X-Ether-Subtitle-Complete') : null;
  return { bytes, complete: marker === '1' ? true : marker === '0' ? false : null };
}

/** Byte-only compatibility API for static documents and fonts. */
export async function readSubtitleDocument(
  url: string,
  signal: AbortSignal,
  max = 8 * 1024 * 1024,
  policy?: import('../../media-auth').MediaRequestPolicy,
): Promise<Uint8Array> {
  return (await readSubtitleDocumentResponse(url, signal, max, policy)).bytes;
}
