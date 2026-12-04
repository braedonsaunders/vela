import { expect, test } from 'bun:test';
import { searchLineBox } from '../src/widgets/search/line-box';

test('the search editor reserves room for one line at double system text size', () => {
  expect(searchLineBox(16, 1).height).toBe(21);
  expect(searchLineBox(16, 2)).toEqual({ lineHeight: 21, height: 42, includeFontPadding: false });
  expect(searchLineBox(17, 2).height).toBe(46);
});

test('the line box respects a document’s font scale limit', () => {
  expect(searchLineBox(16, 2, 1).height).toBe(21);
  expect(searchLineBox(16, 2, 0).height).toBe(42);
});
