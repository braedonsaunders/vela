import { expect, test } from 'bun:test';
import type { GuideChannel } from '@vela/core';
import { filterGuideChannels, matchesChannelSearch } from '../src/widgets/guide/geometry';

function channel(id: string, name: string, number: string): GuideChannel {
  return {
    id,
    name,
    number,
    group: 'Sports',
    guideIds: [],
    favorite: false,
    listed: true,
    listingsLoaded: true,
    logo: '',
    now: '',
    nowId: '',
    nextLabel: '',
    programmes: [],
    failing: false,
  } as unknown as GuideChannel;
}

const sample: GuideChannel[] = [
  channel('1', 'ESPN 2 HD', '101'),
  channel('2', 'TSN 1', '102'),
  channel('3', 'BBC One', '204'),
  channel('4', 'USA Network', '305'),
];

test('empty or whitespace query returns the original array reference', () => {
  expect(filterGuideChannels(sample, '')).toBe(sample);
  expect(filterGuideChannels(sample, '   ')).toBe(sample);
  expect(matchesChannelSearch(sample[0]!, '')).toBe(true);
});

test('matches channel name case-insensitively', () => {
  expect(filterGuideChannels(sample, 'espn').map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'TSN').map(c => c.id)).toEqual(['2']);
  expect(filterGuideChannels(sample, 'network').map(c => c.id)).toEqual(['4']);
});

test('matches channel number', () => {
  expect(filterGuideChannels(sample, '101').map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, '204').map(c => c.id)).toEqual(['3']);
});

test('matches multiple whitespace-separated tokens across name and number', () => {
  expect(filterGuideChannels(sample, 'espn 2').map(c => c.id)).toEqual(['1']);
  expect(filterGuideChannels(sample, 'bbc one').map(c => c.id)).toEqual(['3']);
  expect(filterGuideChannels(sample, 'usa 305').map(c => c.id)).toEqual(['4']);
});

test('returns empty array when no channel matches', () => {
  expect(filterGuideChannels(sample, 'hbo max')).toEqual([]);
  expect(filterGuideChannels(sample, '999')).toEqual([]);
});
