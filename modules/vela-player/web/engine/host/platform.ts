import { fullscreenHost, type PlaybackPlan, type PlaybackSession } from '@vela/player-api';
import type { HostContext, NativeAudioTrack } from './state';

export const defaultPlaybackSound = { muted: false, volume: 1 };

export function usesSavedPlaybackSound(plan?: PlaybackPlan, session?: PlaybackSession): boolean {
  return !(plan?.channelId || plan?.live || plan?.catchUp || plan?.liveItemId || session?.live || session?.startOver);
}

export function readSavedPlaybackSound(): { muted: boolean; volume: number } {
  try {
    const saved = localStorage.getItem('vela.player.volume');
    const volume = saved !== null && Number.isFinite(Number(saved)) ? Math.max(0, Math.min(1, Number(saved))) : defaultPlaybackSound.volume;
    return { muted: localStorage.getItem('vela.player.muted') === 'true', volume };
  } catch {
    return defaultPlaybackSound;
  }
}

export function saveVolume(context: HostContext) {
  if (context.surface.ambient || context.surface.shared || !context.surface.persistSound) return;
  try {
    localStorage.setItem('vela.player.volume', String(context.surface.video.volume));
    localStorage.setItem('vela.player.muted', String(context.surface.video.muted));
  } catch {}
}
export function nativeAudio(context: HostContext, id: string): NativeAudioTrack | undefined {
  const tracks = Array.from(context.surface.video.audioTracks ?? []);
  const byId = tracks.find((t) => t.id === id);
  if (byId) return byId;
  const preference = context.session.current?.audioTracks.find((t) => t.id === id);
  if (!preference?.language) return undefined;
  const language = (value: string) => {
    try {
      return Intl.getCanonicalLocales(value)[0]?.split('-')[0] ?? '';
    } catch {
      return '';
    }
  };
  const wanted = language(preference.language);
  const matches = wanted ? tracks.filter((t) => language(t.language) === wanted) : [];
  // A language proves identity only when exactly one native track matches.
  return matches.length === 1 ? matches[0] : undefined;
}
export function applyNativeAudio(context: HostContext) {
  const selected = context.tracks.audio ? nativeAudio(context, context.tracks.audio) : undefined;
  if (!selected) return false;
  for (const track of Array.from(context.surface.video.audioTracks ?? [])) track.enabled = track === selected;
  return true;
}
type PipApi = Pick<HostContext['surface']['video'],
  'requestPictureInPicture' | 'webkitSetPresentationMode' | 'webkitSupportsPresentationMode'>;

export function pipHostSupport(video: PipApi, standardEnabled: boolean): boolean {
  // WebKit's mode query depends on the loaded media. The APIs themselves establish host support.
  return (standardEnabled && !!video.requestPictureInPicture) ||
    (!!video.webkitSetPresentationMode && !!video.webkitSupportsPresentationMode);
}

export function pipCapabilities(
  video: HostContext['surface']['video'],
  ended: boolean,
  standardEnabled: boolean,
) {
  const pip = pipHostSupport(video, standardEnabled);
  const pipReady = pip && !video.disablePictureInPicture && !ended && video.readyState >= 2 && video.videoWidth > 0 &&
    ((standardEnabled && !!video.requestPictureInPicture) ||
      video.webkitSupportsPresentationMode?.('picture-in-picture') === true);
  return { pip, pipReady };
}
export function fullscreenAvailable(context: HostContext) {
  return !!fullscreenHost(context.surface.fullscreenContainer) ||
    (context.media.backend !== 'webgpu' && !!context.surface.video.webkitEnterFullscreen &&
      context.surface.video.webkitSupportsFullscreen !== false);
}
