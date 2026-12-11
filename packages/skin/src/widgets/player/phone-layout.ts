export const PHONE_PLAY_WIDTH = 48;
export const PLAYER_BUTTON_WIDTH = 44;
export const PHONE_CONTROL_GAP = 4;
const PHONE_GUTTER = 16;
const BASE_CONTROLS = 4; // Play, mute, captions, more.
const STEP_CONTROLS = 2;
const PHONE_BREAKPOINT = 720;

/** The bottom bar's own margin under its button row: 6 on a short phone, 18 on other phones, 30
 * design points on larger screens. */
export function bottomBarBase(look: { small: boolean; short: boolean; size(px: number): number }): number {
  return look.small ? (look.short ? 6 : 18) : look.size(30);
}

/** How far the bottom bar rises as it appears. */
export const BOTTOM_BAR_SLIDE = 18;

/** How far the bottom bar rises as it appears, from `padding` above a bottom inset `inset`: never
 * from inside the inset (its row takes touches as it rises), so by no more than the padding left
 * above it; it then only fades in. With no inset, as before. */
export function bottomBarSlide(padding: number, inset: number): number {
  return inset > 0 ? Math.min(BOTTOM_BAR_SLIDE, padding) : BOTTOM_BAR_SLIDE;
}

/** The bar's padding under its row, inside the controls' frame. On a phone (`small`) a bottom
 * safe-area inset under the frame (a home indicator) already keeps the row off the screen's edge, so
 * it counts toward the margin rather than adding to it: the row ends the larger of the two above the
 * edge. Off phones the margin stays on top of the inset, so a tablet's row keeps its place. With no
 * inset the padding is the margin as before. */
export function bottomBarPadding(look: { small: boolean; short: boolean; size(px: number): number }, inset: number): number {
  return insetMargin(look.small, bottomBarBase(look), inset);
}

/** A bottom margin `margin` above a bottom inset `inset`: on a phone (`small`) the inset counts
 * toward it; elsewhere it is added to it. */
export function insetMargin(small: boolean, margin: number, inset: number): number {
  return small ? Math.max(0, margin - inset) : margin;
}

/** How far the bottom bar's controls reach above the bar's bottom edge: the measured `controls` (the
 * timeline and the row, without the fade above them or the padding under them) and the `padding`
 * for this frame. The fade and the padding are not measured, so a change to either (a rotation
 * between a short and a tall frame, an inset change) is right in the frame it happens. 0 until the
 * controls are measured. */
export function bottomBarReach(controls: number, padding: number): number {
  return controls > 0 ? controls + padding : 0;
}

function rowWidth(controls: number): number {
  return PHONE_PLAY_WIDTH + (controls - 1) * (PLAYER_BUTTON_WIDTH + PHONE_CONTROL_GAP);
}

/** Fit the full set of controls first, with the volume slider yielding before the other actions. */
export function fitChromeRow(available: number, controlsWidth: number, sliderWidth: number) {
  if (available < controlsWidth) return 'overflow';
  return available < controlsWidth + sliderWidth ? 'volume-menu' : 'full';
}

/** Use the measured controls row, after safe areas and gutters. */
export function compactChromeRow(available: number, tenFoot = false) {
  const base = BASE_CONTROLS + Number(tenFoot);
  const showSteps = available >= rowWidth(base + STEP_CONTROLS);
  return {
    showSteps,
    wrap: available < rowWidth(base),
    rowWidth: rowWidth(showSteps ? base + STEP_CONTROLS : base),
  };
}

/** A portrait iPhone's horizontal status strip inset can persist after hiding the status bar
 * on the Duo cover display. Watch fills that display and keeps its vertical system insets. */
export function watchSideInsets(width: number, height: number, portraitIPhone: boolean, left: number, right: number) {
  return portraitIPhone && height > width ? { left: 0, right: 0 } : { left, right };
}

export function phoneControlLayout(width: number, height: number, handheld: boolean, tv: boolean, windowWidth = width, windowHeight = height) {
  const compact = !tv && (width < PHONE_BREAKPOINT || (handheld && Math.min(windowWidth, windowHeight) < PHONE_BREAKPOINT));
  const gutter = compact ? PHONE_GUTTER : 40;
  const controls = compactChromeRow(width - gutter * 2);
  return {
    compact,
    gutter,
    ...controls,
    stackFacts: compact && (windowHeight > windowWidth || controls.wrap),
    short: compact && height < 420,
  };
}
