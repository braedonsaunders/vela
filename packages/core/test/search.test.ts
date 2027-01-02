import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { Search, initialSearch, type SearchState } from '../src/store/search';
import { LIVE_TV_DESTINATION_ID } from '../src/store/library-orders';
import { mergeSearchUpdates, typeAheadCard } from '../src/store/search-updates';
import { VelaError } from '../src/adapter/errors';
import { SearchCache } from '../src/store/search-preview';
import { searchList } from '../src/store/search-list';
import { Home } from '../src/store/home';
import { failed, idle, loading, ready, StateBox } from '../src/store/state';
import type { Session } from '../src/store/session';
import type { VelaState } from '../src/store';
import type * as V from '../src/wire';

const title = (id: string, name = id): V.Title => ({ id, kind: 'movie', name, summary: '', genres: [], artwork: [] });
const answer = (request: { query: string; generation: number }, items: V.Title[], descriptive?: V.DescriptiveSearchState): V.SearchResponse =>
  ({ query: request.query, generation: request.generation, items, continuation: 'exhausted', ...(descriptive ? { descriptive } : {}) });

type Request = Omit<V.SearchRequest, 'mode'>;
interface FakeAdapter {
  search: (r: Request, signal?: AbortSignal) => Promise<V.SearchResponse>;
  searchByDescription?: (r: Request) => Promise<V.SearchResponse>;
  searchTypeAhead?: (r: Omit<V.TypeAheadSearchRequest, 'mode'>, signal?: AbortSignal) => Promise<V.TypeAheadSearchResponse>;
  searchUpdates?: (handle: string, after?: string, signal?: AbortSignal) => Promise<V.TypeAheadUpdatesResponse>;
  searchAuto?: (r: Request, signal?: AbortSignal) => Promise<V.SearchResponse>;
}

/** A session holding one connection to a fake adapter; `descriptive` turns the feature on. */
function harness(adapter: FakeAdapter, descriptive = true, caps?: Pick<V.ServerCapabilities, 'searchSorts' | 'searchKinds' | 'searchLibraries'>, unified = false, requestIntervalMs = 0, typeAheadVersion?: number) {
  const resets: (() => void)[] = [];
  const connection = { adapter, images: async () => ({ origin: 'https://server.example' }) };
  const readySession = jest.fn(async () => connection);
  const session = {
    epoch: 0,
    searchCapabilities: caps,
    features: { descriptiveSearch: { available: descriptive }, ...(unified ? { unifiedSearch: { available: true } } : {}),
      ...(typeAheadVersion ? { typeAheadSearch: { available: true, version: typeAheadVersion, maxCards: 12 } } : {}) },
    selected: () => connection,
    ready: readySession,
    key: () => crypto.randomUUID(),
    onReset: (listener: () => void) => { resets.push(listener); return () => {}; },
  } as unknown as Session;
  const box = new StateBox({
    auth: { phase: 'signed-in', revision: 0 },
    search: initialSearch,
    home: { load: 'ready', value: { liveAvailable: true } },
    libraries: { load: 'ready', value: [{ id: 'movies' }, { id: 'shows' }] },
  } as unknown as VelaState);
  // Home registers its reset listener before Search, as it does in createVela.
  new Home(box, session, () => 400);
  const search = new Search(box, session, () => 400, requestIntervalMs);
  return {
    search, box, readySession, session: session as unknown as { features?: unknown },
    state: (): SearchState => box.get().search, subscribe: box.subscribe,
    reset: () => {
      session.epoch++;
      resets.forEach(reset => reset());
    },
  };
}

/** Let pending promise chains run to their next timer. */
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('Search typing', () => {
  test('normalizes whitespace for requests and pagination without changing the editor text', async () => {
    const calls: Request[] = [];
    const { search, state } = harness({
      search: async request => {
        calls.push(request);
        return {
          ...answer(request, [title(request.cursor ?? 'e8', 'Under and Alone')]),
          nextCursor: request.cursor ? undefined : 'next',
        };
      },
    }, false);

    search.setQuery('Under  and Alone', true);
    await settle();
    expect(state().query).toBe('Under  and Alone');
    const generation = state().generation;

    search.setQuery('Under and  Alone ');
    expect(state().query).toBe('Under and  Alone ');
    expect(state().generation).toBe(generation);
    search.more();
    await settle();

    expect(calls.map(({ query, cursor }) => [query, cursor])).toEqual([
      ['Under and Alone', undefined], ['Under and Alone', 'next'],
    ]);
  });

  test('sends the leading key, aborts superseded work and coalesces to the latest text', async () => {
    const calls: Request[] = [];
    let cancelled = 0;
    const { search, state } = harness({
      search: async (r, signal) => {
        calls.push(r);
        if (r.query === 'j') await new Promise<void>((_, reject) => signal!.addEventListener('abort', () => {
          cancelled++;
          reject(signal!.reason);
        }, { once: true }));
        return answer(r, [title('b', 'Bond')]);
      },
    }, false, undefined, false, 160);
    search.setQuery('j');
    await settle();
    expect(calls.map(c => c.query)).toEqual(['j']);
    for (const query of ['ja', 'jam', 'jame', 'james']) search.setQuery(query);
    await settle();
    expect(cancelled).toBe(1);
    jest.advanceTimersByTime(159);
    await settle();
    expect(calls).toHaveLength(1);
    jest.advanceTimersByTime(1);
    await settle();
    expect(calls.map(c => c.query)).toEqual(['j', 'james']);
    expect(state().fast.items.map(c => c.name)).toEqual(['Bond']);
  });

  test('narrowing reuses matching cards and backspacing or reopening replays the exact answer', async () => {
    const { search, state, reset } = harness({
      search: async r => answer(r, [title('spider', 'Spider-Man'), title('other', 'Spidermania')]),
    }, false);
    search.setQuery('Spid');
    await settle();
    const original = state().fast.items;
    search.setQuery('Spider-M');
    expect(searchList(state()).items).toEqual([original[0]!]);
    expect(searchList(state()).items[0]).toBe(original[0]);
    await settle();
    search.setQuery('Spid');
    expect(searchList(state()).items).toBe(original);
    search.clear();
    search.setQuery('Spid');
    expect(searchList(state()).items).toBe(original);
    reset();
    search.setQuery('Spid');
    expect(searchList(state()).items).toEqual([]);
  });

  test('the cache evicts the least recently used answer, including empty answers', () => {
    const cache = new SearchCache<string[]>(2);
    cache.set('a', []);
    cache.set('b', ['result']);
    expect(cache.get('a')).toEqual([]);
    cache.set('c', ['another']);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toEqual([]);
  });

  test('an answer older than a moment is not drawn again, and using it does not keep it young', () => {
    const cache = new SearchCache<string[]>(2, 30_000);
    cache.set('a', ['delisted']);
    cache.set('none', []);
    jest.advanceTimersByTime(20_000);
    expect(cache.get('a')).toEqual(['delisted']);
    jest.advanceTimersByTime(10_000);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('none')).toBeUndefined();
  });

  test('a changed filter searches at once', async () => {
    const calls: Request[] = [];
    const { search } = harness({ search: async r => { calls.push(r); return answer(r, []); } }, false,
      { searchKinds: ['movie', 'show'] } as Pick<V.ServerCapabilities, 'searchKinds'>, false, 180);
    search.setQuery('bond');
    jest.advanceTimersByTime(180);
    await settle();
    search.setOptions({ kind: 'movie' });
    await settle();
    expect(calls.map(c => c.query)).toEqual(['bond', 'bond']);
  });
});

describe('Search', () => {
  test('the fast lane answers; a server without descriptive search says so at once', async () => {
    const calls: Request[] = [];
    const { search, state } = harness({ search: async r => { calls.push(r); return answer(r, [title('a', 'Alpha')]); } }, false);
    search.setQuery('alp');
    const { generation } = state();
    expect(state()).toMatchObject({ query: 'alp', fast: { status: 'loading' }, descriptive: { status: 'unavailable' }, ai: { status: 'idle' } });
    await settle();
    expect(state().fast.status).toBe('ready');
    expect(state().fast.items.map(c => c.name)).toEqual(['Alpha']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ query: 'alp', generation });
    expect(calls[0]!.idempotencyKey).toEndWith(`-${generation}`);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(state().descriptive.status).toBe('unavailable');
    expect(state().ai).toEqual({ status: 'idle', items: [], error: '' });
  });

  test('an adapter without searchByDescription is unavailable even when the feature is advertised', () => {
    const { search, state } = harness({ search: async r => answer(r, []) }, true);
    search.setQuery('heist');
    expect(state().descriptive.status).toBe('unavailable');
  });

  test('an app opened again numbers its searches above those of its last visit', async () => {
    // Ether answers a lower number empty while it remembers the device's last search.
    const calls: Request[] = [];
    const visit = () => harness({ search: async r => { calls.push(r); return answer(r, [title('a')]); } }, false).search;
    const first = visit();
    for (const query of ['b', 'ba', 'batman']) { first.setQuery(query); await settle(); }
    visit().setQuery('office'); await settle();
    const numbers = calls.map(r => r.generation);
    expect(calls.at(-1)!.query).toBe('office');
    expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
    expect(numbers[0]).toBeGreaterThanOrEqual(new Date(2026, 0).getTime());
  });

  test('an empty query clears every lane but still advances the generation', async () => {
    const { search, state } = harness({ search: async r => answer(r, [title('a')]) }, false);
    search.setQuery('a');
    await settle();
    const before = state().generation;
    search.setQuery('   ');
    expect(state().generation).toBeGreaterThan(before);
    expect(state()).toEqual({ ...initialSearch, query: '   ', generation: state().generation });
  });

  test('an answer for an older query is dropped', async () => {
    const pending: ((value: V.SearchResponse) => void)[] = [];
    const requests: Request[] = [];
    const { search, state } = harness({ search: r => { requests.push(r); return new Promise(resolve => pending.push(resolve)); } }, false);
    search.setQuery('in');
    await settle();
    search.setQuery('inception');
    await settle();
    // The old adapter has yet to honor cancellation. It cannot delay or publish over the new one.
    expect(requests).toHaveLength(2);
    expect(requests[1]!.generation).toBeGreaterThan(requests[0]!.generation);
    pending[1]!(answer(requests[1]!, [title('new', 'Inception')]));
    await settle();
    pending[0]!(answer(requests[0]!, [title('old', 'Interstellar')]));
    await settle();
    expect(state().generation).toBe(requests[1]!.generation);
    expect(state().fast.items.map(c => c.id)).toEqual(['new']);
  });

  test('search can render a lean card with missing summary and genres', async () => {
    const lean = { id: 'lean', kind: 'movie', name: 'Lean result', artwork: [] } as unknown as V.Title;
    const { search, state } = harness({ search: async request => answer(request, [lean]) }, false);
    search.setQuery('lean');
    await settle();
    expect(searchList(state()).items[0]).toMatchObject({ name: 'Lean result', summary: '', genres: [] });
  });

  test('a failed fast lane reports the error message', async () => {
    const { search, state } = harness({ search: async () => { throw new Error('Server returned 500'); } }, false);
    search.setQuery('x');
    await settle();
    expect(state().fast).toMatchObject({ status: 'failed', error: 'Server returned 500' });
  });

  test('the descriptive lane starts only once typing pauses', async () => {
    const described: Request[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => { described.push(r); return answer(r, [title('d', 'Lisbon Job')], { state: 'ready' }); },
    });
    search.setQuery('films about a heist');
    // Waiting for typing to pause; the one list is loading meanwhile.
    expect(state().descriptive.status).toBe('idle');
    jest.advanceTimersByTime(400);
    search.setQuery('films about a heist in Lisbon');
    jest.advanceTimersByTime(599);
    await settle();
    expect(described).toHaveLength(0);
    jest.advanceTimersByTime(1);
    await settle();
    expect(described.map(r => r.query)).toEqual(['films about a heist in Lisbon']);
    expect(state().descriptive).toMatchObject({ status: 'ready', canRetry: false });
    expect(state().descriptive.items.map(c => c.name)).toEqual(['Lisbon Job']);
  });

  test('partial answers stay loading while the server will be asked again; the final one shows', async () => {
    const replies: V.DescriptiveSearchState[] = [
      { state: 'pending', retry: { allowed: true, afterSeconds: 2 } },
      { state: 'partial', retry: { allowed: true, afterSeconds: 0.2 } },
      { state: 'ready' },
    ];
    let asked = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => { const reply = replies[asked]!; asked++; return answer(r, [title(`t${asked}`)], reply); },
    });
    search.setQuery('quiet space drama');
    jest.advanceTimersByTime(600);
    await settle();
    expect(asked).toBe(1);
    expect(state().descriptive).toMatchObject({ status: 'loading', items: [] });

    // The server asked for two seconds.
    jest.advanceTimersByTime(1999);
    await settle();
    expect(asked).toBe(1);
    jest.advanceTimersByTime(1);
    await settle();
    expect(asked).toBe(2);
    // A partial answer is not shown in turn.
    expect(state().descriptive).toMatchObject({ status: 'loading', items: [] });

    jest.advanceTimersByTime(199);
    await settle();
    expect(asked).toBe(2);
    jest.advanceTimersByTime(1);
    await settle();
    expect(asked).toBe(3);
    expect(state().descriptive.status).toBe('ready');
    expect(state().descriptive.items.map(c => c.id)).toEqual(['t3']);
    expect(state().ai.status).toBe('idle');
  });

  test('a partial answer the server will not refine is shown as final', async () => {
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => answer(r, [title('p')], { state: 'partial', retry: { allowed: false } }),
    });
    search.setQuery('heist films');
    jest.advanceTimersByTime(600);
    await settle();
    expect(state().descriptive.status).toBe('ready');
    expect(state().descriptive.items.map(c => c.id)).toEqual(['p']);
  });

  test('a busy server that does not allow asking again fails without a retry', async () => {
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => answer(r, [], { state: 'busy', retry: { allowed: false } }),
    });
    search.setQuery('heist films');
    jest.advanceTimersByTime(600);
    await settle();
    expect(state().descriptive).toMatchObject({ status: 'failed', canRetry: false });
    jest.advanceTimersByTime(60_000);
    await settle();
    expect(state().descriptive.canRetry).toBe(false);
  });

  test('a failure that allows retrying offers it after the backoff, and retrying asks again', async () => {
    let asked = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => {
        asked++;
        return asked === 1 ? answer(r, [], { state: 'failed', retry: { allowed: true, afterSeconds: 3 } }) : answer(r, [title('ok')], { state: 'ready' });
      },
    });
    search.setQuery('heist films');
    search.retryDescriptive();
    jest.advanceTimersByTime(600);
    await settle();
    expect(state().descriptive).toMatchObject({ status: 'failed', canRetry: false });
    search.retryDescriptive();
    await settle();
    expect(asked).toBe(1);
    jest.advanceTimersByTime(3000);
    await settle();
    expect(state().descriptive.canRetry).toBe(true);
    search.retryDescriptive();
    await settle();
    expect(asked).toBe(2);
    expect(state().descriptive).toMatchObject({ status: 'ready', canRetry: false });
  });

  test('a new query cancels the old query\'s pending retries', async () => {
    const described: string[] = [];
    const { search } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => { described.push(r.query); return answer(r, [], { state: 'pending', retry: { allowed: true, afterSeconds: 5 } }); },
    });
    search.setQuery('first try');
    jest.advanceTimersByTime(600);
    await settle();
    search.setQuery('');
    jest.advanceTimersByTime(60_000);
    await settle();
    expect(described).toEqual(['first try']);
  });

  test('a session reset clears search', async () => {
    const { search, state, reset } = harness({ search: async r => answer(r, [title('a')]) }, false);
    search.setQuery('a');
    await settle();
    reset();
    expect(state()).toEqual(initialSearch);
  });
});


describe('one list', () => {
  test('a title search the fast lane answers never asks by description', async () => {
    const described: Request[] = [];
    const { search, state } = harness({
      search: async r => answer(r, [title('dn', 'Dr. No'), title('gf', 'Goldfinger')]),
      searchByDescription: async r => { described.push(r); return answer(r, [title('x')], { state: 'ready' }); },
    });
    search.setQuery('James Bond');
    await settle();
    jest.advanceTimersByTime(5000);
    await settle();
    expect(described).toHaveLength(0);
    expect(state().descriptive.status).toBe('idle');
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: false, description: 'off' });
    expect(searchList(state()).items.map(c => c.id)).toEqual(['dn', 'gf']);
  });

  test('no titles: the description search is the fallback, once typing pauses', async () => {
    const described: Request[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => { described.push(r); return answer(r, [title('d', 'Rififi')], { state: 'ready' }); },
    });
    search.setQuery('rififi heist');
    await settle();
    // The fast lane found nothing: the list waits for the fallback instead of showing empty.
    expect(searchList(state()).state).toBe('loading');
    jest.advanceTimersByTime(599);
    await settle();
    expect(described).toHaveLength(0);
    jest.advanceTimersByTime(1);
    await settle();
    expect(described.map(r => r.query)).toEqual(['rififi heist']);
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: true });
    expect(searchList(state()).items.map(c => c.id)).toEqual(['d']);
  });

  test('a fast lane that answers after the pause still starts the fallback', async () => {
    let reply: ((value: V.SearchResponse) => void) | undefined;
    let request: Request | undefined;
    const described: Request[] = [];
    const { search, state } = harness({
      search: r => { request = r; return new Promise(resolve => { reply = resolve; }); },
      searchByDescription: async r => { described.push(r); return answer(r, [], { state: 'ready' }); },
    });
    search.setQuery('zzqx blorp');
    jest.advanceTimersByTime(600);
    await settle();
    expect(described).toHaveLength(0);
    reply!(answer(request!, []));
    await settle();
    expect(described).toHaveLength(1);
    // Nothing either way, and the words are not a description: an ordinary empty answer.
    expect(searchList(state())).toMatchObject({ state: 'ready', items: [], byDescription: false });
  });

  test('a single word naming nothing is answered empty, without a description search', async () => {
    const described: Request[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => { described.push(r); return answer(r, [title('junk', 'Iron Man')], { state: 'ready' }); },
    });
    search.setQuery('zxqvjk');
    await settle();
    expect(searchList(state())).toMatchObject({ state: 'ready', items: [], byDescription: false, description: 'off' });
    jest.advanceTimersByTime(5000);
    await settle();
    expect(described).toHaveLength(0);
  });

  test('a descriptive query starts by description at the pause without waiting for titles', async () => {
    const described: Request[] = [];
    const { search, state } = harness({
      search: () => new Promise(() => {}),
      searchByDescription: async r => { described.push(r); return answer(r, [title('lj', 'The Lisbon Job')], { state: 'ready' }); },
    });
    search.setQuery('a slow-burn heist in Lisbon');
    jest.advanceTimersByTime(600);
    await settle();
    expect(described).toHaveLength(1);
    // Titles have not answered: the list is still loading rather than showing description matches first.
    expect(searchList(state()).state).toBe('loading');
  });

  test('a descriptive query that names a title stays a title search', async () => {
    const { search, state } = harness({
      search: async r => answer(r, [title('g', 'The Man with the Golden Gun')]),
      searchByDescription: async r => answer(r, [title('x')], { state: 'ready' }),
    });
    search.setQuery('the man with the golden gun');
    jest.advanceTimersByTime(600);
    await settle();
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: false, description: 'off' });
    expect(searchList(state()).items.map(c => c.id)).toEqual(['g']);
  });

  test('more pages the lane the list shows', async () => {
    const calls: Request[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchByDescription: async r => {
        calls.push(r);
        return { ...answer(r, [title(r.cursor ? 'd2' : 'd1')], { state: 'ready' }), nextCursor: r.cursor ? undefined : 'p2' };
      },
    });
    search.setQuery('heist films');
    jest.advanceTimersByTime(600);
    await settle();
    expect(searchList(state()).more).toBe('descriptive');
    search.more();
    await settle();
    expect(calls.map(r => r.cursor)).toEqual([undefined, 'p2']);
    expect(searchList(state()).items.map(c => c.id)).toEqual(['d1', 'd2']);
    expect(searchList(state()).more).toBeUndefined();
  });
});

test('controls are capability gated, cancel old work and reset lane cursors', async () => {
  const calls: { r: Request; signal?: AbortSignal }[] = [];
  const { search, state } = harness({ search: async (r, signal) => {
    calls.push({ r, signal });
    return { ...answer(r, [title(r.cursor ? 'second' : 'first')]), nextCursor: r.cursor ? undefined : 'page2' };
  } }, false, { searchSorts: [{ id: 'title', directions: ['asc', 'desc'] }], searchKinds: ['movie'] });
  search.setQuery('film'); await settle();
  search.more(); await settle();
  expect(calls[1].r.cursor).toBe('page2');
  expect(state().fast.items.map(x => x.id)).toEqual(['first', 'second']);
  search.setOptions({ sort: 'title', direction: 'desc', kind: 'movie' }); await settle();
  expect(calls[0].signal?.aborted).toBe(true);
  expect(calls[2].r).toMatchObject({ sort: 'title', direction: 'desc', kind: 'movie', generation: state().generation });
  expect(calls[2].r.generation).toBeGreaterThan(calls[0].r.generation);
  expect(calls[2].r.cursor).toBeUndefined();
  search.setOptions({ sort: 'popularity', direction: 'asc', kind: 'show' }); await settle();
  expect(calls.at(-1)?.r.sort).toBe('title');
  expect(calls.at(-1)?.r.kind).toBeUndefined();
});

test('older servers never receive unsupported search controls', async () => {
  const calls: Request[] = [];
  const { search } = harness({ search: async r => { calls.push(r); return answer(r, []); } }, false);
  search.setQuery('film'); await settle();
  search.setOptions({ sort: 'rating', kind: 'movie' }); await settle();
  expect(calls).toHaveLength(1);
  expect(calls[0].sort).toBeUndefined();
});

test('both search modes receive the same options', async () => {
  const descriptions: Request[] = [];
  const { search, state } = harness({ search: async r => answer(r, []), searchByDescription: async r => {
    descriptions.push(r); return answer(r, []);
  } }, true, { searchSorts: [{ id: 'rating', directions: ['desc'] }], searchKinds: ['show'] });
  search.setQuery('space drama');
  search.setOptions({ sort: 'rating', direction: 'asc', kind: 'show' });
  jest.advanceTimersByTime(600); await settle();
  expect(descriptions).toHaveLength(1);
  expect(descriptions[0]).toMatchObject({ generation: state().generation, sort: 'rating', direction: 'desc', kind: 'show' });
});


test('plugin kind and sort IDs pass through unchanged', async () => {
  const calls: Request[] = [];
  const { search, state } = harness({ search: async r => { calls.push(r); return answer(r, []); } }, false,
    { searchKinds: [{ id: 'game', label: 'Video games' }], searchSorts: [{ id: 'play_time', label: 'Play time', directions: ['desc'] }] });
  search.setOptions({ kind: 'game', sort: 'play_time' });
  search.setQuery('portal'); await settle();
  expect(calls[0]).toMatchObject({ kind: 'game', sort: 'play_time', direction: 'desc' });
  expect(state().searchKinds).toEqual([{ id: 'game', label: 'Video games' }]);
});

test('a late page from the old sort cannot replace the new generation', async () => {
  const pending: ((answer: V.SearchResponse) => void)[] = [];
  const requests: Request[] = [];
  const { search, state } = harness({ search: r => { requests.push(r); return new Promise(resolve => pending.push(resolve)); } }, false,
    { searchSorts: [{ id: 'title', directions: ['asc', 'desc'] }] });
  search.setQuery('film'); await settle();
  search.setOptions({ direction: 'desc' }); await settle();
  pending[0]({ ...answer(requests[0], [title('old')]), nextCursor: 'stale' }); await settle();
  pending[1](answer(requests[1], [title('new')])); await settle();
  expect(state().fast.items.map(x => x.id)).toEqual(['new']);
  expect(state().fast.nextCursor).toBeUndefined();
});


test('library changes abort old requests, reset paging and survive kind and sort changes', async () => {
  const calls: Request[] = [];
  const signals: AbortSignal[] = [];
  const { search, state } = harness({ search: async (r, signal) => {
    calls.push(r); signals.push(signal!);
    return { ...answer(r, [title(r.library ?? 'all')]), nextCursor: 'next', continuation: 'more' };
  } }, false, { searchLibraries: true, searchKinds: ['movie'], searchSorts: [{ id: 'title', directions: ['asc', 'desc'] }] });
  search.setQuery('heat'); await settle();
  search.more(); await settle();
  search.setOptions({ library: 'movies' });
  expect(signals[0]!.aborted).toBe(true);
  expect(state().fast.nextCursor).toBeUndefined();
  expect(state().fast.items.map(item => item.id)).toEqual(['all']);
  await settle();
  expect(calls.at(-1)).toMatchObject({ library: 'movies', generation: state().generation });
  expect(calls.at(-1)!.cursor).toBeUndefined();
  search.setOptions({ kind: 'movie', direction: 'desc' }); await settle();
  expect(calls.at(-1)).toMatchObject({ library: 'movies', kind: 'movie', direction: 'desc', generation: state().generation });
  search.setOptions({ library: 'invisible' }); await settle();
  expect(calls.at(-1)!.library).toBeUndefined();
  search.setOptions({ library: 'shows' }); await settle();
  search.clear();
  expect(state().library).toBeUndefined();
  search.setQuery('heat'); await settle();
  expect(calls.at(-1)!.library).toBeUndefined();
});

test.each(['fast', 'unified', 'typeahead'] as const)('Live TV keeps its scope and takes only live hits from %s search', async mode => {
  const calls: Request[] = [];
  const live = {
    channels: [{ id: 'channel-1', name: 'World News', number: '101', kind: 'tv', artwork: [], favorite: false }],
    programmes: [{ id: 'programme-1', channelId: 'channel-1', name: 'World in Review', summary: '',
      start: new Date(Date.now() - 60_000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString(), artwork: [] }],
  } satisfies V.LiveSearchResults;
  const searchPage = async (r: Request) => {
    calls.push(r);
    return { ...answer(r, r.query === 'world' ? [title('movie')] : []), live: r.query === 'world' ? live : undefined, nextCursor: 'titles-only' };
  };
  const { search, state } = harness({
    search: searchPage,
    searchAuto: searchPage,
    searchByDescription: async () => { throw new Error('Live TV should not search descriptions'); },
    searchTypeAhead: async r => {
      const result = await searchPage(r);
      return { ...result, items: result.items.map(item => lean(item.id)) };
    },
    searchUpdates: async () => { throw new Error('Live TV should not ask for supplemental sources'); },
  }, true, { searchLibraries: true, searchKinds: ['movie'] }, mode === 'unified', 0, mode === 'typeahead' ? 1 : undefined);

  search.setQuery('world');
  await settle();
  expect(searchList(state()).items.map(card => card.id)).toEqual(['movie']);
  search.setOptions({ library: LIVE_TV_DESTINATION_ID, kind: 'movie' });
  expect(state().library).toBe(LIVE_TV_DESTINATION_ID);
  await settle();
  expect(calls.at(-1)).toMatchObject({ query: 'world' });
  expect(calls.at(-1)!.library).toBeUndefined();
  expect(calls.at(-1)!.kind).toBeUndefined();
  expect(state().fast.liveChannels.map(channel => channel.id)).toEqual(['channel-1']);
  expect(state().fast.liveProgrammes.map(programme => programme.id)).toEqual(['programme-1']);
  expect(searchList(state())).toMatchObject({ state: 'ready', items: [], description: 'off' });
  expect(searchList(state()).more).toBeUndefined();
  search.submit();
  search.more();
  jest.advanceTimersByTime(800);
  await settle();
  expect(calls).toHaveLength(2);
  expect(state().refreshing).toBeFalsy();

  search.setQuery('nothing matches');
  await settle();
  expect(state().library).toBe(LIVE_TV_DESTINATION_ID);
  expect(state().fast.liveChannels).toEqual([]);
  expect(state().fast.liveProgrammes).toEqual([]);
  expect(searchList(state())).toMatchObject({ state: 'ready', items: [], description: 'off' });
  search.setQuery('world');
  search.setOptions({ library: undefined });
  await settle();
  expect(state().library).toBeUndefined();
  expect(searchList(state()).items.map(card => card.id)).toEqual(['movie']);
});

test('Home resetting before Search does not restart a library-scoped query', async () => {
  const request = jest.fn(async (r: Request) => answer(r, [title('movie')]));
  const { search, state, reset, subscribe, readySession } = harness({ search: request },
    false, { searchLibraries: true });
  search.setQuery('world');
  search.setOptions({ library: 'movies' });
  await settle();
  const scoped = state();
  expect(scoped.library).toBe('movies');
  readySession.mockClear();
  request.mockClear();
  const transitions = new Set<SearchState>();
  const unsubscribe = subscribe(() => transitions.add(state()));
  reset();
  await settle();
  unsubscribe();

  expect({
    readyCalls: readySession.mock.calls.length,
    searchCalls: request.mock.calls.length,
    transitions: [...transitions],
  }).toEqual({
    readyCalls: 0,
    searchCalls: 0,
    transitions: [scoped, initialSearch],
  });
});

test('holds a Live TV scope until Home, libraries and the channel probe have settled', async () => {
  const { box, search, state, readySession } = harness({ search: async request => answer(request, [title('movie')]) },
    false, { searchLibraries: true });
  const { home, libraries } = box.get();
  const live = { id: 'live', name: 'Live TV', kind: 'live', dateDisplay: 'year', backdrop: '' } as const;
  const withLive = { ...libraries, value: [...libraries.value!, live] };
  box.update('libraries', () => withLive);
  search.setQuery('world');
  search.setOptions({ library: live.id });
  await settle();
  const scoped = state();
  expect(scoped.library).toBe(live.id);
  readySession.mockClear();

  box.update('libraries', () => idle());
  expect(state()).toBe(scoped);
  box.update('libraries', () => loading(libraries));
  expect(state()).toBe(scoped);
  box.update('libraries', () => withLive);
  box.update('home', () => ({ ...home, ...loading(home), liveChannels: 'empty' }));
  expect(state()).toBe(scoped);
  box.update('home', () => ({ ...home, liveChannels: 'checking' }));
  expect(state()).toBe(scoped);
  expect(readySession).not.toHaveBeenCalled();

  box.update('home', () => ({ ...home, liveChannels: 'empty' }));
  await settle();
  expect(state().library).toBeUndefined();
  expect(searchList(state()).items.map(card => card.id)).toEqual(['movie']);
});

test.each([
  [LIVE_TV_DESTINATION_ID, true, 'live'],
  [LIVE_TV_DESTINATION_ID, false, undefined],
  ['live', false, undefined],
] as const)('reconciles an active %s scope when Live TV availability is %s', async (selected, available, expected) => {
  const { box, search, state } = harness({ search: async request => answer(request, [title('movie')]) },
    false, { searchLibraries: true });
  const addLiveLibrary = () => box.update('libraries', libraries => ({
    ...libraries, value: [...libraries.value ?? [], { id: 'live', name: 'Live TV', kind: 'live', dateDisplay: 'year', backdrop: '' }],
  }));
  if (selected === 'live') addLiveLibrary();
  search.setQuery('world');
  search.setOptions({ library: selected });
  await settle();
  expect(state().library).toBe(selected);
  expect(searchList(state()).items).toEqual([]);

  if (available) addLiveLibrary();
  else box.update('home', home => ({ ...home, liveChannels: 'empty' }));
  await settle();

  expect(state().library).toBe(expected);
  expect(searchList(state()).items.map(card => card.id)).toEqual(expected ? [] : ['movie']);
});

test.each(['idle', 'failed'] as const)('clears unavailable Live TV with libraries %s', async load => {
  const { box, search, state } = harness({ search: async request => answer(request, [title('movie')]) },
    false, { searchLibraries: true });
  box.update('libraries', () => load === 'idle' ? idle() : failed(new Error('Libraries unavailable')));
  search.setQuery('world');
  search.setOptions({ library: LIVE_TV_DESTINATION_ID });
  await settle();
  expect(state().library).toBe(LIVE_TV_DESTINATION_ID);

  box.update('home', home => ({ ...home, liveChannels: 'empty' }));
  await settle();
  expect(state().library).toBeUndefined();
  expect(searchList(state()).items.map(card => card.id)).toEqual(['movie']);
});

test('reconciles a library removal that landed while offline upon reconnect', async () => {
  const { box, search, state, readySession } = harness({ search: async request => answer(request, [title('movie')]) },
    false, { searchLibraries: true });
  search.setQuery('world');
  search.setOptions({ library: 'movies' });
  await settle();
  const scoped = state();
  expect(scoped.library).toBe('movies');
  readySession.mockClear();

  const { auth } = box.get();
  box.update('libraries', () => failed(new Error('Libraries unavailable')));
  expect(state()).toBe(scoped);
  box.update('auth', () => ({ ...auth, phase: 'offline' }));
  box.update('libraries', () => ready([]));
  expect(state()).toBe(scoped);
  expect(readySession).not.toHaveBeenCalled();

  box.update('auth', () => auth);
  await settle();
  expect(state().library).toBeUndefined();
  expect(searchList(state()).items.map(card => card.id)).toEqual(['movie']);
});

test('library options are ignored without server support', async () => {
  const { search, state } = harness({ search: async r => answer(r, []) }, false);
  search.setQuery('heat'); await settle();
  const { generation } = state();
  search.setOptions({ library: 'movies' });
  expect(state().generation).toBe(generation);
  expect(state().library).toBeUndefined();
});

describe('lanes decided once the first page is asked', () => {
  test('a search opened before home loaded the features still falls back by description', async () => {
    let reply: ((value: V.SearchResponse) => void) | undefined;
    let request: Request | undefined;
    const described: Request[] = [];
    const { search, session, state } = harness({
      search: r => { request = r; return new Promise(resolve => { reply = resolve; }); },
      searchByDescription: async r => { described.push(r); return answer(r, [title('lj', 'The Lisbon Job')], { state: 'ready' }); },
    });
    const features = session.features;
    session.features = undefined;
    search.setQuery('a slow-burn heist in Lisbon');
    expect(state().descriptive.status).toBe('unavailable');
    session.features = features;
    await settle();
    expect(state().descriptive.status).toBe('idle');
    jest.advanceTimersByTime(600);
    await settle();
    reply!(answer(request!, []));
    await settle();
    expect(described).toHaveLength(1);
    expect(searchList(state()).items.map(c => c.id)).toEqual(['lj']);
  });

  test('without features, the server is asked for them', async () => {
    const auto: Request[] = [];
    const { search, session, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => { auto.push(r); return { ...answer(r, [title('s', 'Skyfall')]), match: 'title', state: 'complete' }; },
      describe: async () => ({ searchKinds: ['movie'], features: { unifiedSearch: { available: true }, descriptiveSearch: { available: true } } }),
    } as FakeAdapter, true, undefined, true);
    session.features = undefined;
    search.setQuery('james bond');
    await settle();
    expect(auto).toHaveLength(1);
    expect(state().match).toBe('title');
    // The filters arrive with them.
    expect(state().searchKinds).toEqual(['movie']);
  });
});

describe('a unified-search server', () => {
  const ranked = (r: Request, items: V.Title[], extra: Partial<V.SearchResponse> = {}): V.SearchResponse => ({ ...answer(r, items), ...extra });

  test('is asked in auto mode only when it advertises it, and its list shows as ranked', async () => {
    const auto: Request[] = [];
    const fast: Request[] = [];
    const described: Request[] = [];
    const adapter: FakeAdapter = {
      search: async r => { fast.push(r); return answer(r, []); },
      searchByDescription: async r => { described.push(r); return answer(r, [], { state: 'ready' }); },
      searchAuto: async r => { auto.push(r); return ranked(r, [title('lj', 'The Lisbon Job'), title('h', 'Heist')], { match: 'description', state: 'complete' }); },
    };
    const { search, state } = harness(adapter, true, undefined, true);
    search.setQuery('a slow-burn heist in Lisbon');
    jest.advanceTimersByTime(5000);
    await settle();
    expect(auto).toHaveLength(1);
    expect(fast).toHaveLength(0);
    expect(described).toHaveLength(0);
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: true, description: 'off' });
    expect(searchList(state()).items.map(c => c.id)).toEqual(['lj', 'h']);

    const old = harness(adapter, true, undefined, false);
    old.search.setQuery('james bond');
    await settle();
    expect(auto).toHaveLength(1);
    expect(fast).toHaveLength(1);
  });

  test('pending replies retain card identity and positions, then append new results', async () => {
    const asked: Request[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => {
        asked.push(r);
        return asked.length === 1
          ? ranked(r, [title('dn', 'Dr. No')], { match: 'title', state: 'pending', retry: { allowed: true, afterSeconds: 0.25 } })
          : ranked(r, [title('bk', 'Bond: the book'), title('dn', 'Dr. No')], { match: 'title', state: 'complete' });
      },
    }, false, undefined, true);
    search.setQuery('james bond');
    await settle();
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: false });
    expect(searchList(state()).items.map(c => c.id)).toEqual(['dn']);
    const first = searchList(state()).items[0];
    jest.advanceTimersByTime(249);
    await settle();
    expect(asked).toHaveLength(1);
    jest.advanceTimersByTime(1);
    await settle();
    expect(searchList(state()).items[0]).toBe(first);
    expect(asked[1]!.generation).toBe(asked[0]!.generation);
    expect(asked[1]!.idempotencyKey).not.toBe(asked[0]!.idempotencyKey);
    expect(searchList(state()).items.map(c => c.id)).toEqual(['dn', 'bk']);
    jest.advanceTimersByTime(10_000);
    await settle();
    expect(asked).toHaveLength(2);
  });

  test('publishes one snapshot per visible answer and skips identical pending re-asks', async () => {
    let replies = 0;
    let writes = 0;
    const { search, subscribe } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => {
        replies++;
        return {
          ...answer(r, [title('one')], { state: replies < 3 ? 'pending' : 'ready' }),
          match: 'title',
          state: replies < 3 ? 'pending' : 'complete',
          retry: { allowed: true, afterSeconds: 0.25 },
        };
      },
    }, false, undefined, true);
    subscribe(() => { writes++; });
    search.setQuery('one');
    expect(writes).toBe(1);
    await settle();
    expect(writes).toBe(2);
    jest.advanceTimersByTime(250);
    await settle();
    expect(replies).toBe(2);
    expect(writes).toBe(2);
    jest.advanceTimersByTime(250);
    await settle();
    expect(replies).toBe(3);
    expect(writes).toBe(3);
  });

  test('identical pending replies reuse the list and a changed card updates in place', async () => {
    let calls = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => {
        calls++;
        return ranked(r, [title('one', calls === 3 ? 'Updated' : 'Original'), title('two')], {
          state: calls < 3 ? 'pending' : 'complete',
          retry: { allowed: true, afterSeconds: 0.1 },
        });
      },
    }, false, undefined, true);
    search.setQuery('one');
    await settle();
    const first = searchList(state()).items;
    jest.advanceTimersByTime(100);
    await settle();
    expect(searchList(state()).items).toBe(first);
    jest.advanceTimersByTime(100);
    await settle();
    const final = searchList(state()).items;
    expect(final.map(card => card.id)).toEqual(['one', 'two']);
    expect(final[0]?.name).toBe('Updated');
    expect(final[1]).toBe(first[1]);
  });

  test('pending description matching keeps available titles visible', async () => {
    let asked = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => {
        asked++;
        return asked === 1
          ? ranked(r, [title('h', 'Heist')], { match: 'title', state: 'pending', retry: { allowed: true, afterSeconds: 1 }, descriptive: { state: 'pending' } })
          : ranked(r, [title('lj', 'The Lisbon Job')], { match: 'description', state: 'complete', descriptive: { state: 'ready' } });
      },
    }, false, undefined, true);
    search.setQuery('a slow-burn heist in Lisbon');
    await settle();
    expect(searchList(state()).items.map(c => c.id)).toEqual(['h']);
    expect(state().refreshing).toBe(true);
    jest.advanceTimersByTime(1000);
    await settle();
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: true, description: 'ready' });
    expect(searchList(state()).items.map(c => c.id)).toEqual(['h', 'lj']);
    expect(state().refreshing).toBe(false);
  });

  test('an empty pending answer waits for the advertised retry and caches only the final miss', async () => {
    let requests = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => ++requests % 2 === 1
        ? ranked(r, [], { match: 'none', state: 'pending', retry: { allowed: true, afterSeconds: 0.4 } })
        : ranked(r, [], { match: 'none', state: 'complete' }),
    }, false, undefined, true);
    search.setQuery('qxz');
    await settle();
    expect(searchList(state()).state).toBe('loading');
    jest.advanceTimersByTime(399);
    await settle();
    expect(requests).toBe(1);
    jest.advanceTimersByTime(1);
    await settle();
    expect(searchList(state())).toMatchObject({ state: 'ready', items: [] });
    expect(state().refreshing).toBe(false);
    search.clear();
    search.setQuery('qxz');
    expect(searchList(state())).toMatchObject({ state: 'ready', items: [] });
    await settle();
    expect(state().refreshing).toBe(true);
    expect(searchList(state()).state).toBe('ready');
    jest.advanceTimersByTime(400);
    await settle();
    expect(requests).toBe(4);
    expect(state().refreshing).toBe(false);
  });

  test('a server that never stops reporting pending is asked again only so often', async () => {
    let asked = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => { asked++; return ranked(r, [title('i', 'Iron Man')], { match: 'description', state: 'pending', retry: { allowed: true, afterSeconds: 1 }, descriptive: { state: 'ready' } }); },
    }, false, undefined, true);
    search.setQuery('vblrqxt');
    for (let i = 0; i < 40; i++) { jest.advanceTimersByTime(1000); await settle(); }
    expect(asked).toBe(21);
    expect(searchList(state())).toMatchObject({ state: 'ready', byDescription: true });
  });

  test('a pending answer that may not be asked again is final, and a failed description offers a retry', async () => {
    let asked = 0;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => {
        asked++;
        return asked === 1
          ? ranked(r, [], { match: 'none', state: 'pending', retry: { allowed: false }, descriptive: { state: 'failed', retry: { allowed: true, afterSeconds: 3 } } })
          : ranked(r, [title('g')], { match: 'description', state: 'complete', descriptive: { state: 'ready' } });
      },
    }, false, undefined, true);
    search.setQuery('films about grief');
    await settle();
    expect(searchList(state())).toMatchObject({ state: 'ready', items: [], byDescription: true, description: 'failed', canRetry: false });
    jest.advanceTimersByTime(3000);
    await settle();
    expect(asked).toBe(1);
    expect(searchList(state()).canRetry).toBe(true);
    search.retryDescriptive();
    await settle();
    expect(asked).toBe(2);
    expect(searchList(state()).items.map(c => c.id)).toEqual(['g']);
  });
});

const lean = (id: string): V.TypeAheadCard => ({ id, kind: 'movie', name: id, artwork: [] });
const updates = {
  handle: 'first',
  sources: [
    { id: 'lead', kind: 'description', label: 'Description', placement: 'lead' },
    { id: 'after', kind: 'plugin', label: 'More', placement: 'after' },
  ] satisfies V.TypeAheadSource[],
};

describe('type-ahead search v1', () => {
  test('a new app visit searches while Ether still remembers the previous visit', async () => {
    const startedAt = Date.now();
    let serverGeneration = 0;
    const adapter: FakeAdapter = {
      search: async r => answer(r, []),
      searchTypeAhead: async r => {
        if (r.generation <= serverGeneration) {
          throw new VelaError({ class: 'request', code: 'cursor_expired', message: 'expired', retry: { allowed: false } }, 409);
        }
        serverGeneration = r.generation;
        return { generation: r.generation, query: r.query, items: [lean(r.query)] };
      },
      searchUpdates: async () => { throw new Error('unexpected updates'); },
    };
    const first = harness(adapter, false, undefined, false, 0, 1);
    first.search.setQuery('previous');
    await settle();
    expect(first.state().fast.items.map(card => card.id)).toEqual(['previous']);
    const next = harness(adapter, false, undefined, false, 0, 1);
    next.search.setQuery('fast');
    await settle();
    expect(next.state().fast.items.map(card => card.id)).toEqual(['fast']);
    expect(serverGeneration).toBeGreaterThanOrEqual(startedAt);
  });

  test('Enter submits one fresh key for the same generation and retains the local page and cursor', async () => {
    const asks: Omit<V.TypeAheadSearchRequest, 'mode'>[] = [];
    const polls: (string | undefined)[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchTypeAhead: async r => {
        asks.push(r);
        return { generation: r.generation, query: r.query, items: [lean(r.intent === 'typing' ? 'local' : 'ignored')],
          nextCursor: r.intent === 'typing' ? 'local-cursor' : 'ignored-cursor',
          updates: r.intent === 'submitted' ? updates : undefined };
      },
      searchUpdates: async (_handle, after) => {
        polls.push(after);
        return { generation: asks[0]!.generation, after: 'two', terminal: after === 'two', batches: [
          { sourceId: 'lead', deliveryId: 'unique', items: [lean('local'), lean('refinement')], state: 'complete' },
        ] };
      },
    }, false, undefined, true, 0, 1);
    search.setQuery('scope');
    await settle();
    const local = state().fast.items;
    search.submit();
    search.submit();
    await settle();
    const wireGeneration = asks[0]!.generation;
    expect(asks.map(r => [r.intent, r.generation, r.query])).toEqual([['typing', wireGeneration, 'scope'], ['submitted', wireGeneration, 'scope']]);
    expect(asks[0]?.idempotencyKey).not.toBe(asks[1]?.idempotencyKey);
    expect(state().fast.items).toBe(local);
    expect(state().fast.nextCursor).toBe('local-cursor');
    expect(state().sources?.map(source => source.items.map(card => card.id))).toEqual([['refinement'], []]);
    expect(polls).toEqual([undefined, 'two']);
    expect(state().refreshing).toBe(false);
  });

  test('settle submits and the next query aborts its aggregate poll', async () => {
    const asks: V.SearchIntent[] = [];
    let pendingSignal: AbortSignal | undefined;
    let response: ((value: V.TypeAheadUpdatesResponse) => void) | undefined;
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchTypeAhead: async r => {
        asks.push(r.intent);
        return { generation: r.generation, query: r.query, items: [lean(r.query)], updates: r.intent === 'submitted' ? updates : undefined };
      },
      searchUpdates: async (_handle, _after, signal) => {
        pendingSignal = signal;
        return new Promise(resolve => { response = resolve; });
      },
    }, false, undefined, false, 0, 1);
    search.setQuery('one');
    await settle();
    jest.advanceTimersByTime(599); await settle();
    expect(asks).toEqual(['typing']);
    jest.advanceTimersByTime(1); await settle();
    expect(asks).toEqual(['typing', 'submitted']);
    expect(pendingSignal?.aborted).toBe(false);
    search.setQuery('two');
    await settle();
    expect(pendingSignal?.aborted).toBe(true);
    response!({ generation: 1, terminal: true, batches: [] });
    await settle();
    expect(state().sources).toBeUndefined();
    expect(state().fast.items.map(card => card.id)).toEqual(['two']);
  });

  test('unrecognized advertised versions fall back to Auto', async () => {
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchAuto: async r => answer(r, [title('auto')]),
      searchTypeAhead: async () => { throw new Error('unexpected type-ahead'); },
      searchUpdates: async () => { throw new Error('unexpected updates'); },
    }, false, undefined, true, 0, 2);
    search.setQuery('test');
    await settle();
    expect(state().fast.items.map(card => card.id)).toEqual(['auto']);
  });

  test('an expired cursor silently starts another generation and returns to submitted', async () => {
    const asks: Omit<V.TypeAheadSearchRequest, 'mode'>[] = [];
    const { search, state } = harness({
      search: async r => answer(r, []),
      searchTypeAhead: async r => {
        asks.push(r);
        if (r.cursor) throw new VelaError({ class: 'request', code: 'cursor_expired', message: 'expired', retry: { allowed: false } }, 409);
        return { generation: r.generation, query: r.query, items: [lean('local')], nextCursor: 'cursor' };
      },
      searchUpdates: async () => { throw new Error('unexpected updates'); },
    }, false, undefined, false, 0, 1);
    search.setQuery('test');
    await settle();
    search.submit();
    await settle();
    search.more();
    await settle();
    const first = asks[0]!.generation;
    const retry = asks[3]!.generation;
    expect(retry).toBeGreaterThan(first);
    expect(asks.map(r => [r.generation, r.intent, r.cursor])).toEqual([
      [first, 'typing', undefined], [first, 'submitted', undefined], [first, 'submitted', 'cursor'],
      [retry, 'typing', undefined], [retry, 'submitted', undefined],
    ]);
    expect(state().fast.status).toBe('ready');
    expect(state().fast.items.map(card => card.id)).toEqual(['local']);
  });

  test('merge deduplicates within and across deliveries while local pages and existing source cards keep order', () => {
    const project = (item: V.TypeAheadCard) => typeAheadCard(item, 480);
    const local = [project(lean('local'))];
    const start = { deliveries: new Set<string>(), sources: updates.sources.map(source => ({ ...source, state: 'loading' as const, items: [] })) };
    const first = { sourceId: 'after', deliveryId: 'a', items: [lean('local'), lean('a'), lean('a')], state: 'complete' } satisfies V.TypeAheadSourceBatch;
    const second = { sourceId: 'lead', deliveryId: 'b', items: [lean('a'), lean('b')], state: 'complete' } satisfies V.TypeAheadSourceBatch;
    const merged = mergeSearchUpdates(start, local, [first, second], project);
    expect(merged.sources.map(source => source.items.map(card => card.id))).toEqual([['b'], ['a']]);
    expect(mergeSearchUpdates(merged, local, [first, second], project).sources).toBe(merged.sources);
    expect(mergeSearchUpdates(merged, [...local, project(lean('a'))], [], project).sources.map(source => source.items.map(card => card.id))).toEqual([['b'], []]);
  });
});

test('filtering preserves the visible page until the latest response, even when it is empty', async () => {
  const shows = Promise.withResolvers<void>();
  const movies = Promise.withResolvers<void>();
  const show: V.Title = { ...title('show'), kind: 'show' };
  const { search, state } = harness({
    search: async r => {
      if (r.kind === 'show') { await shows.promise; return answer(r, [show]); }
      if (r.kind === 'movie') { await movies.promise; return answer(r, []); }
      return answer(r, [title('movie'), show]);
    },
  }, false, { searchKinds: ['movie', 'show'] });
  search.setQuery('fixture');
  await settle();
  const mixed = searchList(state()).items;

  search.setOptions({ kind: 'show' });
  await settle();
  search.setOptions({ kind: 'movie' });
  await settle();
  expect(state().filtering).toBe(true);
  expect(searchList(state()).items).toBe(mixed);

  movies.resolve();
  await settle();
  expect(state().filtering).toBe(false);
  expect(searchList(state()).items).toEqual([]);
  shows.resolve();
  await settle();
  expect(searchList(state()).items).toEqual([]);
});

test('an open search refreshes live hits in place and fences a late reply after leaving', async () => {
  const channel = (id: string): V.Channel => ({ id, name: id, number: id, kind: 'tv', artwork: [], favorite: false });
  let changed: (() => void) | undefined;
  let rows = ['gone', 'keep', 'also'];
  let barrier: Promise<void> | undefined;
  const { search, state } = harness({
    async search(request) {
      const live = { channels: rows.map(channel), programmes: [] };
      await barrier;
      return { ...answer(request, [title('title')]), nextCursor: 'next', live };
    },
  }, false);
  const close = search.watchLineup(listener => {
    changed = listener;
    return () => { changed = undefined; };
  });
  search.setQuery('news', true);
  await settle();
  const before = state();
  rows = ['new', 'also', 'keep'];
  changed?.();
  await settle();
  expect(state().fast.liveChannels.map(hit => hit.id)).toEqual(['keep', 'also', 'new']);
  expect(state().query).toBe(before.query);
  expect(state().generation).toBe(before.generation);
  expect(state().fast.items).toBe(before.fast.items);
  expect(state().fast.nextCursor).toBe('next');

  const pending = Promise.withResolvers<void>();
  barrier = pending.promise;
  rows = ['late'];
  changed?.();
  await settle();
  close();
  pending.resolve();
  await settle();
  expect(changed).toBeUndefined();
  expect(state().fast.liveChannels.map(hit => hit.id)).toEqual(['keep', 'also', 'new']);
});

test('apply runs a saved search with valid filters in one generation and drops gone libraries', async () => {
  const requests: Request[] = [];
  const { search, state } = harness({
    async search(request) {
      requests.push(request);
      return answer(request, [title('dune', 'Dune')]);
    },
  }, false, { searchKinds: [{ id: 'movie', label: 'Movies' }, { id: 'show', label: 'Shows' }], searchLibraries: true });

  expect(search.availableKinds()).toEqual([{ id: 'movie', label: 'Movies' }, { id: 'show', label: 'Shows' }]);
  search.apply('Dune', { kind: 'movie', library: 'movies' });
  await settle();
  expect(state().query).toBe('Dune');
  expect(state().kind).toBe('movie');
  expect(state().library).toBe('movies');
  expect(requests.at(-1)).toMatchObject({ query: 'Dune', kind: 'movie', library: 'movies' });

  search.setQuery('');
  await settle();
  search.apply('Arrival', { kind: 'show', library: 'deleted-library' });
  await settle();
  expect(state().query).toBe('Arrival');
  expect(state().kind).toBe('show');
  expect(state().library).toBeUndefined();
  expect(requests.at(-1)).toMatchObject({ query: 'Arrival', kind: 'show' });
  expect(requests.at(-1)?.library).toBeUndefined();
});
