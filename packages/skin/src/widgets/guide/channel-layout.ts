/** Wide touch rails trade the separate number column for a badge at the bottom of the logo. */
export function guideChannelRail(ordinary: number, viewport: number, wideTouch: boolean): number {
  if (!wideTouch || viewport <= 0) return ordinary;
  // 12 average-width characters per line, with room for a favourite marker.
  const identity = guideChannelIdentity(false, false);
  const readable = identity.inset * 2 + identity.logoWidth + identity.gap + 12 * 7.5 + 16;
  return Math.min(ordinary, readable, Math.floor(viewport * 0.30));
}

export function guideChannelIdentity(list: boolean, compact: boolean, fontScale = 1) {
  const logoWidth = list ? (compact ? 48 : 76) : 58;
  const logoHeight = list ? (compact ? 28 : 48) : 36;
  const numberSize = 10;
  const badgeHeight = Math.ceil(12 * fontScale);
  const badgeWidth = Math.min(logoWidth - 4, Math.ceil(5 * numberSize * 0.72 * fontScale) + 6);
  return {
    logoWidth, logoHeight,
    inset: compact ? 8 : list ? 16 : 12,
    gap: list ? (compact ? 8 : 14) : 8,
    numberSize, badgeHeight, badgeWidth,
    badgeCharacters: badgeHeight <= logoHeight / 2 ? Math.min(5, Math.floor((badgeWidth - 6) / (numberSize * 0.72 * fontScale))) : 0,
  };
}

export type GuideChannelIdentity = ReturnType<typeof guideChannelIdentity>;

/** Keep tick marks, while increasing label spacing in powers of two. The shared label box is 82 dp. */
export function guideRulerLabelStride(minuteWidth: number, fontScale = 1): number {
  const slot = Math.max(1, 30 * minuteWidth);
  return 2 ** Math.max(0, Math.ceil(Math.log2((82 * fontScale + 12) / slot)));
}

export function guideRulerShowsLabel(minute: number, stride: number): boolean {
  return Math.round(minute / 30) % stride === 0;
}

export function guideChannelName(name: string, number: string, identity: GuideChannelIdentity): string {
  return number.length > identity.badgeCharacters ? `${number} · ${name}` : name;
}
