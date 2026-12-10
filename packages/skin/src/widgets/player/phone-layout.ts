export const PHONE_PLAY_WIDTH = 48;
export const PLAYER_BUTTON_WIDTH = 44;
export const PHONE_CONTROL_GAP = 4;
const PHONE_GUTTER = 16;
const BASE_CONTROLS = 4; // Play, mute, captions, more.
const STEP_CONTROLS = 2;
const PHONE_BREAKPOINT = 720;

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
