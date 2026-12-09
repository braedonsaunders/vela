// Placement and density for the player's center status (spinner/retrying or failure card).
// One shared rule driven by the chrome frame's available space and top/bottom bar clearances:
// tall viewports stay centered in the frame; short viewports fit inside the band between the
// top bar and bottom controls with tighter spacing and a wider card so action pills stay on
// one row instead of overlapping the header.

export interface StatusLayoutInput {
  /** Chrome frame width (viewport minus safe areas and fold insets). */
  width: number;
  /** Chrome frame height (viewport minus safe areas and fold insets). */
  height: number;
  /** Clearance reserved at the top of the chrome frame for the visible top bar (0 when hidden). */
  topInset: number;
  /** Clearance reserved at the bottom of the chrome frame for bottom controls/surfaces (0 when none). */
  bottomInset: number;
  /** Design-unit scale (1 on phone/desktop, tvControlScale on TV). */
  scale: number;
  /** Compact/phone width geometry (`look.small`). */
  small: boolean;
}

export interface StatusLayout {
  /** Band top offset inside the chrome frame. */
  top: number;
  /** Band bottom offset inside the chrome frame. */
  bottom: number;
  /** Usable vertical room inside the band (`Math.max(0, height - top - bottom)`). */
  availableHeight: number;
  /** True when the band is short enough to tighten spacing, type, and card aspect ratio. */
  compact: boolean;
  /** Outer horizontal margin on each side of the card. */
  marginHorizontal: number;
  /** Maximum card width. Widens in compact landscape so buttons stay on one row. */
  maxWidth: number;
  paddingVertical: number;
  paddingHorizontal: number;
  gap: number;
  iconSize: number;
  /** Unscaled display size passed to `look.display(...)`. */
  titleSize: number;
  /** Unscaled text size passed to `look.text(...)`. */
  messageSize: number;
  messageLineHeight: number;
  actionsGap: number;
  actionsMarginTop: number;
  pillHeight: number;
  pillPaddingVertical: number;
  pillPaddingHorizontal: number;
  pillIconPaddingHorizontal: number;
  spinnerSize: number;
  dialGap: number;
}

const COMFORTABLE_BAND = 360;
const VERY_SHORT_BAND = 220;

export function statusLayout(input: StatusLayoutInput): StatusLayout {
  const scale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1;
  const s = (px: number) => Math.round(px * scale);
  const width = Math.max(0, Number.isFinite(input.width) ? input.width : 0);
  const height = Math.max(0, Number.isFinite(input.height) ? input.height : 0);
  const topInset = Math.max(0, Number.isFinite(input.topInset) ? input.topInset : 0);
  const bottomInset = Math.max(0, Number.isFinite(input.bottomInset) ? input.bottomInset : 0);

  const edgeMargin = height < s(420) ? s(8) : s(12);
  const minTop = topInset > 0 ? topInset : edgeMargin;
  const minBottom = bottomInset + edgeMargin;

  // Keep true visual centering on tall viewports while never crossing the bars; on short
  // viewports, use the full asymmetric band between the top bar and bottom controls.
  const symmetric = Math.max(minTop, minBottom);
  const keepCentered = height - symmetric * 2 >= s(COMFORTABLE_BAND);
  const top = keepCentered ? symmetric : minTop;
  const bottom = keepCentered ? symmetric : minBottom;
  const availableHeight = Math.max(0, height - top - bottom);

  const compact = availableHeight < s(COMFORTABLE_BAND);
  const veryShort = availableHeight < s(VERY_SHORT_BAND);
  const marginHorizontal = s(16);
  const maxContentWidth = Math.max(0, width - marginHorizontal * 2);
  const preferredMaxWidth = s(compact ? 600 : 440);
  const maxWidth = maxContentWidth > 0 ? Math.min(preferredMaxWidth, maxContentWidth) : preferredMaxWidth;

  return {
    top,
    bottom,
    availableHeight,
    compact,
    marginHorizontal,
    maxWidth,
    paddingVertical: compact ? s(veryShort ? 12 : 16) : s(input.small ? 26 : 34),
    paddingHorizontal: compact ? s(22) : s(input.small ? 22 : 40),
    gap: compact ? s(veryShort ? 6 : 8) : s(14),
    iconSize: compact ? s(20) : s(26),
    titleSize: compact ? 22 : 30,
    messageSize: compact ? 13 : 14,
    messageLineHeight: compact ? s(18) : s(22),
    actionsGap: compact ? s(8) : s(10),
    actionsMarginTop: compact ? s(2) : s(6),
    pillHeight: compact ? s(veryShort ? 36 : 38) : s(44),
    pillPaddingVertical: compact ? s(4) : s(5),
    pillPaddingHorizontal: compact ? s(18) : s(24),
    pillIconPaddingHorizontal: compact ? s(12) : s(14),
    spinnerSize: compact ? s(44) : s(input.small ? 52 : 64),
    dialGap: compact ? s(8) : s(16),
  };
}
