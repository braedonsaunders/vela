/** The play toggle in a compact row off phones (a narrow desktop or TV row). */
export const PHONE_PLAY_WIDTH = 48;
export const PLAYER_BUTTON_WIDTH = 44;
/** On a phone the play toggle takes an ordinary touch target with a slightly smaller filled disc. */
export const PHONE_PLAY_FACE = 40;
/** The visible face of a compact control, inside its full touch target. */
export const COMPACT_FACE = 32;
export const PHONE_CONTROL_GAP = 4;
export const PHONE_NEXT_GAP = 12;
const PHONE_GUTTER = 16;
const BASE_CONTROLS = 4; // Play, mute, captions, more.
const STEP_CONTROLS = 2;
const PHONE_BREAKPOINT = 720;

/** The bottom bar's own margin under its button row: 6 on a short phone, 18 on other phones, 30
 * design points on larger screens. */
export function bottomBarBase(look: { small: boolean; short: boolean; size(px: number): number }): number {
  return look.small ? (look.short ? 6 : 18) : look.size(30);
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

/** Skip and the rectangle it reserves share the same bottom offset in the chrome frame. */
export function skipPlacement(frame: { width: number; height: number }, gutter: number, lift: number,
  clearance: number, preview: number, size?: { width: number; height: number } | null) {
  const offset = lift + clearance + preview;
  const bottom = frame.height - offset;
  const right = frame.width - gutter;
  return { offset, bounds: size ? { left: right - size.width, top: bottom - size.height, right, bottom } : null };
}

function rowWidth(controls: number, play: number): number {
  return play + (controls - 1) * (PLAYER_BUTTON_WIDTH + PHONE_CONTROL_GAP);
}

/** Fit the full set of controls first, with the volume slider yielding before the other actions. */
export function fitChromeRow(available: number, controlsWidth: number, sliderWidth: number) {
  if (available < controlsWidth) return 'overflow';
  return available < controlsWidth + sliderWidth ? 'volume-menu' : 'full';
}

/** Use the measured controls row, after safe areas and gutters. */
export function compactChromeRow(available: number, tenFoot = false, play = PHONE_PLAY_WIDTH, phoneNext = false) {
  const withNext = BASE_CONTROLS + Number(tenFoot) + Number(phoneNext);
  const separation = phoneNext ? PHONE_NEXT_GAP : 0;
  const volumeInMore = phoneNext && available < rowWidth(withNext + STEP_CONTROLS, play) + separation;
  const base = withNext - Number(volumeInMore);
  const showSteps = available >= rowWidth(base + STEP_CONTROLS, play) + separation;
  return {
    showSteps,
    volumeInMore,
    wrap: available < rowWidth(base, play) + separation,
    rowWidth: rowWidth(showSteps ? base + STEP_CONTROLS : base, play) + separation,
  };
}

/** A focused control's outline: its width and its offset from the face. A face as large as its
 * touch target draws its outline inside itself in a phone's row (`inside`), whose foot may sit on the
 * safe line, so the outline never crosses it. Elsewhere, and around smaller faces, as before. */
export function focusOutline(tv: boolean, size: (px: number) => number, face: number, box: number, inside: boolean) {
  const width = tv ? size(3) : 2;
  return { width, offset: tv ? size(3) : inside && face >= box ? -width : 0 };
}

/** The play toggle's touch target in a phone's row (`phoneRow`: a compact layout on a touch-first
 * host): an ordinary one. Other compact rows keep theirs. */
export const compactPlayWidth = (phoneRow: boolean) => phoneRow ? PLAYER_BUTTON_WIDTH : PHONE_PLAY_WIDTH;

/**
 * How a phone's button row sits against the timeline and the screen's bottom edge, `padding` being
 * the bar's padding under the row (above the bottom inset). The row sinks into that padding by the
 * transparent margin under its largest visible face (Play's disc), so the disc ends where the
 * padding asked, but never further than the padding: nothing reaches into the inset. Its first and
 * last buttons reach out until their faces meet the timeline's ends: Play's disc at the start, and at
 * the end More's face, or in the full toolbar (a landscape phone wide enough for it) its last compact
 * face. Other rows keep their place.
 */
export function phoneRowFit(phoneRow: boolean, padding: number) {
  if (!phoneRow) return { sink: 0, start: 0, end: 0 };
  const margin = (PLAYER_BUTTON_WIDTH - PHONE_PLAY_FACE) / 2;
  return {
    sink: Math.min(margin, Math.max(0, padding)),
    start: margin,
    end: (PLAYER_BUTTON_WIDTH - COMPACT_FACE) / 2,
  };
}

/** A portrait iPhone's horizontal status strip inset can persist after hiding the status bar
 * on the Duo cover display. Watch fills that display and keeps its vertical system insets. */
export function watchSideInsets(width: number, height: number, portraitIPhone: boolean, left: number, right: number) {
  return portraitIPhone && height > width ? { left: 0, right: 0 } : { left, right };
}

/** `touch`: the host's primary input is touch (`SkinHost.primaryInput`). */
export function phoneControlLayout(width: number, height: number, touch: boolean, tv: boolean, windowWidth = width, windowHeight = height) {
  const compact = !tv && (width < PHONE_BREAKPOINT || (touch && Math.min(windowWidth, windowHeight) < PHONE_BREAKPOINT));
  const gutter = compact ? PHONE_GUTTER : 40;
  const controls = compactChromeRow(width - gutter * 2, false, compactPlayWidth(compact && touch));
  return {
    compact,
    gutter,
    ...controls,
    stackFacts: compact && (windowHeight > windowWidth || controls.wrap),
    short: compact && height < 420,
  };
}

/** Make room for More by spending spare space between targets first. Keep the
 * original gaps on a remote row, which already budgeted for More and Info. */
export function toolbarFit(available: number, targets: number, gaps: number, slider: number, normal: number, remote: boolean) {
  const added = remote ? 0 : PLAYER_BUTTON_WIDTH + normal;
  const gapBudget = Math.max(gaps * 2, gaps * normal - added);
  const fit = fitChromeRow(available, targets + gapBudget, slider);
  const remaining = available - targets - (fit === 'full' ? slider : 0);
  const gap = fit === 'overflow' ? Math.round(normal / 2) : Math.min(normal, Math.floor(remaining / gaps));
  return { fit, gap };
}

/** Ordered from first to last to leave the bar. The channel pair spends two targets. */
const OVERFLOW_ORDER = [
  'ticker', 'picture', 'multiview', 'pip', 'sleep', 'speed', 'quality', 'channels', 'audio', 'volume',
] as const;
const TOUCH_OVERFLOW_ORDER = ['volume', 'audio', 'ticker', 'picture', 'multiview', 'sleep', 'speed', 'quality', 'channels'] as const;

type OptionalTransport = typeof OVERFLOW_ORDER[number];
type AuxiliaryTransport = 'liveMark' | 'startOver' | 'next' | 'chapters' | 'fullscreen' | 'discTop' | 'discPopup' | 'discStop';
export type TransportControl = OptionalTransport | AuxiliaryTransport;

/** Fit a measured row. Measurements include complete touch targets and their margins.
 * Labels and auxiliary actions yield room before the ordered transport controls.
 * The volume slider uses spare room once the button allocation is known. */
export function fitTransportControls(available: number, required: readonly number[],
  optional: Partial<Record<TransportControl, readonly number[]>>, slider: number, normalGap: number, touch = false) {
  const auxiliary: readonly AuxiliaryTransport[] = ['liveMark', 'startOver', 'next', 'chapters', 'fullscreen', 'discTop', 'discPopup', 'discStop'];
  const order = [...auxiliary, ...(touch ? TOUCH_OVERFLOW_ORDER : OVERFLOW_ORDER)];
  const inMore = new Set<TransportControl>();
  let width = required.reduce((total, target) => total + target, 0);
  let count = required.length;
  for (const target of touch ? optional.pip ?? [] : []) { width += target; count++; }
  for (const name of order) {
    for (const target of optional[name] ?? []) { width += target; count++; }
  }
  const minimumGap = Math.min(normalGap, PHONE_CONTROL_GAP);
  for (const name of order) {
    if (width + (count - 1) * minimumGap <= available) break;
    const targets = optional[name];
    if (!targets?.length) continue;
    inMore.add(name);
    count -= targets.length;
    for (const target of targets) width -= target;
  }
  const showSlider = slider > 0 && !!optional.volume && !inMore.has('volume') &&
    available >= width + slider + (count - 1) * normalGap;
  const gap = Math.max(0, Math.min(normalGap, Math.floor((available - width - (showSlider ? slider : 0)) / Math.max(1, count - 1))));
  return { inMore, showSlider, gap, wrap: width > available };
}
