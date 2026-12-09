import { expect, test } from 'bun:test';
import type { Card, DetailModel } from '@vela/core';
import { captionInsets } from '../src/widgets/player/caption-area';
import { pausedCastBounds, pausedCastSource, pausedCastStripLayout } from '../src/widgets/player/paused-cast-model';

const defaults = { hideEpisodeStills: false, hideEpisodeSummaries: false, hideEpisodeNames: false };
const credit = { name: 'Nora Pike', portrait: '', role: 'Visitor' };

function detail(kind: Card['kind'], castPeople: DetailModel['castPeople'], progressSeconds = 0, played = false): DetailModel {
  return { title: [{ kind, progressSeconds, played } as Card], castPeople } as DetailModel;
}

test('episode credits take precedence over the show unless they are missing or would spoil an unwatched episode', () => {
  expect(pausedCastSource(detail('episode', [credit]), defaults)).toBe('title');
  expect(pausedCastSource(detail('episode', []), defaults)).toBe('show');
  for (const key of Object.keys(defaults)) {
    const spoilers = { ...defaults, [key]: true };
    expect(pausedCastSource(detail('episode', [credit]), spoilers)).toBe('show');
    expect(pausedCastSource(detail('episode', [credit], 10), spoilers)).toBe('title');
    expect(pausedCastSource(detail('episode', [credit], 0, true), spoilers)).toBe('title');
    expect(pausedCastSource(detail('movie', [credit]), spoilers)).toBe('title');
  }
});

test('the strip sits above transport and skip, and keeps the caption band clear', () => {
  const cast = pausedCastBounds(230, 12, 54, 44, 8, 54);
  expect(cast).toEqual({ top: 124, bottom: 168 });
  const picture = { left: 0, top: 0, right: 640, bottom: 360 };
  const inset = captionInsets(picture, picture, cast!.top);
  expect(picture.bottom - inset.bottom).toBe(114);
  expect(pausedCastBounds(Infinity, 0, 54, 44, 8, 0)).toBeUndefined();
  expect(pausedCastBounds(140, 12, 54, 44, 8, 54)).toBeUndefined();
});

test('cast on the lower tabletop pane leaves captions in the upper picture', () => {
  const cast = pausedCastBounds(395, 250, 54, 44, 8, 0);
  expect(cast).toEqual({ top: 343, bottom: 387 });
  const picture = { left: 0, top: 0, right: 640, bottom: 240 };
  expect(captionInsets(picture, picture, cast!.top)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
});

test('cast strip hugs 1 and 2 credits without spanning full width, and scrolls when credits exceed available width', () => {
  const one = pausedCastStripLayout(1, 1360, 184, 140, 208, 4, 3);
  expect(one).toEqual({
    creditWidth: 184, minCreditWidth: 140, maxCreditWidth: 208,
    stripWidth: 190, contentWidth: 190, scrollable: false,
  });

  const two = pausedCastStripLayout(2, 1360, 184, 140, 208, 4, 3);
  expect(two).toEqual({
    creditWidth: 184, minCreditWidth: 140, maxCreditWidth: 208,
    stripWidth: 378, contentWidth: 378, scrollable: false,
  });

  const many = pausedCastStripLayout(12, 1360, 184, 140, 208, 4, 3);
  expect(many).toEqual({
    creditWidth: 184, minCreditWidth: 140, maxCreditWidth: 208,
    stripWidth: 1360, contentWidth: 2258, scrollable: true,
  });
});

test('cast credit width clamps to min, max, and narrow viewports', () => {
  const belowMin = pausedCastStripLayout(1, 1000, 80, 140, 208, 4, 3);
  expect(belowMin.creditWidth).toBe(140);
  expect(belowMin.stripWidth).toBe(146);

  const aboveMax = pausedCastStripLayout(1, 1000, 400, 140, 208, 4, 3);
  expect(aboveMax.creditWidth).toBe(208);
  expect(aboveMax.stripWidth).toBe(214);

  const narrow = pausedCastStripLayout(1, 140, 158, 120, 176, 4, 3);
  expect(narrow.creditWidth).toBe(134);
  expect(narrow.maxCreditWidth).toBe(134);
  expect(narrow.stripWidth).toBe(140);
  expect(narrow.scrollable).toBe(false);

  const ultraNarrow = pausedCastStripLayout(1, 100, 158, 120, 176, 4, 3);
  expect(ultraNarrow.creditWidth).toBe(94);
  expect(ultraNarrow.minCreditWidth).toBe(94);
  expect(ultraNarrow.maxCreditWidth).toBe(94);
  expect(ultraNarrow.stripWidth).toBe(100);

  expect(pausedCastStripLayout(0, 1360, 184, 140, 208, 4, 3).stripWidth).toBe(0);
  expect(pausedCastStripLayout(2, 0, 184, 140, 208, 4, 3).stripWidth).toBe(0);
});
