import { expect, test } from 'bun:test';
import { CollectionPageRequests } from '../src/collection/pagination';

test('a new edge gesture can retry a failed page at the same loaded count', () => {
  const requests = new CollectionPageRequests();
  expect(requests.take('movies', 60, false, 0)).toBe(true);
  expect(requests.take('movies', 60, false, 5000)).toBe(false);
  expect(requests.take('movies', 60, true, 5000)).toBe(true);
  expect(requests.take('movies', 60, true, 5010)).toBe(false);
  expect(requests.take('movies', 60, true, 10000)).toBe(true);
  expect(requests.take('movies', 120, false, 10001)).toBe(true);
});
