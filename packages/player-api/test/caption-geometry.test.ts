import { expect, test } from 'bun:test';
import { captionAuthoredSize, captionTextHeight } from '../src/caption-geometry';

test('plain captions keep their reference size through rotation and picture mode changes', () => {
  const aspect = 2.4;
  const portrait = { width: 600, height: 960 };
  const landscape = { width: 960, height: 600 };
  for (const surface of [portrait, landscape]) {
    const fitted = captionAuthoredSize(surface.width, surface.height, aspect);
    expect(captionTextHeight(surface.width, surface.height, fitted.height, aspect)).toBe(250);
    expect(captionTextHeight(surface.width, surface.height, surface.height, aspect)).toBe(250);
  }
  expect(captionTextHeight(600, 960, 180, aspect)).toBe(180);
});

test('the authored canvas fits portrait Fill without squeezing a wide bitmap or script', () => {
  expect(captionAuthoredSize(600, 960, 2.4)).toEqual({ width: 600, height: 250 });
  expect(captionAuthoredSize(960, 600, 2.4)).toEqual({ width: 960, height: 400 });
});
