import { expect, mock, test } from 'bun:test';

mock.module('react-native', () => ({ Platform: { OS: 'web' } }));
mock.module('react-native-reanimated', () => ({ cubicBezier: (...values: number[]) => values }));
mock.module('../src/fonts', () => ({ faceRevision: () => 0, fontFace: (name: string) => name }));
const { boxStyle, radiusStyle } = await import('../src/translate');

const measure = { viewport: { width: 720, height: 480, insets: { top: 0, right: 0, bottom: 0, left: 0 } }, fontSize: 16, axis: 'x' as const };
const corners = (tl: number, tr: number, br: number, bl: number) => ({
  borderTopLeftRadius: tl, borderTopRightRadius: tr, borderBottomRightRadius: br, borderBottomLeftRadius: bl,
});

test('Android skin style changes always send the same four numeric corner props', () => {
  expect(boxStyle({ 'border-radius': '12px' }, measure, true).style).toMatchObject(corners(12, 12, 12, 12));
  expect(boxStyle({ 'border-radius': '8px 4px' }, measure, true).style).toMatchObject(corners(8, 4, 8, 4));
  expect(boxStyle({}, measure, true).style).toMatchObject(corners(0, 0, 0, 0));
  expect(boxStyle({ 'border-radius': 'null' }, measure, true).style).toMatchObject(corners(0, 0, 0, 0));
  expect(radiusStyle(null, measure, true)).toEqual(corners(0, 0, 0, 0));
});

test('static styles retain the single radius used by compiled widgets', () => {
  expect(boxStyle({ 'border-radius': '12px' }, measure).style.borderRadius).toBe(12);
  expect(radiusStyle(null, measure, false)).toEqual({});
});
