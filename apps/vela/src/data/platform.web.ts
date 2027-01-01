// The store's platform on the web: the serving page's origin is the Ether server (a development
// build may point elsewhere; a desktop shell implies no server), secrets in the page's storage, a sign-in link's one-time code read
// once from the address and removed from it, and what the browser engine's probe says it plays.
import { Dimensions, PixelRatio, Platform } from 'react-native';
import { preferences } from './preferences';
import { canListen, canReadBooks } from '../media/experience-capabilities.web';
import { clientLaunchOrigin, platformEmbedsTrailers, type DiagnosticHostFacts, type VelaPlatform } from '@vela/core';
import { diagnosticMseDecoders } from '@vela/player/web/capabilities';
import { canEmbed, canLaunchPluginApp, VelaPlayer } from '@vela/player';
import { preferFocus, isTvFormFactor, setPlayerFocusHost, setTvHostFacts, noteInput } from '@vela/skin/src/tv-focus';
import { setBackdropBlurSupported } from '@vela/skin/src/backdrop-blur';
import { config, DEVELOPMENT_SERVER } from './config';
import { consoleURL, pageServerOrigin, parseWebHandoff } from '@vela/core';
import { secrets } from './secrets';
import { webAppHost, webPlexForeground } from './web-app-host';
import type { PrimaryInput } from '@vela/skin/src/host';
import { notePreviewActivity } from '../preview-activity';
import { webDownloads } from './downloads-web';

export const rootBackLeavesApp = false;
export const exitConfirmationRequired = false;
export const sectionBackNeedsHomeFallback = false;
setTvHostFacts({ backPressPhases: true, ...(webAppHost()?.tv ?? { tvFocus: 'none', tvKeyboard: false }), modalFocus: 'document' });
// Web and Windows: no press facts; a player focus request focuses the element and is granted.
setPlayerFocusHost({ requestFocus: preferFocus });
if (typeof window !== 'undefined') {
  noteInput('keyboard');
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    window.addEventListener(type, event => {
      if (event.isTrusted) notePreviewActivity();
    }, { capture: true, passive: true });
  }
  window.addEventListener('pointerdown', event => noteInput(event.pointerType === 'touch' ? 'touch' : 'pointer'), true);
  window.addEventListener('keydown', () => noteInput('keyboard'), true);
}
export const captureNativePointer = undefined;
export const noteNativeTouch = undefined;
setBackdropBlurSupported(globalThis.CSS?.supports('backdrop-filter', 'blur(1px)') === true);

let handoff: { code?: string; consoleUrl?: string; item?: string } | undefined;

function webHandoff(desktop: boolean): NonNullable<typeof handoff> {
  if (handoff) return handoff;
  const boot = globalThis as { __VELA_WEB_HANDOFF__?: string };
  const fragment = boot.__VELA_WEB_HANDOFF__ ?? location.hash;
  delete boot.__VELA_WEB_HANDOFF__;
  if (desktop) return handoff = {};
  handoff = readFragment(fragment);
  return handoff;
}

function readFragment(fragment: string) {
  const current = parseWebHandoff(fragment, location.origin);
  // A fallback for hosts without the HTML bootstrap; production strips in <head>.
  const live = new URLSearchParams(location.hash.slice(1));
  if (live.has('code') || live.has('console')) history.replaceState(history.state, '', location.pathname + location.search);
  try {
    if (new URLSearchParams(fragment.replace(/^#/, '')).has('console')) {
      if (current.consoleUrl) sessionStorage.setItem('vela.console', current.consoleUrl);
      else sessionStorage.removeItem('vela.console');
    } else current.consoleUrl = consoleURL(sessionStorage.getItem('vela.console'), location.origin);
  } catch { /* A private browser may disallow storage; the current link still works. */ }
  return current;
}

/** Ether can reuse an existing tab: fragment-only navigation never reruns the bundle. */
export function listenWebHandoff(receive: (value: { code?: string; consoleUrl?: string; item?: string }) => void): () => void {
  const consume = () => {
    const boot = globalThis as { __VELA_WEB_HANDOFF__?: string };
    const fragment = boot.__VELA_WEB_HANDOFF__;
    delete boot.__VELA_WEB_HANDOFF__;
    if (fragment === undefined || desktopShell()) return;
    receive(readFragment(fragment));
  };
  window.addEventListener('vela:web-handoff', consume);
  consume(); // Also take a link that arrived between platform creation and this subscription.
  return () => window.removeEventListener('vela:web-handoff', consume);
}

export function screenArtWidth(): number {
  const { width, height } = Dimensions.get('window');
  return Math.min(3840, Math.ceil(Math.max(width, height, 960) * Math.min(2, PixelRatio.get())));
}

/** A desktop app (Windows, macOS, Linux) hosting this bundle from its own origin, as its shell
 * declares before the page runs. It is standalone: no server is implied by the page's origin. */
interface DesktopShell { version: number; platform: 'windows' | 'mac' | 'linux' }
const DESKTOP_NAMES: Record<DesktopShell['platform'], string> = { windows: 'Windows', mac: 'Mac', linux: 'Linux' };
export function desktopShell(): DesktopShell | undefined {
  const shell = (globalThis as { __VELA_DESKTOP__?: DesktopShell }).__VELA_DESKTOP__;
  return shell?.version === 1 && shell.platform in DESKTOP_NAMES ? shell : undefined;
}

/** The About line's app facts: the version and where it runs (a desktop app by its system). */
export function aboutApp(): { version: string; build: string; platform: string } {
  const desktop = desktopShell();
  return { version: config.appVersion, build: '', platform: desktop ? { windows: 'Windows', mac: 'macOS', linux: 'Linux' }[desktop.platform] : webAppHost()?.name ?? 'Web' };
}

export async function diagnosticHostFacts(): Promise<DiagnosticHostFacts> {
  const desktop = desktopShell();
  const host = webAppHost()?.name;
  const ua = navigator as Navigator & { userAgentData?: { platform?: string }; deviceMemory?: number };
  const density = window.devicePixelRatio || 1;
  return {
    app: {
      version: config.appVersion,
      build: '',
      platform: desktop ? 'desktop' : host?.toLowerCase().includes('webos') ? 'webos'
        : host?.toLowerCase().includes('roku') ? 'roku' : 'web',
    },
    device: {
      os: desktop ? aboutApp().platform : ua.userAgentData?.platform || ua.platform || host || 'Web',
      memoryMb: ua.deviceMemory === undefined ? undefined : ua.deviceMemory * 1024,
      display: { width: Math.round(screen.width * density), height: Math.round(screen.height * density), density },
    },
    decoders: diagnosticMseDecoders(),
  };
}

export function platform(): VelaPlatform {
  // `same-origin`: a development page served beside its demo server on one origin (a remote
  // preview). It opens as a fresh install does, with no server (as a native app first opens);
  // `?server=demo` uses the demo server beside it.
  const sameOrigin = __DEV__ && config.server === 'same-origin';
  const development = __DEV__ && !sameOrigin ? config.server || DEVELOPMENT_SERVER : '';
  const standalone = sameOrigin && new URLSearchParams(location.search).get('server') !== 'demo';
  const desktop = desktopShell();
  const host = webAppHost();
  const link = webHandoff(!!desktop || !!host);
  const webCodeItem = link.item;
  delete link.item;
  return {
    // Only an http(s) page was served by an Ether server. A desktop bundle whose shell declaration
    // is missing (vela-app://app) must still reach sign-in rather than fail on its own origin.
    etherOrigin: development || (desktop || standalone || host ? undefined : pageServerOrigin(location.origin)),
    secrets,
    playbackPreferences: preferences,
    device: desktop
      ? { name: `Vela for ${DESKTOP_NAMES[desktop.platform]}`, platform: desktop.platform === 'mac' ? 'macos' : desktop.platform }
      : { name: host?.name ?? 'Vela browser', platform: 'web' },
    appVersion: config.appVersion,
    media: VelaPlayer.capabilities(),
    embeddedMedia: VelaPlayer.embeddedCapabilities,
    playbackScreenSize: VelaPlayer.playbackDisplay ? undefined : () => {
      if (typeof window === 'undefined') return;
      const { width, height } = window.screen;
      const scale = window.devicePixelRatio;
      return { width: Math.round(Math.max(width, height) * scale), height: Math.round(Math.min(width, height) * scale) };
    },
    playbackDisplay: VelaPlayer.playbackDisplay,
    audio: VelaPlayer.audioCapabilities(),
    downloads: webDownloads(),
    page: host ? undefined : { origin: location.origin, webCode: link.code, webCodeItem, consoleUrl: link.consoleUrl },
    onPlexForeground: desktop ? undefined : webPlexForeground(host, document),
    beginExternalAuth: host?.externalAuthPopup === false ? undefined : () => {
      // WebView desktop shells hand a requested window to the system browser. Ordinary browsers
      // must create the popup during the press, before the PIN request awaits the network.
      if (desktop) return { navigate: url => { window.open(url, '_blank', 'noopener'); }, close: () => {} };
      const popup = window.open('', 'vela-plex-auth', 'popup,width=720,height=760');
      return {
        navigate: url => {
          if (popup && !popup.closed) popup.location.href = url;
          else if (!popup) window.open(url, '_blank', 'noopener');
        },
        isClosed: () => popup?.closed === true,
        close: () => { if (popup && !popup.closed) popup.close(); },
      };
    },
    libraryExperiences: { read: canReadBooks(), listen: canListen() },
    clientLaunch: canLaunchPluginApp() && !!clientLaunchParentOrigin(),
    trailerEmbed: platformEmbedsTrailers({ os: Platform.OS, isTV: isTvFormFactor() }) && canEmbed(),
    mock: config.mock,
    artWidth: screenArtWidth(),
  };
}

export function hasPlayerPointer() {
  // Desktop WebViews can report no fine pointer on virtual displays while receiving mouse input.
  return webAppHost()?.pointer ?? (!!desktopShell() || (typeof matchMedia === 'function' && matchMedia('(any-pointer: fine)').matches));
}

/** A browser's primary input: the remote on a television host, else its primary pointer (a finger
 * reports a coarse one). */
export function primaryInput(): PrimaryInput {
  if (isTvFormFactor()) return 'remote';
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 'touch' : 'pointer';
}

/** Hear the browser's primary pointer change (a tablet's keyboard cover, a convertible folded over). */
export function subscribePrimaryInput(notify: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => {};
  const query = matchMedia('(pointer: coarse)');
  query.addEventListener?.('change', notify);
  return () => query.removeEventListener?.('change', notify);
}

/** Input capabilities of the browser disc host. */
export function discInputCapabilities() {
  const mediaQueries = typeof matchMedia === 'function';
  return {
    pointer: webAppHost()?.pointer ?? (!!desktopShell() || !mediaQueries || !matchMedia('(any-pointer: none)').matches),
    touch: (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
      || (mediaQueries && matchMedia('(any-pointer: coarse)').matches),
  };
}

/** The embedding origin for the authenticated launch request. Native interactive views have no parent page. */
export function clientLaunchParentOrigin(): string | undefined { return typeof window === 'undefined' ? undefined : clientLaunchOrigin(window.location.origin); }

export function setTvKeyboardPreference(_enabled: boolean): void {}
