import { expect, test } from 'bun:test';
import { interactiveLayout } from '../src/interactive/layout';

const surface = { width: 800, height: 500 };
const frame = { ...surface, x: 0, y: 0 };
const insets = { top: 20, right: 15, bottom: 10, left: 5 };
const chrome = { x: 675, y: 32, width: 96, height: 40 };

test('init reserves each nonempty safe edge and the measured toolbar', () => {
  expect(interactiveLayout(surface, frame, insets, chrome).reserved).toEqual([
    { x: 0, y: 0, width: 800, height: 20 },
    { x: 785, y: 0, width: 15, height: 500 },
    { x: 0, y: 490, width: 800, height: 10 },
    { x: 0, y: 0, width: 5, height: 500 },
    chrome,
  ]);
});

test('a resized or moved slot changes layout even with unchanged empty reserves', () => {
  const edges = { top: 0, right: 0, bottom: 0, left: 0 };
  const initial = interactiveLayout(surface, frame, edges);
  expect(initial.reserved).toEqual([]);
  const resized = interactiveLayout(surface, { ...frame, width: 700 }, edges);
  const moved = interactiveLayout(surface, { ...frame, x: 12, y: 24 }, edges);
  expect(resized.reserved).toEqual([]);
  expect(moved.reserved).toEqual([]);
  expect(resized.key).not.toBe(initial.key);
  expect(moved.key).not.toBe(initial.key);
});

test('changed trigger measurements and safe edges are translated and clipped to the slot', () => {
  const insetFrame = { x: 12, y: 10, width: 700, height: 455 };
  const initial = interactiveLayout(surface, insetFrame, insets, chrome);
  expect(initial.reserved).toEqual([
    { x: 0, y: 0, width: 700, height: 10 },
    { x: 663, y: 22, width: 37, height: 40 },
  ]);
  const moved = interactiveLayout(surface, insetFrame, insets, { ...chrome, y: 44 });
  expect(moved.reserved[1]?.y).toBe(34);
  expect(moved.key).not.toBe(initial.key);
  const safeArea = interactiveLayout(surface, insetFrame, { ...insets, top: 10 }, chrome);
  expect(safeArea.reserved).toEqual([{ x: 663, y: 22, width: 37, height: 40 }]);
  expect(safeArea.key).not.toBe(initial.key);
});

test('rotation updates the frame and equivalent measurements deduplicate', () => {
  const initial = interactiveLayout(surface, frame, insets, chrome);
  const portrait = { width: 500, height: 800 };
  const rotated = interactiveLayout(portrait, { ...portrait, x: 0, y: 0 }, insets, { ...chrome, x: 375 });
  expect(rotated.key).not.toBe(initial.key);
  expect(rotated.reserved[0]?.width).toBe(500);
  expect(interactiveLayout({ ...surface }, { ...frame }, { ...insets }, { ...chrome }).key).toBe(initial.key);
});
