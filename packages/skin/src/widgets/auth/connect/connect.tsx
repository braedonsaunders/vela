// One auth flow for every host. The core reducer owns navigation; existing session actions own
// password, code, Plex exchange, restoration and handoff, without exposing credentials to skins.
// Each page is a step on the stage (step.tsx): the steps dissolve into each other, the horizon
// makes room for each, and the Back control lives in the stage's corner.
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { authFlow, initialAuthFlow, msg, selectedAuthFlow, type AuthFlow } from '@vela/core';
import { holdBack } from '../../../menu-key';
import { Alert, CodeTiles, Pill, Waiting, Words } from '../../common/controls';
import { useLook } from '../../common/look';
import { SAIL_DRAWN_MS, Wordmark, WORDMARK_ASPECT } from '../sail';
import { Stage, useStage } from '../stage';
import { Rise, StepFrame, Steps, useStepIndex } from '../step';
import type { AuthActions, SessionAuth } from '../signed-out';
import { AddressStep, foundName } from './address';
import { openingServer, type ServerActions, type ServerProbe, type ServersView } from './model';
import { PlexStep } from './plex';
import { PlexMark } from './plex-mark';
export { PlexMark } from './plex-mark';
import { ServerSignIn } from './server-sign-in';
import { Reconnecting } from './reconnecting';
import { ServerRow } from './server-row';
import { kindLabel, plexDetail, serverAddress, stepCopy, stepDirection, stepKey } from './steps';
import { TextAction } from './text-action';

export interface ConnectProps {
  servers: ServersView;
  actions: ServerActions;
  serverId?: string;
  onClose?(): void;
  onDownloads?(): void;
  auth?: SessionAuth;
  authActions?: AuthActions;
  /** Owner-facing identity for the selected server. Its technical record name remains internal. */
  branding?: { wordmark?: string; name?: string };
  /** Open on Sign in with Plex, the server list behind it: a linked Plex server's account linked again. */
  plexLink?: boolean;
}

export function Connect(props: ConnectProps) {
  return <Stage branding={props.branding}>
    {props.auth?.secretsAvailable === false
      ? <Steps id="protected-storage" direction="forward">
          <StepFrame align="centre" title={msg('connect.signIn.eyebrow')}
            body={<Alert>{msg('connect.storageUnavailable')}</Alert>}
            actions={props.onClose || props.onDownloads ? <>
              {props.onDownloads ? <Pill label={msg('ui.downloads')} onPress={props.onDownloads} /> : null}
              {props.onClose ? <Pill label={msg('ui.back')} onPress={props.onClose} /> : null}
            </> : undefined} />
        </Steps>
      : <ConnectFlow {...props} />}
  </Stage>;
}

function ConnectFlow({ servers, actions, onClose, onDownloads, auth, authActions, serverId = '', branding, plexLink = false }: ConnectProps) {
  const brandingName = branding?.name;
  const stage = useStage();
  const layout = stage?.layout;
  useEffect(() => () => authActions?.cancelPlex(), [authActions]);
  useEffect(() => () => actions.plexCancel(), [actions]);
  const [flow, send] = useReducer(authFlow, servers.list.length, (count): AuthFlow => serverId
    ? selectedAuthFlow(serverId, count)
    : plexLink ? { step: { page: 'plex' }, history: [initialAuthFlow(count).step] } : initialAuthFlow(count));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  // The viewer chose to sign in with a username and password rather than Plex.
  const [typing, setTyping] = useState(false);
  const [added, setAdded] = useState<{id: string; name: string; kind: string} | null>(null);
  const step = flow.step;
  const target = 'serverId' in step ? step.serverId : '';
  useEffect(() => setTyping(false), [target]);
  const savedRecord = servers.list.find(s => s.id === target);
  const record = savedRecord ?? (added?.id === target ? added : undefined);
  const kind = record?.kind ?? auth?.serverKind;
  const branded = !!brandingName && (target === servers.selectedId || target === auth?.serverId);
  const name = branded ? brandingName! : record?.name || 'server';
  useEffect(() => { if (serverId) send({type: 'sync-server', serverId}); }, [serverId]);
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
  const backRef = useRef(back);
  backRef.current = () => (pinBack.current ?? back)();
  const canGoBack = !!flow.history.length || !!onClose;
  const backLabel = flow.history.length ? 'Back' : 'Cancel';
  useEffect(() => {
    stage?.setBack(canGoBack ? { label: backLabel, onPress: () => backRef.current() } : null);
  }, [canGoBack, backLabel]);
  useEffect(() => () => stage?.setBack(null), []);
  useEffect(() => {
    if (!flow.history.length && !onClose) return;
    const release = holdBack(() => { backRef.current(); return true; });
    if (Platform.OS !== 'web') return release;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); backRef.current(); } };
    window.addEventListener('keydown', key);
    return () => { release(); window.removeEventListener('keydown', key); };
  }, [flow, kind, authActions, actions, onClose]);
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setError('');
    try {
      const result = await work() as { error?: string } | boolean | undefined;
      const failure = typeof result === 'object' ? result?.error : undefined;
      if (failure) setError(failure);
      return result !== false && !failure;
    } catch {
      setError(msg('server.signInFailed'));
      return false;
    } finally {
      setBusy(false);
    }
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
  const startPlex = () => { send({type: 'plex'}); void run(() => actions.plexStart()); };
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
    send(servers.list.length ? {type: 'choose'} : {type: 'add'});
  };
  const connecting = step.page === 'signin' && (auth?.phase === 'starting' || auth?.phase === 'redeeming') && target === auth?.serverId;
  const plexPage = step.page === 'plex' || step.page === 'server-plex' || (step.page === 'signin' && kind === 'plex' && !offline);
  const plexLinkState = step.page === 'server-plex' ? auth?.plex ?? null : servers.plex;
  const pickingProfile = plexPage && plexLinkState?.state === 'profiles';
  const setProfileMode = stage?.setProfileMode;
  useLayoutEffect(() => { setProfileMode?.(pickingProfile); }, [setProfileMode, pickingProfile]);
  const detail = plexPage ? plexDetail(plexLinkState, busy && !plexLinkState, step.page === 'server-plex' ? auth?.error ?? '' : error) : offline ? 'offline' : connecting ? 'connecting' : '';
  const key = stepKey(step, detail);
  // The way the flow moved, kept until the next step so a re-render does not flip it.
  const depth = useRef({ key, history: flow.history.length, direction: 'forward' as ReturnType<typeof stepDirection> });
  if (depth.current.key !== key) depth.current = { key, history: flow.history.length, direction: stepDirection(depth.current.history, flow.history.length) };
  const copy = stepCopy({ page: plexPage && step.page === 'signin' ? 'plex' : step.page, first: !flow.history.length && !onClose, name, savedOffline, plex: detail, quickExpired: step.page === 'code' && (quick?.status === 'expired' || quick?.status === 'denied') });
  // Fabric ignores the no-common-ligatures font variant. Non-joiners keep the ffl glyphs distinct.
  const title = savedOffline ? copy.title.replace('ffl', 'f‌f‌l') : copy.title;
  const titleLabel = savedOffline ? copy.title : undefined;
  const waiting = (plexPage && (detail === 'link' || (detail === 'servers' && !plexLinkState?.choices.length)))
    || (step.page === 'code' && quick?.status !== 'expired' && quick?.status !== 'denied') || connecting || (offline && !savedOffline);
  useEffect(() => { stage?.setWaiting(!!waiting); }, [waiting]);
  useEffect(() => { stage?.setDeep(flow.history.length > 0 || plexPage || step.page === 'code'); }, [flow.history.length, plexPage, step.page]);
  useEffect(() => () => stage?.setWaiting(false), []);
  const controlHeight = layout?.controlHeight ?? 56;
  const failure = error || (step.page === 'signin' && auth?.phase !== 'offline' && auth?.error) || '';
  const extras = <>
    {step.page === 'signin' && target === auth?.serverId && auth.phase === 'signed-out' && !!auth.retryAt && authActions?.retry
      ? <Pill label="Retry" testID="auth-retry" disabled={busy} onPress={() => void run(() => authActions.retry!())} /> : null}
    {onDownloads && step.page === 'signin' ? <Pill label="Open Downloads" testID="signin-downloads" height={48} onPress={onDownloads} /> : null}
    {auth?.secureOrigin && step.page === 'signin' ? <Pill label="Use secure connection" height={48} onPress={() => void run(async () => { const result = await authActions?.secureSwitch(); if (result?.error) return result; if (result?.url) { if (Platform.OS === 'web') window.location.assign(result.url); else await Linking.openURL(result.url); } })} /> : null}
    {note && step.page === 'signin' ? <Words rows={{ 'font-size': '14px', color: '$ui.inkSecondary' }} style={{ textAlign: 'center' }}>{note}</Words> : null}
  </>;
  const alert = failure ? <Alert>{failure}</Alert> : null;

  let page;
  if (step.page === 'add') {
    const first = copy.title === 'Vela' && !brandingName;
    page = <StepFrame align="low"
      heading={first ? <WelcomeMark /> : undefined}
      title={first ? undefined : brandingName && !flow.history.length ? brandingName : copy.title}
      subtitle={copy.subtitle}
      body={alert}
      actions={<>
        <Pill primary preferFocus={stage?.ready && !busy} label="Continue with Plex" testID="connect-plex" height={controlHeight} disabled={busy} onPress={startPlex}><PlexMark /></Pill>
        <Pill label="Enter a server address" testID="connect-address-open" height={controlHeight} disabled={busy} onPress={() => send({type: 'address'})} />
        {onDownloads ? <TextAction label="Open Downloads" testID="welcome-downloads" onPress={onDownloads} /> : null}
      </>}
    />;
  } else if (step.page === 'address') {
    page = <StepFrame title={copy.title} subtitle={copy.subtitle}
      body={<AddressStep address={address} onAddress={setAddress} servers={[]} busy={busy} probe={url => actions.probe(url)} onAdd={add} onSelect={select} onRemove={id => void run(() => actions.remove(id))} error={error} />} />;
  } else if (step.page === 'choose') {
    page = <StepFrame title={copy.title} subtitle={copy.subtitle}
      body={<><ServerList servers={servers} brandingName={brandingName} canRemoveSelected={auth?.phase !== 'signed-in'} busy={busy} onSelect={select} onRemove={id => void run(() => actions.remove(id))} />{alert}</>}
      actions={<Pill label="Add a server" testID="auth-add" height={controlHeight} onPress={() => send({type: 'add'})} />} />;
  } else if (step.page === 'server-plex') {
    page = <PlexStep title={copy.title} subtitle={copy.subtitle} link={auth?.plex ?? null} busy={busy} starting={busy && !auth?.plex} error={error || auth?.error || ''} onStart={() => void run(() => authActions!.startPlex())} onChoose={() => {}} onChooseProfile={(id, pin) => run(() => authActions!.choosePlexProfile(id, pin))} backRef={pinBack} onCancel={back}
      onPassword={auth?.passwordAvailable ? () => { setTyping(true); back(); } : undefined} />;
  } else if (offline) {
    page = <StepFrame title={savedOffline ? title : `Reconnecting to ${name}`}
      body={<Reconnecting name={name} auth={auth!} busy={busy} onChooseServer={chooseServer} onDownloads={onDownloads} onRetry={() => void run(() => authActions?.retry?.() ?? Promise.resolve())} onSignInAgain={authActions?.signInAgain ? () => void run(() => authActions.signInAgain!()) : undefined} />} />;
    if (titleLabel) page = <View accessibilityLabel={titleLabel} style={{ flexGrow: 1 }}>{page}</View>;
  } else if (plexPage) {
    page = <PlexStep title={copy.title} subtitle={copy.subtitle} link={servers.plex} busy={busy} starting={busy && !servers.plex} error={error} onStart={() => void run(() => actions.plexStart())} onChoose={id => void run(async () => { const result = await actions.plexChoose(id); if (!result.error && result.id) { setNote(result.note ?? ''); setAdded({id: result.id, name: 'server', kind: result.note ? 'ether' : 'plex'}); send({type: 'server', serverId: result.id}); } return result; })} onChooseProfile={(id, pin) => run(() => actions.plexChooseProfile(id, pin))} backRef={pinBack} onCancel={back} />;
  } else if (step.page === 'code') {
    const codeError = error || quick?.error || (!quick && auth?.error) || '';
    const ended = quick?.status === 'expired' || quick?.status === 'denied' || (!quick && !!codeError && !busy);
    page = <StepFrame title={copy.title} align="centre" subtitle={quick?.code && !ended ? quick.verificationUrl ? 'Open the verification page in Silo and enter this code.' : 'Open Quick Connect on a signed-in device and enter this code.' : ''}
      body={<View style={{ gap: layout?.gap ?? 16, alignItems: 'center' }}>
        {ended ? null : <Rise index={2} style={{ width: '100%' }}>{quick?.code ? <CodeTiles code={quick.code} testID="connect-code" large /> : <Waiting>Requesting a code…</Waiting>}</Rise>}
        {codeError ? <Alert>{codeError}</Alert> : ended
          ? <Alert>{msg(quick?.status === 'expired' ? 'server.codeExpired' : 'server.codeDenied')}</Alert> : quick?.code ? <Rise index={3}><Waiting>Waiting for approval…</Waiting></Rise> : null}
        {quick?.verificationUrl && !ended ? <Pill label="Open verification page" onPress={() => void Linking.openURL(quick.verificationUrl!)} /> : null}
        {quick?.expiresLabel && !ended ? <Words rows={{ 'font-size': '13px', color: '$ui.inkQuiet' }}>{`Code expires at ${quick.expiresLabel}.`}</Words> : null}
      </View>} actions={ended ? <Pill primary preferFocus label="Get a new code" testID="connect-quick-again" height={controlHeight} disabled={busy}
        onPress={() => void run(() => kind === 'ether' && authActions ? authActions.startQuick() : actions.jellyfinQuickStart(target))} /> : undefined} />;
  } else if (connecting) {
    page = <StepFrame title={copy.title} align="centre" body={<Rise index={1} style={{ alignItems: 'center' }}><Waiting>{auth!.phase === 'redeeming' ? `Signing in to ${name}…` : `Connecting to ${name}…`}</Waiting></Rise>} />;
  } else {
    const own = target === auth?.serverId;
    const option = savedRecord;
    const identity = { name, kindLabel: kindLabel(kind, option?.kindLabel), address: serverAddress(option?.origin, option?.basePath) };
    const plex = own && !!auth.plexAvailable, password = own ? auth.passwordAvailable : true, quickOffered = own ? auth.quickAvailable : true;
    page = <ServerSignIn typing={typing} onTyping={() => setTyping(true)} server={identity} plex={plex} password={password} allowsEmptyPassword={option?.allowsEmptyPassword} quick={quickOffered} busy={busy} minimal={layout?.minimal}
      error={failure || (!plex && !password && !quickOffered ? 'No sign-in methods are available. Use a different server.' : '')}
      extras={extras}
      onPlex={() => { send({type: 'server-plex'}); void run(() => authActions!.startPlex()); }}
      onSignIn={(username, secret) => run(() => kind === 'ether' && authActions ? authActions.signIn(username, secret) : actions.jellyfinSignIn(target, username, secret))}
      onQuick={() => void run(async () => {
        if (kind === 'ether' && authActions) return authActions.startQuick();
        const result = await actions.jellyfinQuickStart(target);
        if (!result.error) send({ type: 'code' });
        return result;
      })}
      onChangeServer={chooseServer} />;
  }
  return <Steps id={key} direction={depth.current.direction}>{page}</Steps>;
}

/** The first screen's heading: "vela", written in after the sail has drawn. */
function WelcomeMark() {
  const stage = useStage();
  const look = useLook();
  const height = stage?.layout.compact ? 44 : 52;
  return <View accessible accessibilityRole="header" accessibilityLabel="Vela" style={{ height, width: height * WORDMARK_ASPECT }}>
    {stage?.ready !== false ? <Wordmark height={height} write={!look.still && !stage?.plan.split} delay={stage?.first ? SAIL_DRAWN_MS - 700 : 120} colour={look.ui.ink} /> : null}
  </View>;
}

function ServerList({ servers, brandingName, canRemoveSelected, busy, onSelect, onRemove }: { servers: ServersView; brandingName?: string; canRemoveSelected: boolean; busy: boolean; onSelect(id: string): void; onRemove(id: string): void }) {
  const from = useStepIndex();
  // Chosen once: a server that answers later must not take the focus from the viewer.
  const [opening] = useState(() => openingServer(servers.list));
  return <View style={{ gap: 10 }}>
    {servers.list.map((server, i) => (
      <Rise key={server.id} index={from + i}>
        <ServerRow server={server.selected && brandingName ? { ...server, name: brandingName } : server} busy={busy} removable={!server.selected || (server.id !== 'ether' && canRemoveSelected)} preferred={server.id === opening} onSelect={onSelect} onRemove={onRemove} />
      </Rise>
    ))}
  </View>;
}
