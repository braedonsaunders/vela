// The Ether adapter's plugin-screen routes against a routed fetch: paths, query shapes, the
// renderer header, the idempotency key, a stale document's 301 and the stream's topics.
import { afterEach, expect, test } from 'bun:test';
import { EtherAdapter } from '../src/adapter/ether';
import { EtherTransport } from '../src/adapter/ether/transport';
import { FakeCredentials, restoreFetch, routeFetch } from './helpers';

afterEach(restoreFetch);
const ORIGIN = 'https://ether.example';
const adapter = () => new EtherAdapter(ORIGIN, new FakeCredentials(), '', undefined, 19);
const DOC = { schema: 1, kind: 'screen', renderer: 19, screen: 'sports', page: 'index', version: '2', title: 'Sports', presentation: 'section', sources: {}, tree: { type: 'box' } };

test('a document is read with the renderer header and cached by ETag; redirects and hrefs outside the server are refused', async () => {
  const seen = routeFetch({
    'GET /vela/v0/screens/sports/pages/index/document': (request: { headers: Headers }) => request.headers.get('if-none-match') === '"new"'
      ? new Response(null, { status: 304, headers: { ETag: '"new"' } })
      : Response.json(DOC, { headers: { ETag: '"new"', 'Cache-Control': 'private, no-cache' } }),
    'GET /vela/v0/screens/x/pages/index/document': new Response(null, { status: 301, headers: { Location: '/vela/v0/screens/x/pages/index/document?v=2' } }),
  });
  const api = adapter();
  expect((await api.screenDocument('/vela/v0/screens/sports/pages/index/document?v=old&r=19&l=en')).screen).toBe('sports');
  expect((await api.screenDocument(`${ORIGIN}/vela/v0/screens/sports/pages/index/document?v=old&r=19&l=en`)).screen).toBe('sports');
  expect(seen[1]!.headers.get('if-none-match')).toBe('"new"');
  expect(seen.every(r => r.headers.get('x-vela-screen-renderer') === '19' && r.headers.get('authorization') === 'Bearer token-1')).toBe(true);
  // Ether never redirects a document; a redirect is not followed.
  await expect(api.screenDocument('/vela/v0/screens/x/pages/index/document?v=1')).rejects.toThrow();
  await expect(api.screenDocument('https://evil.example/vela/v0/screens/x/pages/index/document')).rejects.toThrow('this server');
  await expect(api.screenDocument('/elsewhere/document')).rejects.toThrow('this server');
});

test('data reads: sources, params and context as p.<name>, the time zone; surfaces at their own path', async () => {
  const data = { rev: 5, sources: { hero: { events: [] } }, records: {}, live: { topic: 'lt1.x' } };
  const seen = routeFetch({ 'GET /vela/v0/screens/sports/pages/index/data': data, 'GET /vela/v0/surfaces/sports.scorebug/data': data });
  const api = adapter();
  expect(await api.screenData({ kind: 'screen', id: 'sports', page: 'index' }, { sources: ['hero', 'standings'], params: { league: 'nfl', date: '2026-11-24' }, tz: 'America/Toronto' })).toEqual(data);
  await api.screenData({ kind: 'screen', id: 'sports', page: 'index' }, { params: {}, tz: 'UTC' });
  await api.screenData({ kind: 'surface', id: 'sports.scorebug' }, { params: {}, context: { event: 'event:a', 'alert.ref': 'event:b' }, tz: 'UTC' });
  expect(seen[0]!.url.searchParams.get('sources')).toBe('hero,standings');
  expect(seen[0]!.url.searchParams.get('p.league')).toBe('nfl');
  expect(seen[0]!.url.searchParams.get('p.date')).toBe('2026-11-24');
  expect(seen[0]!.url.searchParams.get('tz')).toBe('America/Toronto');
  expect(seen[1]!.url.search).toBe('?tz=UTC'); // every source that is not lazy
  expect(seen[2]!.url.pathname).toBe('/vela/v0/surfaces/sports.scorebug/data');
  expect(seen[2]!.url.searchParams.get('p.event')).toBe('event:a');
  expect(seen[2]!.url.searchParams.get('p.alert.ref')).toBe('event:b');
  expect(seen.every(r => r.headers.get('x-vela-screen-renderer') === '19')).toBe(true);
  // Ether localises documents and data to the display language.
  expect(seen.every(r => !!r.headers.get('x-vela-language'))).toBe(true);
});

test('screen data keeps its query on runtimes without URLSearchParams.size', async () => {
  const path = '/vela/v0/screens/games/pages/system/data';
  const seen = routeFetch({ ['GET ' + path]: { rev: 1, sources: {}, records: {} } });
  const descriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size')!;
  Reflect.deleteProperty(URLSearchParams.prototype, 'size');
  try {
    await adapter().screenData({ kind: 'screen', id: 'games', page: 'system' }, {
      sources: ['system'], params: { system: 'Game Boy' }, tz: 'UTC',
    });
  } finally {
    Object.defineProperty(URLSearchParams.prototype, 'size', descriptor);
  }
  expect(seen[0]?.url.search).toBe('?sources=system&p.system=Game+Boy&tz=UTC');
  expect(seen[0]?.headers.get('x-vela-screen-renderer')).toBe('19');
});

test('actions post {page, params, args} with an idempotency key; settings put {enabled}', async () => {
  const seen = routeFetch({
    'POST /vela/v0/screens/sports/actions/ether.favorite': { records: { 'entity:x': { rev: 2, value: { favourite: true } } }, refresh: ['yours'] },
    'POST /vela/v0/surfaces/sports.alert/actions/ether.reveal': new Response(null, { status: 204 }),
    'PUT /vela/v0/surfaces/sports.ticker/setting': new Response(null, { status: 204 }),
  });
  const api = adapter();
  const answer = await api.screenAction({ kind: 'screen', id: 'sports', page: 'index' }, 'ether.favorite', { page: 'index', params: { league: 'nfl' }, args: { ref: 'entity:x', on: 'true' } }, { idempotencyKey: 'k1' });
  expect(answer.refresh).toEqual(['yours']);
  expect(seen[0]!.body).toEqual({ page: 'index', params: { league: 'nfl' }, args: { ref: 'entity:x', on: 'true' }, idempotencyKey: 'k1' });
  expect(seen[0]!.headers.get('idempotency-key')).toBe('k1');
  expect(await api.screenAction({ kind: 'surface', id: 'sports.alert' }, 'ether.reveal', { page: '', params: {}, args: {}, context: { 'alert.ref': 'event:a' } }, { idempotencyKey: 'k2' })).toEqual({});
  await api.setSurfaceSetting('sports.ticker', false, { idempotencyKey: 'k3' });
  expect(seen[2]!.body).toEqual({ enabled: false });
  expect(seen[2]!.headers.get('idempotency-key')).toBe('k3');
  expect(seen.every(r => r.headers.get('x-vela-screen-renderer') === '19')).toBe(true);
});

test('the stream follows repeated topics since the lowest rev, with the time zone and alerts', async () => {
  const seen = routeFetch({ 'GET /vela/v0/live/stream': new Response('event: heartbeat\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }) });
  const events: string[] = [];
  await adapter().streamScreens({ topics: ['lt1.a', 'lt1.b'], since: 41, alerts: true }, event => { events.push(event.event); });
  expect(seen[0]!.url.searchParams.getAll('topic')).toEqual(['lt1.a', 'lt1.b']);
  expect(seen[0]!.url.searchParams.get('since')).toBe('41');
  // Only topic, since and alerts: Ether answers 400 to anything else (tz included; topics seal it).
  expect([...new Set(seen[0]!.url.searchParams.keys())].sort()).toEqual(['alerts', 'since', 'topic']);
  expect(seen[0]!.url.searchParams.get('alerts')).toBe('1');
  expect(seen[0]!.url.searchParams.has('events')).toBe(false);
  expect(seen[0]!.headers.get('x-vela-screen-renderer')).toBe('19');
  expect(events).toEqual(['heartbeat']);
});

test('bootstrap carries the renderer header', async () => {
  const seen = routeFetch({ 'GET /vela/v0/bootstrap': { viewer: { id: 'v', name: 'V' }, capabilities: { features: {} }, defaultSkinId: 'x', rows: [] } });
  await adapter().home(true);
  expect(seen[0]!.headers.get('x-vela-screen-renderer')).toBe('19');
  // A client that does not say its renderer gets no screens (Ether's hard cut), and sends no header.
  await new EtherAdapter(ORIGIN, new FakeCredentials(), '').home(true);
  expect(seen[1]!.headers.has('x-vela-screen-renderer')).toBe(false);
});

test('all library pages carry the renderer while clients without one send no header', async () => {
  const seen = routeFetch({ 'GET /vela/v0/libraries': { items: [], continuation: 'done' } });
  const api = new EtherAdapter(ORIGIN, new FakeCredentials(), '', undefined, 27);
  await api.libraries({ limit: 25 });
  await api.libraries({ limit: 25, cursor: 'next' });
  await new EtherAdapter(ORIGIN, new FakeCredentials(), '').libraries({});
  expect(seen.map(r => r.headers.get('x-vela-screen-renderer'))).toEqual(['27', '27', null]);
  expect(seen.map(r => r.url.searchParams.get('cursor'))).toEqual([null, 'next', null]);
});

test('an ETag from another renderer does not revalidate the current library projection', async () => {
  const seen = routeFetch({
    'GET /vela/v0/libraries': ({ headers }: { headers: Headers }) => Response.json({ items: [], continuation: 'done' },
      { headers: { ETag: `"${headers.get('x-vela-screen-renderer')}"` } }),
  });
  const transport = new EtherTransport(ORIGIN, new FakeCredentials(), '');
  for (const renderer of ['19', '27', '27']) {
    await transport.request('GET', '/libraries', undefined, { cacheable: true, headers: { 'X-Vela-Screen-Renderer': renderer } });
  }
  expect(seen.map(r => r.headers.get('if-none-match'))).toEqual([null, null, '"27"']);
});

test('while previewing, X-Vela-Screen-Preview rides on bootstrap and screen calls, and documents are not cached', async () => {
  let token: string | undefined = 'tok-9';
  const api = new EtherAdapter(ORIGIN, new FakeCredentials(), '', undefined, 19, () => token);
  const seen = routeFetch({
    'GET /vela/v0/bootstrap': { viewer: { id: 'v', name: 'V' }, capabilities: { features: {} }, defaultSkinId: 'x', rows: [] },
    'GET /vela/v0/screens/sports/pages/index/document': () => Response.json(DOC, { headers: { ETag: '"d"', 'Cache-Control': 'no-store' } }),
    'GET /vela/v0/screens/sports/pages/index/data': { rev: 1, sources: {}, records: {} },
  });
  await api.home(true);
  await api.screenDocument('/vela/v0/screens/sports/pages/index/document?v=1');
  await api.screenDocument('/vela/v0/screens/sports/pages/index/document?v=1');
  await api.screenData({ kind: 'screen', id: 'sports', page: 'index' }, { params: {}, tz: 'UTC' });
  expect(seen.map(r => r.headers.get('x-vela-screen-preview'))).toEqual(['tok-9', 'tok-9', 'tok-9', 'tok-9']);
  expect(seen[2]!.headers.has('if-none-match')).toBe(false);
  token = undefined;
  await api.screenData({ kind: 'screen', id: 'sports', page: 'index' }, { params: {}, tz: 'UTC' });
  expect(seen.at(-1)!.headers.has('x-vela-screen-preview')).toBe(false);
});

test('an expired preview token is not taken for an expired session (no token rotation)', async () => {
  const seen = routeFetch({
    'GET /vela/v0/screens/sports/pages/index/data': Response.json({ error: { class: 'auth', code: 'preview_expired', message: 'Preview expired', retry: { allowed: false } } }, { status: 401 }),
  });
  const api = new EtherAdapter(ORIGIN, new FakeCredentials(), '', undefined, 19, () => 'old');
  const failure = await api.screenData({ kind: 'screen', id: 'sports', page: 'index' }, { params: {}, tz: 'UTC' }).catch(error => error);
  expect(failure.detail.code).toBe('preview_expired');
  expect(seen.map(r => r.url.pathname)).toEqual(['/vela/v0/screens/sports/pages/index/data']);
});

test('rows lists (Home pages, a library\'s rows) say the renderer, since they may hold surface rows', async () => {
  const page = { items: [], continuation: 'exhausted' };
  const seen = routeFetch({ 'GET /vela/v0/rows': page, 'GET /vela/v0/libraries/music/rows': page, 'GET /vela/v0/libraries': { items: [{ id: 'music', name: 'Music', kind: 'mixed', artwork: [], browse: { filters: {} }, tabs: [{ id: 'recommended', label: 'Recommendations', kind: 'recommended' }] }], continuation: 'exhausted' } });
  const api = adapter();
  await api.rows({ placement: 'home', cursor: 'c1' });
  await api.libraries({});
  await api.libraryRows('music', 'mixed', true);
  expect(seen.filter(r => r.url.pathname.endsWith('/rows')).map(r => r.headers.get('x-vela-screen-renderer'))).toEqual(['19', '19']);
});

test('an unreadable document body bypasses the HTTP cache, replacing its validator', async () => {
  const path = '/vela/v0/screens/sports/pages/index/document';
  let calls = 0;
  const seen = routeFetch({ ['GET ' + path]: () => {
    switch (++calls) {
      case 1: return Response.json(DOC, { headers: { ETag: '"old"' } });
      case 2: return new Response('{"tree":', { headers: { ETag: '"damaged"' } });
      case 3: return Response.json({ ...DOC, version: '3' }, { headers: { ETag: '"new"' } });
      default: return new Response(null, { status: 304 });
    }
  } });
  const api = adapter();
  await api.screenDocument(path);
  expect((await api.screenDocument(path)).version).toBe('3');
  expect((await api.screenDocument(path)).version).toBe('3');
  expect(seen.map(request => request.headers.get('if-none-match'))).toEqual([null, '"old"', null, '"new"']);
  expect(seen[2]!.headers.get('cache-control')).toBe('no-cache');
});

test('page data and skins recover from an empty HTTP body, without replaying a mutation', async () => {
  const data = { rev: 1, sources: {}, records: {} };
  const skin = { schema: 1, renderer: 19, id: 'test', name: 'Test', swatches: [] };
  const dataPath = '/vela/v0/screens/sports/pages/index/data';
  const skinPath = '/appearance/skins/test/document';
  const calls: number[] = [0, 0];
  const seen = routeFetch({
    ['GET ' + dataPath]: () => ++calls[0]! === 1 ? new Response('') : data,
    ['GET /vela/v0' + skinPath]: () => ++calls[1]! === 1 ? new Response('') : skin,
    'POST /vela/v0/screens/sports/actions/follow': () => new Response(''),
  });
  const api = adapter();
  const target = { kind: 'screen', id: 'sports', page: 'index' } as const;
  expect(await api.screenData(target, { params: {}, tz: 'UTC' })).toEqual(data);
  expect(await api.skinDocument(skinPath)).toEqual(skin as never);
  await expect(api.screenAction(target, 'follow', { page: 'index', params: {}, args: {} },
    { idempotencyKey: 'test' })).rejects.toThrow();
  expect(seen.map(request => request.headers.get('cache-control'))).toEqual([null, 'no-cache', null, 'no-cache', null]);
});
