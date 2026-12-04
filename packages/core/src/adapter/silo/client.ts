import type { Credentials } from '..';
import type * as V from '../../wire';
import { VelaError } from '../errors';
import type { ViewerProfile } from '../capabilities';
import { acrossWindows } from '../../session/lock';

interface Account { id: string; username: string }
export interface SiloTokens extends V.Tokens { siloProfileToken?: string; siloAccount?: Account }
interface Profile { id: string; name: string; is_primary: boolean; has_pin: boolean; is_child?: boolean }
interface Refreshed { access_token: string; refresh_token: string; expires_in: number }
interface Login extends Refreshed { user: Account }

export function siloError(status: number, code: string, message: string, retryAfter: string | null = null) {
  const kind = status === 401 ? 'auth' : status === 403 ? 'policy' : status === 404 ? 'not-found' : 'request';
  return new VelaError({ class: kind, code, message, retry: { allowed: status === 429 || status >= 500 } }, status, retryAfter);
}

const refreshing = new Map<string, Promise<unknown>>();

export class SiloClient {
  readonly api: URL;

  constructor(base: string, private readonly credentials: Credentials, private readonly rejected: () => void) {
    this.api = new URL(base.replace(/\/$/, '') + '/api/v2/');
  }

  /** Silo's media and artwork references carry their own short-lived grants. */
  media(raw: string): string {
    const url = new URL(raw, this.api);
    const prefix = this.api.pathname;
    // Upstream emits root-relative references even behind a mounted reverse proxy.
    if (prefix !== '/api/v2/' && url.origin === this.api.origin && url.pathname.startsWith('/api/v2/')) {
      url.pathname = prefix.slice(0, -'/api/v2/'.length) + url.pathname;
    }
    if (url.origin !== this.api.origin || !url.pathname.startsWith(prefix) || url.username || url.password || url.hash) {
      throw siloError(400, 'invalid_silo_media_url', 'Media URL is outside the Silo server');
    }
    return url.href;
  }

  private async send<T>(path: string, method: string, body?: unknown, tokens?: V.Tokens, signal?: AbortSignal): Promise<T> {
    const url = new URL(path, this.api);
    if (url.origin !== this.api.origin || !url.pathname.startsWith(this.api.pathname)) {
      throw siloError(400, 'invalid_silo_url', 'Request is outside the Silo server');
    }
    const device = this.credentials.device;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET' || tokens) {
      headers['X-Silo-Device-Id'] = device.id;
      headers['X-Silo-Device-Platform'] = device.platform;
      if (/^[\x20-\x7e]+$/.test(device.name)) headers['X-Silo-Device-Name'] = device.name;
    }
    if (tokens) {
      headers.Authorization = `Bearer ${tokens.accessToken}`;
      if (tokens.viewer.policyRevision === 'silo-profile') headers['X-Profile-Id'] = tokens.viewer.id;
      const profileToken = (tokens as SiloTokens).siloProfileToken;
      if (profileToken) headers['X-Profile-Token'] = profileToken;
      if (path.startsWith('home/') || /^library\/[^/]+\/(sections|layout)/.test(path)) {
        headers['X-Silo-Client-Family'] = device.platform === 'web' ? 'web' : device.platform === 'tvos' || device.platform === 'androidtv' ? 'tv' : 'mobile';
      }
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url.href, { method, headers, signal, redirect: 'error', credentials: 'omit',
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      const problem = await response.json().catch(() => undefined) as { type?: string; title?: string } | undefined;
      const code = typeof problem?.type === 'string' ? problem.type.split('/').pop() : undefined;
      throw siloError(response.status, code || 'silo_http_error', problem?.title || `Server returned ${response.status}`, response.headers.get('retry-after'));
    }
    if (response.status === 204) return undefined as T;
    const value = await response.text();
    return (value ? JSON.parse(value) : undefined) as T;
  }

  public<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return this.send<T>(path, method, body);
  }

  async request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    const stored = await this.credentials.get();
    if (!stored || !stored.viewer.policyRevision.startsWith('silo-')) throw siloError(401, 'sign_in_required', 'Sign in required');
    const tokens = Date.parse(stored.expiresAt) <= Date.now() + 15_000 ? await this.refresh(stored) : stored;
    try {
      return await this.send<T>(path, method, body, tokens, signal);
    } catch (error) {
      if (!(error instanceof VelaError) || error.status !== 401) throw error;
      return this.send<T>(path, method, body, await this.refresh(tokens), signal);
    }
  }

  private pair(answer: Refreshed, viewer: V.Viewer): V.Tokens {
    return { accessToken: answer.access_token, refreshToken: answer.refresh_token,
      expiresAt: new Date(Date.now() + answer.expires_in * 1000).toISOString(), viewer };
  }

  private async viewer(tokens: V.Tokens, account: Account, preferred?: string): Promise<V.Viewer> {
    const { items } = await this.send<{ items: Profile[] }>('profiles', 'GET', undefined, tokens);
    const profile = items.find(item => item.id === preferred)
      ?? items.find(item => item.is_primary) ?? items[0];
    return profile
      ? { id: profile.id, name: profile.name, policyRevision: 'silo-profile' }
      : { id: account.id, name: account.username, policyRevision: 'silo-account' };
  }

  async loginResult(answer: Login, profileId?: string, profileToken?: string): Promise<V.Tokens> {
    const account = answer.user;
    const tokens = this.pair(answer, { id: account.id, name: account.username, policyRevision: 'silo-account' });
    const viewer = await this.viewer(tokens, account, profileId);
    const result: SiloTokens = { ...tokens, viewer, siloAccount: account,
      ...(profileId === viewer.id && profileToken ? { siloProfileToken: profileToken } : {}) };
    return result;
  }

  async profiles(): Promise<ViewerProfile[]> {
    const { items } = await this.request<{ items: Profile[] }>('profiles');
    return items.map(profile => ({ id: profile.id, name: profile.name, protected: profile.has_pin, restricted: profile.is_child }));
  }

  async selectProfile(id: string, pin?: string): Promise<V.Tokens> {
    const profile = (await this.profiles()).find(item => item.id === id);
    if (!profile) throw siloError(404, 'profile_not_found', 'This profile is unavailable');
    let proof: string | undefined;
    if (profile.protected) {
      if (!pin) throw siloError(403, 'pin_required', 'Enter this profile’s PIN');
      const answer = await this.request<{ valid: boolean; profile_token?: string }>(
        `profiles/${encodeURIComponent(id)}/verify-pin`, 'POST', { pin },
      );
      if (!answer.valid || !answer.profile_token) throw siloError(403, 'invalid_pin', 'That profile PIN was not accepted');
      proof = answer.profile_token;
    }
    const current = await this.credentials.get();
    if (!current) throw siloError(401, 'sign_in_required', 'Sign in required');
    const result: SiloTokens = { ...current, viewer: { id, name: profile.name, policyRevision: 'silo-profile' },
      siloProfileToken: proof };
    return result;
  }

  async validate(): Promise<V.Tokens | null> {
    const stored = await this.credentials.get();
    if (!stored || !stored.viewer.policyRevision.startsWith('silo-')) return null;
    try {
      const account = await this.request<Account>('account/me');
      const current = await this.credentials.get();
      if (!current) return null;
      const viewer = await this.viewer(current, account, current.viewer.id);
      const after = await this.credentials.get();
      if (after?.accessToken !== current.accessToken) return after;
      if (viewer.id !== current.viewer.id) throw siloError(403, 'profile_not_found', 'This profile is unavailable');
      const next: SiloTokens = { ...current, viewer, siloAccount: account };
      await this.credentials.set(next);
      return next;
    } catch (error) {
      if (error instanceof VelaError && error.status === 401 && !await this.credentials.get()) return null;
      throw error;
    }
  }

  private async refresh(stale: V.Tokens): Promise<V.Tokens> {
    const key = `vela-silo-refresh:${this.api.href}`;
    const work = (refreshing.get(key) ?? Promise.resolve()).catch(() => {}).then(() =>
      acrossWindows(key, () => this.rotate(stale)));
    refreshing.set(key, work);
    try { return await work; } finally {
      if (refreshing.get(key) === work) refreshing.delete(key);
    }
  }

  private async rotate(stale: V.Tokens): Promise<V.Tokens> {
    const current = await this.credentials.get();
    if (!current) throw siloError(401, 'sign_in_required', 'Sign in required');
    if (current.accessToken !== stale.accessToken) return current;
    let answer: Refreshed;
    try {
      answer = await this.public<Refreshed>('auth/refresh', 'POST', { refresh_token: stale.refreshToken });
    } catch (error) {
      if (error instanceof VelaError && error.status === 401 && (await this.credentials.get())?.accessToken === stale.accessToken) {
        await this.credentials.set(null);
        this.rejected();
      }
      throw error;
    }
    const latest = await this.credentials.get();
    if (!latest || latest.accessToken !== stale.accessToken) throw siloError(401, 'session_changed', 'The session changed');
    const next = { ...latest, ...this.pair(answer, latest.viewer) };
    await this.credentials.set(next);
    return next;
  }
}
