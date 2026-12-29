// What Connect a server and the server switcher draw, and what they ask for. The shapes are the
// session store's (packages/core: `s.servers`, `vela.servers.*`), restated here so the skin
// package does not depend on the data package; the app passes the store's values straight in.

import { msg } from '@vela/core';

/** A configured server, presentation-safe (no credentials). */
export interface ServerOption {
  id: string;
  name: string;
  origin?: string;
  basePath?: string;
  etherOrigin?: string;
  kind: string;
  kindLabel: string;
  allowsEmptyPassword?: boolean;
  selected: boolean;
  status: 'ready' | 'signed-out' | 'unreachable';
  viewer: string;
  /** Why it is not ready, in the viewer's words, or empty. */
  message: string;
}

/** The server a remote starts on: the first one that can be opened, or else the one last used. */
export function openingServer(servers: readonly ServerOption[]): string | undefined {
  return (servers.find(server => server.status === 'ready') ?? servers.find(server => server.selected) ?? servers[0])?.id;
}

export function credentialsReady(username: string, password: string, allowsEmptyPassword: boolean): boolean {
  return username.trim() !== '' && (allowsEmptyPassword || password !== '');
}

/** Whether what is typed can be a whole address yet. Checking `10.77.0` asks a wrong server, and on an
 * iPhone or iPad brings up the question about the local network in the middle of typing. */
export function addressComplete(value: string): boolean {
  const authority = value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0]!;
  if (!authority || /[.:]$/.test(authority)) return false;
  const host = authority.replace(/:\d+$/, '');
  return !/^[\d.]+$/.test(host) || host.split('.').length === 4;
}

export type ProbeState = '' | 'checking' | 'found' | 'invalid' | 'unreachable' | 'unsupported' | 'insecure' | 'failed';

/** What an address answered before any credential was sent. */
export interface ServerProbe {
  url: string;
  state: ProbeState;
  kind: string;
  kindLabel: string;
  name: string;
  version: string;
  normalizedUrl: string;
  machineIdentifier?: string;
  /** Why it cannot be added (invalid, unreachable, unsupported, insecure HTTP), or empty. */
  message: string;
}

/** A check always settles in a displayable state, including when the host throws before networking. */
export async function checkServerAddress(probe: (url: string) => Promise<ServerProbe>, url: string): Promise<ServerProbe> {
  try { return await probe(url); }
  catch {
    return { url, state: 'failed', kind: '', kindLabel: '', name: '', version: '', normalizedUrl: '',
      message: msg('connect.checkFailed') };
  }
}

export interface PlexChoice {
  id: string;
  name: string;
  owned: boolean;
  connectionLabel: string;
  recommended: boolean;
}

/** plex.tv linking: the PIN to enter at plex.tv/link, then the account's servers to choose from. */
export interface PlexLink {
  code: string;
  linkUrl: string;
  approvalUrl?: string;
  state: 'waiting' | 'linked' | 'expired' | 'failed' | 'profiles';
  choices: PlexChoice[];
  error?: string;
  profiles?: { id: string; name: string; protected: boolean; avatarUrl?: string; restricted?: boolean }[];
}

/** A Jellyfin or Emby Quick Connect code waiting for approval on the server. */
export interface QuickCode {
  serverId: string;
  verificationUrl?: string;
  code: string;
  expiresLabel: string;
  status: 'pending' | 'expired' | 'denied';
  error?: string;
}

export interface ServersView {
  list: ServerOption[];
  selectedId: string;
  plex: PlexLink | null;
  jellyfinQuick: QuickCode | null;
}

/** A server action's outcome: the server it concerns, or why it failed. */
export interface Outcome {
  note?: string;
  id: string;
  error: string;
}

export interface ServerActions {
  probe(url: string): Promise<ServerProbe>;
  add(kind: string, name: string, url: string, machineIdentifier?: string): Promise<Outcome>;
  select(id: string): Promise<Outcome>;
  remove(id: string): Promise<Outcome>;
  plexStart(): Promise<unknown>;
  plexChoose(choiceId: string): Promise<Outcome>;
  /** Sign in as one member of a linked Plex Home (state 'profiles'). */
  plexChooseProfile(id: string, pin?: string): Promise<Outcome>;
  plexCancel(): void;
  jellyfinSignIn(id: string, username: string, password: string): Promise<Outcome>;
  jellyfinQuickStart(id: string): Promise<{ error: string }>;
  jellyfinQuickCancel(): void;
}
