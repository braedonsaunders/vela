import { expect, test } from 'bun:test';
import { entersSheet, restoreSheetFocus, sheetDismisses, sheetEntry, sheetEntryFocusable, sheetFocusChange, sheetReturnTarget } from '../src/widgets/common/sheet-focus';

test('only keyboard and remote opens move focus into a sheet', () => {
  expect(entersSheet('pointer')).toBe(false);
  expect(entersSheet('touch')).toBe(false);
  expect(entersSheet('keyboard')).toBe(true);
  expect(entersSheet('remote')).toBe(true);
});

test('entry uses the same input policy for document and window focus', () => {
  for (const mode of ['document', 'window'] as const) {
    for (const input of ['pointer', 'touch', 'keyboard', 'remote'] as const) {
      const enter = input === 'keyboard' || input === 'remote';
      const entry = sheetEntry(mode, input, true);
      expect(entry.enter).toBe(enter);
      expect(entry.documentFocus).toBe(mode === 'document');
      if (mode === 'window') {
        expect(sheetEntryFocusable(entry.windowEntry, true)).toBe(enter);
        expect(sheetEntryFocusable(entry.windowEntry, false, true)).toBe(false);
        expect(sheetEntryFocusable(entry.windowEntry, false)).toBe(enter ? false : undefined);
      }
      expect(sheetEntryFocusable(undefined, true)).toBeUndefined();
    }
  }
});

test('a sheet without an initial focus target still protects its default editors on pointer or touch entry', () => {
  for (const mode of ['document', 'window'] as const) {
    for (const input of ['pointer', 'touch', 'keyboard', 'remote'] as const) {
      const enter = input === 'keyboard' || input === 'remote';
      for (const hasInitialFocus of [false, true]) {
        const entry = sheetEntry(mode, input, hasInitialFocus);
        const windowEntry = mode === 'window' ? enter ? hasInitialFocus ? 'target' : undefined : 'skip-target' : undefined;
        expect(entry.windowEntry).toBe(windowEntry);
        expect(sheetEntryFocusable(entry.windowEntry, false, true)).toBe(windowEntry ? false : undefined);
        expect(entry.enter).toBe(enter);
      }
    }
  }
  expect(sheetEntryFocusable(undefined, false, true)).toBeUndefined();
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
