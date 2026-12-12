import { expect, test } from 'bun:test';
import { CHAIN, chainLinks, chainNeighbour } from '../src/widgets/library/toolbar-layout';

const toolbar = {
  sort: { rank: CHAIN.sort, tag: 50 },
  'tab:library': { rank: 0, tag: 10 },
  search: { rank: CHAIN.search, tag: 30 },
  'tab:collections': { rank: 2, tag: 12 },
  filters: { rank: CHAIN.filters, tag: 40 },
  'tab:recommended': { rank: 1, tag: 11 },
};

test('the last tab goes Right to Search and Search goes Left back to it', () => {
  expect(chainLinks(toolbar, 'tab:collections')).toEqual({ nextFocusLeft: 11, nextFocusRight: 30 });
  expect(chainLinks(toolbar, 'search')).toEqual({ nextFocusLeft: 12, nextFocusRight: 40 });
});

test('controls link in toolbar order whatever order they registered in', () => {
  expect(chainLinks(toolbar, 'tab:recommended')).toEqual({ nextFocusLeft: 10, nextFocusRight: 12 });
  expect(chainLinks(toolbar, 'filters')).toEqual({ nextFocusLeft: 30, nextFocusRight: 50 });
});

test('the last control links Right to itself; the first keeps the platform Left (side navigation)', () => {
  expect(chainLinks(toolbar, 'tab:library')).toEqual({ nextFocusLeft: undefined, nextFocusRight: 11 });
  expect(chainLinks(toolbar, 'sort')).toEqual({ nextFocusLeft: 40, nextFocusRight: 50 });
});

test('the filter chips follow the controls', () => {
  const chips = { ...toolbar, 'chip:watched': { rank: CHAIN.chips, tag: 80 }, 'chips:clear': { rank: CHAIN.chips + 2, tag: 81 } };
  expect(chainLinks(chips, 'sort').nextFocusRight).toBe(80);
  expect(chainLinks(chips, 'chips:clear')).toEqual({ nextFocusLeft: 80, nextFocusRight: 81 });
});

test('a control that is not drawn is skipped, and an unknown one gets no links', () => {
  const { search: _search, ...noSearch } = toolbar;
  expect(chainLinks(noSearch, 'tab:collections').nextFocusRight).toBe(40);
  expect(chainLinks(noSearch, 'search')).toEqual({});
});

test('the neighbour keys follow the same order', () => {
  expect(chainNeighbour(toolbar, 'tab:collections', 1)).toBe('search');
  expect(chainNeighbour(toolbar, 'search', -1)).toBe('tab:collections');
  expect(chainNeighbour(toolbar, 'sort', 1)).toBeUndefined();
  expect(chainNeighbour(toolbar, 'missing', 1)).toBeUndefined();
});

test('a long tab list stays before the controls', () => {
  const many = { 'tab:last': { rank: 499, tag: 60 }, search: { rank: CHAIN.search, tag: 30 }, live: { rank: CHAIN.live, tag: 70 } };
  expect(chainNeighbour(many, 'tab:last', 1)).toBe('search');
  expect(chainNeighbour(many, 'live', -1)).toBe('search');
});
