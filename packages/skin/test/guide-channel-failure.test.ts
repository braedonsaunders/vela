import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SkinDocument } from '@vela/protocol/skin';
import { cinematicDoc } from '../../protocol/fixtures/skins/cinematic';
import hubline from '../../protocol/fixtures/skins/hubline/document';
import index from '../../protocol/fixtures/skins/index/document';
import mochi from '../../protocol/fixtures/skins/mochi/document';
import { uiDefaults } from '../src/resolve/ui-defaults';
import { resolveUi } from '../src/resolve/ui';
import { guideChannelFailure, guideChannelFailureLabel, guideChannelFailures, guideFailureSignSize,
  guidePillMetrics, guideRailSubtitle } from '../src/widgets/guide/channel-failure';
import { guideChannelStarLabel } from '../src/widgets/guide/channel-star';
import { guideProgrammeColours, guideRailSurfaces, guideTextContrast } from '../src/widgets/guide/contrast';

function statusesFor(ui: ReturnType<typeof resolveUi>) {
  return guideChannelFailures(ui, ui.page, guideProgrammeColours(ui).railOn);
}

test.each([cinematicDoc, index])('channel failure signs use accessible warning and error colours in $name', skin => {
  const ui = resolveUi(skin.ui);
  const { recently, for_a_day: down } = statusesFor(ui);
  expect(recently).toMatchObject({ label: 'Failed recently', fill: ui.highlight, sign: '!' });
  expect(down).toMatchObject({ label: 'Down over a day', fill: ui.live, sign: recently.sign });
  for (const { ink, fill } of [recently, down]) expect(guideTextContrast(ink, fill)).toBeGreaterThanOrEqual(4.5);
});

test.each([hubline, mochi])('a palette with a live token outside the red range uses the default red in $name', skin => {
  const ui = resolveUi(skin.ui);
  expect(ui.live).not.toBe(uiDefaults.live);
  expect(statusesFor(ui).for_a_day.fill).toBe(uiDefaults.live);
});

test('a cool highlight uses the default yellow and a translucent red remains readable on art', () => {
  const statuses = statusesFor({ ...uiDefaults, highlight: '#3595f1', live: '#e6312a50' });
  expect(statuses.recently.fill).toBe(uiDefaults.highlight);
  expect(statuses.for_a_day.fill).toBe('#e6312a');
  expect(guideTextContrast(statuses.for_a_day.ink, statuses.for_a_day.fill)).toBeGreaterThanOrEqual(4.5);
});

test('the spoken channel label preserves its action and favourite and announces either failure', () => {
  const statuses = statusesFor(resolveUi(undefined));
  const label = guideChannelStarLabel('Watch News', true);
  expect(guideChannelFailureLabel(label, guideChannelFailure('recently', statuses))).toBe('Watch News, Favourite, Failed recently');
  expect(guideChannelFailureLabel(label, guideChannelFailure('for_a_day', statuses))).toBe('Watch News, Favourite, Down over a day');
  for (const value of [undefined, null, 'unknown', 'constructor', 1]) {
    const status = guideChannelFailure(value, statuses);
    expect(status).toBeUndefined();
    expect(guideChannelFailureLabel(label, status)).toBe(label);
  }
});

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const skins = [cinematicDoc];
for (const entry of readdirSync(fixtures, { withFileTypes: true })) {
  const path = join(fixtures, entry.name, 'document.ts');
  if (entry.isDirectory() && existsSync(path)) skins.push((await import(path)).default as SkinDocument);
}

test.each(skins)('failure words and pills have 4.5:1 contrast in $name', skin => {
  const ui = resolveUi(skin.ui);
  const { railOn } = guideProgrammeColours(ui);
  const { normal, highlighted } = guideRailSurfaces(ui.page, railOn, ui.page);
  for (const status of Object.values(statusesFor(ui))) {
    expect(guideTextContrast(status.railInk, normal)).toBeGreaterThanOrEqual(4.5);
    expect(guideTextContrast(status.railOnInk, highlighted)).toBeGreaterThanOrEqual(4.5);
    expect(guideTextContrast(status.ink, status.fill)).toBeGreaterThanOrEqual(4.5);
  }
});

test('the failure colours follow both dark and light row surfaces', () => {
  const statuses = guideChannelFailures(uiDefaults, '#15191e', 'rgba(255, 255, 255, 0.95)');
  const surfaces = guideRailSurfaces('#15191e', 'rgba(255, 255, 255, 0.95)', '#15191e');
  for (const status of Object.values(statuses)) {
    expect(status.railInk).not.toBe(status.railOnInk);
    expect(guideTextContrast(status.railInk, surfaces.normal)).toBeGreaterThanOrEqual(4.5);
    expect(guideTextContrast(status.railOnInk, surfaces.highlighted)).toBeGreaterThanOrEqual(4.5);
  }
});

test('failure words take the place of progress, group and the empty-listings label', () => {
  const { recently, for_a_day } = statusesFor(resolveUi(undefined));
  expect(guideRailSubtitle(recently, 0, 'News', 'No listings', false)).toBe('Failed recently');
  expect(guideRailSubtitle(for_a_day, null, 'News', 'No listings', false)).toBe('Down over a day');
  expect(guideRailSubtitle(for_a_day, null, 'News', 'No listings', true)).toBe('Down over a day');
  expect(guideRailSubtitle(undefined, 0, 'News', 'No listings', false)).toBeUndefined();
  expect(guideRailSubtitle(undefined, null, 'News', 'No listings', false)).toBe('News');
  expect(guideRailSubtitle(undefined, null, 'News', 'No listings', true)).toBe('No listings');
  expect(guideFailureSignSize(recently, 24)).toBe(12);
  expect(guideFailureSignSize(recently, 54)).toBe(18);
  expect(recently.pill).toEqual(guidePillMetrics(9));
});
