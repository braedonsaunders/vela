import { acrossWindows } from '../../session/lock';
export { acrossWindows } from '../../session/lock';
import type * as V from '../../wire';
import type { Credentials } from '../index';
import type { UnloadRequest } from '../capabilities';
import { VelaError } from '../errors';
import { readEvents, type EventHandler } from '../../protocol/sse';
import { guideModelTrace } from '../../live/diagnostics';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Token = V.Tokens | null;

export interface RequestOptions {
  /** Send the session's bearer token (default true). */
  auth?: boolean;
  /** Revalidate with the server's ETag and keep the answer (default false). */
  cacheable?: boolean;
  /** On web, retain this ETag answer across a full reload in this tab. */
  persistent?: boolean;
  /**
   * Read past every cache: no ETag of ours, and none the platform's HTTP stack keeps (the browser
   * cache; OkHttp's on Android, which otherwise revalidates on its own and turns the server's 304
   * into the old body). The answer still replaces a cacheable entry.
   */
  fresh?: boolean;
  /** Reject unreadable JSON envelopes before keeping their validators. */
  accepts?: (body: unknown) => boolean;
  /** Refresh and resend once on 401 (default true). */
  retryAuth?: boolean;
  /** A request completing a challenge may require the same bearer that opened it. */
  boundTokens?: V.Tokens;
  signal?: AbortSignal;
  /** Keep an accepted mutation’s response readable so its owner can clean up. */
  finishResponse?: boolean;
  keepalive?: boolean;
  mark?: (event: string) => void;
  /** Extra request headers (X-Vela-Screen-Renderer). */
  headers?: Record<string, string>;
}

// GuideScope already retains assembled listings. Keep only recent duplicate bodies for HTTP revalidation.
const GUIDE_ETAG_LIMIT = 32;

/**
 * HTTP to one Ether server's `/vela/v0/` tree: bearer credentials, token rotation, ETag answers
 * keyed by viewer, policy and declared client, and redirects refused.
 */
export class EtherTransport {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly guideCache = new Map<string, CacheEntry>();
  private refreshing: Promise<V.Tokens> | undefined;
  /**
   * A refresh the server just failed: requests that find their token rejected meanwhile do not
   * ask again until `until` (the server's stated wait, else a short hold). Never permanent: a
   * transient failure leaves the same refresh token, and it must be tried again later.
   */
  private refreshFailure?: { token: string; error: unknown; until: number };
  /**
   * Refresh tokens whose idempotency key the server can no longer answer for: it answered 409
   * `mutation_outcome_unknown` with no retry allowed (an Ether that kept the key of a rotation it
   * abandoned and never committed). How many keys each has used up; the same key would only
   * replay that unknown outcome forever.
   */
  private spentRefreshKeys = new Map<string, number>();
  /** The session the last authorised request carried, for a request that cannot wait for credentials (`unloadRequest`). */
  private lastTokens: V.Tokens | undefined;

  constructor(
    private readonly origin: string,
    readonly credentials: Credentials,
    private capabilityContext: string,
    private readonly onSessionRejected?: () => void,
  ) {}

  /** A new client declaration changes what the server answers, so earlier answers are dropped. */
  setCapabilityContext(context: string): void {
    if (this.capabilityContext !== context) {
      this.capabilityContext = context;
      this.cache.clear();
      this.guideCache.clear();
    }
  }

  /** One connection to an event stream under `/vela/v0`, read to its end. */
  async stream(path: string, headers: Record<string, string>, onEvent: EventHandler, signal?: AbortSignal, onActivity?: () => void): Promise<void> {
    signal?.throwIfAborted();
    const tokens = await abortable(this.credentials.get(), signal);
    if (!tokens) throw new Error('Sign in required');
    // The request has its own signal, so a stream left early (an event that could not be handled)
    // ends the request too, not only its reader.
    const request = new AbortController();
    const abort = () => request.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    try {
      const init = { headers: { Accept: 'text/event-stream', ...headers }, signal: request.signal };
      const send = (token: Token) => this.fetchBound(`/vela/v0${path}`, init, token);
      let response = await send(tokens);
      if (response.status === 401 && !(headers['X-Vela-Screen-Preview'] && await previewRefused(response))) {
        const refreshed = await abortable(this.refresh(tokens), request.signal);
        request.signal.throwIfAborted();
        response = await send(refreshed);
      }
      if (!response.ok) throw await this.failure(response, signal);
      await readEvents(response, onEvent, signal, onActivity);
    } finally {
      signal?.removeEventListener('abort', abort);
      request.abort();
    }
  }

  async request<T>(method: Method, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const { auth = true, cacheable = false, persistent = false, fresh = false, retryAuth = true, signal } = options;
    signal?.throwIfAborted();
    options.mark?.('http_auth_wait');
    let tokens = auth ? options.boundTokens ?? await abortable(this.credentials.get(), signal) : null;
    options.mark?.('http_auth_ready');
    if (auth && !tokens) throw new Error('Sign in required');
    // Only a cacheable request has a cache identity: a player's observation every second needs none.
    const renderer = options.headers?.['X-Vela-Screen-Renderer'];
    const identity = cacheable ? (method === 'GET' && !renderer ? path : JSON.stringify([method, path, body, renderer])) : '';
    const key = cacheable ? this.cacheKey(tokens, identity) : '';
    const guideListings = path === '/live/guide' || path.startsWith('/live/guide?') || path === '/live/guide/window';
    const cache = guideListings ? this.guideCache : this.cache;
    let cached = cacheable && !fresh ? cache.get(key) ?? (persistent ? persistentRead(key) : undefined) : undefined;
    let repair = cached === null;
    if (cached && options.accepts && !options.accepts(cached.body)) {
      cache.delete(key);
      if (persistent) persistentDelete(key);
      cached = undefined;
      repair = true;
    }
    if (cached) {
      if (guideListings) cache.delete(key);
      cache.set(key, cached);
    }
    const send = async (token: Token, useCache = true, repair = false) => {
      signal?.throwIfAborted();
      const headers: Record<string, string> = fresh || repair ? uncached(options.headers, repair) : { ...options.headers };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cached && useCache) headers['If-None-Match'] = cached.etag;
      const init: RequestInit = { method, signal, headers };
      if (options.keepalive) init.keepalive = true;
      if (fresh || repair) init.cache = repair ? 'reload' : 'no-store';
      if (body !== undefined) init.body = JSON.stringify(body);
      if (!options.finishResponse || !signal) return this.fetchBound(`/vela/v0${path}`, init, token, options.mark);
      const request = new AbortController();
      const abort = () => request.abort();
      signal.addEventListener('abort', abort, { once: true });
      try {
        return await this.fetchBound(`/vela/v0${path}`, { ...init, signal: request.signal }, token, options.mark);
      } finally {
        signal.removeEventListener('abort', abort);
      }
    };
    let response = await send(tokens, true, repair);
    // A native response reads its status and headers from the platform on every access: once each.
    let status = response.status;
    // An expired Studio preview token is not the session's: no token rotation for it.
    if (status === 401 && tokens && retryAuth && !(options.headers?.['X-Vela-Screen-Preview'] && await previewRefused(response))) {
      options.mark?.('http_auth_refresh');
      tokens = await abortable(this.refresh(tokens), signal);
      signal?.throwIfAborted();
      response = await send(tokens, false, repair);
      status = response.status;
    }
    if (status === 304 && cached && (!tokens || key === this.cacheKey(tokens, identity))) return cached.body as T;
    if (status === 304 && method === 'GET' && !repair) {
      repair = true;
      response = await send(tokens, false, true);
      status = response.status;
    }
    if (status < 200 || status >= 300) throw await this.failure(response, signal);
    // A mutation may answer with no body (favourites, multiview ends).
    if (status === 204 && !options.accepts) return undefined as T;
    const reading = performance.now();
    const decode = async (reply: Response): Promise<T> => {
      const value = await reply.json() as T;
      if (options.accepts && !options.accepts(value)) throw new SyntaxError('Unreadable JSON response');
      return value;
    };
    let value: T;
    try {
      value = await decode(response);
    } catch (error) {
      signal?.throwIfAborted();
      // A native or browser cache can return a damaged body as a successful HTTP response.
      // Replace it with a network read, without our validator or the HTTP stack's.
      if (method !== 'GET' || repair) throw error;
      if (cached && cache.get(key) === cached) {
        cache.delete(key);
        if (persistent) persistentDelete(key);
      }
      response = await send(tokens, false, true);
      if (!response.ok) throw await this.failure(response, signal);
      value = await decode(response);
    }
    if (path.startsWith('/live/')) guideModelTrace('body', Math.round(performance.now() - reading));
    if (!options.finishResponse) signal?.throwIfAborted();
    if (!cacheable) return value;
    const headers = response.headers;
    const etag = headers.get('etag');
    // A refresh may change policy: do not store under the old identity.
    const sameIdentity = !tokens || key === this.cacheKey(tokens, identity);
    // A partial answer (a title still being filled) says no-store: it is never kept or revalidated.
    const storable = !/(^|,)\s*no-store\s*(,|$)/i.test(headers.get('cache-control') ?? '');
    if (etag && sameIdentity && storable) {
      const entry = { etag, body: value };
      if (guideListings) cache.delete(key);
      cache.set(key, entry);
      if (guideListings && cache.size > GUIDE_ETAG_LIMIT) cache.delete(cache.keys().next().value!);
      if (persistent) persistentWrite(key, entry);
    } else if (!storable) {
      cache.delete(key);
      if (persistent) persistentDelete(key);
    }
    return value;
  }

  /**
   * An authenticated binary GET (a trickplay sheet), revalidated with `etag`: the bytes, or
   * `unchanged` on 304, or null when the server has no such resource (404). Never cached here.
   */
  async bytes(path: string, etag?: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; mimeType: string; etag?: string } | 'unchanged' | null> {
    signal?.throwIfAborted();
    let tokens = await abortable(this.credentials.get(), signal);
    if (!tokens) throw new Error('Sign in required');
    const send = (token: Token, revalidate: boolean) =>
      this.fetchBound(`/vela/v0${path}`, { method: 'GET', signal, headers: revalidate && etag ? { 'If-None-Match': etag } : {} }, token);
    let response = await send(tokens, true);
    if (response.status === 401) {
      tokens = await abortable(this.refresh(tokens), signal);
      signal?.throwIfAborted();
      response = await send(tokens, true);
    }
    if (response.status === 304 && etag) return 'unchanged';
    if (response.status === 404) return null;
    if (!response.ok) throw await this.failure(response, signal);
    const bytes = new Uint8Array(await response.arrayBuffer());
    signal?.throwIfAborted();
    return { bytes, mimeType: response.headers.get('content-type') ?? '', ...(response.headers.get('etag') ? { etag: response.headers.get('etag')! } : {}) };
  }

  /** Replace the current viewer while holding the same cross-window lock as token refresh. */
  replaceSession<T>(work: () => Promise<T>): Promise<T> {
    return acrossWindows(`vela-refresh:${this.origin}`, work);
  }

  /**
   * Rotate the session's tokens once, shared by every request that found them rejected. Session
   * restoration asks with `restore`: one attempt that always reaches the server, because the
   * caller paces its own retries (and the viewer's Retry must really ask again).
   */
  refresh(tokens: V.Tokens, restore = false): Promise<V.Tokens> {
    if (!this.refreshing) {
      this.refreshing = acrossWindows(`vela-refresh:${this.origin}`, () => this.rotate(tokens, restore)).finally(() => {
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  private async rotate(tokens: V.Tokens, restore: boolean): Promise<V.Tokens> {
    const current = await this.credentials.get();
    if (current && current.refreshToken !== tokens.refreshToken) return current;
    if (!current) throw new Error('Session ended');
    const failed = this.refreshFailure;
    if (!restore && failed?.token === current.refreshToken && Date.now() < failed.until) throw failed.error;
    const token = current.refreshToken;
    let next: V.Tokens | undefined;
    let freshKeyAsked = false;
    for (let attempt = 0; attempt < (restore ? 1 : 3); attempt++) {
      try {
        // One key per refresh token: two requests rotating the same token (a retry, another window
        // that raced this one) are the same operation to the server, never a reuse of a rotated
        // token. Only a key the server cannot answer for is replaced, deterministically, so other
        // windows that hit the same dead key converge on the same new one.
        next = await this.refreshOnce({ refreshToken: token, device: this.credentials.device, idempotencyKey: this.refreshKey(token) });
        break;
      } catch (error) {
        if (refusesSession(error)) {
          this.spentRefreshKeys.delete(token);
          await this.forgetRejected(current);
          throw error;
        }
        if (deadKey(error)) {
          this.spendRefreshKey(token);
          // The server will never replay that key: one immediate ask under the new key, even for
          // a restore, because the 409 itself proves the server is answering.
          if (!freshKeyAsked) {
            freshKeyAsked = true;
            attempt--;
            continue;
          }
        }
        const delay = retryDelay(error, attempt);
        if (restore || delay === undefined) {
          this.refreshFailure = { token, error, until: Date.now() + (serverWait(error) || REFRESH_FAILURE_HOLD_MS) };
          throw error;
        }
        await new Promise<void>(resolve => setTimeout(resolve, delay));
      }
    }
    if (!next) throw new Error('Refresh unavailable');
    this.refreshFailure = undefined;
    this.spentRefreshKeys.delete(token);
    const latest = await this.credentials.get();
    if (!latest || latest.refreshToken !== current.refreshToken) throw new Error('Session changed during refresh');
    await this.credentials.set(next);
    // A saved profile takes no other viewer's session. Tokens it did not keep would leave the spent
    // ones asking for ever behind a loading screen, so the profile signs in again instead.
    if ((await this.credentials.get())?.refreshToken !== next.refreshToken) {
      await this.forgetRejected(current);
      throw new VelaError({ class: 'auth', code: 'viewer_changed', message: 'Sign in again.', retry: { allowed: false } }, 401);
    }
    return next;
  }

  /** One refresh request, abandoned when the server does not answer in time (a held socket never ends on Android). */
  private async refreshOnce(request: V.RefreshRequest): Promise<V.Tokens> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REFRESH_ATTEMPT_TIMEOUT_MS);
    try {
      return await this.request<V.Tokens>('POST', '/auth/refresh', request, { auth: false, signal: abort.signal });
    } catch (error) {
      // The same key asks again next time: the server may finish this rotation without us (Ether
      // completes an abandoned refresh) and then replays its tokens. A new key would reuse a token
      // it already rotated. A server that kept the key without finishing says so with a 409.
      if (abort.signal.aborted) throw new Error(`The server did not answer within ${REFRESH_ATTEMPT_TIMEOUT_MS / 1000} seconds`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private refreshKey(token: string): string {
    return refreshIdempotencyKey(token, this.spentRefreshKeys.get(token) ?? 0);
  }

  private spendRefreshKey(token: string): void {
    this.spentRefreshKeys.set(token, (this.spentRefreshKeys.get(token) ?? 0) + 1);
  }

  /** The server rejected this session: clear it, unless a newer one already replaced it. */
  private async forgetRejected(rejected: V.Tokens): Promise<void> {
    const latest = await this.credentials.get();
    if (latest?.refreshToken !== rejected.refreshToken) return;
    await this.credentials.set(null);
    this.lastTokens = undefined;
    this.cache.clear();
    this.guideCache.clear();
    this.onSessionRejected?.();
  }

  private cacheKey(tokens: Token, path: string): string {
    const viewer = tokens?.viewer.id ?? '';
    const policy = tokens?.viewer.policyRevision ?? '';
    return JSON.stringify([this.origin, viewer, policy, this.capabilityContext, 0, path]);
  }

  private async failure(response: Response, signal?: AbortSignal): Promise<VelaError> {
    let detail: V.ProtocolError;
    try {
      const answer = await response.json() as V.ErrorResponse & Partial<V.ReminderSnapshot> & { detail?: { session?: V.DiscSession } & Partial<V.ReminderSnapshot> };
      if (!answer?.error) throw new Error('Missing protocol error');
      detail = answer.error;
      if (response.status === 409 && detail.code === 'stale_revision' && answer.detail?.session) {
        detail = { ...detail, details: { ...detail.details, session: answer.detail.session } };
      } else if (response.status === 409 && detail.code === 'reminder_stale') {
        const snapshot = answer.detail ?? answer;
        if (snapshot.items) detail = { ...detail, details: { revision: snapshot.revision, now: snapshot.now, items: snapshot.items } };
      }
    } catch {
      signal?.throwIfAborted();
      detail = {
        class: 'transient',
        code: 'http_error',
        message: `Server returned ${response.status}`,
        retry: { allowed: false },
      };
    }
    return new VelaError(detail, response.status, response.headers.get('retry-after'));
  }

  /** Addresses already checked: the URL parser is JavaScript in React Native, and a playing session asks the
   * same few addresses every second. */
  private readonly bound = new Map<string, string>();

  private boundURL(path: string): string {
    const known = this.bound.get(path);
    if (known !== undefined) return known;
    const url = new URL(path, `${this.origin}/`);
    const inside = url.origin === this.origin && url.pathname.startsWith('/vela/v0/');
    if (!inside) throw new Error('Request outside bound server');
    if (this.bound.size >= 64) this.bound.delete(this.bound.keys().next().value!);
    this.bound.set(path, url.href);
    return url.href;
  }

  private fetchBound(path: string, init: RequestInit, token: Token, mark?: (event: string) => void): Promise<Response> {
    const headers: Record<string, string> = { ...init.headers as Record<string, string> };
    if (token) {
      this.lastTokens = token;
      headers.Authorization = `Bearer ${token.accessToken}`;
      headers['X-Vela-Device-Id'] = this.credentials.device.id;
    }
    const url = this.boundURL(path);
    mark?.('http_dispatch');
    return fetch(url, { ...init, redirect: 'error', headers });
  }

  /**
   * A JSON request under /vela/v0 for a page being unloaded, authorised as the last request was
   * (`fetchBound`), since nothing can await credentials by then. Null before any authorised request.
   */
  unloadRequest(path: string, body: unknown, method: 'POST' | 'DELETE' = 'POST'): UnloadRequest | null {
    const tokens = this.lastTokens;
    if (!tokens) return null;
    return { url: this.boundURL(`/vela/v0${path}`), method, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.accessToken}`, 'X-Vela-Device-Id': this.credentials.device.id } };
  }

  /** The path under /vela/v0 of a URL inside the bound server, or undefined outside it. */
  boundPath(href: string): string | undefined {
    try {
      const url = new URL(href, `${this.origin}/`);
      if (url.origin !== this.origin || !url.pathname.startsWith('/vela/v0/')) return undefined;
      return `${url.pathname.slice('/vela/v0'.length)}${url.search}`;
    } catch { return undefined; }
  }
}

/**
 * Request headers that keep every HTTP cache between us and the server out of a fresh read. The
 * browser honours `cache: 'no-store'` without adding author headers to its CORS preflight.
 * Expo's native fetch drops that option, so its HTTP cache needs explicit request directives.
 * Strip caller-supplied validators in either case.
 */
function uncached(headers: Record<string, string> = {}, repair = false): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(if-none-match|if-modified-since|if-match|if-unmodified-since|if-range|cache-control|pragma)$/i.test(name)));
  return typeof document === 'undefined'
    ? { ...kept, 'Cache-Control': repair ? 'no-cache' : 'no-cache, no-store', Pragma: 'no-cache' }
    : kept;
}

/** Whether a 401 is Ether refusing the preview token (problem code preview_expired). */
async function previewRefused(response: Response): Promise<boolean> {
  try { return ((await response.clone().json()) as V.ErrorResponse)?.error?.code === 'preview_expired'; } catch { return false; }
}

type CacheEntry = { etag: string; body: unknown };
interface SessionCache { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const storage = (): SessionCache | undefined => {
  try { return (globalThis as typeof globalThis & { sessionStorage?: SessionCache }).sessionStorage; } catch { return undefined; }
};
const persistentKey = (key: string) => `vela.bootstrap.${refreshIdempotencyKey(key)}`;
function persistentRead(key: string): CacheEntry | null | undefined {
  try {
    const saved = storage()?.getItem(persistentKey(key));
    if (saved == null) return undefined;
    const parsed = JSON.parse(saved) as { key?: unknown; entry?: CacheEntry };
    if (parsed.key === key && typeof parsed.entry?.etag === 'string' && Object.hasOwn(parsed.entry, 'body')) return parsed.entry;
  } catch { /* Storage is an optional reload optimization. */ }
  persistentDelete(key);
  return null;
}
function persistentWrite(key: string, entry: CacheEntry): void {
  try { storage()?.setItem(persistentKey(key), JSON.stringify({ key, entry })); } catch { /* Private/quota-limited browsers keep the memory cache. */ }
}
function persistentDelete(key: string): void {
  try { storage()?.removeItem(persistentKey(key)); } catch { /* Optional storage. */ }
}

/** One refresh request waits this long for the server's answer (Ether finishes auth work within 15 s). */
export const REFRESH_ATTEMPT_TIMEOUT_MS = 15_000;
/** After a failed refresh, requests mid-session wait this long (or the server's stated wait) before asking again. */
export const REFRESH_FAILURE_HOLD_MS = 5_000;

/**
 * Whether a refresh answer ends the session for good: the server refused the refresh token
 * (401/403, or an auth-class error). Everything else (5xx, 503, timeouts, no network) is transient.
 */
export function refusesSession(error: unknown): boolean {
  return error instanceof VelaError && (error.status === 401 || error.status === 403 || error.detail.class === 'auth');
}

/** The wait the server asked for (Retry-After or retry.afterSeconds), in milliseconds; 0 when none. */
export function serverWait(error: unknown): number {
  if (!(error instanceof VelaError)) return 0;
  const header = error.retryAfter ? Number(error.retryAfter) : 0;
  const headerDelay = Number.isFinite(header) && header > 0 ? header * 1000 : 0;
  const after = error.detail.retry?.afterSeconds ?? 0;
  return Math.max(headerDelay, Number.isFinite(after) && after > 0 ? after * 1000 : 0);
}

/**
 * Whether the server cannot say what became of a refresh under this idempotency key and will never
 * replay it (409 mutation_outcome_unknown, retry not allowed): only a new key helps. With retry
 * allowed the original attempt is still running, and the same key is asked again after its wait.
 */
export function deadKey(error: unknown): boolean {
  return error instanceof VelaError && error.detail.code === 'mutation_outcome_unknown' && error.detail.retry?.allowed !== true;
}

/** How long to wait before the next refresh attempt, or undefined when the server forbids another. */
function retryDelay(error: unknown, attempt: number): number | undefined {
  const policy = error instanceof VelaError ? error.detail.retry : undefined;
  const maxAttempts = policy?.maxAttempts;
  const limit = maxAttempts && Number.isFinite(maxAttempts) ? Math.max(1, Math.min(3, Math.floor(maxAttempts))) : 3;
  const delay = Math.max(1000 * 2 ** attempt, serverWait(error));
  if (policy?.allowed === false || attempt + 1 >= limit || !Number.isFinite(delay) || delay > 30000) return undefined;
  return delay;
}

/** Abort one waiter without canceling token rotation shared by other requests. */
function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason ?? new Error('Request aborted'));
    };
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      value => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) abort();
        else resolve(value);
      },
      error => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

/**
 * A stable, non-reversible idempotency key for rotating one refresh token (two FNV-1a 64 passes).
 * `generation` counts the keys already spent on rotations whose outcome the server lost.
 */
export function refreshIdempotencyKey(refreshToken: string, generation = 0): string {
  const input = generation > 0 ? `${refreshToken}\u0000${generation}` : refreshToken;
  const pass = (seed: bigint) => {
    let hash = seed;
    for (let i = 0; i < input.length; i++) {
      hash ^= BigInt(input.charCodeAt(i));
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return hash.toString(16).padStart(16, '0');
  };
  return `refresh-${pass(0xcbf29ce484222325n)}${pass(0x84222325cbf29ce4n)}`;
}
