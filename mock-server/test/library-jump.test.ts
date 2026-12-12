// The mock's A–Z jump index and `from` listings (library-jump.ts), against Ether's contract.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type * as V from '@vela/protocol/types';
import { byTitle, jumpIndex, jumpKey, jumpStart, sortKey } from '../library-jump';
import { launchMock, type RunningMock } from './launch';

const device: V.Device = { id: 'jump-device', name: 'Test', platform: 'web', appVersion: '0.1.0' };

async function session(mock: RunningMock) {
  const signed = await (await fetch(`${mock.url}/vela/v0/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idempotencyKey: 'jump', username: 'demo', password: 'vela', device }) })).json() as V.Tokens;
  return (path: string) => fetch(`${mock.url}/vela/v0${path}`, { headers: { Authorization: `Bearer ${signed.accessToken}`, 'X-Vela-Device-Id': device.id } });
}
const code = async (response: Response) => ((await response.json()) as V.ErrorResponse).error.code;

test('bucket keys follow Ether\'s folded sort title: articles and punctuation dropped, accents and ligatures folded, digits first, anything after z last', () => {
  expect(['The Matrix', 'A Map', '"Pimpernel" Smith', '9 Lives', 'Élite', 'Æon', 'Øresund', 'Ωmega', '夜の港', 'The "Matrix"', '🎬', '…', '!!!', 'Another'].map(jumpKey))
    .toEqual(['M', 'M', 'P', '#', 'E', 'A', 'O', '~', '~', 'M', '~', '~', '#', 'A']);
  expect(sortKey('The Æon\u200b of 2 Seas')).toBe('aeon of 0000000002 seas');
  // Marks fold only after a Latin letter; a non-Latin letter keeps its own.
  expect(sortKey('Cafe\u0301 \u30ab\u3099')).toBe('cafe \u30ab\u3099');
  // Byte order after folding: numbers by value, every non-Latin title after z.
  const names = ['10 Cloverfield', 'Zebra', '2 Fast', '夜の港', 'Æon'];
  expect([...names].sort((a, b) => byTitle({ id: a, title: { name: a } }, { id: b, title: { name: b } })))
    .toEqual(['2 Fast', '10 Cloverfield', 'Æon', 'Zebra', '夜の港']);
  expect(jumpIndex(['2 Days', 'Apple', 'Avocado', 'Zebra'])).toEqual({
    buckets: [{ key: '#', label: '#', count: 1 }, { key: 'A', label: 'A', count: 2 }, { key: 'Z', label: 'Z', count: 1 }], total: 4,
  });
  expect(jumpStart(['Apple', 'Cherry'], 'B')).toBe(1);
  expect(jumpStart(['Apple', 'Cherry'], '~')).toBe(2);
});

describe('a server with features.libraryJump', () => {
  let mock: RunningMock;
  let get: Awaited<ReturnType<typeof session>>;
  beforeAll(async () => { mock = await launchMock(); get = await session(mock); });
  afterAll(async () => { await mock?.stop(); });

  test('advertises the feature, and the counts add up to the listing and start where /items?from does', async () => {
    const capabilities = await (await fetch(`${mock.url}/vela/v0/capabilities`)).json() as V.ServerCapabilities;
    expect(capabilities.features.libraryJump?.available).toBe(true);
    const index = await (await get('/libraries/movies/jump?sort=title&direction=asc')).json() as V.LibraryJumpContents;
    expect(index.total).toBeGreaterThanOrEqual(80);
    expect(index.buckets.length).toBeGreaterThanOrEqual(2);
    // The fixture's ligature title files under A and its non-Latin title makes the last bucket.
    expect(index.buckets.at(-1)).toEqual({ key: '~', label: '…', count: 1 });
    expect(index.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(index.total);
    const whole = await (await get('/libraries/movies/items?sort=title&direction=asc&limit=100')).json() as V.LibraryContents;
    expect(whole.total).toBe(index.total);
    let offset = 0;
    for (const bucket of index.buckets) {
      const started = await (await get(`/libraries/movies/items?sort=title&direction=asc&from=${encodeURIComponent(bucket.key)}&limit=5`)).json() as V.LibraryContents;
      const first = started.items[0]!;
      expect(first.kind === 'title' && jumpKey(first.title.name)).toBe(bucket.key);
      if (bucket.key === 'A') expect(started.items.some(item => item.kind === 'title' && item.title.name === 'Æon of the Lighthouse')).toBe(true);
      expect(started.total).toBe(index.total - offset);
      offset += bucket.count;
    }
  });

  test('a from listing pages with its own cursors, which need the same from', async () => {
    const first = await (await get('/libraries/movies/items?sort=title&direction=asc&from=M&limit=5')).json() as V.LibraryContents;
    expect(first.continuation).toBe('more');
    const cursor = encodeURIComponent(first.nextCursor!);
    const next = await (await get(`/libraries/movies/items?sort=title&direction=asc&from=M&limit=5&cursor=${cursor}`)).json() as V.LibraryContents;
    expect(next.items[0]!.id).not.toBe(first.items[0]!.id);
    const replayed = await get(`/libraries/movies/items?sort=title&direction=asc&limit=5&cursor=${cursor}`);
    expect(replayed.status).toBe(409);
    expect(await code(replayed)).toBe('cursor_expired');
  });

  test('another sort, a filter or an unknown key is refused', async () => {
    for (const path of [
      '/libraries/movies/jump?sort=year&direction=asc',
      '/libraries/movies/jump?sort=title&direction=desc',
      '/libraries/movies/jump?sort=title&direction=asc&genre=Drama',
      '/libraries/movies/items?sort=year&direction=asc&from=M',
      '/libraries/movies/items?sort=title&direction=asc&from=M&genre=Drama',
      '/libraries/movies/items?sort=title&direction=asc&from=m',
    ]) {
      const response = await get(path);
      expect(response.status).toBe(400);
      expect(await code(response)).toBe('unsupported_library_query');
    }
  });
});

test('an older server (VELA_MOCK_OLD=1) has no flag, no /jump and no from', async () => {
  const old = await launchMock({ VELA_MOCK_OLD: '1' });
  try {
    const capabilities = await (await fetch(`${old.url}/vela/v0/capabilities`)).json() as V.ServerCapabilities;
    expect(capabilities.features.libraryJump).toBeUndefined();
    const get = await session(old);
    expect((await get('/libraries/movies/jump?sort=title&direction=asc')).status).toBe(404);
    expect((await get('/libraries/movies/items?sort=title&direction=asc&from=M')).status).toBe(400);
  } finally { await old.stop(); }
});
