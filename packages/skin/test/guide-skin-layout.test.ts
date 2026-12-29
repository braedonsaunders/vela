import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SkinDocument } from '@vela/protocol/skin';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import { velaBase } from '../src/resolve/base';
import { withBase, hasFlowHeader, overlayHeaderOffset } from '../src/resolve/inherit';
import { resolveUi } from '../src/resolve/ui';
import { tenFootUnit, tvPixelScale } from '../src/tv-pixel-scale';
import { playerPalette } from '../src/widgets/player/palette';
import { fitTransportControls, phoneControlLayout } from '../src/widgets/player/phone-layout';
import { guideBand, gutter, railWidth, rowHeight, RULER } from '../src/widgets/guide/geometry';
import { guideChannelRail } from '../src/widgets/guide/channel-layout';
import { touchGuideRail, TOUCH_GUIDE_HEADER_ESTIMATE, TOUCH_GUIDE_RULER, TOUCH_GUIDE_TOOLBAR, TV_GUIDE_HEADER_ESTIMATE, fitGuideRecordings } from '../src/widgets/guide/phone-layout';

mock.module('react-native', () => ({ Platform: { OS: 'web', isTV: false } }));
const { points } = await import('../src/css');

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const documents = [cinematicDoc];
for (const entry of readdirSync(fixtures, { withFileTypes: true })) {
  const path = join(fixtures, entry.name, 'document.ts');
  if (entry.isDirectory() && existsSync(path)) documents.push((await import(path)).default as SkinDocument);
}

const sizes = [[360, 780], [707, 823], [823, 707], [820, 1180], [1180, 820]] as const;
const report: string[] = [];

for (const skin of documents) {
  test(`${skin.name} uses the shared guide, recording and player layout budgets`, () => {
    const doc = withBase(skin, velaBase);
    const guide = doc.routes?.live;
    expect(guide === undefined || guide.type === 'widget' && guide.widget === 'guide').toBe(true);
    const cinematic = guide === undefined || guide.type === 'widget' && guide.params?.layout === 'cinematic';
    const ui = resolveUi(doc.ui);
    const colours = Object.fromEntries(Object.entries(ui).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    expect(playerPalette(colours).ink).toBeTruthy();
    const shell = doc.slots?.shell;
    const inset = overlayHeaderOffset(shell);
    const flow = hasFlowHeader(shell);
    const cells = sizes.map(([width, height]) => {
      const small = width < 640;
      // Declared shell with a 24 dp safe area. Full labels and rendered font metrics are device checks.
      const viewport = { width, height, insets: { top: 24, right: 0, bottom: 24, left: 0 } };
      const shellHeight = points(small ? inset.small : inset.wide, { viewport, axis: 'y', fontSize: 14 }) ?? 0;
      const top = shellHeight + (flow ? 0 : 12);
      const side = gutter(small, width);
      const oldHeader = small ? 92 : cinematic ? guideBand(width, height, flow ? 0 : top, side).height
        : 60 + Math.round(Math.min(168, Math.max(128, height * 0.16)) * 0.7);
      const oldRegion = oldHeader + (small ? 44 : 56);
      const newRegion = (small ? oldHeader : TOUCH_GUIDE_HEADER_ESTIMATE) + TOUCH_GUIDE_TOOLBAR;
      const oldFirst = Math.round(top + oldRegion + 24 + RULER + 1);
      const newFirst = Math.round(top + newRegion + TOUCH_GUIDE_RULER + 1);
      const row = rowHeight(true, false, small);
      const visible = Math.floor((height - viewport.insets.bottom - newFirst) / row);
      expect(newRegion).toBeLessThanOrEqual(height * (small ? 0.45 : 0.38));
      expect(newFirst).toBeLessThan(oldFirst);
      if (width === 707) {
        expect(newFirst).toBeLessThanOrEqual(height * 0.38);
        expect(visible).toBeGreaterThanOrEqual(7);
      }
      expect(fitGuideRecordings(165, [70, 96], 4)).toBe('menu');
      const chrome = phoneControlLayout(width, height, true, false);
      const button = 44; // PlayerLook.size uses unit scale on touch, independent of the document.
      const controls = fitTransportControls(width - chrome.gutter * 2, Array(5).fill(button), {
        picture: [button], pip: [button], multiview: [button], channels: [button, button], audio: [button], quality: [button], volume: [button],
      }, 116, 8);
      expect(controls.wrap).toBe(false);
      if (!small) expect(controls.inMore.has('pip')).toBe(false);
      return `${oldRegion}→${newRegion} / ${oldFirst}→${newFirst}`;
    });
    const tvWidth = 960, tvHeight = 540;
    const unit = tenFootUnit(tvWidth, tvHeight, 'normal');
    const tvViewport = { width: tvWidth, height: tvHeight, pxScale: tvPixelScale(tvWidth, tvHeight, 'normal'),
      insets: { top: 0, right: 0, bottom: 0, left: 0 } };
    const tvShell = points(inset.wide, { viewport: tvViewport, axis: 'y', fontSize: 14 }) ?? 0;
    const tvTop = tvShell + (flow ? 0 : 12 * unit);
    const tvHeader = cinematic
      ? guideBand(tvWidth / unit, tvHeight / unit, flow ? 0 : tvTop / unit, gutter(false, tvWidth / unit)).height
      : 232;
    const tvBefore = (tvHeader + 56) * unit;
    const tvAfter = (TV_GUIDE_HEADER_ESTIMATE + 56) * unit;
    const tvRuler = (RULER + 1) * unit;
    expect(tvAfter).toBeLessThan(tvBefore);
    expect(rowHeight(false, true) * unit).toBeCloseTo(57.6);
    cells.push(`${Math.round(tvBefore)}→${Math.round(tvAfter)} / ${Math.round(tvTop + tvBefore + tvRuler)}→${Math.round(tvTop + tvAfter + tvRuler)}`);
    const mouseViewport = { ...tvViewport, width: 1440, height: 900, pxScale: 1 };
    const mouseShell = points(inset.wide, { viewport: mouseViewport, axis: 'y', fontSize: 14 }) ?? 0;
    const mouseTop = mouseShell + (flow ? 0 : 12);
    const mouseHeader = cinematic ? guideBand(1440, 900, flow ? 0 : mouseTop, gutter(false, 1440)).height : 161;
    const rails = sizes.map(([width]) => {
      const small = width < 640;
      const gridWidth = width - (small ? 0 : 16);
      const before = touchGuideRail(railWidth(small), true);
      const after = guideChannelRail(before, gridWidth, !small);
      if (!small) expect(after / gridWidth).toBeLessThanOrEqual(0.30);
      return `${before}→${after}`;
    });
    cells.push(`${Math.round(railWidth(false, true) * unit)} unchanged`);
    cells.push(`${mouseHeader + 56} / ${Math.round(mouseTop + mouseHeader + 56 + RULER + 1)}`);
    report.push(`| ${skin.name} | ${cells.join(' | ')} | ${rails.join(', ')} |`);
  });
}

if (process.env.VELA_GUIDE_LAYOUT_TABLE) {
  const { afterAll } = await import('bun:test');
  afterAll(() => console.log(report.join('\n')));
}
