import { expect, test } from 'bun:test';
import type { GuideChannel, GuideProgramme } from '@vela/core';
import { filterGuideChannels, indexGuideChannelSearch, matchesChannelSearch, searchGuideChannelIndex, wideGuideSearchControls } from '../src/widgets/guide/geometry';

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

test('matches loaded EPG programme name, episode, and genre without broad summary or rating matches', () => {
  expect(filterGuideChannels(sample, 'chiefs bills', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'elland road', guides)).toEqual([]);
  expect(filterGuideChannels(sample, 'football', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'tv-pg', guides)).toEqual([]);
});

test('supports multi-token matches across identity and programme fields', () => {
  expect(filterGuideChannels(sample, 'usa soccer', guides).map(c => c.id)).toEqual(['4']);
  expect(filterGuideChannels(sample, '101 sportscenter', guides).map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'sports football', guides).map(c => c.id)).toEqual(['1']);
});

test('returns identity and high-signal programme matches while ignoring summary-only mentions', () => {
  const channels = [
    channel('cnn', 'CNN', '200'),
    channel('hln', 'HLN', '201', { programmes: [programme({ summary: 'CNN breaking news coverage' })] }),
    channel('discovery', 'Discovery Channel', '202'),
    channel('trek', 'Other Channel', '203', { programmes: [programme({ name: 'Star Trek: Discovery' })] }),
  ];
  expect(filterGuideChannels(channels, 'cnn').map(c => c.id)).toEqual(['cnn']);
  expect(filterGuideChannels(channels, 'discovery').map(c => c.id)).toEqual(['discovery', 'trek']);
});

test('programme search falls back when no channel identity matches', () => {
  const channels = [channel('local', 'Local One', '501', {
    programmes: [programme({ name: 'Mystery at Noon' })],
  })];
  expect(filterGuideChannels(channels, 'mystery noon').map(c => c.id)).toEqual(['local']);
});

test('reuses a normalized index for repeated queries across a large lineup', () => {
  const channels = Array.from({ length: 1200 }, (_, i) => channel(`ch-${i}`, `Channel ${i}`, `${i + 1}`, {
    number: `${9000 + i}`,
    group: i % 2 ? 'Sports' : 'News',
    programmes: [programme({ name: `Show ${i}`, summary: `Episode detail ${i}` })],
  }));
  const index = indexGuideChannelSearch(channels, guides);
  expect(searchGuideChannelIndex(index, 'channel 1199').map(c => c.id)).toEqual(['ch-1199']);
  expect(searchGuideChannelIndex(index, '9112').map(c => c.id)).toEqual(['ch-112']);
  expect(searchGuideChannelIndex(index, 'show 812').map(c => c.id)).toEqual(['ch-812']);
  expect(searchGuideChannelIndex(index, 'sports').length).toBe(600);
});

test('a rebuilt index follows fresh programme rows for the same channel when the guide day changes', () => {
  const yesterday = [channel('same', 'Same Channel', '601', {
    programmes: [programme({ name: 'Yesterday Programme' })],
  })];
  const yesterdayIndex = indexGuideChannelSearch(yesterday, guides);
  const tomorrow = [channel('same', 'Same Channel', '601', {
    programmes: [programme({ name: 'Tomorrow Programme' })],
  })];
  const tomorrowIndex = indexGuideChannelSearch(tomorrow, guides);
  expect(searchGuideChannelIndex(yesterdayIndex, 'yesterday').map(c => c.id)).toEqual(['same']);
  expect(searchGuideChannelIndex(yesterdayIndex, 'tomorrow')).toEqual([]);
  expect(searchGuideChannelIndex(tomorrowIndex, 'yesterday')).toEqual([]);
  expect(searchGuideChannelIndex(tomorrowIndex, 'tomorrow').map(c => c.id)).toEqual(['same']);
});

test('ignores guideGap placeholder programmes', () => {
  expect(filterGuideChannels(sample, 'unlisted broadcast', guides)).toEqual([]);
  expect(filterGuideChannels(sample, 'should be ignored', guides)).toEqual([]);
});

test('returns empty array when nothing matches', () => {
  expect(filterGuideChannels(sample, 'hbo max', guides)).toEqual([]);
  expect(filterGuideChannels(sample, '999', guides)).toEqual([]);
});
