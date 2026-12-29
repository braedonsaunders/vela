import { expect, test } from 'bun:test';
import { guideBackAction, opensTvGuideGroups } from '../src/widgets/guide/tv-guide-keys';

test('Left at live or earlier opens groups, Left from future keeps programme travel', () => {
  expect(opensTvGuideGroups(100, 100)).toBe(true);
  expect(opensTvGuideGroups(80, 100)).toBe(true);
  expect(opensTvGuideGroups(120, 100, true)).toBe(true);
  expect(opensTvGuideGroups(120, 100)).toBe(false);
  expect(opensTvGuideGroups(0, -1)).toBe(false);
});

import { guideGroupRows, guideRowIndex, projectedGuideGroup, type GuideChannel } from '@vela/core';

test('Up and Down select cached groups in a 20,000-channel lineup without rereading the lineup', () => {
  let reads = 0;
  const rows = Array.from({ length: 20_000 }, (_, index) => ({
    id: String(index), group: String(index % 300), guideIds: [], favorite: false,
  } as GuideChannel));
  const counted = new Proxy(rows, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const groups = guideGroupRows(counted, '');
  const before = reads;
  const start = performance.now();
  for (let i = 0; i < 300; i++) {
    const group = projectedGuideGroup(counted, '', `group:${i}`, groups);
    expect(guideRowIndex(group, String(i))).toBe(0);
    expect(group.length).toBeLessThanOrEqual(67);
  }
  expect(reads).toBe(before);
  expect((performance.now() - start) / 300).toBeLessThan(50);
  expect(projectedGuideGroup(counted, '', 'all', groups)).toBe(counted);
});

test('Settings can switch the guide from favourites first to the provider’s order', () => {
  const rows = [{ id: 'fav', favorite: true, group: 'News' }, { id: 'first', group: 'News' }] as GuideChannel[];
  const byProvider = guideGroupRows(rows, '', ['first', 'fav']);
  expect(projectedGuideGroup(rows, '', 'all', byProvider).map(row => row.id)).toEqual(['first', 'fav']);
  expect(projectedGuideGroup(rows, '', 'group:News', byProvider).map(row => row.id)).toEqual(['first', 'fav']);
  expect(projectedGuideGroup(rows, '', 'all').map(row => row.id)).toEqual(['fav', 'first']);
});

test('Back opens a playing preview only when the hold and delivery capability are present', () => {
  expect(guideBackAction(80, true, true)).toBe('back');
  expect(guideBackAction(500, false, true)).toBe('back');
  expect(guideBackAction(500, true, false)).toBe('back');
  expect(guideBackAction(500, true, true)).toBe('watchPreview');
});

import { tvProgrammeOptions } from '../src/widgets/guide/tv-programme-options';
import type { GuideProgramme } from '@vela/core';

test('Programme options dispatch Watch and Start over, and show only supported extras', () => {
  const channel = { id: 'news', favorite: false } as GuideChannel;
  const programme = { id: 'bulletin', replay: 'startOver' } as GuideProgramme;
  const calls: string[] = [];
  const actions = { watch: () => { calls.push('watch'); }, favourite: () => { calls.push('favourite'); },
    replay: (kind: string) => { calls.push(kind); } };
  const rows = tvProgrammeOptions(channel, programme, actions);
  expect(rows.map(row => row.id)).toEqual(['watch', 'start-over', 'favourite']);
  for (const row of rows) row.run();
  expect(calls).toEqual(['watch', 'startOver', 'favourite']);
  expect(tvProgrammeOptions(channel, programme, { ...actions, reminder: { label: 'Reminder', run() {} } })
    .map(row => row.id)).toContain('reminder');
});
