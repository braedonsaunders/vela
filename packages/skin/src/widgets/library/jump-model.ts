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

/** Every populated letter at the preferred row, else in smaller rows down to the minimum, else
 * letters spread evenly across the alphabet at the minimum (Jump then reaches the rest). Empty
 * letters never take a row. */
export function fitLetters(buckets: readonly LibraryJumpBucket[], height: number, rows: LetterRows): { row: number; letters: readonly LibraryJumpBucket[] } {
  const letters = populatedLetters(buckets);
  const count = letters.length;
  if (!count || height <= 0) return { row: rows.preferred, letters: [] };
  if (count * rows.preferred <= height) return { row: rows.preferred, letters };
  if (count * rows.minimum <= height) return { row: Math.floor(height / count), letters };
  return { row: rows.minimum, letters: spreadLetters(letters, Math.floor(height / rows.minimum)) };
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

/** What the strip may draw in. Null: no grid (a list view), no toolbar, or a gutter narrower than the
 * painted letter, so Jump stays. Undefined height: the grid or the frame still measures. */
export type LetterSpaceValue = { height?: number; width: number; lane: number; inset: number; left: number; handle?: boolean } | null;

/** The phone handle's column at the frame's end edge: its grab area and the bubble beside it. */
export const HANDLE_COLUMN = 108;

/** `handle`: a phone's scroll handle, which floats over the grid's end edge and needs no free lane. */
export function letterSpace(lane: GridLane | undefined, measuring: boolean,
  bounds: { x: number; width: number; height: number } | undefined, paint: number, handle = false): LetterSpaceValue {
  if (!lane && !measuring) return null;
  if (bounds && !bounds.width) return null;
  if (handle) return { height: lane && bounds ? bounds.height : undefined, width: HANDLE_COLUMN, lane: 0, inset: 0, left: 0, handle };
  if (!lane || !bounds) return { width: 0, lane: paint, inset: 0, left: 0 };
  const box = laneBox(lane, bounds, paint);
  return box ? { height: bounds.height, width: box.width, lane: paint, inset: (box.width - paint) / 2, left: box.left } : null;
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

/** Movement (px) a press on the handle needs before it counts as a drag rather than a tap. */
export const HANDLE_SLOP = 4;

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

/** The bucket whose slice holds a place on the track (the same equal slices as handleFraction). */
export function bucketAtFraction(buckets: readonly LibraryJumpBucket[], fraction: number): LibraryJumpBucket | undefined {
  // The tolerance keeps a slice's own start (index / count) in that slice despite rounding.
  return buckets[Math.min(buckets.length - 1, Math.floor(unit(fraction) * buckets.length + 1e-9))];
}

/** One drag of the handle, measured from where it was grabbed so the grab itself never moves it.
 * Nothing is asked of the server while it moves: release names the one bucket to jump to, if any. */
export function handleDrag(buckets: readonly LibraryJumpBucket[], from: LibraryJumpBucket | undefined, fraction: number, track: number) {
  let at = unit(fraction);
  let moved = false;
  return {
    /** `dy`: the finger's travel from the grab point. Returns the bucket under it. */
    move(dy: number) {
      if (Math.abs(dy) >= HANDLE_SLOP) moved = true;
      at = unit(fraction + dy / Math.max(1, track));
      return bucketAtFraction(buckets, at);
    },
    fraction: () => at,
    bucket: () => bucketAtFraction(buckets, at),
    /** The bucket to jump to: none after a tap, or when the finger ends on the letter it started at. */
    release(): LibraryJumpBucket | undefined {
      const to = bucketAtFraction(buckets, at);
      return moved && to !== from ? to : undefined;
    },
  };
}

/** A touch as the handle's responder hears it. `touches`: every finger down, where the host says. */
export interface HandleTouch { identifier?: number; pageY: number; touches?: readonly { identifier: number; pageY: number }[] }

/** The grab that started a drag: it follows only the finger that grabbed the handle, and gives the
 * drag up (no jump) when the track's geometry changes under it (a rotation, the keyboard, the
 * toolbar measuring again) or when a second finger arrives on a host that cannot tell fingers apart. */
export function handleGrab(drag: ReturnType<typeof handleDrag>, start: HandleTouch, geometry: string) {
  const id = start.identifier;
  const fingerY = (event: HandleTouch): number | 'cancel' | undefined => {
    const touches = event.touches ?? [];
    if (id === undefined) return touches.length > 1 ? 'cancel' : event.pageY;
    if (!touches.length) return event.identifier === id ? event.pageY : undefined;
    return touches.find(touch => touch.identifier === id)?.pageY;
  };
  return {
    drag,
    geometry,
    /** `moved`: the drag follows the grabbing finger; `ignored`: another finger moved. */
    move(event: HandleTouch, now: string): 'moved' | 'ignored' | 'cancel' {
      if (now !== geometry) return 'cancel';
      const y = fingerY(event);
      if (y === 'cancel') return 'cancel';
      if (y === undefined) return 'ignored';
      drag.move(y - start.pageY);
      return 'moved';
    },
    /** Another finger touched down: where fingers cannot be told apart, it ends the drag at once,
     * even if it lifts again without moving. */
    touched(event: HandleTouch): 'held' | 'cancel' {
      return id === undefined && (event.touches?.length ?? 0) > 1 ? 'cancel' : 'held';
    },
    /** The letter to jump to, or none when the track changed after the drag's last frame was drawn
     * (a release that lands before a rotation is laid out would map the finger on the old scale). */
    release(now: string): LibraryJumpBucket | undefined {
      return now === geometry ? drag.release() : undefined;
    },
  };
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
 * on the touch surface, a programmatic move): past the system's 0.5 s hold, so a held arrow has
 * reported its long press by then. */
export const HELD_MOVE_MS = 700;

/** tvOS's focus engine moves focus again and again while an arrow is held, and reports nothing to
 * the app until the press ends or, at 0.5 s, turns long. So a card taking focus closes the letters
 * until that press is over: its release (any key up), or the end of the long press it became. A
 * fresh press from the row's last card then enters; a held one stops at the card. */
export function heldMoveLock(lock: (locked: boolean) => void, later = setTimeout, cancelTimer = clearTimeout) {
  let locked = false;
  let long = false;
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
    moved() {
      set(true);
      cancel();
      timer = later(long ? open : () => { timer = undefined; if (!long) set(false); }, long ? 10_000 : HELD_MOVE_MS);
    },
    key(event: { eventType?: string; eventKeyAction?: number }) {
      const held = /^long(Up|Down|Left|Right)$/.test(event.eventType ?? '');
      if (held && event.eventKeyAction === 0) {
        long = true;
        cancel();
        // A release never heard (the app left mid-press) must not close the letters for good.
        timer = later(open, 10_000);
      } else if (event.eventKeyAction === 1 && (held || !long)) open();
    },
    cancel,
  };
}
