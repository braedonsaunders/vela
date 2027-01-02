// VelaPlayerView and VelaPlayer on native platforms (Apple: AetherEngine) behind the player view
// contract (packages/player-api). Props are typed objects; events carry the shapes of
// modules/vela-player/web/engine/model.ts. Media credentials go to the native side through VelaPlayer only.
import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core';
import { createElement, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type Ref } from 'react';
import { liveStart } from './live-start';
import { redactMediaError } from './media-error';
import { nativeAudioCapabilities, withAudioPlayback } from './audio';
import { findNodeHandle, Platform, View } from 'react-native';
import type { NativeSyntheticEvent, StyleProp, ViewProps, ViewStyle } from 'react-native';
import type {
  BufferedSeek,
  CaptionInsets,
  Command,
  Failure,
  DisplayRefusal,
  HDROutputState,
  MediaAccess,
  PlaybackPlan,
  PreviewSource,
  PlayerCapabilities,
  PlayerMetadata,
  PlayerObservation,
  Snapshot,
  VelaPlayerModule,
  VelaPlayerViewProps,
} from '@vela/player-api';

/** What the native module takes: the headers resolved, for one origin and path prefix. */
interface NativeMediaAccess {
  origin: string;
  pathPrefix: string;
  headers: Record<string, string>;
  generation: number;
}

interface NativeModule {
  bufferedSeek?(viewTag: number, seek: BufferedSeek): void;
  liveScrubSeek?: boolean;
  reportsPressFocus?: boolean;
  reportsFocusMoves?: boolean;
  sampleUIFrames?(enabled: boolean): Promise<Record<string, number>>;
  traceRemote?(): Promise<void>;
  remoteTraceClock?(): number;
  requestFocus?(target: string, scope?: string): Promise<'granted' | 'declined'>;
  armPressClaims?(scope: string, request: number): Promise<void>;
  disarmPressClaims?(scope: string, request: number): Promise<void>;
  arrowHandOff?(scope: string, picture: string): Promise<void>;
  arrowResolved?(scope: string, claim: number, id: number): Promise<void>;
  capabilities(): PlayerCapabilities | Promise<PlayerCapabilities>;
  hdrOutputState?(): Promise<HDROutputState | null>;
  markPlayStart?(actionId: string, event: string): void;
  attachPlaybackURL(plan: string, source: string, authorized: string, generation: number): boolean;
  detachPlaybackURL(plan: string, generation: number): void;
  setMediaAccess(access: NativeMediaAccess | null): void;
  claimPlayPause?(claimed: boolean): void;
  pictureInPicture?(): boolean;
  automaticPictureInPicturePreference?(enabled: boolean | null): Promise<boolean | null>;
  startDiscSound?(id: number, url: string, loop: boolean): Promise<void>;
  stopDiscSound?(id: number): Promise<void>;
  networkMetered?(): boolean;
  deviceProfile?(): Record<string, unknown>;
  addListener?(event: 'onClaimedPlayPause', listener: () => void): { remove(): void };
  videoUpscalingPreference?(enabled: boolean | null): Promise<boolean | null>;
  addListener?(event: 'onVideoUpscalingChanged', listener: () => void): { remove(): void };
  addListener?(event: 'onCapabilitiesChanged', listener: () => void): { remove(): void };
  addListener?(event: 'onNetwork', listener: (event: { metered?: boolean; connected?: boolean }) => void): { remove(): void };
  addListener?(event: 'onFocusMove', listener: (move: PlayerFocusMove) => void): { remove(): void };
  addListener?(event: 'onPressFact', listener: (fact: PlayerPressFact) => void): { remove(): void };
}

export type PlayerFocusMove = { direction: 'up' | 'down' | 'left' | 'right'; from: string; to: string };
/** A remote press that began inside the player's press scope (Apple TV), one per phase. */
export type PlayerPressFact = {
  id: number;
  type: string;
  phase: 'began' | 'ended' | 'cancelled' | 'reset' | 'interrupted' | 'armed' | 'unarmed' | 'disarmed';
  origin: string;
  at: number;
  scope?: string;
  claim?: number;
};

interface NativeViewProps {
  ref?: Ref<View>;
  plan?: PlaybackPlan & { usesDefaultLiveStart: boolean; joinsLiveEdge: boolean };
  mediaAuthorization?: { planId: string; generation: number; nonce: number; ok: boolean };
  onMediaAuthorization?: () => void;
  preview?: PreviewSource;
  active?: boolean;
  metadata?: PlayerMetadata;
  command?: Command;
  recoveryRefusal?: VelaPlayerViewProps['recoveryRefusal'];
  warmAdmission?: VelaPlayerViewProps['warmAdmission'];
  audioShaping?: VelaPlayerViewProps['audioShaping'];
  sound?: VelaPlayerViewProps['sound'];
  ambient?: boolean;
  promotePreview?: boolean;
  previewPictureInPicture?: boolean;
  preroll?: boolean;
  systemMediaControls?: boolean;
  seekSteps?: VelaPlayerViewProps['seekSteps'];
  tile?: number;
  videoFill?: boolean;
  captionInsets?: CaptionInsets;
  pgsWindow?: VelaPlayerViewProps['pgsWindow'];
  serverError?: Failure | null;
  onSnapshot?: (event: NativeSyntheticEvent<Snapshot>) => void;
  onError?: (event: NativeSyntheticEvent<Failure & { displayRefusal?: DisplayRefusal }>) => void;
  onObservation?: (event: NativeSyntheticEvent<{ sessionId: string; observation: PlayerObservation }>) => void;
  onCommand?: (event: NativeSyntheticEvent<{ id: number; ok: boolean; failure?: Failure }>) => void;
  onSessionCommand?: (event: NativeSyntheticEvent<Parameters<NonNullable<VelaPlayerViewProps['onSessionCommand']>>[0]>) => void;
  onSessionRefresh?: (event: NativeSyntheticEvent<{ sessionId: string; reason?: 'original_lost'; positionSeconds?: number; sourceGeneration?: number; refusedRevision?: number }>) => void;
  onPictureInPicture?: (event: NativeSyntheticEvent<{ active: boolean; closed: boolean }>) => void;
  style?: StyleProp<ViewStyle>;
}

const nativeModule = requireNativeModule<NativeModule>('VelaPlayer');
const NativeView = requireNativeViewManager<NativeViewProps>('VelaPlayer');
const apple = Platform.OS === 'ios';
/** Apple TV: the native view that notes each remote press beginning inside it (TVPressScope.swift), for
 * the player to wrap its picture and controls in. Other hosts have none. */
export const PlayerPressScope: ComponentType<ViewProps & { scope?: string }> | undefined = apple && Platform.isTV
  ? requireNativeViewManager<ViewProps & { scope?: string }>('VelaPlayer', 'TVPressScope') : undefined;
/** Apple TV: a frame above the page stack that takes Menu while `takesMenu` (TVMenuFrame.swift): `onMenu` is
 * a press no player inside it owned. Other hosts send Back to the app wherever focus is. */
export const PlayerMenuFrame: ComponentType<ViewProps & { takesMenu?: boolean; onMenu?(): void }> | undefined = apple && Platform.isTV
  ? requireNativeViewManager<ViewProps & { takesMenu?: boolean; onMenu?(): void }>('VelaPlayer', 'TVMenuFrame') : undefined;
export const liveScrubSeek = (_props: VelaPlayerViewProps) => nativeModule.liveScrubSeek === true;
export const reportsPlayerPressFocus = () => nativeModule.reportsPressFocus === true;
export const reportsPlayerFocusMoves = () => nativeModule.reportsFocusMoves === true;

/** Apple TV: asks focus for the player control `target` (its testID) inside the press scope whose token is
 * `scope`. Declined while a press that began inside that scope is down; rejects when no such control is
 * mounted there. Hosts without it grant. */
export const requestPlayerFocus = (target: string, scope?: string): Promise<'granted' | 'declined'> =>
  nativeModule.requestFocus ? nativeModule.requestFocus(target, scope) : Promise.resolve('granted');

/** Apple TV: Menu presses the watch screen's player owns (TVPressClaim.swift). `arm` asks for a generation
 * for the press scope with token `scope`, answered on the press facts (type `claim`, id `request`: `armed`
 * with its generation, or `unarmed`); `disarm` ends it (answered `disarmed`). Hosts without it have none. */
export const playerPressClaims = nativeModule.armPressClaims && nativeModule.disarmPressClaims
  ? {
    arm: (scope: string, request: number) => { void nativeModule.armPressClaims?.(scope, request); },
    disarm: (scope: string, request: number) => { void nativeModule.disarmPressClaims?.(scope, request); },
    handOff: (scope: string, picture: string | null) => { void nativeModule.arrowHandOff?.(scope, picture ?? ''); },
    resolveHandOff: (scope: string, claim: number, id: number) => { void nativeModule.arrowResolved?.(scope, claim, id); },
  }
  : undefined;

/** Apple TV: each phase of every press that began inside the player's press scope. */
export function onPlayerPressFact(listener: (fact: PlayerPressFact) => void): () => void {
  const subscription = nativeModule.addListener?.('onPressFact', listener);
  return () => subscription?.remove();
}

export function onPlayerFocusMove(listener: (move: PlayerFocusMove) => void): () => void {
  const subscription = nativeModule.addListener?.('onFocusMove', listener);
  return () => subscription?.remove();
}

/** Lab builds with the remote trace on: the Apple TV host logs its presses, recognizers, focus updates
 * and published remote events as `[vela-player-remote]` lines. Other hosts do nothing. */
export const traceRemote = (): void => { void nativeModule.traceRemote?.(); };
/** The native trace's clock in ms (Apple TV: system uptime, as UIPress timestamps), or undefined. */
export const remoteTraceClock = (): number | undefined => nativeModule.remoteTraceClock?.();

/** UI display-link intervals for opt-in benchmarks; missed opportunities are not GPU measurements. */
export const sampleUIFrames = (enabled: boolean): Promise<Record<string, number> | undefined> =>
  nativeModule.sampleUIFrames?.(enabled) ?? Promise.resolve(undefined);

/** The app takes the remote's play/pause (Apple: the system's toggle command, which a playing player
 * otherwise receives) and hears it through `onPress`, until the returned function releases it. */
export function claimPlayPause(onPress: () => void): () => void {
  if (!apple || !nativeModule.claimPlayPause || !nativeModule.addListener) return () => {};
  const subscription = nativeModule.addListener('onClaimedPlayPause', onPress);
  nativeModule.claimPlayPause(true);
  return () => {
    subscription.remove();
    nativeModule.claimPlayPause?.(false);
  };
}

/** Whether the player shows in the activity's picture-in-picture window now (Android): the app has left the
 * foreground but its picture is still on screen, so a watch goes on. Read as the app leaves the foreground. */
export const pictureInPicture = (): boolean =>
  Platform.OS === 'android' && (nativeModule.pictureInPicture?.() ?? false);

/** Whether the device's network is metered now: mobile data, a personal hotspot or Low Data Mode
 * (Apple), a metered network (Android). Apple TV and Android TV report unmetered unless the system
 * says otherwise. */
export const networkMetered = (): boolean => nativeModule.networkMetered?.() ?? false;

/** What the device is (Android: memory, the low-RAM flag, CPU cores and class, 64-bit userland), for the
 * app's render tier; null where the platform or an older build has none. */
export const deviceProfile = (): Record<string, unknown> | null =>
  Platform.OS === 'android' ? nativeModule.deviceProfile?.() ?? null : null;

export function sessionHandoffSupported(): boolean {
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) < 34) return false;
  const profile = deviceProfile();
  return profile?.lowRam === false && Number(profile.totalMemoryMiB) >= 3072;
}

/** Read the current network after subscribing so its first update cannot be missed. */
export function onNetwork(listener: (metered: boolean, connected?: boolean) => void): () => void {
  const subscription = nativeModule.networkMetered
    ? nativeModule.addListener?.('onNetwork', event => listener(event.metered === true, event.connected))
    : undefined;
  listener(networkMetered());
  return () => subscription?.remove();
}

/** A native view draws its video in the picture itself, never beneath the page. */
export function onVideoBeneathPage(listener: (on: boolean) => void): () => void {
  listener(false);
  return () => {};
}

let accessGeneration = 0;
let preparationSequence = 0;
let authorization: { access: MediaAccess; generation: number; requiresHeaders: boolean; ready: Promise<void> } | null = null;
const accessListeners = new Set<() => void>();
const subscribeAccess = (callback: () => void) => { accessListeners.add(callback); return () => { accessListeners.delete(callback); }; };
const accessVersion = () => accessGeneration;
const planIdentity = (plan: PlaybackPlan) => `${plan.sessionId}:${plan.sourceGeneration}:${plan.seekGeneration}:${plan.revision}:${plan.selectedPathId}`;

/** What AetherEngine plays on Apple devices: originals of these families, never converted by the server.
 * A constant until the native side probes VideoToolbox and the audio route. */
export const VelaPlayer: VelaPlayerModule = {
  markPlayStart: (actionId, event) => nativeModule.markPlayStart?.(actionId, event),
  // The native side probes the device (hardware decoders) rather than declaring a fixed list; the
  // audio player's own files (music and audiobooks) are added for direct play.
  // Media3 and AVPlayer adapt across a multi-variant HLS master themselves (ClientCapabilities.features.adaptiveHLS;
  // core sends it only to a server that offers it).
  capabilities: async () => {
    const native = await nativeModule.capabilities();
    return { ...withAudioPlayback(native, Platform.OS), features: { ...native.features, adaptiveHLS: true } };
  },
  onCapabilitiesChanged: apple ? listener => {
    const subscription = nativeModule.addListener?.('onCapabilitiesChanged', listener);
    return () => subscription?.remove();
  } : undefined,
  automaticPictureInPicturePreference: nativeModule.automaticPictureInPicturePreference
    ? enabled => nativeModule.automaticPictureInPicturePreference!(enabled)
    : undefined,
  videoUpscalingPreference: nativeModule.videoUpscalingPreference
    ? enabled => nativeModule.videoUpscalingPreference!(enabled)
    : undefined,
  onVideoUpscalingChanged: nativeModule.videoUpscalingPreference ? listener => {
    const subscription = nativeModule.addListener?.('onVideoUpscalingChanged', listener);
    return () => subscription?.remove();
  } : undefined,
  audioCapabilities: async () => nativeAudioCapabilities(await nativeModule.capabilities(), Platform.OS),
  hdrOutput: apple && Platform.isTV && nativeModule.hdrOutputState ? () => nativeModule.hdrOutputState!() : undefined,
  setMediaAccess(access: MediaAccess | null) {
    const generation = ++accessGeneration;
    if (!access) {
      authorization = null;
      nativeModule.setMediaAccess(null);
    } else {
      const current = { access, generation, requiresHeaders: false, ready: Promise.resolve() };
      current.ready = access.headers().then(headers => {
        if (generation !== accessGeneration) return;
        current.requiresHeaders = Object.keys(headers).length > 0;
        nativeModule.setMediaAccess({ origin: access.origin, pathPrefix: access.pathPrefix, headers, generation });
      }).catch(() => {
        if (generation === accessGeneration) nativeModule.setMediaAccess(null);
        throw new Error('Media authorization is unavailable');
      });
      void current.ready.catch(() => undefined);
      authorization = current;
    }
    for (const listener of accessListeners) listener();
  },
};

let discSoundId = 0;

/** Menu sound effects use a separate audio lane and leave the feature player alone. */
export function playDiscSound(url: string, { loop = false }: { loop?: boolean } = {}): () => void {
  const id = ++discSoundId;
  let cancelled = false;
  const grant = authorization;
  void (async () => {
    await grant?.ready;
    if (cancelled || grant !== authorization) return;
    const source = apple && grant?.requiresHeaders && grant.access.nativeURL
      ? await grant.access.nativeURL(url) : url;
    if (!cancelled && grant === authorization) await nativeModule.startDiscSound?.(id, source, loop);
  })().catch(() => {});
  return () => {
    cancelled = true;
    void nativeModule.stopDiscSound?.(id).catch(() => {});
  };
}

/** Unwraps a native event's payload for a contract callback. */
function forward<T>(callback?: (value: T) => void) {
  return callback ? (event: NativeSyntheticEvent<T>) => callback(event.nativeEvent) : undefined;
}

export function VelaPlayerView(props: VelaPlayerViewProps) {
  const nativeView = useRef<View>(null);
  useImperativeHandle(props.ref, () => ({
    bufferedSeek: nativeModule.bufferedSeek ? seek => {
      const tag = findNodeHandle(nativeView.current);
      if (typeof tag === 'number') nativeModule.bufferedSeek?.(tag, seek);
    } : undefined,
  }), []);
  if (props.session && !props.plan) {
    // The Apple implementation translates server plans natively; a pre-translated session is the web engine's input.
    throw new Error('VelaPlayerView on Apple platforms takes `plan`, not `session`');
  }
  const version = useSyncExternalStore(subscribeAccess, accessVersion, accessVersion);
  const [request, setRequest] = useState(0);
  const [nativePlan, setNativePlan] = useState<PlaybackPlan>();
  const [result, setResult] = useState<NativeViewProps['mediaAuthorization']>();
  useEffect(() => {
    if (!apple) return;
    let cancelled = false;
    const plan = props.plan;
    const key = plan ? planIdentity(plan) : '';
    let generation = accessGeneration;
    void (async () => {
      // Let the trusted host's effect install this session's grant first.
      await new Promise(resolve => setTimeout(resolve, 0));
      const current = authorization;
      generation = current?.generation ?? accessGeneration;
      try {
        await current?.ready;
        if (cancelled || generation !== accessGeneration) return;
        const path = plan?.paths.find(path => path.id === plan.selectedPathId);
        if (path?.transport === 'hls' && path.readiness === 'ready' && path.url && current?.requiresHeaders) {
          if (!current.access.nativeURL) throw new Error('Native authorization unavailable');
          const url = await current.access.nativeURL(path.url);
          if (cancelled || generation !== accessGeneration) return;
          if (!nativeModule.attachPlaybackURL(key, path.url, url, generation)) throw new Error('Native authorization refused');
        }
        if (!cancelled) {
          setNativePlan(plan);
          setResult(plan ? { planId: key, generation, nonce: ++preparationSequence, ok: true } : undefined);
        }
      } catch {
        // Adapter errors may contain credentialed URLs: emit only a static result.
        if (!cancelled && generation === accessGeneration) {
          setNativePlan(plan);
          setResult(plan ? { planId: key, generation, nonce: ++preparationSequence, ok: false } : undefined);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (key) nativeModule.detachPlaybackURL(key, generation);
    };
  }, [props.plan, version, request]);
  // The plan reaches the Apple view a tick after its prop (authorization first); a subtitle the
  // newer plan added (one just downloaded) is chosen only once the view has that plan.
  const sent = useRef(props.command);
  const command = props.command;
  const waitsForPlan = apple && command?.type === 'subtitle' && !!command.trackId &&
    !nativePlan?.subtitleTracks.some(track => track.id === command.trackId) &&
    !!props.plan?.subtitleTracks.some(track => track.id === command.trackId);
  if (!waitsForPlan) sent.current = command;
  const plan = apple ? nativePlan : props.plan;
  const bridgedPlan = useMemo(() => {
    if (!plan) return undefined;
    const start = liveStart(plan);
    return { ...plan, playActionId: props.playActionId, usesDefaultLiveStart: start !== undefined,
      joinsLiveEdge: liveStart(plan, false) === 'edge' };
  }, [plan, props.playActionId]);
  return createElement(NativeView, {
    ref: nativeView,
    plan: bridgedPlan,
    ...(apple ? { mediaAuthorization: result, onMediaAuthorization: () => setRequest(value => value + 1) } : {}),
    preview: props.preview,
    active: props.active,
    metadata: props.metadata,
    command: sent.current,
    recoveryRefusal: props.recoveryRefusal,
    ...(Platform.OS === 'android' ? { warmAdmission: props.warmAdmission } : {}),
    audioShaping: props.audioShaping,
    sound: props.sound,
    ambient: props.ambient,
    promotePreview: props.promotePreview,
    previewPictureInPicture: props.previewPictureInPicture,
    preroll: props.preroll,
    systemMediaControls: props.systemMediaControls,
    seekSteps: props.seekSteps,
    tile: props.tile,
    videoFill: props.videoFill === true,
    captionInsets: props.captionInsets,
    pgsWindow: props.pgsWindow,
    serverError: props.serverError ? { ...props.serverError, message: redactMediaError(props.serverError.message) } : null,
    onSnapshot: forward(props.onSnapshot),
    onError: forward<Failure & { displayRefusal?: DisplayRefusal }>(error => props.onError?.({ ...error, message: redactMediaError(error.message) })),
    onObservation: forward(props.onObservation),
    onCommand: forward(props.onCommand),
    onSessionCommand: forward(props.onSessionCommand),
    onSessionRefresh: forward(props.onSessionRefresh),
    onPictureInPicture: forward(props.onPictureInPicture),
    style: props.style,
  });
}

export type { VelaPlayerViewProps, MediaAccess };
