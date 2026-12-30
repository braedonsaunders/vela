import { expect, test } from 'bun:test';
import { cinematicDoc } from '../../protocol/fixtures/skins/cinematic';
import hubline from '../../protocol/fixtures/skins/hubline/document';
import index from '../../protocol/fixtures/skins/index/document';
import mochi from '../../protocol/fixtures/skins/mochi/document';
import { uiDefaults } from '../src/resolve/ui-defaults';
import { resolveUi } from '../src/resolve/ui';
import { guideChannelFailure, guideChannelFailureLabel, guideChannelFailures } from '../src/widgets/guide/channel-failure';
import { guideChannelStarLabel } from '../src/widgets/guide/channel-star';
import { guideTextContrast } from '../src/widgets/guide/contrast';

test.each([cinematicDoc, index])('channel failure signs use accessible warning and error colours in $name', skin => {
  const ui = resolveUi(skin.ui);
  const { recently, for_a_day: down } = guideChannelFailures(ui);
  expect(recently).toMatchObject({ label: 'Failed recently', fill: ui.highlight, sign: '!' });
  expect(down).toMatchObject({ label: 'Down over a day', fill: ui.live, sign: recently.sign });
  for (const { ink, fill } of [recently, down]) expect(guideTextContrast(ink, fill)).toBeGreaterThanOrEqual(4.5);
});

test.each([hubline, mochi])('a palette with a live token outside the red range uses the default red in $name', skin => {
  const ui = resolveUi(skin.ui);
  expect(ui.live).not.toBe(uiDefaults.live);
  expect(guideChannelFailures(ui).for_a_day.fill).toBe(uiDefaults.live);
});

test('a cool highlight uses the default yellow and a translucent red remains readable on art', () => {
  const statuses = guideChannelFailures({ highlight: '#3595f1', live: '#e6312a50' });
  expect(statuses.recently.fill).toBe(uiDefaults.highlight);
  expect(statuses.for_a_day.fill).toBe('#e6312a');
  expect(guideTextContrast(statuses.for_a_day.ink, statuses.for_a_day.fill)).toBeGreaterThanOrEqual(4.5);
});

test('the spoken channel label preserves its action and favourite and announces either failure', () => {
  const ui = resolveUi(undefined);
  const label = guideChannelStarLabel('Watch News', true);
  expect(guideChannelFailureLabel(label, guideChannelFailure('recently', ui))).toBe('Watch News, Favourite, Failed recently');
  expect(guideChannelFailureLabel(label, guideChannelFailure('for_a_day', ui))).toBe('Watch News, Favourite, Down over a day');
  for (const value of [undefined, null, 'unknown', 'constructor', 1]) {
    const status = guideChannelFailure(value, ui);
    expect(status).toBeUndefined();
    expect(guideChannelFailureLabel(label, status)).toBe(label);
  }
});
