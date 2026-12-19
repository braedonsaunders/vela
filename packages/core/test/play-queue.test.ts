import { expect, test } from 'bun:test';
import type { ServerAdapter } from '../src/adapter';
import { episodesAfter, upcomingEpisodes } from '../src/adapter/series';
import type { Title, TitleDetail } from '../src/wire';

function episode(id: string, seasonNumber: number, episodeNumber: number, showId = 'show-1', seasonId = `s-${seasonNumber}`): Title {
  return {
    id,
    kind: 'episode',
    name: `S${seasonNumber}E${episodeNumber}`,
    showId,
    seasonId,
    seasonNumber,
    episodeNumber,
  } as Title;
}

function season(id: string, seasonNumber: number): Title {
  return { id, kind: 'season', name: `Season ${seasonNumber}`, seasonNumber } as Title;
}

function makeDetails(map: Record<string, TitleDetail>) {
  return async (id: string): Promise<TitleDetail> => {
    const found = map[id];
    if (!found) throw new Error(`missing ${id}`);
    return found;
  };
}

test('episodesAfter walks remaining episodes in the same season then subsequent seasons up to limit', async () => {
  const s1 = [1, 2, 3, 4].map(n => episode(`s1e${n}`, 1, n));
  const s2 = [1, 2, 3, 4].map(n => episode(`s2e${n}`, 2, n));
  const s3 = [1, 2, 3, 4].map(n => episode(`s3e${n}`, 3, n));
  const detail = makeDetails({
    's-1': { title: season('s-1', 1), episodes: [s1[3]!, s1[0]!, s1[2]!, s1[1]!] } as TitleDetail,
    's-2': { title: season('s-2', 2), episodes: s2 } as TitleDetail,
    's-3': { title: season('s-3', 3), episodes: s3 } as TitleDetail,
    'show-1': {
      title: { id: 'show-1', kind: 'show', name: 'Show' } as Title,
      seasons: [season('s-2', 2), season('s-1', 1), season('s-3', 3)],
    } as TitleDetail,
  });

  const queue = await episodesAfter({ id: 's1e2', showId: 'show-1', seasonId: 's-1', seasonNumber: 1 }, detail, 10);
  expect(queue.map(t => t.id)).toEqual([
    's1e3', 's1e4',
    's2e1', 's2e2', 's2e3', 's2e4',
    's3e1', 's3e2', 's3e3', 's3e4',
  ]);

  const capped = await episodesAfter({ id: 's1e2', showId: 'show-1', seasonId: 's-1', seasonNumber: 1 }, detail, 4);
  expect(capped.map(t => t.id)).toEqual(['s1e3', 's1e4', 's2e1', 's2e2']);
});

test('episodesAfter works with seasonNumber only and returns empty after the series finale', async () => {
  const s1 = [episode('s1e1', 1, 1), episode('s1e2', 1, 2)];
  const s2 = [episode('s2e1', 2, 1)];
  const detail = makeDetails({
    's-1': { title: season('s-1', 1), episodes: s1 } as TitleDetail,
    's-2': { title: season('s-2', 2), episodes: s2 } as TitleDetail,
    'show-1': {
      title: { id: 'show-1', kind: 'show', name: 'Show' } as Title,
      seasons: [season('s-1', 1), season('s-2', 2)],
    } as TitleDetail,
  });

  const fromFirst = await episodesAfter({ id: 's1e1', showId: 'show-1', seasonNumber: 1 }, detail, 10);
  expect(fromFirst.map(t => t.id)).toEqual(['s1e2', 's2e1']);

  const finale = await episodesAfter({ id: 's2e1', showId: 'show-1', seasonId: 's-2', seasonNumber: 2 }, detail, 10);
  expect(finale).toEqual([]);
});

test('upcomingEpisodes ignores movies and aligns with watchOrderNextUp when supported', async () => {
  const s1 = [episode('s1e1', 1, 1), episode('s1e2', 1, 2), episode('s1e3', 1, 3)];
  const detail = makeDetails({
    's-1': { title: season('s-1', 1), episodes: s1 } as TitleDetail,
    'show-1': {
      title: { id: 'show-1', kind: 'show', name: 'Show' } as Title,
      seasons: [season('s-1', 1)],
    } as TitleDetail,
  });

  const baseAdapter = { detail } as unknown as ServerAdapter;
  expect(await upcomingEpisodes({ id: 'm1', kind: 'movie' }, baseAdapter)).toEqual([]);
  expect((await upcomingEpisodes({ id: 's1e1', kind: 'episode', showId: 'show-1', seasonId: 's-1' }, baseAdapter)).map(t => t.id))
    .toEqual(['s1e2', 's1e3']);

  const watchOrderOverride = {
    detail,
    watchOrderNextUp: async () => s1[2]!,
  } as unknown as ServerAdapter;
  expect((await upcomingEpisodes({ id: 's1e1', kind: 'episode', showId: 'show-1', seasonId: 's-1' }, watchOrderOverride)).map(t => t.id))
    .toEqual(['s1e3', 's1e2']);

  const watchOrderEnded = {
    detail,
    watchOrderNextUp: async () => null,
  } as unknown as ServerAdapter;
  expect(await upcomingEpisodes({ id: 's1e1', kind: 'episode', showId: 'show-1', seasonId: 's-1' }, watchOrderEnded))
    .toEqual([]);
});
