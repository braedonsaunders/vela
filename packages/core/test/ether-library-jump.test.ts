// Ether's A–Z jump index (features.libraryJump): the parser and the adapter's capability gate.
import { afterEach, describe, expect, test } from 'bun:test';
import { parseEtherJumpIndex } from '../src/adapter/ether/jump-index';
import { EtherAdapter, libraryBrowseQuery } from '../src/adapter/ether';
import { hasLibraryJumpIndex } from '../src/adapter/capabilities';
import { FakeCredentials, restoreFetch, routeFetch } from './helpers';

afterEach(restoreFetch);

const ether = () => new EtherAdapter('https://ether.example', new FakeCredentials(), 'web-1');
const jumpAnswer = {
  buckets: [
    { key: '#', label: '#', count: 12 },
    { key: 'A', label: 'A', count: 40 },
    { key: 'B', label: 'B', count: 30 },
    { key: '~', label: '…', count: 3 },
  ],
  total: 85,
};

describe('parseEtherJumpIndex', () => {
  test('keeps the server order, sums counts into start offsets and keeps each key as the bucket start', () => {
    expect(parseEtherJumpIndex(jumpAnswer)).toEqual([
      { key: '#', label: '#', count: 12, startOffset: 0, from: '#' },
      { key: 'A', label: 'A', count: 40, startOffset: 12, from: 'A' },
      { key: 'B', label: 'B', count: 30, startOffset: 52, from: 'B' },
      { key: '~', label: '…', count: 3, startOffset: 82, from: '~' },
    ]);
  });

  test('skips an empty bucket without moving later offsets', () => {
    expect(parseEtherJumpIndex({ buckets: [{ key: 'A', label: 'A', count: 0 }, { key: 'B', label: 'B', count: 5 }], total: 5 }))
      .toEqual([{ key: 'B', label: 'B', count: 5, startOffset: 0, from: 'B' }]);
  });

  test('an empty answer means no index', () => {
    expect(parseEtherJumpIndex({ buckets: [], total: 0 })).toEqual([]);
  });

  test('anything malformed returns no index, so offsets never drift', () => {
    const bucket = { key: 'A', label: 'A', count: 4 };
    for (const answer of [
      null, 'buckets', [], {}, { buckets: null, total: 0 },
      { buckets: [bucket] },
      { buckets: [bucket], total: 5 },
      { buckets: [bucket], total: '4' },
      { buckets: [{ ...bucket, count: -1 }], total: -1 },
      { buckets: [{ ...bucket, count: 1.5 }], total: 1.5 },
      { buckets: [{ ...bucket, count: '4' }], total: 4 },
      { buckets: [{ ...bucket, count: undefined }], total: 0 },
      { buckets: [{ ...bucket, key: '' }], total: 4 },
      { buckets: [{ ...bucket, key: 7 }], total: 4 },
      { buckets: [bucket, null], total: 4 },
      // Every bucket carries its own non-blank text label, empty buckets included.
      { buckets: [{ key: 'A', count: 4 }], total: 4 },
      { buckets: [{ ...bucket, label: 65 }], total: 4 },
      { buckets: [{ ...bucket, label: '' }], total: 4 },
      { buckets: [{ ...bucket, label: '  ' }], total: 4 },
      { buckets: [{ key: '#', label: null, count: 0 }, bucket], total: 4 },
      { buckets: [bucket, bucket], total: 8 },
      // Only Ether's keys, each once, in listing order.
      { buckets: [bucket, { key: 'AA', label: 'AA', count: 1 }], total: 5 },
      { buckets: [{ ...bucket, key: 'a' }], total: 4 },
      { buckets: [{ ...bucket, key: ' A' }], total: 4 },
      { buckets: [{ key: 'B', label: 'B', count: 1 }, bucket], total: 5 },
      { buckets: [{ key: '~', label: '…', count: 1 }, { key: '#', label: '#', count: 1 }], total: 2 },
    ]) expect(parseEtherJumpIndex(answer)).toEqual([]);
  });
});

describe('EtherAdapter.libraryJumpIndex', () => {
  test('reads /jump title ascending when the server advertises features.libraryJump', async () => {
    const seen = routeFetch({
      'GET /vela/v0/capabilities': { features: { libraryJump: { available: true } } },
      'GET /vela/v0/libraries/movies/jump': jumpAnswer,
    });
    const adapter = ether();
    expect(hasLibraryJumpIndex(adapter)).toBe(true);
    const buckets = await adapter.libraryJumpIndex('movies', { sort: 'title', direction: 'asc' });
    expect(buckets.map(bucket => [bucket.key, bucket.startOffset, bucket.from])).toEqual([['#', 0, '#'], ['A', 12, 'A'], ['B', 52, 'B'], ['~', 82, '~']]);
    const jump = seen.find(request => request.url.pathname === '/vela/v0/libraries/movies/jump');
    expect(jump?.url.search).toBe('?sort=title&direction=asc');
  });

  test('an older server without the feature gets no /jump read and no index', async () => {
    for (const features of [{}, { libraryJump: { available: false } }]) {
      const seen = routeFetch({ 'GET /vela/v0/capabilities': { features } });
      expect(await ether().libraryJumpIndex('movies', { sort: 'title', direction: 'asc' })).toEqual([]);
      expect(seen.some(request => request.url.pathname.endsWith('/jump'))).toBe(false);
    }
  });

  test('a malformed answer gives no index', async () => {
    routeFetch({
      'GET /vela/v0/capabilities': { features: { libraryJump: { available: true } } },
      'GET /vela/v0/libraries/movies/jump': { buckets: [{ key: 'A', label: 'A', count: 3 }], total: 9 },
    });
    expect(await ether().libraryJumpIndex('movies')).toEqual([]);
  });

  test('another sort or direction asks nothing, and a tab travels with the index read', async () => {
    const seen = routeFetch({
      'GET /vela/v0/capabilities': { features: { libraryJump: { available: true } } },
      'GET /vela/v0/libraries/movies/jump': jumpAnswer,
    });
    const adapter = ether();
    expect(await adapter.libraryJumpIndex('movies', { sort: 'added', direction: 'asc' })).toEqual([]);
    expect(await adapter.libraryJumpIndex('movies', { sort: 'title', direction: 'desc' })).toEqual([]);
    expect(seen).toHaveLength(0);
    const buckets = await adapter.libraryJumpIndex('movies', { sort: 'title', direction: 'asc', tab: 'albums' });
    expect(buckets.map(bucket => bucket.key)).toEqual(['#', 'A', 'B', '~']);
    const reads = seen.filter(request => request.url.pathname.endsWith('/jump'));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.url.search).toBe('?sort=title&direction=asc&tab=albums');
  });

  test('from goes on the items listing beside the cursor', () => {
    expect(libraryBrowseQuery({ sort: 'title', direction: 'asc', from: 'M', cursor: 'c2', limit: 100 }))
      .toBe('?sort=title&direction=asc&from=M&cursor=c2&limit=100');
  });
});
