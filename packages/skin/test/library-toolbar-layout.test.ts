import { expect, test } from 'bun:test';
import { tabOverflow, toolbarFrame } from '../src/widgets/library/toolbar-layout';
import { tenFootUnit } from '../src/widgets/library/jump-model';
import { toolbarPresentation } from '../src/widgets/library/toolbar-model';

const full = { compact: false, menu: false, inlineSearch: true, iconOnly: false, countInSearch: true };

test('the full row fits when the measured space reaches the scaled budget', () => {
  for (const unit of [0.5, 1, 1.2]) {
    expect(toolbarPresentation(900 * unit, unit, 1)).toEqual(full);
    expect(toolbarPresentation(900 * unit - 1, unit, 1)).toEqual({ ...full, compact: true });
  }
});

test('a tablet keeps its tabs and field, a phone folds the tabs, and only a very narrow row hides the field', () => {
  for (const width of [764, 820]) expect(toolbarPresentation(width, 1, 1)).toEqual({ ...full, compact: true });
  expect(toolbarPresentation(600, 1, 1)).toEqual({ ...full, compact: true, menu: true });
  for (const width of [354, 390]) {
    expect(toolbarPresentation(width, 1, 1)).toEqual({ ...full, compact: true, menu: true, countInSearch: false });
  }
  expect(toolbarPresentation(320, 1, 1)).toMatchObject({ menu: true, inlineSearch: false, iconOnly: false });
  expect(toolbarPresentation(280, 1, 1)).toMatchObject({ menu: true, inlineSearch: false, iconOnly: true });
});

test('larger labels need more space, and accessibility text always uses the icon row', () => {
  expect(toolbarPresentation(1000, 1, 1.25)).toMatchObject({ compact: true, menu: false });
  expect(toolbarPresentation(1200, 1, 1.25)).toEqual(full);
  for (const scale of [1.5, 2, 3.2]) {
    expect(toolbarPresentation(1920, 1, scale)).toMatchObject({ compact: true, menu: true, inlineSearch: false, iconOnly: true });
  }
});

test('tab overflow is based on measured clipping', () => {
  expect(tabOverflow(0, 600, 400)).toEqual({ before: false, after: false });
  expect(tabOverflow(0, 400, 600)).toEqual({ before: false, after: true });
  expect(tabOverflow(100, 400, 600)).toEqual({ before: true, after: true });
  expect(tabOverflow(200, 400, 600)).toEqual({ before: true, after: false });
});

test('a ten-foot toolbar frame takes the same share of the screen on tvOS and on Android TV', () => {
  const tvOS = toolbarFrame(tenFootUnit(1920, 1080));
  const androidTV = toolbarFrame(tenFootUnit(960, 540));
  // tvOS draws on a 1080-line canvas in points; Android TV's 540 dp are twice as tall each.
  expect(tvOS).toEqual({ paddingVertical: 8, minWidth: 0 });
  expect(androidTV.paddingVertical * 2).toBe(tvOS.paddingVertical);
  // A 720-line canvas (1280 by 720 dp) too.
  expect(toolbarFrame(tenFootUnit(1280, 720)).paddingVertical * 1.5).toBeCloseTo(8, 6);
  // Phones, tablets and desktop keep their sizes.
  expect(toolbarFrame(1)).toEqual({ paddingVertical: 8, minWidth: 0 });
});
