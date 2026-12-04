import { randomId } from '../protocol/id';
import type { Tokens } from '../wire';
import type { SecretStore } from './index';

export interface SavedProfile {
  id: string;
  providerId: string;
  name: string;
  avatar?: string;
  protected?: boolean;
}

export interface SavedAccount {
  id: string;
  providerId?: string;
  name: string;
  avatar?: string;
  profiles: SavedProfile[];
}

export interface ViewerSelection {
  accountId: string;
  profileId: string;
}

interface Roster {
  version: 1;
  accounts: SavedAccount[];
  active: ViewerSelection | null;
}

export interface ViewerSession {
  tokens: Tokens;
  plexAccount?: string;
}

export const viewerRosterPrefix = 'vela.viewer-roster.';

/** One roster per server, with credentials addressed by an immutable profile scope. */
export class ViewerRoster {
  constructor(private readonly store: SecretStore, readonly serverId: string, private readonly sharedSession = false) {}

  private get rosterKey(): string { return viewerRosterPrefix + this.serverId; }

  private sessionKey({ accountId, profileId }: ViewerSelection): string {
    return `vela.viewer-session.${this.serverId}.${accountId}.${profileId}`;
  }

  private accountKey(accountId: string): string { return `vela.viewer-account.${this.serverId}.${accountId}`; }

  private read(): Roster | null {
    const raw = this.store.get(this.rosterKey);
    if (!raw) return null;
    const roster = JSON.parse(raw) as Roster;
    if (roster?.version !== 1 || !Array.isArray(roster.accounts)) throw new Error('Invalid viewer roster');
    return roster;
  }

  private write(roster: Roster): void { this.store.set(this.rosterKey, JSON.stringify(roster)); }

  /** Publish the migration only after its session is durable. A retry reuses its keys. */
  migrate(legacy: () => ViewerSession | null, retireLegacy: () => void,
    accountIdentity?: (tokens: Tokens) => { id: string; name: string } | undefined): void {
    if (!this.read()) {
      const previous = legacy();
      const roster: Roster = { version: 1, accounts: [], active: null };
      if (previous) {
        const selection = { accountId: 'legacy', profileId: 'legacy' };
        const { id, name } = previous.tokens.viewer;
        const identity = accountIdentity?.(previous.tokens);
        roster.accounts.push({ id: selection.accountId, providerId: identity?.id, name: identity?.name ?? name,
          profiles: [{ id: selection.profileId, providerId: id, name }] });
        roster.active = selection;
        this.writeSession(selection, previous);
      }
      this.write(roster);
    }
    retireLegacy();
  }

  accounts(): readonly SavedAccount[] { return this.read()?.accounts ?? []; }

  initialized(): boolean { return this.read() !== null; }

  selected(): ViewerSelection | null { return this.read()?.active ?? null; }

  private profile(roster: Roster | null, selection: ViewerSelection): SavedProfile | undefined {
    return roster?.accounts.find(account => account.id === selection.accountId)
      ?.profiles.find(profile => profile.id === selection.profileId);
  }

  session(selection: ViewerSelection): ViewerSession | null {
    if (!this.profile(this.read(), selection)) return null;
    const raw = this.store.get(this.sessionKey(selection));
    if (!raw) return null;
    const session = JSON.parse(raw) as ViewerSession;
    if (!this.sharedSession) return session;
    const account = this.store.get(this.accountKey(selection.accountId));
    return account ? { ...session, tokens: { ...session.tokens, ...JSON.parse(account) } } : null;
  }

  private writeSession(selection: ViewerSelection, session: ViewerSession | null): void {
    if (this.sharedSession && session) {
      const { accessToken, refreshToken, expiresAt, ...profile } = session.tokens;
      this.store.set(this.accountKey(selection.accountId), JSON.stringify({ accessToken, refreshToken, expiresAt }));
      this.store.set(this.sessionKey(selection), JSON.stringify({ ...session, tokens: profile }));
      return;
    }
    this.store.set(this.sessionKey(selection), session ? JSON.stringify(session) : '');
  }

  /** An in-flight refresh may finish after a switch, but never resurrect a removed profile. */
  updateSession(selection: ViewerSelection, session: ViewerSession | null): boolean {
    const profile = this.profile(this.read(), selection);
    if (!profile || (session && profile.providerId !== session.tokens.viewer.id)) return false;
    this.writeSession(selection, session);
    return true;
  }

  add(session: ViewerSession, identity: { accountId?: string; providerId?: string; name?: string } = {},
    details: Pick<SavedProfile, 'avatar' | 'protected'> = {}): ViewerSelection {
    const roster = this.read() ?? { version: 1, accounts: [], active: null };
    const viewer = session.tokens.viewer;
    const providerId = identity.providerId ?? viewer.id;
    let account = identity.accountId
      ? roster.accounts.find(row => row.id === identity.accountId)
      : roster.accounts.find(row => row.providerId === providerId)
        ?? roster.accounts.find(row => !row.providerId && row.profiles.some(profile => profile.providerId === viewer.id));
    if (identity.accountId && !account) throw new Error('Account was removed');
    if (!account) {
      account = { id: randomId(), providerId, name: identity.name ?? viewer.name, profiles: [] };
      roster.accounts.push(account);
    }
    if (!identity.accountId) account.providerId = providerId;
    const previous = account.profiles.find(profile => profile.providerId === viewer.id);
    const profile = { ...previous, ...details, id: previous?.id ?? randomId(), providerId: viewer.id, name: viewer.name };
    const selection = { accountId: account.id, profileId: profile.id };
    this.writeSession(selection, session);
    account.profiles = [...account.profiles.filter(row => row.id !== profile.id), profile];
    this.write(roster);
    return selection;
  }

  select(selection: ViewerSelection | null): void {
    const roster = this.read() ?? { version: 1, accounts: [], active: null };
    if (selection && !this.session(selection)) throw new Error('Viewer is signed out');
    this.write({ ...roster, active: selection });
  }

  clear(): void {
    for (const account of this.accounts()) {
      for (const profile of account.profiles) this.remove({ accountId: account.id, profileId: profile.id });
    }
    this.store.set(this.rosterKey, '');
  }

  /** Clear the selection before deleting credentials so late work cannot reactivate the profile. */
  remove(selection: ViewerSelection): void {
    const roster = this.read();
    if (!roster || !this.profile(roster, selection)) return;
    const account = roster.accounts.find(row => row.id === selection.accountId)!;
    account.profiles = account.profiles.filter(row => row.id !== selection.profileId);
    if (!account.profiles.length) roster.accounts = roster.accounts.filter(row => row !== account);
    if (roster.active?.accountId === selection.accountId && roster.active.profileId === selection.profileId) roster.active = null;
    this.write(roster);
    this.writeSession(selection, null);
    if (this.sharedSession && !account.profiles.length) this.store.set(this.accountKey(account.id), '');
  }
}
