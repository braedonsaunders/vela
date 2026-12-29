import { expect, test } from 'bun:test';
import { opensTvGuideGroups } from '../src/widgets/guide/tv-guide-keys';

test('Left at live or earlier opens groups, Left from future keeps programme travel', () => {
  expect(opensTvGuideGroups(100, 100)).toBe(true);
  expect(opensTvGuideGroups(80, 100)).toBe(true);
  expect(opensTvGuideGroups(120, 100, true)).toBe(true);
  expect(opensTvGuideGroups(120, 100)).toBe(false);
  expect(opensTvGuideGroups(0, -1)).toBe(false);
});
