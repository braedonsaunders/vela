import { expect, test } from 'bun:test';
import { notePreviewActivity, notePreviewNavigation, notePreviewSound, watchPreviewActivity } from '../src/preview-activity';

test('ambient playback expires after one idle minute and wakes only on input', () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout, originalNow = Date.now;
  const timers = new Map<number, { due: number; callback: () => void }>();
  let now = Date.now(), sequence = 0;
  Date.now = () => now;
  globalThis.setTimeout = ((callback: () => void, delay: number) => {
    timers.set(++sequence, { due: now + delay, callback });
    return sequence;
  }) as never;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as never;
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.due > now) continue;
      timers.delete(id);
      timer.callback();
    }
  };
  const states: boolean[] = [];
  notePreviewActivity();
  const close = watchPreviewActivity(recent => states.push(recent));
  try {
    expect(states.at(-1)).toBe(true);
    advance(45_000);
    notePreviewActivity();
    advance(15_000);
    expect(states.at(-1)).toBe(true);
    advance(45_000);
    expect(states.at(-1)).toBe(false);
    advance(600_000);
    expect(states.at(-1)).toBe(false);
    expect(timers.size).toBe(0);
    notePreviewNavigation('/live', '/live');
    notePreviewNavigation('/watch/channel-101', '/');
    expect(states.at(-1)).toBe(false);
    notePreviewNavigation('/watch/channel-101', '/live');
    expect(states.at(-1)).toBe(true);
    advance(60_000);
    expect(states.at(-1)).toBe(false);
    // Sound means somebody is listening: half an hour, and one minute again once it is silent.
    notePreviewActivity();
    advance(30_000);
    notePreviewSound(true);
    advance(29 * 60_000);
    expect(states.at(-1)).toBe(true);
    notePreviewSound(false);
    expect(states.at(-1)).toBe(false);
    notePreviewActivity();
    notePreviewSound(true);
    advance(30 * 60_000);
    expect(states.at(-1)).toBe(false);
  } finally {
    notePreviewSound(false);
    close();
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
    Date.now = originalNow;
    notePreviewActivity();
  }
  expect(timers.size).toBe(0);
});
