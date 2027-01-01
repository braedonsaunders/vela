import { expect, test } from 'bun:test';
import { initialSearch } from '../../core/src/store/search';
import type { BoxNode, Node } from '@vela/protocol/skin';
import { search } from '../src/resolve/vela-base/search';
import { searchFilters } from '../src/widgets/search/filter-model';
import { SEARCH_VOCABULARY } from '../src/widgets/search/vocabulary';
import { searchView } from '../src/widgets/search/view';
import type { Ctx, Env } from '../src/vocabulary';

const libraries = [
  { id: 'z', name: 'Z movies' },
  { id: 'a', name: 'A shows' },
] as Env['libraries'];
const controls = {
  ...initialSearch,
  query: 'heat',
  searchKinds: [{ id: 'adult/scene', label: 'Adult' }],
  searchLibraries: true,
  searchSorts: [{ id: 'relevance', directions: [] }, { id: 'play_time', directions: ['desc', 'asc'] }],
} satisfies Parameters<typeof searchView>[0];

test('the search button can offer only control groups with a real choice', () => {
  const query = 'heat';
  const defaults = { ...initialSearch, query };
  expect(searchFilters({ query, search: searchView(defaults), libraries })).toEqual({ sections: [], count: 0 });
  expect(searchFilters({ query, search: searchView({ ...defaults, searchSorts: [controls.searchSorts[0]!] }), libraries }).sections).toEqual([]);
  expect(searchFilters({ query: ' ', search: searchView(controls, true), libraries }).sections).toEqual([]);
  expect(searchFilters({ query, search: searchView({ ...defaults, searchLibraries: true }), libraries: [] }).sections).toEqual([]);

  const { sections, count } = searchFilters({ query, search: searchView(controls, true), libraries });
  expect(count).toBe(0);
  expect(sections.map(section => [section.action, section.selected, section.choices.map(choice => choice.id)])).toEqual([
    ['searchKind', '', ['', 'adult/scene']],
    ['searchLibrary', '', ['', 'z', 'a']],
    ['searchSort', 'relevance', ['relevance', 'play_time']],
    ['searchScope', 'current', ['current', 'all']],
  ]);
  expect(sections[0]?.choices[1]?.label).toBe('Adult');
  expect(sections[3]?.choices.map(choice => choice.testID)).toEqual(['search-scope-current', 'search-scope-all']);
});

test('the badge counts changed choices and uses the selected sort’s default direction', () => {
  const state = { ...controls, kind: 'adult/scene', library: 'a', sort: 'play_time' };
  const model = (direction: 'asc' | 'desc') => searchFilters({ query: state.query, search: searchView({ ...state, direction }), libraries });
  expect(model('desc').count).toBe(3);
  expect(model('asc').count).toBe(4);
  expect(model('asc').sections.at(-1)).toMatchObject({ action: 'searchDirection', selected: 'asc' });
});

test('All servers counts as a choice and offers only the controls that work across servers', () => {
  const query = 'heat';
  const view = searchView({ ...controls, kind: 'adult/scene', sections: [], sort: 'play_time', direction: 'asc' });
  const { sections, count } = searchFilters({ query, search: view, libraries });
  expect(sections.map(section => section.action)).toEqual(['searchKind', 'searchScope']);
  expect(sections[1]?.selected).toBe('all');
  expect(count).toBe(2);
});

test('an empty answer under a kind or library restriction is about the filters, not the words', () => {
  const c = { index: 0 } as Ctx;
  const kinds = [{ id: 'movie', label: 'Movies' }, { id: 'adult/scene', label: 'Adult' }];
  const env = { search: searchView({ ...initialSearch, query: 'late night drive', searchKinds: kinds, kind: 'adult/scene' }) } as Env;
  expect(SEARCH_VOCABULARY['search.filtered'](c, env)).toBe('true');
  env.search = searchView({ ...initialSearch, query: 'late night drive', searchKinds: kinds });
  expect(SEARCH_VOCABULARY['search.filtered'](c, env)).toBe('false');
  env.search = searchView({ ...initialSearch, query: 'heat', searchLibraries: true, library: 'z' });
  expect(SEARCH_VOCABULARY['search.filtered'](c, env)).toBe('true');
});

test('the picture and caption use one hit target for both live result shelves', () => {
  function collect(node: Node): BoxNode[] {
    if (node.type === 'repeat') return collect(node.item);
    if (node.type !== 'box') return [];
    if (node.press?.action === 'openHit') return [node];
    return (node.children ?? []).flatMap(collect);
  }
  const cards = collect(search);
  expect(cards).toHaveLength(2);
  for (const card of cards) {
    expect(card.label).toContain('{hit.name}');
    expect(card.style?.['pointer-events']).toBeUndefined();
    expect(card.children?.map(child => child.style?.['pointer-events'])).toEqual(['none', 'none']);
  }
});
