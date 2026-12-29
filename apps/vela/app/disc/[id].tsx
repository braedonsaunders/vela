import { NativeControlsButton, NativeControlsLayer, NativeControlsVolume, NativePlayerControls } from '@vela/controls-native';
import { useIsFocused, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { discTerminalReport, msg, type Card, type DiscKey, type DiscState, type DiscStream, type TitleDisc } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { liveScrubSeek, playDiscSound, VelaPlayer, VelaPlayerView } from '@vela/player';
import type { Command, Snapshot, VelaPlayerProps } from '@vela/player-api';
import { backFromNavigation, holdBack } from '@vela/skin/src/menu-key';
import { quietPlayback } from '@vela/skin/src/quiet-playback';
import { useIdleVisibility } from '@vela/skin/src/widgets/player/idle-visibility';
import { usePlaybackSession, WatchSurface } from '@vela/skin/src/widgets/player';
import { discInputCapabilities } from '../../src/data/platform';
import { discFrame, discPointer, discPressPoint, discRemotePosition, type DiscRemoteInsets } from '../../src/disc/input';
import { DiscTouchRemote } from '../../src/disc/remote';
import { DiscOpening, DiscScene, type DiscSceneHandle } from '@vela/skin';
import { renderDiscBackdrop } from '../../src/disc/background';
import { useDiscInput } from '../../src/disc/use-disc-input';
import { backToOrigin, router } from '../../src/router';
import { useVela } from '../../src/vela';

type Playing = Extract<DiscState, { mode: 'play' }>;

export default function Disc() {
  const { id, versionId } = useLocalSearchParams<{ id: string; versionId?: string }>();
  return <DiscScreen key={JSON.stringify([id, versionId])} id={id} versionId={versionId} />;
}

function DiscScreen({ id, versionId }: { id: string; versionId?: string }) {
  const { store, openTitle, host } = useVela();
  const { disc } = store;
  const { status, session, focus, streamAttempt, error: discError, featureFailure, retryAllowed } = useVelaState(state => state.disc);
  const signedIn = useVelaState(state => state.auth.phase === 'signed-in');
  const discState = session?.titleId === id ? session.state : undefined;
  const detail = useVelaState(state => state.titles[id]?.value);
  const title = detail?.title[0];
  const [versionFormat, setVersionFormat] = useState<TitleDisc['format']>();
  const defaultDisc = detail?.disc;
  const sessionFormat = discState && session?.format;
  const discFormat = sessionFormat ? (sessionFormat === 'dvd' ? 'dvd' : 'bluray')
    : !versionId || versionId === defaultDisc?.versionId ? defaultDisc?.format : versionFormat;
  const skin = host('watch', id);
  const state = discState?.preparing || (discState?.mode === 'stream' && streamAttempt === undefined) ? undefined : discState;
  const scene = state?.mode === 'scene' ? state.scene : undefined;
  const sceneRef = useRef<DiscSceneHandle>(null);
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const { pointer, touch } = discInputCapabilities();
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const [closing, setClosing] = useState(false);
  const [returningToMenu, setReturningToMenu] = useState(false);
  const menuReturnPending = useRef(false);
  const closed = useRef<Promise<void> | null>(null);
  const started = useRef(false);
  const last = useRef<Snapshot | null>(null);
  const terminal = useRef<{ id: string; sent: Promise<void> } | null>(null);
  const failed = useRef<string | null>(null);
  const latestPlay = useRef<Playing | null>(null);
  const [retained, setRetained] = useState<Playing | null>(null);
  const play = state?.mode === 'play' ? state : scene?.overlay ? retained : null;
  if (play !== retained) setRetained(play);
  latestPlay.current = play;

  const report = useCallback((event: 'ended' | 'stopped') => {
    const plan = latestPlay.current?.plan;
    if (!plan) return Promise.resolve();
    if (terminal.current?.id === plan.sessionId) return terminal.current.sent;
    const snapshot = last.current;
    const position = snapshot?.sessionId === plan.sessionId ? snapshot.position : plan.positionSeconds;
    const retrying = failed.current === plan.sessionId;
    const sent = store.playback.flushObservation().then(async () => {
      if (latestPlay.current?.plan.sessionId !== plan.sessionId) return;
      const sending = discTerminalReport({ sessionId: plan.sessionId, event, position }, retrying, last.current);
      if (await disc.playback(sending.event, sending.position)) return;
      failed.current = plan.sessionId;
      if (terminal.current?.sent === sent) terminal.current = null;
    });
    terminal.current = { id: plan.sessionId, sent };
    return sent;
  }, [disc, store]);

  const dispose = useCallback(() => {
    closed.current ??= disc.close();
    return closed.current;
  }, [disc]);

  const allowClose = usePreventRemove(focused && !closing, backFromNavigation);
  const leave = useCallback((destination: 'back' | 'play') => {
    if (closed.current) return;
    setClosing(true);
    void dispose();
    allowClose();
    if (destination === 'play') router.replace({ pathname: '/watch/[id]', params: { id, versionId } });
    else backToOrigin({ pathname: '/title/[id]', params: { id } });
  }, [allowClose, dispose, id, versionId]);
  const close = useCallback(() => leave('back'), [leave]);
  const back = useCallback(() => {
    if (closed.current || menuReturnPending.current) return;
    if (!disc.canReturnToMenu) {
      close();
      return;
    }
    menuReturnPending.current = true;
    setReturningToMenu(true);
    const finish = (returned: boolean) => {
      if (started.current && !closed.current && !returned) disc.menuReturnFailed();
      menuReturnPending.current = false;
      if (!closed.current) setReturningToMenu(false);
    };
    void store.playback.flushObservation().then(() => !closed.current && disc.returnToMenu()).then(finish, () => finish(false));
  }, [close, disc, store]);

  useLayoutEffect(() => focused && !closing ? holdBack(() => { back(); return true; }) : undefined, [back, focused, closing]);

  const open = useCallback(() => {
    void disc.open(id, { start: 'topMenu', versionId, viewport, pointer });
  }, [disc, id, versionId, viewport, pointer]);
  useEffect(() => {
    if (!focused) return;
    const release = () => {
      if (!started.current) return;
      started.current = false;
      void disc.close();
    };
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'background') {
        release();
        setForeground(false);
      } else if (next === 'active') setForeground(true);
    });
    return () => {
      release();
      subscription.remove();
    };
  }, [disc, focused]);
  useEffect(() => {
    if (!focused || !foreground || !signedIn || !viewport.width || !viewport.height || started.current || closing) return;
    started.current = true;
    open();
  }, [focused, foreground, open, viewport, signedIn, closing]);
  useEffect(() => signedIn ? openTitle(id) : undefined, [id, openTitle, signedIn]);
  useEffect(() => {
    if (!signedIn || !versionId || versionId === defaultDisc?.versionId || sessionFormat) return;
    let active = true;
    void store.catalogue.titleVersions(id).then(answer => {
      if (active) setVersionFormat(answer?.versions.find(version => version.id === versionId)?.disc?.format);
    }).catch(() => { /* The disc session supplies the format when it arrives. */ });
    return () => { active = false; };
  }, [defaultDisc?.versionId, id, sessionFormat, signedIn, store, versionId]);

  useEffect(() => {
    if (status === 'idle' && started.current && !closing && !menuReturnPending.current && store.getState().disc.status === 'idle') close();
  }, [status, closing, close, store]);

  useEffect(() => {
    if (!play) {
      terminal.current = null;
      last.current = null;
    }
  }, [play]);

  const onSnapshot = useCallback((snapshot: Snapshot) => {
    const plan = latestPlay.current?.plan;
    if (!plan || snapshot.sessionId !== plan.sessionId || menuReturnPending.current) return;
    last.current = snapshot;
    if (snapshot.state === 'ended') queueMicrotask(() => {
      if (!menuReturnPending.current && snapshot.sessionId === latestPlay.current?.plan.sessionId) void report('ended');
    });
  }, [report]);

  const onFeatureFailure = useCallback((sessionId: string) => {
    // The VM may close the media before its reply to a menu key or Stop/EOF reaches the route.
    if (!menuReturnPending.current && terminal.current?.id !== sessionId) disc.featureFailed(sessionId);
  }, [disc]);

  const sendKey = useCallback((key: DiscKey) => { void disc.key(key); }, [disc]);
  const androidTV = Platform.OS === 'android' && Platform.isTV;
  const discInputActive = focused && !closing && !returningToMenu;
  useDiscInput(discInputActive, key => {
    if (key === 'stop' && play) {
      // During feature playback the player chrome owns Stop. A disc scene replaces it.
      if (androidTV && !scene) return false;
      void report('stopped');
      return true;
    }
    if (scene) return sceneRef.current?.handleKey(key) ?? false;
    if (state?.mode === 'stream') { sendKey(key); return true; }
    if (play) {
      if ((key === 'topMenu' && play.menus.top) || (key === 'popupMenu' && play.menus.popup) ||
        ['red', 'green', 'yellow', 'blue'].includes(key) || key.startsWith('digit')) {
        sendKey(key);
        return true;
      }
    }
    return false;
  }, back);

  const sceneView = scene ? (
    <View pointerEvents="box-none" style={styles.layer}>
      <DiscScene testID={scene.overlay ? 'disc-popup' : 'disc-scene'} ref={sceneRef} scene={scene} focus={focus} pointer={pointer} insets={insets} viewport={viewport}
        muted={quietPlayback()} renderVideo={renderDiscBackdrop} playSound={playDiscSound}
        onSelect={id => disc.select(id)} onActivate={id => { void disc.activate(id); }} onKey={sendKey} />
    </View>
  ) : undefined;
  const opening = skin && <DiscOpening host={skin} state={discState} title={title?.name} backdrop={title?.backdrop}
    posterColor={detail?.posterColor} format={discFormat} viewport={viewport.width ? viewport : skin.viewport} insets={insets}
    signedIn={signedIn} failed={status === 'error'} failureMessage={featureFailure || retryAllowed === false ? discError : undefined}
    failureReason={discError} onRetry={retryAllowed === false ? undefined : open} onPlay={() => leave('play')} onCancel={close} />;
  const exit = pointer && state && !(touch && state.mode === 'stream') && (
    <Pressable accessibilityRole="button" onPress={close} testID="disc-exit"
      style={[styles.exit, { top: insets.top + 12, right: insets.right + 12 }]}>
      <Text style={styles.text}>{msg('ui.discExit')}</Text>
    </Pressable>
  );
  return (
    <View testID="disc-stage"
      nativeID={Platform.OS === 'android' && discInputActive && (scene || state?.mode === 'stream') ? 'vela-disc-transport' : undefined}
      style={styles.stage} onLayout={event => {
      const { width, height } = event.nativeEvent.layout;
      setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height });
    }}>
      {play ? <DiscFeature key={play.plan.sessionId} id={id} titleCard={title} play={play} onSnapshot={onSnapshot} onFailure={onFeatureFailure} onClose={back}
        sendKey={sendKey} stop={() => { void report('stopped'); }} overlay={returningToMenu ? opening : sceneView} focused={focused && !returningToMenu} />
        : returningToMenu ? opening : sceneView ?? (state?.mode === 'stream' && streamAttempt !== undefined
          ? <Stream key={streamAttempt} onError={reason => disc.streamFailed(streamAttempt, reason)} stream={state.stream} viewport={viewport} pointer={pointer} send={(x, y, kind) => disc.pointer(x, y, kind)}
              remote={touch ? { insets, onKey: sendKey, onBack: close } : undefined} />
          : opening)}
      {!returningToMenu && (!play || scene?.overlay) && exit}
      {!returningToMenu && !pointer && state && (!play || scene?.overlay) ? (
        // Keep a native focus target above the picture even while its player loads or stalls.
        <View testID="disc-remote-target" collapsable={false} accessible={false} focusable hasTVPreferredFocus
          tvParallaxProperties={{ enabled: false }} style={styles.layer} />
      ) : null}
    </View>
  );
}

function Stream({ stream, viewport, pointer, send, onError, remote }: {
  stream: DiscStream;
  viewport: { width: number; height: number };
  pointer: boolean;
  send(x: number, y: number, kind: 'move' | 'press'): Promise<void>;
  onError(reason: 'playback' | 'timeout'): void;
  remote?: { insets: DiscRemoteInsets; onKey(key: DiscKey): void; onBack(): void };
}) {
  const frame = discFrame(viewport, stream);
  const position = remote && discRemotePosition(frame.top, remote.insets);
  const idle = useIdleVisibility(!position?.overlapsPicture);
  const picturePressWasVisible = useRef(false);
  const needsRemote = pointer && stream.touch?.pointerUnsupported === true;
  const picturePointer = pointer && stream.pointer && !needsRemote;
  const [presented, setPresented] = useState(false);
  const failed = useRef(false);
  const latestError = useRef(onError);
  latestError.current = onError;
  const fail = useCallback((reason: 'playback' | 'timeout') => {
    if (failed.current) return;
    failed.current = true;
    latestError.current(reason);
  }, []);
  useEffect(() => {
    if (presented) return;
    // A playable playlist can still fail to produce a picture in the host.
    const deadline = setTimeout(() => fail('timeout'), 20_000);
    return () => clearTimeout(deadline);
  }, [fail, presented]);
  const onSnapshot = (snapshot: Snapshot) => {
    if (snapshot.sessionId === stream.plan.sessionId &&
      (snapshot.state === 'playing' || snapshot.state === 'paused')) setPresented(true);
  };
  const latestMove = useRef<{ x: number; y: number } | undefined>(undefined);
  const moving = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const plan = useMemo(() => ({
    ...stream.plan,
    live: { ...stream.plan.live, mode: 'low-delay' as const },
    // Disc input needs the menu's live latency and startup buffer.
    livePolicy: { latencyProfile: 'low' as const, targetLatencySeconds: stream.plan.livePolicy?.targetLatencySeconds ?? 1 },
  }), [stream.plan]);
  const forward = (point: ReturnType<typeof discPointer>, kind: 'move' | 'press') => {
    if (!point) return;
    if (kind === 'press') {
      latestMove.current = undefined;
      void send(point.x, point.y, kind);
      return;
    }
    latestMove.current = point;
    if (moving.current) return;
    moving.current = true;
    void (async () => {
      try {
        while (mounted.current && latestMove.current) {
          const move = latestMove.current;
          latestMove.current = undefined;
          await send(move.x, move.y, 'move');
        }
      } finally {
        moving.current = false;
      }
    })();
  };
  return (
    <>
      {remote && <Pressable style={styles.layer} accessible={false} focusable={false} onPressIn={idle.wake} />}
      <View testID="disc-stream" style={[styles.frame, frame]}>
        <DiscPicture plan={plan} systemMediaControls={false} onSnapshot={onSnapshot} onError={() => fail('playback')} onSessionRefresh={() => fail('playback')}
          ambient={quietPlayback()} command={quietPlayback() ? mute : undefined} />
        {(picturePointer || remote) && <Pressable style={styles.layer} accessible={false} focusable={false}
          onPointerMove={picturePointer ? event => {
            const { offsetX, offsetY, pointerType } = event.nativeEvent;
            if (pointerType !== 'touch') forward(discPointer(offsetX, offsetY, frame), 'move');
          } : undefined}
          onPointerDown={remote ? undefined : event => {
            const { offsetX, offsetY } = event.nativeEvent;
            forward(discPointer(offsetX, offsetY, frame), 'press');
          }}
          onPressIn={remote ? () => { picturePressWasVisible.current = idle.wake(); } : undefined}
          onPress={remote ? event => {
            const visible = idle.wake();
            // This surface stays mounted as the pad appears, so the wake gesture can't click through.
            if (picturePointer && picturePressWasVisible.current && visible) {
              forward(discPressPoint(event.nativeEvent, frame), 'press');
            }
          } : undefined} />}
      </View>
      {needsRemote && <View pointerEvents="none" style={[styles.hint, { top: (remote?.insets.top ?? 0) + 12 }]}>
        <Text accessibilityLiveRegion="polite" style={styles.text}>{msg('ui.discMenuUseRemote')}</Text>
      </View>}
      {remote && position && <DiscTouchRemote position={position} visible={idle.visible}
        onActivity={idle.wake} onKey={remote.onKey} onBack={remote.onBack} />}
    </>
  );
}

function DiscFeature({ id, titleCard, play, onSnapshot, onFailure, onClose, sendKey, stop, overlay, focused }: {
  id: string;
  titleCard?: Card;
  play: Playing;
  onSnapshot(snapshot: Snapshot): void;
  onFailure(sessionId: string): void;
  onClose(): void;
  sendKey(key: DiscKey): void;
  stop(): void;
  overlay?: React.ReactNode;
  focused: boolean;
}) {
  const { host } = useVela();
  const sessionId = play.plan.sessionId;
  const failed = useVelaState(state => state.playback.sessionId === sessionId && state.playback.phase === 'failed');
  const session = usePlaybackSession({ kind: 'title', id }, {
    kind: 'disc',
    plan: play.plan,
    failure: null,
    retrying: null,
    snapshot: onSnapshot,
    retry: () => onFailure(sessionId),
    updatePlan: () => {},
  });
  const viewFailed = !!session.chrome.failure;
  useEffect(() => {
    if (failed || viewFailed) onFailure(sessionId);
  }, [failed, onFailure, sessionId, viewFailed]);
  const skin = host('watch', id);
  if (!skin) return null;
  const title = play.plan.title ?? (titleCard?.id === id ? titleCard.name : msg('ui.nowPlaying'));
  const actions = {
    topMenu: play.menus.top ? () => sendKey('topMenu') : undefined,
    popupMenu: play.menus.popup ? () => sendKey('popupMenu') : undefined,
    stop,
  };
  return (
    <View style={styles.stage} testID="disc-play">
      {/* The disc VM decides what follows a title. The disc contract exposes no next episode. */}
      <WatchSurface host={skin} overlay={overlay}
        state={{ ...session.chrome, NativeControlsButton, NativeControlsLayer, NativeControlsVolume, NativePlayerControls, liveScrubSeek: liveScrubSeek(session.view), pipSupported: VelaPlayer.pipSupported?.(session.view), title, playingTitle: { title: titleCard }, close: onClose, disc: actions, routeFocused: focused }}>
        {captionInsets => session.view.plan?.sessionId === play.plan.sessionId
          ? <DiscPicture {...session.view} metadata={{ title }} captionInsets={captionInsets} />
          : null}
      </WatchSurface>
    </View>
  );
}

/** Input stays with the disc or player controls above the native picture. */
function DiscPicture(props: VelaPlayerProps) {
  return <View pointerEvents="none" style={styles.layer}>
    <VelaPlayerView {...props} style={styles.layer} />
  </View>;
}

const mute: Command = { id: 1, type: 'mute', muted: true };
const styles = StyleSheet.create({
  stage: { flex: 1, backgroundColor: '#000' },
  layer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  frame: { position: 'absolute' },
  exit: { position: 'absolute', zIndex: 2, backgroundColor: '#252525', borderRadius: 24, paddingHorizontal: 16, minHeight: 44, justifyContent: 'center' },
  hint: { position: 'absolute', zIndex: 1, alignSelf: 'center', maxWidth: '70%', backgroundColor: '#252525',
    borderRadius: 16, paddingHorizontal: 14, paddingVertical: 9 },
  text: { color: '#fff', fontSize: 16 },
});
