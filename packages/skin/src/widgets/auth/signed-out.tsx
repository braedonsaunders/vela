// Every signed-out host draws the same server chooser and sign-in flow in its active skin UI.
import { HostContext, type SkinHost } from '../../host';
import { View } from 'react-native';
import { Pill } from '../common/controls';
import type { RNode } from '../../resolve';
import { Connect } from './connect/connect';
import type { ServerActions, ServersView } from './connect/model';

/** The session's sign-in state for the selected server (packages/core, `s.auth`). */
export interface SessionAuth {
  phase: 'starting' | 'redeeming' | 'signed-out' | 'signed-in' | 'offline';
  serverId: string;
  viewerId?: string;
  serverKind: string;
  passwordAvailable: boolean;
  plexAvailable?: boolean;
  plexHomeAvailable?: boolean;
  plex?: import('./connect/model').PlexLink | null;
  quickAvailable: boolean;
  secureOrigin: string;
  error: string;
  /** Offline: when (epoch ms) the next automatic attempt runs; 0 while one runs or none is due. */
  retryAt?: number;
  /** Offline: an attempt to restore the session is in flight. */
  restoring?: boolean;
  /** Offline: restore attempts that have failed in a row. */
  failures?: number;
  quick: null | { code: string; verificationUrl?: string; expiresLabel: string; error?: string; status: 'pending' | 'expired' | 'denied' };
}

export interface AuthActions {
  retry?(): Promise<void>;
  /** Leave a session that will not restore: forget it here and show sign-in. */
  signInAgain?(): Promise<void>;
  signIn(username: string, password: string): Promise<unknown>;
  startPlex(): Promise<void>;
  cancelPlex(): void;
  choosePlexProfile(profileId: string, pin?: string): Promise<void>;
  startQuick(): Promise<unknown>;
  cancelQuick(): unknown;
  secureSwitch(): Promise<{ url: string; error: string }>;
}

export interface SignedOutProps {
  /** The host for the auth route: the active document, viewport and view state. */
  host: SkinHost;
  /** Retained for source compatibility; shared widgets own auth layout in every skin. */
  route: RNode;
  auth: SessionAuth;
  actions: AuthActions;
  servers: ServersView;
  serverActions: ServerActions;
  /** A server pack's stage art (image paths), when the server offers one. */
  onDownloads?(): void;
  onViewers?(): void;
  art?: { backdrop: string; wordmark: string; name?: string };
}

export function SignedOut({ host, auth, actions, servers, serverActions, art, onDownloads, onViewers }: SignedOutProps) {
  return <HostContext.Provider value={host}>
    <Connect serverId={auth.serverId} servers={servers} actions={serverActions} auth={auth} authActions={actions} branding={art}
      standaloneSignIn onDownloads={onDownloads} />
    {onViewers && !auth.plex && !auth.quick ? <View style={{
      position: 'absolute', top: host.viewport.insets.top + 16, right: (host.viewport.sides?.right ?? 0) + 16,
    }}>
      <Pill label="Who's watching?" height={44} onPress={onViewers} testID="auth-viewer-picker" />
    </View> : null}
  </HostContext.Provider>;
}
