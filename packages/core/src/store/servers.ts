// The servers this app knows: the list with each one's status, detection of a typed address,
// adding, selecting, signing out of and removing a server, Plex linking through plex.tv, and
// Jellyfin/Emby sign-in (password or Quick Connect) for a chosen server. Presentation records
// only: no credential reaches this state.
import type { Connection } from '../adapter/connection';
import { hasDeviceGrantSignIn, hasPasswordSignIn, hasQuickConnectSignIn } from '../adapter/capabilities';
import { exchangePlexAccount } from '../adapter/ether/plex';
import { PlexLink, type PlexLinkState, type PlexProfileChoice } from '../adapter/plex/link';
import { probeEther, probePlexMachine, probeSavedSilo, probeServer } from '../adapter/probe';
import type * as V from '../wire';
import { adoptViewer, ServerCredentials, type ServerKind, type ServerRecord } from '../session/servers';
import { msg, time } from '../i18n';
import type { Downloads } from './downloads';
import { pageSecure, type VelaPlatform } from './platform';
import type { Session } from './session';
import { endSession, signInFailure, signOutFailure, type QuickCode } from './auth';
import { message, type StateBox } from './state';
import type { VelaState } from './index';
import { etherAliasMerges } from './ether-aliases';
import { isPlaybackActive } from './plex-relocate';

export interface ServerOption {
  id: string;
  name: string;
  kind: ServerKind;
  kindLabel: string;
  allowsEmptyPassword: boolean;
  origin: string;
  basePath: string;
  selected: boolean;
  status: 'ready' | 'signed-out' | 'unreachable';
  viewer: string;
  message: string;
  etherOrigin?: string;
}

export interface ProbeResult {
  url: string;
  state: 'found' | 'invalid' | 'unreachable' | 'unsupported' | 'insecure';
  kind: ServerKind | '';
  kindLabel: string;
  name: string;
  version: string;
  /** The address a record keeps: origin plus base path. */
  normalizedUrl: string;
  machineIdentifier?: string;
  message: string;
}

export interface PlexChoiceOption {
  id: string;
  name: string;
  owned: boolean;
  connectionLabel: string;
  recommended: boolean;
}

export interface PlexLinkView {
  code: string;
  linkUrl: string;
  approvalUrl?: string;
  state: PlexLinkState;
  /** The account's servers, once linked. */
  choices: PlexChoiceOption[];
  /** A Plex Home's members, to choose who signs in (state 'profiles'). */
  profiles?: PlexProfileChoice[];
  error?: string;
}

export interface ServersState {
  list: ServerOption[];
  selectedId: string;
  plex: PlexLinkView | null;
  jellyfinQuick: (QuickCode & { serverId: string }) | null;
}

export const initialServers: ServersState = { list: [], selectedId: 'ether', plex: null, jellyfinQuick: null };

/** The outcome of a server action: the server it concerned, or why it failed. */
export interface ServerResult {
  note?: string;
  id: string;
  error: string;
}

const PLEX_LINK_URL = 'https://plex.tv/link';
const PLEX_POLL_MS = 2000;

export function kindLabel(kind: ServerKind | ''): string {
  if (kind === 'ether') return 'Ether';
  if (kind === 'jellyfin') return 'Jellyfin';
  if (kind === 'emby') return 'Emby';
  if (kind === 'plex') return 'Plex';
  if (kind === 'silo') return 'Silo';
  return '';
}

/** Race a server check against a bounded wait, so one dead server never holds the list. */
function bounded<T>(work: Promise<T>, ms = 6000): Promise<T> {
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Server did not answer')), ms));
  return Promise.race([work, timeout]);
}

function compatibilityServer(record: ServerRecord): boolean {
  return record.kind === 'jellyfin' || record.kind === 'emby';
}

interface EtherProbe {
  work: ReturnType<typeof probeEther>;
  etherOrigin: string;
}

export class Servers {
  private readonly etherProbes = new Map<string, EtherProbe>();

  private canOfferPlexEther({ kind, origin }: Pick<ServerRecord, 'kind' | 'origin'>): boolean {
    return kind === 'plex' && this.session.servers.standalone && !(pageSecure(this.platform) && origin.startsWith('http:'));
  }

  private etherProbe(origin: string) {
    const known = this.etherProbes.get(origin);
    if (known) return known;
    const probe: EtherProbe = { etherOrigin: '', work: probeEther(origin).then(capabilities => {
      if (capabilities) {
        probe.etherOrigin = capabilities.origin;
        this.box.update('servers', state => {
          const offered = (row: ServerOption) => row.origin === origin && this.canOfferPlexEther(row);
          if (!state.list.some(offered)) return state;
          return { ...state, list: state.list.map(row => offered(row) ? { ...row, etherOrigin: probe.etherOrigin } : row) };
        });
      }
      return capabilities;
    }) };
    this.etherProbes.set(origin, probe);
    return probe;
  }

  private publishRows(rows: ServerOption[], selectedId: string): void {
    // Read completed probes here, since one can settle while other rows are still being checked.
    const list = rows.map(row => this.canOfferPlexEther(row)
      ? { ...row, etherOrigin: this.etherProbe(row.origin).etherOrigin } : row);
    this.patch({ list, selectedId });
  }
  private plexLink: PlexLink | undefined;
  private plexDiscoveryAttempt = 0;
  private plexTimer: ReturnType<typeof setTimeout> | undefined;
  private jellyfin: { serverId: string; secret: string; expiresAt: number; timer?: ReturnType<typeof setTimeout> } | undefined;

  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly platform: VelaPlatform,
    private readonly downloads?: Downloads,
  ) {
    session.onReset(kind => {
      if (kind === 'server') this.plexCancel();
      void this.refresh().catch(() => {});
    });
  }

  private refreshRun = 0;
  private readonly siloProbes = new Map<string, Promise<void>>();

  private upgradeSilo(record: ServerRecord): Promise<void> {
    const known = this.siloProbes.get(record.id);
    if (known) return known;
    const work = (async () => {
      const base = record.origin + (record.basePath === '/' ? '' : record.basePath);
      const detected = await probeSavedSilo(base, pageSecure(this.platform));
      const registry = this.session.servers;
      if (!detected || !registry.read().servers.some(saved => JSON.stringify(saved) === JSON.stringify(record))) return;
      const old = this.session.connection(record.id);
      if (!registry.upgradeSilo(record, detected.name, detected.url)) return;
      // Silo issues separate credentials in each protocol. Keep the saved server ID,
      // and dispose of the compatibility credential without forwarding it.
      await old.credentials.set(null);
      this.session.names.delete(record.id);
      if (registry.read().selectedId === record.id) this.session.resetSelectedServer();
      else this.session.serverSessionChanged(record.id);
    })();
    this.siloProbes.set(record.id, work);
    void work.finally(() => this.siloProbes.delete(record.id)).catch(() => {});
    return work;
  }
  private readonly forgetting = new Map<string, { work: Promise<void>; joined?: boolean; settled?: boolean; failed?: { error: unknown; restore: () => void } }>();
  /** Forgets started for a server and not yet returned, counted from before their first wait. */
  private readonly forgetIntents = new Map<string, number>();
  private readonly plexIdentity = new Map<string, Promise<string | undefined>>();

  private async plexEntry(record: ServerRecord) {
    const tokens = await this.session.tokens(this.session.connection(record.id));
    let machine = record.machineIdentifier;
    // Old address entry saved this generic row before authentication. Prove its identity before
    // treating it as an alias: another Plex server can also have the default display name.
    if (!machine && !tokens && record.name === kindLabel('plex')) {
      let identity = this.plexIdentity.get(record.origin);
      if (!identity) {
        identity = probePlexMachine(record.origin, this.session.device, pageSecure(this.platform));
        this.plexIdentity.set(record.origin, identity);
        void identity.finally(() => this.plexIdentity.delete(record.origin));
      }
      machine = await identity;
    }
    return { record, machine, viewer: tokens?.viewer.id };
  }

  private async prunePlexAliases(records: ServerRecord[], selectedId: string, run: number): Promise<void> {
    const plex = records.filter(record => record.kind === 'plex');
    if (plex.length < 2 || !plex.some(record => record.machineIdentifier)) return;
    const entries = await Promise.all(plex.map(record => this.plexEntry(record)));
    // Prefer the selected record, then a signed-in record, then a record with a saved identity.
    entries.sort((a, b) => Number(b.record.id === selectedId) - Number(a.record.id === selectedId)
      || Number(!!b.viewer) - Number(!!a.viewer)
      || Number(!!b.record.machineIdentifier) - Number(!!a.record.machineIdentifier));
    const kept: typeof entries = [];
    for (const entry of entries) {
      if (run !== this.refreshRun || this.plexLink) break;
      const duplicate = entry.record.id !== selectedId && entry.machine && kept.some(other =>
        other.record.machineIdentifier === entry.machine && (!entry.viewer || other.viewer === entry.viewer));
      if (!duplicate) {
        kept.push(entry);
        continue;
      }
      // Only clear local state. The surviving row may use the very same Plex credential.
      const current = this.session.servers.read();
      if (current.selectedId !== entry.record.id && current.servers.some(record => record.id === entry.record.id)) {
        await this.forgetServer(entry.record.id, true);
      }
    }
  }

  private etherMerge: Promise<void> = Promise.resolve();

  private async etherEntry(record: ServerRecord, capabilities: Awaited<ReturnType<typeof probeEther>>) {
    const registry = this.session.servers;
    const current = registry.read();
    if (!current.servers.some(saved => saved.id === record.id && saved.origin === record.origin)) {
      return { record, serverId: '', signedIn: false, working: false };
    }
    const knownId = current.etherIds?.[record.id];
    const signedIn = !!await this.session.tokens(this.session.connection(record.id));
    // An address now answering for a different server cannot identify a saved session.
    if (capabilities && knownId && knownId !== capabilities.id && signedIn) {
      return { record, serverId: '', signedIn, working: false };
    }
    if (capabilities) registry.rememberEtherIdentity(record, capabilities.id);
    return { record, serverId: capabilities?.id ?? knownId ?? '', signedIn, working: !!capabilities };
  }

  private async exchangeSavedPlex(record: ServerRecord, probe: ReturnType<typeof probeEther>, secure: boolean, played: () => boolean) {
    const connection = this.session.connection(record.id);
    const { credentials } = connection;
    if (!(credentials instanceof ServerCredentials)) return;
    const saved = credentials.savedPlexSession();
    if (!saved?.tokens.accessToken) return;
    const epoch = this.session.epoch;
    const endRevision = this.session.sessionEndRevision(record.id);
    const current = () => {
      const { auth } = this.box.get();
      return !played() && this.session.epoch === epoch && !this.plexLink && !auth.plexSwitching && !auth.addingViewer
        && !this.forgetIntents.has(record.id) && !this.forgetting.has(record.id)
        && this.session.sessionEndRevision(record.id) === endRevision
        && this.has(record.id) && this.session.connection(record.id) === connection
        && JSON.stringify(connection.record) === JSON.stringify(record)
        && JSON.stringify(credentials.savedPlexSession()) === JSON.stringify(saved);
    };
    const capabilities = await probe;
    if (!capabilities?.plexAccountSignIn || !current()) return;
    const machine = await probePlexMachine(record.origin, this.session.device, secure);
    if (!machine || (record.machineIdentifier && record.machineIdentifier !== machine) || !current()) return;
    // Only the Plex session's access token already goes to this origin. The separate plex.tv
    // token stays local. The plain exchange resolves the token's own viewer, and rejects profile
    // challenges whose Ether profile IDs cannot prove a match to the saved Plex viewer.
    const device = this.session.device;
    const tokens = await exchangePlexAccount(record.origin, saved.tokens.accessToken, device, this.session.key());
    if (current()) return { capabilities, tokens, device, current };
  }

  /** Launch discovery is independent of session restoration. */
  async migrateCompatibility(): Promise<void> {
    const registry = this.session.servers;
    const records = registry.read().servers;
    const secure = pageSecure(this.platform);
    const eligible = records.filter(record => (compatibilityServer(record) || record.kind === 'plex') && registry.canAddEther(record.origin)
      && !(secure && record.origin.startsWith('http:')));
    if (!eligible.length) return;
    const plexOrigins = new Set(eligible.filter(record => record.kind === 'plex').map(record => record.origin));
    const probes = new Map<string, ReturnType<typeof probeEther>>();
    const detect = (origin: string) => {
      let probe = probes.get(origin);
      if (!probe) {
        probe = plexOrigins.has(origin) ? this.etherProbe(origin).work : probeEther(origin);
        probes.set(origin, probe);
      }
      return probe;
    };
    let played = false;
    const observePlayback = () => {
      const state = this.box.get();
      played ||= isPlaybackActive(state) || state.disc.status === 'starting' || state.disc.status === 'active';
    };
    const unsubscribe = eligible.some(record => record.kind === 'plex') ? this.box.subscribe(observePlayback) : undefined;
    observePlayback();
    try {
      const detected = await Promise.all(eligible.map(async record => {
        const probe = detect(record.origin);
        const plex = record.kind === 'plex' ? await this.exchangeSavedPlex(record, probe, secure, () => played).catch(() => undefined) : undefined;
        return { record, plex, capabilities: record.kind === 'plex' ? plex?.capabilities : await probe };
      }));
      if (!detected.some(entry => entry.capabilities)) return;
      let entries = await Promise.all(records.filter(record => record.kind === 'ether' && record.basePath === '/')
        .map(async record => this.etherEntry(record, secure && record.origin.startsWith('http:') ? null : await detect(record.origin))));
      let upgraded = false;
      for (const { record, capabilities, plex } of detected) {
        if (!capabilities || this.forgetIntents.has(record.id) || (plex && !plex.current())) continue;
        const current = registry.read();
        const matches = entries.filter(entry => entry.serverId === capabilities.id
          && current.etherIds?.[entry.record.id] === entry.serverId
          && current.servers.some(saved => JSON.stringify(saved) === JSON.stringify(entry.record)));
        if (!registry.standalone && current.servers.some(saved => saved.kind === 'ether') && !matches.length) continue;
        const candidate = { record: { ...record, kind: 'ether' as const, basePath: '/' }, serverId: capabilities.id, signedIn: false, working: true };
        const preferred = matches.find(entry => entry.record.id === current.selectedId) ?? matches[0];
        const [merge] = preferred ? etherAliasMerges([candidate, ...matches], preferred.record.id) : [];
        const saved = registry.upgradeEther(record, capabilities.name, capabilities.id, {
          keep: merge?.keep, relocate: merge?.address === candidate.record, plex,
        });
        if (!saved) continue;
        upgraded = true;
        const wasSignedIn = matches.some(entry => entry.record.id === saved.id && entry.signedIn);
        entries = entries.filter(entry => entry.record.id !== saved.id);
        entries.push({ record: saved, serverId: capabilities.id, signedIn: !!plex || wasSignedIn, working: true });
        if (this.jellyfin?.serverId === record.id) this.jellyfinQuickCancel();
        this.session.names.delete(record.id);
        this.session.selected();
        if (current.selectedId === saved.id && (merge?.keep.origin !== saved.origin || (plex && !wasSignedIn))) this.session.resetSelectedServer();
        new ServerCredentials(this.platform.secrets, this.session.device, () => this.session.key(), record.id).setLegacyTokens(null);
        this.session.forget(record.id, true);
      }
      if (upgraded) await this.refresh();
    } finally {
      unsubscribe?.();
    }
  }

  private reconcileEther(preferredId?: string): Promise<void> {
    const work = this.etherMerge.then(async () => {
      const registry = this.session.servers;
      if (!registry.standalone) return;
      const snapshot = registry.read();
      const records = snapshot.servers.filter(record => record.kind === 'ether' && record.basePath === '/');
      if (!records.length || (records.length === 1 && !preferredId && snapshot.etherIds?.[records[0]!.id])) return;
      const entries = await Promise.all(records.map(async record => this.etherEntry(record, await probeEther(record.origin))));
      const selectedId = registry.read().selectedId;
      for (const merge of etherAliasMerges(entries, selectedId, preferredId)) {
        const ids = new Set(registry.read().servers.map(record => record.id));
        if (merge.aliases.some(record => !ids.has(record.id))) continue;
        const aliases = merge.aliases.map(record => this.session.connection(record.id));
        if (!registry.mergeEther(merge.keep, merge.address, merge.aliases)) continue;
        if (selectedId === merge.keep.id && merge.keep.origin !== merge.address.origin) this.session.resetSelectedServer();
        else this.session.selected();
        // The surviving credentials may share the same server session. Only clear local aliases.
        for (const alias of aliases) {
          this.session.forget(alias.record.id, true);
          await alias.credentials.set(null);
        }
      }
    });
    this.etherMerge = work.catch(() => {});
    return work;
  }

  /** Re-read every server's status. Other servers' sessions are checked with a bounded wait. */
  async refresh(): Promise<void> {
    const run = ++this.refreshRun;
    if (!this.session.hasServer()) {
      this.patch({ list: [], selectedId: '' });
      return;
    }
    await Promise.all([this.reconcileEther(), ...this.session.servers.read().servers
      .filter(compatibilityServer).map(record => this.upgradeSilo(record))]);
    if (run !== this.refreshRun) return;
    const selected = this.session.selected();
    const registry = this.session.servers.read();
    this.patch({ selectedId: registry.selectedId });
    await this.prunePlexAliases(registry.servers, registry.selectedId, run);
    if (run !== this.refreshRun) return;
    const records = this.session.servers.read().servers;
    const rows = await Promise.all(records.map(record => this.row(record, selected, registry.selectedId)));
    if (run !== this.refreshRun) return;
    this.publishRows(rows, registry.selectedId);
  }

  private async row(record: ServerRecord, selected: Connection, selectedId: string): Promise<ServerOption> {
    const connection = this.session.connection(record.id);
    const stored = await this.session.tokens(connection);
    let reachable = true;
    let tokens = stored;
    if (stored && connection !== selected) {
      try {
        tokens = await bounded(connection.adapter.validateSession());
      } catch {
        reachable = false;
        tokens = await this.session.tokens(connection);
      }
    } else if (stored) {
      // The selected server's own check is the auth slice's: offline means it did not answer.
      reachable = this.box.get().auth.phase !== 'offline';
    }
    const status = !tokens ? 'signed-out' : reachable ? 'ready' : 'unreachable';
    const note = status === 'unreachable' ? msg('server.unreachable') : status === 'signed-out' ? msg('server.signedOut') : '';
    return {
      id: record.id,
      name: this.session.names.get(record.id) ?? record.name,
      kind: record.kind,
      kindLabel: kindLabel(record.kind),
      allowsEmptyPassword: hasPasswordSignIn(connection.adapter) && connection.adapter.allowsEmptyPassword === true,
      origin: record.origin,
      basePath: record.basePath,
      selected: record.id === selectedId,
      status,
      viewer: tokens?.viewer.name ?? '',
      message: note,
      etherOrigin: record.kind === 'silo' && this.session.servers.standalone
        ? (await this.etherProbe(record.origin).work)?.origin ?? '' : '',
    };
  }

  /** Identify what answers at a typed address, before any credential is sent. */
  async probe(url: string): Promise<ProbeResult> {
    const secure = pageSecure(this.platform);
    const detected = await probeServer(url, this.session.device, secure, true);
    const probe = detected.state === 'found' && detected.kind === 'ether' && !this.session.servers.canAddEther(detected.url)
      ? { ...detected, state: 'unsupported' as const } : detected;
    let note = '';
    if (probe.state !== 'found') {
      if (probe.kind === 'ether') note = msg('server.probe.vela');
      else if (probe.state === 'insecure') note = msg('server.probe.insecure', { url: probe.url });
      else note = msg(`server.probe.${probe.state}`);
    }
    return {
      url,
      state: probe.state,
      kind: probe.kind,
      kindLabel: kindLabel(probe.kind),
      name: probe.name,
      version: probe.version,
      normalizedUrl: probe.url,
      machineIdentifier: probe.machineIdentifier,
      message: note,
    };
  }

  has(id: string): boolean {
    return this.session.servers.read().servers.some(record => record.id === id);
  }

  async select(id: string): Promise<ServerResult> {
    try {
      const forgetting = this.forgetting.get(id);
      if (forgetting) await forgetting.work;
      this.session.select(id);
      await this.refresh();
      return { id, error: '' };
    } catch (error) {
      return { id: '', error: message(error, 'Server not found') };
    }
  }

  async add(kind: ServerKind, name: string, url: string, machineIdentifier?: string): Promise<ServerResult> {
    try {
      const ether = kind === 'ether' && this.session.servers.canAddEther(url);
      if (kind !== 'jellyfin' && kind !== 'emby' && kind !== 'plex' && kind !== 'silo' && !ether) throw new Error(msg('server.probe.unsupported'));
      if (pageSecure(this.platform) && /^http:/i.test(url.trim())) {
        throw new Error(msg('server.probe.insecure', { url: url.trim() }));
      }
      const registry = this.session.servers;
      const known = kind === 'plex' && machineIdentifier
        ? registry.read().servers.find(record => record.machineIdentifier === machineIdentifier)
        : undefined;
      const record = known ?? registry.add(kind, name.trim() || kindLabel(kind), url, machineIdentifier);
      if (ether) await this.reconcileEther(record.id);
      const saved = ether ? registry.read().servers.find(candidate => candidate.kind === 'ether'
        && candidate.origin === record.origin && candidate.basePath === record.basePath) : record;
      await this.refresh();
      return { id: saved?.id ?? record.id, error: '' };
    } catch (error) {
      return { id: '', error: message(error, 'Server could not be added') };
    }
  }

  /** Removing forgets the session either way; revocation is attempted while the server answers. */
  async remove(id: string): Promise<ServerResult> {
    // Seen at once by a duplicate drop pending or starting while this one signs out: it stops at a
    // reset error and leaves the row, with what it holds, for this removal to put back.
    this.forgetIntents.set(id, (this.forgetIntents.get(id) ?? 0) + 1);
    const pending = this.forgetting.get(id);
    if (pending) pending.joined = true;
    try {
      if (id === 'ether' && this.session.servers.read().selectedId === id) throw new Error('Cannot remove the selected host server');
      const connection = this.session.connection(id);
      try {
        await bounded(endSession(connection, this.session));
      } catch {
        // Unreachable: the local session is still forgotten.
      }
      let failed: { error: unknown } | undefined;
      try {
        await this.forgetServer(id);
      } catch (error) {
        // Removed all the same (its downloads could not be saved as removed): the list follows.
        if (this.has(id)) {
          // Possibly put back after a duplicate drop listed it as gone, or a refresh still running is
          // about to: listed as stored, as it now is, without the drop running again (a later refresh
          // drops it as usual).
          const run = ++this.refreshRun, selected = this.session.selected(), registry = this.session.servers.read();
          const rows = await Promise.all(registry.servers.map(record => this.row(record, selected, registry.selectedId)));
          if (run === this.refreshRun) this.publishRows(rows, registry.selectedId);
          throw error;
        }
        failed = { error };
      }
      if (this.session.hasServer()) this.session.selected();
      else this.session.clearSelection();
      await this.refresh();
      if (failed) throw failed.error;
      return { id, error: '' };
    } catch (error) {
      return { id: '', error: message(error, 'Server could not be removed') };
    } finally {
      const left = this.forgetIntents.get(id)! - 1;
      if (left) this.forgetIntents.set(id, left);
      else {
        this.forgetIntents.delete(id);
        if (this.forgetting.get(id)?.settled) this.forgetting.delete(id);
      }
    }
  }

  /** A forget listener that throws (library views that could not be reset) puts the registry back
   * and stops the removal before the server's downloads or any other choice are dropped, so it can be
   * tried again; `bestEffort` ends the removal anyway, unless a removal that is not best effort had
   * started before its listeners ran: that one gets the row back with the error, even once this ended.
   * Downloads go last: a failure there is returned with the server already removed. */
  private async forgetServer(id: string, bestEffort = false): Promise<void> {
    const pending = this.forgetting.get(id);
    if (pending) {
      if (!bestEffort) pending.joined = true;
      try { await pending.work; } catch (error) { if (!bestEffort) throw error; return; }
      if (!bestEffort && pending.failed) {
        // Put back once, whoever joined first; every caller that is not best effort gets the error.
        const restore = pending.failed.restore;
        pending.failed.restore = () => {};
        try { restore(); } catch { /* The row stays removed. */ }
        throw pending.failed.error;
      }
      return;
    }
    const entry: { work: Promise<void>; joined?: boolean; settled?: boolean; failed?: { error: unknown; restore: () => void } } = { work: Promise.resolve(), joined: this.forgetIntents.has(id) };
    const work = entry.work = (async () => {
      await this.session.connection(id).credentials.set(null);
      const restore = this.session.servers.remove(id);
      let failed: { error: unknown } | undefined;
      try {
        failed = this.session.forget(id, bestEffort && !entry.joined);
      } catch (error) {
        if (bestEffort) {
          // Joined: the removals that joined put the row back and report the error.
          entry.failed = { error, restore };
          return;
        }
        try { restore(); } catch { /* The row stays removed. */ }
        throw error;
      }
      if (failed) entry.failed = { error: failed.error, restore };
      await this.downloads?.removeServer(id);
    })();
    this.forgetting.set(id, entry);
    try { await work; } finally {
      entry.settled = true;
      // Kept for a removal that started meanwhile and has yet to join.
      if (!this.forgetIntents.has(id)) this.forgetting.delete(id);
    }
  }

  async signOut(id: string): Promise<ServerResult> {
    try {
      const connection = this.session.connection(id);
      const epoch = this.session.epoch;
      const stored = await this.session.tokens(connection);
      const viewerId = stored?.viewer.id || (connection === this.session.selected() ? this.box.get().auth.viewerId : '');
      await endSession(connection, this.session);
      if (viewerId) {
        this.platform.clearGuideOpening?.(id, viewerId);
        await this.downloads?.removeViewer(id, viewerId);
      }
      if (connection === this.session.selected() && epoch === this.session.epoch) this.session.resetSession();
      else {
        this.session.serverSessionChanged?.(id);
        await this.refresh();
      }
      return { id, error: '' };
    } catch (error) {
      return { id: '', error: signOutFailure(error) };
    }
  }

  // Plex: a plex.tv PIN, then a choice among the account's servers.

  async plexStart(): Promise<void> {
    this.plexCancel();
    const link = new PlexLink(this.session.device, this.platform.onPlexForeground);
    this.plexLink = link;
    try {
      const pin = await link.start();
      if (this.plexLink !== link) return;
      this.patch({ plex: { code: pin.code, linkUrl: PLEX_LINK_URL, approvalUrl: pin.approvalUrl, state: 'waiting', choices: [] } });
      if (this.platform.onPlexForeground) void this.plexPoll(link, pin.code);
      else this.schedulePlexPoll(link, pin.code);
    } catch (error) {
      if (this.plexLink === link) this.patch({ plex: { code: '', linkUrl: PLEX_LINK_URL, state: 'failed', choices: [], error: signInFailure(error, 'plex') } });
    }
  }

  private schedulePlexPoll(link: PlexLink, code: string, delay = PLEX_POLL_MS): void {
    this.plexTimer = setTimeout(() => void this.plexPoll(link, code), delay);
  }

  private async plexPoll(link: PlexLink, code: string): Promise<void> {
    if (this.plexLink !== link) return;
    let state: PlexLinkState;
    let failure: string | undefined;
    try {
      if (this.plexDiscoveryAttempt) {
        try { await link.refreshServers(code); } catch { /* Keep the linked choices during a transient cloud failure. */ }
      }
      state = await link.poll(code, Date.now());
    } catch (error) {
      state = 'failed';
      failure = signInFailure(error, 'plex');
    }
    if (this.plexLink !== link) return;
    if (state === 'waiting') {
      this.schedulePlexPoll(link, code);
      return;
    }
    if (state === 'profiles') {
      this.patch({ plex: { code, linkUrl: PLEX_LINK_URL, state, choices: [], profiles: link.profiles(code) } });
      return;
    }
    const choices = state === 'linked' ? link.servers(code, pageSecure(this.platform)) : [];
    let retryDelay = 0;
    if (state === 'linked' && this.plexDiscoveryAttempt < 2 && !(await link.hasEtherServer(code, pageSecure(this.platform)))) {
      if (this.plexLink !== link) return;
      retryDelay = this.plexDiscoveryAttempt++ === 0 ? 3000 : 10000;
    }
    if (this.plexLink !== link) return;
    this.patch({
      plex: {
        code,
        linkUrl: PLEX_LINK_URL,
        error: failure,
        state: retryDelay && !choices.length ? 'waiting' : state,
        choices: choices.map(c => ({
          id: c.id,
          name: c.name,
          owned: c.owned,
          connectionLabel: msg(`server.plex.${c.connection}`),
          recommended: c.recommended,
        })),
      },
    });
    if (retryDelay) this.schedulePlexPoll(link, code, retryDelay);
  }

  /** Sign in as one member of the linked Plex Home, then list the servers that member has. */
  async plexChooseProfile(id: string, pin?: string): Promise<ServerResult> {
    const link = this.plexLink;
    const code = this.box.get().servers.plex?.code;
    try {
      if (!link || !code) throw new Error(msg('server.plex.again'));
      await link.chooseProfile(code, id, pin);
      if (this.plexLink !== link) throw new Error(msg('server.plex.again'));
      this.plexDiscoveryAttempt = 0;
      await this.plexPoll(link, code);
      return { id: '', error: '' };
    } catch (error) {
      return { id: '', error: signInFailure(error, 'plex-link') };
    }
  }

  /** Add (or relocate) and select the chosen Plex server, proven by its own identity. */
  async plexChoose(serverId: string): Promise<ServerResult> {
    const link = this.plexLink;
    const code = this.box.get().servers.plex?.code;
    try {
      if (!link || !code) throw new Error(msg('server.plex.again'));
      const chosen = await link.choose(code, serverId, pageSecure(this.platform), { device: this.session.device, idempotencyKey: this.session.key() });
      if (this.plexLink !== link) throw new Error(msg('server.plex.again'));
      if (chosen.kind === 'ether') {
        const registry = this.session.servers;
        const record = registry.read().servers.find(s => s.kind === 'ether' && s.origin === chosen.origin)
          ?? registry.add('ether', chosen.name, chosen.origin);
        if (chosen.tokens) await this.signedIn(this.session.connection(record.id), chosen.tokens);
        else {
          this.session.select(record.id);
          await this.refresh();
        }
        this.plexCancel();
        return { id: record.id, error: '', ...(chosen.note ? { note: chosen.note } : {}) };
      }
      const tokens = chosen.tokens;
      if (!tokens) throw new Error('Plex returned no server session');
      // A Plex record at the proven address, with the same machine identifier, or added by a typed
      // address (often the LAN one) becomes this server at its proven address without duplicating it.
      const registry = this.session.servers;
      const snapshot = registry.read();
      const plex = snapshot.servers.filter(s => s.kind === 'plex');
      const proven = plex.find(s => s.origin === chosen.origin);
      const entries = proven ? [] : await Promise.all(plex.map(record => this.plexEntry(record)));
      if (this.plexLink !== link) throw new Error(msg('server.plex.again'));
      const aliases = entries.filter(({ record, machine, viewer }) =>
        machine ? machine === chosen.machineIdentifier
          : !viewer && chosen.origins.includes(record.origin));
      const existing = proven ?? aliases.find(({ record }) => record.id === snapshot.selectedId)?.record
        ?? aliases.find(({ viewer }) => viewer === tokens.viewer.id)?.record ?? aliases[0]?.record;
      const originChanged = !!existing && existing.origin !== chosen.origin;
      await this.session.beforeViewerChange?.();
      const record = existing
        ? registry.relocate(existing.id, chosen.name, chosen.origin, chosen.machineIdentifier)
        : registry.add('plex', chosen.name, chosen.origin, chosen.machineIdentifier);
      const credentials = this.session.connection(record.id).credentials;
      await adoptViewer(credentials, tokens, { plexAccount: chosen.accountToken });
      this.plexCancel();
      const wasSelected = snapshot.selectedId === record.id;
      this.session.select(record.id);
      if (wasSelected) {
        if (originChanged) this.session.resetSelectedServer();
        else this.session.resetSession();
      }
      await this.session.onViewerSignedIn?.();
      return { id: record.id, error: '' };
    } catch (error) {
      return { id: '', error: signInFailure(error, 'plex-link') };
    }
  }

  plexCancel(): void {
    this.plexDiscoveryAttempt = 0;
    if (this.plexTimer) clearTimeout(this.plexTimer);
    this.plexTimer = undefined;
    this.plexLink?.cancel();
    this.plexLink = undefined;
    if (this.box.get().servers.plex) this.patch({ plex: null });
  }

  // Jellyfin and Emby: password or Quick Connect against a chosen server.

  private jellyfinConnection(id: string): Connection {
    const connection = this.session.connection(id);
    const kind = connection.record.kind;
    if (kind !== 'jellyfin' && kind !== 'emby' && kind !== 'silo') throw new Error('Server does not use direct sign-in');
    return connection;
  }

  async jellyfinSignIn(id: string, username: string, password: string): Promise<ServerResult> {
    try {
      const connection = this.jellyfinConnection(id);
      const adapter = connection.adapter;
      if (!hasPasswordSignIn(adapter)) throw new Error('Password sign-in is not offered by this server');
      const tokens = await adapter.signInWithPassword({
        username,
        password,
        device: this.session.device,
        idempotencyKey: this.session.key(),
      });
      await this.signedIn(connection, tokens);
      return { id, error: '' };
    } catch (error) {
      return { id: '', error: signInFailure(error, 'password') };
    }
  }

  async jellyfinQuickStart(id: string): Promise<ServerResult> {
    this.jellyfinQuickCancel();
    try {
      const connection = this.jellyfinConnection(id);
      const adapter = connection.adapter;
      const request = { device: this.session.device, idempotencyKey: this.session.key() };
      const native = hasDeviceGrantSignIn(adapter) ? await adapter.startDeviceGrant(request) : undefined;
      const grant = native ? { ...native, code: native.userCode, secret: native.deviceCode }
        : hasQuickConnectSignIn(adapter) ? await adapter.startQuickConnect(request) : undefined;
      if (!grant) throw new Error('Device sign-in is not offered by this server');
      const current = { serverId: id, secret: grant.secret, expiresAt: Date.parse(grant.expiresAt) };
      this.jellyfin = current;
      this.patch({
        jellyfinQuick: {
          serverId: id,
          code: grant.code,
          verificationUrl: native?.verificationUrl,
          expiresAt: grant.expiresAt,
          expiresLabel: time(Date.parse(grant.expiresAt)),
          status: 'pending',
        },
      });
      this.scheduleJellyfinPoll(current, grant.pollIntervalSeconds);
      return { id, error: '' };
    } catch (error) {
      return { id: '', error: signInFailure(error, 'code') };
    }
  }

  private scheduleJellyfinPoll(current: NonNullable<Servers['jellyfin']>, seconds: number): void {
    const delay = Math.max(1, Number.isFinite(seconds) ? seconds : 5) * 1000;
    current.timer = setTimeout(() => void this.jellyfinPoll(current, seconds), delay);
  }

  private async jellyfinPoll(current: NonNullable<Servers['jellyfin']>, seconds: number): Promise<void> {
    if (this.jellyfin !== current) return;
    if (Number.isFinite(current.expiresAt) && Date.now() >= current.expiresAt) {
      this.jellyfinFinished(current, 'expired');
      return;
    }
    try {
      const connection = this.jellyfinConnection(current.serverId);
      const adapter = connection.adapter;
      const request = { device: this.session.device, idempotencyKey: this.session.key() };
      const result = hasDeviceGrantSignIn(adapter) ? await adapter.pollDeviceGrant({ ...request, deviceCode: current.secret })
        : hasQuickConnectSignIn(adapter) ? await adapter.pollQuickConnect({ ...request, secret: current.secret }) : undefined;
      if (!result) throw new Error('Device sign-in is not offered by this server');
      if (this.jellyfin !== current) return;
      if (result.status === 'pending') {
        this.scheduleJellyfinPoll(current, seconds);
        return;
      }
      if (result.status !== 'approved') {
        this.jellyfinFinished(current, result.status);
        return;
      }
      this.jellyfin = undefined;
      this.patch({ jellyfinQuick: null });
      await this.signedIn(connection, result.tokens);
    } catch (error) {
      if (this.jellyfin === current) this.jellyfinFinished(current, 'denied', signInFailure(error, 'code'));
    }
  }

  private jellyfinFinished(current: NonNullable<Servers['jellyfin']>, status: 'expired' | 'denied', error?: string): void {
    this.jellyfin = undefined;
    const quick = this.box.get().servers.jellyfinQuick;
    if (quick && quick.serverId === current.serverId) this.patch({ jellyfinQuick: { ...quick, status, error } });
  }

  jellyfinQuickCancel(): void {
    if (this.jellyfin?.timer) clearTimeout(this.jellyfin.timer);
    this.jellyfin = undefined;
    if (this.box.get().servers.jellyfinQuick) this.patch({ jellyfinQuick: null });
  }

  /** A server signed in from the server list becomes the selected one. */
  private async signedIn(connection: Connection, tokens: V.Tokens): Promise<void> {
    await this.session.beforeViewerChange?.();
    const epoch = this.session.epoch;
    const id = connection.record.id;
    if (compatibilityServer(connection.record) && !this.has(id)) throw new Error('Server not found');
    const wasSelected = this.session.servers.read().selectedId === id;
    await adoptViewer(connection.credentials, tokens);
    this.session.select(id);
    if (wasSelected && epoch === this.session.epoch) this.session.resetSession();
    await this.session.onViewerSignedIn?.();
  }

  private patch(change: Partial<ServersState>): void {
    this.box.update('servers', servers => ({ ...servers, ...change }));
  }
}
