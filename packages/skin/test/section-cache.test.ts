import { expect, test } from 'bun:test';
import { LIVE_GUIDE_SECTION, recentSectionLimit, trimSectionCache } from '../../../apps/vela/src/section-cache';

test('the same memory budget applies to any host', () => {
  expect(recentSectionLimit({})).toBe(3);
  expect(recentSectionLimit({ totalMemoryMiB: 0, lowRam: false })).toBe(3);
  expect(recentSectionLimit({ lowRam: true })).toBe(0);
  expect(recentSectionLimit({ totalMemoryMiB: 3072, lowRam: false })).toBe(0);
  expect(recentSectionLimit({ totalMemoryMiB: 8192, lowRam: true })).toBe(0);
  expect(recentSectionLimit({ totalMemoryMiB: 4096 })).toBe(1);
});

test('unknown memory retains three recent scenes once the outgoing scene can be evicted', () => {
  const cache = new Map(['home:home', 'movies', 'shows', 'calendar', 'live', 'sports'].map(key => [key, {}]));
  const limit = recentSectionLimit({});
  trimSectionCache(cache, 'sports', 'live', limit);
  expect([...cache.keys()]).toEqual(['home:home', 'movies', 'shows', 'calendar', 'live', 'sports']);
  trimSectionCache(cache, 'sports', undefined, limit);
  expect([...cache.keys()]).toEqual(['home:home', 'shows', 'calendar', 'live', 'sports']);
});

test('a tight budget keeps Home and both transition participants until the slide ends', () => {
  const home = {};
  const cache = new Map([['home:home', home], ['movies', {}], ['shows', {}], ['live', {}]]);
  trimSectionCache(cache, 'live', 'shows', 0);
  expect([...cache.keys()]).toEqual(['home:home', 'shows', 'live']);
  trimSectionCache(cache, 'live', undefined, 0);
  expect([...cache.keys()]).toEqual(['home:home', 'live']);
  expect(cache.get('home:home')).toBe(home);
});

test('a revisit promotes an existing scene and only the most recent extra scene survives', () => {
  const movies = {};
  const cache = new Map([['home:home', {}], ['movies', movies], ['shows', {}], ['live', {}]]);
  trimSectionCache(cache, 'movies', 'live', 1);
  expect([...cache.keys()]).toEqual(['home:home', 'shows', 'live', 'movies']);
  trimSectionCache(cache, 'movies', undefined, 1);
  expect([...cache.keys()]).toEqual(['home:home', 'live', 'movies']);
  expect(cache.get('movies')).toBe(movies);
});

test('a retained guide survives tab returns even with no recent scene budget', () => {
  const guide = {};
  const cache = new Map([[LIVE_GUIDE_SECTION, guide], ['home:home', {}], ['movies', {}]]);
  for (let visit = 0; visit < 10; visit++) {
    trimSectionCache(cache, 'home:home', undefined, 0);
    expect(cache.get(LIVE_GUIDE_SECTION)).toBe(guide);
    trimSectionCache(cache, LIVE_GUIDE_SECTION, undefined, 0);
  }
  expect(cache.size).toBe(2);
});
