import { expect, test } from 'bun:test';
import { entersSectionBody, sectionDownDestination } from '../src/section-navigation';

test('Down from a section tab or the overflow trigger enters the body', () => {
  expect(entersSectionBody('home', '')).toBe(true);
  expect(entersSectionBody('library', 'movies')).toBe(true);
  expect(entersSectionBody('live', '')).toBe(true);
  expect(entersSectionBody('only', 'more')).toBe(true);
});

test('Down from Search and the profile button enters the body, until the profile menu is open', () => {
  expect(entersSectionBody('search', '')).toBe(true);
  expect(entersSectionBody('toggle', 'menu')).toBe(true);
  expect(entersSectionBody('toggle', 'menu', true)).toBe(false);
  expect(entersSectionBody('only', 'more', true)).toBe(false);
});

test('header actions that open their own surface keep ordinary directional focus', () => {
  expect(entersSectionBody('only', 'filters')).toBe(false);
  expect(entersSectionBody(undefined, '')).toBe(false);
});

test('Down enters the hero at the top and uses the section guide after scrolling', () => {
  expect(sectionDownDestination(1, 2, false)).toBe(2);
  expect(sectionDownDestination(1, 2, true)).toBe(1);
  expect(sectionDownDestination(1, undefined, false)).toBe(1);
  expect(sectionDownDestination(undefined, undefined, false)).toBeUndefined();
});

test('Down uses the current live page entry as loading gives way to the toolbar', () => {
  const rememberedScene = 1;
  expect(sectionDownDestination(rememberedScene, undefined, false, 2)).toBe(2);
  expect(sectionDownDestination(rememberedScene, undefined, false, 3)).toBe(3);
  expect(sectionDownDestination(rememberedScene, undefined, false, undefined)).toBe(rememberedScene);
});
