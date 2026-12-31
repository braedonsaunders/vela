import { SessionCredentials, type SecretStore } from './index';
import { randomId } from '../protocol/id';
import { ViewerRoster, type SavedProfile, type ViewerSelection, type ViewerSession } from './viewers';
import type { SiloTokens } from '../adapter/silo/client';
import type { Device, Tokens } from '../wire';

export type ServerKind = 'ether' | 'jellyfin' | 'emby' | 'plex' | 'silo';
export interface ServerRecord { id: string; name: string; kind: ServerKind; origin: string; basePath: string; machineIdentifier?: string }
interface Registry { selectedId: string; servers: ServerRecord[]; hiddenEtherOrigin?: string; etherIds?: Record<string, string> }
const registryKey = 'vela.servers';

function validMachineIdentifier(value: unknown, kind: ServerKind): string | undefined {
  if (value === undefined) return undefined;
  if (kind !== 'plex' || typeof value !== 'string' || !value || value.length > 128 || /\s/.test(value)) return null as unknown as string;
  return value;
}

const checkedAddresses = new Map<string, { origin: string; basePath: string }>();
/** Addresses are explicit viewer choices; user-info, query and fragment never belong in a server record.
 * The registry checks every saved address on each read, so an accepted one is remembered. */
export function serverAddress(value: string, kind: ServerKind): { origin: string; basePath: string } {
  const key = `${kind}|${value}`;
  let checked = checkedAddresses.get(key);
  if (!checked) {
    checked = checkAddress(value, kind);
    if (checkedAddresses.size >= 256) checkedAddresses.clear();
    checkedAddresses.set(key, checked);
  }
  return { ...checked };
}
function checkAddress(value: string, kind: ServerKind): { origin: string; basePath: string } {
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
  /** Replace a compatibility record with an Ether identity in one write. A fresh ID keeps its
   * Ether credentials and roster separate from every legacy or in-flight compatibility session. */
  upgradeEther(previous: ServerRecord, name: string, identity: string, options: {
    keep?: ServerRecord; relocate?: boolean; plex?: { tokens: Tokens; device: Device };
  } = {}): ServerRecord | undefined {
    const { keep, relocate, plex } = options;
    const current = this.read();
    if ((previous.kind !== 'jellyfin' && previous.kind !== 'emby' && !(previous.kind === 'plex' && plex))
      || !this.canAddEther(previous.origin)
      || !current.servers.some(record => JSON.stringify(record) === JSON.stringify(previous))) return;
    if (keep && (keep.kind !== 'ether' || current.etherIds?.[keep.id] !== identity
      || !current.servers.some(record => JSON.stringify(record) === JSON.stringify(keep)))) return;
    if (plex && !keep && current.servers.some(record => record.kind === 'ether'
      && (record.origin === previous.origin || current.etherIds?.[record.id] === identity))) return;
    const next: ServerRecord = keep && !relocate ? keep : {
      id: keep?.id ?? (this.standalone ? randomId() : 'ether'), kind: 'ether', origin: previous.origin, basePath: '/',
      name: name.trim().slice(0, 100) || previous.name,
    };
    const servers = current.servers.flatMap(record => record.id === previous.id
      ? keep ? [] : [next] : record.id === next.id ? [next] : [record]);
    const updated = { ...current, servers, etherIds: { ...current.etherIds, [next.id]: identity },
      hiddenEtherOrigin: next.id === 'ether' ? undefined : current.hiddenEtherOrigin,
      selectedId: current.selectedId === previous.id ? next.id : current.selectedId };
    if (plex) {
      if (!this.publishPlexUpgrade(next.id, plex.tokens, plex.device, updated)) return;
    } else this.write(updated);
    return next;
  }

  private publishPlexUpgrade(id: string, tokens: Tokens, device: Device, updated: Registry): boolean {
    const originals = new Map<string, string>();
    const staged: SecretStore = {
      get: key => this.store.get(key),
      set: (key, value) => {
        if (!originals.has(key)) originals.set(key, this.store.get(key) ?? '');
        this.store.set(key, value);
      },
    };
    const roster = new ViewerRoster(staged, id);
    const active = roster.selected();
    const legacy = id === 'ether' ? new SessionCredentials(staged, device, randomId)
      : new ServerCredentials(staged, device, randomId, id);
    const existing = roster.initialized() ? active && roster.session(active)?.tokens : legacy.legacyTokens();
    // Ether's viewer IDs, unlike Plex's, are comparable within this server. Never replace a
    // signed-in Ether viewer or move the Plex selection to another person.
    if (existing && existing.viewer.id !== tokens.viewer.id) return false;
    try {
      if (!existing) roster.select(roster.add({ tokens }));
      this.write(updated);
      return true;
    } catch {
      for (const [key, value] of [...originals].reverse()) {
        try { this.store.set(key, value); } catch { /* Restore the other keys too. */ }
      }
      return false;
    }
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

  /** Returns a way to put back what this removal took (the row at its place, its Ether identity, and
   * the selection while the one it fell back to is still selected, unless the host's own server has been
   * saved as selected since), keeping other changes made since. */
  remove(id: string): () => void {
    const current = this.read();
    if (id === 'ether' && current.selectedId === id) throw new Error('Cannot remove the selected host server');
    const index = current.servers.findIndex(s => s.id === id);
    if (index < 0) throw new Error('Server not found');
    const servers = current.servers.filter(s => s.id !== id);
    const etherIds = { ...current.etherIds };
    delete etherIds[id];
    const fallback = current.selectedId === id ? servers[0]?.id ?? '' : current.selectedId;
    // Falling back to the host's own server saves no selection (read as that server), so a put back can
    // tell it from one saved as selected since.
    const selectedId = fallback === 'ether' && current.selectedId === id ? '' : fallback;
    this.write({ etherIds, selectedId, servers,
      hiddenEtherOrigin: id === 'ether' ? this.etherOrigin : current.hiddenEtherOrigin });
    return () => {
      const read = this.read(), record = current.servers[index]!;
      if (read.servers.some(s => s.id === id || (s.kind === record.kind && s.origin === record.origin && s.basePath === record.basePath))) return;
      // The host's own server saved as selected since (chosen, or saved by another write) keeps it listed
      // and selected.
      const raw = this.store.get(registryKey);
      const etherSelected = !!raw && (JSON.parse(raw) as Registry).selectedId === 'ether';
      // The last row removed while the host's own server was hidden: reading the empty list shows it
      // again (and another window may have saved it so), so it is hidden again as it was, and the
      // selection it took falls back as the removal left it.
      const rehide = !etherSelected && !servers.length && !!this.etherOrigin && current.hiddenEtherOrigin === this.etherOrigin && read.hiddenEtherOrigin !== this.etherOrigin;
      const now = rehide ? { ...read, servers: read.servers.filter(s => s.id !== 'ether'),
        selectedId: read.selectedId === 'ether' ? selectedId : read.selectedId, hiddenEtherOrigin: current.hiddenEtherOrigin } : read;
      const identity = current.etherIds?.[id];
      const at = Math.min(index, now.servers.length);
      this.write({ ...now,
        etherIds: identity ? { ...now.etherIds, [id]: identity } : now.etherIds,
        selectedId: !etherSelected && fallback !== current.selectedId && now.selectedId === fallback ? current.selectedId : now.selectedId,
        // The host's own row is listed again by no longer hiding it.
        servers: id === 'ether' ? now.servers : [...now.servers.slice(0, at), record, ...now.servers.slice(at)],
        hiddenEtherOrigin: id === 'ether' ? current.hiddenEtherOrigin : now.hiddenEtherOrigin });
    };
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

  /** One synchronous snapshot for comparing a Plex sign-in across a network request. */
  savedPlexSession(): ViewerSession | null {
    if (this.binding) {
      const { roster, selection } = this.binding;
      return selection ? roster.session(selection) : null;
    }
    const tokens = this.legacyTokens();
    return tokens ? { tokens, plexAccount: this.legacyPlexAccount() ?? undefined } : null;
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
