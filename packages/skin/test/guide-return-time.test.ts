import { expect, test } from 'bun:test';
import { GUIDE_RETURN_TO_NOW_MS, guideReturnClock } from '../src/widgets/guide/return-time';

test('a retained guide keeps its place during a short visit elsewhere', () => {
  let now = 0;
  const visit = guideReturnClock(true, () => now);
  expect(visit(false)).toBeUndefined();
  now += 60_000;
  expect(visit(true)).toBe('short');
});

test('a stale hidden guide returns to now once, without jumping during an open visit', () => {
  let now = 0;
  const visit = guideReturnClock(true, () => now);
  now += GUIDE_RETURN_TO_NOW_MS;
  expect(visit(true)).toBeUndefined();
  visit(false);
  now += GUIDE_RETURN_TO_NOW_MS - 1;
  expect(visit(false)).toBeUndefined();
  now++;
  expect(visit(true)).toBe('stale');
  now += GUIDE_RETURN_TO_NOW_MS;
  expect(visit(true)).toBeUndefined();
});
