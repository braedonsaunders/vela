import { expect, test } from 'bun:test';
import { statusLayout } from '../src/widgets/player/status-layout';

test('tall desktop and TV viewports keep the status card centered at full density', () => {
  const desktop = statusLayout({ width: 1280, height: 800, topInset: 108, bottomInset: 0, scale: 1, small: false });
  expect(desktop.compact).toBe(false);
  expect(desktop.top).toBe(108);
  expect(desktop.bottom).toBe(108);
  expect(desktop.availableHeight).toBe(584);
  expect(desktop.maxWidth).toBe(440);
  expect(desktop.paddingVertical).toBe(34);
  expect(desktop.titleSize).toBe(30);
  expect(desktop.pillHeight).toBe(44);

  const tv = statusLayout({ width: 1920, height: 1080, topInset: 130, bottomInset: 0, scale: 1.2, small: false });
  expect(tv.compact).toBe(false);
  expect(tv.top).toBe(130);
  expect(tv.bottom).toBe(130);
  expect(tv.availableHeight).toBe(820);
  expect(tv.maxWidth).toBe(Math.round(440 * 1.2));
  expect(tv.pillHeight).toBe(Math.round(44 * 1.2));
});

test('portrait phones stay centered and clamp card width inside horizontal margins', () => {
  const portrait = statusLayout({ width: 390, height: 844, topInset: 76, bottomInset: 0, scale: 1, small: true });
  expect(portrait.compact).toBe(false);
  expect(portrait.top).toBe(76);
  expect(portrait.bottom).toBe(76);
  expect(portrait.availableHeight).toBe(692);
  expect(portrait.maxWidth).toBe(390 - portrait.marginHorizontal * 2);
  expect(portrait.paddingVertical).toBe(26);
  expect(portrait.paddingHorizontal).toBe(22);
});

test('short landscape viewports clear the top bar, compact vertically, and widen for single-row actions', () => {
  const webLandscape = statusLayout({ width: 844, height: 390, topInset: 108, bottomInset: 0, scale: 1, small: false });
  expect(webLandscape.compact).toBe(true);
  expect(webLandscape.top).toBe(108);
  expect(webLandscape.bottom).toBe(8);
  expect(webLandscape.availableHeight).toBe(274);
  expect(webLandscape.maxWidth).toBe(600);
  expect(webLandscape.paddingVertical).toBeLessThan(26);
  expect(webLandscape.titleSize).toBeLessThan(30);
  expect(webLandscape.pillHeight).toBeLessThan(44);

  const phoneLandscape = statusLayout({ width: 726, height: 369, topInset: 58, bottomInset: 0, scale: 1, small: true });
  expect(phoneLandscape.compact).toBe(true);
  expect(phoneLandscape.top).toBe(58);
  expect(phoneLandscape.bottom).toBe(8);
  expect(phoneLandscape.availableHeight).toBe(303);
  expect(phoneLandscape.maxWidth).toBe(600);
});

test('visible bottom controls reserve bottom clearance and tighten further when very short', () => {
  const withControls = statusLayout({ width: 844, height: 390, topInset: 108, bottomInset: 95, scale: 1, small: false });
  const withoutControls = statusLayout({ width: 844, height: 390, topInset: 108, bottomInset: 0, scale: 1, small: false });
  expect(withControls.top).toBe(108);
  expect(withControls.bottom).toBe(103);
  expect(withControls.availableHeight).toBe(179);
  expect(withControls.compact).toBe(true);
  expect(withControls.paddingVertical).toBeLessThan(withoutControls.paddingVertical);
  expect(withControls.gap).toBeLessThan(withoutControls.gap);
  expect(withControls.pillHeight).toBeLessThan(withoutControls.pillHeight);
});

test('extreme tight or hidden-bar frames never produce negative room', () => {
  const squeezed = statusLayout({ width: 320, height: 120, topInset: 90, bottomInset: 80, scale: 1, small: true });
  expect(squeezed.top).toBe(90);
  expect(squeezed.bottom).toBe(88);
  expect(squeezed.availableHeight).toBe(0);
  expect(squeezed.compact).toBe(true);
  expect(squeezed.maxWidth).toBe(320 - squeezed.marginHorizontal * 2);

  const hiddenBars = statusLayout({ width: 844, height: 390, topInset: 0, bottomInset: 0, scale: 1, small: false });
  expect(hiddenBars.top).toBe(8);
  expect(hiddenBars.bottom).toBe(8);
  expect(hiddenBars.availableHeight).toBe(374);
  expect(hiddenBars.compact).toBe(false);
});
