import { expect, test } from 'bun:test';
import type { LibraryTab } from '@vela/protocol/types';
import { jumpIndexEligible, libraryAnswerQuery, queryForLibraryTab } from '../src/browse/library-query';

test('a normal level tab uses the query from the browse toolbar', () => {
  const tab = { id: 'episodes', label: 'Episodes', kind: 'library', level: 'episode', sort: 'title' } satisfies LibraryTab;
  const query = { query: 'meridian', start: 50 };
  expect(queryForLibraryTab(query, tab, 'unused')).toEqual({
    query: 'meridian', tab: 'episodes', sort: 'title', direction: undefined, start: undefined,
  });
  expect(queryForLibraryTab({}, tab, 'unused').query).toBeUndefined();
});

test('a Smart View only sends its own supported search', () => {
  const tab = { id: 'history', label: 'History', kind: 'view', search: true } satisfies LibraryTab;
  expect(queryForLibraryTab({ query: 'browse' }, tab, 'view').query).toBe('view');
  expect(queryForLibraryTab({ query: 'browse' }, { ...tab, search: false }, 'view').query).toBeUndefined();
  expect(queryForLibraryTab({ query: 'browse' }, tab, '').query).toBeUndefined();
});

test('a library answer is known by what was asked for, not by its window or by spaces around the search', () => {
  const asked = (query: Parameters<typeof libraryAnswerQuery>[1]) => libraryAnswerQuery('movies', query);
  const base = asked({ sort: 'title', played: false });
  // A letter jump's window, and the same search typed with spaces around it.
  expect(asked({ sort: 'title', played: false, start: 40 })).toBe(base);
  expect(asked({ query: ' night ' })).toBe(asked({ query: 'night' }));
  expect(asked({ query: '  ' })).toBe(asked({}));
  // Facets in another order or listed twice, and missing against undefined fields.
  expect(asked({ facets: { studio: ['North', 'East'], genre: ['Drama'] } })).toBe(asked({ facets: { genre: ['Drama'], studio: ['East', 'North', 'North'] } }));
  expect(asked({ sort: 'title', played: false, kind: undefined, collectionId: undefined })).toBe(base);
  // Another collection, leaving a collection, another sort or direction, another tab: another answer.
  expect(asked({ collectionId: 'c1' })).not.toBe(asked({ collectionId: 'c2' }));
  expect(asked({ collectionId: 'c1' })).not.toBe(asked({}));
  expect(asked({ sort: 'year', played: false })).not.toBe(base);
  expect(asked({ sort: 'title', direction: 'desc', played: false })).not.toBe(base);
  expect(asked({ tab: 'smart-list' })).not.toBe(asked({ tab: 'smart-timeline' }));
});

test('a sort chosen by name is a request of its own, even the one already in force', () => {
  const asked = (query: Parameters<typeof libraryAnswerQuery>[1]) => libraryAnswerQuery('movies', query);
  // Choosing the selected sort on a grid opened without one is a viewer's sort action: it starts at the top once.
  expect(asked({ sort: 'title', direction: 'asc' })).not.toBe(asked({}));
  // Choosing it again changes nothing further.
  expect(asked({ sort: 'title', direction: 'asc' })).toBe(asked({ sort: 'title', direction: 'asc' }));
});

test('an empty facet list is no facet in the request key', () => {
  const asked = (query: Parameters<typeof libraryAnswerQuery>[1]) => libraryAnswerQuery('movies', query);
  expect(asked({ facets: { studio: [] } })).toBe(asked({}));
  expect(asked({ facets: {} })).toBe(asked({}));
  expect(asked({ facets: { studio: [], genre: ['Drama', 'Drama'] } })).toBe(asked({ facets: { genre: ['Drama'] } }));
  expect(asked({ facets: { studio: ['North'] } })).not.toBe(asked({}));
});


test('a plugin video view tab can jump by title even though its tab id is in the query', () => {
  const model = {
    kind: 'shows' as const, media: 'video' as const, sort: 'title' as const, direction: 'asc' as const,
    tabs: [{ id: 'stations', label: 'Stations', kind: 'view' as const }],
  };
  expect(jumpIndexEligible(model, { tab: 'stations', sort: 'title', direction: 'asc' }, { view: 'view', layout: 'grid' })).toBe(true);
  expect(jumpIndexEligible(model, { tab: 'stations', sort: 'title', direction: 'asc', favorite: true }, { view: 'view', layout: 'grid' })).toBe(false);
  expect(jumpIndexEligible(model, { tab: 'other', sort: 'title', direction: 'asc' }, { view: 'view', layout: 'grid' })).toBe(false);
});
