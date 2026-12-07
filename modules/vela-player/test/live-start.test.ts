import { expect, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/player-api';
import { usesDefaultLiveStart } from '../src/live-start';

const warmTune = {
  channelId: 'shift-10',
  live: { mode: 'adaptive', windowStartSeconds: 114, liveEdgeSeconds: 138 },
  positionSeconds: 138,
  seekGeneration: 1,
} satisfies Parameters<typeof usesDefaultLiveStart>[0];

test('a warm adaptive tune starts inside the current playlist even with a nonzero broadcast position', () => {
  expect(usesDefaultLiveStart(warmTune)).toBe(true);
  expect(usesDefaultLiveStart({ ...warmTune, live: undefined, positionSeconds: 0, seekGeneration: 0 })).toBe(true);
});

test('an explicit seek, start over and on-demand resume keep their requested position', () => {
  expect(usesDefaultLiveStart({ ...warmTune, seekGeneration: 2, positionSeconds: 123 })).toBe(false);
  expect(usesDefaultLiveStart({ ...warmTune, live: { ...warmTune.live, mode: 'startOver' }, positionSeconds: 0 })).toBe(false);
  expect(usesDefaultLiveStart({ seekGeneration: 0, positionSeconds: 138 })).toBe(false);
});

test('a low-delay plan at the live edge joins the playlist default after a seek', () => {
  const livePolicy = { latencyProfile: 'low', targetLatencySeconds: 2 } as PlaybackPlan['livePolicy'];
  const lowDelay = { ...warmTune, live: { ...warmTune.live, mode: 'low-delay' as const }, livePolicy, seekGeneration: 2 };
  expect(usesDefaultLiveStart(lowDelay)).toBe(true);
  expect(usesDefaultLiveStart({ ...lowDelay, positionSeconds: 123 })).toBe(false);
});
