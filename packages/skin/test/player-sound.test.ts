import { expect, test } from 'bun:test';
import type { Command } from '@vela/player-api';
import { present } from '../src/widgets/player/present';
import { playbackSound, reportedPlaybackSound, watchViewControls } from '../src/widgets/player/sound';

const handoffs: { label: string; command: Command; session: string }[] = [
  { label: 'Start over', command: { id: 1, type: 'play' }, session: 'archive' },
  { label: 'Go live', command: { id: 1, type: 'catchUp' }, session: 'edge' },
  { label: 'recovery', command: { id: 1, type: 'seek', seconds: 75 }, session: 'recovered' },
  { label: 'retune', command: { id: 1, type: 'pause' }, session: 'other-channel' },
  { label: 'version switch', command: { id: 1, type: 'audio', trackId: 'old-track' }, session: 'other-version' },
  { label: 'quality switch', command: { id: 1, type: 'quality', renditionId: 'path:720' }, session: 'quality-session' },
  { label: 'episode autoplay', command: { id: 1, type: 'play' }, session: 'next-episode' },
];

for (const { label, command, session } of handoffs) {
  test(`watch sound survives ${label} independently of the retired player's command`, () => {
    const muted = playbackSound(undefined, { type: 'mute', muted: true }, false);
    const sound = playbackSound(muted, { type: 'volume', value: 0.35 }, true);
    for (const id of ['', session]) {
      expect(watchViewControls(sound, { command, on: 'retired' }, id))
        .toEqual({ command: undefined, sound: { muted: true, volume: 0.35 } });
    }
    expect(present(null, null, sound)).toMatchObject({ muted: true, volume: 0.35 });
    expect(playbackSound(sound, { type: 'mute', muted: false }, true)).toEqual({ muted: false, volume: 0.35 });
  });
}

test('an already-muted player carries its reported sound into Starting before the viewer sends a command', () => {
  const sound = reportedPlaybackSound(undefined, { muted: true, volume: 0.35 });
  expect(present(null, null, sound)).toMatchObject({ muted: true, volume: 0.35 });
  expect(reportedPlaybackSound({ muted: false }, { muted: true, volume: 0.35 })).toEqual({ muted: false, volume: 0.35 });
});
