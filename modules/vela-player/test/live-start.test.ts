import { expect, test } from 'bun:test';
import { liveStart } from '../src/live-start';

const warmTune = {
  channelId: 'shift-10',
  live: { mode: 'adaptive', windowStartSeconds: 114, liveEdgeSeconds: 138 },
  positionSeconds: 138,
  seekGeneration: 1,
} satisfies Parameters<typeof liveStart>[0];

test('a warm adaptive tune starts inside the current playlist even with a nonzero broadcast position', () => {
  expect(liveStart({ ...warmTune, positionSeconds: 137 })).toBe('initial');
  expect(liveStart({ ...warmTune, live: undefined, positionSeconds: 0, seekGeneration: 0 })).toBe('initial');
});

test('an explicit seek, start over and on-demand resume keep their requested position', () => {
  expect(liveStart({ ...warmTune, seekGeneration: 2, positionSeconds: 123 })).toBeUndefined();
  expect(liveStart({ ...warmTune, live: { ...warmTune.live, mode: 'startOver' }, positionSeconds: 0 })).toBeUndefined();
  expect(liveStart({ seekGeneration: 0, positionSeconds: 138 })).toBeUndefined();
});

test('a low-delay plan at the live edge joins the playlist default after a seek', () => {
  const lowDelay = { ...warmTune, live: { ...warmTune.live, mode: 'low-delay' as const }, seekGeneration: 2 };
  expect(liveStart(lowDelay)).toBe('edge');
  expect(liveStart({ ...lowDelay, positionSeconds: 123 })).toBeUndefined();
});

test('an adaptive Go Live plan still joins the playlist after rewind, recovery or remount', () => {
  expect(liveStart({ ...warmTune, seekGeneration: 2 })).toBe('edge');
  expect(liveStart({ ...warmTune, seekGeneration: 3 })).toBe('edge');
  expect(liveStart({ ...warmTune, seekGeneration: 2, positionSeconds: 140 })).toBe('edge');
});

test('Start over then Go Live can rejoin the playlist even in a session that already started', () => {
  const archive = { ...warmTune, positionSeconds: 0, live: { ...warmTune.live, mode: 'startOver' as const } };
  expect(liveStart(archive)).toBeUndefined();
  expect(liveStart({
    ...archive, positionSeconds: 138, seekGeneration: 2,
    live: { ...archive.live, mode: 'low-delay' },
  })).toBe('edge');
});


test('an explicit seek to zero needs a known edge', () => {
  expect(liveStart({ ...warmTune, seekGeneration: 2, positionSeconds: 0 })).toBeUndefined();
  expect(liveStart({
    ...warmTune, seekGeneration: 2, positionSeconds: Infinity,
    live: { ...warmTune.live, liveEdgeSeconds: Infinity },
  })).toBe('edge');
  expect(liveStart({ ...warmTune, seekGeneration: 2, positionSeconds: 123, live: { mode: 'adaptive' } })).toBe('edge');
});

test('a remounted rewound recovery keeps its wall-clock target even at generation one', () => {
  expect(liveStart({ ...warmTune, positionSeconds: 123, timeshiftRecoveryAtMs: 1000 })).toBeUndefined();
});

test('an observed two-minute delay survives a quality change and a same-source reload', () => {
  const paused = { ...warmTune, sourceGeneration: 1, positionSeconds: 120,
    live: { ...warmTune.live, liveEdgeSeconds: 240 } };
  expect(liveStart(paused)).toBe('initial');
  expect(liveStart({ ...paused, sourceGeneration: 2 })).toBeUndefined();
  expect(liveStart(paused, false)).toBeUndefined();
  expect(liveStart({ ...paused, positionSeconds: 240 }, false)).toBe('edge');
});
