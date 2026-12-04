import { useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, View, type LayoutRectangle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { msg, VelaError, type ClientLaunch, type ClientLaunchAction } from '@vela/core';
import { canLaunchPluginApp, canListenForCompanions, VelaEmbedView } from '@vela/player';
import { InteractiveAppControls } from '@vela/skin';
import { quietPlayback } from '@vela/skin/src/quiet-playback';
import { useScreenAwake } from '@vela/skin/src/widgets/player/wake-lock';
import { aboutApp, clientLaunchParentOrigin } from '../../../src/data/platform';
import { readCompanionBundle, useCompanions } from '../../../src/interactive/companions';
import { readKeyboardHints } from '../../../src/interactive/keyboard';
import { interactiveLayout } from '../../../src/interactive/layout';
import { clientLaunchFailure } from '../../../src/interactive/launch-failure';
import { startClientAppRenewal } from '../../../src/interactive/renewal';
import { router } from '../../../src/router';
import { useVela } from '../../../src/vela';

const protocol = 'ether.clientLaunch';
const emptyFrame = { x: 0, y: 0, width: 0, height: 0 };
const exitDeadlineMs = 1_500;
// The runtime may spend 90 seconds preparing scoped content after it starts loading.
const initDeadlineMs = 120_000;
type Command = 'init' | 'pause' | 'resume' | 'invoke' | 'renew' | 'quit' | 'suspend' | 'reserveController' | 'revokeController';
type LeaveReason = 'back' | 'quit';
type Launch = ClientLaunch & { intent: 'play' | 'prefetch' };
type Pending = {
  id: string;
  type: Command;
  payload?: { actionId?: string; value?: number; confirmationToken?: string; slot?: number; background?: boolean; close?: boolean };
  after?: () => void;
  onError?: () => void;
};

export default function PluginApp() {
  const { id, restart } = useLocalSearchParams<{ id: string; restart?: string }>();
  return <InteractiveAppSurface key={id} id={id} restart={restart === '1'} />;
}

function InteractiveAppSurface({ id, restart }: { id: string; restart: boolean }) {
  const { host, store } = useVela();
  const navigation = useNavigation();
  const skin = host('watch', id);
  const insets = useSafeAreaInsets();
  const [surface, setSurface] = useState<LayoutRectangle>(emptyFrame);
  const [frame, setFrame] = useState<LayoutRectangle>(emptyFrame);
  const [toolbar, setToolbar] = useState<LayoutRectangle>();
  const { key: layoutKey, reserved } = useMemo(() => {
    const slot = frame.width > 0 && frame.height > 0 ? frame : { ...surface, x: 0, y: 0 };
    return interactiveLayout(surface, slot, insets, toolbar);
  }, [surface, frame, insets, toolbar]);
  const [launch, setLaunch] = useState<Launch>();
  const [revision, setRevision] = useState(0);
  const [refreshTicket, setRefreshTicket] = useState(0);
  const [command, setCommand] = useState<string>();
  const [awaitingStart, setAwaitingStart] = useState(false);
  const [startup, setStartup] = useState<'loading' | 'starting'>();
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState('');
  const [keyboard, setKeyboard] = useState<ReturnType<typeof readKeyboardHints>>();
  const [showKeyboard, setShowKeyboard] = useState(false);
  const keyboardCodes = useMemo(() => keyboard?.map(hint => hint.code), [keyboard]);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [menu, setMenu] = useState(false);
  const [exitBlocked, setExitBlocked] = useState(false);
  const [suspended, setSuspended] = useState(AppState.currentState === 'background' || AppState.currentState === 'inactive');
  const visibilityState = useRef(suspended);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [confirmation, setConfirmation] = useState<{ request: Pending; label: string; token: string }>();
  const [pairing, setPairing] = useState(false);
  const { slots, clear: clearCompanion, reset: resetCompanions, message: companionMessage } = useCompanions();
  const [parameters, setParameters] = useState<Record<string, number>>({});
  const [companionBundle, setCompanionBundle] = useState<string>();
  const [companionLoad, setCompanionLoad] = useState<'loading' | 'failed'>();
  useEffect(() => {
    if (!pairing || !launch?.companion || !canListenForCompanions()) return;
    const request = new AbortController();
    setCompanionLoad('loading');
    void readCompanionBundle(current.current?.companion ?? launch.companion, request.signal).then(bundle => {
      if (!request.signal.aborted) {
        setCompanionBundle(bundle);
        setCompanionLoad(undefined);
      }
    }, () => {
      if (!request.signal.aborted) {
        setCompanionBundle(undefined);
        setCompanionLoad('failed');
      }
    });
    return () => { request.abort(); setCompanionLoad(undefined); };
  }, [launch, pairing]);
  const sequence = useRef(0);
  const pending = useRef<Pending | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exit = useRef<(() => void) | undefined>(undefined);
  const current = useRef<Launch | undefined>(undefined);
  const requestedPlayAgain = useRef(false);
  const didInit = useRef(false);
  const nonce = useMemo(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''), [revision]);
  const pauseInBackground = useRef<'background' | 'hidden' | undefined>(undefined);
  const parentOrigin = clientLaunchParentOrigin();

  const clear = useCallback(() => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setBusy(false);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timeout);
  }, [notice]);

  const send = useCallback((type: Command, payload?: unknown, after?: () => void, onTimeout?: () => void, onError?: () => void) => {
    const close = type === 'quit' || type === 'suspend' && (payload as Pending['payload'])?.close === true;
    if (pending.current && !close) return false;
    const id = String(++sequence.current);
    pending.current = { id, type, payload: payload as Pending['payload'], after, onError };
    setBusy(type !== 'init');
    setCommand(JSON.stringify({ protocol, version: 1, type, nonce, id, payload }));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      clear();
      if (onTimeout) { onTimeout(); return; }
      if (type === 'init') setFailed(true);
      setMessage('The app did not respond.');
      setMenu(true);
    }, type === 'init' ? initDeadlineMs : close ? exitDeadlineMs : 15_000);
    return true;
  }, [clear, nonce]);

  useEffect(() => {
    if (!canLaunchPluginApp()) {
      setFailed(true);
      setMessage('Interactive apps are unavailable on this device.');
      return;
    }
    if (!id) {
      setFailed(true);
      setMessage('App unavailable.');
      return;
    }
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const start = async () => {
      const signal = controller.signal;
      try {
        // Deep links go through the same capability and title checks as the Play button.
        await store.catalogue.title(id, false, signal);
        const detail = store.getState().titles[id]?.value;
        if (detail?.playTarget !== `${id}|app` || !detail.canPlay) throw new Error('App unavailable');
        setRestoring(!!detail.clientResume && !restart);
        const descriptor = await store.catalogue.launchClientApp(id, parentOrigin, signal, !requestedPlayAgain.current);
        if (signal.aborted) return;
        if (descriptor.prefetchOnly === true) throw new Error('A warmup ticket cannot play this item');
        didInit.current = false;
        current.current = descriptor;
        setParameters({});
        setCompanionBundle(undefined);
        setLaunch(descriptor);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setFailed(true);
          setMessage('The app player did not open.');
        }, 20_000);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof VelaError && error.status === 503 && error.detail.code === 'preparing' && attempts++ < 30) {
          setMessage('Preparing the app…');
          const seconds = Number(error.retryAfter) || 2;
          retry = setTimeout(start, 1000 * Math.min(10, Math.max(1, seconds)));
          return;
        }
        setFailed(true);
        setMessage(clientLaunchFailure(error));
      }
    };
    void start();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [id, parentOrigin, restart, revision, store]);

  useScreenAwake(!!launch);
  useEffect(() => {
    if (!ready || !launch) return;
    const intent = launch.intent;
    const controller = new AbortController();
    let reportRefresh = refreshTicket > 0;
    const reconnectFailed = msg(launch.supportsSuspend ? 'ui.clientLaunchReconnectResume' : 'ui.clientLaunchReconnectReopen');
    const stop = startClientAppRenewal((current.current ?? launch).expiresAt, async (accepted, retry) => {
      const rejected = () => {
        if (reportRefresh) setMessage(message => message === msg('ui.clientLaunchRefreshing') ? reconnectFailed : message);
        retry();
      };
      if (pending.current) { retry(); return; }
      try {
        const renewed = await store.catalogue.launchClientApp(id, parentOrigin, controller.signal, false, current.current?.intent ?? intent);
        if (controller.signal.aborted) return;
        if (renewed.prefetchOnly === true) { rejected(); return; }
        const acknowledge = () => {
          current.current = renewed;
          accepted(renewed.expiresAt);
          if (reportRefresh) {
            reportRefresh = false;
            setMessage(message => message === msg('ui.clientLaunchRefreshing') || message === reconnectFailed
              ? msg('ui.clientLaunchRefreshed') : message);
          }
        };
        if (send('renew', renewed.payload, acknowledge, rejected, rejected)) return;
      } catch {
        if (controller.signal.aborted) return;
      }
      rejected();
    }, undefined, reportRefresh);
    return () => { controller.abort(); stop(); };
  }, [id, launch, parentOrigin, ready, refreshTicket, send, store]);

  const back = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/title/[id]', params: { id } });
  }, [id]);
  const close = useCallback((navigate: () => void) => {
    if (exit.current) return;
    clear();
    exit.current = navigate;
    setReady(false);
    setLaunch(undefined);
    if (current.current?.supportsSuspend === true) {
      void store.catalogue.title(id, true);
      void store.home.refresh('mutation');
    }
  }, [clear, id, store]);

  const receive = useCallback((raw: string) => {
    let reply;
    try { reply = JSON.parse(raw); } catch { return; }
    if (reply?.protocol !== protocol || reply.version !== 1) return;
    if (reply.type === 'hello') {
      const resumeOptions = current.current?.supportsSuspend === true
        ? { resumeMode: restart ? 'restart' : 'resume', deviceName: aboutApp().platform }
        : undefined;
      if (!didInit.current && send('init', { muted: quietPlayback(), reserved, ...resumeOptions })) {
        didInit.current = true;
        setStartup('loading');
        setMessage('');
      }
      return;
    }
    if (reply.nonce !== nonce) return;
    if (reply.type === 'notice') {
      const { code, message } = reply.payload ?? {};
      if ((code === 'resume_incompatible' || code === 'checkpoint_failed') && typeof message === 'string') {
        setNotice(message.trim().slice(0, 240));
      }
      return;
    }
    if (reply.type === 'startupProgress' && pending.current?.type === 'init') {
      const phase = reply.payload?.phase;
      if (phase === 'loading' || phase === 'starting') setStartup(phase);
      return;
    }
    if (reply.type === 'controls') {
      setKeyboard(readKeyboardHints(reply.payload));
      return;
    }
    if (reply.type === 'menu' && ready) {
      setMenu(open => !open);
      return;
    }
    if (reply.type === 'quit' && ready) {
      if (current.current?.supportsSuspend === true) close(back);
      else if (!exit.current) {
        setExitBlocked(true);
        setMenu(true);
      }
      return;
    }
    if (current.current && companionMessage(reply.type, reply.payload, current.current)) return;
    if (reply.type === 'startRequired' && pending.current?.type === 'init') {
      clearTimeout(timer.current);
      setAwaitingStart(true);
      return;
    }
    if (reply.type === 'ready') {
      if (visibilityState.current) pauseInBackground.current ??= typeof document === 'undefined' ? 'background' : 'hidden';
      setAwaitingStart(false);
      setReady(true);
      setMessage('');
      return;
    }
    const request = pending.current;
    if (reply.type === 'error' && (request?.id === reply.id || reply.id === undefined)) {
      if (!ready && request?.type === 'init' && reply.payload?.code === 'play_required' && !requestedPlayAgain.current) {
        requestedPlayAgain.current = true;
        clear();
        setAwaitingStart(false);
        setStartup('loading');
        setMessage('');
        setCommand(undefined);
        setLaunch(undefined);
        setRevision(value => value + 1);
        return;
      }
      if (request?.type === 'suspend' && request.id === reply.id) {
        setNotice(typeof reply.payload?.message === 'string' ? reply.payload.message.trim().slice(0, 240) : msg('detail.clientResumeFailed'));
        // A failed final checkpoint leaves the last committed state available. Finish at the deadline.
        if (!request.payload?.close) clear();
        return;
      }
      if (request && request.id === reply.id) {
        clear();
        if (request.onError) { request.onError(); return; }
        if (ready && request.type === 'invoke' && reply.payload?.code === 'ticket_expired') {
          setMessage(msg('ui.clientLaunchRefreshing'));
          setRefreshTicket(attempt => attempt + 1);
          setMenu(true);
          return;
        }
      }
      if (request?.type === 'init') setFailed(true);
      if (request?.type === 'quit') setExitBlocked(true);
      const option = reply.payload?.confirmation;
      if (request && request.id === reply.id && typeof option?.label === 'string' && option.label.length <= 160 &&
          typeof option.token === 'string' && option.token.length > 0 && option.token.length <= 512) {
        setConfirmation({ request, label: option.label, token: option.token });
      }
      setMessage(typeof reply.payload?.message === 'string' ? reply.payload.message.slice(0, 400) : 'The operation failed.');
      setMenu(true);
      return;
    }
    if (reply.type !== 'ack' || !request || reply.id !== request.id) return;
    clear();
    if (request.type === 'pause' || request.type === 'resume') setPaused(request.type === 'pause');
    if (request.type === 'suspend' && !request.payload?.close) setPaused(true);
    if (request.type === 'invoke') {
      const action = current.current?.menuActions?.find(item => item.id === request.payload?.actionId);
      setMessage(action?.successLabel ?? '');
    }
    if (request.type === 'revokeController' && request.payload?.slot) clearCompanion(request.payload.slot);
    if (request.payload?.confirmationToken) setConfirmation(undefined);
    request.after?.();
  }, [back, clear, clearCompanion, close, nonce, companionMessage, ready, reserved, restart, send]);
  const finish = useCallback((navigate: () => void, reason: LeaveReason, history = false) => {
    if (!launch) { navigate(); return; }
    const leave = () => close(navigate);
    if (!ready || exitBlocked) { leave(); return; }
    if ((pending.current?.type === 'quit' || pending.current?.payload?.close) && !history) return;
    setMenu(true);
    if (current.current?.supportsSuspend === true) {
      send('suspend', { reason, close: true }, leave, leave);
      return;
    }
    send('quit', undefined, leave, () => {
      if (history) { leave(); return; }
      setMessage('The app did not confirm its save. You can leave now.');
      setExitBlocked(true);
    });
  }, [close, exitBlocked, launch, ready, send]);
  usePreventRemove(!!launch, ({ data }) => {
    const browser = typeof document !== 'undefined';
    if (!browser && ready && !menu) { setMenu(true); return; }
    finish(() => navigation.dispatch(data.action), 'back', browser);
  });
  useEffect(() => {
    if (launch || !exit.current) return;
    const navigate = exit.current;
    exit.current = undefined;
    navigate();
  }, [launch]);
  const suspendInBackground = useCallback((reason: 'background' | 'hidden') => {
    return current.current?.supportsSuspend === true
      ? send('suspend', { reason, close: false })
      : send('pause', { background: true });
  }, [send]);
  useEffect(() => {
    const visibility = (hidden: boolean, reason: 'background' | 'hidden') => {
      if (visibilityState.current === hidden) return;
      visibilityState.current = hidden;
      setSuspended(hidden);
      if (hidden && ready) {
        pauseInBackground.current = suspendInBackground(reason) ? undefined : reason;
        setMenu(true);
        setPairing(false);
        resetCompanions();
      }
    };
    if (typeof document !== 'undefined') {
      const browserVisibility = () => visibility(document.hidden, 'hidden');
      document.addEventListener('visibilitychange', browserVisibility);
      return () => document.removeEventListener('visibilitychange', browserVisibility);
    }
    const subscription = AppState.addEventListener('change', state => visibility(state === 'background' || state === 'inactive', 'background'));
    return () => subscription.remove();
  }, [ready, resetCompanions, suspendInBackground]);
  useEffect(() => {
    const reason = pauseInBackground.current;
    if (ready && !busy && reason && suspendInBackground(reason)) pauseInBackground.current = undefined;
  }, [busy, ready, suspendInBackground]);

  const retry = () => {
    clear();
    requestedPlayAgain.current = true;
    setReady(false);
    setAwaitingStart(false);
    setStartup(undefined);
    setRestoring(false);
    setNotice('');
    setKeyboard(undefined);
    setShowKeyboard(false);
    setFailed(false);
    setExitBlocked(false);
    setMessage('');
    current.current = undefined;
    setLaunch(undefined);
    setConfirmation(undefined);
    setCompanionBundle(undefined);
    setRevision(value => value + 1);
  };
  const actions = launch?.menuActions ?? [];
  const parameterKey = (parameter: NonNullable<ClientLaunchAction['parameter']>) =>
    JSON.stringify([parameter.label, parameter.min, parameter.max, parameter.default]);
  const actionParameters = new Map(actions.flatMap(action => action.parameter ? [[parameterKey(action.parameter), action.parameter] as const] : []));
  const companion = launch?.companion;

  const primary = paused ? 'resume' : 'pause';
  const menuActions = !ready || !menu ? [] : [
    { id: 'primary', label: paused ? 'Resume' : 'Pause', disabled: busy, onPress: () => send(primary) },
    ...[...actionParameters].map(([key, parameter]) => {
      const value = parameters[key] ?? parameter.default;
      return { id: key, label: `${parameter.label}: ${value}`, disabled: busy,
        onPress: () => setParameters(previous => ({ ...previous, [key]: value < parameter.max ? value + 1 : parameter.min })) };
    }),
    ...actions.map(action => ({ id: `plugin:${action.id}`, label: action.label, disabled: busy,
      onPress: () => send('invoke', { actionId: action.id, value: action.parameter
        ? parameters[parameterKey(action.parameter)] ?? action.parameter.default : undefined }) })),
    ...(confirmation ? [{ id: 'confirm', label: confirmation.label, disabled: busy,
      onPress: () => send(confirmation.request.type, { ...confirmation.request.payload, confirmationToken: confirmation.token }, confirmation.request.after) }] : []),
    ...(keyboard?.length && typeof document !== 'undefined' ? [{ id: 'controls', label: showKeyboard ? 'Hide keyboard controls' : 'Keyboard controls',
      onPress: () => setShowKeyboard(open => !open) }] : []),
    ...(companion ? [{ id: 'companions', label: pairing ? 'Hide companions' : 'Companions',
      onPress: () => setPairing(open => !open) }] : []),
  ];
  const companions = ready && menu && pairing && companion
    ? Array.from({ length: companion.lastSlot - companion.firstSlot + 1 }, (_, index) => {
      const slot = companion.firstSlot + index;
      const controller = slots[slot];
      const active = !!(controller?.joined || controller?.url);
      return {
        slot, url: controller?.url,
        status: `Companion ${slot}: ${controller?.joined ? 'Connected' : controller?.url ? 'Waiting' : 'Free'}`,
        action: {
          label: active ? `Remove companion ${slot}` : `Pair companion ${slot}`,
          disabled: busy || (!active && !!companionLoad),
          onPress: () => send(active ? 'revokeController' : 'reserveController', { slot }),
        },
      };
    }) : [];
  const toggleMenu = () => setMenu(open => !open);
  const startupLabel = restoring ? msg('ui.resumingApp') : startup === 'starting' ? 'Starting the app…' : startup === 'loading' ? 'Downloading app assets…'
    : launch ? 'Connecting to the app player…' : 'Preparing the app…';
  const layout = ready ? { key: layoutKey, message: JSON.stringify({ protocol, version: 1, type: 'layout', nonce, payload: { reserved } }) } : undefined;
  const pageHideMessage = ready && launch?.supportsSuspend === true ? JSON.stringify({
    protocol, version: 1, type: 'suspend', id: 'pagehide', nonce, payload: { reason: 'pagehide', close: false },
  }) : undefined;

  return (
    <View style={styles.root} testID="interactive-surface" onLayout={event => setSurface(event.nativeEvent.layout)}>
      {launch && !failed && (
        <VelaEmbedView interactive playerUrl={launch.playerUrl} page="" pageOrigin=""
          handshake="" command={command} layout={layout} pageHideMessage={pageHideMessage} companionBundle={companionBundle} onMessage={receive}
          onLayout={event => setFrame(event.nativeEvent.layout)}
          inputActive={ready && !paused && !menu && !suspended} keyboardCodes={keyboardCodes} suspended={suspended}
          onMenuRequest={ready ? toggleMenu : () => finish(back, 'back')}
          onFailure={() => { clear(); setReady(false); setAwaitingStart(false); setFailed(true); setMessage('The app player closed.'); }}
          accessibilityLabel="Interactive app" style={StyleSheet.absoluteFill} testID="interactive-display" />
      )}
      {skin && <InteractiveAppControls host={skin} open={ready && menu}
        onToolbarLayout={setToolbar}
        trigger={ready ? { label: 'App menu', onPress: toggleMenu } : { label: 'Back', onPress: () => finish(back, 'back') }}
        retry={failed && canLaunchPluginApp() ? { label: 'Retry', onPress: retry } : undefined}
        status={ready && menu ? message || (pairing && companionLoad === 'failed' ? 'The companion page could not be loaded.' : '')
          : !ready && !awaitingStart ? message || startupLabel : undefined}
        actions={menuActions} companions={companions} notice={notice}
        keyboard={ready && menu && showKeyboard ? keyboard : undefined}
        quit={ready && menu ? { label: exitBlocked ? 'Leave app' : 'Quit app', onPress: () => finish(back, 'quit') } : undefined} />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
});
