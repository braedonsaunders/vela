import { expect, test } from 'bun:test';
import { resolveActiveTabValue, shelfFocusPadding } from '../src/blocks/layout-math';
import { allowsScreenActivation } from '../src/screen/opening-activation';
import { pickerWaitsForRow, screenSource, type ScreenScope } from '../src/screen/scope';

test('a picker keeps its choices while the dependent row waits for the selected parameter', () => {
  const old = { choices: ['Monday', 'Tuesday'], games: ['Monday game'] };
  const scope: ScreenScope = {
    page: { href: '', key: '', params: { date: 'Tuesday' }, sources: { schedule: old, viewer: 'viewer' },
      pending: { schedule: true }, changing: ['schedule'], errors: {}, load: 'ready', rev: 1 },
    record: () => undefined, items: {}, state: {},
  };
  expect(screenSource(scope, 'schedule')).toBeUndefined();
  expect(screenSource(scope, 'viewer')).toBe('viewer');
  expect(screenSource({ ...scope, pickerSource: 'schedule' }, 'schedule')).toBe(old);
  expect(pickerWaitsForRow(scope, 'date', 'src.schedule.choices')).toBe(true);
  expect(resolveActiveTabValue({ paramValue: scope.page.params.date, defaultValue: 'Monday',
    hasAllOption: false, optionValues: old.choices })).toBe('Tuesday');
  expect(pickerWaitsForRow(scope, 'league', 'src.leagues.choices')).toBe(false);
  const next = { ...scope, page: { ...scope.page, pending: {}, changing: [],
    sources: { schedule: { games: ['Tuesday game'] } } } };
  expect(screenSource(next, 'schedule')).toEqual({ games: ['Tuesday game'] });
  expect(pickerWaitsForRow(next, 'date', 'src.schedule.choices')).toBe(false);
});

test('a shelf with authored horizontal-only padding still clears the vertical ring', () => {
  expect(shelfFocusPadding({ paddingVertical: 0, paddingBottom: 16 }, 8)).toEqual({ paddingTop: 8, paddingBottom: 16 });
});

test('a remote opening press and repeat cannot activate the destination', () => {
  expect(allowsScreenActivation(1000, 1000, -Infinity)).toBe(false);
  expect(allowsScreenActivation(1280, 1000, -Infinity)).toBe(false);
  expect(allowsScreenActivation(1600, 1000, 1590)).toBe(false);
  expect(allowsScreenActivation(1600, 1000, -Infinity)).toBe(true);
});
