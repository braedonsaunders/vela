// Pure helpers for the library letter strip and Jump panel.
import type { LibraryJumpBucket } from '@vela/core';
import type { GridLane } from '../../render-shared';
import { tvPixelScale } from '../../tv-pixel-scale';
import type { LibraryPage } from './model';
import { toolbarLayout } from './toolbar-model';

/** Gap between letter tiles in the Jump panel (px). */
export const JUMP_TILE_GAP = 8;

/** Column count for the Jump panel's letter grid so rows span the panel's inner width evenly. */
export function jumpGridColumns(innerWidth: number, isTV: boolean): number {
  const minTile = isTV ? 64 : 44;
  if (!Number.isFinite(innerWidth) || innerWidth <= minTile) return 1;
  return Math.max(1, Math.floor((innerWidth + JUMP_TILE_GAP) / (minTile + JUMP_TILE_GAP)));
}

/** Splits buckets into fixed-column rows so full rows span edge-to-edge and the last partial row aligns with them. */
export function jumpGridRows<T>(items: readonly T[], columns: number): T[][] {
  const size = Math.max(1, Math.floor(columns));
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

export function letterStripBuckets(buckets: readonly LibraryJumpBucket[] | undefined): readonly LibraryJumpBucket[] | undefined {
  if (buckets && buckets.length >= 2 && buckets.reduce((sum, bucket) => sum + bucket.count, 0) >= 80) return buckets;
}

/** How a host shows the letters. A touch-first host whose shorter side is under 600 (a phone, in
 * portrait or landscape) gets a handle that appears while the grid scrolls. Otherwise the strip
 * beside the grid where the toolbar is not in its phone layout, else none (Jump only). */
export function letterMode(viewport: { width: number; height: number }, tv: boolean, touch: boolean): 'strip' | 'handle' | undefined {
  if (!tv && touch && Math.min(viewport.width, viewport.height) < 600) return 'handle';
  return toolbarLayout(viewport.width, tv) === 'phone' ? undefined : 'strip';
}

/** The title at the top of the grid in the full library: the first visible one once the jumped
 * window has loaded, else the start it was asked for. */
export function currentTitle(page: LibraryPage | undefined, row: number): number {
  const start = page?.jumpStart ?? 0;
  return start === (page?.model?.startOffset ?? 0) && !page?.loading ? start + row : start;
}

/** The bucket containing the first visible title in the full library. */
export function bucketAt(buckets: readonly LibraryJumpBucket[], index: number): LibraryJumpBucket | undefined {
  let lo = 0;
  let hi = buckets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (buckets[mid]!.startOffset <= index) lo = mid + 1;
    else hi = mid;
  }
  return buckets[lo - 1];
}

/** Row heights for one strip: the comfortable one and the smallest still usable for the input. */
export interface LetterRows { preferred: number; minimum: number }

/** Ten-foot letter sizes are authored on tvOS's 1080-line canvas in points. A density-scaled TV
 * canvas (Android TV's 960×540 dp) scales them as the guide does, so the strip takes the same share
 * of the screen on both. */
export function tenFootUnit(width: number, height: number): number {
  return tvPixelScale(width, height) / 1.25;
}

/** The letters with titles: an empty bucket never takes a row. */
export function populatedLetters(buckets: readonly LibraryJumpBucket[]): readonly LibraryJumpBucket[] {
  return buckets.every(bucket => bucket.count > 0) ? buckets : buckets.filter(bucket => bucket.count > 0);
}

/** Every populated letter at the preferred row, else in smaller rows down to the minimum. Below the
 * minimum a pointer host spreads letters evenly across the alphabet (Jump then reaches the rest);
 * a remote host (`scroll`) keeps every letter at the minimum in a strip that scrolls with focus,
 * since a remote cannot reach a letter that is not drawn. Empty letters never take a row. */
export function fitLetters(buckets: readonly LibraryJumpBucket[], height: number, rows: LetterRows, scroll = false): { row: number; letters: readonly LibraryJumpBucket[]; scroll: boolean } {
  const letters = populatedLetters(buckets);
  const count = letters.length;
  if (!count || height <= 0) return { row: rows.preferred, letters: [], scroll: false };
  if (count * rows.preferred <= height) return { row: rows.preferred, letters, scroll: false };
  if (count * rows.minimum <= height) return { row: Math.floor(height / count), letters, scroll: false };
  if (scroll) return { row: rows.minimum, letters, scroll: true };
  return { row: rows.minimum, letters: spreadLetters(letters, Math.floor(height / rows.minimum)), scroll: false };
}

/** The scroll offset that keeps row `index` wholly inside a window `height` tall, moving as little as
 * possible from `offset` and never past either end of the `count` rows. */
export function keepRowInView(offset: number, index: number, row: number, count: number, height: number): number {
  const max = Math.max(0, count * row - height);
  const top = index * row;
  let next = offset;
  if (top < next) next = top;
  else if (top + row > next + height) next = top + row - height;
  return Math.min(max, Math.max(0, next));
}

/** The ten-foot strip's rows on a 1080-line canvas in points: 29, and a floor of 20 that every
 * built-in skin's library fits 27 letters in at 1080p, 720p and Android TV's 540 dp. The text-size
 * setting grows only the comfortable row; at the floor the glyph shrinks to the row instead. */
export function tenFootRows(unit: number, fontScale: number): LetterRows {
  return { preferred: Math.round(29 * Math.max(1, fontScale) * unit), minimum: Math.round(20 * unit) };
}

/** `slots` letters spread evenly over the library order, keeping the first and the last. */
export function spreadLetters(buckets: readonly LibraryJumpBucket[], slots: number): readonly LibraryJumpBucket[] {
  if (slots >= buckets.length) return buckets;
  if (slots < 2) return [];
  return Array.from({ length: slots }, (_, index) => buckets[Math.round(index * (buckets.length - 1) / (slots - 1))]!);
}

/** What the strip may draw in. Null: no grid (a list view), no toolbar, or a gutter too narrow for any
 * letter (NARROWEST_LANE), so Jump stays. Undefined height: the grid or the frame still measures. */
export type LetterSpaceValue = { height?: number; width: number; lane: number; inset: number; left: number; handle?: boolean } | null;

/** The phone handle's column at the frame's end edge: its grab area and the bubble beside it. */
export const HANDLE_COLUMN = 108;

/** The narrowest lane a letter is still painted in. */
const NARROWEST_LANE = 16;

/** `handle`: a phone's scroll handle, which floats over the grid's end edge and needs no free lane. */
export function letterSpace(lane: GridLane | undefined, measuring: boolean,
  bounds: { x: number; width: number; height: number } | undefined, paint: number, handle = false): LetterSpaceValue {
  if (!lane && !measuring) return null;
  if (bounds && !bounds.width) return null;
  if (handle) return { height: lane && bounds ? bounds.height : undefined, width: HANDLE_COLUMN, lane: 0, inset: 0, left: 0, handle };
  if (!lane || !bounds) return { width: 0, lane: paint, inset: 0, left: 0 };
  // A lane narrower than the wanted paint (a fixed gutter on a large web TV) paints what fits.
  const box = laneBox(lane, bounds, Math.min(paint, NARROWEST_LANE));
  if (!box) return null;
  const painted = Math.min(paint, box.width);
  return { height: bounds.height, width: box.width, lane: painted, inset: (box.width - painted) / 2, left: box.left };
}

/** The strip's horizontal position from the frame's physical left. Native right-to-left layout swaps
 * `left` to the right edge, so there it is given as `end`, which right-to-left puts on the left. */
export function laneOffset(left: number, swapped: boolean): { left: number } | { end: number } {
  return swapped ? { end: left } : { left };
}

/** The Jump button is hidden only once the strip has drawn every bucket. */
export function stripReplacesJump(height: number | undefined, shown: number, buckets: number): boolean {
  return height !== undefined && shown > 0 && shown === buckets;
}

/** The letter's font size, capped so a wide glyph (W, M) fits the lane and the row at large text. */
export function letterFontSize(wanted: number, lane: number, paintHeight: number): number {
  return Math.max(8, Math.min(wanted, (lane - 4) / 0.95, paintHeight * 0.72));
}

/** The strip's hit column, local to the route frame: the whole free lane past the grid and
 * nothing more, or undefined when the lane is narrower than the painted letter. */
export function laneBox(lane: GridLane, frame: { x: number; width: number }, paint: number): { left: number; width: number } | undefined {
  const left = Math.max(lane.from ?? frame.x, frame.x);
  const right = Math.min(lane.to ?? frame.x + frame.width, frame.x + frame.width);
  if (right - left < paint) return undefined;
  return { left: left - frame.x, width: right - left };
}

/** The bucket matching a jumped start offset, or undefined when browsing from the top. */
export function activeJumpBucket(
  buckets: readonly LibraryJumpBucket[] | undefined,
  jumpStart: number | undefined,
): LibraryJumpBucket | undefined {
  if (!buckets?.length || !jumpStart || jumpStart <= 0) return undefined;
  return bucketAt(buckets, jumpStart);
}

/** The `select:` press action for the first poster of a ready jumped window, or undefined while still
 * loading. A jump that fell back to the top lands on the top's first poster. */
export function firstPosterTarget(page: LibraryPage | undefined, targetStart: number): string[] | undefined {
  if (!page || page.loading) return undefined;
  const model = page.model;
  if (!model || (model.startOffset ?? 0) !== targetStart && page.jumpFellBack !== targetStart) return undefined;
  const first = model.items[0];
  if (!first) return [];
  return [`select:${first.id}|${first.kind}|${first.receipt}`];
}

export function letterJumpDebounce(later = setTimeout, cancelTimer = clearTimeout) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) cancelTimer(timer);
    timer = undefined;
  };
  return {
    queue(jump: () => void) {
      cancel();
      timer = later(() => { timer = undefined; jump(); }, 300);
    },
    cancel,
  };
}

/** Presses the jumped window's first poster once it is ready. `settled` hears whether a card took
 * focus; an empty window or a window that never draws its poster in time settles unfocused. */
export function jumpFocusLoop(read: () => string[] | undefined, press: (target: string[]) => boolean, options: {
  first: number; step: number; giveUp: number; settled?(focused: boolean): void;
  /** Whether focus really moved after a press; without it, a press counts as focused. */
  confirm?(): boolean;
  later?: typeof setTimeout; cancelTimer?: typeof clearTimeout; now?: () => number;
}): { cancel(): void } {
  const { later = setTimeout, cancelTimer = clearTimeout, now = Date.now } = options;
  const started = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressed = false;
  const step = () => {
    timer = undefined;
    if (pressed && options.confirm?.()) return options.settled?.(true);
    const target = read();
    if (target?.length === 0) return options.settled?.(false);
    if (target && press(target)) {
      if (!options.confirm) return options.settled?.(true);
      pressed = true;
    }
    if (now() - started > options.giveUp) return options.settled?.(false);
    timer = later(step, options.step);
  };
  timer = later(step, options.first);
  return { cancel() { if (timer !== undefined) cancelTimer(timer); timer = undefined; } };
}

/** How long the phone handle stays after the grid stops scrolling (ms). */
export const HANDLE_HIDE_MS = 1500;

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** The handle's place on its track for a title, 0 at the top and 1 at the bottom. Every bucket gets
 * an equal slice, so a letter with two titles is as easy to reach as one with two thousand; inside
 * its slice the handle follows the title's place in the bucket. */
export function handleFraction(buckets: readonly LibraryJumpBucket[], title: number): number {
  const bucket = bucketAt(buckets, title) ?? buckets[0];
  if (!bucket) return 0;
  const progress = bucket.count > 0 ? unit((title - bucket.startOffset) / bucket.count) : 0;
  return unit((buckets.indexOf(bucket) + progress) / buckets.length);
}

/** What a drag's end does: jump to a new letter, or to the top of the window already shown, and
 * whether the handle stays held (only while a jumped window is pending or loading). */
export function handleEnd(target: LibraryJumpBucket | undefined,
  page: { start: number; loadedStart: number; loading: boolean; pending: boolean }) {
  const jump = target && target.startOffset !== page.start ? target : undefined;
  const top = !!target && !jump && page.start === page.loadedStart && !page.loading;
  return { jump, top, hold: !!jump || page.loading || page.pending };
}

/** When the phone handle shows: from a scroll until HANDLE_HIDE_MS after the last one, never while
 * held (a drag, or a jumped window loading). `show` hears only changes. */
export function handleShowing(show: (shown: boolean) => void, later = setTimeout, cancelTimer = clearTimeout) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown = false;
  let held = false;
  const cancel = () => {
    if (timer !== undefined) cancelTimer(timer);
    timer = undefined;
  };
  const set = (next: boolean) => {
    if (next === shown) return;
    shown = next;
    show(next);
  };
  const arm = () => {
    cancel();
    if (!held) timer = later(() => { timer = undefined; set(false); }, HANDLE_HIDE_MS);
  };
  return {
    scrolled() {
      set(true);
      arm();
    },
    hold(on: boolean) {
      if (on === held) return;
      held = on;
      if (on) cancel();
      else if (shown) arm();
    },
    cancel,
  };
}

/** How long a card that just took focus keeps the letters closed when no release is heard (a swipe
 * on the touch surface): past the system's 0.5 s hold, so a held arrow has reported its long press
 * by then. JS hears no press-began on tvOS (a tap reports only its release, a hold only its long
 * press at 0.5 s and its end), so this one timer stands in for "the press that moved focus is
 * still down". */
export const HELD_MOVE_MS = 700;

/** How close a card's focus must follow another card's blur to count as the focus engine moving
 * between cards (one native focus update), not code placing focus. */
export const CARD_STEP_MS = 100;

/** tvOS's focus engine moves focus again and again while an arrow is held, and reports nothing to
 * the app until the press ends or, at 0.5 s, turns long. So a card that took focus by a move from
 * another card closes the letters until that press is over: any key's release, or HELD_MOVE_MS
 * with no long press. Focus placed on a card by code (from the letters, a jump, a restore) does
 * not close them, and leaving the app opens them. A fresh press from the row's last card enters;
 * a held one stops at the card. */
export function heldMoveLock(lock: (locked: boolean) => void, later = setTimeout, cancelTimer = clearTimeout, now = () => Date.now()) {
  let locked = false;
  let long = false;
  let left = -Infinity;
  // A release heard before any card moved for its press (the release can reach JS before the
  // card's focus): it belongs to the next card move only, and only within CARD_STEP_MS.
  let pendingRelease = -Infinity;
  // A card moved since the last release: that release belonged to this move's press.
  let movedSinceRelease = false;
  let onCard = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (next: boolean) => {
    if (next === locked) return;
    locked = next;
    lock(next);
  };
  const cancel = () => {
    if (timer !== undefined) cancelTimer(timer);
    timer = undefined;
  };
  const open = () => {
    cancel();
    long = false;
    set(false);
  };
  return {
    /** A library card lost focus. */
    left() {
      left = now();
      onCard = false;
    },
    /** A library card took focus. */
    moved() {
      onCard = true;
      const stepped = now() - left <= CARD_STEP_MS;
      const ended = now() - pendingRelease <= CARD_STEP_MS;
      pendingRelease = -Infinity;
      // Placed by code (no card just blurred), or reached by a press whose release JS already
      // heard: nothing is held.
      if (!stepped || ended) return open();
      movedSinceRelease = true;
      set(true);
      if (long) return;
      cancel();
      timer = later(() => { timer = undefined; if (!long) set(false); }, HELD_MOVE_MS);
    },
    key(event: { eventType?: string; eventKeyAction?: number }) {
      if (/^long(Up|Down|Left|Right)$/.test(event.eventType ?? '') && event.eventKeyAction === 0) {
        long = true;
        cancel();
        // A hold on a card closes the letters by itself, whatever the moves before it looked like.
        if (onCard) set(true);
      } else if (event.eventKeyAction === 1) {
        pendingRelease = movedSinceRelease ? -Infinity : now();
        movedSinceRelease = false;
        open();
      }
    },
    /** The app left the foreground, or the strip went away: whatever press was down is over. */
    interrupt: open,
    cancel,
  };
}

/** Whether the phone handle's grip is on screen for the route's scroll indicator: from the moment it
 * shows until its fade-out has ended (at once under Reduce Motion, which draws no fade). `report`
 * hears only changes. */
export function handlePresence(report: (present: boolean) => void, fadeMs: number, later = setTimeout, cancelTimer = clearTimeout) {
  let present = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (next: boolean) => {
    if (next === present) return;
    present = next;
    report(next);
  };
  const cancel = () => {
    if (timer !== undefined) cancelTimer(timer);
    timer = undefined;
  };
  return {
    shown(shown: boolean, still: boolean) {
      cancel();
      if (shown || still) set(shown);
      else if (present) timer = later(() => { timer = undefined; set(false); }, fadeMs);
    },
    cancel() {
      cancel();
      set(false);
    },
  };
}
