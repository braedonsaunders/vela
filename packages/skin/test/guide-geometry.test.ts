import { expect, test } from 'bun:test';
import type { GuideProgramme } from '@vela/core';
import { dayChipOffset, guideColumn, guideColumnMinute, guidePaints, guideRowGaps, guideRowProgrammes, guideScrollCommandReady, guideScrollLayoutReady, leftFor, liveGuideLeft, railWidth, rowHeight, nowPillOffset, openingGuideTop, openingLeft, programmeFocusFrame, programmeOverlapping, rebasedGuideLeft, rulerLabelVisible, visibleGuideRows } from '../src/widgets/guide/geometry';

test('a remembered filter matching nothing falls back to all channels, and a matching one does not', () => {
  const channel = (id: string, extra: object = {}) => ({ id, programmes: [], guideIds: [], favorite: false, listed: true, ...extra }) as unknown as import('@vela/core').GuideChannel;
  const rows = [channel('a', { favorite: true, guideIds: ['sports'] }), channel('b'), channel('c', { guideIds: ['films'] })];
  // No favourites left, a named Guide that is gone, and a group that is gone: All channels.
  expect(visibleGuideRows([channel('x'), channel('y')], 'favourites', '')).toEqual([channel('x'), channel('y')]);
  expect(visibleGuideRows(rows, 'all', 'gone-guide')).toBe(rows);
  expect(visibleGuideRows(rows, 'group:Gone', '')).toBe(rows);
  // Matches are kept as filtered.
  expect(visibleGuideRows(rows, 'favourites', '').map(c => c.id)).toEqual(['a']);
  expect(visibleGuideRows(rows, 'all', 'sports').map(c => c.id)).toEqual(['a']);
  expect(visibleGuideRows(rows, 'all', '')).toEqual(rows);
  // No channels at all stays empty.
  expect(visibleGuideRows([], 'favourites', '')).toEqual([]);
});

test('a scroll command waits for its own rows and a superseded command cannot run', () => {
  const jump = { serial: 4, animated: false };
  expect(guideScrollCommandReady(jump, 4, 3, true)).toBe(false);
  expect(guideScrollCommandReady(jump, 5, 4, true)).toBe(false);
  expect(guideScrollCommandReady(jump, undefined, 4, true)).toBe(false);
  expect(guideScrollCommandReady(jump, 4, 4, true)).toBe(true);
  expect(guideScrollCommandReady(jump, 4, 0, false)).toBe(true);
  expect(guideScrollCommandReady({ ...jump, animated: true }, 4, 0, true)).toBe(true);
});

test('Android timeline commands wait for both the viewport and the expanded canvas', () => {
  const day = 1440 * 6;
  const expanded = day * 2;
  expect(guideScrollLayoutReady(0, day, 496)).toBe(false);
  expect(guideScrollLayoutReady(day, day, 0)).toBe(false);
  expect(guideScrollLayoutReady(day, day, 496)).toBe(true);
  expect(guideScrollLayoutReady(day, expanded, 496)).toBe(false);
  expect(guideScrollLayoutReady(expanded, day, 496)).toBe(false);
  expect(guideScrollLayoutReady(expanded - 0.5, expanded, 496)).toBe(true);
});

test('a day chip is brought fully into a narrow strip and stays put when already visible', () => {
  expect(dayChipOffset(216, 70, 0, 104, 880)).toBe(182);
  expect(dayChipOffset(216, 70, 260, 104, 880)).toBe(216);
  expect(dayChipOffset(216, 70, 205, 104, 880)).toBe(205);
  expect(dayChipOffset(216, 70, 0, 900, 880)).toBe(0);
  expect(dayChipOffset(216, 70, 0, 45, 880)).toBe(216);
});

test('opening in the evening paints the landing viewport before the first scroll notification', () => {
  const evening = 19 * 60 + 15;
  const width = 230;
  const opening = leftFor(evening, width, 1440);
  expect(guideColumnMinute(-1, opening, 0)).toBe(1050);
  expect(guideColumnMinute(guideColumn(opening * 6, 6), opening, 0)).toBe(1050);
  expect(guideColumn(-8, 6)).toBe(0);
});

test('the first frame of a prepended day keeps the current programme inside the paint window', () => {
  const before = guideColumnMinute(36, 1080, 0);
  const after = guideColumnMinute(36, 2520, 1440);
  expect(after - before).toBe(1440);
  expect(guideColumnMinute(guideColumn((1080 + 1440) * 6, 6), 2520, 0)).toBe(after);
});

test('the first measured viewport fills around channel 3 and at the end of a page', () => {
  const row = 96, height = row * 5;
  expect(openingGuideTop(2, row, 100, height)).toBe(row);
  expect(openingGuideTop(99, row, 100, height)).toBe(95 * row);
  expect(openingGuideTop(2, row, 3, height)).toBe(0);
});

test('live opens at the preceding half-hour and a prepend preserves its clock time', () => {
  const now = 18 * 60 + 47;
  const firstLeft = liveGuideLeft(now);
  expect(firstLeft).toBe(18 * 60);
  expect(now - firstLeft).toBe(47);
  expect(liveGuideLeft(12)).toBe(0);
  expect(rebasedGuideLeft(firstLeft, 0, 180, 1440)).toBe(firstLeft);
  const before = 1440;
  expect(rebasedGuideLeft(firstLeft, before, 180, 2880)).toBe(firstLeft + before);
  expect(now + before - rebasedGuideLeft(firstLeft, before, 180, 2880)).toBe(47);
});

test('a browsed clock time is preserved across a shorter DST day and zoom change', () => {
  const shortDay = 1380;
  expect(rebasedGuideLeft(12, shortDay, 270, 2820)).toBe(shortDay + 12);
  expect(rebasedGuideLeft(shortDay + 12, -shortDay, 120, 1440)).toBe(12);
});

test('the midnight boundary belongs to the new programme on each row', () => {
  for (const today of [0, 1440, 2880]) {
    const ended = { at: today - 2, span: 2 };
    const airing = { at: today, span: 140 };
    const channel = { programmes: [ended, airing] } as import('@vela/core').GuideChannel;
    expect(programmeOverlapping(channel, today)).toBe(channel.programmes[1]);
    expect(programmeOverlapping(channel, today + 30)).toBe(channel.programmes[1]);
    expect(programmeOverlapping(channel, today + 92)).toBe(channel.programmes[1]);
  }
});

test('TV guide gives channels more room without changing desktop or phone geometry', () => {
  expect(rowHeight(false, true)).toBeGreaterThan(rowHeight(false));
  expect(railWidth(false, true)).toBeGreaterThan(railWidth(false));
  expect(rowHeight(true)).toBe(68);
  expect(railWidth(true)).toBe(84);
});
test('only programmes crossing the viewport edge animate their labels', async () => {
  const { labelFollows } = await import('../src/widgets/guide/geometry');
  expect(labelFollows(60, 90, 100)).toBe(true);
  expect(labelFollows(110, 30, 100)).toBe(true);
  expect(labelFollows(160, 30, 100)).toBe(false);
  expect(labelFollows(40, 30, 100)).toBe(false);
});
test('empty intervals retain their time between channels instead of choosing a distant programme', async () => {
  const { programmeGap } = await import('../src/widgets/guide/geometry');
  const channel = { programmes: [{ at: 60, span: 60 }, { at: 480, span: 60 }] } as import('@vela/core').GuideChannel;
  expect(programmeOverlapping(channel, 300)).toBeUndefined();
  expect(programmeGap(channel, 300, 1440)).toEqual({ at: 120, span: 360 });
  expect(programmeGap(channel, 540, 1440)).toEqual({ at: 540, span: 900 });
  expect(programmeGap(channel, 0, 1440)).toEqual({ at: 0, span: 60 });
  expect(programmeGap(channel, 90, 1440)).toBeUndefined();
});
test('gap targets cannot collide with programme targets on another channel', async () => {
  const { cellId, gapId } = await import('../src/widgets/guide/geometry');
  expect(cellId('120', 'gap-one')).not.toBe(gapId('one', 120));
});

test('the now clock stays complete at either ruler edge without moving the time coordinate', () => {
  expect(nowPillOffset(1, 400, 80)).toBe(4);
  expect(nowPillOffset(399, 400, 80)).toBe(316);
  expect(nowPillOffset(200, 400, 80)).toBe(160);
  expect(nowPillOffset(150, 400, 80)).toBe(110);
});
test('a ruler still measuring its viewport never produces a negative pill position', () => {
  expect(nowPillOffset(0, 0, 80)).toBe(4);
  expect(nowPillOffset(20, 60, 80)).toBe(4);
});

test('the ruler hides only time labels covered by the now chip', () => {
  expect(rulerLabelVisible(100, 70, 120, 88)).toBe(false);
  expect(rulerLabelVisible(20, 70, 120, 88)).toBe(true);
  expect(rulerLabelVisible(220, 70, 120, 88)).toBe(true);
});


test('focus crops a programme crossing the rail and leaves a shadow gutter on both edges', () => {
  for (const [left, width] of [[-500, 800], [0, 180], [300, 400], [-500, 2000]]) {
    for (const lift of [1, 1.02, 1.045, 1.08]) {
      const frame = programmeFocusFrame(left!, width!, 0, 600, lift);
      const centre = frame.left + frame.width / 2 + frame.translateX;
      expect(centre - frame.width * frame.scaleX / 2).toBeGreaterThanOrEqual(6 - 0.00001);
      expect(centre + frame.width * frame.scaleX / 2).toBeLessThanOrEqual(594.00001);
      expect(frame.scaleY).toBeLessThanOrEqual(1.045);
    }
  }
});
test('cropping follows a scrolled time window and handles narrow visible tails', () => {
  const frame = programmeFocusFrame(100, 410, 500, 600, 1.045);
  expect(frame.left).toBe(506);
  expect(frame.width).toBe(4);
  const wide = programmeFocusFrame(100, 2000, 500, 600, 1.045);
  expect(wide.left).toBe(506);
  expect(wide.width).toBe(588);
  expect(wide.scaleX).toBe(1);
});

test('a raised programme never reaches over the programme beside it', () => {
  // Cells start 2 px inside their times, so 4 px of page lie between two of them.
  for (const width of [30, 90, 300]) {
    const frame = programmeFocusFrame(200, width, 0, 900, 1.045);
    const grown = frame.width * (frame.scaleX - 1) / 2;
    expect(grown).toBeGreaterThan(0);
    expect(grown).toBeLessThanOrEqual(2.0001);
  }
});

test('the capped vertical lift leaves room for the compact shadow at the first and last row', () => {
  for (const height of [68, 72, 96]) {
    const body = height - 11;
    const expansion = body * (programmeFocusFrame(0, 200, 0, 600, 1.1).scaleY - 1) / 2;
    expect(5 - expansion - 2).toBeGreaterThan(0);
    expect(5 + body + expansion + 2).toBeLessThan(height);
  }
});

test('offscreen slots collapse without removing the keyboard focus target', () => {
  expect(programmeFocusFrame(-300, 100, 0, 600, 1.045).scaleX).toBe(0);
  expect(programmeFocusFrame(900, 100, 0, 600, 1.045).scaleX).toBe(0);
  expect(programmeFocusFrame(0, 100, 0, 0, 1.045).width).toBe(0);
});

test('partially scrolled boundary rows lift inside the vertical viewport', () => {
  for (const top of [-80, -30, 5, 450, 490]) {
    const frame = programmeFocusFrame(top, 85, 0, 500, 1.045, 3);
    const centre = frame.left + frame.width / 2 + frame.translateX;
    expect(centre - frame.width * frame.scaleX / 2).toBeGreaterThanOrEqual(2.99999);
    expect(centre + frame.width * frame.scaleX / 2).toBeLessThanOrEqual(497.00001);
  }
});

test('a native jump retains the old and new programme windows without mounting the gap', () => {
  const window = { from: 1580, to: 1700, previous: { from: 0, to: 120 } };
  expect(guidePaints(window, 90, 135)).toBe(true);
  expect(guidePaints(window, 1560, 1620)).toBe(true);
  expect(guidePaints(window, 120, 1580)).toBe(false);
  expect(guidePaints({ from: window.from, to: window.to }, 90, 135)).toBe(false);
});

test('a listings refresh keeps the focused programme in time order until focus moves', () => {
  const programme = (id: string, at: number) => ({ id, at, span: 30 }) as GuideProgramme;
  const earlier = programme('earlier', 0);
  const focused = programme('focused', 30);
  const later = programme('later', 60);
  const destination = programme('destination', 90);
  const window = { from: 60, to: 90 };
  const refreshed = [earlier, later, destination];

  expect(guideRowProgrammes(refreshed, window, earlier.id, destination.id, focused))
    .toEqual([earlier, focused, later, destination]);
  expect(guideRowProgrammes(refreshed, window, later.id, destination.id))
    .toEqual([later, destination]);
  const updated = { ...focused, span: 25 };
  expect(guideRowProgrammes([earlier, updated, later, destination], window, later.id, undefined, focused))
    .toEqual([updated, later]);
});

test('a gap keeps its host until blur when the next listings reshape the row', () => {
  const focused = { at: 60, span: 30 };
  const earlier = { at: 0, span: 30 };
  const resized = { at: 60, span: 15 };

  expect(guideRowGaps(undefined, focused)).toEqual([focused]);
  expect(guideRowGaps(earlier, focused)).toEqual([earlier, focused]);
  expect(guideRowGaps(resized, focused)).toEqual([resized]);
  expect(guideRowGaps(earlier)).toEqual([earlier]);
  expect(guideRowGaps()).toEqual([]);
});

test('an open guide menu ends above the bottom of the screen', async () => {
  const { menuRoom } = await import('../src/widgets/guide/geometry');
  expect(menuRoom(320, 844, 478)).toBe(320);
  expect(menuRoom(320, 740, 428)).toBe(300);
  expect(menuRoom(320, 390, 121)).toBe(257);
  // Never less than a few rows, which scroll.
  expect(menuRoom(320, 390, 340)).toBe(120);
});

test('an opening guide shows the time it opens on, wherever its grid stood', () => {
  // A lab Apple TV opened at 6:38 with three hours across, at 10:44.
  expect(openingLeft(398, 644, 180, 1440)).toBe(584);
  // Already in view, near either edge: it stays.
  expect(openingLeft(584, 644, 180, 1440)).toBe(584);
  expect(openingLeft(644, 644, 180, 1440)).toBe(644);
  expect(openingLeft(464, 644, 180, 1440)).toBe(584);
  expect(openingLeft(0, 1430, 180, 1440)).toBe(1260);
});
