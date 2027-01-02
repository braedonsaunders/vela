/** plex.tv account credentials never enter a PMS request. Store returned secrets in the SecretStore. */
export interface PlexPin { id: number; code: string; expiresAt: string; authToken?: string }
export interface PlexResource { name: string; clientIdentifier: string; accessToken: string; owned: boolean;
  connections: { uri: string; local: boolean; relay: boolean; protocol: string }[] }
import { VelaError } from '../errors';
import type { Device } from '../../wire';
import { fetchBounded, readJsonBody } from '../../protocol/timeout';

/** This device as Plex names it: the client identifier, the name shown in Plex's devices and
 * dashboard, and the platform and device Plex picks a client profile (and so transcodes) from. */
export type PlexDevice = Pick<Device, 'id' | 'name' | 'platform' | 'appVersion' | 'model'>;

/** Vela's platform names (`Device.platform`) as Plex's own clients report them. */
const PLEX_PLATFORMS: Record<string, { platform: string; device: string }> = {
  ios: { platform: 'iOS', device: 'iPhone' },
  ipados: { platform: 'iOS', device: 'iPad' },
  tvos: { platform: 'tvOS', device: 'Apple TV' },
  android: { platform: 'Android', device: 'Android' },
  androidtv: { platform: 'Android', device: 'Android TV' },
  macos: { platform: 'macOS', device: 'Mac' },
  windows: { platform: 'Windows', device: 'Windows' },
  linux: { platform: 'Linux', device: 'Linux' },
  web: { platform: 'Web', device: 'Browser' },
};

export function plexHeaders(device: PlexDevice): Record<string, string> {
  if (!device.id) throw new Error('A stable Plex client identifier is required');
  const known = PLEX_PLATFORMS[device.platform] ?? PLEX_PLATFORMS.web!;
  return { Accept: 'application/json', 'X-Plex-Product': 'Vela', 'X-Plex-Version': device.appVersion || '0',
    'X-Plex-Client-Identifier': device.id, 'X-Plex-Platform': known.platform, 'X-Plex-Device': known.device,
    'X-Plex-Device-Name': device.name || 'Vela', ...(device.model && { 'X-Plex-Model': device.model }) };
}
/**
 * The headers a player sends with this device's media reads. Every player host (web, iOS, Android)
 * refuses a media authorization naming any header outside one fixed set
 * (modules/vela-player/web/engine/media-auth.ts), and X-Plex-Device and X-Plex-Model are not in
 * it: the server already knows the device from the client identifier, so media reads leave them out.
 */
export function plexMediaHeaders(device: PlexDevice): Record<string, string> {
  const { 'X-Plex-Device': _device, 'X-Plex-Model': _model, ...headers } = plexHeaders(device);
  return headers;
}
/** plex.tv no longer accepts the account token it was sent: only linking Plex again mends it. */
export class PlexAccountRefused extends Error {
  constructor() { super('Plex no longer accepts this sign-in. Link Plex again.'); this.name = 'PlexAccountRefused'; }
}
interface CloudOptions { timeoutMs?: number; signal?: AbortSignal }
async function cloud<T>(path: string, device: PlexDevice, method = 'GET', accountToken?: string, refused?: { code: string; message: string }, options?: CloudOptions): Promise<T> {
  const url = new URL(path, 'https://plex.tv');
  if (url.origin !== 'https://plex.tv' || !url.pathname.startsWith('/api/v2/')) throw new Error('Invalid Plex account endpoint');
  const init: RequestInit = { method, cache: 'no-store', redirect: 'error', credentials: 'omit',
    headers: { ...plexHeaders(device), ...(accountToken ? { 'X-Plex-Token': accountToken } : {}) } };
  const handle = async (response: Response, onCancel?: (cancel: () => void) => void): Promise<T> => {
    if (!response.ok && response.status === 401 && accountToken && !refused) throw new PlexAccountRefused();
    if (!response.ok) {
      const pinError = refused && [401, 403, 422].includes(response.status) ? refused : undefined;
      const expired = response.status === 404 && path.startsWith('/api/v2/pins/');
      throw new VelaError({
        class: pinError ? 'auth' : 'transient',
        code: pinError?.code ?? (expired ? 'plex_pin_expired' : 'plex_http_error'),
        message: pinError?.message ?? 'Plex is temporarily unavailable. Wait before trying again.',
        retry: { allowed: response.status === 429 || response.status >= 500 },
      }, response.status, response.headers.get('retry-after'));
    }
    return (await readJsonBody(response, onCancel)) as T;
  };
  if (options?.timeoutMs !== undefined || options?.signal !== undefined) {
    return fetchBounded(url.href, init, handle, options.timeoutMs, options.signal);
  }
  return handle(await fetch(url.href, init));
}
export function createPlexPin(device: PlexDevice, strong = false, options?: CloudOptions): Promise<PlexPin> {
  // Short PINs can be entered on plex.tv/link on another device; browser authorization uses a
  // strong PIN that is never typed by the viewer.
  return cloud(`/api/v2/pins?strong=${strong}`, device, 'POST', undefined, undefined, options);
}
export function plexAuthUrl(clientIdentifier: string, code: string): string {
  const query = new URLSearchParams({ clientID: clientIdentifier, code, 'context[device][product]': 'Vela' });
  return `https://app.plex.tv/auth/#!?${query}`;
}
export function pollPlexPin(device: PlexDevice, pin: Pick<PlexPin, 'id' | 'code'>, options?: CloudOptions): Promise<PlexPin> {
  return cloud(`/api/v2/pins/${encodeURIComponent(pin.id)}?code=${encodeURIComponent(pin.code)}`, device, 'GET', undefined, undefined, options);
}
export async function discoverPlexServers(device: PlexDevice, accountToken: string, options?: CloudOptions): Promise<PlexResource[]> {
  const resources = await cloud<(PlexResource & { provides: string })[]>('/api/v2/resources?includeHttps=1&includeRelay=1', device, 'GET', accountToken, undefined, options);
  if (!Array.isArray(resources)) return [];
  return resources.filter(r => r && typeof r.provides === 'string' && r.provides.split(',').includes('server') && Array.isArray(r.connections)).map(r => ({ ...r, connections: r.connections.filter(c => {
    try { const u = new URL(c.uri); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash; } catch { return false; }
  }).sort((a, b) => Number(b.protocol === 'https') - Number(a.protocol === 'https') || Number(a.relay) - Number(b.relay)) }));
}
export interface PlexAccount { id: number; uuid?: string; username: string; title?: string; friendlyName?: string }
export function plexAccount(device: PlexDevice, accountToken: string): Promise<PlexAccount> {
  return cloud('/api/v2/user', device, 'GET', accountToken);
}

/** A Plex Home member as plex.tv lists them (GET /api/v2/home/users). */
export interface PlexHomeUser { id: number; uuid: string; title: string; username?: string; thumb?: string; protected?: boolean; admin?: boolean; restricted?: boolean; guest?: boolean }
/** The members of the account's Plex Home; an account outside a Home has only itself (or none). */
export async function plexHomeUsers(device: PlexDevice, accountToken: string): Promise<PlexHomeUser[]> {
  const body = await cloud<{ users?: PlexHomeUser[] } | PlexHomeUser[]>('/api/v2/home/users', device, 'GET', accountToken);
  return (Array.isArray(body) ? body : body.users ?? []).filter(u => u && typeof u.uuid === 'string' && !!u.uuid && !u.guest);
}
/** Become another member of the Home: plex.tv answers with that member's own account token. */
export async function switchPlexHomeUser(device: PlexDevice, accountToken: string, uuid: string, pin?: string): Promise<PlexAccount & { authToken: string }> {
  const query = pin ? `?pin=${encodeURIComponent(pin)}` : '';
  const user = await cloud<PlexAccount & { authToken?: string; authenticationToken?: string }>(`/api/v2/home/users/${encodeURIComponent(uuid)}/switch${query}`, device, 'POST', accountToken,
    pin ? { code: 'invalid_pin', message: 'That Plex Home PIN was not accepted.' }
      : { code: 'pin_required', message: 'This Plex Home profile needs its PIN.' });
  const authToken = user.authToken ?? user.authenticationToken;
  if (typeof authToken !== 'string' || !authToken) throw new Error('Plex did not switch to this profile');
  return { ...user, authToken };
}
