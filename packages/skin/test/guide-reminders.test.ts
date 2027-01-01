import { expect, test } from 'bun:test';
import { msg, type GuideChannel, type GuideProgramme } from '@vela/core';
import { rowDrawing } from '../src/widgets/guide/drawing';
import { androidGuideRowCache } from '../src/widgets/guide/native-data';
import type { GuideLook } from '../src/widgets/guide/look';
import { trackGuideProgramme } from '../../core/src/live/guide-clock';
import { canRemind, guideReminderIcon, reminderGuideWindow } from '../src/widgets/guide/reminder-marks';

const future = { id: 'scheduled', name: 'Future programme', span: 30, at: 60, tone: -1, startLabel: '2:00 PM', endLabel: '2:30 PM' } as GuideProgramme;
const channel = { id: 'one', name: 'One', programmes: [future], archiveDays: 0 } as GuideChannel;
const look = { ui: {}, font: () => ({}) } as unknown as GuideLook;

test('the guide offers a reminder only on an identified future programme with a duration', () => {
  expect(canRemind(future)).toBe(true);
  expect(canRemind({ ...future, airing: true })).toBe(false);
  expect(canRemind({ ...future, ended: true })).toBe(false);
  expect(canRemind({ ...future, id: '' })).toBe(false);
  expect(canRemind({ ...future, span: 0 })).toBe(false);
  // Time the server filled in has no programme to wait for, unless it is an event's confirmed start.
  expect(canRemind({ ...future, id: 'gap:one:1', guideGap: true })).toBe(false);
  expect(canRemind({ ...future, id: 'event:one:abc', guideGap: true })).toBe(true);
});

test('reminder mark queries stay in stable visible guide buckets', () => {
  const origin = Date.parse('2026-12-29T12:00:00Z');
  expect(reminderGuideWindow(origin, 720, 19, 185)).toEqual({
    from: '2026-12-29T12:00:00.000Z', until: '2026-12-29T18:00:00.000Z',
  });
  expect(reminderGuideWindow(origin, 120, -30, 200)).toEqual({
    from: '2026-12-29T12:00:00.000Z', until: '2026-12-29T14:00:00.000Z',
  });
  expect(reminderGuideWindow(undefined, 120, 0, 90)).toBeUndefined();
});

test('shared guide data draws the bell on web and native and invalidates only rows whose mark changed', () => {
  const marks = new Set([future.id]);
  for (const touch of [true, false]) {
    const drawing = rowDrawing(channel, [future], 6, 64, { from: 0, to: 180 }, 0, look, false,
      undefined, false, touch, true, marks);
    expect(drawing.reminderIcon).toBe(guideReminderIcon);
    expect(drawing.cells[0]).toMatchObject({ title: future.name, reminder: true });
    expect(drawing.cells[0]?.label).toContain(msg('liveReminder.marked'));
    expect(drawing.cells[0]?.label).not.toContain('🔔');
  }
  const read = androidGuideRowCache(look, false, true, 6, 64, 0);
  const before = read(channel, 0, 180, false, undefined);
  const marked = read(channel, 0, 180, false, undefined, undefined, marks);
  expect(marked.drawing.cells[0]).toMatchObject({ title: future.name, reminder: true, android: { title: future.name } });
  expect(read(channel, 0, 180, false, undefined, undefined, new Set([future.id, 'elsewhere']))).toBe(marked);
  expect(read(channel, 0, 180, false, undefined, undefined, new Set(['elsewhere'])).drawing).toEqual(before.drawing);
});

test('compact listings carry the reminder independently of the title and ended programmes lose the mark', () => {
  const programme = trackGuideProgramme({ ...future }, () => future, [3_600_000, 5_400_000, '', 0, 0, 0]);
  const read = androidGuideRowCache(look, false, true, 6, 64, 0, true);
  const compact = read({ ...channel, programmes: [programme] }, 0, 180, false, undefined, undefined, new Set([programme.id]));
  expect(compact.row.cells[0]).toMatchObject({ name: future.name, reminder: true });
  expect(compact.drawing.cells).toHaveLength(0);

  const ended = rowDrawing(channel, [{ ...future, ended: true }], 6, 64, { from: 0, to: 180 }, 0, look,
    false, undefined, false, true, true, new Set([future.id]));
  expect(ended.cells[0]).toMatchObject({ title: future.name, reminder: false });
  expect(ended.cells[0]?.label).not.toContain(msg('liveReminder.marked'));
});
