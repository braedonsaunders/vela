import { expect, test } from 'bun:test';
import { guideBackAction, guidePanelAction, guideSelectAction, opensTvGuideGroups } from '../src/widgets/guide/tv-guide-keys';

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
    id: String(index), name: String(index), group: String(index % 300), guideIds: [] as string[], favorite: false,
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
  expect(reads - before).toBeLessThanOrEqual(300);
  expect((performance.now() - start) / 300).toBeLessThan(50);
  expect(projectedGuideGroup(counted, '', 'all', groups)).toBe(counted);
});

test('Group panel Left opens Settings, Right and OK commit, and Back restores', () => {
  expect(guidePanelAction('groups', 'left')).toBe('settings');
  expect(guidePanelAction('groups', 'select')).toBe('commit');
  expect(guidePanelAction('groups', 'right')).toBe('commit');
  expect(guidePanelAction('groups', 'back')).toBe('restore');
  expect(guidePanelAction('settings', 'right')).toBe('groups');
  expect(guidePanelAction('settings', 'back')).toBe('groups');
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
  expect(guideSelectAction(100)).toBe('select');
  expect(guideSelectAction(400)).toBe('options');
  expect(guideSelectAction(0, true)).toBe('options');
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

import { recentLiveChannels, tvLivePanelKey, tvLivePlayerAction } from '../src/widgets/player/tv-live-keys';

test('Live picture keys tune or reveal without toggling and the timeline keeps its side arrows', () => {
  expect(tvLivePlayerAction('up', 'picture')).toBe('previous');
  expect(tvLivePlayerAction('down', 'picture')).toBe('next');
  expect(tvLivePlayerAction('select', 'picture')).toBe('show');
  expect(tvLivePlayerAction('left', 'picture')).toBe('channels');
  expect(tvLivePlayerAction('up', 'timeline')).toBe('row');
  expect(tvLivePlayerAction('down', 'row')).toBe('controls');
  expect(tvLivePlayerAction('down', 'timeline')).toBe('controls');
  expect(tvLivePlayerAction('up', 'controls')).toBe('row');
  // On a channel that can rewind the timeline lies between the row and the buttons.
  expect(tvLivePlayerAction('up', 'controls', true)).toBe('timeline');
  expect(tvLivePlayerAction('down', 'row', true)).toBe('timeline');
  expect(tvLivePlayerAction('left', 'timeline')).toBeUndefined();
  expect(tvLivePlayerAction('right', 'timeline')).toBeUndefined();
  expect(tvLivePanelKey(null, 'left')).toBe('channels');
  expect(tvLivePanelKey('channels', 'left')).toBe('groups');
  expect(tvLivePanelKey('groups', 'right')).toBe('channels');
  expect(tvLivePanelKey('channels', 'right')).toBeNull();
  expect(tvLivePanelKey('groups', 'back')).toBe('channels');
  expect(recentLiveChannels(['two', 'one', 'two'], 'three', ['one', 'two', 'three', 'four'], 4))
    .toEqual(['two', 'one', 'three', 'four']);
});
