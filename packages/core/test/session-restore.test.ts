import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { EtherAdapter } from '../src/adapter/ether';
import { VelaError } from '../src/adapter/errors';
import { EtherAdapter } from '../src/adapter/ether';
import { Auth, initialAuth, reconnectDelaySeconds, SESSION_RESTORE_TIMEOUT_MS, SIGN_IN_AGAIN_REVOKE_MS } from '../src/store/auth';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import { Session } from '../src/store/session';
import type { VelaPlatform } from '../src/store/platform';
import { FakeCredentials, restoreFetch, routeFetch, tokens } from './helpers';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
function harness(stage: 'credentials' | 'validation' | 'description') {
  const pending = deferred<any>();
  const saved = tokens();
  let validations = 0;
  const description = { server: { name: 'Saved server', version: '1.40.2' }, features: {}, secureOrigins: [] };
  let unreachable = false;
  const connection = { record: { id: 'saved', kind: 'plex', name: 'Saved server' },
    adapter: { describe: () => unreachable ? Promise.reject(new Error('down')) : stage === 'description' ? pending.promise : Promise.resolve(description) } };
  const session = { epoch: 0, names: new Map(), onReset: () => {}, hasServer: () => true,
    servers: { standalone: true }, selected: () => connection, demoSignIn: () => false,
    tokens: () => stage === 'credentials' ? pending.promise : Promise.resolve(saved),
    validate: () => { validations++; return stage === 'validation' ? pending.promise : Promise.resolve(saved); } };
  const box = new StateBox({ auth: { ...initialAuth } } as VelaState);
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  return { auth, state: () => box.get().auth, pending, saved, validations: () => validations, description, down: () => { unreachable = true; } };
}
function etherViewerOptionsHarness() {
  const viewerOptions = deferred<{ plexHomeProfiles: boolean; plexHomeProfileEnroll: boolean }>();
  const saved = tokens();
  const adapter = Object.assign(Object.create(EtherAdapter.prototype), {
    describe: async () => ({ server: { name: 'Saved Ether' }, features: {}, plexHomeProfiles: true }),
    viewerCapabilities: () => viewerOptions.promise,
  });
  const connection = { record: { id: 'saved', kind: 'ether', name: 'Saved Ether' }, adapter };
  const session = {
    epoch: 0, names: new Map(), onReset: () => {}, hasServer: () => true,
    servers: { standalone: true }, selected: () => connection, demoSignIn: () => false,
    tokens: async () => saved, validate: async () => saved,
  };
  const box = new StateBox({ auth: { ...initialAuth } } as VelaState);
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  return { auth, viewerOptions, session, state: () => box.get().auth };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => { restoreFetch(); jest.useRealTimers(); });

test('Ether starts public capabilities during validation and waits to publish the restored viewer', async () => {
  const stored = tokens('stored');
  const rotated = tokens('rotated');
  const validation = deferred<typeof stored>();
  const publicReply = deferred<{ server: { name: string }; features: object }>();
  const seen = routeFetch({
    'POST /vela/v0/auth/refresh': () => validation.promise,
    'GET /vela/v0/capabilities': () => publicReply.promise,
  });
  const credentials = new FakeCredentials(stored);
  const adapter = new EtherAdapter('https://ether.example', credentials, 'test');
  const connection = { record: { id: 'ether', kind: 'ether', name: 'Saved server' }, adapter };
  const session = {
    epoch: 0, names: new Map(), onReset() {}, hasServer: () => true, servers: { standalone: true },
    selected: () => connection, demoSignIn: () => false, tokens: () => credentials.get(),
    validate: () => adapter.validateSession(),
  };
  const box = new StateBox({ auth: { ...initialAuth } } as VelaState);
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  const starting = auth.start();
  await settle();
  expect(seen.filter(request => request.url.pathname.endsWith('/auth/refresh'))).toHaveLength(1);
  const capabilities = seen.filter(request => request.url.pathname.endsWith('/capabilities'));
  expect(capabilities).toHaveLength(1);
  expect(capabilities[0]!.headers.get('authorization')).toBeNull();

  publicReply.resolve({ server: { name: 'Ether' }, features: {} });
  await settle();
  expect(box.get().auth.phase).toBe('starting');
  expect(box.get().auth.viewerId).toBe('');
  validation.resolve(rotated);
  await starting;
  expect(credentials.current).toEqual(rotated);
  expect(box.get().auth).toMatchObject({ phase: 'signed-in', viewerId: rotated.viewer.id, serverName: 'Ether' });
  expect(seen.filter(request => request.url.pathname.endsWith('/capabilities'))).toHaveLength(1);
});

for (const stage of ['credentials', 'validation', 'description'] as const) {
  test(`a stalled ${stage} read leaves startup within its deadline and ignores its late answer`, async () => {
    const h = harness(stage);
    const starting = h.auth.start();
    expect(h.auth.start()).toBe(starting);
    await settle();
    jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
    await starting;
    expect(h.state()).toMatchObject({ phase: 'offline', serverId: 'saved', serverKind: 'plex' });
    if (stage !== 'credentials') {
      expect(h.state()).toMatchObject({ viewer: h.saved.viewer.name, viewerId: h.saved.viewer.id });
    }
    expect(h.state().error).not.toBe('');
    h.pending.resolve(stage === 'description' ? h.description : h.saved);
    await settle();
    expect(h.state().phase).toBe('offline');
    if (stage === 'credentials') expect(h.validations()).toBe(0);
  });
}

test('a saved Ether session opens while viewer-specific Plex options are pending', async () => {
  const h = etherViewerOptionsHarness();
  const starting = h.auth.start();
  await settle();
  expect(h.state()).toMatchObject({ phase: 'signed-in', plexHomeAvailable: false });
  h.viewerOptions.resolve({ plexHomeProfiles: true, plexHomeProfileEnroll: true });
  await starting;
  await settle();
  expect(h.state()).toMatchObject({ phase: 'signed-in', plexHomeAvailable: true, plexHomeProfileEnroll: true });
});

test('a previous session cannot publish its late Plex options', async () => {
  const h = etherViewerOptionsHarness();
  const starting = h.auth.start();
  await settle();
  expect(h.state().phase).toBe('signed-in');
  h.session.epoch++;
  h.viewerOptions.resolve({ plexHomeProfiles: true, plexHomeProfileEnroll: true });
  await starting;
  await settle();
  expect(h.state()).toMatchObject({ plexHomeAvailable: false, plexHomeProfileEnroll: false });
});

test('a responsive restore settles normally and stays signed in past the deadline', async () => {
  const h = harness('description');
  const starting = h.auth.start();
  h.pending.resolve(h.description);
  await starting;
  expect(h.state()).toMatchObject({ phase: 'signed-in', viewer: h.saved.viewer.name, serverVersion: '1.40.2' });
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS * 2);
  await settle();
  expect(h.state().phase).toBe('signed-in');
});

test('a server that stops answering keeps the version it last stated (the About line)', async () => {
  const h = harness('description');
  const starting = h.auth.start();
  h.pending.resolve(h.description);
  await starting;
  h.down();
  await h.auth.refresh();
  expect(h.state()).toMatchObject({ phase: 'offline', serverName: 'Saved server', serverVersion: '1.40.2' });
});

test('a signed-out 503 keeps known sign-in methods and Retry reads the selected server again', async () => {
  const unavailable = new VelaError({
    class: 'capacity', code: 'service_unavailable', message: 'Server returned 503', retry: { allowed: true },
  }, 503);
  let down = false;
  let descriptions = 0;
  const adapter = {
    async describe() {
      descriptions++;
      if (down) throw unavailable;
      return {
        server: { name: 'Saved Ether', version: '1' },
        features: { passwordSignIn: { available: true }, quickConnect: { available: true } },
        plexAccountSignIn: true,
        secureOrigins: [],
      };
    },
    async signInWithPassword() { throw unavailable; },
    async startQuickConnect() {},
    async pollQuickConnect() {},
  };
  const connection = { record: { id: 'saved', kind: 'ether', name: 'Saved Ether' }, adapter };
  const session = {
    epoch: 0, names: new Map(), key: () => 'test', selected: () => connection,
    onReset: () => {}, hasServer: () => true, servers: { standalone: true }, tokens: async () => null,
  };
  const box = new StateBox({ auth: { ...initialAuth } } as VelaState);
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  await auth.refresh();
  const methods = { passwordAvailable: true, plexAvailable: true, quickAvailable: true };
  expect(box.get().auth).toMatchObject(methods);
  down = true;
  expect(await auth.signIn('demo', 'vela')).toBe(false);
  expect(box.get().auth).toMatchObject({ ...methods, serverId: 'saved', phase: 'signed-out' });
  expect(box.get().auth.error).not.toContain('503');
  expect(box.get().auth.retryAt).toBeGreaterThan(0);
  down = false;
  await auth.retry();
  expect(descriptions).toBe(3);
  expect(box.get().auth).toMatchObject({ ...methods, error: '', retryAt: 0 });
});

test('retry revalidates a timed-out session and coalesces repeated attempts', async () => {
  const h = harness('validation');
  const starting = h.auth.start();
  await settle();
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
  await starting;
  h.pending.resolve(h.saved);
  await settle();
  expect(h.state().phase).toBe('offline');
  const retry = h.auth.retry();
  expect(h.auth.retry()).toBe(retry);
  await retry;
  expect(h.state()).toMatchObject({ phase: 'signed-in', viewer: h.saved.viewer.name, error: '' });
  expect(h.validations()).toBe(2);
});

test('an unsuccessful retry remains bounded and ignores late answers', async () => {
  const h = harness('credentials');
  const starting = h.auth.start();
  await settle();
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
  await starting;
  const retry = h.auth.retry();
  await settle();
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
  await retry;
  expect(h.state().phase).toBe('offline');
  h.pending.resolve(h.saved);
  await settle();
  expect(h.state().phase).toBe('offline');
  expect(h.validations()).toBe(0);
});

test('an unreadable saved server leaves startup even when recovery cannot read it either', async () => {
  const box = new StateBox({ auth: { ...initialAuth } } as VelaState);
  const session = { epoch: 0, onReset: () => {}, hasServer: () => { throw new Error('Stored server unavailable'); },
    selected: () => { throw new Error('Stored server unavailable'); } };
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  await auth.start();
  expect(box.get().auth).toMatchObject({ phase: 'offline', error: 'Stored server unavailable' });
});

function reconnectHarness() {
  let available = false, rejected = false, saved: ReturnType<typeof tokens> | null = tokens();
  let failure: Error = new Error('Offline');
  let validations = 0, selected = 'saved', revokes = 0, revokeHangs = false;
  const listeners: ((kind: 'session' | 'server') => void)[] = [];
  const connection = { record: { id: 'saved', kind: 'plex', name: 'Saved server' },
    credentials: { set: async (value: typeof saved) => { saved = value; } },
    adapter: { describe: async () => { if (!available) throw new Error('Offline'); return { server: { name: 'Saved server' }, features: {} }; },
      revokeSession: () => { revokes++; return revokeHangs ? new Promise<never>(() => {}) : Promise.resolve(); } } };
  const session = { epoch: 0, names: new Map(), onReset: (listener: typeof listeners[number]) => listeners.push(listener),
    hasServer: () => true, servers: { standalone: true }, selected: () => ({ ...connection, record: { ...connection.record, id: selected } }),
    demoSignIn: () => false, key: () => 'key', tokens: async () => saved,
    resetSession: () => { session.epoch++; listeners.forEach(listener => listener('session')); },
    validate: async (target: typeof connection) => { if (target.record.id === 'saved') validations++; if (rejected) { saved = null; throw new VelaError({ class: 'auth', code: 'invalid', message: 'Rejected', retry: { allowed: false } }, 401); } if (!available) throw failure; return saved; } };
  const box = new StateBox({ auth: { ...initialAuth } } as VelaState);
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  return { auth, state: () => box.get().auth, validations: () => validations, saved: () => saved,
    online: () => { available = true; }, reject: () => { rejected = true; }, failWith: (error: Error) => { failure = error; },
    revokes: () => revokes, hangRevoke: () => { revokeHangs = true; },
    switch: () => { selected = 'other'; listeners.forEach(listener => listener('server')); } };
}

test('offline restoration retries validation with capped backoff, retaining credentials until recovery', async () => {
  const h = reconnectHarness();
  await h.auth.start();
  expect(h.state().phase).toBe('offline');
  for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
    const before = h.validations();
    jest.advanceTimersByTime(delay - 1); await settle();
    expect(h.validations()).toBe(before);
    jest.advanceTimersByTime(1); await settle();
    expect(h.validations()).toBe(before + 1);
    expect(h.state().phase).toBe('offline');
    expect(h.saved()).not.toBeNull();
  }
  h.online(); jest.advanceTimersByTime(60000); await settle();
  expect(h.state().phase).toBe('signed-in');
  const count = h.validations();
  jest.advanceTimersByTime(120000); await settle();
  expect(h.validations()).toBe(count);
});

test('foreground/manual retry runs immediately and resets the backoff', async () => {
  const h = reconnectHarness(); await h.auth.start();
  jest.advanceTimersByTime(5000); await settle();
  await h.auth.retry();
  const count = h.validations();
  jest.advanceTimersByTime(5000); await settle();
  expect(h.validations()).toBe(count + 1);
});

test('sign-out cancels pending restoration', async () => {
  const h = reconnectHarness(); await h.auth.start(); await h.auth.signOut(); await settle();
  const count = h.validations();
  jest.advanceTimersByTime(120000); await settle();
  expect(h.validations()).toBe(count);
  expect(h.state().phase).toBe('signed-out');
});

test('server switch cancels the previous server restore', async () => {
  const h = reconnectHarness(); await h.auth.start(); h.switch(); await settle();
  const count = h.validations(); jest.advanceTimersByTime(5000); await settle();
  expect(h.validations()).toBe(count);
});

test('an explicit rejection during retry still signs out', async () => {
  const h = reconnectHarness(); await h.auth.start(); h.online(); h.reject(); await h.auth.retry();
  expect(h.state().phase).toBe('signed-out'); expect(h.saved()).toBeNull();
});


test('session validation contacts the server again after a transient failure', async () => {
  const session = Object.create(Session.prototype) as Session;
  const saved = tokens();
  let calls = 0;
  const connection = { record: { id: 'saved' }, adapter: { validateSession: async () => {
    if (++calls === 1) throw new Error('Offline');
    return saved;
  } } } as unknown as Parameters<Session['validate']>[0];
  await expect(session.validate(connection, saved)).rejects.toThrow('Offline');
  expect(await session.validate(connection, saved)).toBe(saved);
  expect(await session.validate(connection, saved)).toBe(saved);
  expect(calls).toBe(2);
});

test('automatic attempts back off 5, 10, 20, 40 s, then every minute', () => {
  expect([0, 1, 2, 3, 4, 5, 12].map(reconnectDelaySeconds)).toEqual([5, 10, 20, 40, 60, 60, 60]);
});

test('offline says when the next attempt runs and when one is in flight', async () => {
  const h = harness('validation');
  const starting = h.auth.start();
  await settle();
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
  await starting;
  expect(h.state()).toMatchObject({ phase: 'offline', restoring: false });
  expect(h.state().retryAt).toBe(Date.now() + 5000);
  const retry = h.auth.retry();
  expect(h.state()).toMatchObject({ phase: 'offline', restoring: true, retryAt: 0 });
  h.pending.resolve(h.saved);
  await retry;
  expect(h.state()).toMatchObject({ phase: 'signed-in', restoring: false, retryAt: 0, error: '' });
});

test('a server failure is shown in its own words and a server-stated wait is honoured', async () => {
  const h = reconnectHarness();
  h.failWith(new VelaError({ class: 'transient', code: 'unavailable', message: 'database is locked', retry: { allowed: true, afterSeconds: 30 } }, 503, '30'));
  await h.auth.start();
  expect(h.state().phase).toBe('offline');
  expect(h.state().error).toContain('database is locked');
  expect(h.state().retryAt).toBe(Date.now() + 30_000);
  const count = h.validations();
  jest.advanceTimersByTime(29_999); await settle();
  expect(h.validations()).toBe(count);
  jest.advanceTimersByTime(1); await settle();
  expect(h.validations()).toBe(count + 1);
  expect(h.saved()).not.toBeNull();
});

test('Retry while waiting for the next attempt asks the server at once, and recovers when it answers', async () => {
  const h = reconnectHarness();
  await h.auth.start();
  jest.advanceTimersByTime(2000); await settle();
  const count = h.validations();
  const retry = h.auth.retry();
  await settle();
  expect(h.validations()).toBe(count + 1);
  await retry;
  expect(h.state().phase).toBe('offline');
  h.online();
  await h.auth.retry();
  expect(h.state()).toMatchObject({ phase: 'signed-in', error: '' });
});

test('Retry after the restore deadline gave up starts a fresh attempt', async () => {
  const h = harness('validation');
  const starting = h.auth.start();
  await settle();
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
  await starting;
  expect(h.state().phase).toBe('offline');
  const before = h.validations();
  void h.auth.retry();
  await settle();
  expect(h.validations()).toBe(before + 1);
});

test('failed restore attempts are counted, manual Retry included, and the count clears once restored', async () => {
  const h = reconnectHarness();
  await h.auth.start();
  expect(h.state()).toMatchObject({ phase: 'offline', failures: 1 });
  await h.auth.retry();
  expect(h.state().failures).toBe(2);
  jest.advanceTimersByTime(5000); await settle();
  expect(h.state().failures).toBe(3);
  h.online();
  await h.auth.retry();
  expect(h.state()).toMatchObject({ phase: 'signed-in', failures: 0 });
});

test('a restore that times out counts as a failure too', async () => {
  const h = harness('validation');
  const starting = h.auth.start();
  await settle();
  jest.advanceTimersByTime(SESSION_RESTORE_TIMEOUT_MS);
  await starting;
  expect(h.state()).toMatchObject({ phase: 'offline', failures: 1 });
});

test('Sign in again revokes and forgets the stuck session, stops reconnecting and shows sign-in', async () => {
  const h = reconnectHarness();
  await h.auth.start(); await h.auth.retry();
  await h.auth.signInAgain(); await settle();
  expect(h.revokes()).toBe(1);
  expect(h.saved()).toBeNull();
  expect(h.state()).toMatchObject({ phase: 'signed-out', failures: 0, viewer: '' });
  const count = h.validations();
  jest.advanceTimersByTime(120_000); await settle();
  expect(h.validations()).toBe(count);
});

test('Sign in again does not wait long for a server that will not answer its revocation', async () => {
  const h = reconnectHarness();
  h.hangRevoke();
  await h.auth.start();
  const leaving = h.auth.signInAgain();
  await settle();
  expect(h.saved()).not.toBeNull();
  jest.advanceTimersByTime(SIGN_IN_AGAIN_REVOKE_MS);
  await leaving; await settle();
  expect(h.saved()).toBeNull();
  expect(h.state().phase).toBe('signed-out');
});

test('Sign in again does nothing once the session is no longer offline', async () => {
  const h = reconnectHarness();
  h.online();
  await h.auth.start();
  expect(h.state().phase).toBe('signed-in');
  await h.auth.signInAgain();
  expect(h.revokes()).toBe(0);
  expect(h.saved()).not.toBeNull();
});
