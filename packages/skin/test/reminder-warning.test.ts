import { expect, test } from 'bun:test';
import type { ReminderNotice } from '@vela/core';
import { ReminderWarning, reminderKey } from '../src/surfaces/reminder-warning';

const start = Date.parse('2026-12-29T18:00:00Z');
const item: ReminderNotice = { id: 'mark', revision: 1, programmeId: 'pg', channelId: 'one', channelName: 'One',
  channelNumber: '1', title: 'A future programme', startsAt: new Date(start).toISOString(),
  expiresAt: new Date(start + 60_000).toISOString(), mode: 'switch' };

test('automatic reminder Watch waits for the server start and 30 seconds actually on screen', () => {
  const warning = new ReminderWarning();
  expect(warning.action(item, 1_000, start - 30_000, 1, true).automatic).toBe(false);
  warning.show(item, 1_000, start - 30_000, 1);
  expect(warning.action(item, 1_999, start - 29_000, 1, true).allowed).toBe(false);
  expect(warning.action(item, 2_000, start - 29_000, 1, true).allowed).toBe(true);
  expect(warning.action(item, 30_999, start, 1, true).watch).toBe(false);
  expect(warning.action(item, 31_000, start - 1, 1, true).watch).toBe(false);
  expect(warning.action(item, 31_000, start, 1, true).watch).toBe(true);
  expect(warning.action(item, 91_000, start + 60_000, 1, true).watch).toBe(false);
});

test('a late reconnect, lost warning or overlapping reminders leave the choice with the viewer', () => {
  const late = new ReminderWarning();
  late.show(item, 0, start - 29_999, 1);
  expect(late.action(item, 30_000, start, 1, true)).toMatchObject({ allowed: true, watch: false, automatic: false });

  const disconnected = new ReminderWarning();
  disconnected.show(item, 0, start - 40_000, 1);
  disconnected.update(false, []);
  expect(disconnected.action(item, 40_000, start, 1, true).watch).toBe(false);

  const overlaps = new ReminderWarning();
  overlaps.show(item, 0, start - 40_000, 1);
  overlaps.update(true, [item, { ...item, id: 'second' }]);
  expect(overlaps.action(item, 40_000, start, 1, true).watch).toBe(false);
  overlaps.hide(reminderKey(item));
  const moved = { ...item, revision: 2 };
  overlaps.show(moved, 50_000, start - 30_000, 1);
  expect(overlaps.action(moved, 80_000, start, 1, true).watch).toBe(true);

  const uncertain = { ...item, uncertain: true };
  const ambiguous = new ReminderWarning();
  ambiguous.show(uncertain, 0, start - 40_000, 1);
  expect(ambiguous.action(uncertain, 40_000, start, 1, true).watch).toBe(false);
});

test('opening another page starts the warning again, and one too close to the start asks', () => {
  const warning = new ReminderWarning();
  warning.show(item, 0, start - 240_000, 1);
  warning.hide(reminderKey(item));
  expect(warning.action(item, 100_000, start - 140_000, 1, true)).toMatchObject({ allowed: false, automatic: false });
  warning.show(item, 100_000, start - 140_000, 1);
  expect(warning.action(item, 240_000, start, 1, true).watch).toBe(true);

  const late = new ReminderWarning();
  late.show(item, 0, start - 60_000, 1);
  late.hide(reminderKey(item));
  late.show(item, 40_000, start - 20_000, 1);
  expect(late.action(item, 60_000, start, 1, true)).toMatchObject({ allowed: true, automatic: false, watch: false });
});
