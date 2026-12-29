import { expect, test } from 'bun:test';
import { sectionChoicePlacement } from '../src/blocks/section-choice';

test('a league chip stays at the tap when a preceding shelf gets shorter', () => {
  const oldTop = 1275;
  const oldScroll = 400;
  const chipViewportY = oldTop - oldScroll;
  const newTop = oldTop - 350;
  const next = sectionChoicePlacement(newTop, chipViewportY, 940);
  expect(next.offset).toBe(50);
  expect(next.leadingSpace).toBe(0);
  expect(newTop + next.leadingSpace - next.offset).toBe(chipViewportY);
});

test('a day chip stays put when the shorter schedule would clamp the scroll', () => {
  const newTop = 1115;
  const chipViewportY = 265;
  const next = sectionChoicePlacement(newTop, chipViewportY, 820);
  const newContentHeight = 1560;
  expect(newContentHeight - 820).toBeLessThan(next.offset);
  expect(next.minimumContentHeight - 820).toBe(next.offset);
  expect(newTop - next.offset).toBe(chipViewportY);
});

test('a chip that would move past the top stays under the tap at scroll zero', () => {
  const next = sectionChoicePlacement(525, 875, 940);
  expect(next.offset).toBe(0);
  expect(525 + next.leadingSpace).toBe(875);
});
