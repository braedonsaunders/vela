import { expect, test } from 'bun:test';
import { drawnRows, gridNeedsPage, gridOffsets, gridRowAt, gridWindow } from '../src/web-grid-layout';

test('variable measured rows preserve their place between estimated rows', () => {
  const offsets = gridOffsets(4, new Map([[1, 50], [3, 200]]), 100, 12);
  expect(offsets).toEqual([0, 112, 174, 286, 486]);
  expect(gridRowAt(offsets, 173)).toBe(1);
  expect(gridRowAt(offsets, 174)).toBe(2);
  expect(gridWindow(offsets, 174, 100, 0)).toEqual({ start: 2, end: 3 });
  expect(gridWindow(offsets, 174, 100, 1)).toEqual({ start: 1, end: 4 });
});

test('the row budget is independent of catalogue size and clips both ends', () => {
  const offsets = gridOffsets(10_000, new Map(), 100, 0);
  expect(gridWindow(offsets, -1000, 500)).toEqual({ start: 0, end: 0 });
  expect(gridWindow(offsets, 0, 300)).toEqual({ start: 0, end: 6 });
  expect(gridWindow(offsets, 200_000, 300)).toEqual({ start: 1998, end: 2006 });
  expect(gridWindow(offsets, 999_950, 300)).toEqual({ start: 9997, end: 10_000 });
});

test('the row after the focused one is drawn before the scroll catches up', () => {
  const range = { start: 0, end: 4 };
  expect(drawnRows(range, -1, 40)).toEqual([0, 1, 2, 3]);
  // Focus on the last drawn row, as after presses faster than a frame: the next one is there too.
  expect(drawnRows(range, 3, 40)).toEqual([0, 1, 2, 3, 4]);
  expect(drawnRows(range, 5, 40)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  // A held focus far from the view keeps its neighbours, and nothing between.
  expect(drawnRows({ start: 20, end: 23 }, 3, 40)).toEqual([2, 3, 4, 20, 21, 22]);
  // The ends clip, and a focus beyond a shortened list draws nothing extra.
  expect(drawnRows({ start: 0, end: 9 }, 2, 3)).toEqual([0, 1, 2]);
  expect(drawnRows({ start: 0, end: 9 }, 7, 3)).toEqual([0, 1, 2]);
});

test('pagination starts before the last row and waits for a usable scrolled viewport', () => {
  const offsets = gridOffsets(20, new Map(), 100, 0);
  expect(gridNeedsPage(offsets, 1000, 300)).toBe(false);
  expect(gridNeedsPage(offsets, 1250, 300)).toBe(true);
  expect(gridNeedsPage(offsets, 0, 1000)).toBe(false);
  expect(gridNeedsPage(offsets, 1800, 0)).toBe(false);
  expect(gridNeedsPage([0], 100, 300)).toBe(false);
});
