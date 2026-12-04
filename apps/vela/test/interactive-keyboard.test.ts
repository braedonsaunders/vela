import { expect, test } from 'bun:test';
import { readKeyboardHints } from '../src/interactive/keyboard';

test('only valid, unique key hints can be forwarded and shown', () => {
  expect(readKeyboardHints({ keyboard: [
    { code: 'KeyZ', key: ' Z ', label: ' Select ' },
    { code: 'KeyZ', key: 'Z', label: 'Duplicate' },
    { code: 'Escape', key: 'Esc', label: 'Capture menu' },
    { code: 'Key X', key: 'X', label: 'Invalid code' },
    { code: 'ShiftRight', key: 'Right Shift', label: 'Shift' },
    null,
  ] })).toEqual([
    { code: 'KeyZ', key: 'Z', label: 'Select' },
    { code: 'ShiftRight', key: 'Right Shift', label: 'Shift' },
  ]);
  expect(readKeyboardHints({ keyboard: {} })).toEqual([]);
});
