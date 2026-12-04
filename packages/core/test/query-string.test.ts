import { expect, test } from 'bun:test';
import { queryString } from '../src/query-string';

test('serializes empty and nonempty URL search params without size', () => {
  expect(queryString({ toString: () => '' })).toBe('');
  expect(queryString({ toString: () => 'p.system=Game+Boy' })).toBe('?p.system=Game+Boy');
});
