// Pure state, normal-card geometry, thumbnail ordering and TV focus-graph model
// for the single-row paused overlay slot (Info | Chapters | Up next | Cast).
import type { Card } from '@vela/core';
import {
  pausedCastStripLayout,
  type PausedAccessoryTab,
  type PausedCastStripLayout,
} from './paused-cast-model';
import type { ChapterMark } from './present';
import { SCRUBBER_TEST_ID } from './remote-actions';

export type PausedTabKind = PausedAccessoryTab;
export type PausedCardTabKind = Exclude<PausedTabKind, 'info'>;
export type PausedRailKind = 'chapters' | 'playQueue';
export type PausedRowDirection = 'up' | 'down' | 'left' | 'right';

export const PAUSED_ROW_TEST_ID = 'player-paused-row';
export const PAUSED_TAB_TOGGLE_TEST_ID = 'player-paused-tab-toggle';
export const PAUSED_INFO_TEST_ID = 'player-paused-info';
export const PAUSED_CHAPTERS_TEST_ID = 'player-paused-chapters';
export const PAUSED_PLAY_QUEUE_TEST_ID = 'player-paused-play-queue';
export const PAUSED_CAST_TEST_ID = 'player-paused-cast';

export const PAUSED_TAB_TEST_ID: Record<PausedTabKind, string> = {
  info: 'player-paused-tab-info',
  chapters: 'player-paused-tab-chapters',
  playQueue: 'player-paused-tab-play-queue',
  cast: 'player-paused-tab-cast',
};

export const PAUSED_ROW_CARD_PREFIX: Record<PausedCardTabKind, string> = {
  chapters: 'player-paused-chapters-card-',
  playQueue: 'player-paused-play-queue-card-',
  cast: 'player-paused-cast-card-',
};

/** Compact horizontal card widths that comfortably fit a 16:9 thumbnail + metadata + title in one row. */
export const PAUSED_RAIL_CARD_WIDTH = {
  small: 184,
  regular: 224,
} as const;

export const PAUSED_RAIL_CARD_MIN_WIDTH = {
  small: 156,
  regular: 184,
} as const;

export const PAUSED_RAIL_CARD_MAX_WIDTH = {
  small: 216,
  regular: 256,
} as const;

/** Keep chapter trickplay fetches within TrickplayCache's 4-sheet retention window so sheets never thrash. */
export const MAX_CHAPTER_THUMB_SHEETS = 4;

/** Normal card radii (never pill-shaped) so text, tab labels and 16:9 thumbnails stay inside the padding. */
export const PAUSED_ROW_MAX_RADIUS = 14;
export const PAUSED_CARD_MAX_RADIUS = 10;
export const PAUSED_THUMB_MAX_RADIUS = 6;

export interface PausedRailGeometry {
  rowRadius: number;
  cardRadius: number;
  thumbRadius: number;
  rowPadding: number;
  cardInset: number;
}

/**
 * Derive single-row container, card and thumbnail corner radii from the skin's normal card radius
 * (`ui.radiusCard`, clamped so cards never turn into pills and text clears the curve).
 */
export function pausedRailGeometry(radiusCard: number, size: (px: number) => number): PausedRailGeometry {
  const safe = Math.max(0, radiusCard);
  const rowRadius = Math.min(safe, size(PAUSED_ROW_MAX_RADIUS));
  const cardRadius = Math.min(safe, size(PAUSED_CARD_MAX_RADIUS));
  const thumbRadius = Math.min(safe, size(PAUSED_THUMB_MAX_RADIUS));
  const rowPadding = size(4);
  const cornerClear = Math.ceil(cardRadius * (1 - Math.SQRT1_2));
  const cardInset = Math.max(size(10), cornerClear + size(6));
  return { rowRadius, cardRadius, thumbRadius, rowPadding, cardInset };
}

/** Available paused tabs in left-to-right order: Info, Chapters, Up next (playQueue), Cast. Only tabs with content appear. */
export function pausedTabOrder(available: {
  info: boolean;
  chapters: boolean;
  playQueue: boolean;
  cast: boolean;
}): PausedTabKind[] {
  const tabs: PausedTabKind[] = [];
  if (available.info) tabs.push('info');
  if (available.chapters) tabs.push('chapters');
  if (available.playQueue) tabs.push('playQueue');
  if (available.cast) tabs.push('cast');
  return tabs;
}

/**
 * Resolve the single active tab for the paused row.
 * Default is `'info'` whenever available; otherwise falls back to the first available tab (e.g. `'cast'` during scrub preview).
 */
export function resolvePausedTab(
  selected: PausedTabKind | null,
  tabs: readonly PausedTabKind[],
): PausedTabKind | null {
  if (!tabs.length) return null;
  if (selected && tabs.includes(selected)) return selected;
  return tabs.includes('info') ? 'info' : tabs[0]!;
}

/** Cycle to the next available tab when the viewer presses Select on the row-start tab switcher. */
export function nextPausedTab(
  tabs: readonly PausedTabKind[],
  current: PausedTabKind | null,
): PausedTabKind | null {
  if (!tabs.length) return null;
  if (!current) return tabs[0]!;
  const at = tabs.indexOf(current);
  return at < 0 ? tabs[0]! : tabs[(at + 1) % tabs.length]!;
}

/** The chapter playing: the last one that starts at or before the position. */
export function chapterAt(chapters: readonly ChapterMark[], position: number): number {
  let index = 0;
  chapters.forEach((c, i) => {
    if (c.seconds <= position) index = i;
  });
  return index;
}

/** Played fraction (0 to 1) within chapter `index` when it is playing. */
export function chapterProgress(chapters: readonly ChapterMark[], index: number, position: number, duration: number): number {
  const chapter = chapters[index];
  if (!chapter) return 0;
  const end = chapters[index + 1]?.seconds ?? duration;
  if (end <= chapter.seconds) return 0;
  return Math.max(0, Math.min(1, (position - chapter.seconds) / (end - chapter.seconds)));
}

/**
 * Combine the upcoming episode list with the resolved Up Next successor so the Play Queue tab
 * only appears for episodes that have a next episode and always leads with it.
 */
export function playQueueEpisodes(episodes: readonly Card[] | undefined, next: Card | null | undefined): Card[] {
  if (next === null) return [];
  const list = (episodes ?? []).filter(item => item.kind === 'episode');
  if (next && next.kind === 'episode') {
    return [next, ...list.filter(item => item.id !== next.id)];
  }
  return next ? [] : list;
}

/** Show the paused Chapters tab only when the title actually has multiple chapters to jump between. */
export function hasPausedChapters(chapters: readonly ChapterMark[]): boolean {
  return chapters.length >= 2;
}

/** Show the paused Play Queue (Up next) tab only when upcoming episodes exist. */
export function hasPausedPlayQueue(episodes: readonly Card[] | undefined): boolean {
  return (episodes?.length ?? 0) > 0;
}

/** Episode artwork preference for Play Queue cards (matching Up Next). */
export function playQueueArtwork(episode: Pick<Card, 'thumbnail' | 'backdrop' | 'poster'>): string {
  return episode.thumbnail || episode.backdrop || episode.poster || '';
}

/** Episode metadata line ("S1 · E4 · 42m", or whichever parts are present). */
export function playQueueMeta(
  episode: Pick<Card, 'seasonNumber' | 'episodeNumber' | 'seasonNumberLabel' | 'episodeNumberLabel' | 'durationLabel'>,
  formatNumber: (season: string | number, episode: string | number) => string,
): string {
  const season = episode.seasonNumberLabel || (episode.seasonNumber > 0 ? episode.seasonNumber : '');
  const number = episode.episodeNumberLabel || (episode.episodeNumber > 0 ? episode.episodeNumber : '');
  const code = season !== '' && number !== '' ? formatNumber(season, number) : '';
  return [code, episode.durationLabel].filter(Boolean).join(' · ');
}

export interface PausedRailLayout {
  cardWidth: number;
  minCardWidth: number;
  maxCardWidth: number;
  stripWidth: number;
  contentWidth: number;
  scrollable: boolean;
}

/** Size a paused card list to hug its cards up to the available width, scrolling horizontally past it. */
export function pausedRailStripLayout(
  count: number,
  availableWidth: number,
  cardWidth: number,
  minCardWidth: number,
  maxCardWidth: number,
  gap: number,
  padding: number,
): PausedRailLayout {
  const strip: PausedCastStripLayout = pausedCastStripLayout(
    count,
    availableWidth,
    cardWidth,
    minCardWidth,
    maxCardWidth,
    gap,
    padding,
  );
  return {
    cardWidth: strip.creditWidth,
    minCardWidth: strip.minCreditWidth,
    maxCardWidth: strip.maxCreditWidth,
    stripWidth: strip.stripWidth,
    contentWidth: strip.contentWidth,
    scrollable: strip.scrollable,
  };
}

/** Horizontal scroll offset that keeps card `index` comfortably visible inside a viewport of `viewportWidth`. */
export function railScrollOffset(
  index: number,
  count: number,
  cardWidth: number,
  gap: number,
  padding: number,
  viewportWidth: number,
): number {
  if (count <= 0 || cardWidth <= 0 || viewportWidth <= 0) return 0;
  const clamped = Math.max(0, Math.min(count - 1, index));
  const contentWidth = count * cardWidth + Math.max(0, count - 1) * gap + padding * 2;
  const maxScroll = Math.max(0, contentWidth - viewportWidth);
  if (maxScroll <= 0) return 0;
  const target = padding + clamped * (cardWidth + gap) - gap;
  return Math.max(0, Math.min(maxScroll, target));
}

/**
 * Order chapter indices outward from `current` so sequential trickplay reads fetch the playing
 * chapter and its immediate neighbours first.
 */
export function chapterThumbnailOrder(count: number, current: number): number[] {
  if (count <= 0) return [];
  const center = Math.max(0, Math.min(count - 1, current));
  const order: number[] = [center];
  for (let offset = 1; order.length < count; offset++) {
    if (center + offset < count) order.push(center + offset);
    if (center - offset >= 0) order.push(center - offset);
  }
  return order;
}

/** Card index focused when entering a card tab: remembered card, else current chapter (Chapters) or card 0. */
export function pausedRailEntryIndex(
  kind: PausedCardTabKind,
  count: number,
  remembered: number | undefined,
  currentChapter: number,
): number {
  if (count <= 0) return -1;
  const fallback = kind === 'chapters' ? currentChapter : 0;
  const chosen = remembered !== undefined ? remembered : fallback;
  return Math.max(0, Math.min(count - 1, chosen));
}

export function pausedRowCardId(kind: PausedCardTabKind, index: number): string {
  return `${PAUSED_ROW_CARD_PREFIX[kind]}${index}`;
}

export function parsePausedRowCardId(testId: string | null | undefined): { kind: PausedCardTabKind; index: number } | null {
  if (!testId) return null;
  for (const kind of ['chapters', 'playQueue', 'cast'] as const) {
    const prefix = PAUSED_ROW_CARD_PREFIX[kind];
    if (testId.startsWith(prefix)) {
      const raw = testId.slice(prefix.length);
      if (/^\d+$/.test(raw)) return { kind, index: Number(raw) };
    }
  }
  return null;
}

export interface PausedRowKeyState {
  activeTab: PausedTabKind | null;
  /** True when >1 tab has content and the row-start tab toggle is mounted. */
  hasTabToggle: boolean;
  /** Number of horizontal cards rendered in the active tab (0 for `info`). */
  cardCount: number;
  rememberedCard?: number;
  currentChapter: number;
}

export interface PausedRowKeyOutcome {
  consumed: boolean;
  target?: string;
}

/** Focus target when pressing Up from the scrubber into the single paused row. */
export function pausedRowEntryTarget(state: PausedRowKeyState): string | null {
  if (!state.activeTab) return null;
  if (state.activeTab === 'info') {
    return state.hasTabToggle ? PAUSED_TAB_TOGGLE_TEST_ID : null;
  }
  if (state.cardCount > 0) {
    const idx = pausedRailEntryIndex(state.activeTab, state.cardCount, state.rememberedCard, state.currentChapter);
    if (idx >= 0) return pausedRowCardId(state.activeTab, idx);
  }
  return state.hasTabToggle ? PAUSED_TAB_TOGGLE_TEST_ID : null;
}

/**
 * Resolve a ten-foot web D-pad press between the scrubber and the single paused row:
 * - Up from the scrubber focuses the row (tab toggle on Info, entry card on card tabs).
 * - Left/Right moves between the row-start tab toggle and cards, clamping at both ends.
 * - Down from the tab toggle or any card returns focus to the scrubber.
 * - Up inside the row clamps so it never leaks to volume/channel controls.
 */
export function pausedRowKeyMove(
  direction: PausedRowDirection,
  activeId: string | null | undefined,
  state: PausedRowKeyState,
): PausedRowKeyOutcome {
  if (!state.activeTab || !activeId) return { consumed: false };

  if (activeId === SCRUBBER_TEST_ID) {
    if (direction !== 'up') return { consumed: false };
    const target = pausedRowEntryTarget(state);
    return target ? { consumed: true, target } : { consumed: false };
  }

  if (activeId === PAUSED_TAB_TOGGLE_TEST_ID) {
    if (!state.hasTabToggle) return { consumed: false };
    if (direction === 'down') return { consumed: true, target: SCRUBBER_TEST_ID };
    if (direction === 'up' || direction === 'left') return { consumed: true };
    if (state.activeTab !== 'info' && state.cardCount > 0) {
      const idx = pausedRailEntryIndex(state.activeTab, state.cardCount, state.rememberedCard, state.currentChapter);
      if (idx >= 0) return { consumed: true, target: pausedRowCardId(state.activeTab, idx) };
    }
    return { consumed: true };
  }

  const parsed = parsePausedRowCardId(activeId);
  if (!parsed || parsed.kind !== state.activeTab || state.cardCount <= 0) return { consumed: false };

  if (direction === 'down') return { consumed: true, target: SCRUBBER_TEST_ID };
  if (direction === 'up') return { consumed: true };
  if (direction === 'left') {
    if (parsed.index > 0) return { consumed: true, target: pausedRowCardId(parsed.kind, parsed.index - 1) };
    return state.hasTabToggle ? { consumed: true, target: PAUSED_TAB_TOGGLE_TEST_ID } : { consumed: true };
  }
  return parsed.index + 1 < state.cardCount
    ? { consumed: true, target: pausedRowCardId(parsed.kind, parsed.index + 1) }
    : { consumed: true };
}
