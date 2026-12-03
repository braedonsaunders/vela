import type { SecretStore } from './index';
import { randomId } from '../protocol/id';
import type { SavedProfile, ViewerRoster, ViewerSelection } from './viewers';
import type { SiloTokens } from '../adapter/silo/client';

export type ServerKind = 'ether' | 'jellyfin' | 'emby' | 'plex' | 'silo';
export interface ServerRecord { id: string; name: string; kind: ServerKind; origin: string; basePath: string; machineIdentifier?: string }
interface Registry { selectedId: string; servers: ServerRecord[]; hiddenEtherOrigin?: string; etherIds?: Record<string, string> }
const registryKey = 'vela.servers';

function validMachineIdentifier(value: unknown, kind: ServerKind): string | undefined {
  if (value === undefined) return undefined;
  if (kind !== 'plex' || typeof value !== 'string' || !value || value.length > 128 || /\s/.test(value)) return null as unknown as string;
  return value;
}

/** Addresses are explicit viewer choices; user-info, query and fragment never belong in a server record. */
export function serverAddress(value: string, kind: ServerKind): { origin: string; basePath: string } {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /%(?:2e|2f|5c|25)/i.test(url.pathname) || url.pathname.includes('\\')) throw new Error('Invalid server address');
  const basePath = url.pathname.replace(/\/+$/, '') || '/';
  if (kind === 'plex' && basePath !== '/') throw new Error('Plex requires a server origin');
  return { origin: url.origin, basePath };
}

/**
 * Where Ether hosts the app, its server is implicit (ID `ether`), so old installs continue using the
 * existing session. A standalone app has no implicit server: every server, Ether included, is added.
 */
export class ServerRegistry {
  private dormantEther: ServerRecord[] = [];
  constructor(private readonly store: SecretStore, private readonly etherOrigin?: string) {}
  /** Ether servers can be added by address only where none is implicit. */
  get standalone(): boolean {
    return !this.etherOrigin;
  }
  canAddEther(url: string): boolean {
    if (this.standalone) return true;
    const address = serverAddress(url, 'ether');
    return address.origin === this.etherOrigin && address.basePath === '/';
  }

  private addable(kind: string): boolean {
    return ['jellyfin', 'emby', 'plex', 'silo'].includes(kind) || (kind === 'ether' && this.standalone);
  }
  read(): Registry {
    this.dormantEther = [];
    const implicit: ServerRecord[] = this.etherOrigin
      ? [{ id: 'ether', name: 'Vela', kind: 'ether', origin: this.etherOrigin, basePath: '/' }] : [];
    const raw = this.store.get(registryKey);
    if (!raw) return { selectedId: implicit[0]?.id ?? '', servers: implicit };
    const parsed = JSON.parse(raw) as Registry;
    if (!parsed || !Array.isArray(parsed.servers) || typeof parsed.selectedId !== 'string') throw new Error('Invalid server registry');
    const servers = parsed.hiddenEtherOrigin === this.etherOrigin ? [] : [...implicit];
    for (const item of parsed.servers) {
      if (!item || item.id === 'ether') continue;
      // A hosted/lab build uses its configured Ether, but must still open a
      // registry written by the standalone app. Keep those records for later.
      if (this.etherOrigin && item.kind === 'ether') { this.dormantEther.push(item); continue; }
      if (!/^[a-f0-9-]{36}$/.test(item.id) || !this.addable(item.kind) || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100) throw new Error('Invalid server record');
      const machineIdentifier = validMachineIdentifier(item.machineIdentifier, item.kind);
      if (machineIdentifier === null) throw new Error('Invalid server record');
      const address = serverAddress(item.origin + (item.basePath === '/' ? '' : item.basePath), item.kind);
      if (address.origin !== item.origin || address.basePath !== item.basePath || servers.some(s => s.id === item.id)) throw new Error('Invalid server record');
      servers.push({ id: item.id, name: item.name, kind: item.kind, ...address, ...(machineIdentifier ? { machineIdentifier } : {}) });
    }
    let hiddenEtherOrigin = typeof parsed.hiddenEtherOrigin === 'string' ? parsed.hiddenEtherOrigin : undefined;
    // Keep the host available as a sign-in destination if all other servers have been removed.
    if (!servers.length && implicit.length) {
      servers.push(...implicit);
      hiddenEtherOrigin = undefined;
    }
    const etherIds = parsed.etherIds && Object.fromEntries([...servers, ...this.dormantEther]
      .filter(record => record.kind === 'ether' && typeof parsed.etherIds?.[record.id] === 'string')
      .map(record => [record.id, parsed.etherIds![record.id]]));
    return { ...(etherIds && Object.keys(etherIds).length ? { etherIds } : {}), selectedId: servers.some(s => s.id === parsed.selectedId) ? parsed.selectedId : servers[0]?.id ?? '', servers, hiddenEtherOrigin };
  }
  private write(value: Registry): void {
    this.store.set(registryKey, JSON.stringify({ ...value, servers: [...value.servers, ...this.dormantEther] }));
  }
  get(id: string): ServerRecord {
    const record = this.read().servers.find(s => s.id === id);
    if (!record) throw new Error('Server not found');
    return record;
  }
  /** The record for this address, added once; a server reached again keeps its ID and session. */
  add(kind: ServerKind, name: string, url: string, machineIdentifier?: string): ServerRecord {
    const machine = validMachineIdentifier(machineIdentifier, kind);
    const hosted = kind === 'ether' && !this.standalone && this.canAddEther(url);
    if (!(hosted || this.addable(kind)) || !name.trim() || name.length > 100 || machine === null) throw new Error('Invalid server');
    const current = this.read(), address = serverAddress(url, kind);
    const known = current.servers.find(s => s.kind === kind && s.origin === address.origin && s.basePath === address.basePath);
    if (known) return known;
    const record: ServerRecord = { id: hosted ? 'ether' : randomId(), name: name.trim(), kind, ...address, ...(machine ? { machineIdentifier: machine } : {}) };
    this.write({ ...current, hiddenEtherOrigin: hosted ? undefined : current.hiddenEtherOrigin, servers: [...current.servers, record] });
    return record;
  }
  upgradeSilo(previous: ServerRecord, name: string, url: string): boolean {
    const current = this.read();
    const address = serverAddress(url, 'silo');
    if (!current.servers.some(record => JSON.stringify(record) === JSON.stringify(previous))
      || (previous.kind !== 'jellyfin' && previous.kind !== 'emby')
      || current.servers.some(record => record.kind === 'silo' && record.origin === address.origin && record.basePath === address.basePath)) return false;
    const next: ServerRecord = { id: previous.id, name, kind: 'silo', ...address };
    this.write({ ...current, servers: current.servers.map(record => record.id === next.id ? next : record) });
    return true;
  }
  select(id: string): void {
    const current = this.read();
    if (!current.servers.some(s => s.id === id)) throw new Error('Server not found');
    this.write({ ...current, selectedId: id });
  }
  /** A record's proven address and name replace the ones it was added with; its ID and session stay. */
  relocate(id: string, name: string, url: string, machineIdentifier?: string): ServerRecord {
    const current = this.read(), known = current.servers.find(s => s.id === id);
    if (!known || known.id === 'ether' || !name.trim() || name.length > 100) throw new Error('Server not found');
    const machine = validMachineIdentifier(machineIdentifier, known.kind);
    if (machine === null) throw new Error('Invalid server');
    const address = serverAddress(url, known.kind);
    if (current.servers.some(s => s.id !== id && s.kind === known.kind && s.origin === address.origin && s.basePath === address.basePath)) throw new Error('Server already added');
    const kept = machine ?? known.machineIdentifier;
    const record: ServerRecord = { id: known.id, kind: known.kind, name: name.trim(), ...address, ...(kept ? { machineIdentifier: kept } : {}) };
    this.write({ ...current, servers: current.servers.map(s => s.id === id ? record : s) });
    return record;
  }
  rememberEtherIdentity(record: ServerRecord, identity: string): void {
    const current = this.read();
    if (current.etherIds?.[record.id] === identity || !current.servers.some(saved =>
      saved.kind === 'ether' && saved.id === record.id && saved.origin === record.origin)) return;
    this.write({ ...current, etherIds: { ...current.etherIds, [record.id]: identity } });
  }

  /** Replace aliases proven by Ether capabilities in one registry write. */
  mergeEther(keep: ServerRecord, address: ServerRecord, aliases: readonly ServerRecord[]): boolean {
    const current = this.read();
    const identity = current.etherIds?.[address.id];
    if (!this.standalone || !identity || ![keep, ...aliases].every(record => record.kind === 'ether'
      && current.etherIds?.[record.id] === identity
      && current.servers.some(saved => JSON.stringify(saved) === JSON.stringify(record)))) return false;
    const removed = new Set(aliases.map(record => record.id));
    const etherIds = { ...current.etherIds };
    etherIds[keep.id] = identity;
    for (const id of removed) delete etherIds[id];
    const record = { ...keep, origin: address.origin, basePath: address.basePath, name: address.name };
    this.write({ ...current, etherIds,
      selectedId: removed.has(current.selectedId) ? keep.id : current.selectedId,
      servers: current.servers.filter(saved => !removed.has(saved.id)).map(saved => saved.id === keep.id ? record : saved),
    });
    return true;
  }

  remove(id: string): void {
    const current = this.read();
    if (id === 'ether' && current.selectedId === id) throw new Error('Cannot remove the selected host server');
    if (!current.servers.some(s => s.id === id)) throw new Error('Server not found');
    const servers = current.servers.filter(s => s.id !== id);
    const etherIds = { ...current.etherIds };
    delete etherIds[id];
    this.write({ etherIds, selectedId: current.selectedId === id ? servers[0]?.id ?? '' : current.selectedId, servers,
      hiddenEtherOrigin: id === 'ether' ? this.etherOrigin : current.hiddenEtherOrigin });
  }
}

/** Per-server credentials share one declared secret; the original Ether key remains intact. */
export class ServerCredentials {
  constructor(private readonly store: SecretStore, readonly device: import('../wire').Device,
    readonly refreshKey: () => string, private readonly id: string,
    private readonly binding?: { roster: ViewerRoster; selection: ViewerSelection | null }) {}

  /** A null selection is an unsigned connection. Undefined denotes legacy storage. */
  get viewerSelection(): ViewerSelection | null | undefined { return this.binding?.selection; }

  async adopt(tokens: import('../wire').Tokens, options: {
    plexAccount?: string;
    sameAccount?: boolean;
    profile?: Pick<SavedProfile, 'avatar' | 'protected'>;
  } = {}): Promise<void> {
    if (!this.binding) {
      await this.set(tokens);
      if (options.plexAccount) await this.setPlexAccount(options.plexAccount);
      return;
    }
    const { roster, selection } = this.binding;
    const siloAccount = (tokens as SiloTokens).siloAccount;
    const next = roster.add({ tokens, plexAccount: options.plexAccount }, {
      accountId: options.sameAccount ? selection?.accountId : undefined,
      providerId: siloAccount?.id,
      name: siloAccount?.username,
    }, options.profile);
    roster.select(next);
  }
  private all(): Record<string, import('../wire').Tokens> {
    const raw = this.store.get('vela.server-sessions');
    if (!raw) return {};
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid server sessions');
    return value;
  }
  async get(): Promise<import('../wire').Tokens | null> {
    if (this.binding) {
      const { roster, selection } = this.binding;
      return selection ? roster.session(selection)?.tokens ?? null : null;
    }
    return this.legacyTokens();
  }
  legacyTokens(): import('../wire').Tokens | null {
    const value = this.all()[this.id];
    return value ?? null;
  }
  async set(tokens: import('../wire').Tokens | null): Promise<void> {
    if (this.binding) {
      const { roster, selection } = this.binding;
      if (selection) {
        const current = roster.session(selection);
        roster.updateSession(selection, tokens ? { ...current, tokens } : null);
      }
      return;
    }
    this.setLegacyTokens(tokens);
  }

  setLegacyTokens(tokens: import('../wire').Tokens | null): void {
    // A session that ends (signed out, refused, the server removed) takes its Plex account with it.
    if (!tokens) this.setLegacyPlexAccount(null);
    const sessions = this.all();
    if (JSON.stringify(sessions[this.id] ?? null) === JSON.stringify(tokens)) return;
    if (tokens) sessions[this.id] = tokens;
    else delete sessions[this.id];
    // Every resource reading credentials re-asks on a write, so an unchanged session is not rewritten.
    this.store.set('vela.server-sessions', JSON.stringify(sessions));
  }
  private accounts(): Record<string, string> {
    const raw = this.store.get(PLEX_ACCOUNTS);
    if (!raw) return {};
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Plex accounts');
    return value;
  }
  /**
   * A directly linked Plex server's plex.tv account token, kept beside its session only to list and
   * switch Plex Home members. It never reaches the server; it goes with the session.
   */
  async plexAccount(): Promise<string | null> {
    if (this.binding) {
      const { roster, selection } = this.binding;
      return selection ? roster.session(selection)?.plexAccount ?? null : null;
    }
    return this.legacyPlexAccount();
  }
  legacyPlexAccount(): string | null {
    const value = this.accounts()[this.id];
    return typeof value === 'string' && value ? value : null;
  }
  async setPlexAccount(token: string | null): Promise<void> {
    if (this.binding) {
      const { roster, selection } = this.binding;
      const current = selection && roster.session(selection);
      if (selection && current) roster.updateSession(selection, { ...current, plexAccount: token ?? undefined });
      return;
    }
    this.setLegacyPlexAccount(token);
  }
  private setLegacyPlexAccount(token: string | null): void {
    const accounts = this.accounts();
    if ((accounts[this.id] ?? null) === token) return;
    if (token) accounts[this.id] = token;
    else delete accounts[this.id];
    this.store.set(PLEX_ACCOUNTS, JSON.stringify(accounts));
  }
}
const PLEX_ACCOUNTS = 'vela.plex-accounts';

export async function adoptViewer(
  credentials: import('../adapter').Credentials,
  tokens: import('../wire').Tokens,
  options?: Parameters<ServerCredentials['adopt']>[1],
): Promise<void> {
  if (credentials instanceof ServerCredentials) await credentials.adopt(tokens, options);
  else await credentials.set(tokens);
}
