// Home on a Jellyfin server: the library each title is in, as the server's lookups name it, reaches
// the Home on screen for the viewer who asked, and only for them.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createVela } from '../src/store';
import { libraryOrderKey, withoutHiddenLibraries } from '../src/library-order';
import { homeHiddenLibraries } from '../src/store/library-orders';
import { MemoryStore, restoreFetch, routeFetch, tokens, type Seen } from './helpers';

afterEach(restoreFetch);

const origin = 'https://media.example';
const view = (Id: string) => ({ Id, Name: Id, Type: 'CollectionFolder', CollectionType: 'movies' });
const film = { Id: 'm1', Name: 'Film', Type: 'Movie' };
const routes = (more: Record<string, unknown>) => routeFetch({
  'GET /jf/System/Info/Public': { Id: 'jf', ServerName: 'Jellyfin', ProductName: 'Jellyfin', Version: '10.9' },
  'GET /jf/QuickConnect/Enabled': false,
  'GET /jf/LiveTv/Info': {},
  'GET /jf/Users/Me': {},
  'GET /jf/DisplayPreferences/usersettings': { CustomPrefs: { homesection0: 'resume' } },
  'GET /jf/Users/A/Items/Resume': { Items: [film], TotalRecordCount: 1 },
  'GET /jf/Users/B/Items/Resume': { Items: [film], TotalRecordCount: 1 },
  'POST /jf/Sessions/Capabilities/Full': new Response(null, { status: 204 }),
  'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
  ...more,
} as never);
const vela = () => {
  const secrets = new MemoryStore();
  const id = '00000000-0000-4000-8000-000000000001';
  secrets.set('vela.servers', JSON.stringify({ selectedId: id, servers: [{ id, name: 'Home', kind: 'jellyfin', origin, basePath: '/jf' }] }));
  secrets.set('vela.server-sessions', JSON.stringify({ [id]: tokens('token-A', 'A') }));
  return createVela({
    secrets, device: { name: 'Test', platform: 'web' }, appVersion: 'test', rendererVersion: 20, artWidth: 640,
    media: { containers: [], videoCodecs: [], audioCodecs: [], subtitleFormats: [], hdr: [], maxWidth: 1920, maxHeight: 1080, hls: false, mse: false },
  });
};
const until = async (done: () => boolean) => {
  const deadline = performance.now() + 60_000;
  while (!done()) {
    if (performance.now() > deadline) throw new Error('Timed out waiting for state');
    await new Promise(resolve => setTimeout(resolve, 2));
  }
};

/** Home opens without sitting out the lookups' own deadline (lookupDeadlineMs in the Jellyfin adapter). */
const opensAtOnce = async (store: ReturnType<typeof vela>) => {
  const { setTimeout: original } = globalThis;
  let waited = false;
  globalThis.setTimeout = ((fire: () => void, ms?: number) =>
    original(ms === 1_500 ? () => { waited = true; fire(); } : fire, ms)) as never;
  try { await store.home.load(); } finally { globalThis.setTimeout = original; }
  expect(waited).toBe(false);
};

const server = '00000000-0000-4000-8000-000000000001';
/** Viewer A's hidden libraries, as stored on the device. */
const hide = (store: ReturnType<typeof vela>, ...hidden: string[]) =>
  store.libraryOrders.load({ [libraryOrderKey(server, 'A')]: { order: [], hidden } });
/** The server as the restored sign-in reads it: Users/Me names viewer A. */
const signedInRoutes = (more: Record<string, unknown>) => routes({ 'GET /jf/Users/Me': { Id: 'A', Name: 'A' }, ...more });
/** Signed in again from the stored session, as the app is before it reads Home. */
const signedIn = async () => {
  const store = vela();
  await store.auth.start();
  await until(() => store.getState().auth.phase === 'signed-in');
  return store;
};

test('a lookup one viewer started that answers after the next viewer signed in changes neither their Home nor what is kept', async () => {
  const pending = Promise.withResolvers<void>();
  const seen = routes({
    'GET /jf/Users/A/Views': { Items: [view('library-A')] },
    'GET /jf/Users/B/Views': { Items: [view('library-B')] },
    'GET /jf/Items/m1/Ancestors': async ({ url }: Seen) => {
      if (url.searchParams.get('UserId') === 'A') { await pending.promise; return [view('library-A')]; }
      return [view('library-B')];
    },
    'POST /jf/Users/AuthenticateByName': { AccessToken: 'token-B', User: { Id: 'B', Name: 'B' } },
  });
  const store = vela();
  const shown = () => store.getState().home.value?.rows[0]?.items[0];
  try {
    // A's lookup outlasts Home's wait.
    await store.home.load();
    expect(shown()?.libraryId).toBeUndefined();
    await store.auth.signOut();
    await until(() => store.getState().auth.phase === 'signed-out');
    expect(await store.auth.signIn('B', '')).toBe(true);
    await until(() => store.getState().auth.viewerId === 'B');
    await store.home.load();
    // Nothing is hidden: B's Home does not wait for its lookup, which names the library soon after.
    await until(() => shown()?.libraryId === 'library-B');
    pending.resolve();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(store.getState().home.value?.viewer).toBe('B');
    expect(shown()?.libraryId).toBe('library-B');
    // (Lookups an earlier test left waiting may still reach this server as another viewer.)
    const ancestors = () => seen.filter(({ url }) => url.pathname.endsWith('/Ancestors') && url.searchParams.get('UserId') !== 'viewer-1');
    expect(ancestors().map(({ url, headers }) => [url.searchParams.get('UserId'), headers.get('X-Emby-Token')])).toEqual([['A', 'token-A'], ['B', 'token-B']]);
    // B's next read asks nothing: A's answer was not kept for B (checked once its lookups, which
    // run behind the read, have read B's views again and settled).
    const views = () => seen.filter(({ url }) => url.pathname === '/jf/Users/B/Views').length;
    const viewsBefore = views();
    await store.home.load();
    await until(() => views() > viewsBefore);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(ancestors()).toHaveLength(2);
    expect(shown()?.libraryId).toBe('library-B');
  } finally {
    pending.resolve();
  }
});

test('a library a See all read learns reaches the Home on screen', async () => {
  let parent = 'outside-views';
  let parentReads = 0;
  routes({
    'GET /jf/Users/A/Views': { Items: [view('hidden')] },
    'GET /jf/Items/m1/Ancestors': [],
    'GET /jf/Users/A/Items/m1': () => { parentReads++; return { ...film, ParentId: parent }; },
  });
  const store = vela();
  await store.home.load();
  await until(() => parentReads === 1);
  expect(store.getState().home.value!.rows[0]!.items[0]!.libraryId).toBeUndefined();
  // Five minutes on, the server names the library, and the viewer opens the shelf's See all.
  const realNow = Date.now;
  const later = realNow() + 5 * 60_000 + 1;
  parent = 'hidden';
  try {
    Date.now = () => later;
    await store.rows.load('resume');
    // Nothing is hidden: the read does not wait for the lookup, which names the library soon after.
    await until(() => store.getState().rows.resume?.value?.items[0]?.libraryId === 'hidden');
  } finally {
    Date.now = realNow;
  }
  expect(parentReads).toBe(2);
  expect(store.getState().home.value!.rows[0]!.items[0]!.libraryId).toBe('hidden');
  expect(withoutHiddenLibraries(store.getState().home.value!.rows[0]!.items, ['hidden'])).toEqual([]);
});

test('a library named after Home stopped waiting for it still reaches the Home on screen', async () => {
  const views = Promise.withResolvers<void>();
  let ancestors = 0;
  routes({
    // Ether's shape: the row's ParentId is the view.
    'GET /jf/Users/A/Items/Resume': { Items: [{ ...film, ParentId: 'hidden' }], TotalRecordCount: 1 },
    'GET /jf/Users/A/Views': async () => { await views.promise; return { Items: [view('hidden')] }; },
    'GET /jf/Items/m1/Ancestors': () => { ancestors++; return []; },
  });
  const store = vela();
  const card = () => store.getState().home.value!.rows[0]!.items[0]!;
  try {
    await store.home.load();
    expect(card().libraryId).toBeUndefined();
    views.resolve();
    await until(() => card().libraryId === 'hidden');
    expect(ancestors).toBe(0);
  } finally { views.resolve(); }
});

test('while a library is hidden, a title whose lookup failed stays off Home and is looked up again at the next Home read', async () => {
  let ancestors = 0;
  const seen = signedInRoutes({
    'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
    'GET /jf/Items/m1/Ancestors': () => ++ancestors === 1 ? new Response('down', { status: 500 }) : [view('shows')],
  });
  const store = await signedIn();
  // The viewer hid Movies.
  hide(store, 'movies');
  const shown = () => withoutHiddenLibraries(store.getState().home.value!.rows[0]!.items, homeHiddenLibraries(store.getState())).map(card => card.id);
  await store.home.load();
  expect(ancestors).toBe(1);
  expect(store.getState().home.value!.rows[0]!.items[0]!.libraryId).toBeUndefined();
  expect(shown()).toEqual([]);
  // The failure was not kept as an answer: the next read asks again and places it in a shown library.
  await store.home.load();
  await until(() => store.getState().home.value!.rows[0]!.items[0]!.libraryId === 'shows');
  expect(ancestors).toBe(2);
  expect(shown()).toEqual(['m1']);
  expect(seen.filter(({ url }) => url.pathname.endsWith('/Items/Resume'))).toHaveLength(2);
});

test('with nothing hidden, a title whose lookup failed shows on Home, and Home reads nothing more for it', async () => {
  const seen = routes({
    'GET /jf/Users/A/Views': { Items: [view('movies')] },
    'GET /jf/Items/m1/Ancestors': new Response('down', { status: 500 }),
  });
  const store = vela();
  await store.home.load();
  await new Promise(resolve => setTimeout(resolve, 20));
  const card = store.getState().home.value!.rows[0]!.items[0]!;
  expect(card.libraryId).toBeUndefined();
  expect(withoutHiddenLibraries([card], [])).toEqual([card]);
  expect(seen.filter(({ url }) => /Ancestors|Items\/Resume|\/Views/.test(url.pathname)).map(({ url }) => url.pathname.replace(/^\/jf/, ''))).toEqual(['/Users/A/Items/Resume', '/Users/A/Views', '/Items/m1/Ancestors']);
});

describe('Home with nothing hidden does not wait for the library lookups', () => {
  const films = { Items: [film, { ...film, Id: 'm2', Name: 'Other' }], TotalRecordCount: 2 };
  const shown = (store: ReturnType<typeof vela>) =>
    withoutHiddenLibraries(store.getState().home.value?.rows[0]?.items ?? [], homeHiddenLibraries(store.getState())).map(card => card.id);
  const libraries = (store: ReturnType<typeof vela>) => store.getState().home.value?.rows[0]?.items.map(card => card.libraryId) ?? [undefined];
  const rejections: unknown[] = [];
  const rejected = (reason: unknown) => { rejections.push(reason); };
  beforeEach(() => { rejections.length = 0; process.on('unhandledRejection', rejected); });
  afterEach(() => { process.off('unhandledRejection', rejected); });

  test('Home opens before any Ancestors reply, and the libraries found later reach it', async () => {
    const held = Promise.withResolvers<void>();
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': films,
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': async () => { await held.promise; return [view('movies')]; },
      'GET /jf/Items/m2/Ancestors': async () => { await held.promise; return [view('shows')]; },
    });
    const store = await signedIn();
    try {
      await opensAtOnce(store);
      expect(store.getState().home.load).toBe('ready');
      expect(libraries(store)).toEqual([undefined, undefined]);
      expect(shown(store)).toEqual(['m1', 'm2']);
      held.resolve();
      await until(() => libraries(store).every(Boolean));
      expect(libraries(store)).toEqual(['movies', 'shows']);
      expect(rejections).toEqual([]);
    } finally { held.resolve(); }
  });

  test('a library hidden after Home opened, while its lookups still run, shows none of its titles', async () => {
    const held = Promise.withResolvers<void>();
    let asked = 0;
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': films,
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': async () => { asked++; await held.promise; return [view('movies')]; },
      'GET /jf/Items/m2/Ancestors': async () => { asked++; await held.promise; return [view('shows')]; },
    });
    const store = await signedIn();
    try {
      await opensAtOnce(store);
      expect(shown(store)).toEqual(['m1', 'm2']);
      // The viewer hides Movies at once: titles not yet placed are left out until they are.
      hide(store, 'movies');
      expect(shown(store)).toEqual([]);
      held.resolve();
      await until(() => libraries(store).every(Boolean));
      expect(shown(store)).toEqual(['m2']);
      // Placed by the one waiting Home read the hide starts (see 'the first library hidden…').
      expect(asked).toBeGreaterThanOrEqual(2);
      expect(rejections).toEqual([]);
    } finally { held.resolve(); }
  });

  test('with a library hidden at load, Home waits for the lookups as before', async () => {
    const held = Promise.withResolvers<void>();
    let asked = false;
    signedInRoutes({
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': async () => { asked = true; await held.promise; return [view('shows')]; },
    });
    const store = await signedIn();
    hide(store, 'movies');
    let opened = false;
    const load = store.home.load().then(() => { opened = true; });
    try {
      await until(() => asked);
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(opened).toBe(false);
      held.resolve();
      await load;
      expect(libraries(store)).toEqual(['shows']);
      expect(shown(store)).toEqual(['m1']);
    } finally { held.resolve(); }
  });

  test('a lookup that fails in the background is no Home error and is asked again at the next Home read', async () => {
    let ancestors = 0;
    signedInRoutes({
      'GET /jf/Users/A/Views': { Items: [view('movies')] },
      'GET /jf/Items/m1/Ancestors': () => ++ancestors === 1 ? new Response('down', { status: 500 }) : [view('movies')],
    });
    const store = await signedIn();
    await store.home.load();
    await until(() => ancestors === 1);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(store.getState().home.load).toBe('ready');
    expect(store.getState().home.failure).toBeUndefined();
    expect(libraries(store)).toEqual([undefined]);
    await store.home.load();
    await until(() => libraries(store)[0] === 'movies');
    expect(ancestors).toBe(2);
    expect(rejections).toEqual([]);
  });
});

describe('the first library hidden after Home opened with none hidden', () => {
  type Store = Awaited<ReturnType<typeof signedIn>>;
  /** Every title Home shows while a library is hidden, on every change of the store from now on. */
  const watch = (store: Store) => {
    const shown: string[][] = [];
    const record = () => {
      const state = store.getState();
      const value = state.home.value;
      const hidden = homeHiddenLibraries(state);
      if (!value || !hidden?.length) return;
      shown.push([...withoutHiddenLibraries(value.hero, hidden), ...value.rows.flatMap(row => withoutHiddenLibraries(row.items, hidden))].map(card => card.id));
    };
    record();
    const stop = store.subscribe(record);
    return { shown, stop, ever: () => [...new Set(shown.flat())] };
  };
  const shownNow = (store: Store) => {
    const state = store.getState();
    const hidden = homeHiddenLibraries(state);
    return (state.home.value?.rows ?? []).flatMap(row => withoutHiddenLibraries(row.items, hidden).map(card => card.id));
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const reads = (seen: Seen[], path: string) => seen.filter(({ url }) => url.pathname === path).length;
  const films = { Items: [film, { ...film, Id: 'm2', Name: 'Other' }], TotalRecordCount: 2 };

  for (const late of ['before', 'after'] as const) {
    test(`one waiting read replaces what was named before, and a lookup from before it answering ${late} it lands changes nothing`, async () => {
      const old = Promise.withResolvers<void>();
      const views = Promise.withResolvers<void>();
      let ancestors = 0, viewReads = 0;
      const seen = signedInRoutes({
        'GET /jf/Users/A/Items/Resume': films,
        // The waiting read's views answer when the test says.
        'GET /jf/Users/A/Views': async () => { if (++viewReads > 1) await views.promise; return { Items: [view('movies'), view('shows')] }; },
        // The lookups started before the hide answer late, and wrongly; those after it, rightly.
        'GET /jf/Items/m1/Ancestors': async () => { if (++ancestors <= 2) { await old.promise; return [view('shows')]; } return [view('movies')]; },
        'GET /jf/Items/m2/Ancestors': async () => { if (++ancestors <= 2) { await old.promise; return [view('shows')]; } return [view('shows')]; },
      });
      const store = await signedIn();
      try {
        await store.home.load();
        await until(() => ancestors === 2);
        expect(shownNow(store)).toEqual(['m1', 'm2']);
        const home = watch(store);
        store.libraryOrders.setHidden('movies', true);
        if (late === 'before') { old.resolve(); await settle(); }
        views.resolve();
        await until(() => store.getState().home.load === 'ready' && reads(seen, '/jf/Users/A/Items/Resume') === 2 && shownNow(store).length === 1);
        if (late === 'after') { old.resolve(); await settle(); }
        await settle();
        home.stop();
        // m1 is in Movies: at no step did Home show it.
        expect(home.ever()).toEqual(['m2']);
        expect(shownNow(store)).toEqual(['m2']);
        expect(store.getState().home.value!.rows[0]!.items.map(card => `${card.id}@${card.libraryId}`)).toEqual(['m1@movies', 'm2@shows']);
        // One more Home read, and only one.
        expect(reads(seen, '/jf/Users/A/Items/Resume')).toBe(2);
      } finally { old.resolve(); views.resolve(); }
    });
  }

  test('an older lookup answering after a newer ParentId placed the title in the library just hidden does not show it', async () => {
    const old = Promise.withResolvers<void>();
    let parent: string | undefined;
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ...(parent ? { ParentId: parent } : {}) }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B')] },
      'GET /jf/Items/m1/Ancestors': async () => { await old.promise; return [view('library-A')]; },
    });
    const store = await signedIn();
    try {
      await store.home.load();
      await until(() => reads(seen, '/jf/Items/m1/Ancestors') === 1);
      // The server moves the film to B; the viewer hides B.
      parent = 'library-B';
      const home = watch(store);
      store.libraryOrders.setHidden('library-B', true);
      await until(() => store.getState().home.load === 'ready' && reads(seen, '/jf/Users/A/Items/Resume') === 2);
      expect(store.getState().home.value!.rows[0]!.items[0]!.libraryId).toBe('library-B');
      old.resolve();
      await settle();
      home.stop();
      expect(home.ever()).toEqual([]);
      expect(store.getState().home.value!.rows[0]!.items[0]!.libraryId).toBe('library-B');
    } finally { old.resolve(); }
  });

  test('a See all read started meanwhile does not take a library named before the hide', async () => {
    let views = ['library-A'];
    let parent = 'library-A';
    let held: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ParentId: parent }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': async () => { await held?.promise; return { Items: views.map(view) }; },
      'GET /jf/Items/m1/Ancestors': [],
    });
    const store = await signedIn();
    await store.home.load();
    await until(() => store.getState().home.value!.rows[0]!.items[0]!.libraryId === 'library-A');
    // The server replaces A with B, its views answer late; a Home read without waiting starts.
    views = ['library-B'];
    parent = 'library-B';
    held = Promise.withResolvers<void>();
    try {
      void store.home.load();
      store.libraryOrders.setHidden('library-B', true);
      await store.rows.load('resume');
      const hidden = homeHiddenLibraries(store.getState());
      expect(withoutHiddenLibraries(store.getState().rows.resume!.value!.items, hidden)).toEqual([]);
      expect(shownNow(store)).toEqual([]);
      held.resolve();
      await until(() => store.getState().home.load === 'ready' && store.getState().home.value!.rows[0]!.items[0]!.libraryId === 'library-B');
      expect(shownNow(store)).toEqual([]);
    } finally { held.resolve(); }
  });

  test('hiding a second library reads nothing again; showing every library again goes back to not waiting', async () => {
    const held = Promise.withResolvers<void>();
    let heldOn = '';
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: heldOn ? [film, { ...film, Id: 'm3', Name: 'New' }] : [film], TotalRecordCount: heldOn ? 2 : 1 }),
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows'), view('music')] },
      'GET /jf/Items/m1/Ancestors': [view('movies')],
      'GET /jf/Items/m3/Ancestors': async () => { await held.promise; return [view('shows')]; },
    });
    const store = await signedIn();
    try {
      await store.home.load();
      store.libraryOrders.setHidden('shows', true);
      await until(() => store.getState().home.load === 'ready' && reads(seen, '/jf/Users/A/Items/Resume') === 2);
      await settle();
      const views = reads(seen, '/jf/Users/A/Views');
      store.libraryOrders.setHidden('music', true);
      await settle();
      expect(reads(seen, '/jf/Users/A/Items/Resume')).toBe(2);
      expect(reads(seen, '/jf/Users/A/Views')).toBe(views);
      store.libraryOrders.setHidden('shows', false);
      store.libraryOrders.setHidden('music', false);
      await settle();
      expect(reads(seen, '/jf/Users/A/Items/Resume')).toBe(2);
      // Nothing hidden again: Home opens before m3's lookup answers.
      heldOn = 'm3';
      await opensAtOnce(store);
      expect(shownNow(store)).toEqual(['m1', 'm3']);
    } finally { held.resolve(); }
  });

  test('a hidden library stored before Home is read makes one plain waiting read', async () => {
    const seen = signedInRoutes({
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': [view('shows')],
    });
    const store = await signedIn();
    hide(store, 'movies');
    await store.home.load();
    expect(store.getState().home.value!.rows[0]!.items[0]!.libraryId).toBe('shows');
    await settle();
    expect(reads(seen, '/jf/Users/A/Items/Resume')).toBe(1);
    expect(reads(seen, '/jf/Items/m1/Ancestors')).toBe(1);
  });

  test('signing out while the waiting read runs leaves nothing of it', async () => {
    const views = Promise.withResolvers<void>();
    let viewReads = 0;
    signedInRoutes({
      'GET /jf/Users/A/Views': async () => { if (++viewReads > 1) await views.promise; return { Items: [view('movies'), view('shows')] }; },
      'GET /jf/Items/m1/Ancestors': [view('shows')],
    });
    const store = await signedIn();
    try {
      await store.home.load();
      store.libraryOrders.setHidden('movies', true);
      await until(() => viewReads === 2);
      await store.auth.signOut();
      await until(() => store.getState().auth.phase === 'signed-out');
      views.resolve();
      await settle();
      expect(store.getState().home.value).toBeUndefined();
      expect(store.getState().home.load).not.toBe('failed');
    } finally { views.resolve(); }
  });
});

describe('with a library already hidden, reads are as they were (PRIOR)', () => {
  const server = '00000000-0000-4000-8000-000000000001';
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const labels = (store: Awaited<ReturnType<typeof signedIn>>) => store.getState().home.value!.rows[0]!.items.map(card => `${card.id}@${card.libraryId}`);

  test('a film the server moved to a second library hidden, whose views then fail, keeps the library named before', async () => {
    let parent = 'library-A';
    let failing = false;
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ParentId: parent }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': () => failing ? new Response('busy', { status: 503 }) : { Items: [view('library-A'), view('library-B'), view('library-C')] },
      'GET /jf/Items/m1/Ancestors': [],
    });
    const store = await signedIn();
    store.libraryOrders.load({ [libraryOrderKey(server, 'A')]: { order: [], hidden: ['library-C'] } });
    await store.home.load();
    expect(labels(store)).toEqual(['m1@library-A']);
    parent = 'library-B';
    failing = true;
    store.libraryOrders.setHidden('library-B', true);
    await store.home.load();
    await settle();
    expect(labels(store)).toEqual(['m1@library-A']);
  });

  test('views slower than the wait leave Home with the libraries named before', async () => {
    let held: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    signedInRoutes({
      'GET /jf/Users/A/Views': async () => { await held?.promise; return { Items: [view('library-A'), view('library-B')] }; },
      'GET /jf/Items/m1/Ancestors': [view('library-A')],
    });
    const store = await signedIn();
    store.libraryOrders.load({ [libraryOrderKey(server, 'A')]: { order: [], hidden: ['library-B'] } });
    await store.home.load();
    expect(labels(store)).toEqual(['m1@library-A']);
    held = Promise.withResolvers<void>();
    try {
      await store.home.load();
      expect(labels(store)).toEqual(['m1@library-A']);
    } finally { held.resolve(); }
  });
});

describe('what Home held when the first library is hidden', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const reads = (seen: Seen[], path: string) => seen.filter(({ url }) => url.pathname === path).length;
  const shownIn = (store: Awaited<ReturnType<typeof signedIn>>, id: string) =>
    withoutHiddenLibraries(store.getState().rows[id]?.value?.items ?? [], homeHiddenLibraries(store.getState())).length;

  test('a See all page longer than Home is dropped and reads again in full', async () => {
    const titles = Array.from({ length: 22 }, (_, i) => ({ ...film, Id: `m${i}`, Name: `Film ${i}`, ParentId: 'shows' }));
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': ({ url }: Seen) => {
        const start = Number(url.searchParams.get('StartIndex') ?? 0), limit = Number(url.searchParams.get('Limit') ?? 100);
        return { Items: titles.slice(start, start + limit), TotalRecordCount: titles.length };
      },
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
    });
    const store = await signedIn();
    await store.home.load();
    await store.rows.load('resume');
    expect(shownIn(store, 'resume')).toBe(22);
    store.libraryOrders.setHidden('movies', true);
    await until(() => store.getState().home.load === 'ready' && reads(seen, '/jf/Users/A/Items/Resume') === 3);
    await settle();
    // Not kept with what it was read with: the page reads again when it is opened (or at once, open).
    expect(store.getState().rows.resume).toBeUndefined();
    await store.rows.load('resume');
    expect(shownIn(store, 'resume')).toBe(22);
  });

  test('a waiting read that fails leaves Home failed, with Try again, not empty', async () => {
    let refuse = false;
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => refuse ? new Response('no', { status: 400 }) : { Items: [film], TotalRecordCount: 1 },
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': [view('shows')],
    });
    const store = await signedIn();
    await store.home.load();
    refuse = true;
    store.libraryOrders.setHidden('movies', true);
    await until(() => store.getState().home.load === 'failed');
    expect(store.getState().home.value).toBeUndefined();
    refuse = false;
    await store.home.retry();
    expect(store.getState().home.load).toBe('ready');
    expect(withoutHiddenLibraries(store.getState().home.value!.rows[0]!.items, ['movies']).map(card => card.id)).toEqual(['m1']);
  });

  test('a stalled Home read does not hold up the waiting one, and signing out meanwhile leaves Home unread, not failed', async () => {
    const stalled = Promise.withResolvers<void>();
    let stall = false;
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': async () => { if (stall) await stalled.promise; return { Items: [film], TotalRecordCount: 1 }; },
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': [view('shows')],
    });
    const store = await signedIn();
    try {
      await store.home.load();
      stall = true;
      void store.home.load();
      await until(() => reads(seen, '/jf/Users/A/Items/Resume') >= 2);
      const before = reads(seen, '/jf/Users/A/Items/Resume');
      store.libraryOrders.setHidden('movies', true);
      await until(() => reads(seen, '/jf/Users/A/Items/Resume') > before);
      await store.auth.signOut();
      await until(() => store.getState().auth.phase === 'signed-out');
      stalled.resolve();
      await settle();
      expect(store.getState().home.load).not.toBe('failed');
      expect(store.getState().home.value).toBeUndefined();
    } finally { stalled.resolve(); }
  });
});

describe('pages held or being read when the first library is hidden', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const reads = (seen: Seen[], path: string) => seen.filter(({ url }) => url.pathname === path).length;

  test('a See all page reading its next page when a library the film moved to is hidden never shows it', async () => {
    const stalled = Promise.withResolvers<void>();
    let parent = 'library-A';
    const titles = () => [{ ...film, ParentId: parent }, ...Array.from({ length: 70 }, (_, i) => ({ ...film, Id: `c${i}`, Name: `C ${i}`, ParentId: 'library-C' }))];
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': async ({ url }: Seen) => {
        const start = Number(url.searchParams.get('StartIndex') ?? 0), limit = Number(url.searchParams.get('Limit') ?? 100);
        if (start > 0) await stalled.promise;
        const all = titles();
        return { Items: all.slice(start, start + limit), TotalRecordCount: all.length };
      },
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const store = await signedIn();
    try {
      await store.home.load();
      await store.rows.load('resume');
      const more = store.rows.load('resume', true);
      // Everything Home or the page shows while a library is hidden, at every change.
      const leaks: string[] = [];
      const stop = store.subscribe(() => {
        const state = store.getState();
        const hidden = homeHiddenLibraries(state);
        if (!hidden?.length) return;
        const cards = [...(state.home.value?.rows.flatMap(row => row.items) ?? []), ...(state.rows.resume?.value?.items ?? [])];
        if (withoutHiddenLibraries(cards, hidden).some(card => card.id === 'm1')) leaks.push(state.rows.resume?.load ?? 'none');
      });
      parent = 'library-B';
      store.libraryOrders.setHidden('library-B', true);
      expect(store.getState().rows.resume?.value).toBeUndefined();
      stalled.resolve();
      await more;
      await until(() => store.getState().home.load === 'ready' && store.getState().rows.resume?.load === 'ready');
      await settle();
      stop();
      expect(leaks).toEqual([]);
      expect(store.getState().rows.resume!.value!.items.find(card => card.id === 'm1')?.libraryId).toBe('library-B');
    } finally { stalled.resolve(); }
  });

  test('a page a library opened, not Home, is kept and still reads', async () => {
    signedInRoutes({
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': [view('shows')],
    });
    const store = await signedIn();
    await store.home.load();
    const shelf = { ...store.getState().home.value!.rows[0]!, id: 'library:shows:played', name: 'Watched' };
    store.rows.seed(shelf);
    store.libraryOrders.setHidden('movies', true);
    await until(() => store.getState().home.load === 'ready');
    expect(store.getState().rows['library:shows:played']?.load).toBe('ready');
    expect(store.getState().rows['library:shows:played']?.error ?? '').toBe('');
  });

  test('signing out while a See all read runs, with a library hidden from the start, reads nothing more', async () => {
    const held = Promise.withResolvers<void>();
    let hold = false;
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': async () => { if (hold) { await held.promise; return new Response('busy', { status: 400 }); } return { Items: [film], TotalRecordCount: 1 }; },
      'GET /jf/Users/A/Views': { Items: [view('movies'), view('shows')] },
      'GET /jf/Items/m1/Ancestors': [view('shows')],
    });
    const store = await signedIn();
    try {
      hide(store, 'movies');
      await store.home.load();
      hold = true;
      const page = store.rows.load('resume');
      await until(() => reads(seen, '/jf/Users/A/Items/Resume') === 2);
      await store.auth.signOut();
      await until(() => store.getState().auth.phase === 'signed-out');
      held.resolve();
      await page;
      await settle();
      expect(reads(seen, '/jf/Users/A/Items/Resume')).toBe(2);
      expect(store.getState().rows.resume).toBeUndefined();
    } finally { held.resolve(); }
  });
});

describe('a title the server moved to another library', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const labels = (store: Awaited<ReturnType<typeof signedIn>>) => store.getState().home.value!.rows[0]!.items.map(card => `${card.id}@${card.libraryId}`);
  const shownNow = (store: Awaited<ReturnType<typeof signedIn>>) => {
    const state = store.getState();
    const hidden = homeHiddenLibraries(state);
    return (state.home.value?.rows ?? []).flatMap(row => withoutHiddenLibraries(row.items, hidden).map(card => card.id));
  };

  test('a waiting read takes the ParentId it was sent over the library named before', async () => {
    let parent = 'library-A';
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ParentId: parent }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const store = await signedIn();
    hide(store, 'library-C');
    await store.home.load();
    expect(labels(store)).toEqual(['m1@library-A']);
    parent = 'library-B';
    await store.home.load();
    expect(labels(store)).toEqual(['m1@library-B']);
    store.libraryOrders.setHidden('library-B', true);
    await settle();
    expect(shownNow(store)).toEqual([]);
  });

  test('a read that does not wait keeps the ParentId it was sent, and a hide after it never shows the title', async () => {
    let parent = 'library-A';
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ParentId: parent }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B')] },
    });
    const store = await signedIn();
    await store.home.load();
    await until(() => labels(store)[0] === 'm1@library-A');
    parent = 'library-B';
    await store.home.load();
    await settle();
    // What the read learned is what the next read, a See all page here, names.
    await store.rows.load('resume');
    expect(store.getState().rows.resume?.value?.items.map(card => `${card.id}@${card.libraryId}`)).toEqual(['m1@library-B']);
    const leaks: string[] = [];
    const stop = store.subscribe(() => {
      const state = store.getState();
      const hidden = homeHiddenLibraries(state);
      if (hidden?.length && withoutHiddenLibraries(state.home.value?.rows.flatMap(row => row.items) ?? [], hidden).length) leaks.push('m1');
    });
    store.libraryOrders.setHidden('library-B', true);
    await until(() => store.getState().home.load === 'ready');
    await settle();
    stop();
    expect(leaks).toEqual([]);
    expect(labels(store)).toEqual(['m1@library-B']);
  });

  test('an Ancestors answer before the ParentId gives way to it', async () => {
    let parent: string | undefined;
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ...(parent ? { ParentId: parent } : {}) }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
      'GET /jf/Items/m1/Ancestors': [view('library-A')],
    });
    const store = await signedIn();
    hide(store, 'library-C');
    await store.home.load();
    expect(labels(store)).toEqual(['m1@library-A']);
    parent = 'library-B';
    await store.home.load();
    expect(labels(store)).toEqual(['m1@library-B']);
  });

  test('an Ancestors answer after the ParentId confirmed it changes nothing', async () => {
    const old = Promise.withResolvers<void>();
    let parent: string | undefined;
    signedInRoutes({
      'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ...(parent ? { ParentId: parent } : {}) }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
      'GET /jf/Items/m1/Ancestors': async () => { await old.promise; return [view('library-A')]; },
    });
    const store = await signedIn();
    try {
      hide(store, 'library-C');
      await store.home.load();
      parent = 'library-B';
      await store.home.load();
      expect(labels(store)).toEqual(['m1@library-B']);
      old.resolve();
      await settle();
      parent = undefined;
      await store.home.load();
      expect(labels(store)).toEqual(['m1@library-B']);
    } finally { old.resolve(); }
  });
});

describe('Home pages held when the first library is hidden', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const reads = (seen: Seen[], path: string) => seen.filter(({ url }) => url.pathname === path).length;
  const leaksOf = (store: Awaited<ReturnType<typeof signedIn>>, id: string) => {
    const leaks: string[] = [];
    const record = () => {
      const state = store.getState();
      const hidden = homeHiddenLibraries(state);
      if (hidden?.length && withoutHiddenLibraries(state.rows[id]?.value?.items ?? [], hidden).some(card => card.id === 'm1')) leaks.push(state.rows[id]?.load ?? 'none');
    };
    return { leaks, stop: store.subscribe(record) };
  };

  test('a See all page whose shelf a refresh took off Home is dropped; a library page is kept', async () => {
    let parent = 'library-A';
    let sections: Record<string, string> = { homesection0: 'resume', homesection1: 'nextup' };
    signedInRoutes({
      'GET /jf/DisplayPreferences/usersettings': () => ({ CustomPrefs: sections }),
      'GET /jf/Users/A/Items/Resume': { Items: [{ ...film, Id: 'm2', ParentId: 'library-C' }], TotalRecordCount: 1 },
      'GET /jf/Shows/NextUp': () => ({ Items: [{ ...film, ParentId: parent }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const store = await signedIn();
    await store.home.load();
    await store.rows.load('nextup');
    await until(() => store.getState().rows.nextup?.value?.items[0]?.libraryId === 'library-A');
    const shelf = { ...store.getState().home.value!.rows[0]!, id: 'library:library-C:played', name: 'Watched' };
    store.rows.seed(shelf);
    sections = { homesection0: 'resume' };
    await store.home.load();
    expect(store.getState().home.value!.rows.map(row => row.id)).toEqual(['resume']);
    parent = 'library-B';
    const page = leaksOf(store, 'nextup');
    store.libraryOrders.setHidden('library-B', true);
    await until(() => store.getState().home.load === 'ready');
    await settle();
    page.stop();
    expect(page.leaks).toEqual([]);
    expect(store.getState().rows.nextup).toBeUndefined();
    expect(store.getState().rows['library:library-C:played']?.value?.items.map(card => card.id)).toEqual(['m2']);
  });

  test('a See all page read before Home is dropped when the first library is hidden while Home is first read', async () => {
    const held = Promise.withResolvers<void>();
    let parent = 'library-A';
    let hold = false;
    const seen = signedInRoutes({
      'GET /jf/DisplayPreferences/usersettings': { CustomPrefs: { homesection0: 'resume', homesection1: 'nextup' } },
      'GET /jf/Users/A/Items/Resume': async () => { if (hold) await held.promise; return { Items: [{ ...film, Id: 'm2', ParentId: 'library-C' }], TotalRecordCount: 1 }; },
      'GET /jf/Shows/NextUp': () => ({ Items: [{ ...film, ParentId: parent }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const store = await signedIn();
    try {
      await store.rows.load('nextup');
      await settle();
      await store.rows.load('nextup');
      expect(store.getState().rows.nextup?.value?.items[0]?.libraryId).toBe('library-A');
      hold = true;
      void store.home.load();
      await until(() => reads(seen, '/jf/Users/A/Items/Resume') === 1);
      expect(store.getState().home.value).toBeUndefined();
      parent = 'library-B';
      const page = leaksOf(store, 'nextup');
      store.libraryOrders.setHidden('library-B', true);
      hold = false;
      held.resolve();
      await until(() => store.getState().home.load === 'ready');
      await settle();
      page.stop();
      expect(page.leaks).toEqual([]);
      expect(store.getState().rows.nextup).toBeUndefined();
    } finally { held.resolve(); }
  });
});

describe('paging a Home shelf when the first library is hidden', () => {
  test('the page being read is the last one asked for that cursor', async () => {
    const held = Promise.withResolvers<void>();
    const titles = Array.from({ length: 45 }, (_, i) => ({ ...film, Id: `c${i}`, Name: `C ${i}`, ParentId: 'library-C' }));
    let holding = true;
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': async ({ url }: Seen) => {
        const start = Number(url.searchParams.get('StartIndex') ?? 0), limit = Number(url.searchParams.get('Limit') ?? 100);
        if (start > 0 && holding) { holding = false; await held.promise; }
        return { Items: titles.slice(start, start + limit), TotalRecordCount: titles.length };
      },
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const at = (cursor: string) => seen.filter(({ url }) => url.pathname === '/jf/Users/A/Items/Resume' && url.searchParams.get('StartIndex') === cursor).length;
    const store = await signedIn();
    try {
      await store.home.load();
      expect(store.getState().home.value!.rows[0]!.nextCursor).toBe('20');
      const paging = store.home.rowItems('resume');
      await until(() => at('20') === 1);
      store.libraryOrders.setHidden('library-B', true);
      await until(() => store.getState().home.load === 'ready' && store.getState().home.value?.rows[0]?.nextCursor === '20');
      held.resolve();
      await paging;
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(at('20')).toBe(1);
    } finally { held.resolve(); }
  });

  test('the page read before the hide, landing while the same page is read again, leaves that read loading', async () => {
    const original = Promise.withResolvers<void>();
    const replacement = Promise.withResolvers<void>();
    const titles = Array.from({ length: 45 }, (_, i) => ({ ...film, Id: `c${i}`, Name: `C ${i}`, ParentId: 'library-C' }));
    let pages = 0;
    const seen = signedInRoutes({
      'GET /jf/Users/A/Items/Resume': async ({ url }: Seen) => {
        const start = Number(url.searchParams.get('StartIndex') ?? 0), limit = Number(url.searchParams.get('Limit') ?? 100);
        if (start > 0) await (++pages === 1 ? original : replacement).promise;
        return { Items: titles.slice(start, start + limit), TotalRecordCount: titles.length };
      },
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const at = (cursor: string) => seen.filter(({ url }) => url.pathname === '/jf/Users/A/Items/Resume' && url.searchParams.get('StartIndex') === cursor).length;
    const store = await signedIn();
    try {
      await store.home.load();
      expect(store.getState().home.value!.rows[0]!.nextCursor).toBe('20');
      // 1. Paging starts; its page at cursor 20 is held.
      const paging = store.home.rowItems('resume');
      await until(() => at('20') === 1);
      // 2. The first library is hidden, Home reads again, and the shelf pages from 20 again, held too.
      store.libraryOrders.setHidden('library-A', true);
      await until(() => store.getState().home.load === 'ready' && store.getState().home.value?.rows[0]?.nextCursor === '20');
      const again = store.home.rowItems('resume');
      await until(() => at('20') === 2);
      // 3. Only the page from before the hide lands.
      original.resolve();
      await paging;
      await new Promise(resolve => setTimeout(resolve, 20));
      const remainedLoading = store.getState().home.rowsLoading.includes('resume');
      // 4. Paging again asks nothing while the read after the hide is under way.
      const third = store.home.rowItems('resume');
      await new Promise(resolve => setTimeout(resolve, 20));
      expect({ remainedLoading, cursor20: at('20') }).toEqual({ remainedLoading: true, cursor20: 2 });
      replacement.resolve();
      await Promise.all([again, third]);
      expect(store.getState().home.rowsLoading).toEqual([]);
    } finally { original.resolve(); replacement.resolve(); }
  });
});

describe('pages opened from Home whose ids name a library', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const labels = (store: Awaited<ReturnType<typeof signedIn>>) => store.getState().home.value!.rows[0]!.items.map(card => `${card.id}@${card.libraryId}`);
  const pageLeaks = (store: Awaited<ReturnType<typeof signedIn>>, id: string) => {
    const leaks: string[] = [];
    const stop = store.subscribe(() => {
      const state = store.getState();
      const hidden = homeHiddenLibraries(state);
      if (hidden?.length && withoutHiddenLibraries(state.rows[id]?.value?.items ?? [], hidden).some(card => card.id === 'm1')) leaks.push(state.rows[id]?.load ?? 'none');
    });
    return { leaks, stop };
  };

  test('a Recently Added page opened from Home is dropped at the first hide, though its id names a library', async () => {
    let parent = 'library-A';
    let sections: Record<string, string> = { homesection0: 'latestmedia', homesection1: 'resume' };
    signedInRoutes({
      'GET /jf/Users/Me': { Id: 'A', Name: 'A', Configuration: { LatestItemsExcludes: ['library-C'] } },
      'GET /jf/DisplayPreferences/usersettings': () => ({ CustomPrefs: sections }),
      'GET /jf/Users/A/Items': ({ url }: Seen) => ({ Items: url.searchParams.get('ParentId') === parent ? [{ ...film, ParentId: parent }] : [], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Items/Resume': { Items: [{ ...film, Id: 'm2', ParentId: 'library-C' }], TotalRecordCount: 1 },
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B'), view('library-C')] },
    });
    const store = await signedIn();
    await store.home.load();
    const shelf = store.getState().home.value!.rows.find(row => row.id === 'library:library-A:latest')!;
    expect(shelf.items.map(card => `${card.id}@${card.libraryId}`)).toEqual(['m1@library-A']);
    // Opened from Home.
    (store.rows.seed as (row: unknown, fromHome?: boolean) => void)(shelf, true);
    sections = { homesection0: 'resume' };
    await store.home.load();
    expect(store.getState().home.value!.rows.map(row => row.id)).toEqual(['resume']);
    parent = 'library-B';
    const page = pageLeaks(store, 'library:library-A:latest');
    store.libraryOrders.setHidden('library-B', true);
    await until(() => store.getState().home.load === 'ready');
    await settle();
    page.stop();
    expect(page.leaks).toEqual([]);
    expect(store.getState().rows['library:library-A:latest']).toBeUndefined();
  });

  test('a See all page loaded from Home by its address is dropped at the first hide, and one a library opened is kept', async () => {
    signedInRoutes({
      'GET /jf/Users/A/Items': ({ url }: Seen) => ({ Items: [{ ...film, Id: `in-${url.searchParams.get('ParentId')}`, ParentId: url.searchParams.get('ParentId') }], TotalRecordCount: 1 }),
      'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B')] },
      'GET /jf/Items/m1/Ancestors': [view('library-A')],
    });
    const store = await signedIn();
    await store.home.load();
    await (store.rows.load as (id: string, more?: boolean, fromHome?: boolean) => Promise<void>)('library:library-A:latest', false, true);
    await store.rows.load('library:library-B:latest');
    store.libraryOrders.setHidden('library-B', true);
    await until(() => store.getState().home.load === 'ready');
    await settle();
    expect(store.getState().rows['library:library-A:latest']).toBeUndefined();
    expect(store.getState().rows['library:library-B:latest']?.value?.items.map(card => card.id)).toEqual(['in-library-B']);
  });
});

describe('a title the server moved to a hidden library, read again by Home', () => {
  type Store = Awaited<ReturnType<typeof signedIn>>;
  const onHome = (store: Store) => {
    const state = store.getState();
    const hidden = homeHiddenLibraries(state);
    const value = state.home.value!;
    return {
      heroes: withoutHiddenLibraries(value.hero, hidden).map(card => card.id),
      shelves: value.rows.flatMap(row => withoutHiddenLibraries(row.items, hidden)).map(card => card.id),
    };
  };
  const routes = (parent: () => string) => signedInRoutes({
    'GET /jf/Users/A/Items/Resume': () => ({ Items: [{ ...film, ParentId: parent(), BackdropImageTags: ['b'], UserData: { PlaybackPositionTicks: 600_000_000 } }], TotalRecordCount: 1 }),
    'GET /jf/Users/A/Views': { Items: [view('library-A'), view('library-B')] },
  });

  for (const read of ['load', 'refresh'] as const) {
    test(`a Home ${read} sent its new ParentId leaves it out of the shelves and the heroes`, async () => {
      let parent = 'library-A';
      routes(() => parent);
      const store = await signedIn();
      hide(store, 'library-B');
      await store.home.load();
      expect(onHome(store)).toEqual({ heroes: ['m1'], shelves: ['m1'] });
      parent = 'library-B';
      if (read === 'load') await store.home.load(); else await store.home.refresh('mutation');
      expect(onHome(store)).toEqual({ heroes: [], shelves: [] });
      expect(store.getState().home.value!.hero.map(card => card.libraryId)).toEqual(['library-B']);
    });
  }
});
