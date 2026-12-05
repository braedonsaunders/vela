import { describe, expect, test } from 'bun:test';
import { formatVegaPathname, resolveVegaHref, routeVisibility, vegaRoutes } from '../src/route-path';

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

test('resolves the shared Calendar and disc routes', () => {
  expect(resolveVegaHref('/calendar').name).toBe('/calendar');
  expect(resolveVegaHref('/disc/item%3A42?versionId=disc')).toEqual({
    name: '/disc/[id]',
    params: { id: 'item:42', versionId: 'disc' },
  });
});
