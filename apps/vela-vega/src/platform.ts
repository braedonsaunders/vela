import { getRandomValues } from 'expo-crypto';
import type { VelaPlatform } from '@vela/core';
import { VelaPlayer } from '@vela/player';
import { preferFocus, setPlayerFocusHost, setTvHostFacts, noteInput } from '@vela/skin/src/tv-focus';
import { setBackdropBlurSupported } from '@vela/skin/src/backdrop-blur';
import { screenArtWidth } from '../../vela/src/render-tier';
import { onBackground } from './background';
import { config } from './config';
import { secrets } from './storage';

// Vega OS drives D-pad focus in app code and uses Vela's built-in TV keyboard.
setBackdropBlurSupported(false);
setTvHostFacts({
  tvFocus: 'guided', modalFocus: 'window', tvKeyboard: true, staticDocumentMotion: true, imperativeNativeProps: false,
});
noteInput('remote');
// No press facts: a player focus request focuses the view and is granted.
setPlayerFocusHost({ requestFocus: preferFocus, onBackground });

if (!globalThis.crypto?.getRandomValues) {
  Object.defineProperty(globalThis, 'crypto', { value: { ...globalThis.crypto, getRandomValues }, configurable: true });
}

export function aboutApp() {
  return { version: config.appVersion, build: String(config.buildNumber), platform: 'Vega OS' };
}

export { screenArtWidth };

export function platform(): VelaPlatform {
  VelaPlayer.setBrokerOrigin(config.server);
  return {
    // Release builds omit etherOrigin so Vela runs standalone via Connect; lab builds may pin one.
    etherOrigin: config.server || undefined,
    secrets,
    device: { name: 'Fire TV Stick 4K Select', platform: 'vega' },
    appVersion: config.appVersion,
    homeProjectionBudgetMs: 8,
    // Vega's React Native fetch buffers the body until the HTTP response finishes.
    streamingPlaybackEvents: false,
    media: VelaPlayer.capabilities(),
    artWidth: screenArtWidth(),
  };
}

export function listenWebHandoff() { return () => {}; }

export const rootBackLeavesApp = true;
export const exitConfirmationRequired = true;
// Our flat host stack can open a section with no Home entry beneath it.
export const sectionBackNeedsHomeFallback = true;
export const hasPlayerPointer = () => false;
export const primaryInput = () => 'remote' as const;
export const subscribePrimaryInput = (_notify: () => void) => () => {};
export const discInputCapabilities = () => ({ pointer: false, touch: false });

export function setTvKeyboardPreference(_enabled: boolean): void {}
