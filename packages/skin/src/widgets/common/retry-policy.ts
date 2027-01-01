export function mayHandOffRetry(pressed: boolean, focused: boolean, active: boolean, directionUnchanged: boolean): boolean {
  return pressed && focused && active && directionUnchanged;
}

/** The first appended item, or the last existing item when a page added nothing. */
export function retryItemIndex(before: number, after: number): number {
  return Math.min(before, after - 1);
}
