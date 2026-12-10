import { expect, test } from 'bun:test';
import { entersSheet, restoreSheetFocus, sheetDismisses, sheetFocusChange, sheetReturnTarget } from '../src/widgets/common/sheet-focus';

test('only keyboard and remote opens move focus into a sheet', () => {
  expect(entersSheet('pointer')).toBe(false);
  expect(entersSheet('touch')).toBe(false);
  expect(entersSheet('keyboard')).toBe(true);
  expect(entersSheet('remote')).toBe(true);
});

test('a pointer-opened sheet contains focus only after focus enters it', () => {
  const beforeTab = sheetFocusChange(false, false, true);
  expect(beforeTab).toEqual({ armed: false, contain: false });
  const entered = sheetFocusChange(beforeTab.armed, true, true);
  expect(entered).toEqual({ armed: true, contain: false });
  expect(sheetFocusChange(entered.armed, false, true)).toEqual({ armed: true, contain: true });
});

test('a covered sheet neither arms nor redirects focus and only the top handles Escape', () => {
  expect(sheetFocusChange(false, true, false)).toEqual({ armed: false, contain: false });
  expect(sheetFocusChange(true, false, false)).toEqual({ armed: true, contain: false });
  expect(sheetDismisses(false, 'Escape', false, false)).toBe(false);
  expect(sheetDismisses(true, 'Escape', true, false)).toBe(false);
  expect(sheetDismisses(true, 'Escape', false, true)).toBe(false);
  expect(sheetDismisses(true, 'Enter', false, false)).toBe(false);
  expect(sheetDismisses(true, 'Escape', false, false)).toBe(true);
});

test('restoration tries the opener node, its replacement, then the supplied fallback', () => {
  const order = ['node', 'same id', 'fallback'];
  for (const restored of [...order, undefined]) {
    const tried: string[] = [];
    const attempt = (target: string) => () => {
      tried.push(target);
      return target === restored;
    };
    expect(restoreSheetFocus(false, attempt('node'), attempt('same id'), attempt('fallback'))).toBe(restored !== undefined);
    expect(tried).toEqual(restored ? order.slice(0, order.indexOf(restored) + 1) : order);
  }
});

test('restoration is already handled when focus moved outside the sheet', () => {
  const unexpected = () => { throw new Error('Focus already moved'); };
  expect(restoreSheetFocus(true, unexpected, unexpected, unexpected)).toBe(true);
});

test('the default return target belongs to document focus', () => {
  expect(sheetReturnTarget('document', undefined, 'info')).toBe('info');
  expect(sheetReturnTarget('window', undefined, 'info')).toBeUndefined();
  expect(sheetReturnTarget('window', 'play', 'info')).toBe('play');
});
