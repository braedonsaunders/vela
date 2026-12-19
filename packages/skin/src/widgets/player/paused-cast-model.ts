import type { Snapshot } from '@vela/player-api';
import type { DetailModel, EpisodeSpoilerSettings } from '@vela/core';
import { episodeSpoilersFor } from '../../episode-spoilers';
import type { PlayerLook } from './look';
import { PLAYER_BUTTON_WIDTH } from './phone-layout';
import { pausedInfoHeight } from './paused-info-model';

export const PAUSED_CAST_CREDIT_WIDTH = {
  small: 158,
  regular: 184,
} as const;

export const PAUSED_CAST_CREDIT_MIN_WIDTH = {
  small: 120,
  regular: 140,
} as const;

export const PAUSED_CAST_CREDIT_MAX_WIDTH = {
  small: 176,
  regular: 208,
} as const;

/**
 * Single paused accessory row height directly above the scrubber (one card height):
 * ~60-64px on TV/desktop (cards ~56px inside 4px vertical padding), smaller on phones.
 */
export const PAUSED_ACCESSORY_ROW_HEIGHT = {
  short: 48,
  compact: 54,
  regular: 64,
} as const;

export type PausedAccessoryTab = 'info' | 'chapters' | 'playQueue' | 'cast';

export interface PausedAccessoryBounds {
  /** Bounds of the single paused accessory row directly above the timeline (and optional skip button). */
  row?: { top: number; bottom: number };
  /** Height budget of the single row (identical regardless of which tab is active). */
  rowHeight: number;
  /** The single active tab placed in `row`, or `null` when nothing is eligible or fits. */
  activeTab: PausedAccessoryTab | null;
}

export interface PausedCastStripLayout {
  creditWidth: number;
  minCreditWidth: number;
  maxCreditWidth: number;
  stripWidth: number;
  contentWidth: number;
  scrollable: boolean;
}

/** Use the show's billing when there are no episode credits or guest credits could spoil an unwatched episode. */
export function pausedCastSource(detail: DetailModel | undefined, settings?: EpisodeSpoilerSettings): 'title' | 'show' {
  const card = detail?.title[0];
  if (!card || card.kind !== 'episode') return 'title';
  const spoilers = episodeSpoilersFor(card, settings);
  return !detail?.castPeople.length || (spoilers && Object.values(spoilers).some(Boolean)) ? 'show' : 'title';
}

function normalizedName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Keep the show's billing order, followed by any additional episode credits. */
export function mergeCastPeople(detail: DetailModel, show?: DetailModel, settings?: EpisodeSpoilerSettings): DetailModel['castPeople'] {
  if (detail.title[0]?.kind !== 'episode') return detail.castPeople;
  if (pausedCastSource(detail, settings) === 'show') return show?.castPeople ?? [];
  if (!show?.castPeople.length) return detail.castPeople;

  const people = [...show.castPeople];
  for (const guest of detail.castPeople) {
    if (!people.some(person => guest.id && person.id
      ? guest.id === person.id
      : normalizedName(guest.name) === normalizedName(person.name))) {
      people.push(guest);
    }
  }
  return people;
}

export function pausedAccessoryVisibility(
  state: Snapshot['state'], active: boolean, preview: boolean, wasPaused: boolean, statsEligible: boolean,
) {
  const paused = state === 'paused';
  // A held preview keeps a paused viewer's cast visible while a seek refills or reopens media.
  const previewFromPause = preview && wasPaused &&
    (state === 'buffering' || state === 'loading' || state === 'recovering');
  return {
    info: paused && !active && !statsEligible,
    cast: (paused || previewFromPause) && (!active || preview),
  };
}

/** Paused rails follow the same pause-only and occlusion rules as PausedInfo, and stay off live TV. */
export function pausedRailsEligible(
  accessoriesVisible: boolean,
  accessories: { info: boolean },
  live: boolean,
): boolean {
  return accessoriesVisible && accessories.info && !live;
}

/** Height of the single paused accessory row, sized so Info and horizontal cards share one constant height. */
export function pausedAccessoryRowHeight(look: Pick<PlayerLook, 'small' | 'short' | 'size' | 'factLineHeight'>): number {
  const target = look.short
    ? PAUSED_ACCESSORY_ROW_HEIGHT.short
    : look.small
      ? PAUSED_ACCESSORY_ROW_HEIGHT.compact
      : PAUSED_ACCESSORY_ROW_HEIGHT.regular;
  return Math.max(look.size(target), pausedInfoHeight(look));
}

/** Place the compact strip above the measured transport (and its optional skip button). */
export function pausedCastBounds(
  controlsTop: number, chromeTop: number, headerHeight: number, stripHeight: number, gap: number, skipHeight: number,
): { top: number; bottom: number } | undefined {
  const bottom = controlsTop - gap - skipHeight;
  const top = bottom - stripHeight;
  if (Number.isFinite(top) && top >= chromeTop + headerHeight) return { top, bottom };
}

/**
 * Reserve the single paused accessory row directly above the timeline (and optional skip button).
 * Info, Chapters, Play Queue and Cast share this single row; two accessories never stack.
 */
export function pausedAccessoryBounds(
  look: Pick<PlayerLook, 'small' | 'short' | 'size' | 'factLineHeight'>,
  controlsTop: number,
  chromeTop: number,
  headerHeight: number,
  skip: boolean,
  activeTab: PausedAccessoryTab | null,
): PausedAccessoryBounds {
  const gap = look.size(look.small ? 8 : 12);
  const skipHeight = skip ? look.size(PLAYER_BUTTON_WIDTH + (look.small ? 8 : 12)) + 2 : 0;
  const rowHeight = pausedAccessoryRowHeight(look);
  const row = activeTab
    ? pausedCastBounds(controlsTop, chromeTop, headerHeight, rowHeight, gap, skipHeight)
    : undefined;
  return { row, rowHeight, activeTab: row ? activeTab : null };
}

/** Size a horizontal card strip to hug its cards up to the available width, scrolling only past it. */
export function pausedCastStripLayout(
  count: number,
  availableWidth: number,
  creditWidth: number,
  minCreditWidth: number,
  maxCreditWidth: number,
  gap: number,
  padding: number,
): PausedCastStripLayout {
  if (count <= 0 || !Number.isFinite(availableWidth) || availableWidth <= 0) {
    return { creditWidth: 0, minCreditWidth: 0, maxCreditWidth: 0, stripWidth: 0, contentWidth: 0, scrollable: false };
  }
  const safeGap = Math.max(0, gap);
  const safePadding = Math.max(0, padding);
  const innerAvailable = Math.max(0, availableWidth - safePadding * 2);
  const clampedMax = Math.max(0, Math.min(maxCreditWidth, innerAvailable));
  const clampedMin = Math.min(Math.max(0, minCreditWidth), clampedMax);
  const clampedCredit = Math.max(clampedMin, Math.min(clampedMax, creditWidth));
  const contentWidth = count * clampedCredit + Math.max(0, count - 1) * safeGap + safePadding * 2;
  const stripWidth = Math.min(availableWidth, contentWidth);
  return {
    creditWidth: clampedCredit,
    minCreditWidth: clampedMin,
    maxCreditWidth: clampedMax,
    stripWidth,
    contentWidth,
    scrollable: contentWidth > availableWidth,
  };
}
