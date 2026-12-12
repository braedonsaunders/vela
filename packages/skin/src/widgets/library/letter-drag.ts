// A finger dragging along the letters, shared by the strip on touch tablets and the phone's handle:
// the letter under the finger follows it, and release names at most one letter to jump to.
import type { LibraryJumpBucket } from '@vela/core';

/** Movement (px) a press on the letters needs before it counts as a drag rather than a tap. */
export const HANDLE_SLOP = 4;

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** The bucket whose slice holds a place on the track: every bucket gets an equal slice. */
export function bucketAtFraction(buckets: readonly LibraryJumpBucket[], fraction: number): LibraryJumpBucket | undefined {
  // The tolerance keeps a slice's own start (index / count) in that slice despite rounding.
  return buckets[Math.min(buckets.length - 1, Math.floor(unit(fraction) * buckets.length + 1e-9))];
}

/** One drag along the letters, measured from where it was grabbed so the grab itself never moves it.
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

/** A touch as the letters' responder hears it. `touches`: every finger down, where the host says. */
export interface HandleTouch { identifier?: number; pageY: number; touches?: readonly { identifier: number; pageY: number }[] }

/** The grab that started a drag: it follows only the finger that grabbed the letters, and gives the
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
    /** How far the grabbing finger has travelled from the grab, or undefined when the event does
     * not carry it (another finger moved; a second finger where fingers cannot be told apart). */
    travel(event: HandleTouch): number | undefined {
      const y = fingerY(event);
      return typeof y === 'number' ? y - start.pageY : undefined;
    },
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


/** A drag along the strip's column of `row`-high letters, grabbed `offsetY` into `from`'s row:
 * the letter under the finger follows it, as on the handle's track. */
export function stripDrag(letters: readonly LibraryJumpBucket[], from: LibraryJumpBucket, offsetY: number, row: number) {
  const track = Math.max(1, letters.length * row);
  return handleDrag(letters, from, (Math.max(0, letters.indexOf(from)) * row + offsetY) / track, track);
}
