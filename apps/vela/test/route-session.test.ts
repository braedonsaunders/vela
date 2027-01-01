import { expect, test } from 'bun:test';
import type { NavigationState } from 'expo-router';
import { focusedRouteKey, homeReset, shouldResetRoute } from '../src/route-session';
import { routeOwner, scopedReturnTo } from '../src/return-to';

const alice = { serverId: 'ether', accountId: 'alice', viewerId: 'shared-profile' };
const href = '/library/movies?view=all';

test('a viewer change resets navigation across account and profile switches', () => {
  const previous = routeOwner(alice);
  expect(shouldResetRoute(previous, routeOwner({ ...alice, accountId: 'bob' }), false, 0, 0)).toBe(true);
  expect(shouldResetRoute(previous, routeOwner({ ...alice, viewerId: 'kids' }), false, undefined, 0)).toBe(true);
  expect(shouldResetRoute(previous, '', false, 0, 0)).toBe(false);
  expect(shouldResetRoute(previous, routeOwner(alice), false, 0, 0)).toBe(false);
});

test('route history expires on a viewer visit even after switching back', () => {
  const owner = routeOwner(alice);
  expect(shouldResetRoute(owner, owner, false, 0, 2)).toBe(true);
  expect(shouldResetRoute(owner, owner, false, 2, 2)).toBe(false);
  expect(shouldResetRoute(undefined, owner, false, undefined, 0)).toBe(false);
  expect(shouldResetRoute(owner, owner, true, undefined, 0)).toBe(true);
});

test('restores a suspended route only to the same server, account and profile', () => {
  const owner = routeOwner(alice);
  expect(scopedReturnTo(href, 'ether', owner, alice)).toBe(href);
  expect(scopedReturnTo(href, 'ether', owner, { ...alice, serverId: 'jellyfin' })).toBe('/');
  expect(scopedReturnTo(href, 'ether', owner, { ...alice, accountId: 'bob' })).toBe('/');
  expect(scopedReturnTo(href, 'ether', owner, { ...alice, viewerId: 'kids' })).toBe('/');
});

test('a cold deep link is scoped to the server that prompted sign-in', () => {
  expect(scopedReturnTo('/title/42', 'ether', '', alice)).toBe('/title/42');
  expect(scopedReturnTo('/title/42', 'jellyfin', '', alice)).toBe('/');
  expect(scopedReturnTo('/title/42', undefined, undefined, alice)).toBe('/');
  expect(scopedReturnTo('//elsewhere.example', 'ether', '', alice)).toBe('/');
});

test('Home reset discards the nested library, title and authentication history together', () => {
  const stack = {
    key: 'app', stale: false, index: 2,
    routeNames: ['(sections)', 'title/[id]', '(auth)/sign-in'],
    routes: [
      { key: 'sections', name: '(sections)', state: { routes: [{ key: 'movies', name: 'library/[id]' }] } },
      { key: 'title', name: 'title/[id]', params: { id: 'old-title' } },
      { key: 'signin', name: '(auth)/sign-in' },
      { key: 'prefetched-title', name: 'title/[id]' },
    ],
    routeKeySeq: 6,
  } satisfies NavigationState;
  const root: NavigationState = {
    key: 'root', stale: false, index: 0, routeNames: ['__root'], routeKeySeq: 1,
    routes: [{ key: 'root-screen', name: '__root', state: stack }],
  };
  expect(focusedRouteKey(root)).toBe('signin');
  expect(homeReset(root, 8)).toEqual({
    type: 'RESET', target: 'app',
    payload: { ...stack, index: 0, routeKeySeq: 8, routes: [{ name: '(sections)' }] },
  });
});

test("Home reset opens Home in Vega's flat stack, and nothing in an unknown one", () => {
  const stack: NavigationState = {
    key: 'app', stale: false, index: 1, routeKeySeq: 3, routeNames: ['/', '/sign-in', '/library/[id]'],
    routes: [{ key: 'home', name: '/' }, { key: 'movies', name: '/library/[id]', params: { id: 'old-server' } }],
  };
  expect(homeReset(stack, 5)).toEqual({
    type: 'RESET', target: 'app', payload: { ...stack, index: 0, routeKeySeq: 5, routes: [{ name: '/' }] },
  });
  expect(homeReset({ ...stack, routeNames: ['/sign-in'] }, 5)).toBeUndefined();
});
