// Letter-jump index (Plex firstCharacter) and offset-started library reads in Catalogue.
import { afterEach, describe, expect, test } from 'bun:test';
import { EtherAdapter } from '../src/adapter/ether';
import { parsePlexJumpIndex } from '../src/adapter/plex/jump-index';
import { PlexAdapter } from '../src/adapter/plex';
import { Catalogue, libraryKey, type LibraryQuery } from '../src/store/catalogue';
import { ready, StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { LibraryJumpBucket } from '../src/models';
import type * as V from '../src/wire';
import { VelaError } from '../src/adapter/errors';
import { FakeCredentials, routeFetch, type Seen } from './helpers';

/** Plex's /all parameters for a window jumped to offset 340, as read before keyed jumps existed. */
const PLEX_JUMPED_ALL = { sort: 'titleSort:asc', 'X-Plex-Container-Start': '340', 'X-Plex-Container-Size': '100' };
/** Where the fixture's `from` keys start in its 500-title listing. */
const FROM_STARTS: Record<string, number> = { '#': 0, W: 340 };
const etherBuckets = (): LibraryJumpBucket[] => [
  { key: '#', label: '#', count: 10, startOffset: 0, from: '#' },
  { key: 'W', label: 'W', count: 150, startOffset: 340, from: 'W' },
];

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('parsePlexJumpIndex', () => {
  test('parses numeric and string sizes, skips zero entries, preserves server order and computes cumulative offsets', () => {
    const buckets = parsePlexJumpIndex([
      { key: '#', title: '#', size: '12' },
      { key: 'A', title: 'A', size: 0 },
      { key: 'B', title: 'B', size: '0' },
      { key: 'É', title: 'É', size: 5 },
      { key: 'W', title: 'W', size: '140' },
      { key: 'Z', title: 'Z', size: 3 },
    ]);
    expect(buckets).toEqual([
      { key: '#', label: '#', count: 12, startOffset: 0 },
      { key: 'É', label: 'É', count: 5, startOffset: 12 },
      { key: 'W', label: 'W', count: 140, startOffset: 17 },
      { key: 'Z', label: 'Z', count: 3, startOffset: 157 },
    ]);
  });

  test('returns empty on malformed sizes or missing labels so cumulative offsets never drift', () => {
    expect(parsePlexJumpIndex(null)).toEqual([]);
    expect(parsePlexJumpIndex([{ key: 'A', title: 'A', size: -1 }])).toEqual([]);
    expect(parsePlexJumpIndex([{ key: 'A', title: 'A', size: '12.5' }])).toEqual([]);
    expect(parsePlexJumpIndex([{ key: 'A', title: 'A', size: 'abc' }])).toEqual([]);
    expect(parsePlexJumpIndex([{ key: 'A', title: 'A' }])).toEqual([]);
    expect(parsePlexJumpIndex([{ key: 'A', title: 'A', size: 4 }, { key: '', title: '', size: 2 }])).toEqual([]);
  });
});

describe('PlexAdapter.libraryJumpIndex', () => {
  function makeAdapter(routes: Record<string, unknown>, requested: URL[]) {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      requested.push(url);
      const body = routes[url.pathname];
      if (!body) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({ MediaContainer: body }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return new PlexAdapter({ origin: 'http://plex.local:32400', clientIdentifier: 'dev-1', credentials: new FakeCredentials() });
  }

  test('reads /firstCharacter with matching parameters (no type or includeCollections) for movie and show sections', async () => {
    const requested: URL[] = [];
    const adapter = makeAdapter({
      '/library/sections': {
        Directory: [
          { key: '1', title: 'Movies', type: 'movie' },
          { key: '2', title: 'TV Shows', type: 'show' },
          { key: '3', title: 'Music', type: 'artist' },
        ],
      },
      '/library/sections/1/firstCharacter': {
        Directory: [
          { key: '#', title: '#', size: '4' },
          { key: 'A', title: 'A', size: 0 },
          { key: 'W', title: 'W', size: '30' },
        ],
      },
      '/library/sections/2/firstCharacter': {
        Directory: [
          { key: 'A', title: 'A', size: 10 },
          { key: 'S', title: 'S', size: 20 },
        ],
      },
    }, requested);

    const movieBuckets = await adapter.libraryJumpIndex('1', { sort: 'title', direction: 'asc' });
    expect(movieBuckets).toEqual([
      { key: '#', label: '#', count: 4, startOffset: 0 },
      { key: 'W', label: 'W', count: 30, startOffset: 4 },
    ]);
    const fcUrl = requested.find(u => u.pathname === '/library/sections/1/firstCharacter');
    expect(fcUrl).toBeDefined();
    expect(fcUrl!.searchParams.has('type')).toBe(false);
    expect(fcUrl!.searchParams.has('includeCollections')).toBe(false);

    const showBuckets = await adapter.libraryJumpIndex('2', { sort: 'title', direction: 'asc' });
    expect(showBuckets).toEqual([
      { key: 'A', label: 'A', count: 10, startOffset: 0 },
      { key: 'S', label: 'S', count: 20, startOffset: 10 },
    ]);

    // Music sections, descending direction, non-title sort and tabbed views return empty without calling /firstCharacter.
    const before = requested.length;
    expect(await adapter.libraryJumpIndex('3', { sort: 'title', direction: 'asc' })).toEqual([]);
    expect(await adapter.libraryJumpIndex('1', { sort: 'title', direction: 'desc' })).toEqual([]);
    expect(await adapter.libraryJumpIndex('1', { sort: 'added', direction: 'asc' })).toEqual([]);
    expect(await adapter.libraryJumpIndex('1', { sort: 'title', direction: 'asc', tab: 'albums' })).toEqual([]);
    expect(requested.length).toBe(before);
  });
});

describe('Catalogue letter jump & offset-started reads', () => {
  const baseLibrary: V.Library = {
    id: 'movies',
    name: 'Movies',
    kind: 'movies',
    artwork: [],
    browse: {
      sorts: [{ id: 'title', directions: ['asc', 'desc'] }],
      defaultSort: 'title',
      defaultDirection: 'asc',
      filters: {},
    },
  };

  function entryAt(index: number): V.RowEntry {
    return {
      id: `m-${index}`,
      kind: 'title',
      receiptToken: '',
      title: {
        id: `m-${index}`,
        kind: 'movie',
        name: `Title ${index}`,
        summary: '',
        genres: [],
        ratings: [],
        artwork: [],
        watch: { positionSeconds: 0, played: false, favorite: false, watchlisted: false },
      },
    };
  }

  function setupCatalogue(withJumpIndex = true, keyed = false) {
    const box = new StateBox({ library: {}, titles: {}, related: {}, collections: {}, home: { progressRevision: 0 } } as unknown as VelaState);
    const libraryCalls: V.LibraryBrowseQuery[] = [];
    let jumpResponder = async (): Promise<LibraryJumpBucket[]> => [
      { key: '#', label: '#', count: 10, startOffset: 0 },
      { key: 'W', label: 'W', count: 150, startOffset: 340 },
    ];
    let jumpCalls = 0;
    let expireNext = false;
    let refuseFrom = 0;
    let omitTotal = false;
    let hold: Promise<void> | undefined;

    const adapter: Record<string, unknown> = {
      library: async (_id: string, query: V.LibraryBrowseQuery): Promise<V.LibraryContents> => {
        libraryCalls.push({ ...query });
        if (query.from !== undefined && refuseFrom) throw new VelaError({ code: 'unsupported_library_query', message: 'refused' } as V.ProtocolError, refuseFrom);
        const held = hold;
        hold = undefined;
        await held;
        if (expireNext) {
          expireNext = false;
          throw new VelaError({ code: 'cursor_expired', message: 'expired' } as V.ProtocolError, 409);
        }
        // A `from` listing (Ether) starts at its bucket, takes opaque cursors and counts its total from there.
        const base = query.from === undefined ? 0 : FROM_STARTS[query.from]!;
        const start = query.cursor ? (query.from === undefined ? Number(query.cursor) : base + Number(query.cursor.slice(5))) : base;
        const limit = query.limit ?? 100;
        const total = 500;
        const count = Math.max(0, Math.min(limit, total - start));
        const items = Array.from({ length: count }, (_, i) => entryAt(start + i));
        const next = start + count;
        return {
          library: baseLibrary,
          sort: query.sort ?? 'title',
          direction: query.direction ?? 'asc',
          items,
          ...(omitTotal ? {} : { total: total - base }),
          continuation: next < total ? 'more' : 'exhausted',
          nextCursor: next < total ? query.from === undefined ? String(next) : `from:${next - base}` : undefined,
        };
      },
    };
    if (keyed) adapter.libraryJumpKeys = true;
    if (withJumpIndex) {
      adapter.libraryJumpIndex = async () => {
        jumpCalls++;
        return jumpResponder();
      };
    }

    const resets: (() => void)[] = [];
    const session = {
      epoch: 1,
      selected: () => ({ adapter }),
      onReset(fn: () => void) { resets.push(fn); },
      async ready() { return { adapter, images: async () => ({ origin: 'https://fixture.test' }) }; },
    };
    let building: (() => void) | undefined;
    // The art width is read as each window's model is built, after its last await.
    const catalogue = new Catalogue(box, session as unknown as Session, () => {
      const run = building;
      building = undefined;
      run?.();
      return 640;
    });
    return {
      box,
      catalogue,
      session,
      libraryCalls,
      /** Runs once while the next window's model is built. */
      whileBuilding(fn: () => void) { building = fn; },
      get jumpCalls() { return jumpCalls; },
      setJumpResponder(fn: typeof jumpResponder) { jumpResponder = fn; },
      expireNextRead() { expireNext = true; },
      refuseFrom(status: number) { refuseFrom = status; },
      omitTotal() { omitTotal = true; },
      /** The next read is answered only once the returned gate opens. */
      holdNextRead() {
        const gate = deferred<void>();
        hold = gate.promise;
        return gate;
      },
      reset() {
        session.epoch++;
        for (const fn of resets) fn();
      },
    };
  }

  test('a view tab sends its index and its from key with the listing', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const query = { tab: 'stations', sort: 'title' as const, direction: 'asc' as const };
    await f.catalogue.libraryJumpIndex('movies', false, undefined, 'stations');
    await f.catalogue.library('movies', { ...query, start: 340 }, 1);
    expect(f.libraryCalls).toEqual([{ tab: 'stations', sort: 'title', direction: 'asc', limit: 100, from: 'W' }]);
    expect(f.catalogue.cachedLibraryJumpIndex('movies', 'stations')).toEqual(etherBuckets());
    expect(f.catalogue.cachedLibraryJumpIndex('movies')).toBeUndefined();
  });

  test('jumping to an offset issues ONE bounded read at that offset and none below it, and Show more continues from nextCursor', async () => {
    const f = setupCatalogue();
    const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', jumpedQuery, 1);

    expect(f.libraryCalls).toHaveLength(1);
    expect(f.libraryCalls[0]!.cursor).toBe('340');
    expect('start' in f.libraryCalls[0]!).toBe(false);

    const jumpedKey = libraryKey('movies', jumpedQuery);
    const topKey = libraryKey('movies', { sort: 'title', direction: 'asc' });
    expect(jumpedKey).not.toBe(topKey);
    expect(libraryKey('movies', { sort: 'title', direction: 'asc', start: 0 })).toBe(topKey);

    const page1 = f.box.get().library[jumpedKey]?.value;
    expect(page1?.startOffset).toBe(340);
    expect(page1?.pages).toBe(1);
    expect(page1?.items).toHaveLength(100);
    expect(page1?.items[0]!.id).toBe('m-340');
    expect(page1?.more).toBe(true);

    // Show more continues from nextCursor ("440"), never reading 0..339.
    await f.catalogue.library('movies', jumpedQuery, 2);
    expect(f.libraryCalls).toHaveLength(2);
    expect(f.libraryCalls[1]!.cursor).toBe('440');

    const page2 = f.box.get().library[jumpedKey]?.value;
    expect(page2?.pages).toBe(2);
    expect(page2?.items).toHaveLength(160);
    expect(page2?.items[0]!.id).toBe('m-340');
    expect(page2?.items[159]!.id).toBe('m-499');
    expect(page2?.more).toBe(false);
    // Offset 0 view remains completely separate and untouched.
    expect(f.box.get().library[topKey]).toBeUndefined();
  });

  test('adapters without LibraryJumpIndex advertise unavailable and return undefined', async () => {
    const f = setupCatalogue(false);
    expect(f.catalogue.libraryJumpIndexAvailable).toBe(false);
    expect(await f.catalogue.libraryJumpIndex('movies')).toBeUndefined();
  });

  test('jump index caches per session and drops a stale reply after session epoch moves on', async () => {
    const f = setupCatalogue(true);
    expect(f.catalogue.libraryJumpIndexAvailable).toBe(true);

    const first = deferred<LibraryJumpBucket[]>();
    f.setJumpResponder(() => first.promise);
    const pending = f.catalogue.libraryJumpIndex('movies');

    // Switch server / viewer before the first reply resolves.
    f.reset();
    first.resolve([{ key: 'OLD', label: 'OLD', count: 5, startOffset: 0 }]);
    await pending;

    // Stale reply must NOT be cached under the new epoch.
    expect(f.catalogue.cachedLibraryJumpIndex('movies')).toBeUndefined();

    // New epoch fetches fresh buckets and caches them.
    f.setJumpResponder(async () => [
      { key: 'A', label: 'A', count: 10, startOffset: 0 },
      { key: 'W', label: 'W', count: 20, startOffset: 10 },
    ]);
    const fresh = await f.catalogue.libraryJumpIndex('movies');
    expect(fresh?.map(b => b.key)).toEqual(['A', 'W']);
    expect(f.catalogue.cachedLibraryJumpIndex('movies')?.map(b => b.key)).toEqual(['A', 'W']);

    // Second read uses cache.
    const callsBefore = f.jumpCalls;
    await f.catalogue.libraryJumpIndex('movies');
    expect(f.jumpCalls).toBe(callsBefore);
  });

  test('a later Movies browse can recover after Ether has no tally for its 30,000 titles yet', async () => {
    const library: V.Library = { ...baseLibrary, tabs: [
      { id: 'recommended', label: 'Recommendations', kind: 'recommended' },
      { id: 'library', label: 'Library', kind: 'library' },
      { id: 'collections', label: 'Collections', kind: 'collections' },
    ] };
    const buckets = [
      { key: '#', label: '#', count: 4_000 },
      { key: 'A', label: 'A', count: 18_000 },
      { key: '~', label: '…', count: 8_000 },
    ] as const;
    let tallyReady = false;
    const seen = routeFetch({
      'GET /vela/v0/capabilities': { features: { libraryJump: { available: true } } },
      'GET /vela/v0/libraries/movies/jump': () => tallyReady ? { buckets, total: 30_000 } : { buckets: [], total: 0 },
      'GET /vela/v0/libraries/movies/items': ({ url }: Seen) => {
        const jumped = url.searchParams.get('from') === '~';
        const names = jumped ? ['東京物語'] : ['$$$', '+1', '1', '#1 Cheerleader Camp', '1 Mile To You', '1BR', '1st Impact lady crazy 坂井美桜'];
        const items = names.map((name, index) => {
          const item = entryAt(index);
          return { ...item, title: { ...(item as Extract<V.RowEntry, { kind: 'title' }>).title, name } };
        });
        return { library, sort: 'title', direction: 'asc', items, total: jumped ? 8_000 : 30_000, continuation: 'more', nextCursor: 'next-page' };
      },
    });
    const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web-1');
    const box = new StateBox({ library: {}, titles: {}, related: {}, collections: {}, home: { progressRevision: 0 } } as unknown as VelaState);
    const session = {
      epoch: 1, selected: () => ({ adapter }), onReset() {},
      async ready() { return { adapter, images: async () => ({ origin: 'https://fixture.test' }) }; },
    };
    const catalogue = new Catalogue(box, session as unknown as Session, () => 640);
    const query = { sort: 'title', direction: 'asc' } as const;
    await catalogue.library('movies', query);
    expect(box.get().library[libraryKey('movies', query)]?.value?.items[0]?.name).toBe('$$$');
    expect(await catalogue.libraryJumpIndex('movies')).toEqual([]);

    tallyReady = true;
    expect(await catalogue.libraryJumpIndex('movies')).toEqual([
      { ...buckets[0], startOffset: 0, from: '#' },
      { ...buckets[1], startOffset: 4_000, from: 'A' },
      { ...buckets[2], startOffset: 22_000, from: '~' },
    ]);
    const jumped = { ...query, start: 22_000 };
    await catalogue.library('movies', jumped);
    const model = box.get().library[libraryKey('movies', jumped)]?.value;
    expect(model?.items[0]?.name).toBe('東京物語');
    expect(model?.total).toBe(30_000);
    expect(seen.filter(({ url }) => url.pathname.endsWith('/jump')).map(({ url }) => url.search))
      .toEqual(['?sort=title&direction=asc', '?sort=title&direction=asc']);
  });
  test('Plex: a cold jumped link reads /all at the numeric offset first, with no index read before it', async () => {
    const requested: URL[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      requested.push(url);
      const containers: Record<string, unknown> = {
        '/library/sections': { Directory: [{ key: '1', title: 'Movies', type: 'movie' }] },
        '/library/sections/1/firstCharacter': { Directory: [{ key: '#', title: '#', size: 340 }, { key: 'W', title: 'W', size: 160 }] },
        '/library/sections/1/all': { Metadata: [{ type: 'movie', ratingKey: '341', title: 'W 01' }], totalSize: 500, librarySectionID: '1' },
      };
      const container = containers[url.pathname] ?? { size: 0, Directory: [], Metadata: [] };
      return new Response(JSON.stringify({ MediaContainer: container }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const adapter = new PlexAdapter({ origin: 'http://plex.local:32400', clientIdentifier: 'dev-1', credentials: new FakeCredentials() });
    const box = new StateBox({ library: {}, titles: {}, related: {}, collections: {}, home: { progressRevision: 0 } } as unknown as VelaState);
    const session = {
      epoch: 1, selected: () => ({ adapter }), onReset() {},
      async ready() { return { adapter, images: async () => ({ origin: 'https://fixture.test' }) }; },
    };
    const catalogue = new Catalogue(box, session as unknown as Session, () => 640);
    expect(catalogue.cachedLibraryJumpIndex('1')).toBeUndefined();
    await catalogue.library('1', { sort: 'title', direction: 'asc', start: 340 }, 1);
    const all = requested.findIndex(url => url.pathname === '/library/sections/1/all');
    expect(all).toBeGreaterThanOrEqual(0);
    expect(requested.some(url => url.pathname.endsWith('/firstCharacter'))).toBe(false);
    // The request as it was before Ether jumps: section listing at offset 340, 100 a page, title sort.
    expect(Object.fromEntries([...requested[all]!.searchParams].filter(([name]) => !name.startsWith('X-Plex-') || name.startsWith('X-Plex-Container'))))
      .toEqual(PLEX_JUMPED_ALL);
    const model = box.get().library[libraryKey('1', { sort: 'title', direction: 'asc', start: 340 })]?.value;
    expect(model?.startOffset).toBe(340);
    expect(model?.total).toBe(500);
  });

  test('a bucket with a from key starts the listing there with no first cursor and sends it with every later page', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    await f.catalogue.libraryJumpIndex('movies');
    const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', jumpedQuery, 1);
    await f.catalogue.library('movies', jumpedQuery, 2);
    expect(f.libraryCalls).toEqual([
      { sort: 'title', direction: 'asc', limit: 100, from: 'W' },
      { sort: 'title', direction: 'asc', limit: 100, from: 'W', cursor: 'from:100' },
    ]);
    const model = f.box.get().library[libraryKey('movies', jumpedQuery)]?.value;
    expect(model?.items[0]!.id).toBe('m-340');
    expect(model?.items).toHaveLength(160);
    // The server counts a `from` read's total from the bucket (160); the model keeps the whole library.
    expect(model?.total).toBe(500);
    expect(model?.startOffset).toBe(340);
  });

  test('a window opened before the index is held reads the index first and starts from its key', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    await f.catalogue.library('movies', { sort: 'title', direction: 'asc', start: 340 }, 1);
    expect(f.jumpCalls).toBe(1);
    expect(f.libraryCalls).toEqual([{ sort: 'title', direction: 'asc', limit: 100, from: 'W' }]);
  });

  test('a keyed server never gets a numeric offset: with no key to start from, the window loads from the top', async () => {
    const top: V.LibraryBrowseQuery = { sort: 'title', direction: 'asc', limit: 100 };
    const cases: [string, () => Promise<LibraryJumpBucket[]>, LibraryQuery][] = [
      ['an offset off every bucket start', async () => etherBuckets(), { sort: 'title', direction: 'asc', start: 120 }],
      ['a failed index read', async () => { throw new Error('offline'); }, { sort: 'title', direction: 'asc', start: 340 }],
      ['an empty index (no feature, or not ready)', async () => [], { sort: 'title', direction: 'asc', start: 340 }],
    ];
    for (const [name, responder, query] of cases) {
      const f = setupCatalogue(true, true);
      f.setJumpResponder(responder);
      await f.catalogue.library('movies', query, 1);
      expect(f.libraryCalls, name).toEqual([top]);
      const model = f.box.get().library[libraryKey('movies', query)]?.value;
      expect(model?.startOffset, name).toBeUndefined();
      expect(model?.items[0]!.id, name).toBe('m-0');
    }
  });

  test('a key is sent only for an unfiltered title-ascending listing, with the sort spelled out', async () => {
    for (const query of [
      { sort: 'title', direction: 'asc', favorite: false, start: 340 },
      { sort: 'title', direction: 'asc', query: 'w', start: 340 },
      // An empty search is still sent, so it is still a filter.
      { sort: 'title', direction: 'asc', query: '', start: 340 },
      { sort: 'title', direction: 'asc', collectionId: 'c', start: 340 },
      { sort: 'title', direction: 'asc', facets: { studio: ['x'] }, start: 340 },
      { sort: 'year', direction: 'asc', start: 340 },
      { sort: 'title', direction: 'desc', start: 340 },
      // No sort in the query and no view from the top to say the library's default.
      { start: 340 },
    ] as LibraryQuery[]) {
      const f = setupCatalogue(true, true);
      f.setJumpResponder(async () => etherBuckets());
      await f.catalogue.library('movies', query, 1);
      expect(f.libraryCalls[0]!.from, JSON.stringify(query)).toBeUndefined();
      expect(f.libraryCalls[0]!.cursor, JSON.stringify(query)).toBeUndefined();
    }
    // The library's own default, read from its view from the top, is title ascending.
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    await f.catalogue.library('movies', {}, 1);
    await f.catalogue.library('movies', { start: 340 }, 1);
    expect(f.libraryCalls[1]).toEqual({ limit: 100, from: 'W', sort: 'title', direction: 'asc' });
  });

  test('Load more keeps the key its window started with, even after the index changes', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', jumpedQuery, 1);
    f.setJumpResponder(async () => [{ key: 'V', label: 'V', count: 500, startOffset: 340, from: 'V' }]);
    await f.catalogue.libraryJumpIndex('movies', true);
    expect(f.catalogue.cachedLibraryJumpIndex('movies')?.[0]?.from).toBe('V');
    await f.catalogue.library('movies', jumpedQuery, 2);
    expect(f.libraryCalls[1]).toEqual({ sort: 'title', direction: 'asc', limit: 100, from: 'W', cursor: 'from:100' });
  });

  test('an expired continuation restarts at the same from key', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', jumpedQuery, 1);
    f.expireNextRead();
    await f.catalogue.library('movies', jumpedQuery, 2);
    expect(f.libraryCalls.slice(1)).toEqual([
      { sort: 'title', direction: 'asc', limit: 100, from: 'W', cursor: 'from:100' },
      { sort: 'title', direction: 'asc', limit: 100, from: 'W' },
      { sort: 'title', direction: 'asc', limit: 100, from: 'W', cursor: 'from:100' },
    ]);
    expect(f.box.get().library[libraryKey('movies', jumpedQuery)]?.value?.items[0]!.id).toBe('m-340');
  });
  test('a key the server refuses (400 or 404) drops the letters and loads once from the top, and Retry does not send it again', async () => {
    for (const status of [400, 404]) {
      const f = setupCatalogue(true, true);
      f.setJumpResponder(async () => etherBuckets());
      f.refuseFrom(status);
      const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
      await f.catalogue.library('movies', jumpedQuery, 1);
      expect(f.libraryCalls).toEqual([
        { sort: 'title', direction: 'asc', limit: 100, from: 'W' },
        { sort: 'title', direction: 'asc', limit: 100 },
      ]);
      expect(f.catalogue.cachedLibraryJumpIndex('movies')).toEqual([]);
      const model = f.box.get().library[libraryKey('movies', jumpedQuery)]?.value;
      expect(model?.startOffset).toBeUndefined();
      expect(model?.items[0]!.id).toBe('m-0');
      // Load more and a fresh read of the same view continue from the top, never with the key.
      await f.catalogue.library('movies', jumpedQuery, 2);
      await f.catalogue.library('movies', jumpedQuery, 1, true);
      expect(f.libraryCalls.slice(2).every(call => call.from === undefined)).toBe(true);
    }
  });
  test('a from read without a listing total counts the library from the index', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    f.omitTotal();
    const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', jumpedQuery, 1);
    expect(f.box.get().library[libraryKey('movies', jumpedQuery)]?.value?.total).toBe(490);
  });
  test('a cold jumped link with no sort uses the library\'s declared default to start at the key', async () => {
    const declare = (f: ReturnType<typeof setupCatalogue>, defaultSort: string, defaultDirection: string) =>
      f.box.update('libraries', () => ready([{ id: 'movies', browse: { sorts: [], defaultSort, defaultDirection } }] as never));
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    declare(f, 'title', 'asc');
    await f.catalogue.library('movies', { start: 340 }, 1);
    expect(f.libraryCalls).toEqual([{ limit: 100, from: 'W', sort: 'title', direction: 'asc' }]);
    expect(f.box.get().library[libraryKey('movies', { start: 340 })]?.value?.startOffset).toBe(340);

    const g = setupCatalogue(true, true);
    g.setJumpResponder(async () => etherBuckets());
    declare(g, 'added', 'desc');
    await g.catalogue.library('movies', { start: 340 }, 1);
    expect(g.libraryCalls).toEqual([{ limit: 100 }]);
  });

  test('a refused key forgets every keyed window of the library, so none sends it again', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const explicit = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    // The same window by the library's declared default: another key, also started at W.
    f.box.update('libraries', () => ready([{ id: 'movies', browse: { sorts: [], defaultSort: 'title', defaultDirection: 'asc' } }] as never));
    const implicit = { start: 340 };
    await f.catalogue.library('movies', explicit, 1);
    expect(f.libraryCalls[0]!.from).toBe('W');
    f.refuseFrom(400);
    await f.catalogue.library('movies', implicit, 1);
    expect(f.libraryCalls.slice(1).map(call => call.from)).toEqual(['W', undefined]);
    const before = f.libraryCalls.length;
    // Load more on the first window, which had started at W.
    await f.catalogue.library('movies', explicit, 2);
    expect(f.libraryCalls.length).toBeGreaterThan(before);
    expect(f.libraryCalls.slice(before).every(call => call.from === undefined)).toBe(true);
  });

  test('a keyed read still in flight when the key is refused publishes no keyed window, so Load more never sends it', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    f.box.update('libraries', () => ready([{ id: 'movies', browse: { sorts: [], defaultSort: 'title', defaultDirection: 'asc' } }] as never));
    const explicit = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    const implicit = { start: 340 };
    // The explicit window's first page is on its way when another window of the library is refused.
    const gate = f.holdNextRead();
    const late = f.catalogue.library('movies', explicit, 1);
    while (f.libraryCalls.length < 1) await Promise.resolve();
    expect(f.libraryCalls[0]!.from).toBe('W');
    f.refuseFrom(400);
    await f.catalogue.library('movies', implicit, 1);
    expect(f.catalogue.cachedLibraryJumpIndex('movies')).toEqual([]);
    // The late answer for W arrives after the refusal.
    gate.resolve();
    await late;
    const model = f.box.get().library[libraryKey('movies', explicit)]?.value;
    expect(model?.startOffset).toBeUndefined();
    expect(model?.items[0]!.id).toBe('m-0');
    const before = f.libraryCalls.length;
    await f.catalogue.library('movies', explicit, 2);
    expect(f.libraryCalls.length).toBeGreaterThan(before);
    expect(f.libraryCalls.slice(before).every(call => call.from === undefined)).toBe(true);
  });

  test('a key refused while its window is being built is not published, and Load more never sends it', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const explicit = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    // The refusal of another window lands after the read's last await, before its value is published.
    f.whileBuilding(() => { (f.catalogue as unknown as { dropLibraryJumpIndex(id: string): void }).dropLibraryJumpIndex('movies'); });
    await f.catalogue.library('movies', explicit, 1);
    expect(f.libraryCalls[0]!.from).toBe('W');
    const model = f.box.get().library[libraryKey('movies', explicit)]?.value;
    expect(model?.startOffset).toBeUndefined();
    expect(model?.items[0]!.id).toBe('m-0');
    const before = f.libraryCalls.length;
    await f.catalogue.library('movies', explicit, 2);
    expect(f.libraryCalls.length).toBeGreaterThan(before);
    expect(f.libraryCalls.slice(before).every(call => call.from === undefined)).toBe(true);
  });

  test('a jump index refresh in flight when the key is refused does not bring the letters back', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const explicit = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', explicit, 1);
    const answer = deferred<LibraryJumpBucket[]>();
    f.setJumpResponder(() => answer.promise);
    const refresh = f.catalogue.libraryJumpIndex('movies', true);
    f.refuseFrom(400);
    await f.catalogue.library('movies', { ...explicit, limit: 50 }, 1);
    expect(f.catalogue.cachedLibraryJumpIndex('movies')).toEqual([]);
    answer.resolve(etherBuckets());
    expect(await refresh).toEqual([]);
    expect(f.catalogue.cachedLibraryJumpIndex('movies')).toEqual([]);
  });

  test('a 409 restart during Load more keeps the key its window started with', async () => {
    const f = setupCatalogue(true, true);
    f.setJumpResponder(async () => etherBuckets());
    const jumpedQuery = { sort: 'title' as const, direction: 'asc' as const, start: 340 };
    await f.catalogue.library('movies', jumpedQuery, 1);
    f.setJumpResponder(async () => [{ key: 'V', label: 'V', count: 500, startOffset: 340, from: 'V' }]);
    await f.catalogue.libraryJumpIndex('movies', true);
    f.expireNextRead();
    await f.catalogue.library('movies', jumpedQuery, 2);
    expect(f.libraryCalls.slice(1).map(call => call.from)).toEqual(['W', 'W', 'W']);
  });
});
