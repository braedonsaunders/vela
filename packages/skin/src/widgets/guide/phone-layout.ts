import type { Env } from '../../vocabulary';

export type GuidePhoneOrientation = 'upright' | 'sideways' | undefined;

/** A short window on a large display does not count as a rotated handset. */
export function guidePhoneOrientation(env: Pick<Env, 'phoneLayout' | 'landscapePhone' | 'isTV' | 'width' | 'height'> | undefined,
  screen: { width: number; height: number }): GuidePhoneOrientation {
  if (!env?.phoneLayout || env.isTV || Math.min(screen.width, screen.height) >= 500) return;
  if (env.landscapePhone) return 'sideways';
  if (env.height && env.width !== undefined && env.height > env.width) return 'upright';
}

/** Leave room for a full title at larger text sizes as well as the cell's vertical inset. */
export function landscapeGuideRow(fontScale: number): number {
  return Math.max(COMPACT_PHONE_GUIDE_ROW, Math.ceil(20 * fontScale) + 15);
}

export function landscapeGuideDetailFits(height: number, title: number, detail: number, gap: number): boolean {
  return Math.ceil(title) + Math.ceil(detail) + gap <= height;
}

// Use the same line boxes and edge clearance in the DOM, canvas and native touch views.
export const LANDSCAPE_GUIDE_COPY = { title: 18, detail: 15, gap: 2, edge: 2 } as const;

export function landscapeGuideCopy(height: number, scale: number) {
  const { gap, edge } = LANDSCAPE_GUIDE_COPY;
  const title = Math.ceil(LANDSCAPE_GUIDE_COPY.title * scale);
  const detail = Math.ceil(LANDSCAPE_GUIDE_COPY.detail * scale);
  const fits = landscapeGuideDetailFits(height - 2 * edge, title, detail, gap);
  const top = (height - title - (fits ? gap + detail : 0)) / 2;
  return { fits, top, title, detail, gap };
}

export const COMPACT_PHONE_GUIDE_ROW = 44;
export const COMPACT_PHONE_GUIDE_RULER = 32;

/** A shallow window spends width on the preview and leaves the height for the list. */
export function phoneGuideSidebar(landscape: boolean, usableHeight: number): boolean {
  return landscape || usableHeight < 500;
}

/** The upright guide's preview, as tall as its header where the four actions still fit on one line beside it. */
export function phonePreviewHeight(width: number, side: number, cap = 86, gap = 8): number {
  const actions = 4 * 44 + 3 * 4;
  return Math.max(60, Math.min(cap, Math.floor((width - side * 2 - gap - actions) * 9 / 16)));
}

// Keep the existing fold behaviour for narrow layouts outside the phone layout.
export function phonePreviewFolded(folded: boolean, offset: number): boolean {
  'worklet';
  return folded ? offset > 2 : offset >= 48;
}

export function groupSwipeClaim(open: boolean, startX: number, dx: number, dy: number): boolean {
  return startX >= 20 && (open ? -dx : dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.5;
}

export function groupSwipeOpen(open: boolean, dx: number, velocity: number, width: number): boolean {
  const direction = open ? -1 : 1;
  const distance = direction * dx;
  const speed = direction * velocity;
  if (speed <= -0.45) return open;
  const changed = distance >= width * 0.35 || (distance >= 12 && speed >= 0.45);
  return changed ? !open : open;
}

/** Space for the first layout, until the selected programme's copy reports its height. */
export const TOUCH_GUIDE_HEADER_ESTIMATE = 108;
export const TV_GUIDE_HEADER_ESTIMATE = 160;
export const TOUCH_GUIDE_TOOLBAR = 44;
export const TOUCH_GUIDE_TOOLBAR_GAP = 8;
export const TOUCH_GUIDE_RULER = 32;

export function guideMenuFrame(windowWidth: number, windowHeight: number,
  anchor: { left: number; right: number; top: number; bottom: number }, wantedWidth: number, wantedHeight: number,
  insets: { left: number; right: number; top: number; bottom: number }) {
  const left = insets.left + 8;
  const right = Math.max(left, windowWidth - insets.right - 8);
  const top = insets.top + 8;
  const bottom = Math.max(top, windowHeight - insets.bottom - 8);
  const width = Math.min(wantedWidth, right - left);
  const below = Math.min(bottom, Math.max(top, anchor.bottom));
  const above = Math.max(top, Math.min(bottom, anchor.top));
  const down = bottom - below >= Math.min(wantedHeight, 104) || bottom - below >= above - top;
  return {
    left: Math.max(left, Math.min(anchor.right - width, right - width)),
    width,
    ...(down ? { top: below, maxHeight: Math.min(wantedHeight, bottom - below) }
      : { bottom: windowHeight - above, maxHeight: Math.min(wantedHeight, above - top) }),
  };
}

export function fitGuideRecordings(width: number, labels: readonly number[], gap: number): 'pills' | 'single' | 'menu' {
  if (labels.reduce((sum, label) => sum + label, 0) + Math.max(0, labels.length - 1) * gap <= width) return 'pills';
  return labels.length > 1 ? 'menu' : 'single';
}

export function guideDaysFit(width: number, fixed: number, days: number): boolean {
  return fixed + days <= width;
}


/** The compact copy needs a full Watch target, a replay target and one recording trigger. */
const MIN_GUIDE_COPY_WIDTH = 220;
const MIN_VISIBLE_GUIDE_ROWS = 7;
const MAX_GUIDE_HEADER_GROWTH = 40;

export function touchGuidePictureWidthLimit(contentWidth: number): number {
  return Math.max(0, Math.floor((contentWidth - MIN_GUIDE_COPY_WIDTH - 8) * 9 / 16));
}

export function touchGuidePicture(content: number, contentWidth: number, roomAboveRows: number, rowHeight: number,
  firstRowLimit = Infinity) {
  const heightForWidth = touchGuidePictureWidthLimit(contentWidth);
  const rowLimit = roomAboveRows - MIN_VISIBLE_GUIDE_ROWS * rowHeight;
  const header = Math.max(content, Math.min(content + MAX_GUIDE_HEADER_GROWTH, rowLimit, heightForWidth, firstRowLimit));
  return { header, picture: Math.min(header, heightForWidth) };
}

/** Keep the measured switch whole. These buttons are listed most useful first. */
export function phoneGuideActions(width: number, switchWidth: number, gap: number, target: number): number {
  return Math.max(0, Math.floor((width - switchWidth) / (target + gap)));
}

export const GUIDE_PREVIEW_GAP = 4;

/** Clear the window inset and whatever part of a floating bar extends into the page. */
export function guideHeaderSpace(barBottom: number, safeTop: number, flow: boolean, tv: boolean,
  pageTop = 0, fitted = true, wide = tv) {
  // A rounded picture that nearly touches the bar looks cut off by it. Only a phone needs those pixels more.
  const gap = wide ? 8 : 4;
  const safe = Math.max(tv ? 24 : 0, safeTop);
  const previousGap = tv ? 12 : 8;
  const previous = fitted
    ? !flow && barBottom > 0 ? Math.max(safe, barBottom + previousGap) : Math.max(previousGap, safe - pageTop)
    : flow ? 0 : barBottom + 12;
  const top = Math.max(barBottom + gap, safe - pageTop);
  return { top, previous, reclaimed: previous - top };
}

/** Trade the former space above the header for the picture and copy without moving the grid down. */
export function guidePreviewSpace(header: number, pictureBottom: number, reclaimed: number, widthLimit = Infinity) {
  const height = Math.max(0, header + reclaimed);
  return { height, picture: Math.max(0, Math.min(height, widthLimit, pictureBottom + reclaimed)) };
}
