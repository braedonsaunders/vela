import { describe, expect, test } from 'bun:test';
import { guideChannelIdentity, numberedChannelName, guideChannelRail, guideRulerLabelStride, guideRulerShowsLabel, guideRulerTickText, guideRulerLabelOffset } from '../src/widgets/guide/channel-layout';
import { guideNameLines } from '../src/widgets/guide/name-motion';
import { phoneGuideTap, guideTapLabel } from '../src/widgets/guide/phone-activation';
import { guideScaleMinutes, guideBand, gutter, rowHeight, rulerTimesOffset, RULER } from '../src/widgets/guide/geometry';
import { COMPACT_PHONE_GUIDE_ROW, TOUCH_GUIDE_HEADER_ESTIMATE, TOUCH_GUIDE_RULER, TOUCH_GUIDE_TOOLBAR, touchGuidePicture, fitGuideRecordings, guideHeaderSpace, phoneGuideActions, guideDaysFit, guideMenuFrame, groupSwipeClaim, groupSwipeOpen, phoneGuideSidebar, phonePreviewFolded, phonePreviewHeight } from '../src/widgets/guide/phone-layout';

test('the recording, filter and day menus stay eight points inside both sides of the window', () => {
  const insets = { top: 24, left: 0, right: 0, bottom: 16 };
  expect(guideMenuFrame(707, 823, { left: 168, right: 212, top: 180, bottom: 224 }, 240, 320, insets))
    .toEqual({ left: 8, width: 240, top: 224, maxHeight: 320 });
  expect(guideMenuFrame(360, 780, { left: 334, right: 378, top: 702, bottom: 746 }, 240, 320, insets))
    .toEqual({ left: 112, width: 240, bottom: 78, maxHeight: 320 });
  expect(guideMenuFrame(200, 500, { left: 0, right: 44, top: 100, bottom: 144 }, 240, 320, insets).width)
    .toBe(184);
});

test('the 360-point touch rail keeps a quarter of the viewport for logo and two name lines', () => {
  expect(guideChannelRail(132, 360, false, true)).toBe(90);
  expect(guideChannelRail(84, 320, false, true)).toBe(80);
  expect(guideChannelRail(84, 360, false)).toBe(84);
});

test('a crowded ruler can abbreviate an hour and place it beside the live clock', () => {
  const width = 270;
  const scale = width / 90;
  expect(guideRulerLabelStride(scale, 1, 44)).toBe(1);
  expect(guideRulerTickText('1:00 p.m.', scale, 1, true)).toBe('1:00');
  expect(guideRulerTickText('م ١:٠٠', scale, 1, true)).toBe('١:٠٠');
  expect(guideRulerTickText('1:00 p.m.', 5, 1, true)).toBe('1:00 p.m.');
  expect(guideRulerLabelOffset(221, 44, width, 72, 100)).toBe(226);
  expect(guideRulerLabelOffset(125, 44, width, 72, 100)).toBeNull();
  // The one before it ends at 224: the last time would stand on top of it.
  expect(guideRulerLabelOffset(240, 44, width, 72, 100, 224)).toBeNull();
  expect(guideRulerLabelOffset(221, 44, width, 72, 100, 215)).toBe(226);
});

describe('upright phone guide', () => {
  test('the preview grows with the phone and leaves one line for the actions', () => {
    expect(phonePreviewHeight(390, 16)).toBe(86);
    expect(phonePreviewHeight(360, 16)).toBe(74);
    expect(phonePreviewHeight(320, 16)).toBe(60);
  });

  test('legacy narrow layouts fold after scrolling down and only return near the top', () => {
    expect(phonePreviewFolded(false, 20)).toBe(false);
    expect(phonePreviewFolded(false, 48)).toBe(true);
    expect(phonePreviewFolded(true, 20)).toBe(true);
    expect(phonePreviewFolded(true, 2)).toBe(false);
    expect(phonePreviewFolded(false, -12)).toBe(false);
  });

  test('the programme times stand beside the clock, on the side with room', () => {
    expect(rulerTimesOffset(60, 88, 120, 306)).toBe(154);
    expect(rulerTimesOffset(214, 88, 120, 306)).toBe(88);
    expect(rulerTimesOffset(75, 72, 124, 230)).toBeNull();
    expect(rulerTimesOffset(null, 88, 120, 306)).toBeNull();
  });

  test('leaves the edge, vertical drags and the wrong direction alone', () => {
    expect(groupSwipeClaim(false, 19, 35, 0)).toBe(false);
    expect(groupSwipeClaim(false, 24, 18, 20)).toBe(false);
    expect(groupSwipeClaim(false, 24, -25, 3)).toBe(false);
    expect(groupSwipeClaim(false, 24, 25, 3)).toBe(true);
    expect(groupSwipeClaim(true, 24, -25, 3)).toBe(true);
  });

  test('settles by distance or a flick in either direction', () => {
    expect(groupSwipeOpen(false, 90, 0, 240)).toBe(true);
    expect(groupSwipeOpen(false, 30, 0, 240)).toBe(false);
    expect(groupSwipeOpen(false, 30, 0.6, 240)).toBe(true);
    expect(groupSwipeOpen(true, -90, 0, 240)).toBe(false);
    expect(groupSwipeOpen(true, -30, -0.6, 240)).toBe(false);
    expect(groupSwipeOpen(true, -30, 0, 240)).toBe(true);
    expect(groupSwipeOpen(false, 90, -0.6, 240)).toBe(false);
  });
});

test('a short guide reserves the whole list height by moving its preview to the side', () => {
  expect(phoneGuideSidebar(true, 440)).toBe(true);
  expect(phoneGuideSidebar(false, 320)).toBe(true);
  expect(phoneGuideSidebar(false, 520)).toBe(false);
  expect(3 * COMPACT_PHONE_GUIDE_ROW).toBe(132);
});

test('only a channel already playing in preview opens full screen on a phone tap', () => {
  const connecting = { state: 'connecting', channelId: 'one', fullscreen: false } as const;
  const playing = { ...connecting, state: 'playing' } as const;
  expect(phoneGuideTap('one', true, connecting)).toBe('preview');
  expect(phoneGuideTap('other', true, playing)).toBe('preview');
  expect(phoneGuideTap('one', true, playing)).toBe('watch');
  expect(phoneGuideTap('one', false, connecting)).toBe('watch');
  const spoken = { playing: 'one', watch: 'Watch full screen', preview: 'Play in preview' };
  expect(guideTapLabel(spoken, 'one', 'News')).toBe('News, Watch full screen');
  expect(guideTapLabel(spoken, 'other', 'Movies')).toBe('Movies, Play in preview');
});

test('a recording choice depends on full measured labels, including long translations', () => {
  expect(fitGuideRecordings(165, [67, 94], 4)).toBe('pills');
  expect(fitGuideRecordings(164, [67, 94], 4)).toBe('menu');
  expect(fitGuideRecordings(165, [113, 146], 4)).toBe('menu');
  expect(fitGuideRecordings(90, [113], 4)).toBe('single');
  expect(fitGuideRecordings(90, [65], 4)).toBe('pills');
});

test('day buttons both fit and otherwise give way to a single menu', () => {
  expect(guideDaysFit(492, 350, 142)).toBe(true);
  expect(guideDaysFit(491, 350, 142)).toBe(false);
});

test('guide scale derives the same span from measured programme space on all surfaces', () => {
  expect(guideScaleMinutes(228, 'automatic')).toBe(90);
  expect(guideScaleMinutes(495, 'automatic')).toBe(150);
  expect(guideScaleMinutes(495, 'wider')).toBe(180);
  expect(guideScaleMinutes(495, 'closer')).toBe(120);
  expect(guideScaleMinutes(1400, 'automatic')).toBe(270);
  expect(guideScaleMinutes(1400, 'automatic', true)).toBe(180);
});

test('a taller shell consumes the preview growth budget before it consumes a guide row', () => {
  const viewport = 823;
  const chrome = 44 + 32 + 1;
  const shell = 132;
  const content = 102;
  const picture = touchGuidePicture(content, 651, viewport - shell - chrome, 68,
    Math.floor(viewport * 0.38) - shell - chrome);
  const firstRow = shell + chrome + picture.header;
  expect(firstRow).toBeLessThanOrEqual(viewport * 0.38);
  expect(Math.floor((viewport - firstRow) / 68)).toBeGreaterThanOrEqual(7);
});

test.each([
  // width, height, shell through guide padding, bottom safe area, old / new whole rows
  [360, 780, 92, 24, 7, 8],
  [707, 823, 104, 24, 4, 7],
  [823, 707, 104, 24, 3, 5],
  [820, 1180, 104, 24, 7, 12],
  [1180, 820, 104, 24, 4, 7],
])('guide layout budget at %i × %i dp', (width, height, shell, bottom, before, after) => {
  const phone = width < 640;
  const oldHeader = phone ? 92 : guideBand(width, height, shell, gutter(false, width)).height;
  const oldToolbar = phone ? 44 : 56;
  const oldRowStart = shell + oldHeader + oldToolbar + 24 + RULER + 1;
  const header = phone ? oldHeader : TOUCH_GUIDE_HEADER_ESTIMATE;
  const region = header + TOUCH_GUIDE_TOOLBAR;
  const firstRow = shell + region + TOUCH_GUIDE_RULER + 1;
  expect(Math.floor((height - bottom - oldRowStart) / rowHeight(phone, false, phone))).toBe(before);
  expect(Math.floor((height - bottom - firstRow) / rowHeight(true, false, phone))).toBe(after);
  expect(region).toBeLessThanOrEqual(height * (phone ? 0.45 : 0.38));
  if (width === 707) expect(firstRow).toBeLessThanOrEqual(height * 0.38);
});

test('the touch channel rail caps its share while budgeting two name lines', () => {
  const layout = guideChannelIdentity(false, false);
  const width = guideChannelRail(288, 707 - 16, true);
  expect(width).toBe(192);
  const nameWidth = width - layout.inset * 2 - layout.logoWidth - layout.gap - 16;
  expect(guideNameLines('Game Show Central', nameWidth, text => text.length * 7.5).overflow).toBe(false);
  expect(guideNameLines('123456789012 123456789012', nameWidth, text => text.length * 7.5).overflow).toBe(false);
  expect(guideChannelRail(288, 624, true)).toBe(187);
  expect(guideChannelRail(132, 360, false)).toBe(132);
  expect(guideChannelRail(320, 1600, false)).toBe(320);
});

test('numbers of one, three, four and five digits lead names where channel numbers are announced', () => {
  for (const number of ['7', '128', '1511', '12057', '12.3']) {
    expect(numberedChannelName('News', number)).toBe(`${number} · News`);
  }
  expect(numberedChannelName('News', '')).toBe('News');
});

test('ruler label spacing keeps tick marks and drops alternate text at the first crowded scale', () => {
  expect(guideRulerLabelStride(94 / 30)).toBe(1);
  expect(guideRulerLabelStride(93 / 30)).toBe(2);
  expect([30, 60, 90, 120].filter(minute => guideRulerShowsLabel(minute, 2))).toEqual([60, 120]);
  expect(guideRulerLabelStride(1)).toBe(4);
});


test('the preview can grow on the Fold only out of width and height left after seven rows', () => {
  expect(touchGuidePicture(108, 651, 680, 68)).toEqual({ header: 148, picture: 148 });
  expect(touchGuidePicture(108, 651, 600, 68)).toEqual({ header: 124, picture: 124 });
  expect(touchGuidePicture(108, 651, 565, 68)).toEqual({ header: 108, picture: 108 });
  expect(touchGuidePicture(108, 300, 680, 68)).toEqual({ header: 108, picture: 40 });
});

test('the phone toolbar keeps the full measured switch inside its normal gutters', () => {
  const room = 360 - 2 * gutter(true, 360);
  expect(phoneGuideActions(room, 126, 4, 44)).toBe(4);
  expect(phoneGuideActions(room, 152, 4, 44)).toBe(3);
  expect(phoneGuideActions(room, 190, 4, 44)).toBe(2);
});

test('guide chrome respects a floating bar, a window inset and the TV focus margin', () => {
  expect(guideHeaderSpace(0, 0, true, true, 0).top).toBe(24);
  expect(guideHeaderSpace(0, 0, true, true, 62).top).toBe(8);
  expect(guideHeaderSpace(62, 24, false, true, 0)).toEqual({ top: 70, previous: 74, reclaimed: 4 });
  expect(guideHeaderSpace(0, 30, true, false, 0).top).toBe(30);
  expect(guideHeaderSpace(0, 30, true, false, 56).top).toBe(4);
  expect(guideHeaderSpace(0, 30, true, false, 56, true, true).top).toBe(8);
});
