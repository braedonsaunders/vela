import { expect, test } from 'bun:test';
import { detailModel } from '../src/discovery/models';
import type { Title } from '../src/wire';

const platform: Title = {
  id: 'platform', kind: 'show', name: 'Orbit System', summary: '', artwork: [], genres: [],
  level: 'system', media: { class: 'video', role: 'system' },
};
const game: Title = {
  ...platform, id: 'game', kind: 'episode', name: 'Orbit Racer', level: 'game', episodeNumber: 1,
  showId: platform.id, showName: platform.name, media: { class: 'video', role: 'game' },
};

test.each(['show', 'season'] as const)('a %s-shaped plugin container uses child cards even without library levels', kind => {
  const model = detailModel({
    title: { ...platform, kind, level: kind === 'show' ? undefined : platform.level },
    ...(kind === 'show' ? { seasons: [game] } : { episodes: [game] }),
    nextUp: game, pending: ['seasons', 'episodes', 'extras'], extras: [], cast: [], chapters: [],
  });
  expect(model.pluginContainer).toBe(true);
  expect(model.related.flatMap(row => row.items)).toMatchObject([
    { id: 'game', name: 'Orbit Racer', kind: 'movie', videoRole: 'game', episodeContext: '' },
  ]);
  expect(model.seasons).toEqual([]);
  expect(model.episodes).toEqual([]);
  expect(model.nextUp).toBeUndefined();
  expect(model.pending).toEqual(['extras']);
});

test('ordinary TV detail keeps its seasons and episode preview', () => {
  const show: Title = { ...platform, level: undefined, media: { class: 'video', role: 'show' } };
  const season: Title = { ...show, kind: 'season', id: 'season', seasonNumber: 1 };
  const episode: Title = { ...game, level: undefined, media: { class: 'video', role: 'episode' }, seasonNumber: 1 };
  const model = detailModel({ title: show, seasons: [season], episodes: [episode], extras: [], cast: [], chapters: [] });
  expect(model.pluginContainer).toBeUndefined();
  expect(model.related).toEqual([]);
  expect(model.seasons.map(item => item.id)).toEqual(['season']);
  expect(model.episodes[0]).toMatchObject({ id: 'game', kind: 'episode', seasonId: 'season' });
});
