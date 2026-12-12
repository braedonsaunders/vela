// The surface on show reads quietly as the viewer returns: Home reads Home, a focused library
// Recommended tab reads its own rows, under the same spacing and failure floor, per surface.
import { expect, setSystemTime, test } from 'bun:test';
import { Ambient } from '../src/store/ambient';
import { Catalogue } from '../src/store/catalogue';
import { HOME_REFRESH_FAILURE_FLOOR_MS, HOME_REFRESH_SPACING_MS, type Home } from '../src/store/home';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { Row } from '../src/wire';

const row = (name: string): Row => ({ id: 'row', name, purpose: 'continue', items: [], receiptToken: '', continuation: 'exhausted' } as unknown as Row);

function setup() {
  const box = new StateBox({ library: {}, titles: {}, related: {}, collections: {}, home: { progressRevision: 0 } } as unknown as VelaState);
  let answer: () => Promise<Row[]> = async () => [row('Before')];
  let asked = false;
  const adapter = { libraryRows: () => { asked = true; return answer(); }, libraryCollections: async () => ({ items: [] }), libraryGenres: async () => [] };
  const session = { epoch: 0, onReset() {}, async ready() { return { adapter, images: async () => ({ origin: 'https://fixture.test' }) }; } };
  const catalogue = new Catalogue(box, session as unknown as Session, () => 640);
  const homeReads: string[] = [];
  const home = { refresh: async (reason: string) => { homeReads.push(reason); } } as unknown as Home;
  const ambient = new Ambient(home, catalogue);
  return {
    catalogue, ambient, homeReads,
    answer(fn: () => Promise<Row[]>) { answer = fn; },
    shown: () => catalogue.cachedLibraryRecommendations('movies')?.value.map(value => value.name),
    /** Whether the viewer's return at `time` read the rows. */
    async readsAt(time: number) { setSystemTime(time); asked = false; await ambient.returned(); return asked; },
    /** Whether a quiet read because progress moved (a stop advanced the progress revision past the held rows) read the rows at `time`. */
    async movedAt(time: number) {
      setSystemTime(time);
      box.update('home', home => ({ ...home, progressRevision: home.progressRevision + 1 }));
      asked = false;
      await catalogue.refreshLibraryRecommendations('movies', 'movies', undefined, true).catch(() => {});
      return asked;
    },
  };
}

test('a focused library Recommended tab reads its own rows on return, spaced like Home, and a failure is retried after the floor from its failure', async () => {
  const f = setup();
  const start = Date.now();
  try {
    setSystemTime(start);
    // The page read its rows as it opened; focusing it does not read them again at once.
    await f.catalogue.libraryRecommendations('movies', 'movies');
    const stop = f.ambient.show({ kind: 'library', id: 'movies', library: 'movies' });
    expect(await f.readsAt(start + HOME_REFRESH_SPACING_MS - 1)).toBe(false);
    // Another device moved progress; the viewer comes back a minute later.
    f.answer(async () => [row('After')]);
    expect(await f.readsAt(start + HOME_REFRESH_SPACING_MS)).toBe(true);
    expect(f.shown()).toEqual(['After']);

    // A slow failure: the rows stay, and the floor counts from the failure.
    const failing = Promise.withResolvers<Row[]>(), asking = Promise.withResolvers<void>();
    f.answer(() => { asking.resolve(); return failing.promise; });
    const time = start + 2 * HOME_REFRESH_SPACING_MS;
    setSystemTime(time);
    const returning = f.ambient.returned();
    await asking.promise;
    // A return while it is read asks nothing more.
    expect(await f.readsAt(time + 1)).toBe(false);
    const failedAt = time + 20_000;
    setSystemTime(failedAt);
    failing.reject(new Error('Network unavailable'));
    await returning;
    expect(f.shown()).toEqual(['After']);
    f.answer(async () => [row('Later')]);
    expect(await f.readsAt(failedAt + HOME_REFRESH_FAILURE_FLOOR_MS - 1)).toBe(false);
    expect(await f.readsAt(failedAt + HOME_REFRESH_FAILURE_FLOOR_MS)).toBe(true);
    expect(f.shown()).toEqual(['Later']);

    // Unfocused, nothing is read.
    stop();
    expect(await f.readsAt(failedAt + 10 * HOME_REFRESH_SPACING_MS)).toBe(false);
  } finally {
    setSystemTime();
  }
});

test('the surface on show decides what a return reads; a surface that lost focus no longer does', async () => {
  const f = setup();
  const stopHome = f.ambient.show({ kind: 'home' });
  expect(f.homeReads).toEqual(['ambient']);
  // The library is focused before Home lets go: Home's late release leaves the library on show.
  const stopLibrary = f.ambient.show({ kind: 'library', id: 'movies', library: 'movies' });
  stopHome();
  await f.ambient.returned();
  expect(f.homeReads).toEqual(['ambient']);
  stopLibrary();
  await f.ambient.returned();
  expect(f.homeReads).toEqual(['ambient']);
  // Rows never read are not read on return: the page reads them itself.
  expect(f.shown()).toBeUndefined();
});

test('a quiet read because progress moved goes ahead within the spacing, but not within the floor after a failure', async () => {
  const f = setup();
  const start = Date.now();
  try {
    setSystemTime(start);
    await f.catalogue.libraryRecommendations('movies', 'movies');
    f.answer(async () => [row('After')]);
    expect(await f.movedAt(start + 1)).toBe(true);
    expect(f.shown()).toEqual(['After']);
    f.answer(async () => { throw new Error('Network unavailable'); });
    const failedAt = start + 2;
    expect(await f.movedAt(failedAt)).toBe(true);
    // The viewer switches tabs and comes back at once: the floor holds for this path too.
    f.answer(async () => [row('Later')]);
    expect(await f.movedAt(failedAt + HOME_REFRESH_FAILURE_FLOOR_MS - 1)).toBe(false);
    expect(await f.movedAt(failedAt + HOME_REFRESH_FAILURE_FLOOR_MS)).toBe(true);
    expect(f.shown()).toEqual(['Later']);
  } finally {
    setSystemTime();
  }
});

test('rows whose held answer was dropped from the session\'s cache still read when progress moved', async () => {
  const f = setup();
  const start = Date.now();
  try {
    setSystemTime(start);
    await f.catalogue.libraryRecommendations('movies', 'movies');
    // Other libraries' rows push this one out of the session's cache; the page still shows it.
    for (let n = 0; n < 60; n++) await f.catalogue.libraryRecommendations(`other-${n}`, 'movies');
    expect(f.shown()).toBeUndefined();
    f.answer(async () => [row('After')]);
    expect(await f.movedAt(start + 1)).toBe(true);
    expect(f.shown()).toEqual(['After']);
  } finally {
    setSystemTime();
  }
});
