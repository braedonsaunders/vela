import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SkinDocument } from '@vela/protocol/skin';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import { velaBase } from '../src/resolve/base';
import { withBase, hasFlowHeader, overlayHeaderOffset } from '../src/resolve/inherit';
import { resolveUi } from '../src/resolve/ui';
import { playerPalette } from '../src/widgets/player/palette';
import { fitTransportControls, phoneControlLayout } from '../src/widgets/player/phone-layout';
import { guideBand, gutter, rowHeight, RULER } from '../src/widgets/guide/geometry';
import { TOUCH_GUIDE_HEADER_ESTIMATE, TOUCH_GUIDE_RULER, TOUCH_GUIDE_TOOLBAR, fitGuideRecordings } from '../src/widgets/guide/phone-layout';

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
    report.push(`| ${skin.name} | ${cells.join(' | ')} |`);
  });
}

if (process.env.VELA_GUIDE_LAYOUT_TABLE) {
  const { afterAll } = await import('bun:test');
  afterAll(() => console.log(report.join('\n')));
}
