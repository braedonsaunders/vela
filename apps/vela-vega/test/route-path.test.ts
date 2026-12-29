import { describe, expect, test } from 'bun:test';
import { sectionBack } from '../../vela/src/section-route';
import { coveredByPlayback } from '../../vela/src/covered-by-playback';
import { formatVegaPathname, isSectionScreen, resolveVegaHref, retainsVegaRoute, routeVisibility, sectionNavigationState, vegaRoutes, vegaRouteSegments } from '../src/route-path';

test('Vega reports active route templates so the shared playback boundary can cover and restore sections', () => {
  expect(vegaRouteSegments('/sign-in')).toEqual(['(auth)', 'sign-in']);
  expect(vegaRouteSegments('/')).toEqual(['(sections)']);
  expect(vegaRouteSegments('/library/[id]')).toEqual(['(sections)', 'library', '[id]']);
  const watch = vegaRouteSegments(resolveVegaHref('/watch/movie%3A123?positionSeconds=20').name);
  expect(watch).toEqual(['watch', '[id]']);
  expect(coveredByPlayback('(sections)', watch)).toBe(true);
  expect(coveredByPlayback('(sections)', vegaRouteSegments('/title/[id]'))).toBe(false);
  expect(coveredByPlayback('(sections)', vegaRouteSegments('/'))).toBe(false);
});

describe('resolveVegaHref & formatVegaPathname', () => {
  test('decodes colon-bearing title IDs and formats pathname like Expo Router', () => {
    const resolved = resolveVegaHref('/title/movie%3A123?kind=movie');
    expect(resolved.name).toBe('/title/[id]');
    expect(resolved.params).toEqual({ id: 'movie:123', kind: 'movie' });
    expect(formatVegaPathname(resolved.name, resolved.params)).toBe('/title/movie:123');
  });

  test('resolves Live TV and plugin screen section routes', () => {
    expect(resolveVegaHref('/live')).toEqual({ name: '/live', params: {} });
    expect(resolveVegaHref('/screen/sports')).toEqual({ name: '/screen/[id]', params: { id: 'sports' } });
    expect(formatVegaPathname('/screen/[id]', { id: 'sports' })).toBe('/screen/sports');
  });

  test('offers Settings from the profile menu', () => {
    expect(vegaRoutes).toContain('/settings');
  });
});

describe('routeVisibility', () => {
  test('keeps underlying section mounted as underlay behind transparent title/person overlays', () => {
    const stack = [{ name: '/' }, { name: '/title/[id]' }];
    expect(routeVisibility(stack, 1, 1)).toBe('active');
    expect(routeVisibility(stack, 1, 0)).toBe('underlay');
  });

  test('hides underlying routes behind opaque routes like /watch/[id] and /search', () => {
    const stack = [{ name: '/' }, { name: '/title/[id]' }, { name: '/watch/[id]' }];
    expect(routeVisibility(stack, 2, 2)).toBe('active');
    expect(routeVisibility(stack, 2, 1)).toBe('hidden');
    expect(routeVisibility(stack, 2, 0)).toBe('hidden');
  });
});

test('Vega retains its live guide under playback and releases older guides after switching sections', () => {
  const guide = { name: '/live' };
  const watch = { name: '/watch/[id]' };
  const home = { name: '/' };
  const title = { name: '/title/[id]' };
  expect(retainsVegaRoute([guide, watch], 1, 0)).toBe(true);
  expect(retainsVegaRoute([guide, title], 1, 0)).toBe(true);
  expect(retainsVegaRoute([guide, home], 1, 0)).toBe(false);
  expect(retainsVegaRoute([guide, home, watch], 2, 0)).toBe(false);
  expect(retainsVegaRoute([guide, home, guide], 2, 0)).toBe(false);
  expect(retainsVegaRoute([guide, home, guide], 2, 2)).toBe(true);
});

test('resolves the shared Calendar and disc routes', () => {
  expect(resolveVegaHref('/calendar').name).toBe('/calendar');
  expect(resolveVegaHref('/disc/item%3A42?versionId=disc')).toEqual({
    name: '/disc/[id]',
    params: { id: 'item:42', versionId: 'disc' },
  });
});

test('Vega exposes section history for Music Home and its pushed album', () => {
  const home = { key: 'home', name: '/' };
  const music = { key: 'music', name: '/library/[id]', params: { id: 'music' } };
  const album = { key: 'album', name: '/library/[id]', params: { id: 'music', m: 'album:1' } };
  const stack = { key: 'root', routes: [home, music, album] };

  const albumState = sectionNavigationState(stack, album);
  expect(albumState.key).toBe('root');
  expect(sectionBack(albumState.routes, albumState.index)).toBe('back');

  const musicState = sectionNavigationState(stack, music);
  expect(musicState.routes[musicState.index]?.key).toBe('music');
  expect(sectionBack(musicState.routes, musicState.index)).toBe('home');

  const linkedMusic = sectionNavigationState({ key: 'root', routes: [music] }, music);
  expect(sectionBack(linkedMusic.routes, linkedMusic.index)).toBe('home');
});

test('only section screens supply their own content layer', () => {
  expect(vegaRoutes.filter(isSectionScreen)).toEqual(['/', '/library/[id]', '/calendar', '/live', '/screen/[id]']);
});
