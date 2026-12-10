import { expect, test } from 'bun:test';
import { sheetInsets, usesInlineSheet } from '../src/widgets/common/sheet-layout';

test('only an explicit web opt-in replaces the regular modal', () => {
  expect(usesInlineSheet(undefined, true)).toBe(false);
  expect(usesInlineSheet(false, true)).toBe(false);
  expect(usesInlineSheet(true, false)).toBe(false);
  expect(usesInlineSheet(true, true)).toBe(true);
});

test('a modal uses the window insets when the navigator has consumed the system bars', () => {
  const insets = { top: 24, bottom: 0, left: 0, right: 0 };
  const windowInsets = { top: 24, bottom: 48 };

  expect(sheetInsets({ insets, windowInsets }).bottom).toBe(48);
});

test('a modal uses the screen insets when the navigator leaves the system bars to the screen', () => {
  const insets = { top: 47, bottom: 34, left: 0, right: 0 };

  expect(sheetInsets({ insets })).toEqual(insets);
});
