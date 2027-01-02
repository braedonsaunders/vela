// VelaPlayerView and VelaPlayer on the web: Vela's WebCodecs/WebGPU core (web/engine), mounted
// into the DOM node react-native-web draws for a View. The contract is packages/player-api; the
// browser host (createWebPlayerHost) owns the engine, and a trailer preview is a plain muted video
// (web/preview.ts). This file only binds them to React. Media credentials reach them through
// VelaPlayer.setMediaAccess, never through props.
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import type { Failure, MediaAccess, VelaPlayerModule, VelaPlayerProps, VelaPlayerViewProps } from '@vela/player-api';
import { playerAssetBase } from '../web/asset-base';
import { audioCapabilities } from '../web/audio-capabilities';
import { playerCapabilities } from '../web/capabilities';
import { pipHostSupport } from '../web/engine/host/platform';
import { currentMediaAccess, onMediaAccessChange, setMediaAccess } from '../web/media-access';
import { createWebPreview } from '../web/preview';

import { isDesktopNativeHost, isWindowsHost, setWindowsMediaAccess, windowsCapabilities, windowsPlaybackDisplay } from './windows/bridge';
import { createWindowsPlayerHost } from './windows/host';
import { playbackEngine, playbackSurface, type PlaybackSurface } from './playback-surface';
import type { PlayerFocusMove, PlayerPressFact } from './VelaPlayerView';
export { onVideoBeneathPage } from './windows/host';

export const VelaPlayer: VelaPlayerModule = {
  setMediaAccess(access) { setWindowsMediaAccess(access); setMediaAccess(access); },
  pipSupported: props => videoEngine(playbackSurface(props)) === browserVideo &&
    typeof HTMLVideoElement !== 'undefined'
    ? pipHostSupport(HTMLVideoElement.prototype, document.pictureInPictureEnabled) : undefined,
  capabilities: () => videoEngine('watch').capabilities(),
  playbackDisplay: isWindowsHost() && !isDesktopNativeHost() ? windowsPlaybackDisplay : undefined,
  embeddedCapabilities: () => videoEngine('embedded').capabilities(),
  // Music plays in the page's own audio engine on every desktop host too, never in the native video
  // host (libmpv, Aether), so its list is not the native one.
  audioCapabilities,
};

/** Menu sound effects use the browser's own audio element, separately from the feature. */
export function playDiscSound(url: string, { loop = false }: { loop?: boolean } = {}): () => void {
  const audio = new Audio();
  audio.loop = loop;
  const grant = currentMediaAccess();
  let stopped = false;
  void (async () => {
    const source = grant?.nativeURL ? await grant.nativeURL(url) : url;
    if (stopped || grant !== currentMediaAccess()) return;
    audio.src = source;
    await audio.play();
  })().catch(() => {});
  return () => {
    stopped = true;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  };
}

/** What a view mounts into its DOM node: the playback host or a preview. */
interface Mounted {
  update(props: VelaPlayerProps): void;
  dispose(): void;
}

type Mount = (node: HTMLElement, props: VelaPlayerProps) => Mounted;

/** Drops the React Native style; the host sees only the contract's props. */
function contractProps({ style: _style, ...props }: VelaPlayerViewProps): VelaPlayerProps {
  return props;
}

function unsupported(message: string): Failure {
  return { kind: 'unsupported', message, recoverable: false };
}

const mountBrowserPlayback: Mount = (node, initial) => {
  const assetBaseURL = playerAssetBase();
  let props = initial;
  let disposed = false;
  let host: Mounted | undefined;
  void import('../web/engine/host').then(({ createWebPlayerHost }) => {
    if (!disposed) host = createWebPlayerHost(node, props, { assetBaseURL: assetBaseURL ?? undefined, access: currentMediaAccess });
  }).catch(error => {
    if (!disposed) props.onError?.(unsupported(error instanceof Error ? error.message : 'The player could not start'));
  });
  return {
    update(next) {
      props = next;
      host?.update(next);
    },
    dispose() {
      disposed = true;
      host?.dispose();
    },
  };
};

// The desktop host draws one watch player beneath the page. Disc menu video and
// multiview belong inside their own composited surfaces.
const mountNativePlayback: Mount = (node, props) =>
  createWindowsPlayerHost(node, props, next => mountBrowserPlayback(node, next));
const browserVideo = { mount: mountBrowserPlayback, capabilities: playerCapabilities, liveScrubSeek: true };
const nativeVideo = {
  liveScrubSeek: false, mount: mountNativePlayback,
  capabilities: () => windowsCapabilities().catch(async () => {
    const { measuresDirectDelivery: _webOnly, ...capabilities } = await playerCapabilities();
    return capabilities;
  }),
};
const videoEngine = (surface: PlaybackSurface) => playbackEngine(surface, browserVideo, isWindowsHost() ? nativeVideo : undefined);
export const liveScrubSeek = (props: VelaPlayerViewProps) => videoEngine(playbackSurface(props)).liveScrubSeek;
export const sessionHandoffSupported = () => !isWindowsHost();
const mountPlayback: Mount = (node, props) => videoEngine(playbackSurface(props)).mount(node, props);

const mountPreview: Mount = (node, props) => {
  const preview = createWebPreview(node, { ...props, preview: props.preview! }, currentMediaAccess);
  return {
    update: (next) => {
      if (next.preview) preview.update({ ...next, preview: next.preview });
    },
    dispose: () => preview.dispose(),
  };
};

/** Mounts once per view, re-applies changed props, and re-applies them when the media access changes. */
function useMounted(element: React.RefObject<HTMLElement | null>, props: VelaPlayerViewProps, mount: Mount) {
  const latest = useRef(props);
  latest.current = props;
  const mounted = useRef<Mounted | null>(null);
  const applied = useRef<VelaPlayerViewProps | null>(null);

  useEffect(() => {
    const node = element.current;
    if (!node) return;
    try {
      applied.current = latest.current;
      mounted.current = mount(node, contractProps(latest.current));
    } catch (error) {
      latest.current.onError?.(unsupported(error instanceof Error ? error.message : 'The player could not start'));
      return;
    }
    // A new access object retires the old request scope; re-applying the props lets the host see it.
    const unsubscribe = onMediaAccessChange(() => mounted.current?.update(contractProps(latest.current)));
    return () => {
      unsubscribe();
      mounted.current?.dispose();
      mounted.current = null;
    };
  }, [element, mount]);

  useEffect(() => {
    if (!mounted.current || applied.current === props) return;
    applied.current = props;
    mounted.current.update(contractProps(props));
  }, [props]);
}

function WebSurface({ mount, ...props }: VelaPlayerViewProps & { mount: Mount }) {
  const element = useRef<HTMLElement | null>(null);
  useMounted(element, props, mount);
  return <View ref={element as never} style={[{ backgroundColor: props.preview ? 'transparent' : '#000', overflow: 'hidden' }, props.style]} />;
}

/** The player view. Switching between a trailer preview, an ambient preview and full playback
 * mounts a new engine. */
export function VelaPlayerView({ ref: _ref, ...props }: VelaPlayerViewProps) {
  if (props.preview) return <WebSurface key="preview" mount={mountPreview} {...props} />;
  return <WebSurface key={props.promotePreview ? 'guide-watch' : props.ambient ? 'ambient' : props.tile !== undefined ? `tile-${props.tile}` : 'playback'} mount={mountPlayback} {...props} />;
}

export type { VelaPlayerViewProps, MediaAccess };

/** The web player owns no system media key; the page hears its keys itself. */
export const claimPlayPause = (_onPress: () => void): (() => void) => () => {};
export const reportsPlayerPressFocus = (): boolean => false;
export const reportsPlayerFocusMoves = (): boolean => false;
export const onPlayerFocusMove = (_listener: (move: PlayerFocusMove) => void): (() => void) => () => {};
export const PlayerPressScope = undefined;
export const PlayerMenuFrame = undefined;
export const requestPlayerFocus = async (_target: string, _scope?: string): Promise<'granted' | 'declined'> => 'granted';
export const onPlayerPressFact = (_listener: (fact: PlayerPressFact) => void): (() => void) => () => {};
export const playerPressClaims = undefined;

/** A browser's picture-in-picture keeps the page in the foreground: nothing to report. */
export const pictureInPicture = (): boolean => false;

export const deviceProfile = (): Record<string, unknown> | null => null;

export const traceRemote = (): void => {};
export const remoteTraceClock = (): number | undefined => undefined;

export const sampleUIFrames = async (_enabled: boolean): Promise<Record<string, number> | undefined> => undefined;

/** The browser's view of the network (the Network Information API, where the browser has it). */
interface NetworkInformation extends EventTarget { type?: string; saveData?: boolean }
const connection = (): NetworkInformation | undefined =>
  typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: NetworkInformation }).connection;

/** Mobile data, or the viewer asked the browser to save data; unmetered where the browser does not say. */
export const networkMetered = (): boolean => {
  const network = connection();
  return !!network && (network.type === 'cellular' || network.saveData === true);
};

export function onNetwork(listener: (metered: boolean, connected?: boolean) => void): () => void {
  const network = connection();
  const changed = () => listener(networkMetered());
  network?.addEventListener?.('change', changed);
  changed();
  return () => network?.removeEventListener?.('change', changed);
}
