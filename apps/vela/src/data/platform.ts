// The store's platform natively (iOS, iPadOS, tvOS, Android): no implied server in a release (a lab
// build may pin its Ether server), the Keychain/Keystore, this device, and what the native player
// (libmpv) says it plays.
import { getRandomValues } from 'expo-crypto';
import Constants from 'expo-constants';
import { Dimensions, Platform } from 'react-native';
import { platformEmbedsTrailers, type VelaPlatform } from '@vela/core';
import { canEmbed, canLaunchPluginApp, VelaPlayer, velaDownloads } from '@vela/player';
import { setTvHostFacts } from '@vela/skin/src/tv-focus';
import { config, DEVELOPMENT_SERVER } from './config';
import { secrets } from './secrets';

// Declare this host's TV focus and keyboard capabilities once for shared skin and app code.
setTvHostFacts({
  tvFocus: !Platform.isTV ? 'none' : Platform.OS === 'ios' ? 'system' : 'guided',
  tvKeyboard: Platform.isTV && Platform.OS === 'android',
  capturedRemote: Platform.isTV && Platform.OS === 'android',
  androidHardwareNavigation: Platform.OS === 'android',
});

// Hermes has no Web Crypto; core's IDs and idempotency keys need getRandomValues.
if (!globalThis.crypto?.getRandomValues) {
  const crypto = { ...globalThis.crypto, getRandomValues } as Crypto;
  Object.defineProperty(globalThis, 'crypto', { value: crypto, configurable: true });
}

/** Native hosts that leave the app when the root Back press falls through. */
export const rootBackLeavesApp = Platform.OS === 'android';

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

/** The longer side of the screen in pixels, at most twice its points and never above 4K. */
export function screenArtWidth(): number {
  const { width, height, scale } = Dimensions.get('screen');
  return Math.min(3840, Math.ceil(Math.max(width, height, 960) * Math.min(2, scale)));
}

export function platform(): VelaPlatform {
  return {
    // A release build is standalone: the viewer adds Ether, Jellyfin, Emby or Plex on Connect. A
    // lab build may still pin its Ether server; a development build defaults to mock-server.
    etherOrigin: config.server || (__DEV__ ? DEVELOPMENT_SERVER : undefined),
    secrets,
    device: device(),
    appVersion: config.appVersion,
    media: VelaPlayer.capabilities(),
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

export function discInputCapabilities() {
  return { pointer: !Platform.isTV, touch: !Platform.isTV };
}

/** The embedding origin for the authenticated launch request. Native interactive views have no parent page. */
export function clientLaunchParentOrigin(): string | undefined { return undefined; }
