import { expect, test } from 'bun:test';
import { forgetSearch, readRecentSearches, recentSearchAt, rememberSearch, searchHistoryKey } from '../src/search-history-data';

test('search history trims, de-duplicates case-insensitively, and retains kind and library filters', () => {
  const first = rememberSearch([], { query: '  Dune   Part Two ', kind: 'movie', library: 'films' });
  expect(first).toEqual([{ query: 'Dune Part Two', kind: 'movie', library: 'films' }]);
  expect(rememberSearch(first, { query: 'dune part two', kind: 'movie', library: 'films' })).toEqual([{ query: 'dune part two', kind: 'movie', library: 'films' }]);
  expect(rememberSearch(first, { query: 'Dune Part Two', kind: 'show', library: 'series' })).toEqual([
    { query: 'Dune Part Two', kind: 'show', library: 'series' }, ...first,
  ]);
  expect(recentSearchAt(first, '0')).toEqual({ query: 'Dune Part Two', kind: 'movie', library: 'films' });
  expect(recentSearchAt(first, 'not-an-index')).toBeUndefined();
});

test('search history removes one filter variant and reads malformed storage as empty', () => {
  const recent = [{ query: 'Dune', kind: 'movie' }, { query: 'Dune', kind: 'show' }];
  expect(forgetSearch(recent, recent[0]!)).toEqual([recent[1]]);
  expect(readRecentSearches('{broken')).toEqual([]);
  expect(readRecentSearches(JSON.stringify([{ query: '  Arrival  ' }, { query: 4 }, null]))).toEqual([{ query: 'Arrival' }]);
  expect(readRecentSearches(JSON.stringify(['  Dune  ', 'Arrival']))).toEqual([{ query: 'Dune' }, { query: 'Arrival' }]);
});

test('search history preference key scopes the data to server and viewer', () => {
  expect(searchHistoryKey('server.1', 'viewer-2')).toBe('search.recent.[\"server.1\",\"viewer-2\"]');
});
