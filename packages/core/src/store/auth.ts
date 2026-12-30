// Signing in to the selected server: its sign-in options, password and Quick Connect sign-in,
// the web's sign-in link (a one-time code redeemed at start), the hand-off to the server's
// secure origin, and sign-out. Quick Connect polling runs here, at the server's interval.
import { createPlexPin, plexAuthUrl, pollPlexPin, plexHomeUsers, PlexAccountRefused } from '../adapter/plex/auth';
import { PlexApproval } from '../adapter/plex/approval';
import { PlexProfileRefusedByServer, PlexProfileWithoutServer, plexServerProfiles, switchPlexServerProfile } from '../adapter/plex/home';
import { beginPlexHomeSignIn, exchangePlexAccount, selectPlexHomeProfile } from '../adapter/ether/plex';
import type * as V from '../wire';
import type { Connection } from '../adapter/connection';
import { capabilitiesOf } from '../adapter/advertise';
import {
  hasEventStream, hasIndependentCrossServerSearch, hasPasswordSignIn, hasPlexProfileChallenge,
  hasPlexProfileEnrollment, hasPublicDescription, hasQuickConnectSignIn, hasViewerCapabilities,
  hasViewerProfileSwitch, hasWebCodeSignIn, usesPlexAccount, type ViewerCapabilities, type ViewerProfile,
} from '../adapter/capabilities';
import { EtherAdapter } from '../adapter/ether';
import { VelaError } from '../adapter/errors';
import { refusesSession, serverWait } from '../adapter/ether/transport';
import { adoptViewer, ServerCredentials, type ServerKind } from '../session/servers';
import type { SavedAccount, ViewerSelection } from '../session/viewers';
import { msg, time } from '../i18n';
import { dropGuideScopes } from '../live/guide';
import type { Downloads } from './downloads';
import type { ExternalAuthWindow, VelaPlatform } from './platform';
import type { Session } from './session';
import { message, type StateBox } from './state';
import type { VelaState } from './index';

/**
 * - `starting`: reading the stored session and the server's options.
 * - `redeeming`: the web's sign-in link is being exchanged for a session.
 * - `signed-out` / `signed-in`: settled.
 * - `offline`: restoration could not finish; stored credentials remain untouched, and it is
 *   tried again with backoff (`retryAt`) until the server answers or refuses the session.
 */
/** Covers a whole refresh attempt (REFRESH_ATTEMPT_TIMEOUT_MS) plus the reads around it. */
export const SESSION_RESTORE_TIMEOUT_MS = 20_000;
/** How long Sign in again waits for the server to revoke the session it is leaving. */
export const SIGN_IN_AGAIN_REVOKE_MS = 3_000;

/** Seconds before the next automatic restore after `attempt` earlier failures: 5, 10, 20, 40, then every 60. */
export function reconnectDelaySeconds(attempt: number): number {
  return Math.min(60, 5 * 2 ** Math.min(attempt, 4));
}

export type AuthPhase = 'starting' | 'redeeming' | 'signed-out' | 'signed-in' | 'offline';

export interface QuickCode {
  code: string;
  verificationUrl?: string;
  expiresAt: string;
  expiresLabel: string;
  status: 'pending' | 'expired' | 'denied';
  error?: string;
}

export interface AuthState {
  addingViewer?: boolean;
  groupPickerRevision?: number;
  /** Just signed in: the group's profiles are being read to decide whether to offer "Who's watching?"
   * (groupPickerRevision). Cleared together with that offer. */
  groupPickerPending?: boolean;
  phase: AuthPhase;
  secretsAvailable?: boolean;
  serverId: string;
  serverKind: ServerKind | '';
  serverName: string;
  /** The server's own version (its capabilities); '' until it has answered. */
  serverVersion: string;
  viewer: string;
  viewerId: string;
  /** The roster account that owns the selected viewer session. */
  accountId?: string;
  crossServerSearch?: boolean;
  passwordAvailable: boolean;
  plexAvailable: boolean;
  plexHomeAvailable: boolean;
  plexHomeProfileEnroll?: boolean;
  plexSwitching: boolean;
  localProfiles?: { items: ViewerProfile[]; error: string };
  /** A directly linked Plex server's account was refused by plex.tv: switching needs Plex linked again. */
  plexRelink: boolean;
  plex: null | { code: string; linkUrl: string; approvalUrl?: string; state: 'waiting' | 'expired' | 'failed' | 'profiles'; choices: never[]; profiles: V.PlexHomeProfile[] };
  quickAvailable: boolean;
  /** The server's HTTPS origin this http: page may hand its session to; '' when none. */
  secureOrigin: string;
  error: string;
  /** Offline: when (epoch ms) the next automatic attempt runs; 0 while one runs or none is due. */
  retryAt: number;
  /** Offline: an attempt to restore the session is in flight. */
  restoring: boolean;
  /** Offline: restore attempts that have failed in a row (manual Retry included); 0 once settled. */
  failures: number;
  /** Moves on with every session change, so views can key on it. */
  revision: number;
  /** Seconds between snapshot reads for a server without session events (0: it streams them). */
  pollSeconds: number;
  quick: QuickCode | null;
}

export const initialAuth: AuthState = {
  phase: 'starting',
  serverId: '',
  serverKind: '',
  serverName: '',
  serverVersion: '',
  viewer: '', viewerId: '',
  passwordAvailable: false,
  plexAvailable: false, plexHomeAvailable: false, plexSwitching: false, plexRelink: false, plex: null,
  quickAvailable: false,
  secureOrigin: '',
  error: '',
  retryAt: 0,
  restoring: false,
  failures: 0,
  revision: 0,
  pollSeconds: 0,
  quick: null,
};

/** How long a directly linked Plex server's profile choice stays open (Ether's selections expire on its own clock). */
const DIRECT_SELECTION_MS = 10 * 60_000;

/** A server without session events has its snapshot read this often while something plays. */
const SNAPSHOT_POLL_SECONDS = 5;

/** A saved viewer's sign-in has ended (they signed out, or the server refused it): only signing in opens them again. */
export class ViewerSignInNeeded extends Error {
  constructor() { super('Sign in to this viewer again.'); }
}

export class Auth {
  async beginAddViewer(serverId: string): Promise<void> {
    await this.session.beforeViewerChange?.();
    this.session.viewers(serverId);
    this.session.select(serverId);
    await this.resetRefresh;
    this.patch({ addingViewer: true, error: '' });
  }

  cancelAddViewer(): void {
    if (!this.box.get().auth.addingViewer) return;
    this.linkGeneration++;
    this.cancelQuick();
    this.cancelPlex();
    this.patch({ addingViewer: false, error: '' });
  }

  private async finishSignIn(): Promise<void> {
    this.session.resetSession();
    await this.resetRefresh;
    this.patch({ addingViewer: false });
    void this.offerGroupPicker();
  }

  async groupProfiles(): Promise<V.ProfileChoices | undefined> {
    if (this.box.get().auth.phase !== 'signed-in') return;
    const connection = this.session.selected();
    const epoch = this.session.epoch;
    if (!(connection.adapter instanceof EtherAdapter)) return;
    const choices = await connection.adapter.groupProfiles();
    if (this.session.epoch === epoch && choices?.active.id === this.box.get().auth.viewerId) return choices;
  }

  private async offerGroupPicker(): Promise<void> {
    const revision = this.session.epoch;
    this.patch({ groupPickerPending: true });
    const choices = await this.groupProfiles().catch(() => undefined);
    const offered = !!choices?.switchable.length && this.session.epoch === revision;
    this.patch({ groupPickerPending: false, ...(offered ? { groupPickerRevision: revision } : {}) });
  }

  async activateGroupProfile(profile: V.SwitchableProfile, pin?: string): Promise<'pin' | 'selected'> {
    const connection = this.session.selected();
    const { adapter, credentials } = connection;
    const epoch = this.session.epoch;
    const current = () => this.session.epoch === epoch && this.session.selected() === connection;
    if (!(adapter instanceof EtherAdapter) || !(credentials instanceof ServerCredentials) || !credentials.viewerSelection) {
      throw new Error('Sign in again to switch profiles.');
    }
    const selection = credentials.viewerSelection;
    if (profile.pinRequired && !pin) return 'pin';
    await this.session.beforeViewerChange?.();
    try {
      await adapter.switchGroupProfile(profile.id, pin, this.session.key(), current, tokens => {
        // The server already retired the source grant. Save the replacement to its slot even
        // if navigation changed while the request was in flight.
        const wasCurrent = current();
        this.session.viewers(connection.record.id).replaceActive(selection, tokens);
        if (wasCurrent) this.session.resetSession();
        else this.session.serverSessionChanged(connection.record.id);
      });
    } catch (error) {
      if (error instanceof VelaError && error.detail.code === 'pin_required' && !pin) return 'pin';
      throw error;
    }
    await this.resetRefresh;
    return 'selected';
  }

  savedViewers(): { id: string; name: string; accounts: readonly SavedAccount[]; active: ViewerSelection | null }[] {
    return this.session.servers.read().servers.map(record => {
      const roster = this.session.viewers(record.id);
      return { id: record.id, name: this.session.names.get(record.id) ?? record.name,
        accounts: roster.accounts(), active: roster.selected() };
    });
  }

  hasSavedViewers(): boolean { return this.session.hasSavedViewers(); }

  async activateSavedViewer(serverId: string, selection: ViewerSelection, pin?: string): Promise<'pin' | 'selected'> {
    const roster = this.session.viewers(serverId);
    const account = roster.accounts().find(row => row.id === selection.accountId);
    const profile = account?.profiles.find(row => row.id === selection.profileId);
    const previous = roster.session(selection);
    if (!account || !profile) throw new ViewerSignInNeeded();
    const connection = this.session.viewerConnection(serverId, selection);
    const adapter = connection.adapter;
    const epoch = this.session.epoch;
    if (!previous) {
      if (!hasPlexProfileChallenge(adapter)) throw new ViewerSignInNeeded();
      const sibling = account.profiles.find(row => row.id !== profile.id && roster.session({ accountId: account.id, profileId: row.id }));
      if (!sibling) throw new ViewerSignInNeeded();
      const source = this.session.viewerConnection(serverId, { accountId: account.id, profileId: sibling.id });
      if (!hasPlexProfileChallenge(source.adapter)) throw new ViewerSignInNeeded();
      const [challenge, advertised] = await Promise.all([
        source.adapter.startPlexProfileSwitch({ device: this.session.device, idempotencyKey: this.session.key() }),
        capabilitiesOf(source.adapter),
      ]);
      const target = challenge.profiles.find(row => row.id === profile.providerId);
      if (!target) throw new Error('This profile is unavailable.');
      if (target.protected && !pin) return 'pin';
      if (epoch !== this.session.epoch) throw new Error('The active viewer changed.');
      await this.session.beforeViewerChange?.();
      const request = { selectionToken: challenge.selectionToken, profileId: target.id, pin,
        device: this.session.device, idempotencyKey: this.session.key() };
      let renewed: V.Tokens;
      if (advertised.plexHomeProfileEnroll) {
        if (!hasPlexProfileEnrollment(source.adapter)) throw new Error('Profile enrollment is unavailable.');
        renewed = await source.adapter.enrollPlexProfile(request);
      } else {
        renewed = await source.adapter.completePlexProfileSwitch(request, async () => source.credentials.set(null));
      }
      if (epoch !== this.session.epoch || !roster.updateSession(selection, { tokens: renewed })) throw new Error('The active viewer changed.');
      return this.selectSavedViewer(serverId, selection);
    }
    let tokens = previous.tokens;
    let plexAccount = previous.plexAccount;
    if (hasViewerProfileSwitch(adapter)) {
      const offered = (await adapter.viewerProfiles()).find(row => row.id === profile.providerId);
      if (!offered) throw new Error('This profile is no longer available.');
      if (offered.protected && !pin) return 'pin';
      tokens = await adapter.selectViewerProfile(profile.providerId, pin);
    } else if (usesPlexAccount(connection.adapter) && plexAccount) {
      const offered = (await plexServerProfiles(this.session.device, plexAccount)).find(row => row.id === profile.providerId);
      if ((offered?.protected ?? profile.protected) && !pin) return 'pin';
      if (offered?.protected ?? profile.protected) {
        const { server } = await capabilitiesOf(adapter);
        const unlocked = await switchPlexServerProfile(this.session.device, plexAccount, profile.providerId, pin, server.id, connection.record.origin);
        tokens = unlocked.tokens;
        plexAccount = unlocked.accountToken;
      }
    } else if (hasPlexProfileChallenge(adapter) && profile.protected) {
      if (!pin) return 'pin';
      const challenge = await adapter.startPlexProfileSwitch({ device: this.session.device, idempotencyKey: this.session.key() });
      tokens = await adapter.completePlexProfileSwitch({ selectionToken: challenge.selectionToken,
        profileId: profile.providerId, pin, device: this.session.device, idempotencyKey: this.session.key() }, async () => {});
    }
    if (epoch !== this.session.epoch) throw new Error('The active viewer changed.');
    // Avoid overwriting a profile's token with a snapshot read before it rotated.
    if (tokens !== previous.tokens && !roster.updateSession(selection, { tokens, plexAccount })) throw new Error('This profile was removed.');
    return this.selectSavedViewer(serverId, selection);
  }

  private async selectSavedViewer(serverId: string, selection: ViewerSelection): Promise<'selected'> {
    // Selecting resets the old sign-in and starts a refresh for the selected viewer.
    await this.session.selectViewer(serverId, selection);
    await this.resetRefresh;
    if (this.box.get().auth.addingViewer) this.patch({ addingViewer: false });
    return 'selected';
  }

  async removeSavedViewer(serverId: string, selection: ViewerSelection): Promise<void> {
    const roster = this.session.viewers(serverId);
    const connection = this.session.viewerConnection(serverId, selection);
    const account = roster.accounts().find(row => row.id === selection.accountId);
    const active = this.session.servers.read().selectedId === serverId && this.session.selected() === connection;
    if (active) {
      if (connection.record.kind === 'plex') this.session.noteSessionEnd(serverId);
      await this.session.beforeViewerChange?.();
    }
    // Silo profiles share a login. Logging out one profile would also log out its siblings.
    if (connection.record.kind !== 'silo' || (account?.profiles.length ?? 0) < 2) await endSession(connection, this.session);
    const viewer = account?.profiles.find(row => row.id === selection.profileId)?.providerId;
    roster.remove(selection);
    dropGuideScopes(active ? undefined : serverId);
    try {
      if (viewer) {
        this.platform.clearGuideOpening?.(serverId, viewer);
        await this.downloads?.removeViewer(serverId, viewer);
      }
    } finally {
      if (active) this.session.resetSession();
      else this.session.serverSessionChanged(serverId);
    }
  }
  private plexGeneration = 0;
  private profileGeneration = 0;
  private quickGeneration = 0;
  private plexTimer?: ReturnType<typeof setTimeout>;
  private plexApproval?: PlexApproval;
  private plexAuthorization?: ExternalAuthWindow;
  /** An open profile choice: Ether's selection token, or for a directly linked Plex server the
   * account that lists and switches its Home and the server's machine identifier. */
  private plexSelection?: { token: string; expiresAt: string; serverId: string; switching: boolean; enroll?: boolean; direct?: { accountToken: string; machine: string } };
  /** Whether each directly linked Plex server's account is in a Plex Home, by server and account. */
  private readonly plexHomes = new Map<string, { offered: boolean; viewerId?: string } | Promise<void>>();
  private starting: Promise<void> | undefined;
  private startupHandoff?: { item: string; revision: number };
  private retrying: Promise<void> | undefined;
  private resetRefresh: Promise<void> | undefined;
  private linkError = '';
  /** Each server's version as it last stated it, by server id. */
  private readonly versions = new Map<string, string>();
  private linkGeneration = 0;
  private viewerOptionsRevision = 0;
  private quick: { secret: string; serverId: string; timer?: ReturnType<typeof setTimeout> } | undefined;
  private redemption: { code: string; idempotencyKey: string; consumed: boolean } | undefined;
  /** Retry session restoration offline, or discover options for an unreachable signed-out server. */
  private reconnect: { timer: ReturnType<typeof setTimeout>; attempt: number } | undefined;
  /** The wait the server asked for with its last restore failure (Retry-After), in milliseconds. */
  private serverWait = 0;
  /** Viewer read from local stored credentials during the active restore attempt, so a timeout offline keeps viewer identity. */
  private restoringViewer: { viewer: string; viewerId: string } | undefined;

  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly platform: VelaPlatform,
    private readonly downloads?: Downloads,
  ) {
    session.onViewerSignedIn = async () => {
      if (!this.box.get().auth.addingViewer) return;
      await this.resetRefresh;
      this.patch({ addingViewer: false });
    };
    session.onReset((kind, refused) => {
      if (kind === 'server') this.linkGeneration++;
      this.cancelReconnect();
      this.cancelQuick();
      this.cancelPlex();
      this.closeViewerProfiles();
      // A session the server refused ends here, whichever read found it: the viewer is told why.
      if (this.box.get().auth.phase !== 'redeeming') {
        const pending = this.refresh(refused ? msg('server.sessionEnded') : '').catch(() => {});
        this.resetRefresh = pending;
        void pending.finally(() => { if (this.resetRefresh === pending) this.resetRefresh = undefined; });
      }
    });
  }

  /** Settle the selected server's session: redeem a sign-in link, validate what is stored. */
  start(): Promise<void> {
    return this.starting ??= this.restoreSession();
  }

  /** Read the successful startup link's title once, while its session is still active. */
  takeStartupHandoffItem(): string | undefined {
    const handoff = this.startupHandoff;
    this.startupHandoff = undefined;
    const auth = this.box.get().auth;
    if (handoff && auth.phase === 'signed-in' && this.session.epoch === handoff.revision) return handoff.item;
  }

  private cancelReconnect(): void {
    if (this.reconnect) clearTimeout(this.reconnect.timer);
    this.reconnect = undefined;
  }

  /**
   * Foreground and manual retries ask the server now and restart the delay sequence. An attempt
   * already in flight is the fresh attempt (it is bounded by the restore deadline); otherwise a
   * new one starts, whatever the scheduled one was waiting for.
   */
  retry(): Promise<void> {
    const auth = this.box.get().auth;
    if (auth.phase === 'signed-out' && auth.retryAt) return this.refresh();
    if (auth.phase !== 'offline') return Promise.resolve();
    this.cancelReconnect();
    this.serverWait = 0;
    return this.retryRestore();
  }

  private retryRestore(): Promise<void> {
    return this.retrying ??= this.restoreSession().finally(() => { this.retrying = undefined; });
  }

  private scheduleReconnect(attempt = 0): void {
    this.cancelReconnect();
    const generation = this.linkGeneration;
    const serverId = this.box.get().auth.serverId;
    // A server that said when to come back (Retry-After) is not asked sooner than that.
    const delay = Math.max(reconnectDelaySeconds(attempt) * 1000, Math.min(this.serverWait, 300_000));
    this.serverWait = 0;
    const timer = setTimeout(() => {
      if (generation !== this.linkGeneration || !this.session.hasServer() || this.session.selected().record.id !== serverId) return;
      if (this.box.get().auth.phase === 'offline') void this.retryRestore();
      else if (this.box.get().auth.phase === 'signed-out') void this.refresh().catch(() => {});
    }, delay);
    this.reconnect = { timer, attempt: attempt + 1 };
    this.patch({ retryAt: Date.now() + delay });
  }

  // One deadline covers validation, credential reads and sign-in option discovery.
  // A late answer cannot repaint the offline state or a subsequent sign-in.
  private async restoreSession(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    this.restoringViewer = undefined;
    if (this.box.get().auth.phase === 'offline') this.patch({ restoring: true, retryAt: 0 });
    const restoring = this.startSession(controller.signal);
    const generation = this.linkGeneration;
    try {
      await Promise.race([
        restoring,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const timeout = new Error(msg('server.unreachable'));
            controller.abort(timeout);
            reject(timeout);
          }, SESSION_RESTORE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      if (generation !== this.linkGeneration) return;
      this.linkGeneration++;
      let server: Partial<AuthState> = {};
      try {
        const connection = this.session.selected();
        server = { serverId: connection.record.id, serverKind: connection.record.kind,
          serverName: this.session.names.get(connection.record.id) ?? connection.record.name,
          serverVersion: this.versions.get(connection.record.id) ?? '',
          ...(this.restoringViewer ?? {}) };
      } catch {
        // An unreadable stored registry must not break the recovery path too.
      }
      this.patch({ phase: 'offline', error: message(error, msg('server.unreachable')),
        ...server, failures: this.box.get().auth.failures + 1, revision: this.session.epoch });
      this.scheduleReconnect(this.reconnect?.attempt ?? 0);
    } finally {
      clearTimeout(timer);
      if (this.box.get().auth.restoring) this.patch({ restoring: false });
    }
  }

  private async startSession(signal?: AbortSignal): Promise<void> {
    if (this.box.get().auth.phase !== 'offline') this.patch({ phase: 'starting', error: '' });
    const page = this.platform.page;
    const { webCode, webCodeItem } = page ?? {};
    if (page) {
      delete page.webCode;
      delete page.webCodeItem;
    }
    if (!this.session.hasServer()) return this.noServer();
    if (webCode !== undefined && !this.session.servers.standalone) {
      const signedIn = await this.signInWithWebCode(webCode);
      if (signedIn && webCodeItem && !signal?.aborted) {
        this.startupHandoff = { item: webCodeItem, revision: this.box.get().auth.revision };
      }
      return;
    }
    const connection = this.session.selected();
    const generation = this.linkGeneration;
    const epoch = this.session.epoch;
    let knownViewerId = '';
    try {
      if (this.session.demoSignIn(connection)) await this.session.ready();
      const stored = await this.session.tokens(connection);
      if (generation !== this.linkGeneration || epoch !== this.session.epoch) return;
      if (stored) {
        knownViewerId = stored.viewer.id;
        this.restoringViewer = { viewer: stored.viewer.name, viewerId: stored.viewer.id };
        const validation = this.session.validate(connection, stored);
        // Ether's public description carries no viewer credentials. Start the shared adapter
        // read now so refresh can reuse it after validation and the generation checks.
        if (hasPublicDescription(connection.adapter)) void connection.adapter.describe().catch(() => {});
        await validation;
      }
      if (generation !== this.linkGeneration || epoch !== this.session.epoch) return;
      await this.refresh('', undefined, signal);
    } catch (error) {
      if (generation !== this.linkGeneration || epoch !== this.session.epoch || signal?.aborted) return;
      const stillSignedIn = !!(await this.session.tokens(connection));
      if (generation !== this.linkGeneration || epoch !== this.session.epoch || signal?.aborted) return;
      if (stillSignedIn && await this.session.relocatePlex?.(connection, epoch, error, signal)) {
        if (this.resetRefresh) await this.resetRefresh;
        return;
      }
      if (generation !== this.linkGeneration || epoch !== this.session.epoch || signal?.aborted) return;
      // A transient failure is not sign-out: the stored session stays and the app says it is offline.
      // A session the server no longer accepts was dropped: the viewer is asked to sign in again
      // rather than shown the server's own wording ("Refresh invalid").
      const rejected = !stillSignedIn && refusesSession(error);
      if (rejected && knownViewerId) {
        // Not a sign-out: the viewer's downloads and pending progress wait for them to sign in again.
        await this.downloads?.awaitSignIn(connection.record.id, knownViewerId);
      }
      if (stillSignedIn) this.serverWait = serverWait(error);
      await this.refresh(rejected ? msg('server.sessionEnded') : restoreFailure(error), stillSignedIn ? 'offline' : undefined);
    }
  }

  /** A new console link wins over the current viewer, including in an already-open tab. */
  async signInWithWebCode(code: string): Promise<boolean> {
    if (this.session.servers.standalone) return false;
    const generation = ++this.linkGeneration;
    this.linkError = '';
    this.patch({ phase: 'redeeming', viewer: '', error: '' });
    this.session.select('ether');
    try {
      const redeemed = await this.redeem(code, generation);
      if (!redeemed || generation !== this.linkGeneration) return false;
      // The 200 redemption proves this fresh session; option discovery cannot undo it.
      await this.refresh('', 'signed-in');
      void this.offerGroupPicker();
      return generation === this.linkGeneration;
    } catch (error) {
      if (generation !== this.linkGeneration) return false;
      this.linkError = signInFailure(error, 'web-link');
      this.session.resetSession();
      await this.refresh(this.linkError, 'signed-out');
      return false;
    }
  }

  /** A web sign-in link always signs in to the Ether server this page came from. */
  private async redeem(code: string, generation: number): Promise<boolean> {
    const ether = this.session.connection('ether');
    const adapter = ether.adapter;
    // Leave the active viewer before redeeming, keeping any saved account available to the picker.
    if (ether.credentials instanceof ServerCredentials && ether.credentials.viewerSelection !== undefined) {
      this.session.viewers('ether').select(null);
    } else await ether.credentials.set(null);
    if (generation !== this.linkGeneration) return false;
    this.session.resetSession();
    if (!hasWebCodeSignIn(adapter)) throw new Error('Sign-in links are not offered by this server');
    if (!this.redemption || this.redemption.code !== code) {
      this.redemption = { code, idempotencyKey: this.session.key(), consumed: false };
    }
    const current = this.redemption;
    if (current.consumed) throw new Error('The sign-in link has already been used');
    const epoch = this.session.epoch;
    const tokens = await adapter.redeemWebCode({ code, device: this.session.device, idempotencyKey: current.idempotencyKey });
    if (this.redemption !== current || epoch !== this.session.epoch) return false;
    await adoptViewer(ether.credentials, tokens);
    current.consumed = true;
    current.code = '';
    return true;
  }

  /** A standalone app with no server yet: signed out, and the app offers Connect. */
  private noServer(): void {
    this.cancelReconnect();
    this.patch({
      phase: 'signed-out', serverId: '', serverKind: '', serverName: '', serverVersion: '', viewer: '', viewerId: '', accountId: undefined,
      passwordAvailable: false, quickAvailable: false, plexAvailable: false, plexHomeAvailable: false, plexSwitching: false, plexRelink: false, plex: null, secureOrigin: '', error: '',
      revision: this.session.epoch, quick: null,
    });
  }

  /** Re-read the selected server's sign-in options and session into state. */
  async refresh(error = '', phase?: AuthPhase, signal?: AbortSignal, signInUnavailable = false): Promise<void> {
    const viewerOptionsRevision = ++this.viewerOptionsRevision;
    error ||= this.linkError;
    if (!this.session.hasServer()) return this.noServer();
    const connection = this.session.selected();
    const epoch = this.session.epoch;
    const generation = this.linkGeneration;
    const tokens = await this.session.tokens(connection);
    const previous = this.box.get().auth;
    const sameViewer = !!tokens && previous.serverId === connection.record.id && previous.viewerId === tokens.viewer.id;
    let options = previous.serverId === connection.record.id ? {
      passwordAvailable: previous.passwordAvailable,
      quickAvailable: previous.quickAvailable,
      plexAvailable: previous.plexAvailable,
      plexHomeSignIn: false,
      plexHomeAvailable: sameViewer && previous.plexHomeAvailable,
      plexHomeProfileEnroll: sameViewer && previous.plexHomeProfileEnroll === true,
      crossServerSearch: previous.crossServerSearch,
      secureOrigin: previous.secureOrigin,
    } : { passwordAvailable: false, quickAvailable: false, plexAvailable: false, plexHomeSignIn: false, plexHomeAvailable: false,
      plexHomeProfileEnroll: false, crossServerSearch: false, secureOrigin: '' };
    let reachable = true;
    let optionsError: unknown;
    try {
      options = await this.options(connection);
    } catch (cause) {
      reachable = false;
      optionsError = cause;
    }
    // An older option/session read must never repaint a viewer after a new handoff.
    if (epoch !== this.session.epoch || generation !== this.linkGeneration) return;
    if (!reachable && tokens && !phase && await this.session.relocatePlex?.(connection, epoch, optionsError, signal)) {
      if (this.resetRefresh) await this.resetRefresh;
      return;
    }
    if (epoch !== this.session.epoch || generation !== this.linkGeneration) return;
    let settled: AuthPhase = tokens ? 'signed-in' : 'signed-out';
    if (phase) settled = phase;
    else if (!reachable && tokens) settled = 'offline';
    // Signed out from a server that did not answer: its sign-in options are unknown, not absent.
    // Say so, and ask again with backoff until it answers (or another server is selected).
    const attempt = this.reconnect?.attempt ?? 0;
    this.cancelReconnect();
    const reconnecting = settled === 'offline' || ((!reachable || signInUnavailable) && !tokens && settled === 'signed-out');
    if (reconnecting) error ||= optionsError ? signInFailure(optionsError, 'connection') : msg('server.unreachable');
    const viewerAdapter = settled === 'signed-in' && tokens && options.plexHomeSignIn && hasViewerCapabilities(connection.adapter)
      ? connection.adapter : undefined;
    this.patch({
      phase: settled,
      serverId: connection.record.id,
      serverKind: connection.record.kind,
      serverName: this.session.names.get(connection.record.id) ?? connection.record.name,
      // An unreachable server keeps the version it last stated.
      serverVersion: this.versions.get(connection.record.id) ?? '',
      viewer: tokens?.viewer.name ?? '',
      viewerId: tokens?.viewer.id ?? '',
      accountId: tokens && connection.credentials instanceof ServerCredentials ? connection.credentials.viewerSelection?.accountId : undefined,
      ...options,
      ...(viewerAdapter ? {
        plexHomeAvailable: sameViewer && previous.plexHomeAvailable,
        plexHomeProfileEnroll: sameViewer && previous.plexHomeProfileEnroll === true,
      } : {}),
      crossServerSearch: settled === 'signed-in' && options.crossServerSearch,
      error,
      retryAt: 0,
      failures: settled === 'offline' ? this.box.get().auth.failures + 1 : 0,
      revision: this.session.epoch,
      pollSeconds: hasEventStream(connection.adapter) ? 0 : SNAPSHOT_POLL_SECONDS,
    });
    if (reconnecting) this.scheduleReconnect(attempt);
    if (viewerAdapter) {
      // Profile controls need the viewer's policy, but restoring Home only needs valid credentials.
      void this.refreshViewerOptions(viewerAdapter, () => viewerOptionsRevision === this.viewerOptionsRevision
        && epoch === this.session.epoch && generation === this.linkGeneration);
    }
  }

  private async refreshViewerOptions(adapter: ViewerCapabilities, current: () => boolean): Promise<void> {
    const capabilities = await adapter.viewerCapabilities().catch(() => undefined);
    if (!current()) return;
    const plexHomeAvailable = capabilities?.plexHomeProfiles === true;
    const plexHomeProfileEnroll = plexHomeAvailable && capabilities?.plexHomeProfileEnroll === true;
    this.box.update('auth', auth => auth.plexHomeAvailable === plexHomeAvailable && auth.plexHomeProfileEnroll === plexHomeProfileEnroll
      ? auth : { ...auth, plexHomeAvailable, plexHomeProfileEnroll });
  }

  private async options(connection: Connection) {
    const capabilities = await capabilitiesOf(connection.adapter);
    if (capabilities.server.name) this.session.names.set(connection.record.id, capabilities.server.name);
    if (capabilities.server.version) this.versions.set(connection.record.id, capabilities.server.version);
    // A secure switch hands the session over with a web code, so only a server with web codes offers one.
    // A standalone app has no page to move, so it is never offered (its server record keeps its address).
    const secure = hasWebCodeSignIn(connection.adapter) && !this.session.servers.standalone
      ? secureOriginFor(this.platform, capabilities.secureOrigins) : '';
    const home = usesPlexAccount(connection.adapter) ? await this.plexHomePolicy(connection) : undefined;
    return {
      crossServerSearch: hasIndependentCrossServerSearch(connection.adapter) ? !capabilities.plexHomeProfiles
        : !!home?.viewerId,
      plexAvailable: capabilities.plexAccountSignIn === true,
      plexHomeSignIn: capabilities.plexHomeProfiles === true,
      plexHomeAvailable: home?.offered ?? false,
      plexHomeProfileEnroll: false,
      passwordAvailable: capabilities.features.passwordSignIn.available,
      quickAvailable: capabilities.features.quickConnect.available || (connection.record.kind === 'silo' && capabilities.features.deviceGrant.available),
      secureOrigin: secure,
    };
  }

  cancelPlex(): void {
    const auth = this.box.get().auth;
    // Only a Plex flow's own error goes with it: closing a sign-in screen that never started one
    // must not wipe why the viewer is there ("Your session has ended").
    const active = !!auth.plex || auth.plexSwitching || !!this.plexAuthorization || !!this.plexSelection;
    this.plexGeneration++;
    clearTimeout(this.plexTimer);
    this.plexApproval?.cancel();
    this.plexApproval = undefined;
    this.plexAuthorization?.close();
    this.plexAuthorization = undefined;
    this.plexSelection = undefined;
    this.patch({ plex: null, plexSwitching: false, plexRelink: false, ...(active ? { error: '' } : {}) });
  }

  /** The plex.tv account a directly linked Plex server switches Home members with. A server linked
   * before the account was kept falls back to its own token, which is the account's on an owned server. */
  private async plexAccountToken(connection: Connection): Promise<string> {
    if (!usesPlexAccount(connection.adapter) || !(connection.credentials instanceof ServerCredentials)) return '';
    return await connection.credentials.plexAccount() ?? (await connection.credentials.get())?.accessToken ?? '';
  }

  /**
   * Whether a directly linked Plex server offers Switch profile: its account is in a Plex Home with
   * someone else to switch to. plex.tv is asked once per account, off the refresh's path; the answer
   * is shown when it comes. A kept account plex.tv refuses still offers it, to explain and relink.
   */
  private async plexHomePolicy(connection: Connection): Promise<{ offered: boolean; viewerId?: string } | undefined> {
    const token = await this.plexAccountToken(connection);
    if (!token) return undefined;
    const key = `${connection.record.id}\n${token}`;
    const known = this.plexHomes.get(key);
    const viewer = (await connection.credentials.get())?.viewer;
    if (known && !(known instanceof Promise)) return {
      offered: known.offered, viewerId: known.viewerId === viewer?.id ? known.viewerId : undefined,
    };
    if (!known) {
      const epoch = this.session.epoch;
      const kept = connection.credentials instanceof ServerCredentials && await connection.credentials.plexAccount() === token;
      const asking = plexHomeUsers(this.session.device, token).then(users => {
        const me = viewer && users.find(user => user.uuid === viewer.id || String(user.id) === viewer.id);
        return { offered: users.length > 1, viewerId: me && !me.restricted && (me.admin || me.restricted === false) ? viewer?.id : undefined };
      }, error => {
        if (error instanceof PlexAccountRefused) return { offered: kept, viewerId: undefined };
        this.plexHomes.delete(key);
        return { offered: false, viewerId: undefined };
      }).then(home => {
        if (this.plexHomes.get(key) === asking) this.plexHomes.set(key, home);
        const auth = this.box.get().auth;
        if (epoch === this.session.epoch && auth.serverId === connection.record.id && this.session.selected() === connection) {
          this.patch({ plexHomeAvailable: home.offered, crossServerSearch: !!home.viewerId && home.viewerId === auth.viewerId });
        }
      });
      this.plexHomes.set(key, asking);
      void asking.catch(() => {});
    }
    return undefined;
  }

  async openViewerProfiles(): Promise<void> {
    const connection = this.session.selected();
    if (!hasViewerProfileSwitch(connection.adapter) || this.box.get().auth.phase !== 'signed-in') return;
    const generation = ++this.profileGeneration;
    this.patch({ localProfiles: { items: [], error: '' } });
    try {
      const items = await connection.adapter.viewerProfiles();
      if (generation === this.profileGeneration) this.patch({ localProfiles: { items, error: items.length ? '' : 'No profiles are available.' } });
    } catch (error) {
      if (generation === this.profileGeneration) this.patch({ localProfiles: { items: [], error: message(error, 'Could not load profiles') } });
    }
  }

  closeViewerProfiles(): void {
    this.profileGeneration++;
    if (this.box.get().auth.localProfiles) this.patch({ localProfiles: undefined });
  }

  async chooseViewerProfile(id: string, pin?: string): Promise<void> {
    const profiles = this.box.get().auth.localProfiles;
    const connection = this.session.selected();
    if (!profiles || !hasViewerProfileSwitch(connection.adapter)) return;
    const generation = this.profileGeneration;
    try {
      const tokens = await connection.adapter.selectViewerProfile(id, pin);
      if (generation !== this.profileGeneration) return;
      await this.session.beforeViewerChange?.();
      if (generation !== this.profileGeneration) return;
      await adoptViewer(connection.credentials, tokens, { sameAccount: true, profile: profiles.items.find(profile => profile.id === id) });
      this.closeViewerProfiles();
      this.session.resetSession();
    } catch (error) {
      if (generation === this.profileGeneration) this.patch({ localProfiles: { items: profiles.items, error: message(error, 'Could not switch profiles') } });
    }
  }

  /** Open a fresh profile challenge for the currently signed-in Plex account. */
  async startPlexProfileSwitch(): Promise<boolean> {
    this.cancelPlex();
    const auth = this.box.get().auth;
    if (auth.phase !== 'signed-in' || !auth.plexHomeAvailable) return false;
    const generation = this.plexGeneration;
    const connection = this.session.selected();
    const epoch = this.session.epoch;
    this.patch({ plexSwitching: true, error: '', plex: { code: '', linkUrl: '', state: 'waiting', choices: [], profiles: [] } });
    try {
      if (usesPlexAccount(connection.adapter)) {
        const accountToken = await this.plexAccountToken(connection);
        const [profiles, capabilities] = await Promise.all([plexServerProfiles(this.session.device, accountToken), capabilitiesOf(connection.adapter)]);
        if (generation !== this.plexGeneration || epoch !== this.session.epoch || connection !== this.session.selected()) return true;
        if (!profiles.length) throw new Error('This Plex account is not in a Plex Home.');
        this.plexSelection = { token: '', expiresAt: new Date(Date.now() + DIRECT_SELECTION_MS).toISOString(), serverId: connection.record.id,
          switching: true, direct: { accountToken, machine: capabilities.server.id } };
        this.patch({ error: '', plexSwitching: true, plex: { code: '', linkUrl: '', state: 'profiles', choices: [], profiles } });
        return true;
      }
      if (!hasPlexProfileChallenge(connection.adapter)) throw new Error('Plex Home profile switching is not offered by this server.');
      const enroll = this.box.get().auth.plexHomeProfileEnroll === true;
      const answer = await connection.adapter.startPlexProfileSwitch({ device: this.session.device, idempotencyKey: this.session.key() });
      if (generation !== this.plexGeneration || epoch !== this.session.epoch || connection !== this.session.selected()) return true;
      if (answer.profiles.length < 2) {
        this.cancelPlex();
        this.patch({ plexHomeAvailable: false, plexHomeProfileEnroll: false });
        return false;
      }
      this.plexSelection = { token: answer.selectionToken, expiresAt: answer.expiresAt, serverId: connection.record.id,
        switching: true, enroll };
      this.patch({ error: '', plexSwitching: true, plex: { code: '', linkUrl: '', state: 'profiles', choices: [], profiles: answer.profiles } });
    } catch (error) {
      if (generation === this.plexGeneration && epoch === this.session.epoch) {
        if (hasPlexProfileChallenge(connection.adapter) && error instanceof VelaError &&
          (error.detail.code === 'profile_ineligible' || error.detail.code === 'no_other_profiles' || error.status === 404)) {
          this.cancelPlex();
          this.patch({ plexHomeAvailable: false, plexHomeProfileEnroll: false });
          return false;
        }
        this.patch({ plexSwitching: true, plexRelink: error instanceof PlexAccountRefused, error: signInFailure(error, 'plex-switch'), plex: null });
      }
    }
    return true;
  }

  async startPlex(): Promise<void> {
    this.cancelPlex();
    const authorization = this.platform.beginExternalAuth?.();
    this.plexAuthorization = authorization;
    const generation = this.plexGeneration;
    const connection = this.session.selected();
    const epoch = this.session.epoch;
    const current = () => generation === this.plexGeneration && epoch === this.session.epoch && connection === this.session.selected();
    const windowClosed = () => {
      this.cancelPlex();
      this.patch({ error: msg('connect.plex.windowClosed') });
    };
    try {
      const options = await this.options(connection);
      if (!options.plexAvailable) throw new Error('Plex sign-in is not offered by this server');
      // The isolated mock has no plex.tv account. Its explicit profile capability exercises the
      // complete Vela picker without weakening any release path.
      if (this.platform.mock && options.plexHomeSignIn) {
        const answer = await beginPlexHomeSignIn(connection.record.origin, 'mock-plex-approved', this.session.device, this.session.key());
        if (!current() || !('profiles' in answer)) return;
        authorization?.close();
        this.plexAuthorization = undefined;
        this.plexSelection = { token: answer.selectionToken, expiresAt: answer.expiresAt, serverId: connection.record.id, switching: false };
        this.patch({ error: '', plex: { code: '', linkUrl: '', state: 'profiles', choices: [], profiles: answer.profiles } });
        return;
      }
      if (!current()) return;
      const foreground = this.platform.onPlexForeground;
      const native = !authorization && foreground ? new PlexApproval(this.session.device, foreground) : undefined;
      this.plexApproval = native;
      const complete = async (token: string) => {
        const answer = options.plexHomeSignIn
          ? await beginPlexHomeSignIn(connection.record.origin, token, this.session.device, this.session.key())
          : await exchangePlexAccount(connection.record.origin, token, this.session.device, this.session.key());
        if (!current()) return;
        if ('profiles' in answer) {
          this.plexAuthorization?.close();
          this.plexAuthorization = undefined;
          this.plexSelection = { token: answer.selectionToken, expiresAt: answer.expiresAt, serverId: connection.record.id, switching: false };
          this.patch({ plex: { code: '', linkUrl: '', state: 'profiles', choices: [], profiles: answer.profiles } });
          return;
        }
        await adoptViewer(connection.credentials, answer);
        this.cancelPlex();
        await this.finishSignIn();
      };
      const expired = () => {
        this.cancelPlex();
        this.patch({ plex: { code: '', linkUrl: '', state: 'expired', choices: [], profiles: [] } });
      };
      const failed = (error: unknown) => {
        this.cancelPlex();
        this.patch({ error: signInFailure(error, 'plex') });
      };
      if (native) {
        const { code, approvalUrl } = await native.start();
        if (!current()) return;
        this.patch({ error: '', plex: { code, linkUrl: 'https://plex.tv/link', approvalUrl, state: 'waiting', choices: [], profiles: [] } });
        void native.wait().then(async result => {
          if (!current()) return;
          this.plexApproval = undefined;
          if (result.state === 'approved') await complete(result.token);
          else if (result.state === 'expired') expired();
          else if (result.state === 'failed') failed(result.error);
        }).catch(error => { if (current()) failed(error); });
        return;
      }
      const pin = await createPlexPin(this.session.device, !!authorization);
      if (!current()) return;
      if (authorization?.isClosed?.()) { windowClosed(); return; }
      if (authorization) authorization.navigate(plexAuthUrl(this.session.device.id, pin.code));
      this.patch({ error: '', plex: { code: authorization ? '' : pin.code, linkUrl: authorization ? '' : 'https://plex.tv/link', state: 'waiting', choices: [], profiles: [] } });
      const poll = async () => {
        if (!current()) return;
        // Plex can close the popup after approval. Confirm the PIN once more before giving up.
        const closed = authorization?.isClosed?.();
        try {
          const approved = await pollPlexPin(this.session.device, pin);
          if (!current()) return;
          if (approved.authToken) await complete(approved.authToken);
          else if (closed) windowClosed();
          else if (Date.parse(pin.expiresAt) <= Date.now()) expired();
          else this.plexTimer = setTimeout(() => void poll(), 2000);
        } catch (error) {
          if (!current()) return;
          if (closed) windowClosed();
          else if (error instanceof VelaError && error.detail.code === 'plex_pin_expired') expired();
          else failed(error);
        }
      };
      this.plexTimer = setTimeout(() => void poll(), 2000);
    } catch (error) {
      if (current()) {
        this.plexApproval = undefined;
        authorization?.close();
        if (this.plexAuthorization === authorization) this.plexAuthorization = undefined;
        this.patch({ error: signInFailure(error, 'plex') });
      }
    }
  }

  async choosePlexProfile(profileId: string, pin?: string): Promise<void> {
    const selection = this.plexSelection;
    const connection = this.session.selected();
    if (!selection || selection.serverId !== connection.record.id || Date.parse(selection.expiresAt) <= Date.now()) {
      const switching = selection?.switching === true;
      this.cancelPlex();
      this.patch({ plexSwitching: switching, error: msg(switching ? 'server.plex.switchExpired' : 'server.plex.selectionEnded') });
      return;
    }
    try {
      const request = {
        selectionToken: selection.token, profileId, pin: pin || undefined,
        device: this.session.device, idempotencyKey: this.session.key(),
      };
      const profile = this.box.get().auth.plex?.profiles.find(profile => profile.id === profileId);
      const detail = profile && { protected: profile.protected, avatar: profile.avatarUrl };
      if (selection.direct) {
        const switched = await switchPlexServerProfile(this.session.device, selection.direct.accountToken, profileId, pin || undefined, selection.direct.machine, connection.record.origin);
        if (this.plexSelection !== selection || connection !== this.session.selected()) return;
        await this.session.beforeViewerChange?.();
        if (this.plexSelection !== selection || connection !== this.session.selected()) return;
        await adoptViewer(connection.credentials, switched.tokens, {
          sameAccount: true, plexAccount: switched.accountToken,
          profile: detail,
        });
      } else if (selection.switching) {
        if (!hasPlexProfileChallenge(connection.adapter)) throw new Error('Plex Home profile switching is not offered by this server.');
        const previous = await connection.credentials.get();
        if (selection.enroll && previous?.viewer.id !== profileId) {
          if (!hasPlexProfileEnrollment(connection.adapter)) throw new Error('Profile enrollment is unavailable.');
          const tokens = await connection.adapter.enrollPlexProfile(request);
          if (this.plexSelection !== selection || connection !== this.session.selected()) return;
          await this.session.beforeViewerChange?.();
          await adoptViewer(connection.credentials, tokens, { sameAccount: true, profile: detail });
        } else {
          await this.session.beforeViewerChange?.();
          await connection.adapter.completePlexProfileSwitch(request, async tokens => {
            await adoptViewer(connection.credentials, tokens, { sameAccount: true, profile: detail });
            if (connection.credentials instanceof ServerCredentials && connection.credentials.viewerSelection
              && previous?.viewer.id !== tokens.viewer.id) await connection.credentials.set(null);
          });
        }
      } else {
        const tokens = await selectPlexHomeProfile(connection.record.origin, request);
        await adoptViewer(connection.credentials, tokens, { profile: detail });
      }
      this.cancelPlex();
      await this.finishSignIn();
    } catch (error) {
      const ended = error instanceof VelaError && (error.detail.code === 'selection_consumed' || error.detail.code === 'selection_expired');
      if (ended) this.plexSelection = undefined;
      const refused = error instanceof PlexAccountRefused;
      if (refused) this.plexSelection = undefined;
      this.patch({ error: selection.switching ? signInFailure(error, 'plex-switch') : signInFailure(error, 'plex-profile'),
        plex: ended || refused ? null : this.box.get().auth.plex, ...(refused ? { plexRelink: true } : {}) });
    }
  }

  async signIn(username: string, password: string): Promise<boolean> {
    this.linkError = '';
    const connection = this.session.selected();
    const adapter = connection.adapter;
    const epoch = this.session.epoch;
    const generation = this.linkGeneration;
    const current = () => epoch === this.session.epoch && generation === this.linkGeneration && connection === this.session.selected();
    this.patch({ error: '' });
    try {
      if (!hasPasswordSignIn(adapter)) throw new Error('Password sign-in is not offered by this server');
      const tokens = await adapter.signInWithPassword({
        username,
        password,
        device: this.session.device,
        idempotencyKey: this.session.key(),
      });
      if (!current()) return false;
      await adoptViewer(connection.credentials, tokens);
      await this.finishSignIn();
      return true;
    } catch (error) {
      if (!current()) return false;
      const unavailable = error instanceof VelaError && error.status >= 500;
      if (unavailable) await this.refresh(msg('server.unreachable'), undefined, undefined, true);
      else this.patch({ error: signInFailure(error, 'password') });
      return false;
    }
  }

  /** Show a Quick Connect code; core polls until it is approved, denied, expired or cancelled. */
  async startQuick(): Promise<void> {
    this.linkError = '';
    this.cancelQuick();
    const generation = this.quickGeneration;
    const connection = this.session.selected();
    const adapter = connection.adapter;
    try {
      if (!hasQuickConnectSignIn(adapter)) throw new Error('Quick Connect is not offered by this server');
      const grant = await adapter.startQuickConnect({ device: this.session.device, idempotencyKey: this.session.key() });
      if (generation !== this.quickGeneration || connection !== this.session.selected()) return;
      const current = { secret: grant.secret, serverId: connection.record.id };
      this.quick = current;
      const code: QuickCode = {
        code: grant.code,
        expiresAt: grant.expiresAt,
        expiresLabel: time(Date.parse(grant.expiresAt)),
        status: 'pending',
      };
      this.patch({ quick: code, error: '' });
      this.schedulePoll(current, grant.pollIntervalSeconds);
    } catch (error) {
      if (generation === this.quickGeneration && connection === this.session.selected()) this.patch({ quick: null, error: signInFailure(error, 'code') });
    }
  }

  cancelQuick(): void {
    this.quickGeneration++;
    if (this.quick?.timer) clearTimeout(this.quick.timer);
    this.quick = undefined;
    if (this.box.get().auth.quick) this.patch({ quick: null });
  }

  private schedulePoll(current: NonNullable<Auth['quick']>, seconds: number): void {
    const delay = Math.max(1, Number.isFinite(seconds) ? seconds : 5) * 1000;
    current.timer = setTimeout(() => this.pollQuick(current, seconds).catch(() => {}), delay);
  }

  private async pollQuick(current: NonNullable<Auth['quick']>, seconds: number): Promise<void> {
    const connection = this.session.selected();
    const adapter = connection.adapter;
    if (this.quick !== current || current.serverId !== connection.record.id || !hasQuickConnectSignIn(adapter)) return;
    const quick = this.box.get().auth.quick;
    if (!quick) return;
    if (Date.now() >= Date.parse(quick.expiresAt)) {
      this.quick = undefined;
      this.patch({ quick: { ...quick, status: 'expired', error: undefined } });
      return;
    }
    let result: V.GrantPoll;
    try {
      result = await adapter.pollQuickConnect({
        secret: current.secret,
        device: this.session.device,
        idempotencyKey: this.session.key(),
      });
    } catch (error) {
      if (this.quick !== current) return;
      const failure = signInFailure(error, 'code');
      if (error instanceof VelaError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
        this.quick = undefined;
        this.patch({ quick: { ...quick, status: 'denied', error: failure } });
        return;
      }
      this.patch({ quick: { ...quick, error: failure } });
      this.schedulePoll(current, Math.max(seconds, serverWait(error) / 1000));
      return;
    }
    if (this.quick !== current) return;
    if (result.status === 'pending') {
      if (quick.error) this.patch({ quick: { ...quick, error: undefined } });
      this.schedulePoll(current, seconds);
      return;
    }
    this.quick = undefined;
    if (result.status === 'approved') {
      await adoptViewer(connection.credentials, result.tokens);
      this.patch({ quick: null });
      await this.finishSignIn();
      return;
    }
    this.patch({ quick: { ...quick, status: result.status, error: undefined } });
  }

  /** Hand this http: page's session to the server's HTTPS origin; the URL opens there signed in. */
  async secureSwitch(): Promise<{ url: string; error: string }> {
    try {
      const connection = await this.session.ready();
      const api = connection.adapter;
      if (!hasWebCodeSignIn(api)) throw new Error('Secure connection unavailable');
      const epoch = this.session.epoch;
      const target = this.box.get().auth.secureOrigin;
      const description = await api.describe();
      const origin = secureOriginFor(this.platform, description.secureOrigins, target);
      if (!origin) throw new Error('Secure connection is no longer available');
      const issued = await api.issueWebCode({ targetOrigin: origin, device: this.session.device, idempotencyKey: this.session.key() });
      const expires = Date.parse(issued.expiresAt);
      const valid = issued.targetOrigin === origin && !!issued.code && Number.isFinite(expires) && expires > Date.now();
      if (epoch !== this.session.epoch || !valid) throw new Error('Invalid secure connection handoff');
      return { url: `${origin}/vela/#code=${encodeURIComponent(issued.code)}`, error: '' };
    } catch (error) {
      return { url: '', error: signInFailure(error, 'secure') };
    }
  }

  /**
   * The way out of a session that will not restore: forget it on this device and show sign-in.
   * The server is asked to revoke it, but only briefly, since it is the server that is not
   * answering; the session is forgotten here whatever it says.
   */
  async signInAgain(): Promise<void> {
    if (this.box.get().auth.phase !== 'offline') return;
    this.linkGeneration++;
    this.cancelReconnect();
    const connection = this.session.selected();
    const epoch = this.session.epoch;
    const stored = await this.session.tokens(connection);
    const viewerId = stored?.viewer.id || this.box.get().auth.viewerId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      endSession(connection, this.session).catch(() => {}),
      new Promise<void>(resolve => { timer = setTimeout(resolve, SIGN_IN_AGAIN_REVOKE_MS); }),
    ]);
    clearTimeout(timer);
    if (epoch !== this.session.epoch) return;
    await connection.credentials.set(null);
    dropGuideScopes();
    // Signing in again keeps the downloads: the same viewer gets them back, another viewer is asked.
    if (viewerId) await this.downloads?.awaitSignIn(connection.record.id, viewerId);
    this.cancelQuick();
    this.session.resetSession();
  }

  /** Revoke the selected server's session, then forget it here. */
  async signOut(): Promise<void> {
    this.linkGeneration++;
    this.cancelReconnect();
    const connection = this.session.selected();
    const selectedViewer = connection.credentials instanceof ServerCredentials && connection.credentials.viewerSelection;
    if (selectedViewer) {
      try { await this.removeSavedViewer(connection.record.id, selectedViewer); }
      catch (error) { await this.refresh(signOutFailure(error)); }
      return;
    }
    const epoch = this.session.epoch;
    try {
      const stored = await this.session.tokens(connection);
      const viewerId = stored?.viewer.id || this.box.get().auth.viewerId;
      await endSession(connection, this.session);
      dropGuideScopes(this.session.epoch === epoch ? undefined : connection.record.id);
      if (viewerId) {
        this.platform.clearGuideOpening?.(connection.record.id, viewerId);
        await this.downloads?.removeViewer(connection.record.id, viewerId);
      }
      if (epoch === this.session.epoch) {
        this.cancelQuick();
        this.session.resetSession();
      }
    } catch (error) {
      await this.refresh(signOutFailure(error));
    }
  }

  private patch(change: Partial<AuthState>): void {
    this.box.update('auth', auth => ({ ...auth, ...change }));
  }
}

/** Revoke a server's session, then forget it locally; a token the server already rejected needs no revocation. */
export async function endSession(connection: Connection, session: Session): Promise<void> {
  if (connection.record.kind === 'plex') session.noteSessionEnd(connection.record.id);
  await session.beforeEndSession?.(connection);
  const tokens = await session.tokens(connection);
  if (!tokens) return;
  try {
    await connection.adapter.revokeSession({ refreshToken: tokens.refreshToken, idempotencyKey: session.key() });
  } catch (error) {
    if (!(error instanceof VelaError) || error.status !== 401) throw error;
  }
  const latest = await session.tokens(connection);
  if (latest?.accessToken === tokens.accessToken) await connection.credentials.set(null);
}

export function signOutFailure(error: unknown): string {
  if (error instanceof VelaError && (error.status === 401 || error.detail.class === 'auth')) return msg('server.rejected');
  return message(error, 'Sign out failed');
}

const signInFallback = {
  password: 'server.signInFailed',
  plex: 'server.plex.signInFailed',
  'plex-profile': 'server.plex.profileFailed',
  'plex-switch': 'server.plex.switchFailed',
  'plex-link': 'server.plex.again',
  code: 'server.codeFailed',
  'web-link': 'server.webLinkFailed',
  secure: 'server.secureFailed',
  connection: 'server.unreachable',
} as const;

/** Present authentication failures without exposing server or fetch diagnostics. */
export function signInFailure(error: unknown, method: keyof typeof signInFallback): string {
  if (error instanceof VelaError) {
    if (error.status === 429) return msg('server.signInRateLimited');
    const code = error.detail.code;
    const rejected = error.status === 401 || error.detail.class === 'auth';
    if (method === 'password' && (rejected || code === 'invalid_credentials')) return msg('server.incorrectCredentials');
    if (method === 'web-link' && (rejected || error.status === 410)) return msg('server.webLinkExpired');
    if (method === 'code' && (error.status === 410 || code === 'expired_token')) return msg('server.codeExpired');
    if (code === 'plex_account_refused') return msg('server.plex.accountRefused');
    if (code === 'plex_account_ineligible') return msg('server.plex.accountIneligible');
    if (code === 'plex_server_unreachable') return msg('server.signInConnectionFailed');
    if (method === 'plex-profile' || method === 'plex-link' || method === 'plex-switch') {
      if (code === 'invalid_pin') return msg('server.plex.invalidPin');
      if (code === 'pin_required') return msg('server.plex.pinRequired');
      if (code === 'profile_ineligible') return msg('server.plex.profileIneligible');
      if (code === 'selection_expired') return msg(method === 'plex-switch' ? 'server.plex.switchExpired' : 'server.plex.selectionEnded');
      if (code === 'selection_consumed') return msg(method === 'plex-switch' ? 'server.plex.switchConsumed' : 'server.plex.selectionEnded');
    }
  }
  if (error instanceof PlexAccountRefused) return msg('server.plex.relink');
  if (error instanceof PlexProfileRefusedByServer) return msg('server.plex.profileRefused');
  if (error instanceof PlexProfileWithoutServer) return msg('server.plex.profileWithoutServer');
  if (error instanceof TypeError || (error instanceof Error && error.message === 'Request timed out')) {
    return msg('server.signInConnectionFailed');
  }
  return msg(signInFallback[method]);
}

/** The HTTPS origin an http: page may hand its session to: one the server advertises, bare. */
function secureOriginFor(platform: VelaPlatform, origins: string[] | undefined, requested?: string): string {
  let page: URL;
  try {
    page = new URL(platform.page?.origin ?? '');
  } catch {
    return '';
  }
  if (page.protocol !== 'http:') return '';
  for (const origin of origins ?? []) {
    try {
      const url = new URL(origin);
      const bare = !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
      if (url.protocol === 'https:' && bare && origin === url.origin && (!requested || requested === origin)) return origin;
    } catch {
      // A malformed advertised origin is ignored.
    }
  }
  return '';
}

/** Why a stored session could not be restored, in the viewer's words: the server's own answer when it gave one. */
export function restoreFailure(error: unknown): string {
  if (error instanceof VelaError) return msg('server.restoreTrouble', { detail: error.detail.message || `${error.status}` });
  return msg('server.unreachable');
}
