import { expect, test } from 'bun:test';
import { vegaGuideReadWindow } from '../src/guide-window';

test('the Fabric guide requests bounded coverage beyond the viewport', () => {
  expect(vegaGuideReadWindow({ first: 20, last: 24, from: 120, to: 300 }, 15_000, 1440))
    .toEqual({ first: 4, last: 64, from: 30, to: 390 });
  expect(vegaGuideReadWindow({ first: 0, last: 4, from: 0, to: 180, requestedMinute: 330 }, 5, 200))
    .toEqual({ first: 0, last: 5, from: 0, to: 200, requestedMinute: 330 });
});

test('horizontal movement keeps the channel band narrow for directional time reads', () => {
  const window = { first: 20, last: 24, from: 120, to: 300, drive: 'right' } as const;
  expect(vegaGuideReadWindow(window, 15_000, 1440)).toEqual(window);
});
