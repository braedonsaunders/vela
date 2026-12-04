import { expect, test } from 'bun:test';
import { keyboardInset, keyboardScrollDelta } from '../src/keyboard-inset';

const portrait = { x: 0, y: 0, width: 400, height: 800 };
const docked = { x: 0, y: 510, width: 400, height: 290 };

test('a docked keyboard takes space from an overlapping viewport', () => {
  expect(keyboardInset(portrait, docked)).toBe(290);
  expect(keyboardInset({ ...portrait, y: 24, height: 752 }, docked)).toBe(266);
  expect(keyboardInset(portrait, undefined)).toBe(0);
});

test('a viewport already resized by the host reserves only residual overlap', () => {
  expect(keyboardInset({ ...portrait, height: 510 }, docked)).toBe(0);
  expect(keyboardInset({ ...portrait, height: 525 }, docked)).toBe(15);
});

test('only surfaces intersecting the keyboard are inset', () => {
  const floating = { x: 430, y: 400, width: 220, height: 250 };
  expect(keyboardInset(portrait, floating)).toBe(0);
  expect(keyboardInset({ x: 425, y: 30, width: 375, height: 550 }, floating)).toBe(180);
  expect(keyboardInset({ ...portrait, y: 810 }, docked)).toBe(0);
  expect(keyboardInset(portrait, { ...docked, height: 0 })).toBe(0);
});

test('scrolling reveals a focused field in a compact keyboard viewport', () => {
  expect(keyboardScrollDelta(180, 48, 32, 210)).toBe(18);
  expect(keyboardScrollDelta(125, 48, 32, 210)).toBe(0);
  expect(keyboardScrollDelta(20, 48, 32, 210)).toBe(-12);
  expect(keyboardScrollDelta(10, 240, 32, 210)).toBe(-22);
});

test('landscape applies the keyboard frame in the surface coordinate space', () => {
  const surface = { x: 24, y: 0, width: 796, height: 390 };
  const keyboard = { x: 24, y: 160.5, width: 796, height: 229.5 };
  expect(keyboardInset(surface, keyboard)).toBe(230);
  expect(keyboardInset({ ...surface, height: 160 }, keyboard)).toBe(0);
});
