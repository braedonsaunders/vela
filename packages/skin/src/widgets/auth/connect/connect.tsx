// One auth flow for every host. The core reducer owns navigation; existing session actions own
// password, code, Plex exchange, restoration and handoff, without exposing credentials to skins.
import { useEffect, useReducer, useRef, useState } from 'react';
import { Linking, Platform, ScrollView, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { authFlow, initialAuthFlow, selectedAuthFlow, type AuthFlow } from '@vela/core';
import { holdBack } from '../../../menu-key';
import { Alert, CodeTiles, Heading, Pill, Waiting, Words } from '../../common/controls';
import { useAuthLayout } from '../layout-context';
import { authTV, Stage } from '../stage';
import type { AuthActions, SessionAuth } from '../signed-out';
import { AddressStep, foundName } from './address';
import { Credentials } from './credentials';
import type { ServerActions, ServerProbe, ServersView } from './model';
import { PlexStep } from './plex';
import { ProfilePicker } from './profile-picker';
import { Reconnecting } from './reconnecting';
import { chooseDifferentServer } from './reconnect-note';
import { ServerRow } from './server-row';

export interface ConnectProps {
  servers: ServersView;
  actions: ServerActions;
  serverId?: string;
  onClose?(): void;
  onDownloads?(): void;
  onViewers?(): void;
  auth?: SessionAuth;
  authActions?: AuthActions;
  /** Owner-facing identity for the selected server. Its technical record name remains internal. */
  branding?: { wordmark: string; name?: string };
  /** This route is already the sign-in destination, with no server chooser behind it. */
  standaloneSignIn?: boolean;
  /** Open on Sign in with Plex, the server list behind it: a linked Plex server's account linked again. */
  plexLink?: boolean;
}

export function Connect({ servers, actions, onClose, onDownloads, onViewers, auth, authActions, serverId = '', branding, standaloneSignIn = false, plexLink = false }: ConnectProps) {
  const brandingName = branding?.name;
  useEffect(() => () => authActions?.cancelPlex(), [authActions]);
  const [flow, send] = useReducer(authFlow, servers.list.length, (count): AuthFlow => serverId
    ? selectedAuthFlow(serverId, count, !standaloneSignIn)
    : plexLink ? { step: { page: 'plex' }, history: [initialAuthFlow(count).step] } : initialAuthFlow(count));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [added, setAdded] = useState<{id: string; name: string; kind: string} | null>(null);
  const step = flow.step;
  const target = 'serverId' in step ? step.serverId : '';
  const savedRecord = servers.list.find(s => s.id === target);
  const record = savedRecord ?? (added?.id === target ? added : undefined);
  const kind = record?.kind ?? auth?.serverKind;
  const branded = !!brandingName && (target === servers.selectedId || target === auth?.serverId);
  const name = branded ? brandingName! : record?.name || 'server';
  useEffect(() => { if (serverId) send({ type: 'sync-server', serverId }); }, [serverId]);
  useEffect(() => { send({ type: 'servers', count: servers.list.length }); }, [servers.list.length]);
  useEffect(() => { if (auth?.phase === 'signed-in' && (step.page === 'signin' || step.page === 'code')) onClose?.(); }, [auth?.phase, step.page, onClose]);
  const pinBack = useRef<(() => void) | null>(null);
  const back = () => {
    setError(''); setNote('');
    if (step.page === 'server-plex') authActions?.cancelPlex();
    if (step.page === 'code') { void authActions?.cancelQuick(); actions.jellyfinQuickCancel(); }
    if (step.page === 'plex' || kind === 'plex') actions.plexCancel();
    if (flow.history.length) send({ type: 'back' });
    else onClose?.();
  };
  const remoteBack = () => (pinBack.current ?? back)();
  useEffect(() => {
    if (!flow.history.length && !onClose) return;
    const release = holdBack(() => { remoteBack(); return true; });
    if (Platform.OS !== 'web') return release;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); remoteBack(); } };
    window.addEventListener('keydown', key);
    return () => { release(); window.removeEventListener('keydown', key); };
  }, [flow, kind, authActions, actions, onClose]);
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { const result = await work() as {error?: string} | undefined; if (result?.error) setError(result.error); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not connect. Try again.'); }
    finally { setBusy(false); }
  };
  // Opened to link Plex again: ask for a code at once, as Sign in with Plex does.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (plexLink) void run(() => actions.plexStart()); }, []);
  const select = (id: string) => void run(async () => {
    setNote('');
    const result = await actions.select(id);
    if (!result.error) {
      if (!auth && servers.list.find(server => server.id === id)?.status === 'ready') onClose?.();
      send({ type: 'server', serverId: id });
    }
    return result;
  });
  const add = (found: ServerProbe) => void run(async () => {
    const result = await actions.add(found.kind, foundName(found), found.normalizedUrl, found.machineIdentifier);
    if (result.error) return result;
    setAdded({id: result.id, name: foundName(found), kind: found.kind});
    const selected = await actions.select(result.id);
    if (!selected.error) send({ type: 'server', serverId: result.id });
    return selected;
  });
  const quick = servers.jellyfinQuick?.serverId === target ? servers.jellyfinQuick : target === auth?.serverId ? auth.quick : null;
  useEffect(() => {
    if (auth?.quick && step.page === 'signin' && target === auth.serverId) send({type: 'code'});
  }, [auth?.quick, step.page, target]);
  const offline = step.page === 'signin' && target === auth?.serverId && auth?.phase === 'offline';
  const savedOffline = offline && !!auth.viewerId;
  const chooseServer = () => {
    setError('');
    setNote('');
    if (step.page === 'server-plex') authActions?.cancelPlex();
    if (step.page === 'code') { void authActions?.cancelQuick(); actions.jellyfinQuickCancel(); }
    if (kind === 'plex') actions.plexCancel();
    send({ type: 'choose' });
  };
  const title = savedOffline ? "You're offline" : step.page === 'choose' ? 'Choose a server' : step.page === 'add' ? 'Add a server' : step.page === 'plex' || step.page === 'server-plex' ? 'Sign in with Plex' : step.page === 'code' ? 'Use a code' : `Sign in to ${name}`;
  // Fabric ignores the no-common-ligatures font variant. Non-joiners keep the ffl glyphs distinct.
  const displayTitle = savedOffline ? title.replace('ffl', 'f\u200cf\u200cl') : title;
  const serverLink = step.page === 'server-plex';
  const link = serverLink ? auth?.plex : step.page === 'plex' || kind === 'plex' ? servers.plex : null;
  if (authTV() && link?.state === 'profiles') {
    return <Stage plexHome branding={branding}>
      <ProfilePicker tv profiles={link.profiles ?? []} busy={busy} error={error || (serverLink ? auth?.error : '')}
        backRef={pinBack} onBack={back} onChoose={(id, pin) => void run(() => serverLink
          ? authActions!.choosePlexProfile(id, pin) : actions.plexChooseProfile(id, pin))} />
    </Stage>;
  }

  return <Stage branding={branding} fitCard={step.page === 'choose'}><ConnectForm>
    {layout => {
      const serverPlex = step.page === 'signin' && target === auth?.serverId && auth.plexAvailable ? <Pill primary label="Sign in with Plex" testID="server-plex" height={layout?.tight ? 44 : 52} disabled={busy} onPress={() => { send({type: 'server-plex'}); void run(() => authActions!.startPlex()); }}><PlexMark /></Pill> : null;
      return <View style={{ gap: layout?.gap ?? 20, minHeight: 0, flexShrink: 1 }}>
        <View style={{ gap: layout?.tight ? 4 : 12 }}>
          {flow.history.length || onClose ? <Pill label={flow.history.length ? 'Back' : 'Cancel'} height={44} align="flex-start" onPress={back} testID="auth-back" /> : null}
          {!layout?.minimal ? <Heading title={displayTitle} accessibilityLabel={savedOffline ? title : undefined} /> : null}
          {!!target && !offline ? <Pill {...chooseDifferentServer} height={44} disabled={busy} onPress={chooseServer} /> : null}
          {onViewers ? <Pill label="Who's watching?" height={44} disabled={busy} onPress={onViewers} testID="auth-viewer-picker" /> : null}
        </View>
        {step.page === 'choose' ? <>
          <Pill label="Add a server" height={44} onPress={() => send({type: 'add'})} testID="auth-add" />
          <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
            {servers.list.map(server => <ServerRow key={server.id} server={server.selected && brandingName ? { ...server, name: brandingName } : server} busy={busy} removable={!server.selected || (server.id !== 'ether' && auth?.phase !== 'signed-in')} onSelect={select} onRemove={id => void run(() => actions.remove(id))} />)}
          </ScrollView>
        </> : step.page === 'add' ? <AddressStep servers={[]} busy={busy} probe={url => actions.probe(url)} onAdd={add} onSelect={select} onRemove={id => void run(() => actions.remove(id))} onPlex={() => { send({type: 'plex'}); void run(() => actions.plexStart()); }} error="" />
        : step.page === 'server-plex' ? <PlexStep link={auth?.plex ?? null} busy={busy} starting={busy && !auth?.plex} error={auth?.error ?? ''} onStart={() => void run(() => authActions!.startPlex())} onChoose={() => {}} onChooseProfile={(id, pin) => void run(() => authActions!.choosePlexProfile(id, pin))} onCancel={back} />
        : offline ? <Reconnecting name={name} auth={auth} busy={busy} onChooseServer={chooseServer} onDownloads={onDownloads} onRetry={() => void run(() => authActions?.retry?.() ?? Promise.resolve())} onSignInAgain={authActions?.signInAgain ? () => void run(() => authActions.signInAgain!()) : undefined} />
        : step.page === 'plex' || kind === 'plex' ? <PlexStep link={servers.plex} busy={busy} starting={busy && !servers.plex} error="" onStart={() => void run(() => actions.plexStart())} onChoose={id => void run(async () => { const result = await actions.plexChoose(id); if (!result.error && result.id) { setNote(result.note ?? ''); setAdded({id: result.id, name: 'server', kind: result.note ? 'ether' : 'plex'}); send({type: 'server', serverId: result.id}); } return result; })} onChooseProfile={(id, pin) => void run(() => actions.plexChooseProfile(id, pin))} onCancel={back} />
        : step.page === 'code' ? <View style={{ gap: layout?.gap ?? 18, alignItems: 'center' }}>
          {quick?.code ? <CodeTiles code={quick.code} testID="connect-code" /> : <Waiting>Requesting a code…</Waiting>}
          {quick?.status === 'expired' || quick?.status === 'denied' ? <Alert>{quick.status === 'expired' ? 'Code expired. Go back to request another.' : 'Code rejected. Try again.'}</Alert> : quick?.verificationUrl ? <>
            <Waiting>Open the verification page in Silo and enter this code.</Waiting>
            <Pill label="Open verification page" height={44} onPress={() => void Linking.openURL(quick.verificationUrl!)} />
          </> : <Waiting>On a signed-in device, open Quick Connect and enter this code.</Waiting>}
          {quick?.expiresLabel ? <Words rows={{ 'font-size': '12px', color: '$ui.inkQuiet' }}>{`Code expires at ${quick.expiresLabel}.`}</Words> : null}
        </View> : auth?.phase === 'starting' || auth?.phase === 'redeeming' ? <Waiting>{auth.phase === 'redeeming' ? `Signing in to ${name}…` : `Connecting to ${name}…`}</Waiting>
        : target === auth?.serverId && auth.plexAvailable && !auth.passwordAvailable && !auth.quickAvailable ? serverPlex
        : <Credentials allowsEmptyPassword={savedRecord?.allowsEmptyPassword} secondary={serverPlex} busy={busy} canPassword={target === auth?.serverId ? auth.passwordAvailable : true} canQuick={target === auth?.serverId ? auth.quickAvailable : true} compact={layout?.landscape || layout?.minimal}
          onSignIn={(username, password) => void run(() => kind === 'ether' && authActions ? authActions.signIn(username, password) : actions.jellyfinSignIn(target, username, password))}
          onQuick={() => void run(async () => { if (kind === 'ether' && authActions) await authActions.startQuick(); else await actions.jellyfinQuickStart(target); send({type: 'code'}); })} />}

        {/* Signed out after the server refused the session: the viewer's kept downloads still play. */}
        {onDownloads && !offline && step.page === 'signin' ? <Pill label="Open Downloads" testID="signin-downloads" height={44} onPress={onDownloads} /> : null}
        {auth?.secureOrigin && step.page === 'signin' ? <Pill label="Use secure connection" height={44} onPress={() => void run(async () => { const result = await authActions?.secureSwitch(); if (result?.error) return result; if (result?.url) { if (Platform.OS === 'web') window.location.assign(result.url); else await Linking.openURL(result.url); } })} /> : null}
        {note && step.page === 'signin' ? <Words rows={{ 'font-size': '13px', color: '$ui.inkSecondary' }}>{note}</Words> : null}
        {error || (step.page === 'signin' && auth?.phase !== 'offline' && auth?.error) ? <ScrollView style={{maxHeight: layout?.tight ? 56 : 120, flexShrink: 1}}><Alert>{error || auth?.error || ''}</Alert></ScrollView> : null}
      </View>;
    }}
  </ConnectForm></Stage>;
}

function ConnectForm({ children }: { children(layout: ReturnType<typeof useAuthLayout>): React.ReactNode }) {
  return children(useAuthLayout());
}

/** Plex's familiar gold chevron, decorative because the button already has a complete label. */
function PlexMark() {
  return <Svg width={17} height={22} viewBox="0 0 17 22">
    <Path fill="#E5A00D" d="M0 0h6.2L17 11 6.2 22H0l10.8-11z" />
  </Svg>;
}
