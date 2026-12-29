/** Wide touch rails trade the separate number column for a badge at the bottom of the logo. */
export function guideChannelRail(ordinary: number, viewport: number, wideTouch: boolean): number {
  if (!wideTouch || viewport <= 0) return ordinary;
  // 12 average-width characters per line, with room for a favourite marker.
  const identity = guideChannelIdentity(false, false);
  const readable = identity.inset * 2 + identity.logoWidth + identity.gap + 12 * 7.5 + 16;
  return Math.min(ordinary, readable, Math.floor(viewport * 0.30));
}

export function guideChannelIdentity(list: boolean, compact: boolean) {
  return {
    logoWidth: list ? (compact ? 48 : 76) : 58,
    logoHeight: list ? (compact ? 28 : 48) : 36,
    inset: compact ? 8 : list ? 16 : 10,
    gap: list ? (compact ? 8 : 14) : 8,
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

export function numberedChannelName(name: string, number: string): string {
  return number ? `${number} · ${name}` : name;
}
