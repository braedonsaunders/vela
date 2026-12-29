import { VelaError } from '../errors';
import { probeEther } from '../probe';
import { exchangePlexAccount } from '../ether/plex';
import type { Device, Tokens } from '../../wire';
import { createPlexPin, pollPlexPin, discoverPlexServers, plexAccount, plexHeaders, plexHomeUsers, switchPlexHomeUser, type PlexPin, type PlexDevice, type PlexHomeUser, type PlexResource } from './auth';
import { PlexApproval, validPlexPin } from './approval';
import { plexProfileChoices, plexServerTokens, plexViewer, type PlexProfileChoice } from './home';
import { timeoutSignal } from '../../protocol/timeout';

/** A discovered server as the viewer chooses it: names and connection kinds only. */
export type PlexConnectionKind = 'relay' | 'secure-direct' | 'secure' | 'local' | 'remote';
export interface PlexChoice { id: string; name: string; owned: boolean; connection: PlexConnectionKind; recommended: boolean }
export type PlexLinkState = 'waiting' | 'profiles' | 'linked' | 'expired' | 'failed';
export type { PlexProfileChoice };

const secure = (uri: string) => uri.startsWith('https://');
const direct = (uri: string) => { try { return new URL(uri).hostname.endsWith('.plex.direct'); } catch { return false; } };
const kind = (c: PlexResource['connections'][number]): PlexConnectionKind =>
  c.relay ? 'relay' : secure(c.uri) ? (direct(c.uri) ? 'secure-direct' : 'secure') : c.local ? 'local' : 'remote';

/**
 * plex.tv PIN linking (plex.tv/link) and server discovery. The account token lives here, in memory,
 * for the duration of one link. A directly linked Plex server stores its own token, and the account
 * token beside it only so the device can switch Plex Home members later (never sent to the server);
 * an Ether server exchanges the account token for its own session and keeps neither.
 */
/**
 * The origin of one of a server's published connections, if it is one to read: an http(s) address
 * with a host, no credentials, path, query or fragment, whose scheme is the protocol plex.tv
 * published for it, and which is one of this resource's own connections.
 */
export function candidateOrigin(resource: PlexResource, connection: PlexResource['connections'][number]): string | undefined {
  if (!resource.connections.includes(connection)) return undefined;
  let url: URL;
  try { url = new URL(connection.uri); } catch { return undefined; }
  const scheme = url.protocol.slice(0, -1);
  if ((scheme !== 'http' && scheme !== 'https') || !url.hostname || url.username || url.password) return undefined;
  if (url.pathname !== '/' || url.search || url.hash) return undefined;
  if (connection.protocol && connection.protocol !== scheme) return undefined;
  return url.origin;
}

/** An https address on Plex's own per-server certificate domain. */
export function plexDirect(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.hostname.endsWith('.plex.direct');
  } catch { return false; }
}

export class PlexLink {
  private pin?: { code: string; browserPin?: PlexPin };
  private approval?: PlexApproval;
  private account?: { token: string; viewer: Tokens['viewer'] };
  private resources: PlexResource[] = [];
  private exchangeKeys = new Map<string, string>();
  /** A Plex Home's members, between the PIN's approval and the viewer's choice of who signs in. */
  private home?: { token: string; users: PlexHomeUser[] };
  constructor(private readonly device: PlexDevice, private readonly onForeground?: (poll: () => void) => () => void) {}

  async start(): Promise<{ code: string; expiresAt: string; approvalUrl?: string }> {
    this.cancel();
    if (this.onForeground) {
      const approval = new PlexApproval(this.device, this.onForeground);
      this.approval = approval;
      const info = await approval.start();
      if (this.approval === approval) this.pin = { code: info.code };
      return info;
    }
    const pin = await createPlexPin(this.device);
    if (!validPlexPin(pin)) throw new Error('Plex returned an invalid link code');
    this.pin = { code: pin.code, browserPin: { id: pin.id, code: pin.code, expiresAt: pin.expiresAt } };
    return { code: pin.code, expiresAt: pin.expiresAt };
  }
  /** `at` is the foundation's clock for the browser's short PIN. */
  async poll(code: string, at: number): Promise<PlexLinkState> {
    if (this.account && this.pin?.code === code) return 'linked';
    if (this.home && this.pin?.code === code) return 'profiles';
    const pin = this.pin;
    if (!pin || pin.code !== code) return 'failed';
    let token: string | undefined;
    if (this.approval) {
      const result = await this.approval.wait();
      if (this.pin !== pin || result.state === 'cancelled') return 'failed';
      this.approval = undefined;
      if (result.state === 'expired') { this.cancel(); return 'expired'; }
      if (result.state === 'failed') throw result.error;
      if (result.state === 'approved') token = result.token;
    } else if (pin.browserPin) {
      if (at >= Date.parse(pin.browserPin.expiresAt)) { this.cancel(); return 'expired'; }
      try { token = (await pollPlexPin(this.device, pin.browserPin)).authToken; }
      catch (error) {
        if (this.pin !== pin) return 'failed';
        // plex.tv forgets an expired PIN.
        if (error instanceof VelaError && error.detail.code === 'plex_pin_expired') { this.cancel(); return 'expired'; }
        throw error;
      }
    }
    if (this.pin !== pin) return 'failed';
    if (!token) return 'waiting';
    // A Plex Home asks who is watching first: each member sees the servers shared with them.
    const users = await plexHomeUsers(this.device, token).catch(() => []);
    if (this.pin !== pin) return 'failed';
    if (users.length > 1) { this.home = { token, users }; return 'profiles'; }
    await this.become(token);
    return this.pin === pin ? 'linked' : 'failed';
  }
  /** The Home's members, while the viewer chooses one. */
  profiles(code: string): PlexProfileChoice[] {
    if (!this.home || this.pin?.code !== code) return [];
    return plexProfileChoices(this.home.users);
  }
  /** Sign in as one member of the Home (with their PIN if they keep one): their servers, their token. */
  async chooseProfile(code: string, id: string, pin?: string): Promise<PlexLinkState> {
    const home = this.home, link = this.pin;
    const user = home?.users.find(u => u.uuid === id);
    if (!home || !link || link.code !== code || !user) throw new Error('Link Plex again to choose a profile');
    const switched = await switchPlexHomeUser(this.device, home.token, id, pin);
    if (this.home !== home || this.pin !== link) return 'failed';
    await this.become(switched.authToken);
    if (this.pin !== link) return 'failed';
    this.home = undefined;
    return 'linked';
  }
  private async become(token: string): Promise<void> {
    const pin = this.pin;
    const [resources, account] = await Promise.all([discoverPlexServers(this.device, token), plexAccount(this.device, token)]);
    if (this.pin !== pin) return;
    this.resources = resources.filter(r => r.accessToken && r.clientIdentifier && r.connections.length);
    this.account = { token, viewer: plexViewer(account) };
  }
  /** Refresh the newly linked account's view: plex.tv can lag the PIN approval. */
  async refreshServers(code: string): Promise<void> {
    const account = this.account;
    if (!account || this.pin?.code !== code) return;
    const resources = await discoverPlexServers(this.device, account.token);
    if (this.account === account && this.pin?.code === code) {
      this.resources = resources.filter(r => r.accessToken && r.clientIdentifier && r.connections.length);
    }
  }
  async hasEtherServer(code: string, pageSecure: boolean): Promise<boolean> {
    if (!this.account || this.pin?.code !== code) return false;
    const origins = [...new Set(this.resources.flatMap(r => this.reachable(r, pageSecure).map(c => new URL(c.uri).origin)))];
    const found = await Promise.all(origins.map(origin => probeEther(origin)));
    return found.some(Boolean);
  }
  servers(code: string, pageSecure: boolean): PlexChoice[] {
    if (!this.account || this.pin?.code !== code) return [];
    const usable = this.resources.map(r => ({ r, connections: this.reachable(r, pageSecure) })).filter(x => x.connections.length);
    const pick = usable.find(x => x.r.owned && secure(x.connections[0].uri) && !x.connections[0].relay) ?? usable[0];
    return usable.map(x => ({ id: x.r.clientIdentifier, name: x.r.name, owned: x.r.owned, connection: kind(x.connections[0]), recommended: x === pick }));
  }
  /** A secure page cannot read plain-HTTP servers. plex.direct HTTPS first, relays last. */
  private reachable(resource: PlexResource, pageSecure: boolean) {
    const rank = (c: PlexResource['connections'][number]) => c.relay ? 4 : secure(c.uri) && direct(c.uri) ? 0 : c.local ? 1 : secure(c.uri) ? 2 : 3;
    return resource.connections.filter(c => !pageSecure || secure(c.uri)).sort((a, b) => rank(a) - rank(b));
  }
  /**
   * The chosen server's addresses that prove to be it, best first: its own `/identity` names the
   * resource's machine identifier, read with redirects refused. Each address is read without a
   * token first. A browser cannot read a Plex Media Server's tokenless reply when the server limits
   * CORS to Plex Web (#86); it answers a request carrying its token for any origin. So a
   * `*.plex.direct` https address whose tokenless read failed at once (a blocked read, not a timeout
   * and not a reply naming another machine) is read once more with the server's token: Plex issues
   * that certificate to this server alone, so TLS has proved the host is it. Any other address (plain
   * http, or https under a domain of the owner's that may now lead elsewhere) never gets the token.
   */
  private async verifiedOrigins(resource: PlexResource, pageSecure: boolean): Promise<string[]> {
    const blocked: string[] = [];
    for (const connection of this.reachable(resource, pageSecure)) {
      const origin = candidateOrigin(resource, connection);
      if (!origin) continue;
      const read = await this.identity(origin, resource.clientIdentifier);
      if (read === 'match') return [origin];
      if (read === 'blocked' && plexDirect(origin)) blocked.push(origin);
    }
    for (const origin of blocked) {
      if (await this.identity(origin, resource.clientIdentifier, resource.accessToken) === 'match') return [origin];
    }
    return [];
  }

  private async identity(origin: string, machine: string, token?: string): Promise<'match' | 'other' | 'blocked' | 'unreachable'> {
    const signal = timeoutSignal(6000);
    try {
      const response = await fetch(`${origin}/identity`, {
        headers: token ? { ...plexHeaders(this.device), 'X-Plex-Token': token } : plexHeaders(this.device),
        redirect: 'error', credentials: 'omit', signal,
      });
      if (!response.ok) return 'other';
      const body = await response.json() as { MediaContainer?: { machineIdentifier?: string } };
      return body.MediaContainer?.machineIdentifier === machine ? 'match' : 'other';
    } catch {
      return signal.aborted ? 'unreachable' : 'blocked';
    }
  }

  /**
   * The chosen server's first connection that proves it is that server: its own `/identity`
   * must name the resource's machine identifier, read with redirects refused.
   */
  async choose(code: string, id: string, pageSecure: boolean, signIn: { device: Device; idempotencyKey: string }): Promise<{ kind: 'ether' | 'plex'; name: string; origin: string; origins: string[]; tokens: Tokens | null; accountToken?: string; machineIdentifier?: string; note?: string }> {
    const resource = this.resources.find(r => r.clientIdentifier === id);
    const account = this.account;
    if (!account || this.pin?.code !== code || !resource) throw new Error('Link Plex again to choose a server');
    const verified = await this.verifiedOrigins(resource, pageSecure);
    for (const origin of verified) {
      // This answer decides for good how the server is saved. A real Plex server refuses the read at once;
      // an Ether far away or just waking up may need longer than the usual three seconds.
      const ether = await probeEther(origin, 8000);
      if (this.account !== account || this.pin?.code !== code) throw new Error('Link Plex again to choose a server');
      const exchangeKey = this.exchangeKeys.get(id) ?? signIn.idempotencyKey;
      this.exchangeKeys.set(id, exchangeKey);
      if (ether && !ether.plexAccountSignIn) {
        // Older Ether is still a usable server. Keep the verified choice, but never treat the
        // Plex resource/account token as an Ether session; continue with its own sign-in methods.
        this.cancel();
        return { kind: 'ether', name: ether.name || resource.name || 'Ether', origin,
          origins: [origin], tokens: null, note: 'Plex sign-in needs Ether 0.3.16 or later' };
      }
      const tokens: Tokens = ether
        ? await exchangePlexAccount(origin, account.token, signIn.device, exchangeKey)
        : plexServerTokens(resource.accessToken, account.viewer);
      if (this.account !== account || this.pin?.code !== code) throw new Error('Link Plex again to choose a server');
      this.cancel();
      // Every address this server publishes, so a record added by one of them is recognised as this server.
      const origins = resource.connections.flatMap(c => { try { return [new URL(c.uri).origin]; } catch { return []; } });
      return { kind: ether ? 'ether' : 'plex', name: ether?.name || resource.name || 'Plex', origin, origins, tokens, ...(ether ? {} : { accountToken: account.token, machineIdentifier: resource.clientIdentifier }) };
    }
    throw new VelaError({ class: 'transient', code: 'plex_server_unreachable',
      message: 'This Plex server could not be reached from here', retry: { allowed: true } }, 503);
  }
  cancel(): void { this.approval?.cancel(); this.approval = undefined; this.pin = undefined; this.account = undefined; this.home = undefined; this.resources = []; this.exchangeKeys.clear(); }
}
