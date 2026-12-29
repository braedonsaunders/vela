/** Pixel offsets for measured rows, with the same gap between measured and estimated rows. */
export function gridOffsets(rows: number, heights: ReadonlyMap<number, number>, estimate: number, gap: number): number[] {
  const offsets = [0];
  for (let i = 0; i < rows; i++) {
    offsets.push(offsets[i]! + (heights.get(i) ?? estimate) + (i + 1 < rows ? gap : 0));
  }
  return offsets;
}

export function gridRowAt(offsets: readonly number[], y: number): number {
  let lo = 0, hi = Math.max(0, offsets.length - 2);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (offsets[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function gridWindow(offsets: readonly number[], top: number, height: number, buffer = 2) {
  const rows = offsets.length - 1;
  if (!rows || top + height < 0 || top > offsets[rows]!) return { start: 0, end: 0 };
  return {
    start: Math.max(0, gridRowAt(offsets, top) - buffer),
    end: Math.min(rows, gridRowAt(offsets, top + height) + buffer + 1),
  };
}

/** Fetch before the viewer runs through the overscan and reaches the last row. */
export function gridNeedsPage(offsets: readonly number[], top: number, height: number): boolean {
  return offsets.length > 1 && top > 0 && height > 0 && offsets.at(-1)! - top <= height * 2.5;
}

/** The rows to draw, in order: those near the view, and the focused row with one on each side, so a
 * press that comes before the scroll has caught up still finds the next row and never leaps past it. */
export function drawnRows(range: { start: number; end: number }, focused: number, rows: number): number[] {
  const drawn = new Set<number>();
  for (let row = Math.max(0, range.start); row < Math.min(rows, range.end); row++) drawn.add(row);
  if (focused >= 0 && focused < rows) {
    for (let row = Math.max(0, focused - 1); row <= Math.min(rows - 1, focused + 1); row++) drawn.add(row);
  }
  return Array.from(drawn).sort((a, b) => a - b);
}
