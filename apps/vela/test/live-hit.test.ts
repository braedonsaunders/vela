import { expect, test } from 'bun:test';
import { liveHitTarget } from '../src/browse/live-hit';

const startISO = '2026-12-08T18:00:00Z';
const startMs = Date.parse(startISO);
const endMs = startMs + 60 * 60 * 1000;
const programmes = [{ id: 'news', channelId: 'channel-11', startISO, startMs, endMs }];

test('channel hits and currently airing programme hits open the same live stream', () => {
  const watch = { pathname: '/watch/[id]' as const, params: { id: 'channel-11', kind: 'channel' } };
  expect(liveHitTarget('channel|channel-11', [], startMs)).toEqual(watch);
  expect(liveHitTarget('programme|news', programmes, startMs)).toEqual(watch);
});

test('upcoming programme hits keep their guide channel and start time', () => {
  expect(liveHitTarget('programme|news', programmes, startMs - 1)).toEqual({
    pathname: '/live', params: { ch: 'channel-11', prog: 'news', at: startISO },
  });
  expect(liveHitTarget('programme|news', programmes, startMs - 7 * 86400000)).toBeUndefined();
  expect(liveHitTarget('programme|missing', programmes, startMs)).toBeUndefined();
  expect(liveHitTarget('channel|', programmes, startMs)).toBeUndefined();
});

test('a still-running overnight hit opens the guide at its airing time today', () => {
  const start = new Date(2026, 11, 7, 23, 46);
  const end = new Date(2026, 11, 8, 0, 16);
  const now = new Date(2026, 11, 8, 0, 5);
  const overnight = [{ ...programmes[0]!, startISO: start.toISOString(), startMs: +start, endMs: +end }];
  expect(liveHitTarget('programme|news', overnight, +now)).toEqual({
    pathname: '/live', params: { ch: 'channel-11', prog: 'news', at: now.toISOString() },
  });
});
