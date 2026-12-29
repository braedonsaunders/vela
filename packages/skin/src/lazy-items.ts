// Pure arithmetic for lazily drawn rows and row items (render.tsx LazyRepeat).

/** Bound the first commit before the route or shelf has a measured layout. */
export function lazyInitialCount(axis: 'x' | 'y', lite: boolean, laterShelf = false): number {
  if (axis === 'y') return lite ? 1 : 3;
  return lite ? (laterShelf ? 1 : 3) : 8;
}

/** Native focus positions skip items without a stop. The inverse lookup keeps a position tied to
 * its source slot even when only a prefix of the rail is drawn. */
export function railFocusSlots(eligible: readonly boolean[]) {
  const slots: number[] = [];
  const positions = eligible.map((focusable, slot) => {
    if (!focusable) return undefined;
    const position = slots.length;
    slots.push(slot);
    return position;
  });
  return { slots, positions };
}

export interface LazySample { count: number; at: number }

export interface LazyFocusDemand {
  axis?: 'x' | 'y';
  spacerTag?: number;
  count?: number;
}

/** Focus may still be waiting after a slot mounts. A request applies to its reported prefix only. */
export function matchesLazyDemand(axis: 'x' | 'y', spacerTag: number | null | undefined, count: number, demand: LazyFocusDemand): boolean {
  return demand.axis === axis && (demand.spacerTag === undefined || demand.spacerTag === spacerTag)
    && (demand.count === undefined || demand.count === count);
}

/** The items' pitch from the spacer's offset after the drawn items: its movement between two drawn
 * counts, or, along a row (whose items start its content), its offset over the drawn count. */
export function lazyPitch(previous: LazySample | null, shown: number, at: number, axis: 'x' | 'y'): number | undefined {
  if (previous && previous.count !== shown && at !== previous.at) return Math.max(1, (at - previous.at) / (shown - previous.count));
  if (axis === 'x' && !previous && at > 0 && shown > 0) return at / shown;
  return undefined;
}

/** The spacer's extent for the items not drawn yet (at least a point, so it can be measured). */
export function lazyExtent(remaining: number, pitch: number, guess: number): number {
  return Math.max(1, remaining * (pitch || guess));
}

/** Whether the spacer's window rectangle is within reach of the screen along the axis. */
export function lazyNear(axis: 'x' | 'y', rect: { x: number; y: number; height: number }, screen: { width: number; height: number }, reach: number): boolean {
  return axis === 'y'
    ? rect.y < screen.height * (1 + reach)
    : rect.x < screen.width * (1 + reach) && rect.y < screen.height * (1 + reach) && rect.y + rect.height > -screen.height * reach;
}

/** Use the normal still-time batch, trimmed to the space left on the rail. */
export function lazyHomeBatch(axis: 'x' | 'y', batch: number, lite: boolean, pitch: number, widthLeft: number): number {
  const size = lazyBatch(axis, batch, false, lite);
  if (axis === 'y') return size;
  if (widthLeft <= 0) return 0;
  return Math.min(size, pitch > 0 ? Math.ceil(widthLeft / pitch) : 1);
}

/** Reuse the elements already drawn from this item list when a repeat extends its prefix. */
export function extendLazyPrefix<T, R>(prefix: R[], items: readonly T[], draw: (item: T, slot: number) => R, count: number): R[] {
  for (let slot = prefix.length; slot < count; slot++) prefix.push(draw(items[slot]!, slot));
  return prefix.slice(0, count);
}

/** A scroll is moving until this long after its last scroll event. */
export const LAZY_STILL_MS = 200;

/** Scroll events can stop before a focus reveal has fully settled. Leave time after the last
 * observed motion before mounting Home rows and their artwork. */
export function homeShelfScrollDelay(lastScroll: number | undefined, now: number, endedAt?: number): number {
  if (lastScroll === undefined) return 0;
  const settled = endedAt !== undefined && endedAt >= lastScroll ? endedAt : lastScroll + LAZY_STILL_MS;
  return Math.max(0, settled + 150 - now);
}

/** How far past the screen's edge, in screen lengths, items are drawn ahead. Drawing a batch holds
 * the UI thread for a few frames (creating and first drawing a row of cards), so while the viewer
 * scrolls only what the scroll is about to reach is drawn, and once it is still the page draws
 * further ahead, a little at a time, for the next scroll to find. A TV draws only what it reaches:
 * its section switches would wait on the extra rows. A page the viewer stays on can ask for more (`rest`). */
export function lazyReach(axis: 'x' | 'y', moving: boolean, tv: boolean, lite = false, untouched = false, rest = 0): number {
  // A remote moves through one row at a time, and most rows are only passed. Until a TV's row moves it holds
  // the cards on screen and nothing past them: that is half the cards of a page, with all they keep in memory.
  if (tv && axis === 'x' && untouched) return 0;
  // The lightweight tier only fills exposed space while moving. It preloads the next focus
  // targets when the scroll settles.
  if (lite) return moving ? 0 : axis === 'y' ? 1 : 0.5;
  if (moving) return 1;
  if (rest) return rest;
  if (tv) return 1;
  return axis === 'y' ? 2 : 1.5;
}

/** Items added at once: while still, one at a time for the page's rows (each is a row of cards)
 * and half a batch for a row's cards, so a touch arriving meanwhile waits on little. */
export function lazyBatch(axis: 'x' | 'y', batch: number, moving: boolean, lite = false): number {
  // The lightweight tier fills exposed space one item at a time and preloads cards in small batches.
  if (lite) return moving || axis === 'y' ? 1 : Math.max(1, Math.ceil(batch / 3));
  if (moving) return batch;
  return axis === 'y' ? 1 : Math.max(1, Math.ceil(batch / 2));
}

/** A grid's drawn count after its spacer was measured at window offset `y`: one batch more while
 * the spacer is within `reach` screen heights below the screen, or fewer than `wanted` cells are
 * drawn (a Down press waiting for its row, grid-focus.ts), and cells are left to draw; only from the
 * count that was measured (`at`), so many scroll events add one batch. A grid that grew (a person's
 * Show more taking 50 titles to 100) draws on from where it was. */
export function gridDrawn(count: number, at: number, total: number, y: number, screenHeight: number, reach: number, batch: number, wanted = 0): number {
  if (count !== at || count >= total) return count;
  return y < screenHeight * (1 + reach) || count < wanted ? count + batch : count;
}

/** Keep the first row cheap, then build a runway before a touch fling reaches the spacer. */
export function searchGridAhead(columns: number, wideAndroidTouch: boolean, narrowAndroidTouch = false) {
  if (narrowAndroidTouch) return { reach: 1.75, batch: columns * 3 };
  return { reach: wideAndroidTouch ? 0.75 : 0, batch: columns * (wideAndroidTouch ? 2 : 1) };
}

/** A narrow touch search still needs a measurable sentinel. Leave its scroll
 * extent at the last painted row so a fling cannot land in estimated space. */
export function gridSpacerHeight(rows: number, rowHeight: number, gap: number, clampToDrawn: boolean) {
  return clampToDrawn ? 1 : Math.max(1, rows * (rowHeight + gap) - gap);
}

/** Which scroll a scroll box's movement tells: the route's (its own scroll, and any vertical box
 * scrolling inside it, such as a title or person modal's body, whose grids and lazily drawn rows
 * draw ahead as it moves), a horizontal row's (its lazily drawn items), or none. */
export function scrollAudience(route: boolean, horizontal: boolean, lazyRow: boolean): 'route' | 'row' | null {
  if (route || !horizontal) return 'route';
  return lazyRow ? 'row' : null;
}

/** One Home repeat owns its focus cursor. Wake only the vertical spacer and
 * the destination rail, even when focus changes without a scroll event. */
export function shelfLookahead() {
  let next: number | undefined;
  const checks = new Map<number | undefined, () => void>();
  return {
    focus(slot: number) {
      if (next === slot + 1) return;
      next = slot + 1;
      checks.get(undefined)?.();
      checks.get(next)?.();
    },
    watch(slot: number | undefined, check: () => void) {
      checks.set(slot, check);
      return () => { if (checks.get(slot) === check) checks.delete(slot); };
    },
    // The vertical spacer starts at the first unbuilt shelf. Horizontally,
    // fill just one screen of the next shelf, never its entire catalogue.
    needs(slot: number | undefined, shown: number, x: number, width: number) {
      return next !== undefined && (slot === undefined ? shown === next : slot === next && x < width);
    },
  };
}
