import { expect, test } from 'bun:test';
import { captionAuthoredSize, captionTextHeightOverride } from '../src/caption-geometry';

test('plain captions keep their published picture heights in landscape Fit and Fill', () => {
  const aspect = 2.4;
  const reference = (fill: boolean) => captionTextHeightOverride(960, 600, aspect, fill)
    ?? (fill ? 600 : 400);
  expect(reference(false)).toBe(400);
  expect(reference(true)).toBe(600);
  expect(captionTextHeightOverride(960, 600, aspect, false)).toBeUndefined();
  expect(captionTextHeightOverride(960, 600, aspect, true)).toBeUndefined();
});

test('portrait Fit keeps its published reference and portrait Fill uses that same fitted height', () => {
  expect(captionTextHeightOverride(600, 960, 2.4, false)).toBeUndefined();
  expect(captionTextHeightOverride(600, 960, 2.4, true)).toBe(250);
  expect(captionTextHeightOverride(390, 844, 16 / 9, false)).toBeUndefined();
  expect(captionTextHeightOverride(390, 844, 16 / 9, true)).toBe(219.375);
  expect(captionTextHeightOverride(390, 844, 0, true)).toBeUndefined();
});

test('the authored canvas fits portrait Fill without squeezing a wide bitmap or script', () => {
  expect(captionAuthoredSize(600, 960, 2.4)).toEqual({ width: 600, height: 250 });
  expect(captionAuthoredSize(960, 600, 2.4)).toEqual({ width: 960, height: 400 });
});
