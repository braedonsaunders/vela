import { expect, test } from 'bun:test';
import type { Card, DetailModel } from '@vela/core';
import { tvPixelScale } from '../src/tv-pixel-scale';
import { tvControlScale } from '../src/tv-scale';
import { captionInsets } from '../src/widgets/player/caption-area';
import {
  mergeCastPeople,
  pausedAccessoryBounds,
  pausedAccessoryRowHeight,
  pausedAccessoryVisibility,
  pausedCastBounds,
  pausedCastStripLayout,
  pausedRailsEligible,
  type PausedAccessoryTab,
} from '../src/widgets/player/paused-cast-model';
import { bottomBarPadding, bottomBarReach, phoneControlLayout } from '../src/widgets/player/phone-layout';

const defaults = { hideEpisodeStills: false, hideEpisodeSummaries: false, hideEpisodeNames: false };
const credit = { name: 'Nora Pike', portrait: '', role: 'Visitor' };

function detail(kind: Card['kind'], castPeople: DetailModel['castPeople'], progressSeconds = 0, played = false): DetailModel {
  return { title: [{ kind, progressSeconds, played } as Card], castPeople } as DetailModel;
}

test('episode cast lists show regulars in billing order followed by guests in credit order', () => {
  const first = { ...credit, id: '1', name: 'First Regular' };
  const second = { ...credit, id: '2', name: 'Second Regular' };
  const guest = { ...credit, id: '3', name: 'Another Guest' };
  const show = detail('show', [first, second]);
  expect(mergeCastPeople(detail('episode', [credit, guest]), show, defaults)).toEqual([first, second, credit, guest]);
  expect(mergeCastPeople(detail('episode', []), show, defaults)).toBe(show.castPeople);
});

test('episode cast deduplicates IDs and uses normalized names when either credit has no ID', () => {
  const first = { ...credit, id: '1', name: 'First Regular' };
  const second = { ...credit, name: 'Éva Cole' };
  const sameNameDifferentId = { ...first, id: '2' };
  const episode = detail('episode', [
    { ...first, name: 'Different billing' },
    { ...first, id: undefined, name: ' first   REGULAR ' },
    { ...second, id: '3', name: ' E\u0301VA  COLE ' },
    sameNameDifferentId,
    credit,
    { ...credit, name: 'nora pike' },
  ]);
  expect(mergeCastPeople(episode, detail('show', [first, second]), defaults))
    .toEqual([first, second, sameNameDifferentId, credit]);
});

test('spoiler settings show only the show billing until the episode has been started or watched', () => {
  const regular = { ...credit, name: 'Regular' };
  const show = detail('show', [regular]);
  for (const key of Object.keys(defaults)) {
    const spoilers = { ...defaults, [key]: true };
    expect(mergeCastPeople(detail('episode', [credit]), show, spoilers)).toBe(show.castPeople);
    expect(mergeCastPeople(detail('episode', [credit]), undefined, spoilers)).toEqual([]);
    expect(mergeCastPeople(detail('episode', [credit], 10), show, spoilers)).toEqual([regular, credit]);
    expect(mergeCastPeople(detail('episode', [credit], 0, true), show, spoilers)).toEqual([regular, credit]);
  }
});

test('episode credits are visible while show detail is unavailable', () => {
  const episode = detail('episode', [credit]);
  expect(mergeCastPeople(episode, undefined, defaults)).toBe(episode.castPeople);
  expect(mergeCastPeople(episode, detail('show', []), defaults)).toBe(episode.castPeople);
});

test('movies keep their own credits even when show credits and spoiler settings are supplied', () => {
  const movie = detail('movie', [credit, credit]);
  const show = detail('show', [{ ...credit, name: 'Regular' }]);
  expect(mergeCastPeople(movie, show, { ...defaults, hideEpisodeNames: true })).toBe(movie.castPeople);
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

test('paused cast stays visible through transient seek states during a preview', () => {
  for (const state of ['buffering', 'loading', 'recovering'] as const) {
    expect(pausedAccessoryVisibility(state, true, true, true, false)).toEqual({ cast: true, info: false });
    expect(pausedAccessoryVisibility(state, false, false, true, false)).toEqual({ cast: false, info: false });
    expect(pausedAccessoryVisibility(state, true, true, false, false)).toEqual({ cast: false, info: false });
  }
  for (const state of ['playing', 'ended', 'failed', 'idle'] as const) {
    expect(pausedAccessoryVisibility(state, true, true, true, false)).toEqual({ cast: false, info: false });
  }
});

test('pinned stats reserve the pause info slot while leaving the cast eligible', () => {
  expect(pausedAccessoryVisibility('paused', false, false, true, true)).toEqual({ cast: true, info: false });
});

test('pausedAccessoryBounds returns a single row whose height never exceeds one row whichever rail is active', () => {
  const width = 960;
  const height = 540;
  const layout = phoneControlLayout(width, height, false, true);
  const look = {
    small: layout.compact,
    short: layout.short,
    size: (px: number) => Math.round(px * tvControlScale(height)),
    factLineHeight: Math.ceil(18 * tvPixelScale(width, height)),
  };
  const controlsTop = height - bottomBarReach(100, bottomBarPadding(look, 0));
  const headerHeight = look.size(108);
  const oneRowHeight = pausedAccessoryRowHeight(look);

  const tabs: PausedAccessoryTab[] = ['info', 'chapters', 'playQueue', 'cast'];
  const rects = tabs.map(tab => pausedAccessoryBounds(look, controlsTop, 0, headerHeight, true, tab));

  for (let i = 0; i < tabs.length; i++) {
    const result = rects[i]!;
    expect(result.activeTab).toBe(tabs[i]!);
    expect(result.row).toBeDefined();
    expect(result.rowHeight).toBe(oneRowHeight);
    // Accessory height never exceeds a single row regardless of active rail.
    expect(result.row!.bottom - result.row!.top).toBe(oneRowHeight);
    expect(result.row!.top).toBeGreaterThanOrEqual(headerHeight);
    // Every rail occupies the exact same single row directly above the timeline/skip slot.
    expect(result.row).toEqual(rects[0]!.row);
  }

  // No active tab yields no row at all.
  const none = pausedAccessoryBounds(look, controlsTop, 0, headerHeight, true, null);
  expect(none.row).toBeUndefined();
  expect(none.activeTab).toBeNull();
});

test('short phone frames fit the single row when space allows and drop it when header room is exhausted', () => {
  const look = { small: true, short: true, size: (px: number) => px, factLineHeight: 16 };
  const fits = pausedAccessoryBounds(look, 177, 0, 54, true, 'info');
  expect(fits.row).toEqual({ top: 63, bottom: 115 });
  expect(fits.row!.bottom - fits.row!.top).toBe(fits.rowHeight);
  expect(fits.activeTab).toBe('info');

  const tooTight = pausedAccessoryBounds(look, 150, 0, 54, true, 'chapters');
  expect(tooTight.row).toBeUndefined();
  expect(tooTight.activeTab).toBeNull();
});

test('single row height stays compact on phone and card-sized (~56-64px) on TV/desktop', () => {
  const desktop = pausedAccessoryRowHeight({ small: false, short: false, size: px => px, factLineHeight: 16 });
  const phone = pausedAccessoryRowHeight({ small: true, short: false, size: px => px, factLineHeight: 16 });
  const shortPhone = pausedAccessoryRowHeight({ small: true, short: true, size: px => px, factLineHeight: 16 });
  expect(desktop).toBeGreaterThanOrEqual(56);
  expect(desktop).toBeLessThanOrEqual(64);
  expect(phone).toBeLessThan(desktop);
  expect(shortPhone).toBeLessThanOrEqual(phone);
});

test('pausedRailsEligible follows PausedInfo visibility and stays off live TV', () => {
  const paused = pausedAccessoryVisibility('paused', false, false, true, false);
  const scrubbing = pausedAccessoryVisibility('paused', true, true, true, false);
  const statsPinned = pausedAccessoryVisibility('paused', false, false, true, true);
  expect(pausedRailsEligible(true, paused, false)).toBe(true);
  expect(pausedRailsEligible(false, paused, false)).toBe(false);
  expect(pausedRailsEligible(true, paused, true)).toBe(false);
  expect(pausedRailsEligible(true, scrubbing, false)).toBe(false);
  expect(pausedRailsEligible(true, statsPinned, false)).toBe(false);
});
