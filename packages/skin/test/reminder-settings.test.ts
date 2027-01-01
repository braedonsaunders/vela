import { expect, test } from 'bun:test';
import type { ReminderPreferences } from '@vela/core';
import { reminderSettingRows } from '../src/widgets/reminder-settings';

test('Live TV reminder preferences expose the four wire lead times and two modes', () => {
  const changes: Partial<ReminderPreferences>[] = [];
  const [lead, mode] = reminderSettingRows({ leadMinutes: 5, mode: 'ask' }, true, value => changes.push(value));
  expect(lead?.choices.map(choice => choice.value)).toEqual(['1', '2', '5', '10']);
  expect(mode?.choices.map(choice => choice.value)).toEqual(['ask', 'switch']);
  lead?.pick('5');
  lead?.pick('3');
  mode?.pick('invalid');
  lead?.pick('10');
  mode?.pick('switch');
  expect(changes).toEqual([{ leadMinutes: 10 }, { mode: 'switch' }]);
});

test('reminder preferences cannot be changed before the viewer settings arrive', () => {
  const changes: unknown[] = [];
  const [lead, mode] = reminderSettingRows(undefined, false, change => changes.push(change));
  expect(lead?.current).toBe('5');
  expect(mode?.current).toBe('ask');
  expect(lead?.enabled).toBe(false);
  lead?.pick('2');
  mode?.pick('switch');
  expect(changes).toEqual([]);
});
