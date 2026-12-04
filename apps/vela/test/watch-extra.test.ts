import { expect, test } from 'bun:test';
import type { Extra } from '@vela/core';
import { extraWatchTitle, watchExtra } from '../src/watch-extra';

const extras: Extra[] = [
  { id: 'trailer', kind: 'trailer', name: 'Shrek 2 (Trailer 1)', ready: true },
  { id: 'featurette', kind: 'featurette', name: 'Meet the Cast', ready: true },
  { id: 'behind', kind: 'other', name: 'Behind the Scenes', ready: true },
];

test('server-played extras get the parent title and their published name or type', () => {
  const titles = { pending: {}, shrek: { value: { title: [{ name: 'Shrek 2' }], extras } } };
  const titleFor = (id: string) => {
    const found = watchExtra(titles, id);
    return found && extraWatchTitle(found.extra, found.title);
  };
  expect(titleFor('trailer')).toBe('Shrek 2 · Trailer');
  expect(titleFor('featurette')).toBe('Shrek 2 · Meet the Cast');
  expect(titleFor('behind')).toBe('Shrek 2 · Behind the Scenes');
  expect(titleFor('missing')).toBeUndefined();
  expect(extraWatchTitle({ kind: 'featurette', name: ' ' }, 'Shrek 2')).toBe('Shrek 2 · Featurette');
  expect(extraWatchTitle(extras[0]!)).toBe('Trailer');
});
