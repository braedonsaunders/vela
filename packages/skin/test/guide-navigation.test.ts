import { expect, test } from 'bun:test';
import { androidGuidePress, bandOffset, coversRange, gapStep, guideDayAtMinute, guideRunwayHorizon, PreviewDebounce, rowWindow, prefetchRows, retainedGuideNearRange } from '../src/widgets/guide/navigation';
import { guideViewportMinute } from '../src/widgets/guide/viewport-day';
import { programmeAt } from '../src/widgets/guide/geometry';
import type { GuideChannel } from '@vela/core';

test('the TV warms its first twelve hours once and tops up a six-hour block near its edge', () => {
  const hour = 3_600_000;
  const end = guideRunwayHorizon(0, undefined, 'rest');
  expect(end).toBe(12 * hour);
  expect(guideRunwayHorizon(0, undefined, 'right')).toBe(end);
  expect(guideRunwayHorizon(hour, end, 'rest')).toBeUndefined();
  expect(guideRunwayHorizon(9 * hour - 1, end, 'right')).toBeUndefined();
  expect(guideRunwayHorizon(9 * hour, end, 'right')).toBe(18 * hour);
  expect(guideRunwayHorizon(11 * hour, end, 'down')).toBeUndefined();
});

test('a guide standing at now is on today, although its left edge is still before midnight', () => {
  const starts = { [-1]: 0, 0: 1440, 1: 2880 };
  const day = (left: number, now: number) => guideDayAtMinute(starts, guideViewportMinute(left, now));
  expect(day(1410, 1448)).toBe(0);
  expect(day(1358, 1448)).toBe(0);
  expect(day(1350, 1448)).toBe(-1);
  expect(day(1260, 1448)).toBe(-1);
  expect(day(1440, 1448)).toBe(0);
  expect(day(2880, 1448)).toBe(1);
  expect(day(1410, -1)).toBe(-1);
});

test('scroll band preserves position inside it and advances by a single row at the edge', () => {
  expect(bandOffset(192, 96, 0, 480, 960000)).toBe(0);
  expect(bandOffset(384, 96, 0, 480, 960000)).toBe(96);
  expect(bandOffset(96, 96, 192, 480, 960000)).toBe(0);
  expect(bandOffset(959904, 96, 959800, 480, 960000)).toBe(959520);
});

test('touch keeps the published runway when the next horizon moves ahead or reverses', () => {
  const visible = { from: 540, to: 900 };
  const published = { from: 360, to: 1260 };
  expect(retainedGuideNearRange(visible, { from: 450, to: 1440 }, published)).toEqual({ from: 450, to: 1260 });
  expect(retainedGuideNearRange(visible, { from: 180, to: 1050 }, published)).toEqual({ from: 360, to: 1050 });
  expect(retainedGuideNearRange(visible, { from: 180, to: 1440 })).toEqual(visible);
});
test('row lookahead is bounded and balanced at 1,000 and 10,000 channels', () => {
  for (const count of [1000, 10000]) {
    expect(rowWindow(500, count, 6)).toEqual({ start: 488, end: 518 });
    expect(rowWindow(0, count, 6)).toEqual({ start: 0, end: 18 });
    expect(rowWindow(count - 2, count, 6).end).toBe(count);
  }
});
test('empty guide intervals remain navigable across request windows without leaving the timeline', () => {
  expect(gapStep(170, 1, 1440)).toBe(230);
  expect(gapStep(190, -1, 1440)).toBe(130);
  expect(gapStep(20, -1, 1440)).toBe(0);
  expect(gapStep(1430, 1, 1440)).toBeCloseTo(1439.99);
});
test('date entry waits for the requested day and resolves offsets in the combined timeline', async () => {
  const { resolveTimeTarget } = await import('../src/widgets/guide/navigation');
  expect(resolveTimeTarget({ kind: 'day', day: 1, offset: 0 }, { 0: 0 }, 900, 180, 1440)).toBeUndefined();
  expect(resolveTimeTarget({ kind: 'day', day: 1, offset: 120 }, { 0: 0, 1: 1440 }, 900, 180, 2880)).toEqual({ left: 1560, minute: 1620 });
  expect(resolveTimeTarget({ kind: 'now', offset: 0 }, { 1: 0 }, -1, 180, 1440)).toBeUndefined();
  expect(resolveTimeTarget({ kind: 'now', offset: 120 }, { 0: 0 }, 900, 180, 1440)).toEqual({ left: 960, minute: 1020 });
});
test('time paging selects the date at the actual local midnight boundary', () => {
  const starts = { '-1': 0, 0: 1440, 1: 2820, 2: 4260 };
  expect(guideDayAtMinute(starts, 1439.9)).toBe(-1);
  expect(guideDayAtMinute(starts, 1440)).toBe(0);
  expect(guideDayAtMinute(starts, 2819.9)).toBe(0);
  expect(guideDayAtMinute(starts, 2820)).toBe(1);
  expect(guideDayAtMinute({}, 720)).toBeUndefined();
});
test('vertical focus retains its time across rows with different programme lengths', () => {
  const channel = { programmes: [{ id: 'a', at: 0, span: 45 }, { id: 'b', at: 45, span: 60 }] } as GuideChannel;
  expect(programmeAt(channel, 44)?.id).toBe('a');
  expect(programmeAt(channel, 45)?.id).toBe('b');
  expect(programmeAt(channel, 90)?.id).toBe('b');
});
test('preview coalesces rapid movement and cancels on leaving the guide', async () => {
  const tunes: string[] = [];
  const debounce = new PreviewDebounce(id => tunes.push(id), 10);
  debounce.select('one'); debounce.select('two'); debounce.select('three');
  await Bun.sleep(25);
  expect(tunes).toEqual(['three']);
  debounce.select('four'); debounce.cancel();
  await Bun.sleep(25);
  expect(tunes).toEqual(['three']);
});
test('time lookahead uses reusable windows and clamps to the local day', async () => {
  const { timeWindow } = await import('../src/widgets/guide/navigation');
  expect(timeWindow(400, 700)).toEqual({ from: 360, to: 720 });
  expect(timeWindow(410, 710)).toEqual(timeWindow(400, 700));
  expect(timeWindow(1400, 1600)).toEqual({ from: 1260, to: 1440 });
  expect(timeWindow(1400, 1700, 1440)).toEqual({ from: 0, to: 360 });
});
test('recycling retains visible programme slots and bounds the native pool while scrolling', async () => {
  const { ProgrammeSlots } = await import('../src/widgets/guide/navigation');
  const slots = new ProgrammeSlots();
  const first = slots.keys(['a', 'b', 'c']);
  const second = slots.keys(['b', 'c', 'd']);
  expect(second.slice(0, 2)).toEqual(first.slice(1));
  expect(second[2]).toBe(first[0]);
  for (let i = 0; i < 10000; i++) {
    const keys = slots.keys([String(i), String(i + 1), String(i + 2)]);
    expect(new Set(keys).size).toBe(3);
    expect(Math.max(...keys)).toBe(2);
  }
});
test('a fully recycled row keeps native child order instead of reversing every cell', async () => {
  const { ProgrammeSlots } = await import('../src/widgets/guide/navigation');
  const slots = new ProgrammeSlots();
  expect(slots.keys(['a', 'b', 'c', 'd'])).toEqual([0, 1, 2, 3]);
  expect(slots.keys(['e', 'f'])).toEqual([0, 1]);
  expect(slots.keys(['g', 'h', 'i', 'j'])).toEqual([0, 1, 2, 3]);
});
test('scrolling recycles row content and positions without rotating native child order', async () => {
  const { ProgrammeSlots } = await import('../src/widgets/guide/navigation');
  const pool = new ProgrammeSlots();
  expect(pool.ordered(['a', 'b', 'c'], id => id).map(slot => slot.key)).toEqual([0, 1, 2]);
  const next = pool.ordered(['b', 'c', 'd'], id => id);
  expect(next.map(slot => slot.key)).toEqual([0, 1, 2]);
  expect(next.map(slot => [slot.item, slot.index])).toEqual([['d', 2], ['b', 0], ['c', 1]]);
});

test('TV taps, long presses and swipes share directional navigation', async () => {
  const { remoteDirection } = await import('../src/widgets/guide/navigation');
  expect(remoteDirection('down')).toBe('ArrowDown');
  expect(remoteDirection('longDown')).toBe('ArrowDown');
  expect(remoteDirection('longRight')).toBe('ArrowRight');
  expect(remoteDirection('swipeUp')).toBe('ArrowUp');
  expect(remoteDirection('select')).toBeUndefined();
});
test('long programmes preserve the focused time rather than jumping to their start', async () => {
  const { programmeMinute } = await import('../src/widgets/guide/navigation');
  const programme = { at: 480, span: 360 };
  const minute = programmeMinute(programme, 780);
  expect(minute).toBe(780);
  expect(bandOffset(minute * 6, 1, 720 * 6, 180 * 6, 1440 * 6)).toBe(720 * 6);
  expect(programmeMinute(programme, 900)).toBeLessThan(840);
  expect(programmeMinute(programme, -1)).toBe(480);
});
test('programme focus IDs remain distinct across channels and delimiter characters', async () => {
  const { cellId } = await import('../src/widgets/guide/geometry');
  expect(cellId('shared-programme', 'one')).not.toBe(cellId('shared-programme', 'two'));
  expect(cellId('a|b', 'c')).not.toBe(cellId('b', 'c|a'));
});

test('Right advances from a focused programme whose listing was replaced while it held focus', async () => {
  const { guideTimeStep } = await import('../src/widgets/guide/focus-selection');
  const previous = { id: 'current', at: 30, span: 30 } as import('@vela/core').GuideProgramme;
  const next = { id: 'next', at: 1500, span: 30 } as import('@vela/core').GuideProgramme;
  const channel = {
    listingsLoaded: true,
    programmes: [{ ...previous, at: 1470 }, next],
  } as import('@vela/core').GuideChannel;
  expect(guideTimeStep(channel, previous, 1470, 1, 2880)).toEqual({ minute: next.at, programme: next });
});

test('Right requests listings beyond a focused programme omitted from the current window', async () => {
  const { guideTimeStep } = await import('../src/widgets/guide/focus-selection');
  const previous = { id: 'previous', at: 30, span: 30 } as import('@vela/core').GuideProgramme;
  const focused = { id: 'focused', at: 60, span: 90 } as import('@vela/core').GuideProgramme;
  const channel = { listingsLoaded: true, programmes: [previous] } as import('@vela/core').GuideChannel;

  expect(guideTimeStep(channel, focused, 60, 1, 1440)).toEqual({
    minute: 150, programme: null, after: focused.id, extend: false,
  });
  expect(guideTimeStep(channel, focused, 60, -1, 1440)?.programme).toBe(previous);
});

test('retained adjacent windows cover a target but a missing interval needs data', () => {
  expect(coversRange([{ from: 180, to: 360 }, { from: 0, to: 180 }], 90, 300)).toBe(true);
  expect(coversRange([{ from: 0, to: 120 }, { from: 180, to: 360 }], 90, 300)).toBe(false);
  expect(coversRange([], 0, 180)).toBe(false);
});


test('network lookahead follows the scroll direction in stable bounded batches', () => {
  const down = prefetchRows(200, 700, 4, 1);
  const up = prefetchRows(200, 700, 4, -1);
  expect(down.end - down.start).toBe(100);
  expect(down.end - 204).toBeGreaterThan(60);
  expect(200 - up.start).toBeGreaterThan(60);
  expect(prefetchRows(212, 700, 4, 1)).toEqual(down);
  expect(prefetchRows(0, 700, 4)).toEqual({ start: 0, end: 100 });
  expect(prefetchRows(698, 700, 4)).toEqual({ start: 600, end: 700 });
  expect(prefetchRows(0, 4, 4)).toEqual({ start: 0, end: 4 });
  expect(prefetchRows(0, 0, 4)).toEqual({ start: 0, end: 0 });
});
test('the guide leaves for the top bar by its Live TV destination and offers Back to top past a screenful', async () => {
  const { deepInGuide, guideEscapeKey, guideWayOut, liveDestinations } = await import('../src/widgets/guide/navigation');
  expect(liveDestinations([])).toEqual(['live:']);
  expect(liveDestinations(['tv-1'])).toEqual(['live:', 'library:tv-1']);
  expect(guideWayOut(['tv-1'])).toEqual(['live:', 'library:tv-1', 'only:more', 'toggle:more', 'home:']);
  expect(deepInGuide(0, 600)).toBe(false);
  expect(deepInGuide(600, 600)).toBe(false);
  expect(deepInGuide(601, 600)).toBe(true);
  expect(deepInGuide(5000, 0)).toBe(false);
  expect(guideEscapeKey('Escape')).toBe(true);
  expect(guideEscapeKey('Home')).toBe(true);
  expect(guideEscapeKey('ArrowUp')).toBe(false);
});

test('Android guide steps on the initial down and each platform repeat, skipping key-up', () => {
  const down = { eventKeyAction: 0, repeatCount: 0 };
  const up = { eventKeyAction: 1, repeatCount: 0 };
  expect([down, up].map(androidGuidePress)).toEqual(['start', 'release']);
  expect([down, { ...down, repeatCount: 1 }, { ...down, repeatCount: 2 }, up].map(androidGuidePress))
    .toEqual(['start', 'repeat', 'repeat', 'release']);
  expect(androidGuidePress({})).toBeUndefined();
});
