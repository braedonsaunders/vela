import { expect, test } from 'bun:test';
import type { PlaybackPlan, Snapshot } from '@vela/player-api';
import { present } from '../src/widgets/player/present';

const identity = { sessionId: 'session', sourceGeneration: 1, seekGeneration: 0 };
const plan: PlaybackPlan = {
  ...identity, revision: 1, titleId: 'film', state: 'ready', positionSeconds: 0, durationSeconds: 180,
  selectedPathId: 'direct', paths: [], audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null,
  chapters: [], fallback: { state: 'unsupported' },
};
const at = (state: Snapshot['state'], seekTarget: number | null = null): Snapshot => ({
  ...identity, state, sourceId: 'direct', strategy: 'direct', video: null, position: 5, seekTarget,
  capabilities: { pip: false, fullscreen: false, audioSwitch: false },
} as Snapshot);
const running = (snapshot: Snapshot | null, heldPaused = false, from: PlaybackPlan | null = plan) =>
  present(from, snapshot, undefined, undefined, false, heldPaused).running;

test('the play button offers Pause while a title loads or buffers, unless the viewer paused it', () => {
  for (const state of ['loading', 'buffering', 'recovering'] as const) {
    expect(running(at(state))).toBe(true);
    expect(running(at(state), true)).toBe(false);
  }
  expect(running(at('playing'))).toBe(true);
  // A step in a title that plays goes on; a step in a paused one stays paused.
  expect(running(at('playing', 30))).toBe(true);
  expect(running(at('paused', 30), true)).toBe(false);
});

test('what stands still offers Play', () => {
  for (const state of ['paused', 'ended', 'failed', 'idle'] as const) expect(running(at(state))).toBe(false);
  expect(running(null, false, null)).toBe(false);
});
