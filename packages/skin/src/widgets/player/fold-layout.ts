// Where the watch route draws the picture and its controls. Flat (and on every device that does
// not fold) the picture fills the stage and the controls keep to the safe area. A foldable stood
// partly open on a table (tabletop) puts the picture in the upper half, clear of the status bar,
// and the controls in the lower half, so neither sits in the fold. Held like a book, the picture
// spans both halves as it does fully open; the controls stay on the wider safe pane.
import type { Viewport } from '../../css';

export interface Edges { top: number; right: number; bottom: number; left: number }

export interface WatchFrames {
  /** The picture's frame within the stage (the full window), as offsets from its edges. */
  picture: Edges;
  /** The controls' frame within the stage. */
  chrome: Edges;
}

/** The least either half of a tabletop needs to be worth splitting (else the picture fills). */
export const TABLETOP_MIN_HALF = 180;

export function watchWidth(viewport: Viewport): number {
  const { left, right } = viewport.sides ?? viewport.insets;
  return viewport.width + left + right;
}

const BOOK_MIN_PANE = 240;

export function watchFrames(viewport: Viewport): WatchFrames {
  const { insets, sides, fold, height } = viewport;
  const left = sides?.left ?? insets.left, right = sides?.right ?? insets.right;
  const flat: WatchFrames = {
    picture: { top: 0, right: 0, bottom: 0, left: 0 },
    chrome: { top: insets.top, right, bottom: insets.bottom, left },
  };
  const d = fold?.division;
  if (!d || fold.posture === 'flat') return flat;
  if (fold.posture === 'book') {
    const width = watchWidth(viewport);
    const leading = d.x - left;
    const trailing = width - right - d.x - d.width;
    if (Math.max(leading, trailing) < BOOK_MIN_PANE) return flat;
    return {
      ...flat,
      chrome: leading >= trailing
        ? { ...flat.chrome, right: width - d.x }
        : { ...flat.chrome, left: d.x + d.width },
    };
  }
  const upper = d.y - insets.top;
  const lowerTop = d.y + d.height;
  const lower = height - insets.bottom - lowerTop;
  if (upper < TABLETOP_MIN_HALF || lower < TABLETOP_MIN_HALF) return flat;
  return {
    picture: { top: insets.top, right: 0, bottom: height - d.y, left: 0 },
    chrome: { top: lowerTop, right, bottom: insets.bottom, left },
  };
}

/** An activity resized into PiP devotes its window to the picture, even on a foldable. */
export function watchPictureFrame(viewport: Viewport, pictureInPictureWindow = false): Edges {
  return pictureInPictureWindow ? { top: 0, right: 0, bottom: 0, left: 0 } : watchFrames(viewport).picture;
}

/** The visible video, intersected with the safe area and the active pane on a book fold. */
export function watchPictureBounds(
  viewport: Viewport, frames: WatchFrames, video: { width: number; height: number } | null | undefined, fill: boolean,
): Edges {
  const { picture, chrome } = frames;
  const width = watchWidth(viewport) - picture.left - picture.right;
  const height = viewport.height - picture.top - picture.bottom;
  const aspect = video ? video.width / video.height : 0;
  const fit = !fill && aspect > 0 && Number.isFinite(aspect) && width > 0 && height > 0;
  const x = fit ? (width - Math.min(width, height * aspect)) / 2 : 0;
  const y = fit ? (height - Math.min(height, width / aspect)) / 2 : 0;
  return {
    left: Math.max(picture.left + x, chrome.left),
    right: Math.max(picture.right + x, chrome.right),
    top: Math.max(picture.top + y, viewport.insets.top),
    bottom: Math.max(picture.bottom + y, viewport.insets.bottom),
  };
}

/** How far the bars' fades reach past the controls' frame, so the dim runs to the screen's edges
 * instead of stopping at the safe area (`insetTop` is the viewport's top inset). Both fades cover
 * the side insets (or a book's other pane) on phones (`small`) as before, and on other screens that
 * have one. The top fade also covers a top inset (a status bar or notch) when the frame starts
 * there, not a tabletop's lower half; the bottom fade covers the bottom inset (a home indicator)
 * under the frame, `bottom`, which is 0 when something stands between them. */
export function barBleeds(chrome: Edges, insetTop: number, small: boolean, bottom: number) {
  const bleedSides = small || chrome.left > 0 || chrome.right > 0;
  const sides = bleedSides ? { left: -chrome.left, right: -chrome.right } : {};
  const top = chrome.top > 0 && chrome.top === insetTop ? chrome.top : 0;
  return {
    top: top || bleedSides ? { ...sides, ...(top ? { top: -top } : {}) } : undefined,
    bottom: bottom > 0 || bleedSides ? { ...sides, ...(bottom > 0 ? { bottom: -bottom } : {}) } : undefined,
  };
}
