import { expect, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { followAppearance } from '../src/appearance';
import type { VelaState } from '../src/store';
import { initialReminders, Reminders, reminderNow, reminderSnapshot } from '../src/store/reminders';
import type { Session } from '../src/store/session';
import { StateBox } from '../src/store/state';
import type { ReminderNotice, ReminderSnapshot } from '../src/wire';

const now = '2026-12-29T17:00:00.000Z';
const show: ReminderNotice = {
  id: 'mark', revision: 2, programmeId: 'pg', channelId: 'ch', channelName: 'One', channelNumber: '1',
  title: 'Safe title', startsAt: '2026-12-29T17:01:00.000Z', expiresAt: '2026-12-29T17:02:00.000Z', mode: 'switch',
};
const window = { from: now, until: '2026-12-29T20:00:00.000Z' };
const snapshot = (revision = 3, items = [show]): ReminderSnapshot => ({ revision, now, items });
const preferences = { leadMinutes: 5, mode: 'ask' } as const;

function setup(available: boolean) {
  let monotonic = 100;
  let reset = () => {};
  const calls: unknown[][] = [];
  let listRevision = 3;
  const adapter = {
    listReminders: async (...args: unknown[]) => {
      calls.push(['list', ...args]);
      return { ...snapshot(listRevision), preferences, programmeIds: ['pg'] };
    },
    answerReminder: async (...args: unknown[]): Promise<never> => {
      calls.push(['answer', ...args]);
      throw new VelaError({ class: 'request', code: 'reminder_stale', message: 'Stale', retry: { allowed: false },
        details: { ...snapshot(4, []) } }, 409);
    },
  };
  const session = {
    epoch: 1, features: { liveReminders: { available } }, hasServer: () => true,
    selected: () => ({ adapter }), onReset: (listener: () => void) => { reset = listener; },
  } as unknown as Session;
  const box = new StateBox({ reminders: initialReminders } as VelaState);
  const reminders = new Reminders(box, session, () => monotonic);
  return { box, reminders, calls, setClock: (next: number) => { monotonic = next; }, listRevision: (value: number) => { listRevision = value; }, reset: () => { session.epoch++; reset(); } };
}

test('reminders never read on unsupported servers and subscribe before reading supported marks', async () => {
  const unsupported = setup(false);
  unsupported.reminders.watchWindow(window);
  unsupported.reminders.watchPreferences();
  expect(unsupported.calls).toEqual([]);
  const supported = setup(true);
  supported.reminders.watchWindow(window);
  expect(supported.calls).toEqual([]);
  supported.reminders.receive(snapshot());
  supported.reminders.receive(snapshot()); // A frame with the same revision can change due notices.
  await Bun.sleep(0);
  expect(supported.calls.map(([method]) => method)).toEqual(['list']);
  expect(supported.box.get().reminders.programmeIds).toEqual(new Set(['pg']));
  supported.reminders.receive(snapshot(3, []));
  await Bun.sleep(0);
  expect(supported.calls.map(([method]) => method)).toEqual(['list']);
  expect(supported.box.get().reminders.items).toEqual([]);
  supported.reset();
  expect(supported.box.get().reminders).toBe(initialReminders);
});

test('reminder answers use the item revision and a 409 replaces the due notices without permitting playback', async () => {
  const { box, reminders, calls, setClock } = setup(true);
  reminders.receive(snapshot());
  setClock(850);
  expect(reminderNow(box.get().reminders, 850)).toBe(Date.parse(now) + 750);
  expect(await reminders.answer(show, 'watch')).toBeUndefined();
  expect(calls).toEqual([['answer', 'mark', 'watch', 2]]);
  expect(box.get().reminders.revision).toBe(4);
  expect(box.get().reminders.items).toEqual([]);
  reminders.receive(snapshot(3));
  expect(box.get().reminders.items).toEqual([]);
  reminders.disconnected();
  expect(await reminders.answer(show, 'watch')).toBeUndefined();
  expect(calls).toHaveLength(1);
});

test('the viewer stream accepts complete reminder snapshots without a cursor', async () => {
  const seen: ReminderSnapshot[] = [];
  await followAppearance('https://example.test', async receive => {
    for (const value of [{ ...snapshot(), type: 'reminder' }, { ...snapshot(3, []), type: 'reminder' }]) {
      await receive({ event: 'reminder', data: JSON.stringify(value), id: '' });
    }
  }, 0, () => {}, () => ({ documents: [], origin: 'https://example.test' }), undefined, value => seen.push(value));
  expect(seen).toEqual([snapshot(), snapshot(3, [])]);
  expect(reminderSnapshot({ ...snapshot(), now: 'bad' })).toBeUndefined();
});

test('open reminder settings follow preference revisions without a guide window', async () => {
  const { box, reminders, calls, listRevision } = setup(true);
  const close = reminders.watchPreferences();
  reminders.receive(snapshot());
  await Bun.sleep(0);
  expect(box.get().reminders.preferences).toEqual(preferences);
  listRevision(4);
  reminders.receive(snapshot(4));
  reminders.receive(snapshot(4));
  await Bun.sleep(0);
  expect(calls.map(([method]) => method)).toEqual(['list', 'list']);
  close();
  reminders.receive(snapshot(5));
  await Bun.sleep(0);
  expect(calls).toHaveLength(2);
});
