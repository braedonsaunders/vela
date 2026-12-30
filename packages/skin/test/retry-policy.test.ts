import { expect, test } from 'bun:test';
import { mayHandOffRetry, retryItemIndex } from '../src/widgets/common/retry-policy';

test('a retry claims focus only while it owns focus on the active screen', () => {
  expect(mayHandOffRetry(true, true, true, true)).toBe(true);
  expect(mayHandOffRetry(false, true, true, true)).toBe(false);
  expect(mayHandOffRetry(true, false, true, true)).toBe(false);
  expect(mayHandOffRetry(true, true, false, true)).toBe(false);
  expect(mayHandOffRetry(true, true, true, false)).toBe(false);
});

test('paging prefers an appended item and otherwise stays at the end', () => {
  expect(retryItemIndex(8, 13)).toBe(8);
  expect(retryItemIndex(8, 8)).toBe(7);
  expect(retryItemIndex(0, 0)).toBe(-1);
});
