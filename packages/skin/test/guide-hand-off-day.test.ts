import { expect, test } from 'bun:test';
import { VelaError } from '@vela/core';
import { LiveController } from '../src/widgets/guide/controller';
import { guideDayStart, guidePageDay, guideRenderView } from '../src/widgets/guide/timeline';

const DAY = 86400000;
let sequence = 0;

/** A guide that has today's listings. Later days answer only when the test lets them. */
function guide() {
  const now = Date.parse('2026-11-18T17:00:00Z');
  let later: 'wait' | 'answer' | 'refuse' = 'wait';
  let release: (() => void)[] = [];
  const controller = new LiveController({
    timing: { now: () => now, set: (run, delay) => setTimeout(run, Math.min(delay, 5)), clear: timer => clearTimeout(timer) },
    scope: `guide-hand-off-${++sequence}`, memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async query => {
        if (Date.parse(String(query.from)) > now + DAY / 2) {
          if (later === 'wait') await new Promise<void>(resolve => { release.push(resolve); });
          if (later === 'refuse') throw new VelaError({ class: 'policy', code: 'forbidden', message: 'Forbidden', retry: { allowed: false } }, 403);
        }
        return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  return { controller, settle: () => Bun.sleep(40), later(next: 'answer' | 'refuse') { later = next; release.forEach(run => run()); release = []; } };
}

test('a hand-off to tomorrow waits for tomorrow instead of using today\'s start', async () => {
  const s = guide();
  const close = s.controller.open('guide');
  try {
    await s.settle();
    expect(guideDayStart(s.controller.view().guide!, 0)).toBe(0);
    // Search covers the guide; its result picks tomorrow and opens the guide again.
    close();
    s.controller.chooseDay(1);
    s.controller.open('guide');
    await s.settle();
    const waiting = s.controller.view();
    expect(waiting.day).toBe(1);
    expect(waiting.guide!.day).toBe(1);
    expect(guideDayStart(waiting.guide!, 1)).toBeUndefined();
    s.later('answer');
    await s.settle();
    expect(guideDayStart(s.controller.view().guide!, 1)).toBe(1440);
  } finally { s.controller.dispose(); }
});

test('a guide page opens on its own day, not on the one another page left behind', () => {
  // Tomorrow was chosen, then the viewer went Home and opened Live TV again.
  expect(guidePageDay(true, 1, undefined, false)).toBe(0);
  // Search opens a page for tomorrow's programme; Back returns to the page that showed today.
  expect(guidePageDay(true, 1, undefined, true)).toBe(1);
  expect(guidePageDay(true, 1, 0, false)).toBe(0);
  // While it's on screen the page follows the day the viewer picks.
  expect(guidePageDay(false, 3, 1, true)).toBe(3);
});

test('a Search hand-off uses the requested day even when the deferred guide already includes it', () => {
  const today = { day: 0, guide: { day: 0, dayStarts: { 0: 0, 1: 1440 } }, tile: { fullscreen: false } };
  const tomorrow = { ...today, day: 1, guide: { ...today.guide, day: 1 } };
  const shown = guideRenderView(tomorrow, today, 1);
  expect(shown.day).toBe(1);
  expect(120 + guideDayStart(shown.guide, shown.day)!).toBe(1560);
  expect(guideRenderView(tomorrow, today)).toBe(today);
  expect(guideRenderView(tomorrow, tomorrow, 1)).toBe(tomorrow);
});

test('a day that can\'t be read says so and can be tried again', async () => {
  const s = guide();
  s.controller.open('guide');
  const warn = console.warn;
  console.warn = () => {};
  try {
    await s.settle();
    s.controller.chooseDay(1);
    s.later('refuse');
    await s.settle();
    expect(s.controller.view()).toMatchObject({ dayFailed: true, load: 'ready' });
    s.later('answer');
    s.controller.retry();
    expect(s.controller.view()).toMatchObject({ dayFailed: false, load: 'ready' });
    await s.settle();
    expect(guideDayStart(s.controller.view().guide!, 1)).toBe(1440);
  } finally { console.warn = warn; s.controller.dispose(); }
});
