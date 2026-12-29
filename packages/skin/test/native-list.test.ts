import { expect, test } from 'bun:test';
import { listItemForEvent, listWindowUpdates } from '../src/native-list-model';

test('a press resolves by id if React has already reordered the list', () => {
  const choices = [{ id: 'channel-a' }, { id: 'channel-b' }];
  expect(listItemForEvent(choices, { id: 'channel-b', index: 0 })).toBe(choices[1]);
  expect(listItemForEvent(choices, { id: 'removed-channel', index: 0 })).toBeUndefined();
});

test('programme overlays read only the window and skip stale positions', () => {
  const lineup = Array.from({ length: 20_000 }, (_, index) => ({ id: String(index), title: 'Channel' }));
  const listings = lineup.slice();
  listings[9_998] = { id: '9998', title: 'Before the window' };
  listings[10_000] = { id: '10000', title: 'On now' };
  listings[10_001] = { id: 'reordered', title: 'Stale position' };
  listings[10_005] = { id: '10005', title: 'Ahead of the window' };
  let reads = 0;
  const updates = listWindowUpdates(lineup, listings, 10_000, 10_002, 1, row => {
    reads++;
    return row;
  }, row => row);
  expect(reads).toBe(4);
  expect(updates).toEqual([{ index: 10_000, row: listings[10_000] }]);
});

test('overscan clamps to the available channels and sends a clock-only update', () => {
  const row = { id: 'a', title: 'Channel' };
  const clocked = { ...row, title: 'A minute later' };
  expect(listWindowUpdates([row], [row], 0, 25, 6, () => clocked, item => item))
    .toEqual([{ index: 0, row: clocked }]);
  expect(listWindowUpdates([row], [row], 0, 25, 6, item => item, item => item)).toEqual([]);
});
