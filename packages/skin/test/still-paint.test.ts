import { expect, test } from 'bun:test';
import type { CssT, RNode } from '../src/resolve';
import { isStillPaint } from '../src/still-paint';
import { accessor } from '../src/vocabulary';

type Box = Extract<RNode, { kind: 'box' }>;
const box = (style: CssT = {}, children: RNode[] = []): Box => ({
  kind: 'box', base: { style }, children, states: [], when: [], group: false, controlStates: true, order: 0,
});
const fill = { position: 'absolute', inset: '0px' };
const gradient = 'radial-gradient(circle, #fff0, #000f)';
const shadow = 'inset rgba(0, 0, 0, 0.5) 0px 0px 20px';
const wall = box({ ...fill, 'pointer-events': 'none', 'box-shadow': shadow });

test('only full parent-sized pointer-transparent boxes with costly paint qualify', () => {
  expect(isStillPaint(wall)).toBe(true);
  expect(isStillPaint(box({ ...fill, 'box-shadow': shadow }), 'none')).toBe(true);
  expect(isStillPaint(box({ ...fill, 'box-shadow': shadow }))).toBe(false);
  expect(isStillPaint(box({ ...wall.base.style, left: '1px' }))).toBe(false);
  expect(isStillPaint(box({ ...wall.base.style, width: '100px' }))).toBe(false);
  expect(isStillPaint(box({ ...wall.base.style, 'box-shadow': '0px 0px 0px 20px #000' }))).toBe(false);

  const wash = box({ 'background-image': gradient });
  expect(isStillPaint(box({ ...fill, 'pointer-events': 'none' }, [wash]))).toBe(false);
  expect(isStillPaint(box({ ...fill, 'pointer-events': 'none' }, [wash, wash]))).toBe(true);
});

test('bindings, interactive paint, motion and non-box content fail anywhere in the subtree', () => {
  const rows = wall.base.style;
  const boundPaint = box({ 'background-color': { parts: [() => 'red'] } });
  const text: RNode = { ...box(), kind: 'text', text: 'Some text' };
  const image: RNode = { ...box(), kind: 'image', src: 'static.svg', fade: false };
  const focus: Box = { ...box(), base: { style: {}, focus: { opacity: '0.5' } } };
  const moving: Box = { ...box(), motion: { keyframes: 'slide', duration: 100 } };
  const changing: Box = { ...box(), states: [{ when: [], layer: { style: { opacity: '0.5' } } }] };
  const preference = { is: 'set' as const, value: '', not: false, read: accessor('env.still')! };
  const liveGate: Box = { ...box(), when: [{ ...preference, read: () => '12:00' }] };
  for (const child of [boundPaint, text, image, focus, moving, changing, liveGate,
    box({ 'pointer-events': 'auto' }), box({ 'background-image': 'url(still.png)' }), box({ 'backdrop-filter': 'blur(10px)' })]) {
    expect(isStillPaint(box(rows, [box({}, [child])]))).toBe(false);
  }
  expect(isStillPaint(box(rows, [{ ...box(), when: [preference] }]))).toBe(true);
});

test('hidden paint does not allocate a texture', () => {
  const hidden: Record<string, string>[] = [{ display: 'none' }, { opacity: '0' }];
  for (const hide of hidden) {
    expect(isStillPaint(box({ ...wall.base.style, ...hide }))).toBe(false);
    expect(isStillPaint(box({ ...fill, 'pointer-events': 'none' }, [box({ 'box-shadow': shadow, ...hide })]))).toBe(false);
  }
});
