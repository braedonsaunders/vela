import { afterEach, expect, test } from 'bun:test';
import { capabilitiesOf } from '../src/adapter/advertise';

import { EtherAdapter } from '../src/adapter/ether';
import { loadGuide } from '../src/live/guide';
import type { Channel, GuideWindowRequest } from '../src/wire';
import { FakeCredentials, restoreFetch, routeFetch, type Seen } from './helpers';
afterEach(restoreFetch);
const query: GuideWindowRequest = { channelIds: ['one'], from: '2026-11-18T12:00:00Z', until: '2026-11-18T15:00:00Z' };

test('old servers do not receive bulk guide requests without an advertised capability', async () => {
  const seen = routeFetch({ 'GET /vela/v0/capabilities': {} });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await adapter.describe();
  expect(await adapter.guideWindow(query)).toBeNull();
  expect(seen).toHaveLength(1);
});

test('bootstrap advertises bulk reads and different POST bodies never share URL-only cached answers', async () => {
  const seen = routeFetch({
    'GET /vela/v0/bootstrap': { capabilities: { liveGuideWindow: { maxChannels: 128, maxWindowMinutes: 180 } }, rows: [] },
    'POST /vela/v0/live/guide/window': (request: Seen) => {
      if (request.headers.get('If-None-Match') === '"shared-source-revision"') return new Response(null, { status: 304 });
      const body = request.body as GuideWindowRequest;
      return Response.json({ ...body, revision: body.from, validUntil: '2026-11-18T16:00:00Z', channels: body.channelIds.map(channelId => ({ channelId, state: 'ready', programmes: [] })) }, { headers: { ETag: '"shared-source-revision"' } });
    },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await adapter.home();
  const first = await adapter.guideWindow(query);
  expect(first?.from).toBe(query.from);
  const next = { ...query, from: '2026-11-18T15:00:00Z', until: '2026-11-18T18:00:00Z' };
  expect((await adapter.guideWindow(next))?.from).toBe(next.from);
  expect(await adapter.guideWindow(query)).toBe(first);
  expect(seen.slice(1).map(call => call.body)).toEqual([query, next, query]);
  expect(seen.slice(1, 3).every(call => !call.headers.has('If-None-Match'))).toBe(true);
  expect(seen[3]?.headers.get('If-None-Match')).toBe('"shared-source-revision"');
  adapter.resetOptionalCapabilities();
  expect(await adapter.guideWindow(query)).toBeNull();
});

test.each(['legacy', 'bulk'] as const)('only recent %s listing answers retain their bodies for ETag revalidation', async kind => {
  const guide = kind === 'legacy' ? 'GET /vela/v0/live/guide' : 'POST /vela/v0/live/guide/window';
  const seen = routeFetch({
    'GET /vela/v0/bootstrap': { capabilities: { liveGuideWindow: { maxChannels: 128, maxWindowMinutes: 180 } }, rows: [] },
    [guide]: (request: Seen) => request.headers.has('If-None-Match')
      ? new Response(null, { status: 304 })
      : Response.json({ items: [], continuation: 'exhausted' }, { headers: { ETag: '"listing"' } }),
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await adapter.home();
  const read = (index: number) => {
    const window = { ...query, channelIds: [`channel-${index}`] };
    return kind === 'legacy' ? adapter.guide(window) : adapter.guideWindow(window);
  };
  const first = await read(0);
  const second = await read(1);
  for (let index = 2; index < 32; index++) await read(index);
  expect(await read(0)).toBe(first);
  await read(32);
  expect(await read(0)).toBe(first);
  expect(seen.at(-1)!.headers.get('If-None-Match')).toBe('"listing"');
  expect(await read(1)).not.toBe(second);
  expect(seen.at(-1)!.headers.has('If-None-Match')).toBe(false);
});

test('capability reads made together while a page loads share one request', async () => {
  const seen = routeFetch({ 'GET /vela/v0/capabilities': {} });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await Promise.all([adapter.describe(), adapter.describe()]);
  await adapter.describe();
  expect(seen).toHaveLength(1);
});

test('viewer capabilities retain timeshift when none of the visible channels has an archive', async () => {
  const liveCatchUp = { available: false, maxDays: 0, timeshift: { available: true, maxMinutes: 60 } };
  routeFetch({ 'GET /vela/v0/capabilities': { features: { liveCatchUp } } });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  expect((await capabilitiesOf(adapter)).features.liveCatchUp).toEqual(liveCatchUp);
});

test('opening the guide batches the viewer lineup when advertised', async () => {
  const items: Channel[] = Array.from({ length: 1090 }, (_, i) => ({
    id: String(i), number: String(i + 1), name: `Channel ${i + 1}`, kind: 'tv',
    artwork: [], favorite: i === 1089, rating: '', archiveDays: i === 1089 ? 2 : 0,
  }));
  const seen = routeFetch({
    'GET /vela/v0/bootstrap': {
      capabilities: { features: { liveLineupBatch: { available: true, maxLimit: 2048 } } }, rows: [],
    },
    'GET /vela/v0/live/channels': ({ url }: Seen) => {
      expect(url.search).toBe('?compact=1&limit=2048');
      return { items, continuation: 'exhausted' };
    },
    'GET /vela/v0/live/guide': { items: [], continuation: 'exhausted' },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await adapter.home();
  const model = await loadGuide(adapter, 0, Date.parse(query.from), 'batched-lineup', undefined, undefined, ['1089'], { from: 720, to: 900 });
  expect(model.channels).toHaveLength(1090);
  expect(model.channels[0]).toMatchObject({ id: '1089', favorite: true });
  expect(seen.filter(call => call.url.pathname.endsWith('/live/channels'))).toHaveLength(1);
});

test('a public description cannot replace the signed-in guide capabilities', async () => {
  routeFetch({
    'GET /vela/v0/bootstrap': {
      capabilities: {
        liveGuideWindow: { maxChannels: 128, maxWindowMinutes: 180 },
        features: { liveLineupBatch: { available: true, maxLimit: 2048 } },
      },
      rows: [],
    },
    'GET /vela/v0/capabilities': { features: {} },
    'GET /vela/v0/live/channels': ({ url }: Seen) => {
      expect(url.search).toBe('?compact=1&limit=2048');
      return { items: [], continuation: 'exhausted' };
    },
    'POST /vela/v0/live/guide/window': { channels: [], validUntil: query.until },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'vega');
  await adapter.home();
  await adapter.describe();
  expect(await adapter.guideLineup()).toEqual([]);
  expect((await adapter.guideWindow(query))?.channels).toEqual([]);
  adapter.resetOptionalCapabilities();
  await adapter.describe();
  expect(await adapter.guideLineup()).toBeNull();
});

test('opening the guide on an older Ether reads legacy pages', async () => {
  const cursors: (string | null)[] = [];
  routeFetch({
    'GET /vela/v0/capabilities': { features: {} },
    'GET /vela/v0/live/channels': ({ url }: Seen) => {
      expect(url.searchParams.get('compact')).toBeNull();
      expect(url.searchParams.get('limit')).toBe('100');
      const cursor = url.searchParams.get('cursor');
      cursors.push(cursor);
      const items = [{ id: cursor ? 'two' : 'one', number: '1', name: 'News', kind: 'tv', artwork: [], favorite: false }];
      return cursor ? { items, continuation: 'exhausted' } : { items, continuation: 'more', nextCursor: 'next' };
    },
    'GET /vela/v0/live/guide': { items: [], continuation: 'exhausted' },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await adapter.viewerLiveFeatures();
  const model = await loadGuide(adapter, 0, Date.parse(query.from), 'legacy-lineup', undefined, undefined, ['one'], { from: 720, to: 900 });
  expect(model.channels.map(channel => channel.id)).toEqual(['one', 'two']);
  expect(cursors).toEqual([null, 'next']);
});

test('batched lineup restarts a stale cursor with the same opt-in and limit', async () => {
  let starts = 0;
  const seen = routeFetch({
    'GET /vela/v0/capabilities': { features: { liveLineupBatch: { available: true, maxLimit: 1024 } } },
    'GET /vela/v0/live/channels': ({ url }: Seen) => {
      expect(url.searchParams.get('compact')).toBe('1');
      expect(url.searchParams.get('limit')).toBe('1024');
      const cursor = url.searchParams.get('cursor');
      if (!cursor) return { items: [], continuation: 'more', nextCursor: ++starts === 1 ? 'stale' : 'fresh' };
      if (cursor === 'stale') return Response.json({ error: { class: 'conflict', code: 'cursor_expired', message: 'Expired cursor' } }, { status: 409 });
      expect(cursor).toBe('fresh');
      return { items: [], continuation: 'exhausted' };
    },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  expect(await adapter.guideLineup()).toBeNull();
  await adapter.viewerLiveFeatures();
  expect(await adapter.guideLineup()).toEqual([]);
  expect(seen).toHaveLength(5);
  adapter.resetOptionalCapabilities();
  expect(await adapter.guideLineup()).toBeNull();
});

test('both Ether channel page modes keep known failures and drop unknown values', async () => {
  const values = ['recently', 'for_a_day', 'future_status', null, 42, undefined];
  const items = values.map((failing, index) => ({
    id: String(index), number: String(index + 1), name: 'News', kind: 'tv', artwork: [], favorite: false, failing,
  }));
  routeFetch({
    'GET /vela/v0/capabilities': { features: { liveLineupBatch: { available: true, maxLimit: 1024 } } },
    'GET /vela/v0/live/channels': { items, continuation: 'exhausted' },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  await adapter.viewerLiveFeatures();
  const legacy = (await adapter.channels()).items;
  const compact = (await adapter.guideLineup())!;
  expect(compact).toEqual(legacy);
  expect(compact.map(channel => channel.failing)).toEqual(['recently', 'for_a_day', undefined, undefined, undefined, undefined]);
  for (const channel of compact.slice(2)) expect(channel).not.toHaveProperty('failing');
  expect(compact.map(channel => channel.id)).toEqual(items.map(channel => channel.id));
});
