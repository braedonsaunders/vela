import { expect, test } from 'bun:test';
import { reselectsPage } from '../src/navigation-top-policy';

test('reselecting a top-level destination targets the current route', () => {
  expect(reselectsPage({ route: 'home', entry: 'home' }, { route: 'home' })).toBe(true);
  expect(reselectsPage({ route: 'live', entry: 'live' }, { route: 'home' })).toBe(false);
});

test('two different libraries or plugin screens stay distinct', () => {
  expect(reselectsPage({ route: 'library', entry: 'films' }, { route: 'library', entry: 'films' })).toBe(true);
  expect(reselectsPage({ route: 'library', entry: 'films' }, { route: 'library', entry: 'shows' })).toBe(false);
  expect(reselectsPage({ route: 'screen', entry: 'sports' }, { route: 'screen', entry: 'sports' })).toBe(true);
  expect(reselectsPage({ route: 'screen', entry: 'sports' }, { route: 'library', entry: 'sports' })).toBe(false);
});
