import { expect, test } from 'bun:test';
import { returnToPrevious } from '../src/route-return';

test('each detail Back reveals the existing entry underneath it', () => {
  const history = ['/calendar', '/title/show', '/title/season', '/title/episode'];
  const router = {
    canGoBack: () => history.length > 1,
    back: () => { history.pop(); },
    replace: (href: string) => { history[history.length - 1] = href; },
  };
  for (const entry of ['/title/season', '/title/show', '/calendar']) {
    returnToPrevious(router, () => { throw new Error('An existing origin must not be replaced'); });
    expect(history.at(-1)).toBe(entry);
  }
});

test('a direct detail link uses its landing route when there is no history', () => {
  const calls: string[] = [];
  returnToPrevious({
    canGoBack: () => false,
    back: () => { throw new Error('No previous entry'); },
    replace: (href: string) => calls.push(href),
  }, () => '/library/shows');
  expect(calls).toEqual(['/library/shows']);
});

test('going back from a Sports game restores the existing Sports route and its place', () => {
  const sports = { path: '/screen/sports', params: { league: 'nba', date: '2026-12-29' }, scrollY: 1840 };
  const history = [sports, { path: '/screen/sports/game', params: { event: 'fixture-game' }, scrollY: 0 }];
  returnToPrevious({
    canGoBack: () => history.length > 1,
    back: () => { history.pop(); },
    replace: () => { throw new Error('The existing Sports route must be revealed'); },
  }, () => '/screen/sports');
  expect(history).toHaveLength(1);
  expect(history[0]).toBe(sports);
  expect(history[0]?.params).toEqual({ league: 'nba', date: '2026-12-29' });
  expect(history[0]?.scrollY).toBe(1840);
});
