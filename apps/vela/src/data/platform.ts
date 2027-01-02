// The store's platform natively (iOS, iPadOS, tvOS, Android): no implied server in a release (a lab
// build may pin its Ether server), the Keychain/Keystore, this device, and what the native player
// (libmpv) says it plays.
import { getRandomValues } from 'expo-crypto';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import Constants from 'expo-constants';
import { AppState, DeviceEventEmitter, Dimensions, Platform, TVEventHandler, type ViewProps } from 'react-native';
import { canReadBooks } from '../media/experience-capabilities';
import { platformEmbedsTrailers, type DiagnosticHostFacts, type VelaPlatform } from '@vela/core';
import { canEmbed, canLaunchPluginApp, onPlayerFocusMove, onPlayerPressFact, PlayerMenuFrame, playerPressClaims, PlayerPressScope, remoteTraceClock, requestPlayerFocus, reportsPlayerFocusMoves, reportsPlayerPressFocus, traceRemote, VelaPlayer, velaDownloads } from '@vela/player';
import { preferFocus, isTvFormFactor, noteInput, reportFocusMove, setPlayerFocusHost, setTvHostFacts, type LibraryPressScopeProps, type TvHostFacts } from '@vela/skin/src/tv-focus';
import { tvKeyboardEnabled } from '@vela/skin/src/tv-keyboard-preference';
import type { PrimaryInput } from '@vela/skin/src/host';
import { setBackdropBlurSupported } from '@vela/skin/src/backdrop-blur';
import { REMOTE_TRACE, setRemoteTraceClock, traceRemoteEntry } from '@vela/skin/src/widgets/player/remote-trace';
import { notePreviewActivity } from '../preview-activity';
import { screenArtWidth } from '../render-tier';
import { config, DEVELOPMENT_SERVER } from './config';
import { secrets } from './secrets';
import { preferences } from './preferences';
import { androidFocusOutline } from './native-focus-outline';

const nativeRouteFocus = requireOptionalNativeModule<{
  recoverRouteFocus?(scope: number, preferred: number | null, settled: boolean): void;
  reviveFocus?(): void;
  borrowFocus?(ids: string): void;
}>('VelaPlayer');

const TV_KEYBOARD = 'tv-keyboard';
const androidTv = Platform.isTV && Platform.OS === 'android';
const appleTv = Platform.isTV && Platform.OS === 'ios';
const playerFocusMoves = Platform.isTV && reportsPlayerFocusMoves();

const hardwareKeyboard = requireOptionalNativeModule<{ hasHardwareKeyboard?(): boolean | null }>('VelaPlayer')
  ?.hasHardwareKeyboard?.() ?? undefined;

function storedTvKeyboard(): boolean {
  let saved: string | null | undefined;
  try { saved = preferences.get(TV_KEYBOARD); } catch { /* Use the host default. */ }
  return tvKeyboardEnabled(saved, hardwareKeyboard);
}

export function setTvKeyboardPreference(enabled: boolean): void {
  preferences.set(TV_KEYBOARD, enabled ? '1' : '0');
  setTvHostFacts({ ...tvFacts, tvKeyboard: enabled });
}

// Declare this host's TV focus and keyboard capabilities once for shared skin and app code.
// Expo's Android blur needs a BlurTargetView. This host does not mount one.
setBackdropBlurSupported(Platform.OS === 'ios');
const tvFacts: TvHostFacts = {
  tvFocus: !Platform.isTV ? 'none' : appleTv ? 'system' : 'guided',
  libraryPressScope: appleTv && requireOptionalNativeModule('VelaLibraryPress')
    ? requireNativeViewManager<LibraryPressScopeProps>('VelaLibraryPress') : undefined,
  modalFocus: 'window',
  focusMoves: androidTv || playerFocusMoves,
  pressFocus: Platform.isTV && reportsPlayerPressFocus(),
  menuPressReachesBackHandler: appleTv,
  backPressPhases: androidTv,
  tvKeyboard: Platform.isTV && hardwareKeyboard !== undefined && storedTvKeyboard(),
  tvKeyboardPreference: Platform.isTV && hardwareKeyboard !== undefined,
  remoteSearch: androidTv,
  capturedRemote: Platform.isTV && Platform.OS === 'android',
  androidHardwareNavigation: Platform.OS === 'android',
  outsetFocusShadow: Platform.OS !== 'android' || Number(Platform.Version) >= 28,
  nativeScrollLayout: true,
  recoverRouteFocus: androidTv ? nativeRouteFocus?.recoverRouteFocus : undefined,
  reviveFocus: Platform.isTV ? nativeRouteFocus?.reviveFocus : undefined,
  borrowFocus: appleTv ? nativeRouteFocus?.borrowFocus : undefined,
  nativeFocusOutline: androidTv ? androidFocusOutline : undefined,
  focusAwareClipping: androidTv ? neighbours => ({
    nativeID: `vela-focus-clip:${neighbours}`, removeClippedSubviews: false,
  }) : undefined,
  scrollFollowsChildFocus: Platform.OS === 'android',
};
setTvHostFacts(tvFacts);

function onBackground(listener: () => void) {
  const subscription = AppState.addEventListener('change', state => { if (state !== 'active') listener(); });
  return () => subscription.remove();
}

// Apple TV: player focus requests go through the native press scope, which declines one while a press
// that began inside the player is down; its press facts drive the retries and the Back hand-off's steps
// (focus-request.ts, back-steps.ts). Android TV and phones: the view's own focus, always granted.
setPlayerFocusHost(appleTv
  ? {
      Scope: PlayerPressScope, MenuFrame: PlayerMenuFrame, requestFocus: (target, _ref, scope) => requestPlayerFocus(target, scope), onPressFact: onPlayerPressFact,
      claims: playerPressClaims,
      onBackground,
    }
  : { requestFocus: preferFocus, onBackground: androidTv ? onBackground : undefined });
if (androidTv) DeviceEventEmitter.addListener('velaAndroidTVFocusMove', reportFocusMove);
else if (playerFocusMoves) onPlayerFocusMove(move => {
  // Native lists keep the remote's presses to themselves; their focus moves say the viewer is here.
  notePreviewActivity();
  reportFocusMove(move);
});
noteInput(Platform.isTV ? 'remote' : 'touch');
if (Platform.isTV) {
  const noteRemote = ({ eventType }: { eventType: string }) => {
    if (eventType === 'focus' || eventType === 'blur') return;
    noteInput('remote');
    notePreviewActivity();
  };
  if (androidTv) {
    DeviceEventEmitter.addListener('velaAndroidTVKey', noteRemote);
    DeviceEventEmitter.addListener('velaAndroidTVActivity', notePreviewActivity);
    // Back is no key event here: React Native sends it by itself, and a page may take it before anyone else.
    DeviceEventEmitter.addListener('hardwareBackPress', notePreviewActivity);
  } else TVEventHandler.addListener(noteRemote);
}
// Lab remote trace: the native host's own lines, then every remote event as it reaches JavaScript,
// before any screen's handler. Flushed lines align to native with the bracketed clock line.
if (appleTv && REMOTE_TRACE) {
  traceRemote();
  setRemoteTraceClock(remoteTraceClock);
  TVEventHandler.addListener(event => {
    const { eventType, eventKeyAction, focus } = event as { eventType: string; eventKeyAction?: number; focus?: string };
    if (eventType === 'focus' || eventType === 'blur' || eventType === 'pan') return;
    traceRemoteEntry({ src: 'js-arrival', type: eventType, keyAction: eventKeyAction ?? null, focus: focus ?? null });
  });
}
let pointerPressedAt: number | undefined;
export const captureNativePointer: ViewProps['onPointerDownCapture'] = event => {
  const { pointerType } = event.nativeEvent;
  if (!pointerType) return;
  const input = pointerType === 'touch' ? 'touch' : 'pointer';
  pointerPressedAt = input === 'pointer' ? event.timeStamp : undefined;
  noteInput(input);
  notePreviewActivity();
};
// The native touch stream also carries mouse taps when pointer events are disabled.
export const noteNativeTouch: ViewProps['onTouchStartCapture'] = event => {
  if (event.timeStamp === pointerPressedAt) return;
  noteInput('touch');
  notePreviewActivity();
};

// Hermes has no Web Crypto; core's IDs and idempotency keys need getRandomValues.
if (!globalThis.crypto?.getRandomValues) {
  const crypto = { ...globalThis.crypto, getRandomValues } as Crypto;
  Object.defineProperty(globalThis, 'crypto', { value: crypto, configurable: true });
}

/** Native hosts that leave the app when the root Back press falls through. */
export const rootBackLeavesApp = Platform.OS === 'android';
export const exitConfirmationRequired = false;
export const sectionBackNeedsHomeFallback = false;

function device(): VelaPlatform['device'] {
  if (Platform.OS === 'ios') {
    if (Platform.isTV) {
      // The name is the same on every Apple TV; the model tells an HD from a 4K.
      const model = requireOptionalNativeModule<{ deviceModel?: string }>('VelaPlayer')?.deviceModel;
      return { name: 'Apple TV', platform: 'tvos', ...(model && { model }) };
    }
    return Platform.isPad ? { name: 'iPad', platform: 'ipados' } : { name: 'iPhone', platform: 'ios' };
  }
  if (Platform.isTV) return { name: 'Android TV', platform: 'androidtv' };
  return { name: 'Android', platform: 'android' };
}

const PLATFORM_NAMES: Record<VelaPlatform['device']['platform'], string> = {
  ios: 'iOS', ipados: 'iPadOS', tvos: 'Apple TV', android: 'Android', androidtv: 'Android TV',
};

/** The About line's app facts: the version, Android's versionCode (the build a viewer sees in
 * Settings → Apps) and where it runs. */
export function aboutApp(): { version: string; build: string; platform: string } {
  const code = Platform.OS === 'android' ? Constants.expoConfig?.android?.versionCode : undefined;
  return { version: config.appVersion, build: code ? String(code) : '', platform: PLATFORM_NAMES[device().platform] ?? '' };
}

export async function diagnosticHostFacts(): Promise<DiagnosticHostFacts> {
  const android = Platform.OS === 'android';
  const version = config.appVersion;
  const build = android ? Constants.expoConfig?.android?.versionCode : Constants.expoConfig?.ios?.buildNumber;
  const app = {
    version, build: String(build ?? ''),
    platform: android ? (androidTv ? 'android-tv' : 'android') : (appleTv ? 'tvos' : 'ios'),
  } satisfies DiagnosticHostFacts['app'];
  if (android) {
    const player = requireOptionalNativeModule<{
      diagnosticFacts?(): Promise<Omit<DiagnosticHostFacts, 'app'> | null>;
    }>('VelaPlayer');
    const facts = await player?.diagnosticFacts?.().catch(() => null);
    if (facts) return { app, ...facts };
  }
  const { width, height, scale } = Dimensions.get('screen');
  return {
    app,
    device: {
      manufacturer: android ? undefined : 'Apple',
      model: device().model ?? device().name,
      os: PLATFORM_NAMES[device().platform],
      osVersion: String(Platform.Version),
      display: { width: Math.round(width * scale), height: Math.round(height * scale), density: scale },
    },
    decoders: [],
  };
}

export { screenArtWidth };

export function platform(): VelaPlatform {
  return {
    // A release build is standalone: the viewer adds Ether, Jellyfin, Emby or Plex on Connect. A
    // lab build may still pin its Ether server; a development build defaults to mock-server.
    etherOrigin: config.server || (__DEV__ ? DEVELOPMENT_SERVER : undefined),
    secrets,
    playbackPreferences: preferences,
    ...(androidTv && { clearGuideOpening: (serverId: string, viewerId: string) => {
      requireOptionalNativeModule<{ clearScopedOpeningLineup?(scope: string): void }>('VelaGuide')
        ?.clearScopedOpeningLineup?.(`${serverId}|${viewerId}`);
    } }),
    device: device(),
    onPlexForeground: listener => {
      const subscription = AppState.addEventListener('change', state => { if (state === 'active') listener(); });
      return () => subscription.remove();
    },
    appVersion: config.appVersion,
    media: VelaPlayer.capabilities(),
    markPlayStart: VelaPlayer.markPlayStart,
    playbackScreenSize: () => {
      const { width, height, scale } = Dimensions.get('screen');
      return { width: Math.round(Math.max(width, height) * scale), height: Math.round(Math.min(width, height) * scale) };
    },
    hdrOutput: VelaPlayer.hdrOutput,
    audio: VelaPlayer.audioCapabilities(),
    downloads: velaDownloads,
    libraryExperiences: { read: canReadBooks(), listen: true },
    clientLaunch: canLaunchPluginApp(),
    trailerEmbed: platformEmbedsTrailers({ os: Platform.OS, isTV: Platform.isTV }) && canEmbed(),
    mock: config.mock,
    artWidth: screenArtWidth(),
  };
}

/** Native applications do not consume web console handoffs. */
export function listenWebHandoff(_receive: (value: { code?: string; consoleUrl?: string; item?: string }) => void): () => void {
  return () => {};
}

/** Input capabilities of the native disc host. */
export function hasPlayerPointer() { return false; }

/** A native app is driven by touch, or by the remote on a television. */
export function primaryInput(): PrimaryInput { return isTvFormFactor() ? 'remote' : 'touch'; }

/** A native app's primary input does not change while it runs. */
export function subscribePrimaryInput(_notify: () => void): () => void { return () => {}; }

export function discInputCapabilities() {
  return { pointer: !Platform.isTV, touch: !Platform.isTV };
}

/** The embedding origin for the authenticated launch request. Native interactive views have no parent page. */
export function clientLaunchParentOrigin(): string | undefined { return undefined; }
