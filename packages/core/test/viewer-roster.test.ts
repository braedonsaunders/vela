import { expect, test } from 'bun:test';
import { ViewerRoster } from '../src/session/viewers';

function session(id: string, accessToken = id) {
  return { tokens: { accessToken, refreshToken: `refresh-${accessToken}`, expiresAt: '2099-01-01',
    viewer: { id, name: id, policyRevision: '1' } } };
}

function storage() {
  const values = new Map<string, string>();
  return { values, get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => { values.set(key, value); } };
}

test('an interrupted legacy migration retries without duplicating or clearing the credential', () => {
  const store = storage();
  const previous = { ...session('viewer'), plexAccount: 'account-token' };
  let interrupted = true;
  let retired = false;
  const roster = new ViewerRoster({
    ...store,
    set(key, value) {
      if (interrupted && key.startsWith('vela.viewer-roster.')) throw new Error('Interrupted');
      store.set(key, value);
    },
  }, 'ether');
  const migrate = () => roster.migrate(() => retired ? null : previous, () => { retired = true; });
  expect(migrate).toThrow('Interrupted');
  expect(retired).toBe(false);
  interrupted = false;
  migrate();
  migrate();
  expect(roster.accounts()).toHaveLength(1);
  expect(roster.session(roster.selected()!)).toEqual(previous);
  expect([...store.values.entries()].find(([key]) => key.startsWith('vela.viewer-roster.'))?.[1]).not.toContain('account-token');
});

test('switching and removing one profile leave other profiles and accounts signed in', () => {
  const roster = new ViewerRoster(storage(), 'ether');
  const owner = roster.add(session('owner'), { providerId: 'household' });
  const child = roster.add(session('child'), { accountId: owner.accountId });
  const guest = roster.add(session('guest'));
  expect(roster.accounts().map(account => account.profiles.length)).toEqual([2, 1]);
  roster.select(owner);
  roster.select(child);
  expect(roster.updateSession(owner, session('owner', 'rotated'))).toBe(true);
  expect(roster.session(child)).toEqual(session('child'));
  roster.remove(child);
  expect(roster.selected()).toBeNull();
  expect(roster.updateSession(child, session('child'))).toBe(false);
  expect(roster.session(owner)).toEqual(session('owner', 'rotated'));
  expect(roster.session(guest)).toEqual(session('guest'));
});

test('Silo siblings read one rotating account token and keep their separate profiles', () => {
  const store = storage();
  const roster = new ViewerRoster(store, 'silo', true);
  const first = roster.add(session('parent', 'initial'));
  const second = roster.add(session('child', 'initial'), { accountId: first.accountId });
  expect(roster.updateSession(second, session('child', 'rotated'))).toBe(true);
  expect(roster.session(first)?.tokens).toEqual(session('parent', 'rotated').tokens);
  expect(roster.session(second)?.tokens.viewer.id).toBe('child');
  roster.remove(second);
  expect(roster.session(first)?.tokens.accessToken).toBe('rotated');
  expect(roster.session(second)).toBeNull();
});
