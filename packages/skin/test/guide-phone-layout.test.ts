import { describe, expect, test } from 'bun:test';
import { phoneGuideTap, guideTapLabel } from '../src/widgets/guide/phone-activation';
import { rulerTimesOffset } from '../src/widgets/guide/geometry';
import { COMPACT_PHONE_GUIDE_ROW, groupSwipeClaim, groupSwipeOpen, phoneGuideSidebar, phonePreviewFolded, phonePreviewHeight } from '../src/widgets/guide/phone-layout';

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
    expect(rulerTimesOffset(60, 88, 120, 306)).toBe(148);
    expect(rulerTimesOffset(214, 88, 120, 306)).toBe(94);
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
