import type { PlaybackState, VelaState } from '@vela/core';

const watchFields = [
  'phase', 'playActionId', 'audioShaping', 'serverAudioShaping', 'target', 'plan', 'sessionId',
  'timeshiftRecovery', 'error', 'errorCode', 'errorClass', 'retryAfterSeconds', 'versions', 'reconnectingPicture',
] as const satisfies readonly (keyof PlaybackState)[];

type WatchPlaybackState = Pick<PlaybackState, typeof watchFields[number]>;

export function watchPlaybackSnapshot(): (state: VelaState) => WatchPlaybackState {
  let previous: WatchPlaybackState | undefined;
  return ({ playback }) => {
    // Watch already paces its own engine snapshots. A live status tick in core must
    // not bypass that pacing by invalidating the player route.
    if (previous) {
      const selected = previous;
      if (watchFields.every(key => Object.is(playback[key], selected[key]))) return selected;
    }
    return previous = playback;
  };
}
