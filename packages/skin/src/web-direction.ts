// Arrow-key focus rules shared by the installed web app's nearest-control move
// (apps/vela/src/installed-web-input.web.ts) and the library toolbar's chain on ten-foot web.

export type Direction = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** Leave a single-line editor vertically, or horizontally at the end of its text. */
export function textKeepsDirection(
  direction: Direction, start: number | null, end: number | null, length: number,
): boolean {
  if (direction === 'ArrowUp' || direction === 'ArrowDown') return false;
  if (start === null || end === null || start !== end) return true;
  return direction === 'ArrowLeft' ? start > 0 : end < length;
}

const blocked = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled';

/** A control an arrow key may move focus to: reachable by focus, not blocked, drawn and visible. */
export function directionTargetEligible(el: HTMLElement): boolean {
  return el.isConnected && el.tabIndex >= 0 && !el.closest(blocked)
    && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
}
