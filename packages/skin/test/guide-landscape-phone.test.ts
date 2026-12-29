import { expect, test } from 'bun:test';
import { guideRotationAction, phoneGuideTap } from '../src/widgets/guide/phone-activation';
import { COMPACT_PHONE_GUIDE_ROW, guidePhoneOrientation, landscapeGuideCopy, landscapeGuideDetailFits, landscapeGuideRow } from '../src/widgets/guide/phone-layout';
import { programmeBox } from '../src/widgets/guide/geometry';
import { guideHeaderLayout } from '../src/widgets/guide/preview-layout';
import { programmeSelection } from '../src/widgets/guide/selection';

const sideways = { width: 792, height: 323, phoneLayout: true, landscapePhone: true };
const upright = { ...sideways, width: 323, height: 792, landscapePhone: false };
const playing = { channelId: 'news', state: 'playing', fullscreen: false } as const;

test('a sideways phone spends the available guide height on whole rows', () => {
  const frame = guideHeaderLayout({
    ...sideways, topBefore: 62, pageY: 58, pageHeight: 265, reclaimed: 4, side: 12, bottom: 12,
    groupHeight: 0, contentHeight: 108, requiredCopy: 90, hasProgramme: true, touchHeader: false,
    tvHeader: false, phone: false, sidebar: false, landscape: true, cinematic: true, previewWidth: 198,
    sideways: true,
  });
  expect(frame.headerHeight).toBe(0);
  expect(frame.tileHeight).toBe(0);
  expect(landscapeGuideDetailFits(35, 18, 15, 2)).toBe(true);
  expect(landscapeGuideDetailFits(34, 18, 15, 2)).toBe(false);
  expect(landscapeGuideRow(1.5)).toBeGreaterThanOrEqual(30 + 15);
  expect(landscapeGuideDetailFits(landscapeGuideRow(1.5) - 15, 27, 22.5, 2)).toBe(false);
});

test('one sideways tap watches either channel and the airing action still checks the programme clock', () => {
  for (const preview of [true, false]) {
    expect(phoneGuideTap('films', preview, playing, true)).toBe('watch');
    expect(phoneGuideTap('news', preview, { ...playing, state: 'connecting' }, true)).toBe('watch');
  }
  expect(phoneGuideTap('films', true, playing)).toBe('preview');
  expect(programmeSelection(true)).toBe('watch');
  expect(programmeSelection(false)).toBe('details');
  expect(programmeSelection(false, 'catchUp')).toBe('replay');
});

test('rotation promotes a running phone preview and returns only its own full-screen watch', () => {
  const before = guidePhoneOrientation(upright, upright);
  const after = guidePhoneOrientation(sideways, sideways);
  expect(before).toBe('upright');
  expect(after).toBe('sideways');
  expect(guideRotationAction(before, after, true, playing)).toBe('promote');
  expect(guideRotationAction(before, after, true, { ...playing, state: 'connecting' })).toBeUndefined();
  expect(guideRotationAction(before, after, false, playing)).toBeUndefined();
  expect(guideRotationAction(after, after, true, playing)).toBeUndefined();
  expect(guideRotationAction(undefined, after, true, playing)).toBeUndefined();

  const watch = { ...playing, fullscreen: true };
  expect(guideRotationAction(before, after, true, watch)).toBeUndefined();
  expect(guideRotationAction(after, before, true, watch, 'rotation')).toBe('return');
  expect(guideRotationAction(after, before, true, watch)).toBeUndefined();
  // A channel tapped in the sideways guide comes back to the guide as well.
  expect(guideRotationAction(after, before, true, watch, 'sideways')).toBe('return');
  expect(guideRotationAction(after, before, false, watch, 'rotation')).toBeUndefined();
});

test('a short desktop window, tablet, Fold inner screen and TV cannot trigger phone rotation', () => {
  for (const [env, screen] of [
    [{ ...sideways, phoneLayout: false }, { width: 1440, height: 900 }],
    [sideways, { width: 1440, height: 900 }], // desktop with a coarse pointer
    [{ ...sideways, phoneLayout: false }, sideways], // excluded tablet form factor
    [sideways, { width: 960, height: 600 }], // small window on a tablet
    [sideways, { width: 844, height: 707 }], // Fold inner display
    [{ ...sideways, isTV: true }, sideways],
  ] as const) {
    const after = guidePhoneOrientation(env, screen);
    expect(after).toBeUndefined();
    expect(guideRotationAction('upright', after, true, playing)).toBeUndefined();
  }
});

test('a low guide row keeps room for a title and its details above the progress line', () => {
  const low = programmeBox(COMPACT_PHONE_GUIDE_ROW), ordinary = programmeBox(72);
  expect(low).toEqual({ top: 2, height: 39 });
  expect(ordinary).toEqual({ top: 5, height: 61 });
  const copy = landscapeGuideCopy(low.height, 1);
  expect(copy.fits).toBe(true);
  expect(copy.top).toBe(2);
  expect(low.height - copy.top - copy.title - copy.gap - copy.detail).toBe(2);
  expect(landscapeGuideCopy(low.height - 1, 1).fits).toBe(false);
  expect(landscapeGuideCopy(programmeBox(landscapeGuideRow(1.5)).height, 1.5).fits).toBe(false);
});
