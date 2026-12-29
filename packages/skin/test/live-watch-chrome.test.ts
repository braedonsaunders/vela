import { expect, test } from 'bun:test';
import { guideClockSnapshot, type GuideChannel, type GuideModel } from '@vela/core';
import type { Snapshot } from '@vela/player-api';
import { liveBehind, liveNeedsAttention, liveNotices, liveWaiting } from '../src/widgets/guide/live-notices';
import { holdsChrome } from '../src/widgets/player/hold';
import { watchGuideSnapshot } from '../src/widgets/player/target';

type Live = NonNullable<Snapshot['live']>;
const healthy: Live = {
  edgeSeconds: 120, windowStartSeconds: 60, driftSeconds: 0, edgeSource: 'playlist',
  reconnecting: false, delivery: 'available', canCatchUp: false,
};

test('Watch receives lineup changes and its own channel listings or clock changes', () => {
  const channel = { id: 'shown', name: 'Shown', programmes: [] } as unknown as GuideChannel;
  const other = { id: 'other', name: 'Other', programmes: [] } as unknown as GuideChannel;
  let guide: GuideModel | null = { channels: [channel, other], tuneOrder: ['shown', 'other'], startsAt: 0 } as GuideModel;
  let watchZap = '';
  const read = watchGuideSnapshot(channel.id, () => ({ guide, watchZap }));
  const first = read();
  expect(first.guide).toBe(guide);
  guide = { ...guide, channels: [channel, { ...other, name: 'Updated' }] };
  expect(read()).toBe(first);
  guide = { ...guide, channels: [channel], tuneOrder: ['shown'] };
  expect(read().guide).toBe(guide);
  watchZap = 'shown';
  expect(read()).toEqual({ guide, dialled: true });
  const dialling = read();
  watchZap = 'other';
  expect(read()).toBe(dialling);
  watchZap = '';
  guide = { ...guide, channels: [{ ...channel, name: 'Updated' }, other] };
  expect(read()).toEqual({ guide, dialled: false });
  guide = guideClockSnapshot(guide, 60_000, { landing: 1, nowLabel: '00:01', nowMinute: 1 });
  expect(read().guide).toBe(guide);
  guide = null;
  expect(read()).toEqual({ guide: null, dialled: false });
});

test('a healthy channel at its usual distance from the edge asks for nothing', () => {
  expect(liveNotices(null)).toEqual([]);
  expect(liveNeedsAttention(null)).toBe(false);
  expect(liveNeedsAttention(healthy)).toBe(false);
  // Raw edge distance without the engine's say-so that playback can catch up is not a lag.
  expect(liveNeedsAttention({ ...healthy, driftSeconds: 18 })).toBe(false);
  expect(liveBehind({ ...healthy, driftSeconds: 18 })).toBe(0);
  expect(liveBehind({ ...healthy, driftSeconds: null, canCatchUp: true })).toBe(0);
  expect(liveBehind({ ...healthy, driftSeconds: Number.NaN, canCatchUp: true })).toBe(0);
});

test('reconnecting, a delivery gap and a real lag are each told, most pressing first', () => {
  expect(liveNotices({ ...healthy, reconnecting: true })).toHaveLength(1);
  for (const delivery of ['upstream-gap', 'segment-delayed', 'waiting-for-publication'] as const)
    expect(liveNeedsAttention({ ...healthy, delivery })).toBe(true);
  const behind = { ...healthy, driftSeconds: 14.4, canCatchUp: true };
  expect(liveBehind(behind)).toBe(14);
  const all = liveNotices({ ...behind, reconnecting: true, delivery: 'segment-delayed' });
  expect(all).toHaveLength(3);
  expect(all[2]).toContain('14');
});

test('the chrome rests on a playing channel whatever its delivery says, and a stall does not hold it', () => {
  const resting = { state: 'playing', started: true, panelOpen: false, active: false, failed: false } as const;
  expect(holdsChrome(resting)).toBe(false);
  for (const state of ['buffering', 'recovering', 'loading', 'idle'] as const) expect(holdsChrome({ ...resting, state })).toBe(false);
  for (const state of ['paused', 'ended', 'failed'] as const) expect(holdsChrome({ ...resting, state })).toBe(true);
  expect(holdsChrome({ ...resting, active: true })).toBe(true);
  expect(holdsChrome({ ...resting, failed: true })).toBe(true);
});

test('an open player panel holds the controls during playback and stalls', () => {
  const playing = { state: 'playing', started: true, panelOpen: true, active: false, failed: false } as const;
  expect(holdsChrome(playing)).toBe(true);
  expect(holdsChrome({ ...playing, state: 'buffering' })).toBe(true);
  expect(holdsChrome({ ...playing, panelOpen: false })).toBe(false);
});

test('a session that has yet to play keeps the chrome up until it does', () => {
  const starting = { started: false, panelOpen: false, active: false, failed: false };
  for (const state of ['idle', 'loading', 'buffering', 'recovering'] as const) expect(holdsChrome({ ...starting, state })).toBe(true);
  expect(holdsChrome({ ...starting, state: 'playing' })).toBe(false);
});

test('an intentional jump to live suppresses the reconnect notice during the jump', () => {
  const buffering = { ...healthy, reconnecting: true };
  expect(liveNotices(buffering, true)).toEqual([]);
  expect(liveNotices(buffering)).toEqual(['Reconnecting to the live stream…']);
});

test('a resumed decoded picture clears the reconnect notice without hiding delivery notices', () => {
  const retrying = { ...healthy, reconnecting: true, delivery: 'segment-delayed' } as const;
  const reconnecting = 'Reconnecting to the live stream…';
  const picture = { state: 'playing', videoPresented: true, waiting: false, seekTarget: null } as const;
  expect(liveNotices(retrying, false, picture)).toEqual(liveNotices({ ...retrying, reconnecting: false }));
  expect(liveNotices(retrying, false, { ...picture, waiting: true })).toContain(reconnecting);
  expect(liveNotices(retrying, false, { ...picture, videoPresented: false })).toContain(reconnecting);
  expect(liveNotices(retrying, false, { ...picture, seekTarget: 90 })).toContain(reconnecting);
  expect(liveNotices(retrying, false, { ...picture, state: 'recovering' })).toContain(reconnecting);
});

test('a short wait is loading; only a long one is told as a reconnect', () => {
  const waiting = { state: 'buffering', videoPresented: true, waiting: true, seekTarget: null } as const;
  expect(liveNotices(healthy, false, waiting)).toEqual([]);
  expect(liveNotices(healthy, false, waiting, true)).toEqual(['Reconnecting to the live stream…']);
  expect(liveWaiting(waiting)).toBe(true);
  // A start has shown no picture yet, and a seek or pause waits by choice.
  expect(liveWaiting({ ...waiting, videoPresented: false })).toBe(false);
  expect(liveWaiting({ ...waiting, seekTarget: 90 })).toBe(false);
  expect(liveWaiting({ ...waiting, state: 'paused' })).toBe(false);
  expect(liveWaiting({ ...waiting, state: 'playing' })).toBe(false);
  expect(liveWaiting(null)).toBe(false);
});
