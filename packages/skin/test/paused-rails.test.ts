import { expect, test } from 'bun:test';
import type { Card } from '@vela/core';
import {
  chapterAt,
  chapterProgress,
  chapterThumbnailOrder,
  hasPausedChapters,
  hasPausedPlayQueue,
  nextPausedTab,
  parsePausedRowCardId,
  PAUSED_CARD_MAX_RADIUS,
  PAUSED_ROW_MAX_RADIUS,
  PAUSED_TAB_TOGGLE_TEST_ID,
  PAUSED_THUMB_MAX_RADIUS,
  pausedRailEntryIndex,
  pausedRailGeometry,
  pausedRailStripLayout,
  pausedRowCardId,
  pausedRowEntryTarget,
  pausedRowKeyMove,
  pausedTabOrder,
  playQueueArtwork,
  playQueueEpisodes,
  playQueueMeta,
  railScrollOffset,
  resolvePausedTab,
} from '../src/widgets/player/paused-rails-model';
import type { ChapterMark } from '../src/widgets/player/present';

function ep(id: string, seasonNumber: number, episodeNumber: number, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind: 'episode',
    name: `Episode ${episodeNumber}`,
    seasonNumber,
    episodeNumber,
    seasonNumberLabel: String(seasonNumber),
    episodeNumberLabel: String(episodeNumber),
    durationLabel: '42m',
    thumbnail: `https://example.test/${id}-thumb.jpg`,
    backdrop: '',
    poster: '',
    ...extra,
  } as Card;
}

const chapters: ChapterMark[] = [
  { id: 'c0', name: 'Cold Open', seconds: 0, at: 0 },
  { id: 'c1', name: 'Titles', seconds: 120, at: 0.1 },
  { id: 'c2', name: 'Act One', seconds: 300, at: 0.25 },
  { id: 'c3', name: 'Act Two', seconds: 720, at: 0.6 },
  { id: 'c4', name: 'Credits', seconds: 1080, at: 0.9 },
];

test('paused Chapters tab requires at least two chapters', () => {
  expect(hasPausedChapters([])).toBe(false);
  expect(hasPausedChapters([chapters[0]!])).toBe(false);
  expect(hasPausedChapters(chapters.slice(0, 2))).toBe(true);
});

test('chapterProgress computes playing fraction within middle and final chapters', () => {
  expect(chapterAt(chapters, 210)).toBe(1);
  expect(chapterProgress(chapters, 1, 210, 1200)).toBeCloseTo(0.5);
  expect(chapterProgress(chapters, 4, 1140, 1200)).toBeCloseTo(0.5);
  expect(chapterProgress(chapters, 0, -5, 1200)).toBe(0);
  expect(chapterProgress(chapters, 0, 500, 1200)).toBe(1);
  expect(chapterProgress(chapters, 99, 100, 1200)).toBe(0);
});

test('playQueueEpisodes hides when there is no next episode and leads with next otherwise', () => {
  const e2 = ep('e2', 1, 2);
  const e3 = ep('e3', 1, 3);
  const e4 = ep('e4', 1, 4);
  const film = { ...e2, id: 'm2', kind: 'movie' } as Card;

  expect(playQueueEpisodes([e2, e3], null)).toEqual([]);
  expect(playQueueEpisodes([e2, e3], film)).toEqual([]);
  expect(playQueueEpisodes([], e2)).toEqual([e2]);
  expect(playQueueEpisodes([e3, e2, e4], e2)).toEqual([e2, e3, e4]);
  expect(playQueueEpisodes([e2, e3], undefined)).toEqual([e2, e3]);
  expect(hasPausedPlayQueue([])).toBe(false);
  expect(hasPausedPlayQueue([e2])).toBe(true);
});

test('playQueueArtwork and playQueueMeta format episode stills, S/E code and runtime', () => {
  const fmt = (s: string | number, e: string | number) => `S${s} · E${e}`;
  expect(playQueueArtwork(ep('e2', 1, 2))).toBe('https://example.test/e2-thumb.jpg');
  expect(playQueueArtwork(ep('e2', 1, 2, { thumbnail: '', backdrop: 'https://example.test/bg.jpg' }))).toBe('https://example.test/bg.jpg');
  expect(playQueueArtwork(ep('e2', 1, 2, { thumbnail: '', backdrop: '', poster: 'https://example.test/p.jpg' }))).toBe('https://example.test/p.jpg');
  expect(playQueueArtwork(ep('e2', 1, 2, { thumbnail: '', backdrop: '', poster: '' }))).toBe('');

  expect(playQueueMeta(ep('e2', 1, 4, { durationLabel: '44m' }), fmt)).toBe('S1 · E4 · 44m');
  expect(playQueueMeta(ep('e2', 1, 4, { durationLabel: '' }), fmt)).toBe('S1 · E4');
  expect(playQueueMeta(ep('e2', 0, 0, { seasonNumberLabel: '', episodeNumberLabel: '', durationLabel: '44m' }), fmt)).toBe('44m');
});

test('only one paused tab is active at a time, defaults to Info, includes only populated tabs, and cycles cleanly', () => {
  const all = pausedTabOrder({ info: true, chapters: true, playQueue: true, cast: true });
  expect(all).toEqual(['info', 'chapters', 'playQueue', 'cast']);

  // Only tabs with content appear.
  const partial = pausedTabOrder({ info: true, chapters: false, playQueue: true, cast: false });
  expect(partial).toEqual(['info', 'playQueue']);

  // Default is always Info when present; exactly one tab is resolved.
  expect(resolvePausedTab(null, all)).toBe('info');
  expect(resolvePausedTab('chapters', all)).toBe('chapters');
  expect(resolvePausedTab('cast', partial)).toBe('info');

  // When Info is unavailable (e.g. pinned stats or scrub preview), fall back to the first available tab.
  const castOnly = pausedTabOrder({ info: false, chapters: false, playQueue: false, cast: true });
  expect(castOnly).toEqual(['cast']);
  expect(resolvePausedTab(null, castOnly)).toBe('cast');
  expect(resolvePausedTab('chapters', [])).toBeNull();

  // Select on the row-start tab strip cycles through available tabs and wraps to Info.
  expect(nextPausedTab(all, 'info')).toBe('chapters');
  expect(nextPausedTab(all, 'chapters')).toBe('playQueue');
  expect(nextPausedTab(all, 'playQueue')).toBe('cast');
  expect(nextPausedTab(all, 'cast')).toBe('info');
  expect(nextPausedTab(partial, 'info')).toBe('playQueue');
  expect(nextPausedTab(partial, 'playQueue')).toBe('info');
  expect(nextPausedTab([], null)).toBeNull();
});

test('pausedRailGeometry uses normal card radii (never pill-shaped) with corner-safe text padding', () => {
  const identity = (px: number) => px;
  // Standard Cinematic card radius (14) and even an oversized radius clamp to crisp rectangular cards.
  const normal = pausedRailGeometry(14, identity);
  expect(normal.rowRadius).toBe(PAUSED_ROW_MAX_RADIUS);
  expect(normal.cardRadius).toBe(PAUSED_CARD_MAX_RADIUS);
  expect(normal.thumbRadius).toBe(PAUSED_THUMB_MAX_RADIUS);
  const cornerClear = Math.ceil(PAUSED_CARD_MAX_RADIUS * (1 - Math.SQRT1_2));
  expect(normal.cardInset).toBeGreaterThanOrEqual(cornerClear + 6);

  expect(pausedRailGeometry(999, identity)).toEqual(normal);

  const square = pausedRailGeometry(0, identity);
  expect(square).toEqual({
    rowRadius: 0,
    cardRadius: 0,
    thumbRadius: 0,
    rowPadding: 4,
    cardInset: 10,
  });

  const tight = pausedRailGeometry(8, identity);
  expect(tight.rowRadius).toBe(8);
  expect(tight.cardRadius).toBe(8);
  expect(tight.thumbRadius).toBe(6);
});

test('pausedRailStripLayout hugs short lists and scrolls past available width', () => {
  const two = pausedRailStripLayout(2, 1200, 224, 184, 256, 8, 4);
  expect(two.cardWidth).toBe(224);
  expect(two.stripWidth).toBe(2 * 224 + 8 + 8);
  expect(two.scrollable).toBe(false);

  const ten = pausedRailStripLayout(10, 900, 224, 184, 256, 8, 4);
  expect(ten.stripWidth).toBe(900);
  expect(ten.scrollable).toBe(true);
  expect(railScrollOffset(0, 10, 224, 8, 4, 900)).toBe(0);
  expect(railScrollOffset(3, 10, 224, 8, 4, 900)).toBe(4 + 3 * (224 + 8) - 8);
  expect(railScrollOffset(9, 10, 224, 8, 4, 900)).toBe(ten.contentWidth - 900);
});

test('chapterThumbnailOrder radiates outward from the current chapter', () => {
  expect(chapterThumbnailOrder(0, 0)).toEqual([]);
  expect(chapterThumbnailOrder(5, 0)).toEqual([0, 1, 2, 3, 4]);
  expect(chapterThumbnailOrder(5, 2)).toEqual([2, 3, 1, 4, 0]);
  expect(chapterThumbnailOrder(5, 4)).toEqual([4, 3, 2, 1, 0]);
});

test('TV focus graph enters the single row on Up from scrubber, moves cards with Left/Right, reaches row-start toggle, and returns on Down', () => {
  expect(pausedRailEntryIndex('chapters', 5, undefined, 2)).toBe(2);
  expect(pausedRailEntryIndex('chapters', 5, 4, 2)).toBe(4);
  expect(pausedRailEntryIndex('playQueue', 4, undefined, 2)).toBe(0);
  expect(pausedRailEntryIndex('cast', 3, 9, 2)).toBe(2);

  // Default Info tab with switcher: Up from scrubber focuses the row-start tab toggle.
  const infoState = {
    activeTab: 'info' as const,
    hasTabToggle: true,
    cardCount: 0,
    currentChapter: 2,
  };
  expect(pausedRowEntryTarget(infoState)).toBe(PAUSED_TAB_TOGGLE_TEST_ID);
  expect(pausedRowKeyMove('up', 'player-scrub', infoState)).toEqual({
    consumed: true,
    target: PAUSED_TAB_TOGGLE_TEST_ID,
  });
  // Left/Right/Down on scrubber are untouched.
  expect(pausedRowKeyMove('left', 'player-scrub', infoState)).toEqual({ consumed: false });
  expect(pausedRowKeyMove('right', 'player-scrub', infoState)).toEqual({ consumed: false });
  expect(pausedRowKeyMove('down', 'player-scrub', infoState)).toEqual({ consumed: false });
  // On Info, Right on the toggle clamps (no cards); Down returns to scrubber; Up clamps.
  expect(pausedRowKeyMove('right', PAUSED_TAB_TOGGLE_TEST_ID, infoState)).toEqual({ consumed: true });
  expect(pausedRowKeyMove('left', PAUSED_TAB_TOGGLE_TEST_ID, infoState)).toEqual({ consumed: true });
  expect(pausedRowKeyMove('up', PAUSED_TAB_TOGGLE_TEST_ID, infoState)).toEqual({ consumed: true });
  expect(pausedRowKeyMove('down', PAUSED_TAB_TOGGLE_TEST_ID, infoState)).toEqual({
    consumed: true,
    target: 'player-scrub',
  });

  // Info alone (no other tabs): nothing focusable above scrubber.
  expect(pausedRowKeyMove('up', 'player-scrub', { ...infoState, hasTabToggle: false })).toEqual({ consumed: false });

  // Chapters tab active: Up from scrubber enters playing chapter; Right from toggle enters playing chapter.
  const chaptersState = {
    activeTab: 'chapters' as const,
    hasTabToggle: true,
    cardCount: 5,
    currentChapter: 2,
  };
  expect(pausedRowKeyMove('up', 'player-scrub', chaptersState)).toEqual({
    consumed: true,
    target: pausedRowCardId('chapters', 2),
  });
  expect(pausedRowKeyMove('right', PAUSED_TAB_TOGGLE_TEST_ID, chaptersState)).toEqual({
    consumed: true,
    target: pausedRowCardId('chapters', 2),
  });
  // Left from card 0 moves to the row-start tab toggle so Select switches tabs.
  expect(pausedRowKeyMove('left', pausedRowCardId('chapters', 0), chaptersState)).toEqual({
    consumed: true,
    target: PAUSED_TAB_TOGGLE_TEST_ID,
  });
  // Left/Right moves between cards and clamps at last card.
  expect(pausedRowKeyMove('right', pausedRowCardId('chapters', 0), chaptersState)).toEqual({
    consumed: true,
    target: pausedRowCardId('chapters', 1),
  });
  expect(pausedRowKeyMove('right', pausedRowCardId('chapters', 4), chaptersState)).toEqual({ consumed: true });
  // Down from any card returns to the scrubber; Up clamps inside the single row.
  expect(pausedRowKeyMove('down', pausedRowCardId('chapters', 2), chaptersState)).toEqual({
    consumed: true,
    target: 'player-scrub',
  });
  expect(pausedRowKeyMove('up', pausedRowCardId('chapters', 2), chaptersState)).toEqual({ consumed: true });

  // Cast alone (no tab toggle): Left from card 0 clamps rather than jumping to an unmounted toggle.
  const castOnlyState = {
    activeTab: 'cast' as const,
    hasTabToggle: false,
    cardCount: 2,
    currentChapter: 0,
  };
  expect(pausedRowKeyMove('up', 'player-scrub', castOnlyState)).toEqual({
    consumed: true,
    target: pausedRowCardId('cast', 0),
  });
  expect(pausedRowKeyMove('left', pausedRowCardId('cast', 0), castOnlyState)).toEqual({ consumed: true });

  // Card testID parsing covers chapters, playQueue and cast, rejecting invalid suffixes.
  expect(parsePausedRowCardId('player-paused-chapters-card-12')).toEqual({ kind: 'chapters', index: 12 });
  expect(parsePausedRowCardId('player-paused-play-queue-card-0')).toEqual({ kind: 'playQueue', index: 0 });
  expect(parsePausedRowCardId('player-paused-cast-card-3')).toEqual({ kind: 'cast', index: 3 });
  expect(parsePausedRowCardId('player-paused-chapters-card-x')).toBeNull();
});
