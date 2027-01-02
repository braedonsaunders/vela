import { expect, test } from 'bun:test';
import type { GuideChannel } from '@vela/core';
import { airingGuideRow, guideAiringSuccessor, guideHeroSelection, guidePageSelection } from '../src/widgets/guide/focus-selection';
import { minuteWidth } from '../src/widgets/guide/geometry';
import { programmeSelection } from '../src/widgets/guide/selection';

test('every airing selection opens full screen independently of the preview channel', () => {
  expect(programmeSelection(true)).toBe('watch');
});

test('future and ended programmes retain details without tuning', () => {
  expect(programmeSelection(false)).toBe('details');
});

test('a past programme the archive holds plays from the archive; Start over stays a panel action', () => {
  expect(programmeSelection(false, 'catchUp')).toBe('replay');
  expect(programmeSelection(true, 'startOver')).toBe('watch');
  expect(programmeSelection(false, '')).toBe('details');
});

test('an opening or Now can use another airing row when the preferred row has a known gap', () => {
  const rows = [
    { listingsLoaded: true, programmes: [{ at: 1437, span: 2 }] },
    { listingsLoaded: true, programmes: [{ at: 1440, span: 140 }] },
  ] as GuideChannel[];
  expect(airingGuideRow(rows, 0, 1470)).toBe(1);
  expect(airingGuideRow(rows, 1, 1532)).toBe(1);
  expect(airingGuideRow(rows, 0, 1600)).toBe(0);
  expect(airingGuideRow([{ ...rows[0]!, listingsLoaded: false }, rows[1]!], 0, 1470)).toBe(0);
});

test('returning from playback restores the saved programme on a non-first channel', async () => {
  const { playbackGuideSelection } = await import('../src/widgets/guide/focus-selection');
  const opener = { id: 'farscape', at: 180, span: 60 };
  const rows = [
    { id: 'chroma', programmes: [{ id: 'matlock', at: 180, span: 60 }] },
    { id: 'riot', programmes: [opener, { id: 'next', at: 240, span: 60 }] },
  ] as unknown as import('@vela/core').GuideChannel[];
  const place = { channel: 'riot', programme: opener.id };
  expect(playbackGuideSelection(rows, place, 223)).toMatchObject({ index: 1, programme: opener, minute: 223 });
  expect(playbackGuideSelection(rows, place, 260)).toMatchObject({ index: 1, programme: opener });
  expect(playbackGuideSelection(rows, { ...place, programme: 'expired' }, 260)?.programme?.id).toBe('next');
  expect(playbackGuideSelection(rows, { ...place, channel: 'missing' }, 260)).toBeUndefined();
});

test('the guide header follows the visible lineup without carrying over an excluded programme', () => {
  const drama = { id: 'drama', at: 0, span: 60 };
  const hockey = { id: 'hockey', at: 0, span: 60 } as unknown as GuideChannel['programmes'][number];
  const news = { id: 'news', programmes: [] } as unknown as GuideChannel;
  const sports = { id: 'sports', nowId: hockey.id, programmes: [hockey] } as unknown as GuideChannel;
  const selected = { channel: 'abc', programme: drama.id, snapshot: drama } as Parameters<typeof guideHeroSelection>[2];

  expect(guideHeroSelection([news, sports], undefined, selected)).toEqual({ channel: sports, programme: hockey });
  expect(guideHeroSelection([], undefined, selected)).toBeUndefined();
  expect(guideHeroSelection([news, sports], undefined, { channel: news.id, programme: '' }))
    .toEqual({ channel: news, programme: undefined });
});

test('a guide opened before a channel had its listings names what is on once they come, and empty time stays empty', () => {
  const hockey = { id: 'hockey', at: 0, span: 60 } as unknown as GuideChannel['programmes'][number];
  const opened = { channel: 'sports', programme: '' };
  const waiting = { id: 'sports', nowId: '', programmes: [] } as unknown as GuideChannel;
  const listed = { id: 'sports', nowId: hockey.id, programmes: [hockey] } as unknown as GuideChannel;
  expect(guideHeroSelection([waiting], undefined, opened)?.programme).toBeUndefined();
  expect(guideHeroSelection([listed], undefined, opened)?.programme).toBe(hockey);
  expect(guideHeroSelection([listed], undefined, { ...opened, snapshot: null })?.programme).toBeUndefined();
});

test('a link to a channel alone names what is on now; one with a time can land on empty time', () => {
  const hockey = { id: 'hockey', at: 0, span: 60 } as unknown as GuideChannel['programmes'][number];
  const rows = [{ id: 'sports', nowId: hockey.id, programmes: [hockey] }] as unknown as GuideChannel[];
  const opened = (minute: number) => guideHeroSelection(rows, undefined,
    guidePageSelection({ channel: '', programme: '' }, undefined, { channelId: 'sports', programmeId: '', minute }))?.programme;
  expect(opened(-1)).toBe(hockey);
  expect(opened(300)).toBeUndefined();
});

test('a retained guide uses the Search programme until the viewer chooses another and restores its selection on Back', () => {
  const morning = { id: 'morning', at: 0, span: 60 };
  const afternoon = { id: 'afternoon', at: 2340, span: 60 };
  const news = { id: 'news', nowId: morning.id, programmes: [morning] };
  const sports = { id: 'sports', nowId: morning.id, programmes: [morning] };
  const rows = [news, sports] as unknown as GuideChannel[];
  const ordinary = { channel: 'sports', programme: morning.id };
  const handOff = { channelId: 'news', programmeId: afternoon.id };
  const selected = guidePageSelection(ordinary, undefined, handOff);
  expect(guideHeroSelection(rows, undefined, selected)).toMatchObject({ channel: { id: 'news' }, programme: undefined });

  const filled = [{ ...news, programmes: [morning, afternoon] }, sports] as unknown as GuideChannel[];
  expect(guideHeroSelection(filled, undefined, selected)).toMatchObject({ channel: { id: 'news' }, programme: afternoon });
  const viewerChoice = { channel: 'news', programme: morning.id };
  expect(guidePageSelection(ordinary, viewerChoice, handOff)).toBe(viewerChoice);
  expect(guidePageSelection(ordinary, viewerChoice)).toBe(ordinary);
});

test('guide zoom fits the advertised duration after the timeline changes width', () => {
  for (const timeline of [760, 1080, 1540]) {
    expect(timeline / minuteWidth(false, 0, timeline)).toBeCloseTo(270);
    expect(timeline / minuteWidth(false, 1, timeline)).toBeCloseTo(180);
    expect(timeline / minuteWidth(false, 2, timeline)).toBeCloseTo(120);
  }
  expect(minuteWidth(true, 2, 320)).toBe(4);
});

test('the airing selection moves to the same channel’s next programme after a gap', () => {
  const previous = { id: 'news', ended: false } as GuideChannel['programmes'][number];
  const next = { id: 'sports', airing: true } as GuideChannel['programmes'][number];
  const channel = { id: 'one', nowId: next.id, programmes: [previous, next] } as GuideChannel;
  expect(guideAiringSuccessor(channel, previous, undefined)).toBeUndefined();
  const ended = { ...previous, ended: true };
  expect(guideAiringSuccessor({ ...channel, nowId: '' }, ended, undefined)).toBeUndefined();
  expect(guideAiringSuccessor(channel, ended, undefined)).toBe(next);
});
