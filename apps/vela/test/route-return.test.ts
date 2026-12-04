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
