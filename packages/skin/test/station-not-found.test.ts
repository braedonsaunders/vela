import { expect, test } from 'bun:test';
import { VOCABULARY, type Ctx, type Env } from '../src/vocabulary';

const message = (env: Pick<Env, 'loadFailure' | 'loadStation'>) =>
  VOCABULARY['env.loadMessage']!({} as Ctx, env as Env);

test('a missing title keeps the title wording and a missing station says station', () => {
  expect(message({ loadFailure: 'not-found' })).toBe('This title may no longer be available.');
  expect(message({ loadFailure: 'not-found', loadStation: true })).toBe('This station may no longer be available.');
  expect(message({ loadFailure: 'temporary', loadStation: true })).toBe("Couldn't load this right now. Try again in a moment.");
});
