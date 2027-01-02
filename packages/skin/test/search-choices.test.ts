import { expect, test } from 'bun:test';
import { recentSearchScopeLabel } from '../src/widgets/search/recent-scope';

const kinds = [
  { id: 'movie', label: 'Movies' },
  { id: 'show', label: 'TV Shows' },
  { id: 'adult/scene', label: 'Adult' },
];
const libraries = [
  { id: 'lib-1', name: '4K Films' },
  { id: 'lib-2', name: 'Anime' },
];

test('recentSearchScopeLabel uses filter button labels and library display names', () => {
  expect(recentSearchScopeLabel({ query: 'Dune', kind: 'movie', library: 'lib-1' }, kinds, libraries)).toBe('Movies · 4K Films');
  expect(recentSearchScopeLabel({ query: 'Clips', kind: 'adult/scene' }, kinds, libraries)).toBe('Adult');
  expect(recentSearchScopeLabel({ query: 'Akira', library: 'lib-2' }, kinds, libraries)).toBe('Anime');
});

test('recentSearchScopeLabel omits removed libraries and falls back to formatted kind labels', () => {
  expect(recentSearchScopeLabel({ query: 'Dune', kind: 'movie', library: 'deleted-lib' }, kinds, libraries)).toBe('Movies');
  expect(recentSearchScopeLabel({ query: 'Dune', library: 'deleted-lib' }, kinds, libraries)).toBe('');
  expect(recentSearchScopeLabel({ query: 'Dune', kind: 'music_video' }, undefined, libraries)).toBe('Music Video');
  expect(recentSearchScopeLabel({ query: 'Dune' }, kinds, libraries)).toBe('');
});
