// @vela/player: VelaPlayerView and VelaPlayer behind the player view contract (packages/player-api).
// VelaPlayerView.tsx is the native implementation (Aether on Apple, Media3 on Android);
// VelaPlayerView.web.tsx is the web one. Both export the same shape.
export { VelaPlayer, VelaPlayerView, claimPlayPause, liveScrubSeek, playDiscSound, deviceProfile, networkMetered, onNetwork, onVideoBeneathPage, pictureInPicture, sampleUIFrames, sessionHandoffSupported } from './VelaPlayerView';
export { reportsPlayerPressFocus, reportsPlayerFocusMoves, onPlayerFocusMove, onPlayerPressFact, playerPressClaims, requestPlayerFocus, PlayerPressScope, PlayerMenuFrame, remoteTraceClock, traceRemote } from './VelaPlayerView';
export type { MediaAccess, PlayerPressFact, VelaPlayerViewProps } from './VelaPlayerView';
export { canEmbed, canLaunchPluginApp, canListenForCompanions, VelaEmbedView } from './embed';
export type { VelaEmbedViewProps } from './embed';
export { velaDownloads } from './downloads';
export type { VelaDownloadsPort } from './downloads';
