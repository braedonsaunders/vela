import { describe, expect, test } from 'bun:test';
import type { LibraryJumpBucket } from '@vela/core';
import { handleGrab, stripDrag } from '../src/widgets/library/letter-drag';

const letters: LibraryJumpBucket[] = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((key, index) => ({
  key, label: key, count: 5, startOffset: index * 5,
}));
const at = (key: string) => letters.find(bucket => bucket.key === key)!;

describe('dragging along the touch strip', () => {
  // 44 px rows; B is the third row (88-132), H the ninth (352-396).
  const row = 44;

  test('the letter under the finger follows a sweep from B to H, and release names H once', () => {
    const drag = stripDrag(letters, at('B'), 20, row);
    const grab = handleGrab(drag, { identifier: 1, pageY: 200 }, 'g');
    const seen: string[] = [];
    for (let y = 200; y <= 200 + 6 * row; y += 11) {
      expect(grab.move({ identifier: 1, pageY: y, touches: [{ identifier: 1, pageY: y }] }, 'g')).toBe('moved');
      const key = drag.bucket()!.key;
      if (seen.at(-1) !== key) seen.push(key);
    }
    expect(seen.join('')).toBe('BCDEFGH');
    expect(grab.release('g')?.key).toBe('H');
  });

  test('a tap or a wobble inside the slop names no letter; a sweep back to the start names none', () => {
    expect(stripDrag(letters, at('M'), 22, row).release()).toBeUndefined();
    const wobble = stripDrag(letters, at('M'), 22, row);
    wobble.move(3);
    expect(wobble.release()).toBeUndefined();
    const back = stripDrag(letters, at('M'), 22, row);
    back.move(3 * row);
    back.move(0);
    expect(back.release()).toBeUndefined();
  });

  test('the finger past either end holds the first or the last letter', () => {
    const up = stripDrag(letters, at('C'), 10, row);
    expect(up.move(-1000)?.key).toBe('#');
    const down = stripDrag(letters, at('X'), 10, row);
    expect(down.move(1000)?.key).toBe('Z');
  });

  test('a geometry change under the finger gives the drag up', () => {
    const grab = handleGrab(stripDrag(letters, at('B'), 20, row), { identifier: 1, pageY: 200 }, 'g');
    expect(grab.move({ identifier: 1, pageY: 300, touches: [{ identifier: 1, pageY: 300 }] }, 'rotated')).toBe('cancel');
    expect(grab.release('rotated')).toBeUndefined();
  });
});

describe('the strip claims a drag only from the finger that pressed it', () => {
  test('a second finger moving far away has no travel; the first finger does', () => {
    const letters = ['B', 'C', 'D', 'E', 'F', 'G', 'H'].map((key, index) => ({ key, label: key, count: 1, startOffset: index }));
    const grab = handleGrab(stripDrag(letters, letters[0]!, 20, 42), { identifier: 1, pageY: 300, touches: [{ identifier: 1, pageY: 300 }] }, 'g');
    // Finger 2 moves over H while finger 1 holds B still.
    expect(grab.travel({ identifier: 2, pageY: 560, touches: [{ identifier: 1, pageY: 300 }, { identifier: 2, pageY: 560 }] })).toBe(0);
    // Finger 1 has lifted; finger 2 alone moves: nothing to claim.
    expect(grab.travel({ identifier: 2, pageY: 600, touches: [{ identifier: 2, pageY: 600 }] })).toBeUndefined();
    // Finger 1 itself moves.
    expect(grab.travel({ identifier: 1, pageY: 310, touches: [{ identifier: 1, pageY: 310 }] })).toBe(10);
    // A host that cannot tell fingers apart: a second finger claims nothing.
    const blind = handleGrab(stripDrag(letters, letters[0]!, 20, 42), { pageY: 300 }, 'g');
    expect(blind.travel({ pageY: 560, touches: [{ identifier: 1, pageY: 300 }, { identifier: 2, pageY: 560 }] })).toBeUndefined();
    expect(blind.travel({ pageY: 320 })).toBe(20);
  });
});
