import { expect, test } from 'bun:test';
import { drawsOwnFocus } from '../src/focus-style';

test('a TV press target that brings no focus look gets the shared ring', () => {
  expect(drawsOwnFocus({ style: { padding: 10 }, onPress: () => {} })).toBe(false);
  expect(drawsOwnFocus({ style: [{ padding: 10 }, { borderRadius: 8 }], onBlur: () => {} })).toBe(false);
});

test('a target with its own look, or one the remote cannot reach, stays as it is', () => {
  expect(drawsOwnFocus({ onFocus: () => {} })).toBe(true);
  expect(drawsOwnFocus({ style: ({ pressed }) => ({ opacity: pressed ? 0.5 : 1 }) })).toBe(true);
  expect(drawsOwnFocus({ children: () => null })).toBe(true);
  expect(drawsOwnFocus({ focusable: false })).toBe(true);
  expect(drawsOwnFocus({ accessible: false })).toBe(true);
});
