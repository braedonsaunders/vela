import { expect, jest, test } from 'bun:test';
import type { DiscSession, ProtocolError } from '../src/wire';
import type { Session } from '../src/store/session';
import type { VelaState } from '../src/store';
import { VelaError } from '../src/adapter/errors';
import { Disc, initialDisc } from '../src/store/disc';
import { StateBox } from '../src/store/state';

const dvd: DiscSession = { id: 'dvd-session', titleId: 'movie', format: 'dvd', revision: 1,
  state: { mode: 'scene', scene: { id: 'dvd-top', width: 720, height: 480, aspect: '4:3', overlay: false, layers: [], buttons: [] } } };

const missingJava = {
  class: 'policy', code: 'feature_unavailable', detail: { reason: 'bdj_runtime_missing' },
  message: 'this disc needs Blu-ray Java menus', retry: { allowed: false },
} as const satisfies ProtocolError & { detail: { reason: string } };
const missingJavaMessage = 'This disc needs Blu-ray Java menus, which this server can’t open.';

function harness(openDiscSession: (request: unknown, signal: AbortSignal) => Promise<DiscSession>,
  read?: (revision: number) => Promise<DiscSession> | undefined) {
  const deleted: string[] = [];
  const reads: number[] = [];
  const inputs: string[] = [];
  const connection = { record: { origin: 'https://example.test' }, adapter: {
    openDiscSession,
    closeDiscSession: async (id: string) => { deleted.push(id); },
    discSessionState: (_id: string, revision: number, signal: AbortSignal) => {
      reads.push(revision);
      return read?.(revision) ?? new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
    discSessionInput: async () => { inputs.push('sent'); return dvd; },
  } };
  const session = {
    onReset() {}, selected: () => connection, ready: async () => connection, knowFeatures: async () => {}, negotiate: async () => {},
    features: { discMenus: { version: 1, available: true, formats: ['dvd'] } }, key: () => 'key',
  };
  const box = new StateBox({ disc: initialDisc } as VelaState);
  const disc = new Disc(box, session as unknown as Session);
  return { box, deleted, reads, inputs, disc, open: () => disc.open('movie', { start: 'topMenu', versionId: 'dvd-version' }) };
}

test('cancelling a cold open drops the waiting state and deletes the late session', async () => {
  const pending = Promise.withResolvers<DiscSession>();
  const requested = Promise.withResolvers<void>();
  const h = harness(() => { requested.resolve(); return pending.promise; });
  const opening = h.open();
  await requested.promise;
  expect(h.box.get().disc.status).toBe('starting');
  const cleanup = h.disc.close();
  expect(h.box.get().disc).toEqual(initialDisc);
  expect(h.deleted).toEqual([]);
  pending.resolve(dvd);
  await Promise.all([opening, cleanup]);
  expect(h.deleted).toEqual(['dvd-session']);
  expect(h.box.get().disc).toEqual(initialDisc);
});

test.each([
  [new DOMException('signal is aborted without reason', 'AbortError'), 'The disc took too long to open. Try again.'],
  [new Error('signal is aborted without reason'), 'The disc took too long to open. Try again.'],
  [new Error('unexpected internal path'), 'The disc menu could not be opened. Try again.'],
  [new VelaError({ class: 'source', code: 'disc_timeout', message: 'internal', retry: { allowed: false } }, 504),
    'The disc took too long to open. Try again.'],
  [new VelaError(missingJava, 403), missingJavaMessage],
  [new VelaError({ class: 'policy', code: 'forbidden', message: 'access denied', retry: { allowed: false } }, 403),
    'This account cannot open the disc menu.'],
])('disc opening errors use viewer copy, then a retry can open a session', async (failure, error) => {
  let attempt = 0;
  const h = harness(async () => {
    if (++attempt === 1) throw failure;
    return dvd;
  });
  await h.open();
  expect(h.box.get().disc).toEqual({ status: 'error', error });
  try {
    await h.open();
    expect(h.box.get().disc).toMatchObject({ status: 'active', session: dvd });
  } finally {
    await h.disc.close();
  }
});

const preparing: DiscSession = { ...dvd, state: { ...dvd.state, preparing: true, progressHint: 'opening_disc' } };

test('a preparing session remains in the opening state, ignores input and polls toward the menu', async () => {
  const prepared = Promise.withResolvers<DiscSession>();
  const h = harness(async () => preparing, after => after === 1 ? prepared.promise : undefined);
  await h.open();
  try {
    expect(h.box.get().disc).toMatchObject({ status: 'starting', session: preparing });
    expect(h.reads).toEqual([1]);
    await h.disc.key('topMenu');
    expect(h.inputs).toEqual([]);
    prepared.resolve({ ...dvd, revision: 2 });
    await prepared.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(h.box.get().disc).toMatchObject({ status: 'active', session: { ...dvd, revision: 2 } });
  } finally {
    await h.disc.close();
  }
  expect(h.deleted).toEqual(['dvd-session']);
});

const preparationTimeout: ProtocolError = {
  class: 'transient', code: 'disc_start_timeout', message: 'internal worker error', retry: { allowed: true },
};

test.each([
  [preparationTimeout, 'The disc took too long to open. Try again.'],
  [missingJava, missingJavaMessage],
] as const)('a terminal preparation error uses viewer copy', async (error, message) => {
  const failed = Promise.withResolvers<DiscSession>();
  const h = harness(async () => preparing, () => failed.promise);
  await h.open();
  failed.resolve({ ...dvd, revision: 2, state: { mode: 'ended', reason: 'error', error } });
  await failed.promise;
  await Promise.resolve();
  await Promise.resolve();
  expect(h.box.get().disc).toEqual({ status: 'error', error: message });
  expect(h.deleted).toEqual(['dvd-session']);
});

test('preparation outlives request timeouts and ends on the server error', async () => {
  jest.useFakeTimers();
  const indexed: DiscSession = {
    ...preparing, state: { ...preparing.state, progressHint: 'indexing_disc', progress: 0 },
  };
  const response = Promise.withResolvers<DiscSession>();
  const terminal = Promise.withResolvers<DiscSession>();
  let attempts = 0;
  const h = harness(async () => indexed, after => after === 2 ? terminal.promise : ++attempts === 9 ? response.promise : undefined);
  const settle = async () => {
    // Let the request rejection and polling retry schedule their next timer.
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  try {
    await h.open();
    expect(h.box.get().disc).toEqual({ status: 'starting', session: indexed });
    for (let i = 0; i < 8; i++) {
      jest.advanceTimersByTime(25_000);
      await settle();
      jest.advanceTimersByTime(8000);
      await settle();
      expect(h.box.get().disc).toEqual({ status: 'starting', session: indexed });
    }
    expect(h.reads).toEqual(Array(9).fill(1));
    const progressed: DiscSession = { ...indexed, revision: 2, state: { ...indexed.state, progress: 0.57 } };
    response.resolve(progressed);
    await settle();
    expect(h.box.get().disc).toEqual({ status: 'starting', session: progressed });
    expect(h.reads.at(-1)).toBe(2);
    terminal.resolve({
      ...dvd, revision: 3, state: { mode: 'ended', reason: 'error', error: {
        class: 'transient', code: 'disc_start_timeout', message: 'internal worker error', retry: { allowed: true },
      } },
    });
    await settle();
    expect(h.box.get().disc).toEqual({ status: 'error', error: 'The disc took too long to open. Try again.' });
    expect(h.deleted).toEqual(['dvd-session']);
  } finally {
    await h.disc.close();
    jest.useRealTimers();
  }
});

test('the create request still times out at 90 seconds', async () => {
  jest.useFakeTimers();
  const requested = Promise.withResolvers<AbortSignal>();
  const h = harness((_request, signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    requested.resolve(signal);
  }));
  try {
    const opening = h.open();
    const signal = await requested.promise;
    jest.advanceTimersByTime(89_999);
    expect(signal.aborted).toBe(false);
    expect(h.box.get().disc.status).toBe('starting');
    jest.advanceTimersByTime(1);
    await opening;
    expect(signal.aborted).toBe(true);
    expect(h.reads).toEqual([]);
    expect(h.box.get().disc).toEqual({ status: 'error', error: 'The disc took too long to open. Try again.' });
  } finally {
    await h.disc.close();
    jest.useRealTimers();
  }
});

test('a disc VM that ends without a reason gives a useful error and can be reopened', async () => {
  let starts = 0;
  const h = harness(async () => ++starts === 1
    ? { ...dvd, state: { mode: 'ended', reason: 'error' } }
    : dvd);
  try {
    await h.open();
    expect(h.box.get().disc).toEqual({ status: 'error', error: 'The server ended the disc menu session unexpectedly.' });
    await h.open();
    expect(h.box.get().disc).toMatchObject({ status: 'active', session: dvd });
    expect(h.deleted).toEqual(['dvd-session']);
  } finally {
    await h.disc.close();
  }
});
