import { expect, test } from 'bun:test';
import { backdropTreatment } from '../src/backdrop';

test('a cover backdrop is softened only when the frame substantially enlarges its source', () => {
  const frame = { width: 1440, height: 640 };
  expect(backdropTreatment({ width: 720, height: 400 }, frame)).toEqual({ blurRadius: 3, opacity: 0.16 });
  const tiny = backdropTreatment({ width: 256, height: 240 }, frame);
  expect(tiny?.blurRadius).toBe(6);
  expect(tiny?.opacity).toBeCloseTo(0.3);
  expect(backdropTreatment({ width: 1920, height: 1080 }, frame)).toBeUndefined();
  expect(backdropTreatment({ width: 1920, height: 200 }, frame)?.blurRadius).toBeGreaterThan(3);
  expect(backdropTreatment({ width: 0, height: 0 }, frame)).toBeUndefined();
  expect(backdropTreatment({ width: 256, height: 240 }, { width: 360, height: 300 })).toBeUndefined();
});
