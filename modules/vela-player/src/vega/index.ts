import type { PlayerCapabilities, VelaPlayerModule, VelaPlayerViewProps } from '@vela/player-api';
import type { VelaEmbedViewProps } from '../embed/types';
import type { PlayerFocusMove, PlayerPressFact } from '../VelaPlayerView';
import { setBrokerOrigin, setMediaAccess } from './media-access';
export { VelaPlayerView } from './view';
export type { MediaAccess, VelaPlayerViewProps } from '@vela/player-api';

const capabilities: PlayerCapabilities = {
  containers: ['mp4'], videoCodecs: ['h264'], audioCodecs: ['aac'], subtitleFormats: [],
  hls: false, mse: true, hdr: [], maxWidth: 1920, maxHeight: 1080,
};

export const VelaPlayer: VelaPlayerModule & { setBrokerOrigin(origin: string): void } = {
  setBrokerOrigin,
  setMediaAccess,
  capabilities: async () => ({ ...capabilities, features: { adaptiveHLS: true } }),
  audioCapabilities: async () => ({ ...capabilities, audioCodecs: [] }),
};

export const canEmbed = () => false;
export const canLaunchPluginApp = () => false;
export const VelaEmbedView = (_props: VelaEmbedViewProps) => null;
export const velaDownloads = undefined;
export const liveScrubSeek = (_props: VelaPlayerViewProps) => false;
export const sessionHandoffSupported = () => false;
export const pictureInPicture = () => false;
// This spike package targets the lab 4K Select. Vega's device status reports 975 MiB.
export const deviceProfile = () => ({ totalMemoryMiB: 975, is64Bit: false });
export const sampleUIFrames = async (_enabled: boolean) => undefined;
export const traceRemote = (): void => {};
export const remoteTraceClock = (): number | undefined => undefined;
export const claimPlayPause = (_listener: () => void) => () => {};
export const reportsPlayerPressFocus = (): boolean => false;
export const reportsPlayerFocusMoves = (): boolean => false;
export const onPlayerFocusMove = (_listener: (move: PlayerFocusMove) => void): (() => void) => () => {};
export const PlayerPressScope = undefined;
export const PlayerMenuFrame = undefined;
export const playerPressClaims = undefined;
export const requestPlayerFocus = async (_target: string, _scope?: string): Promise<'granted' | 'declined'> => 'granted';
export const onPlayerPressFact = (_listener: (fact: PlayerPressFact) => void): (() => void) => () => {};
export const onNetwork = (listener: (metered: boolean, connected?: boolean) => void) => {
  listener(false);
  return () => {};
};

export const onVideoBeneathPage = (_listener: (on: boolean) => void) => () => {};
export const playDiscSound = (_url: string, _options?: { loop?: boolean }) => () => {};
