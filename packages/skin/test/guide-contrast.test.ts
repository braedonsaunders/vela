import { expect, test } from 'bun:test';
import { readableInk, guideProgrammeColours, guideTextContrast } from '../src/widgets/guide/contrast';
import { solid } from '../src/screen/colour';
import { resolveUi } from '../src/resolve/ui';
import mochi from '../../protocol/fixtures/skins/mochi/document';

test('live labels choose the higher-contrast ink from the skin palette', () => {
  expect(readableInk('#e8513f', '#f5f1e9', '#111419')).toBe('#111419');
  expect(readableInk('#1b2430', '#ffffff', '#111419')).toBe('#ffffff');
});

test('Mochi programme names and details read on past, current, and focused cells', () => {
  const ui = resolveUi(mochi.ui);
  const palette = guideProgrammeColours(ui);
  for (const pair of palette.pairs) {
    for (const background of pair.backgrounds) expect(guideTextContrast(pair.ink, background)).toBeGreaterThanOrEqual(4.5);
  }
  expect(palette.programmeLiveInk).not.toBe(ui.accent);
  expect(guideTextContrast(palette.previewInk, '#ffffff')).toBeLessThan(4.5);
  expect(guideTextContrast(palette.previewInk, '#3d3d3d')).toBeGreaterThanOrEqual(4.5);
});

test('a panel over the guide lets no text through', () => {
  expect(solid('rgba(17, 20, 25, 0.8)')).toBe('rgba(17, 20, 25, 1)');
  expect(solid('#11141980')).toBe('rgba(17, 20, 25, 1)');
});
