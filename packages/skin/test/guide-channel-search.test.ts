import { expect, test } from 'bun:test';
import type { GuideChannel, GuideProgramme } from '@vela/core';
import { filterGuideChannels, matchesChannelSearch, wideGuideSearchControls } from '../src/widgets/guide/geometry';

function programme(overrides: Partial<GuideProgramme> = {}): GuideProgramme {
  return {
    id: 'p1',
    name: '',
    summary: '',
    airing: true,
    ended: false,
    startsInLabel: '',
    startLabel: '8:00 PM',
    endLabel: '9:00 PM',
    at: 0,
    span: 60,
    progress: 50,
    remainingLabel: '30 min',
    durationLabel: '60 min',
    startsLabel: '',
    episode: '',
    rating: '',
    genre: '',
    tone: 0,
    art: '',
    replay: '',
    ...overrides,
  };
}

function channel(id: string, name: string, number: string, overrides: Partial<GuideChannel> = {}): GuideChannel {
  return {
    id,
    name,
    number,
    group: 'General',
    guideIds: [],
    favorite: false,
    listed: true,
    listingsLoaded: true,
    logo: '',
    now: '',
    next: '',
    nowId: '',
    nowProgress: 0,
    nowRemaining: '',
    nextLabel: '',
    nowArt: '',
    nowEpisode: '',
    nowGenre: '',
    nowEnds: '',
    programmes: [],
    archiveDays: 0,
    nowStartOver: false,
    ...overrides,
  };
}

const guides = [
  { id: 'g-sports', name: 'Live Sports' },
  { id: 'g-news', name: 'World News' },
];

const sample: GuideChannel[] = [
  channel('1', 'ESPN 2 HD', '101', {
    group: 'Sports',
    guideIds: ['g-sports'],
    now: 'SportsCenter',
    next: 'NBA Countdown',
    programmes: [
      programme({ name: 'Monday Night Football', episode: 'Chiefs vs Bills', summary: 'Regular season matchup', genre: 'Football', rating: 'TV-G' }),
    ],
  }),
  channel('2', 'TSN 1', '102', {
    group: 'Canada Sports',
    guideIds: ['g-sports'],
    programmes: [
      programme({ id: 'gap', name: 'Unlisted Broadcast', summary: 'Should be ignored', guideGap: true }),
    ],
  }),
  channel('3', 'BBC One', '204', {
    group: 'UK',
    guideIds: ['g-news'],
    nextLabel: '10:00 PM · News at Ten',
  }),
  channel('4', 'USA Network', '305', {
    group: 'Entertainment',
    programmes: [
      programme({ name: 'Premier League Soccer', episode: 'Leeds United vs. Everton', summary: 'Live from Elland Road', genre: 'Soccer', rating: 'TV-PG' }),
    ],
  }),
];

test('wide TV guides expose a search toggle and only open the field after it is selected', () => {
  expect(wideGuideSearchControls(true, false)).toEqual({ toggle: true, toolbarField: false, expandedField: false });
  expect(wideGuideSearchControls(true, true)).toEqual({ toggle: true, toolbarField: false, expandedField: true });
  expect(wideGuideSearchControls(false, false)).toEqual({ toggle: false, toolbarField: true, expandedField: false });
});

test('empty or whitespace query returns the original array reference', () => {
  expect(filterGuideChannels(sample, '', guides)).toBe(sample);
  expect(filterGuideChannels(sample, '   ', guides)).toBe(sample);
  expect(matchesChannelSearch(sample[0]!, '')).toBe(true);
});

test('matches channel name, number, group, and named guide', () => {
  expect(filterGuideChannels(sample, 'espn', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, '204', guides).map(c => c.id)).toEqual(['3']);
  expect(filterGuideChannels(sample, 'canada', guides).map(c => c.id)).toEqual(['2']);
  expect(filterGuideChannels(sample, 'world news', guides).map(c => c.id)).toEqual(['3']);
});

test('matches now, next, and nextLabel programme info', () => {
  expect(filterGuideChannels(sample, 'sportscenter', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'nba countdown', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'news at ten', guides).map(c => c.id)).toEqual(['3']);
});

test('matches the current programme episode and genre shown for a live channel', () => {
  const airing = channel('5', 'Local One', '501', {
    nowEpisode: 'The Mountain Rescue',
    nowGenre: 'Documentary',
  });
  expect(filterGuideChannels([airing], 'mountain rescue').map(c => c.id)).toEqual(['5']);
  expect(filterGuideChannels([airing], 'documentary').map(c => c.id)).toEqual(['5']);
});

test('matches loaded EPG programme name, episode, summary, genre, and rating', () => {
  expect(filterGuideChannels(sample, 'chiefs bills', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'elland road', guides).map(c => c.id)).toEqual(['4']);
  expect(filterGuideChannels(sample, 'football', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'tv-pg', guides).map(c => c.id)).toEqual(['4']);
});

test('supports cross-field multi-token queries', () => {
  expect(filterGuideChannels(sample, 'usa soccer', guides).map(c => c.id)).toEqual(['4']);
  expect(filterGuideChannels(sample, '101 sportscenter', guides).map(c => c.id)).toEqual(['1']);
});

test('ignores guideGap placeholder programmes', () => {
  expect(filterGuideChannels(sample, 'unlisted broadcast', guides)).toEqual([]);
  expect(filterGuideChannels(sample, 'should be ignored', guides)).toEqual([]);
});

test('returns empty array when nothing matches', () => {
  expect(filterGuideChannels(sample, 'hbo max', guides)).toEqual([]);
  expect(filterGuideChannels(sample, '999', guides)).toEqual([]);
});
