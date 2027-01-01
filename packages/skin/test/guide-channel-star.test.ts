import { expect, test } from 'bun:test';
import { msg } from '@vela/core';
import { guideChannelStar, guideChannelStarCanvasX, guideChannelStarLabel } from '../src/widgets/guide/channel-star';

test('the star and its edge fit inside the overlay box', () => {
  const { points, size, stroke } = guideChannelStar;
  expect(points).toHaveLength(20);
  for (const coordinate of points) {
    expect(coordinate - stroke / 2).toBeGreaterThanOrEqual(0);
    expect(coordinate + stroke / 2).toBeLessThanOrEqual(size);
  }
});

test('the overlay keeps a constant physical top-right inset on narrow and wide tiles in RTL', () => {
  const viewport = 360, left = 16;
  const { size, inset } = guideChannelStar;
  for (const width of [48, 58, 76]) {
    expect(left + width - (guideChannelStarCanvasX(left, width, false) + size)).toBe(inset);
    expect(viewport - left - (viewport - guideChannelStarCanvasX(left, width, true) + size)).toBe(inset);
  }
});

test('the spoken channel label preserves the action and announces the favourite', () => {
  expect(guideChannelStarLabel('Watch News', true)).toBe(`Watch News, ${msg('live.favourite')}`);
  expect(guideChannelStarLabel('Watch News', false)).toBe('Watch News');
});
