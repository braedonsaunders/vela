import { expect, test } from 'bun:test';
import { detailModel } from '../src/discovery/models';
import type { Title, TitleDetail } from '../src/wire';
import { Catalogue } from '../src/store/catalogue';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';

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

test.each([
  { level: 'series', role: 'item' },
  { level: 'anime', role: 'item' },
  { level: 'stream', role: 'show' },
])('a plugin series with level $level and role $role keeps seasons and episodes', async ({ level, role }) => {
  const show: Title = { ...platform, libraryId: 'streaming', level, media: { class: 'video', role } };
  const season: Title = { ...show, kind: 'season', id: 'season', level: 'season', seasonNumber: 1 };
  const episode: Title = { ...game, level: 'episode', seasonNumber: 1, media: { class: 'video', role: 'episode' } };
  const answer: TitleDetail = { title: show, seasons: [season], episodes: [episode], extras: [], cast: [], chapters: [] };
  const box = new StateBox({ titles: {} } as VelaState);
  let childReads = 0;
  const adapter = {
    detail: async () => answer,
    libraryLevels: async () => [{ key: level, label: 'Shows' }, { key: 'season', parent: level, label: 'Seasons' }],
    children: async () => {
      childReads++;
      return { items: [season], continuation: 'exhausted' };
    },
  };
  const session = { epoch: 0, onReset() {}, async ready() { return { adapter, images: async () => undefined }; } };
  await new Catalogue(box, session as unknown as Session, () => 640).title(show.id);
  const model = box.get().titles[show.id]?.value;
  expect(model?.pluginContainer).toBeUndefined();
  expect(model?.seasons.map(item => item.id)).toEqual(['season']);
  expect(model?.episodes[0]).toMatchObject({ id: 'game', kind: 'episode', seasonId: 'season' });
  expect(model?.related).toEqual([]);
  expect(childReads).toBe(0);
});


test('a platform and its nested containers keep their browse kind and level label', () => {
  const system: Title = { ...platform, media: { class: 'video', role: 'item' } };
  const publisher: Title = { ...system, id: 'publisher', level: 'publisher' };
  const model = detailModel({ title: publisher, seasons: [system], cast: [], extras: [], chapters: [], canPlay: false });
  expect(model.title[0]).toMatchObject({ kind: 'show', videoRole: 'publisher' });
  expect(model.related[0]?.items[0]).toMatchObject({ kind: 'show', videoRole: 'system' });
  expect(model.canPlay).toBe(false);
});

test('empty child paging keeps the detail preview', async () => {
  const title = { ...platform, libraryId: 'games' };
  const box = new StateBox({ titles: {} } as VelaState);
  let reads = 0;
  const adapter = {
    detail: async () => ({ title, seasons: [game], extras: [], cast: [], chapters: [] }),
    libraryLevels: async () => [{ key: 'game', label: 'Games', parent: 'system' }],
    children: async () => {
      reads++;
      return { items: [], continuation: 'exhausted' };
    },
  };
  const session = { epoch: 0, onReset() {}, async ready() { return { adapter, images: async () => undefined }; } };
  await new Catalogue(box, session as unknown as Session, () => 640).title(title.id);
  expect(reads).toBe(1);
  expect(box.get().titles[title.id]?.value?.related[0]?.items.map(item => item.id)).toEqual([game.id]);
});

test('numbered episodes identify a series without canonical level metadata', () => {
  const anime: Title = { ...platform, level: 'anime', media: { class: 'video', role: 'item' } };
  const episode: Title = { ...game, level: undefined, media: undefined };
  const model = detailModel({ title: anime, episodes: [episode], cast: [], extras: [], chapters: [] });
  expect(model.pluginContainer).toBeUndefined();
  expect(model.episodes[0]).toMatchObject({ id: episode.id, kind: 'episode', episodeNumber: 1 });
});
