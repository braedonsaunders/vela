import { expect, test } from 'bun:test';
import { holdDocument } from '../src/screen/held-document';

const sports = { kind: 'screen', id: 'sports', page: 'index' } as const;
const team = { kind: 'screen', id: 'sports', page: 'team' } as const;

test('a page keeps its document while the one at its new address loads or fails, then takes it', () => {
  const old = holdDocument(undefined, sports, 'old')!;
  const waiting = holdDocument(old, { ...sports }, undefined);
  expect(waiting?.value).toBe('old');
  expect(holdDocument(waiting, sports, 'new')?.value).toBe('new');
});

test('another page never draws the document of the one before it', () => {
  expect(holdDocument(holdDocument(undefined, sports, 'old'), team, undefined)).toBeUndefined();
});
