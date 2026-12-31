/** Wide touch rails budget two lines of channel name beside an unobstructed logo. */
export function guideChannelRail(ordinary: number, viewport: number, wideTouch: boolean, slimTouch = false): number {
  if (slimTouch && viewport > 0) return Math.min(96, Math.round(viewport / 4));
  if (!wideTouch || viewport <= 0) return ordinary;
  // 12 average-width characters per line, with room for wider letters.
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
export function guideRulerLabelStride(minuteWidth: number, fontScale = 1, labelWidth = 82): number {
  const slot = Math.max(1, 30 * minuteWidth);
  return 2 ** Math.max(0, Math.ceil(Math.log2((labelWidth * fontScale + 12) / slot)));
}

/** On a short ruler, keep the local hour and minute before sacrificing a tick's label. */
export function guideRulerTickText(label: string, minuteWidth: number, fontScale: number, slim: boolean) {
  return slim && 30 * minuteWidth < 82 * fontScale + 12 ? shortGuideClock(label) : label;
}

/** The last label stays inside the edge, unless the one before it (which ends at `taken`) already stands there. */
export function guideRulerLabelOffset(at: number, width: number, viewport: number, clock: number, clockWidth: number,
  taken = -Infinity): number | null {
  'worklet';
  if (at < 0 || at >= viewport || width > viewport) return null;
  const left = Math.min(at + 10, viewport - width);
  if (left < taken + 6) return null;
  return clockWidth > 0 && left + width + 4 > clock && left < clock + clockWidth + 4 ? null : left;
}

export function guideRulerShowsLabel(minute: number, stride: number): boolean {
  return Math.round(minute / 30) % stride === 0;
}

export function numberedChannelName(name: string, number: string): string {
  return number ? `${number} · ${name}` : name;
}

export function shortGuideClock(label: string): string {
  return label.match(/\p{Nd}.*\p{Nd}/u)?.[0] ?? label;
}
