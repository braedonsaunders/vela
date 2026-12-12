// The store's platform natively (iOS, iPadOS, tvOS, Android): no implied server in a release (a lab
// build may pin its Ether server), the Keychain/Keystore, this device, and what the native player
// (libmpv) says it plays.
import { getRandomValues } from 'expo-crypto';
import Constants from 'expo-constants';
import { DeviceEventEmitter, Platform, TVEventHandler, type ViewProps } from 'react-native';
import { platformEmbedsTrailers, type VelaPlatform } from '@vela/core';
import { canEmbed, canLaunchPluginApp, onPlayerFocusMove, reportsPlayerFocusMoves, VelaPlayer, velaDownloads } from '@vela/player';
import { isTvFormFactor, noteInput, reportFocusMove, setTvHostFacts, type TvHostFacts } from '@vela/skin/src/tv-focus';
import type { PrimaryInput } from '@vela/skin/src/host';
import { setBackdropBlurSupported } from '@vela/skin/src/backdrop-blur';
import { screenArtWidth } from '../render-tier';
import { config, DEVELOPMENT_SERVER } from './config';
import { secrets } from './secrets';
import { preferences } from './preferences';

const TV_KEYBOARD = 'tv-keyboard';
const androidTv = Platform.isTV && Platform.OS === 'android';
const playerFocusMoves = Platform.isTV && reportsPlayerFocusMoves();

function storedTvKeyboard(): boolean {
  try { return preferences.get(TV_KEYBOARD) === '1'; }
  catch { return false; }
}

export function setTvKeyboardPreference(enabled: boolean): void {
  preferences.set(TV_KEYBOARD, enabled ? '1' : '0');
  setTvHostFacts({ ...tvFacts, tvKeyboard: enabled });
}

// Declare this host's TV focus and keyboard capabilities once for shared skin and app code.
// Expo's Android blur needs a BlurTargetView. This host does not mount one.
setBackdropBlurSupported(Platform.OS === 'ios');
const tvFacts: TvHostFacts = {
  tvFocus: !Platform.isTV ? 'none' : Platform.OS === 'ios' ? 'system' : 'guided',
  modalFocus: 'window',
  focusMoves: androidTv || playerFocusMoves,
  tvKeyboard: androidTv && storedTvKeyboard(),
  tvKeyboardPreference: androidTv,
  remoteSearch: androidTv,
  capturedRemote: Platform.isTV && Platform.OS === 'android',
  androidHardwareNavigation: Platform.OS === 'android',
  outsetFocusShadow: Platform.OS !== 'android' || Number(Platform.Version) >= 28,
  nativeScrollLayout: true,
  scrollFollowsChildFocus: Platform.OS === 'android',
};
setTvHostFacts(tvFacts);
if (androidTv) DeviceEventEmitter.addListener('velaAndroidTVFocusMove', reportFocusMove);
else if (playerFocusMoves) onPlayerFocusMove(reportFocusMove);
noteInput(Platform.isTV ? 'remote' : 'touch');
if (Platform.isTV) {
  const noteRemote = ({ eventType }: { eventType: string }) => {
    if (eventType !== 'focus' && eventType !== 'blur') noteInput('remote');
  };
  if (androidTv) DeviceEventEmitter.addListener('velaAndroidTVKey', noteRemote);
  else TVEventHandler.addListener(noteRemote);
}
let pointerPressedAt: number | undefined;
export const captureNativePointer: ViewProps['onPointerDownCapture'] = event => {
  const { pointerType } = event.nativeEvent;
  if (!pointerType) return;
  const input = pointerType === 'touch' ? 'touch' : 'pointer';
  pointerPressedAt = input === 'pointer' ? event.timeStamp : undefined;
  noteInput(input);
};
// The native touch stream also carries mouse taps when pointer events are disabled.
export const noteNativeTouch: ViewProps['onTouchStartCapture'] = event => {
  if (event.timeStamp !== pointerPressedAt) noteInput('touch');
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
    if (Platform.isTV) return { name: 'Apple TV', platform: 'tvos' };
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

export { screenArtWidth };

export function platform(): VelaPlatform {
  return {
    // A release build is standalone: the viewer adds Ether, Jellyfin, Emby or Plex on Connect. A
    // lab build may still pin its Ether server; a development build defaults to mock-server.
    etherOrigin: config.server || (__DEV__ ? DEVELOPMENT_SERVER : undefined),
    secrets,
    device: device(),
    appVersion: config.appVersion,
    media: VelaPlayer.capabilities(),
    markPlayStart: VelaPlayer.markPlayStart,
    audio: VelaPlayer.audioCapabilities(),
    downloads: velaDownloads,
    clientLaunch: canLaunchPluginApp(),
    trailerEmbed: platformEmbedsTrailers({ os: Platform.OS, isTV: Platform.isTV }) && canEmbed(),
    mock: config.mock,
    artWidth: screenArtWidth(),
  };
}

/** Native applications do not consume web console handoffs. */
export function listenWebHandoff(_receive: (value: { code?: string; consoleUrl?: string }) => void): () => void {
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
