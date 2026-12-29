import type { HostContext } from './state';

function nativeCaptions(context: HostContext) {
  if (context.media.backend !== 'native-hls' || context.media.runtime) return [];
  const tracks = Array.from(context.surface.video.textTracks ?? []);
  const entries = (kind: 'captions' | 'subtitles', prefix: string, codec: string) =>
    tracks.filter(track => track.kind === kind && track !== context.tracks.nativeTrack?.track)
      .map((track, index) => ({
        track,
        fact: { id: `${prefix}-${index}`, label: track.label, language: track.language, codec },
      }));
  return [
    ...entries('captions', 'native-hls-cc', 'closed-captions'),
    ...entries('subtitles', 'native-hls-text', 'webvtt'),
  ];
}

export function captionChoices(context: HostContext) {
  return [
    ...nativeCaptions(context).map(({ track, fact }) => ({ fact, showing: track.mode === 'showing' })),
    ...(context.media.encodedCaptions?.tracks ?? []),
  ];
}

export function applyNativeCaptions(context: HostContext): boolean {
  let selected = context.media.encodedCaptions?.select(context.tracks.subtitle) ?? false;
  for (const { track, fact } of nativeCaptions(context)) {
    const show = context.tracks.subtitle === fact.id;
    const mode = show ? 'showing' : 'disabled';
    if (track.mode !== mode) track.mode = mode;
    selected ||= show;
  }
  return selected;
}
