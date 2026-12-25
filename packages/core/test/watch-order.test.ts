import { afterEach, expect, test } from 'bun:test';
import type { ServerAdapter } from '../src/adapter';
import { advertise } from '../src/adapter/advertise';
import { EtherAdapter } from '../src/adapter/ether';
import { playbackSuccessor } from '../src/adapter/series';
import { localeContext } from '../src/i18n';
import type { Title } from '../src/wire';
import { FakeCredentials, restoreFetch, routeFetch } from './helpers';

afterEach(restoreFetch);

const details = (title: Title, episodes?: Title[]) => ({ title, episodes, cast: [], extras: [], chapters: [] });
const film: Title = {
  id: 'film', kind: 'movie', name: 'The Crossing', summary: 'A voyage', genres: [], artwork: [],
  watch: { positionSeconds: 23, played: false, favorite: false, watchlisted: false },
};
const current = { id: 'one', kind: 'episode' as const, showId: 'show', seasonId: 'season' };
const one: Title = { ...film, ...current, episodeNumber: 1 };
const two: Title = { ...one, id: 'two', episodeNumber: 2 };

function ether(features: object, response: object, filmResponse: object = {}) {
  const seen = routeFetch({
    'GET /vela/v0/capabilities': { features },
    'GET /vela/v0/bootstrap': { capabilities: { features: {} }, rows: [] },
    'GET /vela/v0/titles/one': { ...details(one), ...response },
    'GET /vela/v0/titles/film': { ...details(film), ...filmResponse },
    'GET /vela/v0/titles/season': details({ ...one, kind: 'season', id: 'season', showName: 'The Show' }, [one, two]),
  });
  return { adapter: new EtherAdapter('https://fixture.test', new FakeCredentials(), 'test'), seen };
}
const supported = { watchOrderNextUp: { available: true } };

test('only the adapter that supports the opt-in exposes the advertised flag', async () => {
  const { adapter } = ether(supported, {});
  const description = await adapter.describe();
  expect(advertise(adapter, description).features.watchOrderNextUp).toEqual(supported.watchOrderNextUp);
  expect(advertise({} as ServerAdapter, description).features.watchOrderNextUp).toBeUndefined();
});

test('Ether opts in, resolves a minimal film out of series order and reads its own watch state', async () => {
  const { adapter, seen } = ether(supported, { nextUp: { id: film.id, kind: film.kind, name: film.name } });
  expect(await playbackSuccessor(current, adapter)).toEqual(film);
  expect(seen.map(({ url }) => url.pathname + url.search)).toEqual([
    '/vela/v0/capabilities', '/vela/v0/titles/one?watchOrderNextUp=1', `/vela/v0/titles/film?timezone=${encodeURIComponent(localeContext().timeZone)}`,
  ]);
});

test('bootstrap can omit the flag advertised by the capabilities endpoint', async () => {
  const { adapter } = ether(supported, { nextUp: film });
  await adapter.describe();
  await adapter.home();
  expect(await playbackSuccessor(current, adapter)).toEqual(film);
});

test('a playable episode can also be the curated successor', async () => {
  const target = { ...two, id: 'elsewhere', showId: 'another-show' };
  const { adapter } = ether(supported, { nextUp: target });
  expect(await playbackSuccessor(current, adapter)).toEqual(target);
});

test('explicit null stops the series lookup', async () => {
  const { adapter, seen } = ether(supported, { nextUp: null });
  expect(await playbackSuccessor(current, adapter)).toBeNull();
  expect(seen.some(({ url }) => url.pathname.endsWith('/season'))).toBe(false);
});

test('an omitted successor uses ordinary series order', async () => {
  const { adapter } = ether(supported, {});
  expect(await adapter.watchOrderNextUp('one')).toBeUndefined();
  expect(await playbackSuccessor(current, adapter)).toEqual(two);
});

test.each([{}, { watchOrderNextUp: { available: false } }])('Ether without an available flag keeps ordinary series order (%j)', async features => {
  const { adapter, seen } = ether(features, { nextUp: null });
  expect(await playbackSuccessor(current, adapter)).toEqual(two);
  expect(seen.some(({ url }) => url.searchParams.has('watchOrderNextUp'))).toBe(false);
});

test.each([[false], [[]], [{ ...film, kind: 'show' }], [{ ...film, id: ' ' }], [{ ...film, artwork: [null] }]])(
  'malformed successors do not become playable or explicit stops (%j)', async nextUp => {
    const { adapter } = ether(supported, { nextUp });
    expect(await adapter.watchOrderNextUp('one')).toBeUndefined();
    expect(await playbackSuccessor(current, adapter)).toEqual(two);
  },
);

test('a successor with the current title ID is omitted and falls back to series order', async () => {
  const { adapter } = ether(supported, { nextUp: one });
  expect(await adapter.watchOrderNextUp(current.id)).toBeUndefined();
  expect(await playbackSuccessor(current, adapter)).toEqual(two);
});

test('a film can anchor a curated order, and adapters without watch order keep episode lookup', async () => {
  const { adapter } = ether(supported, {}, { nextUp: two });
  const movie = { id: film.id, kind: 'movie' as const };
  expect(await playbackSuccessor(movie, adapter)).toEqual(two);
  const other = { detail: async () => details({ ...one, kind: 'season' }, [one, two]) } as unknown as ServerAdapter;
  expect(await playbackSuccessor(current, other)).toEqual(two);
  expect(await playbackSuccessor(movie, other)).toBeNull();
});
