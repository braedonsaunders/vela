import { expect, test } from 'bun:test';
import { sectionChoicePlacement, sectionChoiceRelease, sectionChoiceScrollAnchor } from '../src/blocks/section-choice';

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

test('the mounted choice section is the scroll anchor when shelves are inserted or removed before it', () => {
  const featured = {};
  const live = {};
  const selector = {};
  const results = {};
  const sections = (children: object[]) => children.map(child => ({ child }));
  expect(sectionChoiceScrollAnchor(sections([featured, live, selector, results]), selector)).toEqual({ minIndexForVisible: 2 });
  expect(sectionChoiceScrollAnchor(sections([live, selector, results]), selector)).toEqual({ minIndexForVisible: 1 });
  expect(sectionChoiceScrollAnchor(sections([live, results]), selector)).toBeUndefined();
});

test('the space above a shorter page goes once it is out of sight, and the page stays where it is', () => {
  const held = sectionChoicePlacement(525, 875, 940);
  expect(sectionChoiceRelease(held.leadingSpace, held.leadingSpace - 1, held.minimumContentHeight)).toBeUndefined();
  const y = held.leadingSpace + 60;
  const released = sectionChoiceRelease(held.leadingSpace, y, held.minimumContentHeight)!;
  const chipOnScreen = 525 + held.leadingSpace - y;
  expect(525 - released.offset).toBe(chipOnScreen);
  expect(sectionChoiceRelease(0, 300, 940)).toBeUndefined();
});
