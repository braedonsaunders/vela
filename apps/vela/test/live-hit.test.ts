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
