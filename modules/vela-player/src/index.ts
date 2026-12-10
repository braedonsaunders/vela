// @vela/player: VelaPlayerView and VelaPlayer behind the player view contract (packages/player-api).
// VelaPlayerView.tsx is the native implementation (Aether on Apple, Media3 on Android);
// VelaPlayerView.web.tsx is the web one. Both export the same shape.
export { VelaPlayer, VelaPlayerView, claimPlayPause, liveScrubSeek, playDiscSound, deviceProfile, networkMetered, onNetwork, onVideoBeneathPage, pictureInPicture, sampleUIFrames } from './VelaPlayerView';
export { reportsPlayerFocus, onPlayerFocus, reportsPlayerFocusMoves, onPlayerFocusMove } from './VelaPlayerView';
export type { MediaAccess, VelaPlayerViewProps } from './VelaPlayerView';
export { canEmbed, canLaunchPluginApp, canListenForCompanions, VelaEmbedView } from './embed';
export type { VelaEmbedViewProps } from './embed';
export { velaDownloads } from './downloads';
export type { VelaDownloadsPort } from './downloads';
