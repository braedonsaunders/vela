import { afterEach, expect, test } from 'bun:test';
import { EtherAdapter } from '../src/adapter/ether';
import { ServerCredentials } from '../src/session/servers';
import { ViewerRoster } from '../src/session/viewers';
import { device, restoreFetch, routeFetch, type Seen } from './helpers';

afterEach(restoreFetch);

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

test('a group switch retires its source slot and keeps independent grants intact', () => {
  const store = storage();
  const roster = new ViewerRoster(store, 'ether');
  const source = roster.add(session('viewer'));
  const other = roster.add(session('independent'));
  roster.select(source);

  roster.replaceActive(source, session('restricted', 'switched').tokens);

  const target = roster.selected()!;
  expect(target.accountId).toBe(source.accountId);
  expect(target.profileId).not.toBe(source.profileId);
  expect(roster.session(target)).toEqual(session('restricted', 'switched'));
  expect(roster.session(other)).toEqual(session('independent'));
  expect(roster.session(source)).toBeNull();
  expect(roster.updateSession(source, session('viewer', 'late-refresh'))).toBe(false);
  expect([...store.values.values()]).not.toContain(JSON.stringify(session('viewer')));
  expect(() => roster.replaceActive(source, session('viewer').tokens)).toThrow('The active viewer changed.');
});

test.each([['the same viewer', 'viewer', 'rotated'], ['another viewer', 'someone-else', null]] as const)(
  'a refresh answered for %s leaves a session that can be used, or none', async (_, viewer, kept) => {
    const roster = new ViewerRoster(storage(), 'ether');
    const selection = roster.add(session('viewer', 'spent'));
    roster.select(selection);
    let refreshes = 0, rejected = 0;
    routeFetch({
      'POST /vela/v0/auth/refresh': () => { refreshes++; return session(viewer, 'rotated').tokens; },
      'GET /vela/v0/libraries': (r: Seen) => r.headers.get('authorization') === 'Bearer rotated'
        ? { items: [], continuation: 'exhausted' } : new Response('', { status: 401 }),
    });
    const credentials = new ServerCredentials(storage(), device, () => 'key', 'ether', { roster, selection });
    const adapter = new EtherAdapter('https://ether.example', credentials, 'tv', () => { rejected++; });
    const outcome = await adapter.libraries({}).then(() => 'read', error => (error as { status?: number }).status);
    expect(outcome).toBe(kept ? 'read' : 401);
    expect((await credentials.get())?.accessToken ?? null).toBe(kept);
    expect(rejected).toBe(kept ? 0 : 1);
    // Never the spent token again.
    await adapter.libraries({}).catch(() => {});
    expect(refreshes).toBe(1);
  });
