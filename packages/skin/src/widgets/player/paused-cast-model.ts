import type { DetailModel, EpisodeSpoilerSettings } from '@vela/core';
import { episodeSpoilersFor } from '../../episode-spoilers';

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

export interface PausedCastStripLayout {
  creditWidth: number;
  minCreditWidth: number;
  maxCreditWidth: number;
  stripWidth: number;
  contentWidth: number;
  scrollable: boolean;
}

/** Use the show's billing when there are no episode credits or guest credits could spoil an unwatched episode. */
export function pausedCastSource(detail: DetailModel | undefined, settings: EpisodeSpoilerSettings): 'title' | 'show' {
  const card = detail?.title[0];
  if (!card || card.kind !== 'episode') return 'title';
  const spoilers = episodeSpoilersFor(card, settings);
  return !detail?.castPeople.length || (spoilers && Object.values(spoilers).some(Boolean)) ? 'show' : 'title';
}

/** Place the compact strip above the measured transport (and its optional skip button). */
export function pausedCastBounds(
  controlsTop: number, chromeTop: number, headerHeight: number, stripHeight: number, gap: number, skipHeight: number,
): { top: number; bottom: number } | undefined {
  const bottom = controlsTop - gap - skipHeight;
  const top = bottom - stripHeight;
  if (Number.isFinite(top) && top >= chromeTop + headerHeight) return { top, bottom };
}

/** Size the cast strip to hug its credits up to the available width, scrolling only past it. */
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
