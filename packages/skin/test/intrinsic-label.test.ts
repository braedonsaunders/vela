import { expect, test } from 'bun:test';
import { intrinsicLabelPaintInset } from '../src/intrinsic-label';

test.each([1, 1.25, 1.7, 2])('an intrinsic label keeps its centre and gains room at scale %s', scale => {
  const inset = intrinsicLabelPaintInset(12, scale);
  const measuredText = 27;
  const controlWidth = measuredText + 2 * 12 * scale;
  const start = inset * scale;
  const end = controlWidth - start;
  expect((start + end) / 2).toBeCloseTo(controlWidth / 2);
  // The independently sized paint box can lose one physical pixel when snapped.
  expect(Math.floor((end - start) * 1.25) - 1).toBeGreaterThanOrEqual(Math.ceil(measuredText * 1.25));
});

test('an overlay with its padding on the parent can borrow the same amount', () => {
  expect(intrinsicLabelPaintInset(0)).toBe(-1);
});
