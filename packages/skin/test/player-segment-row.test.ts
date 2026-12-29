import { expect, test } from 'bun:test';
import { STREAMING_QUALITIES } from '@vela/core';
import { segmentsScroll } from '../src/widgets/player/segment-row';

test('up to five choices share the line; the streaming qualities scroll on theirs', () => {
  expect(segmentsScroll(2, false)).toBe(false);
  expect(segmentsScroll(5, false)).toBe(false);
  expect(segmentsScroll(6, false)).toBe(true);
  expect(segmentsScroll(STREAMING_QUALITIES.length, false)).toBe(true);
});

test('large text wraps instead, so every choice stays in view', () => {
  expect(segmentsScroll(STREAMING_QUALITIES.length, true)).toBe(false);
});
