import { expect, test } from 'bun:test';
import type { PlaybackState, VelaState } from '@vela/core';
import { initialPlayback } from '../../core/src/store/playback';
import { watchPlaybackSnapshot } from '../src/widgets/player/watch-playback-state';

test('Watch keeps the same store snapshot as the live drift clock advances', () => {
  const select = watchPlaybackSnapshot();
  const state = (playback: PlaybackState) => ({ playback }) as VelaState;
  const playback: PlaybackState = {
    ...initialPlayback,
    phase: 'playing',
    sessionId: 'live',
    target: { kind: 'channel', id: 'channel' },
    live: { sessionId: 'live', reconnecting: false, delivery: 'available', drift: 3, driftLabel: '3', canCatchUp: true },
  };
  const first = select(state(playback));
  const clockTick = { ...playback, live: { ...playback.live!, drift: 4, driftLabel: '4' } };
  expect(select(state(clockTick))).toBe(first);
  const failure: PlaybackState = { ...clockTick, phase: 'failed', error: 'Stream ended' };
  expect(select(state(failure))).toBe(failure);
  const retuned: PlaybackState = { ...playback, sessionId: 'other', target: { kind: 'channel', id: 'other' } };
  expect(select(state(retuned))).toBe(retuned);
});
