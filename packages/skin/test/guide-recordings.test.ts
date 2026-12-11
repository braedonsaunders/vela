// The guide's recordings (features.liveRecording) follow its window: read while the guide is open,
// once per three-hour block the grid shows, and again when the guide opens.
import { expect, test } from 'bun:test';
import type { LiveRecordingsQuery } from '@vela/protocol/types';
import { LiveController, type LiveOptions } from '../src/widgets/guide/controller';

const MINUTE = 60000, HOUR = 60 * MINUTE;
const T0 = Date.parse('2026-12-07T12:00:00Z');

function clock(start = T0) {
  let now = start, id = 0;
  const tasks = new Map<number, { at: number; run(): void }>();
  const timing: NonNullable<LiveOptions['timing']> = {
    now: () => now,
    set: (run, delay) => { tasks.set(++id, { at: now + delay, run }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: timer => { tasks.delete(timer as unknown as number); },
  };
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  return { timing, settle };
}

test('the guide reads recordings for what it shows, only while it is open', async () => {
  const time = clock();
  const reads: LiveRecordingsQuery[] = [];
  const controller = new LiveController({
    timing: time.timing, scope: 'guide-recordings', memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
    recordings: {
      offer: { series: true },
      api: {
        list: async query => { reads.push(query); return { items: [], rules: [] }; },
        record: async () => ({}), cancel: async () => {}, cancelRule: async () => {},
      },
    },
  });
  try {
    expect(controller.recordings?.offer).toEqual({ series: true });
    await time.settle();
    expect(reads).toEqual([]);
    let close = controller.open('guide');
    await time.settle();
    // Before the grid reports its window: the next three hours.
    expect(reads).toEqual([{ from: new Date(T0).toISOString(), until: new Date(T0 + 3 * HOUR).toISOString() }]);
    await time.settle();
    const origin = controller.view().guide?.startsAt;
    expect(origin).toBeDefined();
    // The grid's window, in minutes from the timeline's origin, snapped to three-hour blocks.
    const at = (T0 + 4 * HOUR - origin!) / MINUTE;
    controller.setGuideRange(at, at + 120);
    await time.settle();
    expect(reads.at(-1)).toEqual({ from: new Date(T0 + 3 * HOUR).toISOString(), until: new Date(T0 + 6 * HOUR).toISOString() });
    const count = reads.length;
    controller.setGuideRange(at + 10, at + 110);
    await time.settle();
    expect(reads).toHaveLength(count);
    // Leaving and coming back reads again; nothing is read while the guide is closed.
    close();
    await time.settle();
    expect(reads).toHaveLength(count);
    close = controller.open('guide');
    await time.settle();
    expect(reads).toHaveLength(count + 1);
    close();
  } finally {
    controller.dispose();
  }
});

test('without the feature the guide has no recordings', () => {
  const controller = new LiveController({
    scope: 'guide-no-recordings', memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: { channels: async () => ({ items: [], continuation: 'exhausted' }), guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {} },
  });
  expect(controller.recordings).toBeUndefined();
  controller.dispose();
});
