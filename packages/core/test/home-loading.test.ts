import { expect, setSystemTime, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { HOME_REFRESH_FAILURE_FLOOR_MS, HOME_REFRESH_SPACING_MS, HOME_SLOW_MS, Home, LEDGER_MS, homePresentation, initialHome, reconcilesHome } from '../src/store/home';
import { StateBox, idle, type Load } from '../src/store/state';
import type { VelaState } from '../src/store';
import { Session } from '../src/store/session';
import { Catalogue } from '../src/store/catalogue';
import { guardHome } from './home-harness';
import type { Change } from '../src/store/watch-state';
import type { Watched } from '../src/discovery/progress';
import type { Bootstrap } from '../src/wire';

const bootstrap = { viewer: { id: 'v', name: 'Viewer' }, heroes: [], rows: [], defaultSkinId: 'cinematic', capabilities: { skins: [], features: {} } } as unknown as Bootstrap;

test('home moves from its skeleton to an honest slow state at seven seconds', () => {
  expect(homePresentation('loading', false, 0)).toBe('skeleton');
  expect(homePresentation('loading', false, HOME_SLOW_MS - 1)).toBe('skeleton');
  expect(homePresentation('loading', false, HOME_SLOW_MS)).toBe('slow');
  expect(homePresentation('loading', true, HOME_SLOW_MS)).toBe('ready');
  expect(homePresentation('failed', false, HOME_SLOW_MS)).toBe('failed');
});

test('home shares concurrent reads and stays cached until explicit refresh or a new session', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let calls = 0, reset = () => {};
  const data = bootstrap;
  const api = { home: async () => { calls++; return data; } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { reset = fn; }, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check: () => {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  const first = home.ensure(); expect(home.load()).toBe(first);
  await Promise.all([first, ...Array.from({ length: 20 }, () => home.ensure())]);
  expect(calls).toBe(1);
  home.watched({ titleId: 't', positionSeconds: 60, finished: false });
  await home.ensure(); expect(calls).toBe(1);
  await home.load(); expect(calls).toBe(2);
  session.epoch++; reset(); await home.ensure(); expect(calls).toBe(3);
});

test('independent Home retries a conflict and publishes screen navigation after declaration', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const declaration = Promise.withResolvers<void>();
  const bootstrapRead = Promise.withResolvers<void>();
  const document = { href: '/vela/v0/screens/fixture/pages/index/document', renderer: 19 };
  const navigation: NonNullable<Bootstrap['navigation']> = [{
    kind: 'screen', id: 'fixture', title: 'Fixture', icon: '', page: 'index',
    document,
  }];
  let reads = 0;
  const api = {
    independentHomeBootstrap: true,
    declareClient: () => declaration.promise,
    home: async () => {
      if (++reads === 1) throw new VelaError({
        class: 'conflict', code: 'bootstrap_changed', message: 'Home changed while loading',
        retry: { allowed: true, maxAttempts: 3 },
      }, 409);
      bootstrapRead.resolve();
      return { ...bootstrap, navigation };
    },
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: api.declareClient,
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, undefined, undefined, undefined, async () => {});

  const reading = home.ensure();
  await bootstrapRead.promise;
  expect(box.get().home.load).toBe('loading');
  expect(box.get().home.value?.screens).toBeUndefined();
  declaration.resolve();
  await reading;
  expect(box.get().home.load).toBe('ready');
  expect(box.get().home.value?.screens[0]?.document).toEqual(document);
  expect(reads).toBe(2);
});

test('a refused declaration cancels its parallel Home fetch and surfaces the refusal', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const declaration = Promise.withResolvers<void>();
  const bootstrapRead = Promise.withResolvers<AbortSignal>();
  const api = {
    independentHomeBootstrap: true,
    declareClient: () => declaration.promise,
    home: (_fresh: boolean, signal: AbortSignal) => new Promise<Bootstrap>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      bootstrapRead.resolve(signal);
    }),
  };
  const session = { epoch: 0, onReset() {}, negotiate: api.declareClient,
    ready: async () => ({ adapter: api }) };
  const home = new Home(box, session as unknown as Session, () => 640);

  const reading = home.ensure();
  const signal = await bootstrapRead.promise;
  declaration.reject(new Error('Unsupported client build'));
  await reading;
  expect(signal.aborted).toBeTrue();
  expect(box.get().home.load).toBe('failed');
  expect(box.get().home.error).toMatch('Unsupported client build');
});

const bootstrapChanged = new VelaError({
  class: 'conflict', code: 'bootstrap_changed', message: 'Home changed while loading',
  retry: { allowed: true, afterSeconds: 4, maxAttempts: 2 },
}, 409, '5');

test.each([
  { name: 'retryable conflict recovers', failures: [bootstrapChanged], delays: [5000], final: 'ready' },
  { name: 'retryable conflict exhausts the server budget', failures: [bootstrapChanged, bootstrapChanged], delays: [5000], final: 'failed' },
  { name: 'non-retryable request fails immediately', failures: [new VelaError({
    class: 'request', code: 'invalid_request', message: 'Invalid request', retry: { allowed: false },
  }, 400)], delays: [], final: 'failed' },
  { name: 'transient transport and HTTP failures recover', failures: [new TypeError('Failed to fetch'), new VelaError({
    class: 'transient', code: 'http_error', message: 'Service unavailable', retry: { allowed: false },
  }, 503)], delays: [1000, 2000], final: 'ready' },
  { name: 'bootstrap conflict without a positive hint recovers', failures: [new VelaError({
    class: 'conflict', code: 'bootstrap_changed', message: 'Home changed while loading', retry: { allowed: false, afterSeconds: 3 },
  }, 409)], delays: [3000], final: 'ready' },
])('first Home load: $name', async ({ failures, delays, final }) => {
  const box = new StateBox({ home: initialHome, libraries: idle(), auth: {}, libraryOrders: {} } as unknown as VelaState);
  const loads: Load[] = [];
  box.subscribe(() => loads.push(box.get().home.load));
  let calls = 0;
  const api = { home: async () => {
    const error = failures[calls++];
    if (error) throw error;
    return bootstrap;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, check() {},
    ready: async () => ({ adapter: api, images: async () => undefined }) };
  const sleeps: number[] = [];
  const home = new Home(box, session as unknown as Session, () => 640, undefined, undefined, undefined, async delay => {
    expect(box.get().home.load).toBe('loading');
    sleeps.push(delay);
  });
  await home.ensure();
  expect(sleeps).toEqual([...delays]);
  expect(calls).toBe(delays.length + 1);
  expect(loads).toEqual(['loading', final]);
});

test('slow state settles with the answer and concurrent viewer retries make one replacement read', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle(), auth: {}, libraryOrders: {} } as unknown as VelaState);
  let calls = 0;
  const api = { home: (_fresh = false, signal?: AbortSignal) => {
    calls++;
    if (calls > 1) return Promise.resolve(bootstrap);
    return new Promise<Bootstrap>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check: () => {} };
  const home = new Home(box, session as unknown as Session, () => 640, 5);
  const first = home.ensure();
  await Bun.sleep(10);
  expect(box.get().home.slow).toBe(true);
  await Promise.all([home.retry(), home.retry()]);
  await first;
  expect(calls).toBe(2);
  expect(box.get().home.load).toBe('ready');
  expect(box.get().home.slow).toBe(false);
});

test('a session reset while Home waits cannot publish the old server answer', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let reset = () => {};
  const answers: ((value: Bootstrap) => void)[] = [];
  const api = { home: () => new Promise<Bootstrap>(resolve => answers.push(resolve)) };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { reset = fn; }, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }),
    check(epoch: number) { if (epoch !== this.epoch) throw new Error('stale session'); } };
  const home = new Home(box, session as unknown as Session, () => 640, 5);
  const old = home.ensure();
  while (!answers[0]) await Bun.sleep(0);
  session.epoch++;
  reset();
  const current = home.ensure();
  while (!answers[1]) await Bun.sleep(0);
  answers[1]!({ ...bootstrap, defaultSkinId: 'current' });
  await current;
  answers[0]!({ ...bootstrap, defaultSkinId: 'stale' });
  await old;
  expect(box.get().home.value?.defaultSkinId).toBe('current');
  expect(box.get().home.slow).toBe(false);
});

test('refreshing refused artwork reads only that hero\'s title, fresh, shares concurrent asks and never reads Home', async () => {
  const title = (id: string, url: string) => ({ id, kind: 'movie', name: 'Title', summary: '', genres: [], artwork: [
    { id: 'art', kind: 'backdrop', tag: '1', sizes: [{ width: 1920, height: 1080, url }] },
  ] });
  const hero = (id: string) => ({ title: title(id, `/${id}-expired`), receiptToken: 'receipt', reason: 'featured', action: { kind: 'play', titleId: id } });
  const data = { viewer: { id: 'v', name: 'Viewer' }, heroes: [hero('t'), hero('u')], rows: [], defaultSkinId: 'cinematic', capabilities: { skins: [], features: {} } };
  const homeCalls: boolean[] = [];
  const detailCalls: [string, boolean][] = [];
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const api = { home: async (fresh = false) => { homeCalls.push(fresh); return data; },
    detail: async (id: string, fresh: boolean) => { detailCalls.push([id, fresh]); return { title: title(id, `/${id}-fresh`) }; } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => ({ origin: 'https://ether.test' }) }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 1920);
  await home.ensure();
  home.watched({ titleId: 't', positionSeconds: 60, finished: false });
  const rows = box.get().home.value!.rows;
  const other = box.get().home.value!.hero[1];
  await Promise.all([home.refreshArtwork('t'), home.refreshArtwork('t')]);
  expect(homeCalls).toEqual([false]);
  expect(detailCalls).toEqual([['t', true]]);
  expect(box.get().home.value!.hero[0]!.backdrop).toBe('https://ether.test/t-fresh');
  expect(box.get().home.value!.hero[0]!.progressSeconds).toBe(60);
  expect(box.get().home.value!.hero[1]).toBe(other);
  expect(box.get().home.value!.rows).toBe(rows);
});

const progressTitle = (id: string, positionSeconds: number) => ({
  id, kind: 'movie', name: id, summary: '', genres: [], durationSeconds: 100,
  artwork: [], watch: { positionSeconds, played: false, favorite: false, watchlisted: false },
});
const progressBootstrap = (id?: string, positionSeconds = 0) => ({
  ...bootstrap,
  rows: id ? [{ id: 'continue', name: 'Continue Watching', purpose: 'continue', receiptToken: '', continuation: 'exhausted', items: [
    { id: `entry:${id}`, kind: 'title', title: progressTitle(id, positionSeconds), receiptToken: '' },
  ] }] : [{ id: 'ordinary', name: 'Ordinary', purpose: 'recommendation', receiptToken: '', continuation: 'exhausted', items: [
    { id: 'ordinary:item', kind: 'title', title: progressTitle('ordinary', 0), receiptToken: '' },
  ] }],
}) as unknown as Bootstrap;

test('Home with no progress shelf yet reads itself once, asks again only while the server shows an older place, and merges quietly', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const withOrdinary = (positionSeconds: number) => ({ ...bootstrap, rows: [...progressBootstrap('watched', positionSeconds).rows, ...progressBootstrap().rows] }) as Bootstrap;
  const answers = [progressBootstrap(), withOrdinary(10), withOrdinary(42)];
  const calls: boolean[] = [];
  const api = { home: async (fresh = false) => { calls.push(fresh); return answers.shift()!; } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  const ordinary = box.get().home.value!.rows[0];
  await home.reconcile({ titleId: 'watched', positionSeconds: 42, finished: false });
  expect(calls).toEqual([false, true, true]);
  expect(box.get().home.value?.rows.map(row => row.id)).toEqual(['continue', 'ordinary']);
  expect(box.get().home.value?.rows[1]).toBe(ordinary);
  expect(box.get().home.value?.rows[0]?.items[0]?.progressSeconds).toBe(42);
  expect(box.get().home.progressRevision).toBe(1);
});

test('a stopped title Home does not show (a track, an audiobook part, a stop below the resume threshold) costs one read, not three', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const calls: boolean[] = [];
  const api = { home: async (fresh = false) => { calls.push(fresh); return progressBootstrap(); } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  await home.reconcile({ titleId: 'part-2', positionSeconds: 42, finished: false });
  expect(calls).toEqual([false, true]);
  expect(box.get().home.progressRevision).toBe(1);
});

const shelfRow = (id: string, positionSeconds: number) => progressBootstrap(id, positionSeconds).rows[0]!;

test('a stopped title already on Home\'s progress shelves re-reads only those shelves, never Home itself', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const homeCalls: boolean[] = [], rowCalls: string[] = [];
  const first = { ...progressBootstrap('film', 10), rows: [...progressBootstrap('film', 10).rows, ...progressBootstrap().rows] } as Bootstrap;
  const api = {
    home: async (fresh = false) => { homeCalls.push(fresh); return first; },
    row: async (id: string) => { rowCalls.push(id); return shelfRow('film', 55); },
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  const ordinary = box.get().home.value!.rows[1];
  await home.reconcile({ titleId: 'film', positionSeconds: 55, finished: false });
  expect(homeCalls).toEqual([false]);
  expect(rowCalls).toEqual(['continue']);
  expect(box.get().home.value!.rows.map(row => row.id)).toEqual(['continue', 'ordinary']);
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(55);
  expect(box.get().home.value!.rows[1]).toBe(ordinary);
  expect(box.get().home.progressRevision).toBe(1);
});

test('a title not on Home\'s shelves yet (it may need a shelf Home does not show) reads Home once', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const homeCalls: boolean[] = [], rowCalls: string[] = [];
  const api = {
    home: async (fresh = false) => { homeCalls.push(fresh); return fresh ? progressBootstrap('audiobook', 30) : progressBootstrap('film', 10); },
    row: async (id: string) => { rowCalls.push(id); return shelfRow('film', 10); },
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  await home.reconcile({ titleId: 'audiobook-part-2', positionSeconds: 30, finished: false });
  expect(homeCalls).toEqual([false, true]);
  expect(rowCalls).toEqual([]);
  expect(box.get().home.progressRevision).toBe(1);
});

test('when the shelf showing the title cannot be read, Home itself is read', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const homeCalls: boolean[] = [];
  const reading = { ...shelfRow('book', 0), id: 'continue-reading' };
  const first = { ...bootstrap, rows: [shelfRow('film', 10), reading] } as unknown as Bootstrap;
  const api = {
    home: async (fresh = false) => { homeCalls.push(fresh); return fresh ? { ...first, rows: [shelfRow('film', 55), reading] } as unknown as Bootstrap : first; },
    row: async (id: string) => { if (id === 'continue') throw new Error('row_not_found'); return reading; },
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  await home.reconcile({ titleId: 'film', positionSeconds: 55, finished: false });
  expect(homeCalls).toEqual([false, true]);
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(55);
});

test('a finished title leaves its emptied shelf; a shelf that cannot be read keeps what it shows', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const nextUp = { ...shelfRow('episode', 0), id: 'next-up', purpose: 'nextUp' };
  const first = { ...bootstrap, rows: [shelfRow('film', 80), nextUp] } as unknown as Bootstrap;
  const api = {
    home: async () => first,
    row: async (id: string) => { if (id === 'next-up') throw new Error('offline'); return { ...shelfRow('film', 0), items: [] }; },
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  const kept = box.get().home.value!.rows[1];
  await home.reconcile({ titleId: 'film', positionSeconds: 0, finished: true });
  expect(box.get().home.value!.rows.map(row => row.id)).toEqual(['next-up']);
  expect(box.get().home.value!.rows[0]).toBe(kept);
});

test('stops in a row share one spaced read: the first runs at once, later ones wait and the newest replaces the rest', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const rowCalls: number[] = [];
  let position = 10;
  const api = { home: async () => progressBootstrap('film', 10), row: async () => { rowCalls.push(Date.now()); return shelfRow('film', position); } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 60);
  await home.ensure();
  position = 20;
  await home.reconcile({ titleId: 'film', positionSeconds: 20, finished: false });
  expect(rowCalls).toHaveLength(1);
  position = 50;
  const waiting = [30, 40, 50].map(seconds => home.reconcile({ titleId: 'film', positionSeconds: seconds, finished: false }));
  await Bun.sleep(5);
  expect(rowCalls).toHaveLength(1);
  await Promise.all(waiting);
  expect(rowCalls).toHaveLength(2);
  expect(rowCalls[1]! - rowCalls[0]!).toBeGreaterThanOrEqual(55);
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(50);
  expect(box.get().home.progressRevision).toBe(2);
});

test('a session reset ends a spaced wait without reading', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let reset = () => {};
  let rows = 0;
  const api = { home: async () => progressBootstrap('film', 10), row: async () => { rows++; return shelfRow('film', 20); } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { reset = fn; }, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 60_000);
  await home.ensure();
  await home.reconcile({ titleId: 'film', positionSeconds: 20, finished: false });
  const waiting = home.reconcile({ titleId: 'film', positionSeconds: 30, finished: false });
  session.epoch++; reset();
  await waiting;
  expect(rows).toBe(1);
});

test('music and photo stops leave Home alone; video, audiobook, podcast and undescribed titles reconcile', () => {
  expect(reconcilesHome('music')).toBe(false);
  expect(reconcilesHome('photo')).toBe(false);
  for (const media of ['video', 'audiobook', 'podcast', 'book', undefined] as const) expect(reconcilesHome(media)).toBe(true);
});

test('a newer stop supersedes the in-flight Home reconcile', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let reset = () => {};
  let firstFresh = true;
  let olderReading!: () => void;
  const olderStarted = new Promise<void>(resolve => { olderReading = resolve; });
  const api = { home: (fresh = false, signal?: AbortSignal) => {
    if (!fresh) return Promise.resolve(progressBootstrap());
    if (firstFresh) {
      firstFresh = false;
      olderReading();
      return new Promise<Bootstrap>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    return Promise.resolve(progressBootstrap('newer', 70));
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { reset = fn; }, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  const older = home.reconcile({ titleId: 'older', positionSeconds: 20, finished: false });
  await olderStarted;
  const newer = home.reconcile({ titleId: 'newer', positionSeconds: 70, finished: false });
  await Promise.all([older, newer]);
  expect(box.get().home.value?.rows[0]?.items[0]?.id).toBe('newer');
  expect(box.get().home.progressRevision).toBe(1);
  reset();
});

test('a session reset cancels Home progress reconciliation and drops its answer', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let reset = () => {};
  const api = { home: (fresh = false, signal?: AbortSignal) => fresh
    ? new Promise<Bootstrap>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))
    : Promise.resolve(progressBootstrap()) };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { reset = fn; }, negotiate: async () => {}, ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1);
  await home.ensure();
  const reading = home.reconcile({ titleId: 'watched', positionSeconds: 42, finished: false });
  await Promise.resolve();
  session.epoch++; reset();
  await reading;
  expect(box.get().home).toEqual(initialHome);
});

test('reading progress re-reads the progress shelves once and advances the library revision', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const fresh: boolean[] = [];
  const api = { home: async (value = false) => { fresh.push(value); return bootstrap; } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check: () => {} };
  const home = new Home(box, session as unknown as Session, () => 640, 5);
  await home.ensure();
  // A book's place is a locator, not a position: nothing to wait for, the server's answer stands.
  await home.refreshProgress();
  expect(fresh).toEqual([false, true]);
  expect(box.get().home.progressRevision).toBe(1);
});

test('the library list never waits on probing a server for library views (a collections read that can take tens of seconds)', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let release!: () => void;
  const probe = new Promise<void>(resolve => { release = resolve; });
  const probed: string[] = [];
  const api = {
    libraries: async () => ({ items: [{ id: 'live', name: 'Live', kind: 'live', artwork: [] }, { id: 'movies', name: 'Movies', kind: 'movies', artwork: [] }], continuation: 'exhausted' }),
    probeLibraryViews: (id: string) => { probed.push(id); return probe; },
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, ready: async () => ({ adapter: api, images: async () => ({ origin: 'https://fixture.test' }) }), check: () => {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.libraries();
  const listed = box.get().libraries;
  expect(listed.load).toBe('ready');
  expect(listed.value?.map(library => library.id)).toEqual(['live', 'movies']);
  expect(probed).toEqual(['movies']);
  // Once the probe answers, the same list is published again so library pages learn what they can show.
  release();
  await probe; await Promise.resolve();
  expect(box.get().libraries.value).not.toBe(listed.value);
  expect(box.get().libraries.value).toEqual(listed.value);
});

test('a Home that answers after an outage brings the library list back with it', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let away = true, lists = 0;
  const answer = <T>(value: T) => { if (away) throw new Error('offline'); return value; };
  const api = {
    libraries: async () => { lists++; return answer({ items: [{ id: 'movies', name: 'Movies', kind: 'movies', artwork: [] }], continuation: 'exhausted' }); },
    home: async () => answer(bootstrap),
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => ({ origin: 'https://fixture.test' }) }), check: () => {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await Promise.all([home.load(), home.libraries()]);
  expect([box.get().home.load, box.get().libraries.load]).toEqual(['failed', 'failed']);
  await home.load();
  expect(lists).toBe(1);
  away = false;
  await home.load();
  while (box.get().libraries.load === 'loading') await Promise.resolve();
  expect(box.get().libraries.value?.map(library => library.id)).toEqual(['movies']);
  await home.load();
  expect(lists).toBe(2);
});

test("libraries listed before the server's features are known choose by class, then again by the server's word", async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const library = (id: string, media: string | undefined, kind: string, experience?: string) => ({ id, name: id, kind, ...(media ? { media } : {}), artwork: [], ...(experience ? { experience } : {}) });
  const features = { libraryExperiences: { available: true, experiences: ['watch', 'listen', 'read', 'gallery', 'live'] } };
  const api = {
    libraries: async () => ({ items: [library('music', 'music', 'mixed', 'watch'), library('books', 'audiobook', 'mixed', 'listen'), library('photos', 'photo', 'mixed'),
      library('tv', undefined, 'live'), library('odd', 'video', 'movies', 'karaoke')], continuation: 'exhausted' }),
    home: async () => ({ ...bootstrap, capabilities: { ...bootstrap.capabilities, features } }),
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, features: undefined as unknown, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => ({ origin: 'https://fixture.test' }) }), check: () => {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  const chosen = () => box.get().libraries.value?.map(l => [l.id, l.experience]);
  await home.libraries();
  expect(chosen()).toEqual([['music', 'listen'], ['books', 'listen'], ['photos', 'gallery'], ['tv', 'live'], ['odd', 'watch']]);
  await home.ensure();
  expect(chosen()).toEqual([['music', 'watch'], ['books', 'listen'], ['photos', 'gallery'], ['tv', 'live'], ['odd', 'watch']]);
  // Listed again with the features known, the server's word stands from the start.
  await home.libraries();
  expect(chosen()).toEqual([['music', 'watch'], ['books', 'listen'], ['photos', 'gallery'], ['tv', 'live'], ['odd', 'watch']]);
});

test('ambient Home reads are throttled per session and confirmed writes bypass the throttle', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const reads: boolean[] = [];
  const api = { home: async (fresh = false) => { reads.push(fresh); return bootstrap; } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.refresh('ambient');
  expect(reads).toEqual([]);
  await home.ensure();
  const time = Date.now() + 61_000;
  const old = box.get().home;
  await Promise.all([home.refresh('ambient', time), home.refresh('ambient', time)]);
  await home.refresh('ambient', time + 59_999);
  expect(reads).toEqual([false, true]);
  expect(box.get().home).toBe(old);
  await home.refresh('ambient', time + 60_000);
  await home.refresh('mutation', time + 60_001);
  expect(reads).toEqual([false, true, true, true]);
});

test('Home reads follow the watchlist, and a return to the app has a held list read again', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle(), watchlist: { revision: 0 } } as unknown as VelaState);
  let watchlist: unknown = { count: 0 };
  const api = { home: async () => ({ ...bootstrap, watchlist }) };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.ensure();
  expect(box.get().watchlist).toEqual({ count: 0, revision: 0 });
  // A title added on another device: the next ambient read shows the tab.
  watchlist = { any: true };
  const time = Date.now() + 61_000;
  await home.refresh('ambient', time);
  expect(box.get().watchlist).toEqual({ any: true, revision: 1 });
  // The page's own change already told it; the read that confirms it does not ask again.
  watchlist = { count: 2 };
  await home.refresh('mutation', time + 1);
  expect(box.get().watchlist).toEqual({ count: 2, revision: 1 });
  // A server that says nothing changes nothing.
  watchlist = undefined;
  await home.refresh('ambient', time + 61_000);
  expect(box.get().watchlist).toEqual({ count: 2, revision: 1 });
});

test('a failed ambient Home read holds the next one off only briefly', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let offline = false, asked = false;
  const api = { home: async () => {
    asked = true;
    if (offline) throw new TypeError('Network request failed');
    return bootstrap;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, undefined, undefined, undefined, async () => {});
  const readsAt = async (time: number) => { asked = false; await home.refresh('ambient', time); return asked; };
  // The clock stands still, so the failure is at the read's start.
  setSystemTime(Date.now());
  try {
    await home.ensure();
    const old = box.get().home;
    const time = Date.now() + 61_000;
    // The device woke before its network: the read fails, Home stays as shown.
    offline = true;
    expect(await readsAt(time)).toBe(true);
    expect(box.get().home).toBe(old);
    offline = false;
    expect(await readsAt(time + HOME_REFRESH_FAILURE_FLOOR_MS - 1)).toBe(false);
    expect(await readsAt(time + HOME_REFRESH_FAILURE_FLOOR_MS)).toBe(true);
    // A read that answered still spaces the next one.
    const answered = time + HOME_REFRESH_FAILURE_FLOOR_MS;
    expect(await readsAt(answered + HOME_REFRESH_SPACING_MS - 1)).toBe(false);
    expect(await readsAt(answered + HOME_REFRESH_SPACING_MS)).toBe(true);
  } finally {
    setSystemTime();
  }
});

test('a slow failed ambient Home read holds the next one off for the floor counted from its failure', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const failing = Promise.withResolvers<Bootstrap>(), asking = Promise.withResolvers<void>();
  let holding = false, asked = false;
  const api = { home: async () => {
    asked = true;
    if (!holding) return bootstrap;
    holding = false;
    asking.resolve();
    return failing.promise;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, undefined, undefined, undefined, async () => {});
  const readsAt = async (time: number) => { asked = false; await home.refresh('ambient', time); return asked; };
  const start = Date.now();
  try {
    setSystemTime(start);
    await home.ensure();
    const time = start + 61_000;
    setSystemTime(time);
    holding = true;
    const refreshing = home.refresh('ambient', time);
    await asking.promise;
    // The read takes 20 s to fail.
    const failedAt = time + 20_000;
    setSystemTime(failedAt);
    failing.reject(new VelaError({ class: 'request', code: 'bad_request', message: 'refused', retry: { allowed: false } }, 400));
    await refreshing;
    expect(await readsAt(failedAt + HOME_REFRESH_FAILURE_FLOOR_MS - 1)).toBe(false);
    expect(await readsAt(failedAt + HOME_REFRESH_FAILURE_FLOOR_MS)).toBe(true);
  } finally {
    setSystemTime();
  }
});

test('a failed ambient Home read leaves the spacing of a load started meanwhile alone', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const ambient = Promise.withResolvers<Bootstrap>(), asking = Promise.withResolvers<void>();
  let asked = false, holding = false;
  const api = { home: async () => {
    asked = true;
    if (!holding) return bootstrap;
    holding = false;
    asking.resolve();
    return ambient.promise;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  const start = Date.now();
  try {
    setSystemTime(start);
    await home.ensure();
    // The ambient read and a load start in the same millisecond; the load answers, the ambient read fails.
    const time = start + 61_000;
    setSystemTime(time);
    holding = true;
    const refreshing = home.refresh('ambient', time);
    await asking.promise;
    await home.load();
    ambient.reject(new Error('Network unavailable'));
    await refreshing;
    asked = false;
    await home.refresh('ambient', time + HOME_REFRESH_FAILURE_FLOOR_MS);
    expect(asked).toBe(false);
  } finally {
    setSystemTime();
  }
});

test('an ambient Home read that moves a progress shelf tells library pages, and one that renews ids or other rows does not', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  let position = 10, renewed = 0, suggested = 'ordinary';
  const api = { home: async () => {
    const shelf = progressBootstrap('film', position).rows[0]! as { items: object[] };
    const other = progressBootstrap().rows[0]!;
    return { ...bootstrap, rows: [
      { ...shelf, id: `continue-${renewed}`, receiptToken: `receipt-${renewed}`,
        ...(renewed ? { continuation: 'more', nextCursor: `cursor-${renewed}` } : {}),
        items: shelf.items.map(item => ({ ...item, receiptToken: `receipt-${renewed}` })) },
      { ...other, items: [{ id: `${suggested}:item`, kind: 'title', title: progressTitle(suggested, 0), receiptToken: '' }] },
    ] } as unknown as Bootstrap;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.ensure();
  expect(box.get().home.progressRevision).toBe(0);
  const time = Date.now() + 61_000;
  // The server renewed the shelf's id, receipts and cursor; nobody watched anything.
  renewed = 1;
  await home.refresh('ambient', time);
  expect(box.get().home.value!.rows[0]!.id).toBe('continue-1');
  expect(box.get().home.progressRevision).toBe(0);
  // A new ranking leaves the recommendation already on screen in place.
  suggested = 'other';
  await home.refresh('ambient', time + HOME_REFRESH_SPACING_MS);
  expect(box.get().home.value!.rows[1]!.items[0]!.id).toBe('ordinary');
  expect(box.get().home.progressRevision).toBe(0);
  // Watched further on another device.
  position = 42;
  await home.refresh('ambient', time + 2 * HOME_REFRESH_SPACING_MS);
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(42);
  expect(box.get().home.progressRevision).toBe(1);
});

test('an ambient Home read that a newer load overtook neither publishes nor tells library pages', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const ambient = Promise.withResolvers<Bootstrap>(), asking = Promise.withResolvers<void>();
  let position = 10;
  const api = { home: async (fresh = false) => {
    if (!fresh) return progressBootstrap('film', position);
    asking.resolve();
    return ambient.promise;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.ensure();
  const refreshing = home.refresh('ambient', Date.now() + 61_000);
  await asking.promise;
  position = 42;
  await home.load();
  const revision = box.get().home.progressRevision;
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(42);
  // The older ambient answer lands after the load's.
  ambient.resolve(progressBootstrap('film', 20));
  await refreshing;
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(42);
  expect(box.get().home.progressRevision).toBe(revision);
});

test('a confirmed stop read while an older ambient Home read is in flight publishes, and the older answer does not', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const ambient = Promise.withResolvers<Bootstrap>(), asking = Promise.withResolvers<void>();
  const api = {
    home: async (fresh = false) => {
      if (!fresh) return progressBootstrap('film', 10);
      asking.resolve();
      return ambient.promise;
    },
    row: async () => shelfRow('film', 42),
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, HOME_SLOW_MS, 1, 0);
  await home.ensure();
  const refreshing = home.refresh('ambient', Date.now() + 61_000);
  await asking.promise;
  await home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(42);
  expect(box.get().home.progressRevision).toBe(1);
  ambient.resolve(progressBootstrap('film', 20));
  await refreshing;
  expect(box.get().home.value!.rows[0]!.items[0]!.progressSeconds).toBe(42);
  expect(box.get().home.progressRevision).toBe(1);
});

/** Home showing `film` at 10 (or `first`), with an ambient read, a load and a shelf read each held until the test lets it answer. */
function interleaving(reconcileSpacingMs = 0, clock = { now: 0 }, first: Bootstrap = progressBootstrap('film', 10)) {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const gate = () => ({ answer: Promise.withResolvers<unknown>(), asked: Promise.withResolvers<void>() });
  type Gate = ReturnType<typeof gate>;
  const gates: Record<'ambient' | 'load' | 'shelf' | 'page', Gate[]> = { ambient: [], load: [], shelf: [], page: [] };
  let loads = 0;
  const take = (list: Gate[]) => {
    const next = gate();
    list.push(next);
    next.asked.resolve();
    return next.answer.promise;
  };
  const api = {
    home: async (fresh = false) => {
      if (fresh) return take(gates.ambient) as Promise<Bootstrap>;
      return loads++ ? take(gates.load) as Promise<Bootstrap> : first;
    },
    row: async () => take(gates.shelf),
    rows: async () => take(gates.page),
  };
  let resets: () => void = () => {};
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { resets = fn; }, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} } as unknown as Session;
  const home = new Home(box, session, () => 640, HOME_SLOW_MS, 1, reconcileSpacingMs, undefined, () => clock.now);
  guardHome(box, home);
  /** A new session (sign-out, a server switch). */
  const reset = () => { (session as unknown as { epoch: number }).epoch++; resets(); };
  const progress = () => box.get().home.value!.rows[0]!.items[0]!.progressSeconds;
  /** Settles `work` unless it asks the server for a read of `kind` first; returns that read, if it asked. */
  const askedOrDone = async (kind: keyof typeof gates, work: Promise<void>) => {
    let done = false;
    void work.then(() => { done = true; });
    const before = gates[kind].length;
    while (!done && gates[kind].length === before) await new Promise(resolve => setTimeout(resolve, 0));
    return gates[kind][before]?.answer;
  };
  /** The nth read of a kind once it has asked the server. */
  const asked = async (kind: keyof typeof gates, n = 0) => {
    while (!gates[kind][n]) await new Promise(resolve => setTimeout(resolve, 0));
    await gates[kind][n]!.asked.promise;
    return gates[kind][n]!.answer;
  };
  /** Lets every read that is ready to start ask the server. */
  const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setTimeout(resolve, 0)); };
  /** Whether a read of `kind` beyond the first `count` was asked. */
  const askedBeyond = (kind: keyof typeof gates, count: number) => gates[kind].length > count;
  const requested = async (kind: keyof typeof gates, n = 0) => {
    for (let step = 0; !gates[kind][n] && step < 100; step++) await Promise.resolve();
    if (!gates[kind][n]) throw new Error(`Missing ${kind} request ${n}`);
    return gates[kind][n]!.answer;
  };
  return { box, home, session, progress, asked, requested, askedOrDone, reset, settle, askedBeyond, clock };
}

test('a stop shown before an older ambient Home read lands stays, whether or not its reconcile has published', async () => {
  const f = interleaving();
  await f.home.ensure();
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.asked('ambient');
  // Playback stops at 42: shown at once, then confirmed by reading the shelf.
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  ambient.resolve(progressBootstrap('film', 20));
  await refreshing;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(0);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('a load that read before a confirmed stop published does not replace it', async () => {
  const f = interleaving();
  await f.home.ensure();
  const loading = f.home.load();
  const load = await f.asked('load');
  // The shelf read answers 42 and the reconcile publishes, while the load is still out.
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  (await f.asked('shelf')).resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  load.resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.load).toBe('ready');
});

test('a load started while a confirmed stop is read does not discard it, and a failed load leaves it standing', async () => {
  const f = interleaving();
  await f.home.ensure();
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  const load = await f.asked('load');
  load.reject(new VelaError({ class: 'request', code: 'bad_request', message: 'refused', retry: { allowed: false } }, 400));
  await loading;
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('a superseded ambient Home read does not adopt the capabilities it brought', async () => {
  const f = interleaving();
  await f.home.ensure();
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.asked('ambient');
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  ambient.resolve({ ...progressBootstrap('film', 20), capabilities: { skins: [], features: { extras: { available: true } } } } as unknown as Bootstrap);
  await refreshing;
  expect((f.session as unknown as { features?: Record<string, { available?: boolean }> }).features?.extras?.available).not.toBe(true);
});

test('an ambient Home read is revoked when a stop is shown', async () => {
  const f = interleaving();
  await f.home.ensure();
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.asked('ambient');
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  ambient.resolve(withOther(20));
  await refreshing;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue']);
  expect(extrasAdopted(f.session)).toBe(false);
  expect(f.box.get().home.progressRevision).toBe(0);
});

test('an ambient Home read that would start while a stop waits for its reconcile reads nothing; the stop stands', async () => {
  // Reconciles are spaced by 50 ms here, and the clock stands still, so the second stop waits
  // for its read until the test moves the clock on.
  const f = interleaving(50);
  const start = Date.now();
  setSystemTime(start);
  try {
    await f.home.ensure();
    const first = f.home.reconcile({ titleId: 'film', positionSeconds: 10, finished: false });
    (await f.asked('shelf')).resolve(shelfRow('film', 10));
    await first;
    f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
    const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
    const refreshing = f.home.refresh('ambient', start + 61_000);
    const ambient = await f.askedOrDone('ambient', refreshing);
    // Had it asked, the server would still answer with the old place.
    ambient?.resolve(progressBootstrap('film', 20));
    await refreshing;
    expect(ambient).toBeUndefined();
    expect(f.progress()).toBe(42);
    setSystemTime(start + 50);
    (await f.asked('shelf', 1)).resolve(shelfRow('film', 42));
    await reconciling;
    expect(f.progress()).toBe(42);
  } finally {
    setSystemTime();
  }
});

test('a reconcile left over from an earlier session does not hold back the new session\'s ambient reads', async () => {
  const f = interleaving();
  await f.home.ensure();
  void f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  // The viewer signs out while the shelf read is still out; the new session reads Home.
  f.reset();
  const loading = f.home.ensure();
  (await f.asked('load')).resolve(progressBootstrap('film', 30));
  await loading;
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.askedOrDone('ambient', refreshing);
  ambient?.resolve(progressBootstrap('film', 35));
  await refreshing;
  expect(ambient).toBeDefined();
  expect(f.progress()).toBe(35);
  shelf.resolve(shelfRow('film', 42));
});

test('a stop in a new session is read at once, not behind the earlier session\'s unfinished reconcile', async () => {
  const f = interleaving();
  await f.home.ensure();
  void f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const old = await f.asked('shelf');
  f.reset();
  const loading = f.home.ensure();
  (await f.asked('load')).resolve(progressBootstrap('film', 30));
  await loading;
  // The new viewer stops at 50 while the old session's shelf read is still out.
  f.home.watched({ titleId: 'film', positionSeconds: 50, finished: false });
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 50, finished: false });
  await f.settle();
  const read = f.askedBeyond('shelf', 1);
  expect(read).toBe(true);
  if (read) {
    (await f.asked('shelf', 1)).resolve(shelfRow('film', 50));
    await reconciling;
    // Settled, the new session reads ambiently again.
    const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
    const ambient = await f.askedOrDone('ambient', refreshing);
    ambient?.resolve(progressBootstrap('film', 50));
    await refreshing;
    expect(ambient).toBeDefined();
  }
  expect(f.progress()).toBe(50);
  old.resolve(shelfRow('film', 42));
});

test('an ambient Home read that lands before a newer load still publishes nothing; the load publishes', async () => {
  const f = interleaving();
  await f.home.ensure();
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.asked('ambient');
  const loading = f.home.load();
  const load = await f.asked('load');
  ambient.resolve(progressBootstrap('film', 20));
  await refreshing;
  expect(f.progress()).toBe(10);
  expect(f.box.get().home.progressRevision).toBe(0);
  load.resolve(progressBootstrap('film', 30));
  await loading;
  expect(f.progress()).toBe(30);
});

test('a load started after a stop that answers after the reconcile published keeps the reconciled Home', async () => {
  const f = interleaving();
  await f.home.ensure();
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  const load = await f.asked('load');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  load.resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.load).toBe('ready');
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('a mutation refresh that overlaps an ambient read publishes its own answer, and the ambient one is dropped', async () => {
  const f = interleaving();
  await f.home.ensure();
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.asked('ambient');
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient', 1)).resolve(progressBootstrap('film', 30));
  await mutating;
  expect(f.progress()).toBe(30);
  ambient.resolve(progressBootstrap('film', 20));
  await refreshing;
  expect(f.progress()).toBe(30);
});

test('a load a stop superseded does not adopt the capabilities it brought', async () => {
  const f = interleaving();
  await f.home.ensure();
  const loading = f.home.load();
  const load = await f.asked('load');
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  load.resolve({ ...progressBootstrap('film', 20), capabilities: { skins: [], features: { extras: { available: true } } } } as unknown as Bootstrap);
  await loading;
  expect(f.progress()).toBe(42);
  expect((f.session as unknown as { features?: Record<string, { available?: boolean }> }).features?.extras?.available).not.toBe(true);
});

/** Home with `film` at `positionSeconds` on Continue, then an ordinary row `other`; `extras` offered. */
const withOther = (positionSeconds: number, other = 'other') => ({
  ...progressBootstrap('film', positionSeconds),
  rows: [...progressBootstrap('film', positionSeconds).rows, { id: other, name: 'Other', purpose: 'recommendation', receiptToken: '', continuation: 'exhausted', items: [
    { id: `${other}:item`, kind: 'title', title: progressTitle(other, 0), receiptToken: '' },
  ] }],
  capabilities: { skins: [], features: { extras: { available: true } } },
}) as unknown as Bootstrap;
/** Home with `film` at `positionSeconds`, last viewed (the server's word) at `lastViewedAt`. */
const viewedBootstrap = (positionSeconds: number, lastViewedAt: string) => {
  const value = progressBootstrap('film', positionSeconds) as unknown as { rows: { items: { title: { watch: Record<string, unknown> } }[] }[] };
  value.rows[0]!.items[0]!.title.watch = { ...value.rows[0]!.items[0]!.title.watch, lastViewedAt };
  return value as unknown as Bootstrap;
};
const refused = () => new VelaError({ class: 'request', code: 'bad_request', message: 'refused', retry: { allowed: false } }, 400);
const extrasAdopted = (session: Session) => (session as unknown as { features?: Record<string, { available?: boolean }> }).features?.extras?.available === true;

test('a load started after an acknowledged stop keeps the stop until its reconcile settles, and takes its other rows and capabilities', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  // The server's feed lags behind the stop it acknowledged.
  (await f.asked('load')).resolve(withOther(20));
  await loading;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue', 'other']);
  expect(extrasAdopted(f.session)).toBe(true);
  expect(f.box.get().home.load).toBe('ready');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('when an acknowledged stop\'s reconcile fails, the stop stays on show and the next read shows the server\'s answer', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(42);
  // Neither the shelf nor Home itself can be read: the reconcile gives up.
  shelf.reject(refused());
  (await f.asked('ambient')).reject(refused());
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(0);
  // The stop is no longer held: the next read publishes what the server says.
  const again = f.home.load();
  (await f.asked('load', 1)).resolve(progressBootstrap('film', 20));
  await again;
  expect(f.progress()).toBe(20);
});

/** A newer Home with a row `latest` and, when given, a Continue shelf holding those titles at those places. */
const newerHome = (...continuing: [string, number][]) => ({
  ...bootstrap,
  rows: [
    ...(continuing.length ? [{ id: 'continue', name: 'Continue Watching', purpose: 'continue', receiptToken: '', continuation: 'exhausted',
      items: continuing.map(([id, at]) => ({ id: `entry:${id}`, kind: 'title', title: progressTitle(id, at), receiptToken: '' })) }] : []),
    { id: 'latest', name: 'Latest', purpose: 'recommendation', receiptToken: '', continuation: 'exhausted', items: [
      { id: 'latest:item', kind: 'title', title: progressTitle('latest', 0), receiptToken: '' },
    ] },
  ],
}) as unknown as Bootstrap;
/**
 * A first stop of `film` (not on Home) at 42 whose full Home reconcile is held while a newer load
 * publishes `newer` (none: no load). The reconcile then answers `answer` (`film` at 42 on Continue
 * and a stale row `stale`), or fails. `change` is confirmed before or after the load publishes.
 */
async function firstStopUnderNewerLoad(newer: Bootstrap | undefined, options: { answer?: unknown; fails?: boolean;
  change?: Change; changeBeforeLoad?: boolean; stop?: Watched; onShelf?: boolean; first?: Bootstrap; between?: (f: ReturnType<typeof interleaving>) => void } = {}) {
  // On the shelf path Home shows `film` at 10 on Continue, so the reconcile reads that shelf alone.
  const f = interleaving(0, { now: 0 }, options.first ?? (options.onShelf ? progressBootstrap('film', 10) : progressBootstrap()));
  await f.home.ensure();
  const stop = options.stop ?? { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const fresh = await f.asked(options.onShelf ? 'shelf' : 'ambient');
  if (options.change && options.changeBeforeLoad) f.home.changed('film', options.change);
  if (newer) {
    const loading = f.home.load();
    (await f.asked('load')).resolve(newer);
    await loading;
  }
  const loaded = f.box.get().home;
  if (options.change && !options.changeBeforeLoad) f.home.changed('film', options.change);
  options.between?.(f);
  if (options.fails) fresh.reject(refused());
  else fresh.resolve(options.answer ?? (options.onShelf ? shelfRow('film', 42) : withOther(42, 'stale')));
  await reconciling;
  const rows = f.box.get().home.value!.rows;
  const continuing = rows.filter(row => row.purpose === 'continue').flatMap(row => row.items.filter(card => card.id === 'film'));
  return { f, loaded, rows, continuing };
}
const shelves = (rows: readonly { id: string; items: { id: string }[] }[]) => rows.map(row => [row.id, row.items.map(card => card.id)]);

test('a first stop whose full reconcile a newer load overtook joins that load\'s Continue shelf once, at the confirmed place, and keeps its other rows', async () => {
  const { f, loaded, rows, continuing } = await firstStopUnderNewerLoad(newerHome(['elsewhere', 5]));
  expect(shelves(loaded.value!.rows)).toEqual([['continue', ['elsewhere']], ['latest', ['latest']]]);
  // The title the server confirmed is on Continue at 42; the newer load's rows stay, the stale layout does not come back.
  expect(shelves(rows)).toEqual([['continue', ['film', 'elsewhere']], ['latest', ['latest']]]);
  expect(continuing.map(card => card.progressSeconds)).toEqual([42]);
  expect(rows[0]!.items[1]).toBe(loaded.value!.rows[0]!.items[0]);
  expect(rows[1]).toBe(loaded.value!.rows[1]);
  expect(f.box.get().home.progressRevision).toBe(loaded.progressRevision + 1);
});

test('a first stop whose full reconcile a newer load with no Continue shelf overtook brings the shelf back with that title alone', async () => {
  const { f, loaded, rows, continuing } = await firstStopUnderNewerLoad(newerHome());
  expect(shelves(loaded.value!.rows)).toEqual([['latest', ['latest']]]);
  expect(shelves(rows)).toEqual([['continue', ['film']], ['latest', ['latest']]]);
  expect(rows[0]!.continuation).toBe('exhausted');
  expect(continuing.map(card => card.progressSeconds)).toEqual([42]);
  expect(rows[1]).toBe(loaded.value!.rows[0]);
  expect(f.box.get().home.progressRevision).toBe(loaded.progressRevision + 1);
});

test('a first stop a newer load already shows on Continue is not added twice', async () => {
  const { f, loaded, rows, continuing } = await firstStopUnderNewerLoad(newerHome(['film', 20], ['elsewhere', 5]));
  expect(shelves(rows)).toEqual([['continue', ['film', 'elsewhere']], ['latest', ['latest']]]);
  expect(continuing.map(card => card.progressSeconds)).toEqual([42]);
  expect(f.box.get().home.progressRevision).toBe(loaded.progressRevision + 1);
});

test('a first stop joins a newer load\'s Continue shelf whose id the server re-minted, as one card on one shelf', async () => {
  const newer = newerHome(['elsewhere', 5]) as unknown as { rows: { id: string }[] };
  newer.rows[0]!.id = 'continue-2';
  const { rows, continuing } = await firstStopUnderNewerLoad(newer as unknown as Bootstrap);
  expect(shelves(rows)).toEqual([['continue-2', ['film', 'elsewhere']], ['latest', ['latest']]]);
  expect(continuing.map(card => card.progressSeconds)).toEqual([42]);
});

test('a first stop the reconcile\'s read shows only as a hero or on another row is not put on Continue', async () => {
  const title = progressTitle('film', 42);
  const hero = { heroes: [{ title, reason: 'resume', action: { kind: 'resume', titleId: 'film' }, receiptToken: '' }] };
  const stale = withOther(42, 'stale') as unknown as { rows: unknown[] };
  const answers = {
    hero: { ...stale, ...hero, rows: stale.rows.slice(1) },
    row: { ...stale, rows: [{ ...(stale.rows[0] as object), id: 'picks', name: 'Picks', purpose: 'recommendation' }, ...stale.rows.slice(1)] },
  };
  for (const [name, answer] of Object.entries(answers)) {
    const { f, loaded, rows, continuing } = await firstStopUnderNewerLoad(newerHome(['elsewhere', 5]), { answer: answer as unknown as Bootstrap });
    expect({ name, continuing, rows: shelves(rows) }).toEqual({ name, continuing: [], rows: shelves(loaded.value!.rows) });
    // The reconcile did answer (and was not refused): it tells library pages.
    expect({ name, revision: f.box.get().home.progressRevision }).toEqual({ name, revision: loaded.progressRevision + 1 });
  }
});

test('a first stop taken off Continue or marked since the stop is not brought back by its overtaken reconcile', async () => {
  for (const change of [{ continueWatching: false }, { played: true }, { played: false }] as Change[]) {
    for (const changeBeforeLoad of [false, true]) {
      for (const [newer, expected] of [
        [newerHome(['elsewhere', 5]), [['continue', ['elsewhere']], ['latest', ['latest']]]],
        [newerHome(), [['latest', ['latest']]]],
        [undefined, [['ordinary', ['ordinary']]]],
      ] as const) {
        const { rows, continuing } = await firstStopUnderNewerLoad(newer, { change, changeBeforeLoad });
        const at = { change, changeBeforeLoad, newer: !!newer };
        expect({ at, continuing, rows: shelves(rows) }).toEqual({ at, continuing: [], rows: expected as unknown as (string | string[])[][] });
      }
    }
  }
});

/** `value` (a Home answer or a shelf) with `film` played: at 0, last viewed at `lastViewedAt` when given. */
function filmPlayed<T>(value: T, lastViewedAt?: string): T {
  const copy = structuredClone(value) as unknown as { rows?: { items: { title: { id: string; watch: Record<string, unknown> } }[] }[]; items?: { title: { id: string; watch: Record<string, unknown> } }[] };
  for (const item of [...(copy.items ?? []), ...(copy.rows ?? []).flatMap(row => row.items)]) {
    if (item.title.id === 'film') item.title.watch = { ...item.title.watch, positionSeconds: 0, played: true, ...(lastViewedAt ? { lastViewedAt } : {}) };
  }
  return copy as unknown as T;
}
const finishedStop = { titleId: 'film', positionSeconds: 100, finished: true };
const datedStop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
/** A newer Home that omits `film` from Continue and shows it finished (or reset: `played` false) elsewhere (on `latest`), dated after the stop. */
const finishedElsewhere = (played = true) => {
  const value = newerHome(['elsewhere', 5]) as unknown as { rows: { items: unknown[] }[] };
  value.rows[1]!.items.push({ id: 'latest:film', kind: 'title', title: { ...progressTitle('film', 0), watch: { positionSeconds: 0, played, favorite: false, watchlisted: false, lastViewedAt: '2026-12-11T11:00:00Z' } }, receiptToken: '' });
  return value as unknown as Bootstrap;
};

test('a finished title that an overtaken reconcile still lists on Continue is not brought back, by its own stop, another device, a newer local finish or the read itself, nor one reset elsewhere', async () => {
  const seen: [string, unknown][] = [];
  for (const onShelf of [false, true]) {
    const cases = {
      // The stop itself finished the film; the read still lists it on Continue, played at 0.
      ownFinish: { stop: finishedStop, newer: newerHome(['elsewhere', 5]), answer: filmPlayed(onShelf ? shelfRow('film', 0) : withOther(0, 'stale')) },
      // Another device finished it: the newer load shows it played, dated later, on another row.
      elsewhere: { stop: datedStop, newer: finishedElsewhere(), answer: undefined },
      // A newer local stop finishes it before its own reconcile asks.
      newerFinish: { stop: undefined, newer: newerHome(['elsewhere', 5]), answer: undefined,
        between: (f: ReturnType<typeof interleaving>) => f.home.watched(finishedStop) },
      // Another device reset it to the start (not played), dated after the stop.
      resetElsewhere: { stop: datedStop, newer: finishedElsewhere(false), answer: undefined },
      // The read itself lists it on Continue played at 0, dated after the stop.
      readFinish: { stop: datedStop, newer: newerHome(['elsewhere', 5]),
        answer: filmPlayed(onShelf ? shelfRow('film', 42) : withOther(42, 'stale'), '2026-12-11T11:00:00Z') },
    };
    for (const [name, { stop, newer, answer, ...rest }] of Object.entries(cases)) {
      const { rows } = await firstStopUnderNewerLoad(newer, { onShelf, stop, answer, ...rest });
      seen.push([`${name}${onShelf ? ' (shelf read)' : ''}`, shelves(rows.filter(row => row.purpose === 'continue'))]);
    }
  }
  expect(seen).toEqual(seen.map(([name]) => [name, [['continue', ['elsewhere']]]]));
});

test('a stop at zero seconds that the overtaken reconcile lists on Continue still joins it', async () => {
  const seen: [boolean, unknown][] = [];
  for (const onShelf of [false, true]) {
    const stop = { titleId: 'film', positionSeconds: 0, finished: false };
    const { rows } = await firstStopUnderNewerLoad(newerHome(['elsewhere', 5]), { onShelf, stop, answer: onShelf ? shelfRow('film', 0) : withOther(0, 'stale') });
    seen.push([onShelf, rows.filter(row => row.purpose === 'continue').map(row => row.items.map(card => [card.id, card.progressSeconds, card.played]))]);
  }
  expect(seen).toEqual([false, true].map(onShelf => [onShelf, [[['film', 0, false], ['elsewhere', 5, false]]]]));
});

test('a Continue shelf a shelf-read reconcile brings back stands where Home showed it, among the newer load\'s rows', async () => {
  const first = { ...bootstrap, rows: [...progressBootstrap().rows, ...progressBootstrap('film', 10).rows] } as unknown as Bootstrap;
  const { rows, continuing } = await firstStopUnderNewerLoad(newerHome(), { onShelf: true, first });
  expect(shelves(rows)).toEqual([['latest', ['latest']], ['continue', ['film']]]);
  expect(continuing.map(card => card.progressSeconds)).toEqual([42]);
});

test('a first stop whose overtaken reconcile fails adds nothing to the newer load\'s rows', async () => {
  const { f, loaded, rows, continuing } = await firstStopUnderNewerLoad(newerHome(['elsewhere', 5]), { fails: true });
  expect(continuing).toEqual([]);
  expect(rows).toBe(loaded.value!.rows);
  expect(f.box.get().home.progressRevision).toBe(loaded.progressRevision);
});

test('a stop read on its shelf, which a newer load dropped, joins that load\'s Continue shelf once', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(newerHome(['elsewhere', 5]));
  await loading;
  const loaded = f.box.get().home;
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  const rows = f.box.get().home.value!.rows;
  expect(shelves(rows)).toEqual([['continue', ['film', 'elsewhere']], ['latest', ['latest']]]);
  expect(rows[0]!.items[0]!.progressSeconds).toBe(42);
  expect(rows[1]).toBe(loaded.value!.rows[1]);
  expect(f.box.get().home.progressRevision).toBe(loaded.progressRevision + 1);
});

test('PR 168: a newer load overtakes reconcile for two confirmed first stops', async () => {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const first = { titleId: 'film', positionSeconds: 42, finished: false };
  const second = { titleId: 'second', positionSeconds: 55, finished: false };
  f.home.watched(first);
  const firstReconcile = f.home.reconcile(first);
  const firstRead = await f.asked('ambient');
  f.home.watched(second);
  const latestReconcile = f.home.reconcile(second);
  const lastRead = await f.asked('ambient', 1);
  const loading = f.home.load();
  (await f.asked('load')).resolve(newerHome());
  await loading;
  const loaded = f.box.get().home.value!;
  firstRead.resolve(newerHome(['film', 42]));
  lastRead.resolve(newerHome(['second', 55], ['film', 42]));
  await Promise.all([firstReconcile, latestReconcile]);
  const rows = f.box.get().home.value!.rows;
  expect(rows.find(row => row.id === 'latest')).toBe(loaded.rows[0]!);
  expect(rows.filter(row => row.purpose === 'continue').flatMap(row => row.items.map(card => [card.id, card.progressSeconds]))).toEqual([['second', 55], ['film', 42]]);
});

test('PR 168: first stop placeholder yields to Continue Watching in the newer Home pagination', async () => {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const reconcile = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'new-home-page-2' });
  await loading;
  const paging = f.home.moreRows();
  const page = await f.asked('page');
  reconcile.resolve(withOther(42, 'stale'));
  await reconciling;
  expect(shelves(f.box.get().home.value!.rows)).toEqual([['continue', ['film']], ['latest', ['latest']]]);
  page.resolve({ continuation: 'exhausted', items: [newerHome(['film', 42], ['elsewhere', 5]).rows[0]!] });
  await paging;
  expect(shelves(f.box.get().home.value!.rows.filter(row => row.purpose === 'continue'))).toEqual([['continue', ['film', 'elsewhere']]]);
});

/** A Continue shelf holding `titles` ([title, place]) in that order; `more`: its paging fields. */
const continueShelf = (titles: [string, number][], more: object = {}) => ({
  id: 'continue', name: 'Continue Watching', purpose: 'continue', receiptToken: '', continuation: 'exhausted',
  items: titles.map(([id, at]) => ({ id: `entry:${id}`, kind: 'title', title: progressTitle(id, at), receiptToken: '' })), ...more,
});
/** A Home answer with a Continue shelf holding `titles` and a stale row the newer load no longer shows. */
const continuingHome = (...titles: [string, number][]) => {
  const stale = withOther(0, 'stale') as unknown as { rows: unknown[] };
  return { ...stale, rows: [continueShelf(titles), stale.rows[1]] } as unknown as Bootstrap;
};
/** Every card on Continue shelves: [title, place]. */
const onContinue = (rows: readonly { purpose?: string; items: { id: string; progressSeconds: number }[] }[]) =>
  rows.filter(row => row.purpose === 'continue').flatMap(row => row.items.map(card => [card.id, card.progressSeconds]));

test('two first stops whose reconciles overlap, the first held and superseded by the second, both join a newer load once at their confirmed places', async () => {
  const film = { titleId: 'film', positionSeconds: 42, finished: false };
  const second = { titleId: 'second', positionSeconds: 30, finished: false };
  // The newer load with a Continue shelf of its own (`elsewhere`) or with none; the first stop's
  // superseded read answering before or after the second's.
  for (const [newer, expected] of [
    [newerHome(['elsewhere', 5]), [['film', 42], ['second', 30], ['elsewhere', 5]]],
    [newerHome(), [['film', 42], ['second', 30]]],
  ] as const) {
    for (const heldAnswers of ['before', 'after'] as const) {
      const at = { newer: newer.rows.length, heldAnswers };
      const f = interleaving(0, { now: 0 }, progressBootstrap());
      await f.home.ensure();
      f.home.watched(film);
      const first = f.home.reconcile(film);
      const held = await f.asked('ambient', 0);
      f.home.watched(second);
      const superseding = f.home.reconcile(second);
      const fresh = await f.asked('ambient', 1);
      const loading = f.home.load();
      (await f.asked('load')).resolve(newer);
      await loading;
      const loaded = f.box.get().home;
      if (heldAnswers === 'before') held.resolve(continuingHome(['film', 42]));
      // The server confirms both stops.
      fresh.resolve(continuingHome(['film', 42], ['second', 30]));
      if (heldAnswers === 'after') held.resolve(continuingHome(['film', 42]));
      await Promise.all([first, superseding]);
      await f.settle();
      const rows = f.box.get().home.value!.rows;
      // Each confirmed title once, at its place; the newer load's unrelated row kept; the stale row not back.
      expect({ at, continuing: onContinue(rows) }).toEqual({ at, continuing: expected as unknown as (string | number)[][] });
      expect({ at, ids: rows.map(row => row.id) }).toEqual({ at, ids: ['continue', 'latest'] });
      expect(rows[1]).toBe(loaded.value!.rows.find(row => row.id === 'latest')!);
      expect({ at, revision: f.box.get().home.progressRevision }).toEqual({ at, revision: loaded.progressRevision + 1 });
    }
  }
});

test('a Home page in flight when an overtaken reconcile brings Continue back with its title alone keeps that page\'s whole shelf and its cursor', async () => {
  // The page brings the Continue shelf, with the confirmed title among others, and more to page.
  const page = { items: [continueShelf([['before', 7], ['film', 42], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' };
  for (const order of ['reconcile, then page', 'page, then reconcile'] as const) {
    const f = interleaving(0, { now: 0 }, progressBootstrap());
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const fresh = await f.asked('ambient');
    const loading = f.home.load();
    (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' } as unknown as Bootstrap);
    await loading;
    const loaded = f.box.get().home;
    const paging = f.home.moreRows();
    const pageAnswer = await f.asked('page');
    if (order === 'page, then reconcile') { pageAnswer.resolve(page); await paging; }
    fresh.resolve(withOther(42, 'stale'));
    await reconciling;
    if (order === 'reconcile, then page') { pageAnswer.resolve(page); await paging; }
    await f.settle();
    const home = f.box.get().home;
    const rows = home.value!.rows;
    const shelf = rows.find(row => row.id === 'continue');
    // One Continue shelf with the page's cards and cursor, the title once at its confirmed place; a
    // shelf already on show keeps its cards where they are and takes the page's others after them;
    // the newer load's row kept; Home's own paging at its end.
    const continuing = order === 'reconcile, then page' ? [['film', 42], ['before', 7], ['after', 9]] : [['before', 7], ['film', 42], ['after', 9]];
    expect({ order, ids: rows.map(row => row.id).sort() }).toEqual({ order, ids: ['continue', 'latest'] });
    expect({ order, continuing: onContinue(rows) }).toEqual({ order, continuing });
    expect({ order, nextCursor: shelf?.nextCursor, continuation: shelf?.continuation }).toEqual({ order, nextCursor: 'continue-2', continuation: 'more' });
    expect(rows.find(row => row.id === 'latest')).toBe(loaded.value!.rows.find(row => row.id === 'latest'));
    expect({ order, moreRows: home.moreRows, cursor: home.value!.nextCursor }).toEqual({ order, moreRows: 'end', cursor: '' });
    expect({ order, revision: home.progressRevision }).toEqual({ order, revision: loaded.progressRevision + 1 });
  }
});

/**
 * Two first stops (`film` at 42, then `second` at 55, unless `firstStop` replaces the first) whose
 * reconciles overlap: the first's full read held and superseded, a newer load with no Continue shelf
 * publishing, then the second's read answering `answer`.
 */
async function overlappingStops(answer: Bootstrap, firstStop: Watched = { titleId: 'film', positionSeconds: 42, finished: false }) {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const second = { titleId: 'second', positionSeconds: 55, finished: false };
  f.home.watched(firstStop);
  const firstReconcile = f.home.reconcile(firstStop);
  const firstRead = await f.asked('ambient');
  f.home.watched(second);
  const latestReconcile = f.home.reconcile(second);
  const lastRead = await f.asked('ambient', 1);
  const loading = f.home.load();
  (await f.asked('load')).resolve(newerHome());
  await loading;
  const loaded = f.box.get().home;
  lastRead.resolve(answer);
  firstRead.resolve(newerHome(['film', 42]));
  await Promise.all([firstReconcile, latestReconcile]);
  return { f, loaded, rows: f.box.get().home.value!.rows };
}

test('an earlier stop of the batch joins under the same rules as the stop read: not finished here or on another device, nor reset elsewhere', async () => {
  // The read dates the change after the stop (datedStop: 10:00).
  const later = '2026-12-11T11:00:00Z';
  const both = newerHome(['second', 55], ['film', 42]) as unknown as { rows: { items: { title: { watch: Record<string, unknown> } }[] }[] };
  const film = (watch: Record<string, unknown>) => {
    const copy = structuredClone(both);
    copy.rows[0]!.items[1]!.title.watch = { ...copy.rows[0]!.items[1]!.title.watch, ...watch };
    return copy as unknown as Bootstrap;
  };
  for (const [name, answer, firstStop] of [
    ['finished on another device', film({ played: true, positionSeconds: 0, lastViewedAt: later }), datedStop],
    ['reset on another device', film({ positionSeconds: 0, lastViewedAt: later }), datedStop],
    ['finished here', both as unknown as Bootstrap, { titleId: 'film', positionSeconds: 100, finished: true }],
  ] as const) {
    const { f, loaded, rows } = await overlappingStops(answer, firstStop);
    expect({ name, continuing: onContinue(rows) }).toEqual({ name, continuing: [['second', 55]] });
    expect({ name, revision: f.box.get().home.progressRevision }).toEqual({ name, revision: loaded.progressRevision + 1 });
  }
});

test('an earlier stop of the batch the server lists at an older place joins at the held place, until a later read says otherwise', async () => {
  const { f, rows } = await overlappingStops(newerHome(['second', 55], ['film', 20]));
  expect(onContinue(rows)).toEqual([['second', 55], ['film', 42]]);
  // The batch has settled: a load started after it shows the server's place.
  const again = f.home.load();
  (await f.asked('load', 1)).resolve(newerHome(['second', 55], ['film', 20]));
  await again;
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['second', 55], ['film', 20]]);
});

/**
 * A first stop of `film` at 42 whose full reconcile a newer load (Latest, and a Home cursor)
 * overtook, so it brings Continue back with `film` alone, and a Home page that answers `page`
 * before or after that reconcile. `read`: the reconcile's answer.
 */
async function restoredThenPaged(order: 'reconcile, then page' | 'page, then reconcile', page: object, between?: (f: ReturnType<typeof interleaving>) => void, read: Bootstrap = withOther(42, 'stale')) {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const fresh = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' } as unknown as Bootstrap);
  await loading;
  const loaded = f.box.get().home;
  const paging = f.home.moreRows();
  const answer = await f.asked('page');
  if (order === 'page, then reconcile') { answer.resolve(page); await paging; }
  fresh.resolve(read);
  await reconciling;
  between?.(f);
  if (order === 'reconcile, then page') { answer.resolve(page); await paging; }
  return { f, loaded, rows: f.box.get().home.value!.rows };
}

test('a Home page that brings Continue under an id the server re-minted, with the same key, completes the shelf brought back for one title: one Continue shelf with the page\'s id and cursor', async () => {
  const read = withOther(42, 'stale') as unknown as { rows: object[] };
  const keyed = { ...read, rows: [{ ...read.rows[0], key: 'continue-watching' }, read.rows[1]] } as unknown as Bootstrap;
  const page = { items: [{ ...continueShelf([['before', 7], ['film', 42], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' }), id: 'continue-new', key: 'continue-watching' }], continuation: 'exhausted' };
  for (const order of ['reconcile, then page', 'page, then reconcile'] as const) {
    const { rows, loaded } = await restoredThenPaged(order, page, undefined, keyed);
    const cards = order === 'reconcile, then page' ? ['film', 'before', 'after'] : ['before', 'film', 'after'];
    expect({ order, rows: shelves(rows).sort() }).toEqual({ order, rows: [['continue-new', cards], ['latest', ['latest']]] });
    const shelf = rows.find(row => row.id === 'continue-new');
    expect({ order, nextCursor: shelf?.nextCursor, continuation: shelf?.continuation, film: shelf?.items.find(card => card.id === 'film')?.progressSeconds })
      .toEqual({ order, nextCursor: 'continue-2', continuation: 'more', film: 42 });
    expect(rows.find(row => row.id === 'latest')).toBe(loaded.value!.rows.find(row => row.id === 'latest')!);
  }
});

test('a Continue shelf brought back for one title cannot page; once a Home page replaces it, it pages from the page\'s cursor, the title once', async () => {
  const page = { items: [continueShelf([['film', 42], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' };
  // While it stands for the title alone it has no cursor: paging it asks nothing and changes nothing.
  {
    const f = interleaving(0, { now: 0 }, progressBootstrap());
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const fresh = await f.asked('ambient');
    const loading = f.home.load();
    (await f.asked('load')).resolve(newerHome());
    await loading;
    fresh.resolve(withOther(42, 'stale'));
    await reconciling;
    const shown = f.box.get().home.value!;
    expect(shelves(shown.rows)).toEqual([['continue', ['film']], ['latest', ['latest']]]);
    await f.home.rowItems('continue');
    await f.settle();
    expect(f.askedBeyond('shelf', 0)).toBe(false);
    expect(f.box.get().home.value).toBe(shown);
  }
  for (const order of ['reconcile, then page', 'page, then reconcile'] as const) {
    const { f } = await restoredThenPaged(order, page);
    const paging = f.home.rowItems('continue');
    const shelf = await f.askedOrDone('shelf', paging);
    expect({ order, paged: !!shelf }).toEqual({ order, paged: true });
    shelf!.resolve({ ...continueShelf([['after', 9], ['more', 3]]), continuation: 'exhausted' });
    await paging;
    const rows = f.box.get().home.value!.rows;
    expect({ order, continuing: onContinue(rows) }).toEqual({ order, continuing: [['film', 42], ['after', 9], ['more', 3]] });
  }
});

test('a page that lists a card twice draws it once on the shelf it completes', async () => {
  const page = { items: [continueShelf([['film', 42], ['after', 9], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' };
  const { rows } = await restoredThenPaged('reconcile, then page', page);
  expect(onContinue(rows)).toEqual([['film', 42], ['after', 9]]);
});

test('two Continue shelves brought back by one reconcile are both completed by their own pages', async () => {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const film = { titleId: 'film', positionSeconds: 42, finished: false };
  const second = { titleId: 'second', positionSeconds: 55, finished: false };
  f.home.watched(film);
  const first = f.home.reconcile(film);
  const held = await f.asked('ambient', 0);
  f.home.watched(second);
  const superseding = f.home.reconcile(second);
  const fresh = await f.asked('ambient', 1);
  const loading = f.home.load();
  (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' } as unknown as Bootstrap);
  await loading;
  const paging = f.home.moreRows();
  const page = await f.asked('page');
  // The server keeps two Continue shelves, each with its own key.
  const keyed = (titles: [string, number][], id: string, more: object = {}) => ({ ...continueShelf(titles, more), id, key: id });
  const stale = (withOther(0, 'stale') as unknown as { rows: unknown[] }).rows[1];
  fresh.resolve({ ...bootstrap, rows: [keyed([['second', 55]], 'continue-b'), keyed([['film', 42]], 'continue-a'), stale] });
  held.resolve(withOther(42, 'stale'));
  await Promise.all([first, superseding]);
  expect(shelves(f.box.get().home.value!.rows).sort()).toEqual([['continue-a', ['film']], ['continue-b', ['second']], ['latest', ['latest']]]);
  page.resolve({ items: [keyed([['film', 42], ['after', 9]], 'continue-a', { continuation: 'more', nextCursor: 'continue-a-2' })], continuation: 'exhausted' });
  await paging;
  const rows = f.box.get().home.value!.rows;
  expect(shelves(rows).sort()).toEqual([['continue-a', ['film', 'after']], ['continue-b', ['second']], ['latest', ['latest']]]);
  expect(rows.find(row => row.id === 'continue-a')!.nextCursor).toBe('continue-a-2');
});

test('a page in flight keeps a mark, a removal or a finish made while it was out, even past a stop\'s lifetime', async () => {
  const changes: [string, (f: ReturnType<typeof interleaving>) => void, (string | number)[][], [number, boolean][]][] = [
    ['marked played', f => f.home.changed('after', { played: true }), [['film', 42]], []],
    ['removed', f => f.home.changed('after', { continueWatching: false }), [['film', 42]], []],
    ['finished here', f => f.home.watched({ titleId: 'after', positionSeconds: 100, finished: true }), [['film', 42], ['after', 0]], [[0, true]]],
  ];
  for (const [name, change, continuing, after] of changes) {
    const clock = { now: 0 };
    const f = interleaving(0, clock, progressBootstrap());
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const read = await f.asked('ambient');
    const loading = f.home.load();
    (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' } as unknown as Bootstrap);
    await loading;
    read.resolve(withOther(42, 'stale'));
    await reconciling;
    clock.now += LEDGER_MS + 1;
    const paging = f.home.moreRows();
    const page = await f.asked('page');
    change(f);
    page.resolve({ items: [continueShelf([['film', 42], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' });
    await paging;
    const rows = f.box.get().home.value!.rows;
    const drawn = rows.flatMap(row => row.items).filter(card => card.id === 'after').map(card => [card.progressSeconds, card.played]);
    expect({ name, continuing: onContinue(rows), after: drawn }).toEqual({ name, continuing, after });
  }
});

test('a title finished while a page is out stays finished when the page lands after a stop\'s lifetime has passed', async () => {
  const clock = { now: 0 };
  const f = interleaving(0, clock, progressBootstrap());
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const read = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' } as unknown as Bootstrap);
  await loading;
  read.resolve(withOther(42, 'stale'));
  await reconciling;
  const paging = f.home.moreRows();
  const page = await f.asked('page');
  // Finished here with no reconcile asked for, then the clock passes the stop's lifetime.
  f.home.watched({ titleId: 'after', positionSeconds: 100, finished: true });
  clock.now += LEDGER_MS + 1;
  page.resolve({ items: [continueShelf([['film', 42], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' });
  await paging;
  const after = f.box.get().home.value!.rows.flatMap(row => row.items).filter(card => card.id === 'after').map(card => [card.progressSeconds, card.played]);
  expect(after).toEqual([[0, true]]);
});

test('a Home read that adopts a layout ends a shelf\'s stand-in role: a later page does not replace the server\'s own shelf', async () => {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const fresh = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve(newerHome());
  await loading;
  fresh.resolve(withOther(42, 'stale'));
  await reconciling;
  expect(shelves(f.box.get().home.value!.rows)).toEqual([['continue', ['film']], ['latest', ['latest']]]);
  // A See all that needs its row found again reads Home afresh, which brings the server's Continue shelf.
  const resolving = f.home.resolveRow(f.box.get().home.value!.rows[1]!);
  (await f.asked('ambient', 1)).resolve({ ...newerHome(['film', 42], ['elsewhere', 5]), nextCursor: 'home-2' } as unknown as Bootstrap);
  await resolving;
  const adopted = f.box.get().home.value!;
  expect(shelves(adopted.rows)).toEqual([['continue', ['film', 'elsewhere']], ['latest', ['latest']]]);
  // A page listing a row under the same id again is not the stand-in's replacement: the shelf stays.
  const paging = f.home.moreRows();
  (await f.asked('page')).resolve({ items: [continueShelf([['other', 3]])], continuation: 'exhausted' });
  await paging;
  expect(f.box.get().home.value!.rows.find(row => row.id === 'continue')).toBe(adopted.rows.find(row => row.id === 'continue')!);
});

test('a Home page that brings a held title at an older place keeps the held place, in either reply order', async () => {
  const page = { items: [continueShelf([['film', 20], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' };
  for (const order of ['reconcile, then page', 'page, then reconcile'] as const) {
    const { rows } = await restoredThenPaged(order, page);
    expect({ order, continuing: onContinue(rows) }).toEqual({ order, continuing: [['film', 42], ['after', 9]] });
  }
});

test('a title removed or marked after its reconcile is not brought back by a Home page that still lists it, and one finished here is not drawn in progress', async () => {
  const page = { items: [continueShelf([['film', 20], ['after', 9]], { continuation: 'more', nextCursor: 'continue-2' })], continuation: 'exhausted' };
  const changes: [string, (f: ReturnType<typeof interleaving>) => void][] = [
    ['removed', f => f.home.changed('film', { continueWatching: false })],
    ['marked played', f => f.home.changed('film', { played: true })],
    ['finished here', f => f.home.watched({ titleId: 'film', positionSeconds: 100, finished: true })],
  ];
  for (const order of ['reconcile, then page', 'page, then reconcile'] as const) {
    for (const [name, change] of changes) {
      const { rows } = await restoredThenPaged(order, page, change);
      const film = rows.flatMap(row => row.items).filter(card => card.id === 'film').map(card => [card.progressSeconds, card.played]);
      expect({ order, name, continuing: onContinue(rows).filter(([id]) => id !== 'film'), film: name === 'removed' || name === 'marked played' ? onContinue(rows).filter(([id]) => id === 'film') : film })
        .toEqual({ order, name, continuing: [['after', 9]], film: name === 'finished here' ? [[0, true]] : [] });
    }
  }
});

test('a load keeps a newer place from another device over an acknowledged stop, and later stale reads do not bring the stop back', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(viewedBootstrap(90, '2026-12-11T10:05:00Z'));
  await loading;
  expect(f.progress()).toBe(90);
  // A lagging read dated at the stop is older than the 90 already seen.
  const older = f.home.load();
  (await f.asked('load', 1)).resolve(viewedBootstrap(20, '2026-12-11T10:00:00Z'));
  await older;
  expect(f.progress()).toBe(90);
});

test('a load dated the same as an acknowledged stop keeps the stop', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(viewedBootstrap(20, '2026-12-11T10:00:00Z'));
  await loading;
  expect(f.progress()).toBe(42);
});

test('a newer place from another device seen while a stop is held stands over the stop\'s older reconcile answer', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(viewedBootstrap(90, '2026-12-11T10:05:00Z'));
  await loading;
  // The shelf read started before the other device's write: it answers the stop.
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(90);
  expect(f.box.get().home.progressRevision).toBe(1);
  // Settled: nothing is held any more.
  const after = f.home.load();
  (await f.asked('load', 1)).resolve(progressBootstrap('film', 95));
  await after;
  expect(f.progress()).toBe(95);
});

test('a reconcile answer replaces a newer place seen while held only when the server dates it later still', async () => {
  for (const [dated, shown] of [['2026-12-11T10:05:00Z', 90], ['2026-12-11T10:09:00Z', 42]] as const) {
    const f = interleaving();
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const shelf = await f.asked('shelf');
    const loading = f.home.load();
    (await f.asked('load')).resolve(viewedBootstrap(90, '2026-12-11T10:05:00Z'));
    await loading;
    const row = shelfRow('film', 42) as unknown as { items: { title: { watch: Record<string, unknown> } }[] };
    row.items[0]!.title.watch = { ...row.items[0]!.title.watch, lastViewedAt: dated };
    shelf.resolve(row);
    await reconciling;
    // Dated the same as the 90 seen: the same write at most, so the 90 stays; dated later: the reconcile's answer.
    expect({ dated, progress: f.progress() }).toEqual({ dated, progress: shown });
  }
});

test('a reconcile of a stop the server did not acknowledge holds nothing over a load', async () => {
  const f = interleaving();
  await f.home.ensure();
  // A failed stop: the player's own cursor is reconciled, never shown.
  void f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(20);
});

test('a shown stop that no reconcile follows (a track, a photo) holds nothing over a later load', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop, false);
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(20);
});

test('a load a stop superseded that then fails settles Home ready with no error, before or after the reconcile publishes', async () => {
  const f = interleaving();
  let relocations = 0;
  (f.session as unknown as { relocatePlex(): Promise<boolean> }).relocatePlex = async () => { relocations++; return false; };
  await f.home.ensure();
  const settled = () => {
    const { load, slow, error, failure, code, status } = f.box.get().home;
    return { load, slow, error, failure, code, status };
  };
  const ok = { load: 'ready' as Load, slow: false, error: '', failure: undefined, code: undefined, status: undefined };
  // It fails while the reconcile still reads.
  const loading = f.home.load();
  const load = await f.asked('load');
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  load.reject(refused());
  await loading;
  expect(settled()).toEqual(ok);
  expect(f.progress()).toBe(42);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  // It fails after the reconcile published.
  const second = f.home.load();
  const secondLoad = await f.asked('load', 1);
  const reconciled = f.home.reconcile({ titleId: 'film', positionSeconds: 50, finished: false });
  (await f.asked('shelf', 1)).resolve(shelfRow('film', 50));
  await reconciled;
  secondLoad.reject(refused());
  await second;
  expect(settled()).toEqual(ok);
  expect(f.progress()).toBe(50);
  expect(relocations).toBe(0);
});

test('a mutation refresh that a newer load overtook publishes nothing and does not read again', async () => {
  const f = interleaving();
  await f.home.ensure();
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 42));
  await loading;
  expect(f.progress()).toBe(42);
  mutation.resolve(progressBootstrap('film', 20));
  await mutating;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.askedBeyond('ambient', 1)).toBe(false);
});

test('a mutation refresh loses when a load starts even if the load fails', async () => {
  const f = interleaving();
  await f.home.ensure();
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  const loading = f.home.load();
  const load = await f.asked('load');
  mutation.resolve(withOther(30));
  await mutating;
  expect(f.progress()).toBe(10);
  load.reject(refused());
  await loading;
  await f.settle();
  expect(f.progress()).toBe(10);
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue']);
  expect(f.askedBeyond('ambient', 1)).toBe(false);
});

test('a mutation refresh revoked by a stop publishes no rows', async () => {
  const f = interleaving();
  await f.home.ensure();
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  // The mutation's answer was read before the stop.
  mutation.resolve(withOther(20));
  await mutating;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue']);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  expect(f.askedBeyond('ambient', 1)).toBe(false);
});

test('a reconcile and a newer mutation refresh both publish, and the reconcile reads once', async () => {
  const f = interleaving();
  await f.home.ensure();
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  mutation.resolve(withOther(42));
  await mutating;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue', 'other']);
  expect(f.box.get().home.progressRevision).toBe(1);
  expect(f.askedBeyond('shelf', 1)).toBe(false);
});

test('a reconcile with a newer mutation refresh in flight publishes its answer and revision bump; that refresh failing changes nothing', async () => {
  const f = interleaving();
  await f.home.ensure();
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  mutation.reject(refused());
  await mutating;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  expect(f.askedBeyond('shelf', 1)).toBe(false);
});

test('a reconcile whose answer lands after a newer mutation refresh published keeps that answer and still tells library pages', async () => {
  const f = interleaving();
  await f.home.ensure();
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(withOther(42, 'marked'));
  await mutating;
  // The shelf read started before the mutation: its shelf still lists a title the mutation's read no longer does.
  const stale = shelfRow('film', 42) as unknown as { items: unknown[] };
  stale.items = [...stale.items, ...(shelfRow('gone', 5) as unknown as { items: unknown[] }).items];
  shelf.resolve(stale);
  await reconciling;
  expect(f.box.get().home.value!.rows.map(row => [row.id, row.items.map(card => card.id)])).toEqual([['continue', ['film']], ['marked', ['marked']]]);
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('a reconcile publishes over an older mutation refresh still reading, which then publishes its rows and keeps the reconciled place', async () => {
  const f = interleaving();
  await f.home.ensure();
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  (await f.asked('shelf')).resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  mutation.resolve(withOther(20));
  await mutating;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue', 'other']);
  expect(f.askedBeyond('ambient', 1)).toBe(false);
  // A read started after the reconcile settled shows the server.
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(20);
});

test('a reconcile and a mutation refresh finishing in the same turn settle once, at every interleaving', async () => {
  for (let turns = 0; turns < 40; turns++) {
    const f = interleaving();
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const shelf = await f.asked('shelf');
    const mutating = f.home.refresh('mutation');
    const mutation = await f.asked('ambient');
    mutation.resolve(progressBootstrap('film', 42));
    for (let turn = 0; turn < turns; turn++) await Promise.resolve();
    shelf.resolve(shelfRow('film', 42));
    await reconciling;
    await mutating;
    await f.settle();
    expect({ turns, revision: f.box.get().home.progressRevision }).toEqual({ turns, revision: 1 });
    // Nothing is left held: a later read shows the server's answer.
    const loading = f.home.load();
    (await f.asked('load')).resolve(progressBootstrap('film', 20));
    await loading;
    expect({ turns, progress: f.progress() }).toEqual({ turns, progress: 20 });
  }
});

test('the viewer marking a held title unwatched shows the reset, not the held stop', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  // The mark is confirmed; Home reads again for it.
  f.home.changed('film', { played: false });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(progressBootstrap('film', 0));
  await mutating;
  expect(f.progress()).toBe(0);
});

test('a reconcile with mutation refreshes publishing and failing around it publishes once and reads once', async () => {
  const f = interleaving();
  await f.home.ensure();
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const first = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(progressBootstrap('film', 42));
  await first;
  const second = f.home.refresh('mutation');
  const failing = await f.asked('ambient', 1);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.box.get().home.progressRevision).toBe(1);
  failing.reject(refused());
  await second;
  await f.settle();
  expect(f.askedBeyond('shelf', 1)).toBe(false);
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('a reconcile and a mutation refresh failing in the same turn still settle the stop, at every interleaving', async () => {
  for (let turns = 0; turns < 40; turns++) {
    const f = interleaving();
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const shelf = await f.asked('shelf');
    const mutating = f.home.refresh('mutation');
    const mutation = await f.asked('ambient');
    shelf.resolve(shelfRow('film', 42));
    for (let turn = 0; turn < turns; turn++) await Promise.resolve();
    mutation.reject(refused());
    await reconciling;
    await mutating;
    await f.settle();
    expect({ turns, revision: f.box.get().home.progressRevision }).toEqual({ turns, revision: 1 });
    const loading = f.home.load();
    (await f.asked('load')).resolve(progressBootstrap('film', 20));
    await loading;
    expect({ turns, progress: f.progress() }).toEqual({ turns, progress: 20 });
  }
});

test('a favourite or watchlist change while a stop is kept does not let its lagging refresh roll the stop back', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  // A watchlist change: no played change, so nothing is noted for Home; it only reads again.
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(progressBootstrap('film', 20));
  await mutating;
  expect(f.progress()).toBe(42);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  await f.settle();
  expect(f.progress()).toBe(42);
});

/** Home with episode 2 of `show` season 1 (Ether: a season number, no season id) at `positionSeconds`, on a `purpose` shelf. */
const episodeBootstrap = (positionSeconds: number, purpose = 'continue') => ({
  ...bootstrap,
  rows: [{ id: purpose, name: purpose, purpose, receiptToken: '', continuation: 'exhausted', items: [
    { id: 'entry:ep', kind: 'title', title: { ...progressTitle('ep', positionSeconds), kind: 'episode', showId: 'show', seasonNumber: 1, episodeNumber: 2 }, receiptToken: '' },
  ] }],
}) as unknown as Bootstrap;
const episodeShown = (f: ReturnType<typeof interleaving>) =>
  f.box.get().home.value!.rows.flatMap(row => row.items.filter(card => card.id === 'ep').map(card => [row.id, card.progressSeconds]));

test('marking a season unwatched after a stop of one of its episodes shows the reset, matched by season number', async () => {
  const f = interleaving();
  await f.home.ensure();
  const loading = f.home.load();
  (await f.asked('load')).resolve(episodeBootstrap(10));
  await loading;
  const stop = { titleId: 'ep', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  // As catalogue does: the optimistic mark first (it drops the episode from Continue), then the confirmed change.
  const season = { played: false, season: { showId: 'show', seasonNumber: 1 } };
  const operation = f.home.operation('season-1', season, f.box.get());
  operation.publish();
  expect(episodeShown(f)).toEqual([]);
  f.home.changed('season-1', season);
  operation.settle(false, f.box.get());
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(episodeBootstrap(0, 'recommendation'));
  await mutating;
  expect(episodeShown(f)).toEqual([['recommendation', 0]]);
});

test('a reconcile answer dated later than a newer place kept meanwhile wins, however far from the stop', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  (await f.asked('load')).resolve(viewedBootstrap(90, '2026-12-11T10:05:00Z'));
  await loading;
  expect(f.progress()).toBe(90);
  const row = shelfRow('film', 120) as unknown as { items: { title: { watch: Record<string, unknown> } }[] };
  row.items[0]!.title.watch = { ...row.items[0]!.title.watch, lastViewedAt: '2026-12-11T10:09:00Z' };
  shelf.resolve(row);
  await reconciling;
  expect(f.progress()).toBe(120);
  expect(f.askedBeyond('shelf', 1)).toBe(false);
});

test('a kept stop expires after LEDGER_MS on the local clock, with no reconcile settling it', async () => {
  const clock = { now: 1_000 };
  const f = interleaving(0, clock);
  await f.home.ensure();
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  const first = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await first;
  expect(f.progress()).toBe(42);
  clock.now += LEDGER_MS;
  const second = f.home.load();
  (await f.asked('load', 1)).resolve(progressBootstrap('film', 20));
  await second;
  expect(f.progress()).toBe(20);
});

test('the ledger holds only what was written in the last LEDGER_MS, settled or not, however many titles a session plays', async () => {
  const clock = { now: 0 };
  const f = interleaving(0, clock);
  await f.home.ensure();
  const size = () => (f.home as unknown as { membership: { stopEntries(): unknown[] } }).membership.stopEntries().length;
  for (let n = 0; n < 50; n++) {
    clock.now += LEDGER_MS / 10;
    f.home.watched({ titleId: `title-${n}`, positionSeconds: 42, finished: false });
  }
  expect(size()).toBe(10);
  // A settled reconcile marks its entry; the entry still leaves at expiry.
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  (await f.asked('shelf')).resolve(shelfRow('film', 42));
  await reconciling;
  clock.now += LEDGER_MS;
  f.home.watched({ titleId: 'last', positionSeconds: 42, finished: false });
  expect(size()).toBe(1);
  f.reset();
  expect(size()).toBe(0);
});


/** Home with `film` at `a` and `show` at `b` on Continue. */
const twoBoot = (a: number, b: number) => ({
  ...bootstrap,
  rows: [{ id: 'continue', name: 'Continue Watching', purpose: 'continue', receiptToken: '', continuation: 'exhausted', items: [
    { id: 'entry:film', kind: 'title', title: progressTitle('film', a), receiptToken: '' },
    { id: 'entry:show', kind: 'title', title: progressTitle('show', b), receiptToken: '' },
  ] }],
}) as unknown as Bootstrap;
const twoShown = (f: ReturnType<typeof interleaving>) =>
  Object.fromEntries(f.box.get().home.value!.rows[0]!.items.map(card => [card.id, card.progressSeconds]));

test('a stop of another title, whose reconcile replaces the first stop\'s, keeps the first stop over a lagging answer', async () => {
  const f = interleaving();
  await f.home.ensure();
  const loading = f.home.load();
  (await f.asked('load')).resolve(twoBoot(10, 10));
  await loading;
  const film = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(film);
  const reconcilingFilm = f.home.reconcile(film);
  const filmShelf = await f.asked('shelf');
  const show = { titleId: 'show', positionSeconds: 30, finished: false };
  f.home.watched(show);
  void f.home.reconcile(show);
  filmShelf.resolve(twoBoot(42, 10).rows[0]);
  // The server stored the show; the film still lags in its feed.
  (await f.asked('shelf', 1)).resolve(twoBoot(20, 30).rows[0]);
  await reconcilingFilm;
  await f.settle();
  expect(twoShown(f)).toEqual({ film: 42, show: 30 });
});

test('a progress refresh (a book\'s reading place) that replaces a stop\'s reconcile keeps the stop over a lagging answer', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const progress = f.home.refreshProgress();
  shelf.resolve(shelfRow('film', 42));
  (await f.asked('ambient')).resolve(progressBootstrap('film', 20));
  await reconciling;
  await progress;
  await f.settle();
  expect(f.progress()).toBe(42);
});

test('a second stop of the same title while the first reconcile reads keeps the newer stop over a lagging load', async () => {
  const f = interleaving();
  await f.home.ensure();
  const first = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(first);
  void f.home.reconcile(first);
  const firstShelf = await f.asked('shelf');
  const second = { titleId: 'film', positionSeconds: 60, finished: false };
  f.home.watched(second);
  const reconciling = f.home.reconcile(second);
  firstShelf.resolve(shelfRow('film', 42));
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 42));
  await loading;
  expect(f.progress()).toBe(60);
  (await f.asked('shelf', 1)).resolve(shelfRow('film', 60));
  await reconciling;
  expect(f.progress()).toBe(60);
  expect(f.box.get().home.progressRevision).toBe(1);
});

test('a new session while a stop is kept forgets it; the new session shows the server', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  f.reset();
  mutation.resolve(progressBootstrap('film', 42));
  await mutating;
  const loading = f.home.ensure();
  (await f.asked('load')).resolve(progressBootstrap('film', 5));
  await loading;
  await f.settle();
  expect(f.progress()).toBe(5);
  expect(f.box.get().home.load).toBe('ready');
});

test('a mutation refresh for another title publishing while a stop is kept keeps the stop; its reconcile then settles it', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  f.home.changed('other', { played: true });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(withOther(20));
  await mutating;
  expect(f.progress()).toBe(42);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(20);
});

test('a mutation refresh older than a settled reconcile, overtaken by a load that fails, keeps the reconciled place and does not read again', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  const mutation = await f.asked('ambient');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  const loading = f.home.load();
  const load = await f.asked('load');
  mutation.resolve(progressBootstrap('film', 20));
  await mutating;
  load.reject(refused());
  await loading;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  expect(f.askedBeyond('ambient', 1)).toBe(false);
  const again = f.home.load();
  (await f.asked('load', 1)).resolve(progressBootstrap('film', 20));
  await again;
  expect(f.progress()).toBe(20);
});

test('an older-dated card from another device while a stop is kept does not replace it', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(viewedBootstrap(5, '2026-12-11T09:00:00Z'));
  await mutating;
  expect(f.progress()).toBe(42);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  await f.settle();
  expect(f.progress()).toBe(42);
});

test('a load started before a stop that fails while a mutation refresh reads leaves Home ready with the stop', async () => {
  const f = interleaving();
  await f.home.ensure();
  const loading = f.home.load();
  const load = await f.asked('load');
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  load.reject(refused());
  await loading;
  expect(f.box.get().home.load).toBe('ready');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  (await f.asked('ambient')).reject(refused());
  await mutating;
  await f.settle();
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
  expect(f.box.get().home.load).toBe('ready');
  expect(f.askedBeyond('shelf', 1)).toBe(false);
});

test('a full reconcile older than a mutation refresh that published keeps that refresh\'s rows, and still bumps the revision', async () => {
  const f = interleaving();
  await f.home.ensure();
  // A title Home does not show: the reconcile reads Home itself.
  const reconciling = f.home.reconcile({ titleId: 'new', positionSeconds: 42, finished: false });
  const full = await f.asked('ambient');
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient', 1)).resolve(withOther(10, 'marked'));
  await mutating;
  full.resolve(progressBootstrap('film', 10));
  await reconciling;
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue', 'marked']);
  expect(f.box.get().home.progressRevision).toBe(1);
});


test('a page of rows read before a reconcile settled lays the ledger over its own cards only', async () => {
  const f = interleaving();
  await f.home.ensure();
  const first = f.home.load();
  (await f.asked('load')).resolve({ ...progressBootstrap('film', 10), nextCursor: 'c1' });
  await first;
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const paging = f.home.moreRows();
  const page = await f.asked('page');
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  // A later read: the film moved on elsewhere (undated).
  const later = f.home.load();
  (await f.asked('load', 1)).resolve({ ...progressBootstrap('film', 80), nextCursor: 'c1' });
  await later;
  expect(f.progress()).toBe(80);
  page.resolve({ items: [{ id: 'more', name: 'More', purpose: 'recommendation', receiptToken: '', continuation: 'exhausted',
    items: [{ id: 'more:ordinary', kind: 'title', title: progressTitle('ordinary', 0), receiptToken: '' }] }], continuation: 'exhausted' });
  await paging;
  expect(f.box.get().home.value!.rows.map(row => row.id)).toEqual(['continue', 'more']);
  expect(f.progress()).toBe(80);
});

test('a finished title that leaves Continue during its reconcile is settled all the same: a later read shows the server', async () => {
  const f = interleaving();
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 100, finished: true };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const emptied = shelfRow('film', 0) as unknown as { items: unknown[] };
  emptied.items = [];
  (await f.asked('shelf')).resolve(emptied);
  await reconciling;
  expect(f.box.get().home.value!.rows).toEqual([]);
  // Watched again elsewhere: the server's place shows, not the kept finish.
  const loading = f.home.load();
  (await f.asked('load')).resolve(progressBootstrap('film', 30));
  await loading;
  expect(f.progress()).toBe(30);
});

/** Home with `film` as a hero and on Continue at `positionSeconds`, last viewed at `lastViewedAt` (when given). */
const heroBootstrap = (positionSeconds: number, lastViewedAt?: string) => {
  const title = { ...progressTitle('film', positionSeconds), watch: { positionSeconds, played: false, favorite: false, watchlisted: false, ...(lastViewedAt ? { lastViewedAt } : {}) } };
  return { ...progressBootstrap('film', positionSeconds), heroes: [{ title, reason: 'resume', action: { kind: 'resume', titleId: 'film' }, receiptToken: '' }],
    rows: [{ id: 'continue', name: 'Continue Watching', purpose: 'continue', receiptToken: '', continuation: 'exhausted', items: [{ id: 'entry:film', kind: 'title', title, receiptToken: '' }] }] } as unknown as Bootstrap;
};

test('a later-dated place a refresh brings for a hero title stands over a kept stop, on the hero and the shelf', async () => {
  const f = interleaving();
  await f.home.ensure();
  const first = f.home.load();
  (await f.asked('load')).resolve(heroBootstrap(10));
  await first;
  const stop = { titleId: 'film', positionSeconds: 42, finished: false, viewedAt: '2026-12-11T10:00:00Z' };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(heroBootstrap(80, '2026-12-11T10:05:00Z'));
  await mutating;
  expect([f.box.get().home.value!.hero[0]!.progressSeconds, f.progress()]).toEqual([80, 80]);
});

test('Home uses the channel probe capability to check one channel in the background and checks again on refresh', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle(), auth: {}, libraryOrders: {} } as unknown as VelaState);
  let offered = true;
  const answers: ((items: object[]) => void)[] = [];
  const api = {
    needsHomeChannelProbe: true,
    home: async () => ({
      ...bootstrap,
      capabilities: { ...bootstrap.capabilities, features: offered ? { liveTV: { available: true } } : {} },
    }),
    channels: (cursor: string | undefined, limit: number | undefined) => {
      expect(cursor).toBeUndefined();
      expect(limit).toBe(1);
      return new Promise(resolve => answers.push(items => resolve({ items, continuation: 'exhausted' })));
    },
    guide: () => {},
  };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, check() {},
    ready: async () => ({ record: { kind: 'jellyfin' }, adapter: api, images: async () => undefined }) };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.ensure();
  expect(box.get().home.load).toBe('ready');
  expect(box.get().home.liveChannels).toBe('checking');
  answers[0]!([]);
  await home.ensure();
  expect(box.get().home.liveChannels).toBe('empty');
  expect(answers).toHaveLength(1);

  await home.refresh('ambient', Date.now() + 61_000);
  expect(answers).toHaveLength(2);
  expect(box.get().home.liveChannels).toBe('empty');
  answers[1]!([{ id: 'a-channel' }]);
  await home.ensure();
  expect(box.get().home.liveChannels).toBe('present');

  offered = false;
  await home.refresh('mutation');
  expect(answers).toHaveLength(2);
  expect(box.get().home.value?.liveAvailable).toBe(false);
  expect(box.get().home.liveChannels).toBeUndefined();
});

test('Home clears a previous compatibility refusal on reload and on a codeless failure', async () => {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const refusal = new VelaError({ class: 'policy', code: 'unsupported_client_build', message: 'Upgrade', retry: { allowed: false } }, 409);
  const outcomes = [refusal, new Error('Network unavailable'), bootstrap];
  const api = { home: async () => {
    const outcome = outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return outcome;
  } };
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640);
  await home.load();
  expect(box.get().home.code).toBe('unsupported_client_build');
  const reload = home.load();
  expect(box.get().home).toMatchObject({ load: 'loading', code: undefined, status: undefined });
  await reload;
  expect(box.get().home).toMatchObject({ load: 'failed', error: 'Network unavailable', code: undefined, status: undefined });
  await home.load();
  expect(box.get().home.load).toBe('ready');
});

test('a stop during relocation supersedes the load failure', async () => {
  const f = interleaving();
  await f.home.ensure();
  const started = Promise.withResolvers<void>();
  const relocated = Promise.withResolvers<boolean>();
  f.session.relocatePlex = async () => { started.resolve(); return relocated.promise; };
  const loading = f.home.load();
  (await f.asked('load')).reject(refused());
  await started.promise;
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  relocated.resolve(false);
  await loading;
  expect(f.box.get().home).toMatchObject({ load: 'ready', slow: false, error: '', failure: undefined, code: undefined, status: undefined });
  expect(f.progress()).toBe(42);
});

/**
 * A Catalogue on this Home, wired as the app wires the two (the Home read a confirmed change also
 * asks for is left out). Each watch change it sends waits for the test to answer it.
 */
function catalogueOn(f: ReturnType<typeof interleaving>, schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>) {
  const sent: { id: string; answer: ReturnType<typeof Promise.withResolvers<undefined>> }[] = [];
  f.box.replace({ ...f.box.get(), titles: {}, related: {}, rows: {}, library: {}, collections: {}, auth: {},
    search: { query: '', generation: 0, fast: { items: [] }, descriptive: { items: [] }, ai: { items: [] } } } as unknown as VelaState);
  const adapter = {
    titleActions: async () => null,
    setTitleWatch: (id: string) => {
      const answer = Promise.withResolvers<undefined>();
      sent.push({ id, answer });
      return answer.promise;
    },
  };
  const session = { get epoch() { return f.session.epoch; }, onReset() {}, key: () => 'k', check() {}, async ready() { return { adapter }; } } as unknown as Session;
  const catalogue = new Catalogue(f.box, session, () => 640, {}, (id, change) => {
    if (id && change) f.home.changed(id, change);
  }, false, undefined, f.home, schedule);
  /** Removes a title from Continue; resolves once the server was asked. */
  const remove = async (id: string) => {
    const before = sent.length;
    const done = catalogue.setTitleWatch(id, { continueWatching: false }).then(() => 'accepted', () => 'rejected');
    for (let step = 0; sent.length === before && step < 100; step++) await Promise.resolve();
    return { done, answer: sent[before]!.answer };
  };
  /** Marks a title played. */
  const mark = (id: string) => catalogue.setTitleWatch(id, { played: true }).then(() => 'accepted', () => 'rejected');
  return { remove, mark, sent };
}

test('PR 168 review: a load started during two first stops keeps both after the batch answers', async () => {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const a = { titleId: 'film', positionSeconds: 42, finished: false };
  const b = { titleId: 'second', positionSeconds: 55, finished: false };
  f.home.watched(a);
  const first = f.home.reconcile(a);
  const held = await f.asked('ambient');
  f.home.watched(b);
  const second = f.home.reconcile(b);
  held.resolve(continuingHome(['film', 42]));
  const batch = await f.asked('ambient', 1);
  const loading = f.home.load();
  const load = await f.asked('load');
  batch.resolve(continuingHome(['second', 55], ['film', 42]));
  await Promise.all([first, second]);
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['second', 55], ['film', 42]]);
  load.resolve(newerHome());
  await loading;
  const rows = f.box.get().home.value!.rows;
  expect(rows.find(row => row.id === 'latest')?.items.map(card => card.id)).toEqual(['latest']);
  expect(onContinue(rows)).toEqual([['second', 55], ['film', 42]]);
});

for (const repliesWith of ['page', 'batch'] as const) {
  for (const outcome of ['pending', 'accepted', 'rejected'] as const) {
    test(`a ${repliesWith} does not bring back a title whose removal is waiting on the server (${outcome})`, async () => {
      const f = interleaving(0, { now: 0 }, progressBootstrap());
      await f.home.ensure();
      const stop = { titleId: 'film', positionSeconds: 42, finished: false };
      f.home.watched(stop);
      const first = f.home.reconcile(stop);
      const held = await f.asked('ambient');

      let reconciling = first;
      let reconcile = held;
      if (repliesWith === 'batch') {
        const second = { titleId: 'second', positionSeconds: 55, finished: false };
        f.home.watched(second);
        reconciling = f.home.reconcile(second);
        held.resolve(continuingHome(['film', 42]));
        reconcile = await f.asked('ambient', 1);
      }

      const loading = f.home.load();
      (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
      await loading;

      if (repliesWith === 'page') {
        reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
        await reconciling;
      }
      const paging = repliesWith === 'page' ? f.home.moreRows() : undefined;
      const page = paging && await f.asked('page');
      const catalogue = catalogueOn(f);
      const removals = [await catalogue.remove('film')];
      expect(onContinue(f.box.get().home.value!.rows).some(([id]) => id === 'film')).toBe(false);

      if (page) {
        // 'after' was not part of the stand-in: its removal comes from another surface.
        removals.push(await catalogue.remove('after'));
        page.resolve({ continuation: 'exhausted', items: [continueShelf([['film', 20], ['after', 9], ['third', 5]])] });
        await paging;
        expect(onContinue(f.box.get().home.value!.rows)).toEqual([['third', 5]]);
      } else {
        reconcile.resolve(continuingHome(['second', 55], ['film', 42]));
        await Promise.all([first, reconciling]);
        expect(onContinue(f.box.get().home.value!.rows)).toEqual([['second', 55]]);
      }
      expect(catalogue.sent.map(({ id }) => id)).toEqual(page ? ['film', 'after'] : ['film']);
      if (outcome === 'pending') return;

      const reads = repliesWith === 'batch' ? 2 : 1;
      if (outcome === 'accepted') {
        // A Home read asked for before the server answers the removal, answering after it.
        const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
        const read = await f.asked('ambient', reads);
        for (const { answer } of removals) answer.resolve(undefined);
        expect(await Promise.all(removals.map(({ done }) => done))).toEqual(removals.map(() => outcome));
        expect(onContinue(f.box.get().home.value!.rows)).toEqual(page ? [['third', 5]] : [['second', 55]]);
        read.resolve(continuingHome(['film', 42], ['after', 9], ['third', 5], ['second', 55]));
        await refreshing;
        // The confirmed removal keeps the titles off; accepting asked for no Home read of its own.
        expect(onContinue(f.box.get().home.value!.rows).map(([id]) => id)).toEqual(page ? ['third'] : ['second']);
        await f.settle();
        expect(f.askedBeyond('ambient', reads + 1)).toBe(false);
        return;
      }
      for (const { answer } of removals) answer.reject(new Error('refused'));
      expect(await Promise.all(removals.map(({ done }) => done))).toEqual(removals.map(() => outcome));
      // Refused: one Home read follows, and the titles come back with it.
      const read = await f.asked('ambient', reads);
      read.resolve(continuingHome(['film', 42], ['after', 9], ['third', 5], ['second', 55]));
      await f.settle();
      expect(onContinue(f.box.get().home.value!.rows).map(([id]) => id)).toEqual(['film', 'after', 'third', 'second']);
      expect(f.askedBeyond('ambient', reads + 1)).toBe(false);
    });
  }
}

for (const change of [{ continueWatching: false }, { played: true }] as const) {
  test(`PR 168 review: a late Home page respects ${Object.keys(change)[0]} made after it started`, async () => {
    const clock = { now: 0 };
    const f = interleaving(0, clock, progressBootstrap());
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const reconcile = await f.asked('ambient');
    const loading = f.home.load();
    (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
    await loading;
    reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
    await reconciling;

    // Capture only moreRows' lifetime timer. The response is still held by the transport.
    let expirePage: (() => void) | undefined;
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      if (delay === 180_000) expirePage = callback;
      return schedule(callback, delay);
    }) as typeof setTimeout;
    let paging: Promise<void>;
    try {
      paging = f.home.moreRows();
    } finally {
      globalThis.setTimeout = schedule;
    }
    const page = await f.asked('page');
    const write = { ...change };
    const operation = f.home.operation('after', write, f.box.get());
    operation.publish();
    // Once the write answers, the PR records the confirmed change in Home.
    const changed = (f.home as { changed?: (id: string, change: Change) => void }).changed;
    changed?.call(f.home, 'after', write);
    operation.settle(false, f.box.get());
    clock.now += 180_001;
    expirePage?.();
    // Run the next ledger retirement before the old page can publish.
    const otherChange: Change = { continueWatching: false };
    changed?.call(f.home, 'unrelated', otherChange);
    page.resolve({ continuation: 'exhausted', items: [continueShelf([['film', 20], ['after', 9]])] });
    await paging;
    expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42]]);
  });
}

/** Home with a temporary Continue shelf ([film] at 42) and a Home cursor, and a Home page asked
 * for whose lifetime the test ends (`expire`). */
async function pageOutlivingItsLifetime() {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const reconcile = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
  await loading;
  reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
  await reconciling;
  let expire: (() => void) | undefined;
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    if (delay === 180_000) expire = callback;
    return schedule(callback, delay);
  }) as typeof setTimeout;
  let paging: Promise<void>;
  try {
    paging = f.home.moreRows();
  } finally {
    globalThis.setTimeout = schedule;
  }
  const page = await f.asked('page');
  return { f, paging, page, expire: () => expire?.() };
}

const pageWith = (...titles: [string, number][]) => ({ continuation: 'exhausted', nextCursor: '', items: [continueShelf(titles)] });

test('a Home page past its lifetime leaves the cursor to a retry, which it cannot overwrite or fail', async () => {
  for (const late of ['answers', 'fails'] as const) {
    const { f, paging, page, expire } = await pageOutlivingItsLifetime();
    expire();
    expect(f.box.get().home.moreRows).toBe('idle');
    expect(f.box.get().home.value!.nextCursor).toBe('home-2');
    const retrying = f.home.moreRows();
    const retry = await f.asked('page', 1);
    expect(f.box.get().home.moreRows).toBe('loading');
    // The first request answers after the retry was asked for: it publishes nothing and leaves the retry loading.
    if (late === 'answers') page.resolve(pageWith(['film', 20], ['after', 9]));
    else page.reject(refused());
    await paging;
    expect({ late, moreRows: f.box.get().home.moreRows, continuing: onContinue(f.box.get().home.value!.rows), cursor: f.box.get().home.value!.nextCursor })
      .toEqual({ late, moreRows: 'loading', continuing: [['film', 42]], cursor: 'home-2' });
    retry.resolve(pageWith(['film', 20], ['third', 5]));
    await retrying;
    expect({ late, moreRows: f.box.get().home.moreRows, continuing: onContinue(f.box.get().home.value!.rows), cursor: f.box.get().home.value!.nextCursor })
      .toEqual({ late, moreRows: 'end', continuing: [['film', 42], ['third', 5]], cursor: '' });
  }
});

test('a Home page answering within its lifetime completes the temporary shelf and takes the cursor', async () => {
  const { f, paging, page } = await pageOutlivingItsLifetime();
  page.resolve(pageWith(['film', 20], ['after', 9]));
  await paging;
  expect({ moreRows: f.box.get().home.moreRows, continuing: onContinue(f.box.get().home.value!.rows), cursor: f.box.get().home.value!.nextCursor })
    .toEqual({ moreRows: 'end', continuing: [['film', 42], ['after', 9]], cursor: '' });
});

for (const repliesWith of ['page', 'batch'] as const) {
  test(`a ${repliesWith} adds a title again once every removal of it was refused, not while one is still waiting`, async () => {
    const f = interleaving(0, { now: 0 }, progressBootstrap());
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const first = f.home.reconcile(stop);
    const held = await f.asked('ambient');
    let reconciling = first;
    let reconcile = held;
    if (repliesWith === 'batch') {
      const second = { titleId: 'second', positionSeconds: 55, finished: false };
      f.home.watched(second);
      reconciling = f.home.reconcile(second);
      held.resolve(continuingHome(['film', 42]));
      reconcile = await f.asked('ambient', 1);
    }
    const loading = f.home.load();
    (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
    await loading;
    if (repliesWith === 'page') {
      reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
      await reconciling;
    }
    const paging = repliesWith === 'page' ? f.home.moreRows() : undefined;
    const page = paging && await f.asked('page');
    const catalogue = catalogueOn(f);
    // Two removals of one title, from two surfaces: the first is refused at once, the second waits.
    const title = page ? 'after' : 'film';
    const refused = await catalogue.remove(title);
    const waiting = await catalogue.remove(title);
    refused.answer.reject(new Error('refused'));
    expect(await refused.done).toBe('rejected');
    // A third title's removal is refused before the answer lands: nothing holds that one back.
    const other = await catalogue.remove(page ? 'third' : 'second');
    other.answer.reject(new Error('refused'));
    expect(await other.done).toBe('rejected');
    if (page) {
      page.resolve({ continuation: 'exhausted', items: [continueShelf([['film', 20], ['after', 9], ['third', 5]])] });
      await paging;
      expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42], ['third', 5]]);
    } else {
      reconcile.resolve(continuingHome(['second', 55], ['film', 42]));
      await Promise.all([first, reconciling]);
      expect(onContinue(f.box.get().home.value!.rows)).toEqual([['second', 55]]);
    }
    waiting.answer.reject(new Error('refused'));
    expect(await waiting.done).toBe('rejected');
  });
}

test('a page or batch landing after a removal was refused adds the title', async () => {
  for (const repliesWith of ['page', 'batch'] as const) {
    const f = interleaving(0, { now: 0 }, progressBootstrap());
    await f.home.ensure();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const first = f.home.reconcile(stop);
    const held = await f.asked('ambient');
    let reconciling = first;
    let reconcile = held;
    if (repliesWith === 'batch') {
      const second = { titleId: 'second', positionSeconds: 55, finished: false };
      f.home.watched(second);
      reconciling = f.home.reconcile(second);
      held.resolve(continuingHome(['film', 42]));
      reconcile = await f.asked('ambient', 1);
    }
    const loading = f.home.load();
    (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
    await loading;
    if (repliesWith === 'page') {
      reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
      await reconciling;
    }
    const paging = repliesWith === 'page' ? f.home.moreRows() : undefined;
    const page = paging && await f.asked('page');
    const catalogue = catalogueOn(f);
    const removal = await catalogue.remove(page ? 'after' : 'film');
    removal.answer.reject(new Error('refused'));
    expect(await removal.done).toBe('rejected');
    if (page) {
      page.resolve({ continuation: 'exhausted', items: [continueShelf([['film', 20], ['after', 9]])] });
      await paging;
      expect({ repliesWith, continuing: onContinue(f.box.get().home.value!.rows) }).toEqual({ repliesWith, continuing: [['film', 42], ['after', 9]] });
    } else {
      reconcile.resolve(continuingHome(['second', 55], ['film', 42]));
      await Promise.all([first, reconciling]);
      expect({ repliesWith, continuing: onContinue(f.box.get().home.value!.rows) }).toEqual({ repliesWith, continuing: [['second', 55], ['film', 42]] });
    }
  }
});

/** Home with a temporary Continue shelf ([film] at 42) and a Home page asked for, plus a Catalogue. */
async function temporaryShelfWithPage() {
  const f = interleaving(0, { now: 0 }, progressBootstrap());
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const reconcile = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
  await loading;
  reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
  await reconciling;
  const paging = f.home.moreRows();
  const page = await f.asked('page');
  return { f, paging, page, catalogue: catalogueOn(f) };
}

test('a refused removal of a title on a temporary shelf that a page completed meanwhile is followed by one Home read, which brings it back', async () => {
  for (const removalAnswered of ['before the page', 'after the page'] as const) {
    const { f, paging, page, catalogue } = await temporaryShelfWithPage();
    const removal = await catalogue.remove('film');
    expect(onContinue(f.box.get().home.value!.rows)).toEqual([]);
    const land = async () => { page.resolve(pageWith(['film', 20], ['after', 9])); await paging; };
    if (removalAnswered === 'after the page') await land();
    removal.answer.reject(new Error('refused'));
    expect(await removal.done).toBe('rejected');
    if (removalAnswered === 'before the page') await land();
    expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42], ['after', 9]]);
    const read = await f.asked('ambient', 1);
    read.resolve(continuingHome(['film', 42], ['after', 9]));
    await f.settle();
    expect({ removalAnswered, continuing: onContinue(f.box.get().home.value!.rows) }).toEqual({ removalAnswered, continuing: [['film', 42], ['after', 9]] });
    expect(f.askedBeyond('ambient', 2)).toBe(false);
  }
});

test('when the Home read after a refused removal fails, the restored card stays and nothing reads again', async () => {
  const { f, paging, page, catalogue } = await temporaryShelfWithPage();
  const removal = await catalogue.remove('film');
  page.resolve(pageWith(['film', 20], ['after', 9]));
  await paging;
  removal.answer.reject(new Error('refused'));
  expect(await removal.done).toBe('rejected');
  (await f.asked('ambient', 1)).reject(refused());
  await f.settle();
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42], ['after', 9]]);
  expect(f.box.get().home.load).toBe('ready');
  expect(f.askedBeyond('ambient', 2)).toBe(false);
});

test('a refused change other than a Continue removal asks for no Home read', async () => {
  const { f, catalogue } = await temporaryShelfWithPage();
  const done = (async () => {
    const before = catalogue.sent.length;
    const marking = catalogue.mark('film');
    while (catalogue.sent.length === before) await new Promise(resolve => setTimeout(resolve, 0));
    catalogue.sent[before]!.answer.reject(new Error('refused'));
    return marking;
  })();
  expect(await done).toBe('rejected');
  await f.settle();
  expect(f.askedBeyond('ambient', 1)).toBe(false);
});

test('while a second removal of a title on show waits, the first one refused does not show it again, nor does a page keep it', async () => {
  const { f, paging, page, catalogue } = await temporaryShelfWithPage();
  const first = await catalogue.remove('film');
  const second = await catalogue.remove('film');
  first.answer.reject(new Error('refused'));
  expect(await first.done).toBe('rejected');
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([]);
  page.resolve(pageWith(['film', 20], ['after', 9]));
  await paging;
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['after', 9]]);
  expect(f.askedBeyond('ambient', 1)).toBe(false);
  second.answer.reject(new Error('refused'));
  expect(await second.done).toBe('rejected');
  (await f.asked('ambient', 1)).resolve(continuingHome(['film', 42], ['after', 9]));
  await f.settle();
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42], ['after', 9]]);
});

test('a removal hold outlives a reset of Home alone (a first library hidden), not a new session', async () => {
  for (const reset of ['Home alone', 'new session'] as const) {
    const f = interleaving(0, { now: 0 }, progressBootstrap());
    await f.home.ensure();
    const catalogue = catalogueOn(f);
    await catalogue.remove('after');
    // Hiding a first library cancels Home's reads and what they hold (Home's own reset of them).
    if (reset === 'new session') {
      f.reset();
      expect((f.home as unknown as { removals: Map<string, unknown> }).removals.size).toBe(0);
      continue;
    }
    (f.home as unknown as { cancelReads(): void }).cancelReads();
    const stop = { titleId: 'film', positionSeconds: 42, finished: false };
    f.home.watched(stop);
    const reconciling = f.home.reconcile(stop);
    const reconcile = await f.asked('ambient');
    const loading = f.home.load();
    (await f.asked('load')).resolve({ ...newerHome(), nextCursor: 'home-2' });
    await loading;
    reconcile.resolve({ ...withOther(42, 'stale'), nextCursor: 'home-2' });
    await reconciling;
    const paging = f.home.moreRows();
    (await f.asked('page')).resolve(pageWith(['film', 20], ['after', 9], ['third', 5]));
    await paging;
    expect(onContinue(f.box.get().home.value!.rows).map(([id]) => id)).toEqual(['film', 'third']);
  }
});

test('the Home read a refused removal needs is asked again when a stop revokes it, or revokes the read already out that it waited for', async () => {
  for (const out of ['its own read', 'an ambient read already out'] as const) {
    const { f, paging, page, catalogue } = await temporaryShelfWithPage();
    const removal = await catalogue.remove('film');
    page.resolve(pageWith(['film', 20], ['after', 9]));
    await paging;
    const refreshing = out === 'an ambient read already out' ? f.home.refresh('ambient', Date.now() + 61_000) : undefined;
    if (refreshing) await f.asked('ambient', 1);
    removal.answer.reject(new Error('refused'));
    expect(await removal.done).toBe('rejected');
    if (!refreshing) await f.asked('ambient', 1);
    expect({ out, asked: f.askedBeyond('ambient', 2) }).toEqual({ out, asked: false });
    // Another title stops: Home's read out is revoked.
    f.home.watched({ titleId: 'other', positionSeconds: 5, finished: false });
    await refreshing;
    const again = await f.asked('ambient', 2);
    again.resolve(continuingHome(['film', 42], ['after', 9]));
    await f.settle();
    expect({ out, continuing: onContinue(f.box.get().home.value!.rows) }).toEqual({ out, continuing: [['film', 42], ['after', 9]] });
    expect({ out, asked: f.askedBeyond('ambient', 3) }).toEqual({ out, asked: false });
  }
});

test('a Home read after a refused removal that outlives its lifetime is not asked again', async () => {
  const lifetimes: (() => void)[] = [];
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    if (delay === 180_000) lifetimes.push(callback);
    return schedule(callback, delay);
  }) as typeof setTimeout;
  try {
    const { f, paging, page, catalogue } = await temporaryShelfWithPage();
    const removal = await catalogue.remove('film');
    page.resolve(pageWith(['film', 20], ['after', 9]));
    await paging;
    removal.answer.reject(new Error('refused'));
    expect(await removal.done).toBe('rejected');
    await f.asked('ambient', 1);
    // The server never answers: each read's lifetime runs out in turn.
    for (let expiry = 0; expiry < 3; expiry++) {
      const asked = lifetimes.length;
      for (const expire of lifetimes.splice(0, asked)) expire();
      await f.settle();
    }
    expect(f.askedBeyond('ambient', 2)).toBe(false);
    expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42], ['after', 9]]);
  } finally {
    globalThis.setTimeout = schedule;
  }
});

test('the Home read after a refused removal does not bring back a title whose own removal still waits', async () => {
  const { f, paging, page, catalogue } = await temporaryShelfWithPage();
  const film = await catalogue.remove('film');
  const after = await catalogue.remove('after');
  page.resolve(pageWith(['film', 20], ['after', 9], ['third', 5]));
  await paging;
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['third', 5]]);
  after.answer.reject(new Error('refused'));
  expect(await after.done).toBe('rejected');
  (await f.asked('ambient', 1)).resolve(continuingHome(['film', 42], ['after', 9], ['third', 5]));
  await f.settle();
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['after', 9], ['third', 5]]);
  film.answer.reject(new Error('refused'));
  expect(await film.done).toBe('rejected');
  (await f.asked('ambient', 2)).resolve(continuingHome(['film', 42], ['after', 9], ['third', 5]));
  await f.settle();
  expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 42], ['after', 9], ['third', 5]]);
});
for (const path of ['page', 'load', 'overtaken own reconcile', 'whole reconcile'] as const) {
  test(`a pending removal holds through ${path}`, async () => {
    const f = interleaving(0, { now: 0 }, { ...newerHome(), nextCursor: 'more' });
    await f.home.ensure();
    const removal = await catalogueOn(f).remove('film');
    const seen: string[][] = [];
    f.box.subscribe(() => seen.push(onContinue(f.box.get().home.value!.rows).map(([id]) => String(id))));
    const both = continuingHome(['film', 42], ['other', 9]);
    if (path === 'page') {
      const work = f.home.moreRows();
      (await f.requested('page')).resolve(pageWith(['film', 42], ['other', 9]));
      await work;
    } else if (path === 'load') {
      const work = f.home.load();
      (await f.requested('load')).resolve(both);
      await work;
    } else {
      const stop = { titleId: 'film', positionSeconds: 42, finished: false };
      f.home.watched(stop);
      const work = f.home.reconcile(stop);
      const read = await f.requested('ambient');
      if (path === 'overtaken own reconcile') {
        const load = f.home.load();
        (await f.requested('load')).resolve(continuingHome(['other', 9]));
        await load;
      }
      read.resolve(both);
      await work;
    }
    removal.answer.resolve(undefined);
    await removal.done;
    expect(seen.filter(ids => ids.includes('film'))).toEqual([]);
    expect(seen.at(-1)).toEqual(['other']);
  });
}

test('a refusal restores both unsettled stops through a later load at every publication', async () => {
  const f = interleaving(0, { now: 0 }, newerHome());
  await f.home.ensure();
  const stop = (titleId: string, positionSeconds: number) => {
    const value = { titleId, positionSeconds, finished: false };
    f.home.watched(value);
    return f.home.reconcile(value);
  };
  const first = stop('film', 42);
  const a = await f.requested('ambient');
  const removal = await catalogueOn(f).remove('film');
  const second = stop('second', 55);
  const b = await f.requested('ambient', 1);
  removal.answer.reject(new Error('refused'));
  expect(await removal.done).toBe('rejected');
  const both = continuingHome(['second', 55], ['film', 42]);
  (await f.requested('ambient', 2)).resolve(both);
  for (let turn = 0; turn < 100 && !onContinue(f.box.get().home.value!.rows).length; turn++) await Promise.resolve();
  const seen: unknown[] = [];
  f.box.subscribe(() => seen.push(onContinue(f.box.get().home.value!.rows)));
  const load = f.home.load();
  (await f.requested('load')).resolve(newerHome());
  await load;
  b.resolve(both);
  a.resolve(continuingHome(['film', 42]));
  await Promise.all([first, second]);
  expect(seen.length).toBeGreaterThan(0);
  for (const state of seen) expect(state).toEqual([['second', 55], ['film', 42]]);
});

test('a write deadline reports failure and a late acceptance cannot release a newer removal or cross a reset', async () => {
  for (const reset of [false, true]) {
    const f = interleaving();
    await f.home.ensure();
    const deadlines: (() => void)[] = [];
    const catalogue = catalogueOn(f, (fn, ms) => {
      expect(ms).toBe(20_000);
      deadlines.push(fn);
      return deadlines.length as unknown as ReturnType<typeof setTimeout>;
    });
    const first = await catalogue.remove('film');
    deadlines[0]!();
    expect(await first.done).toBe('rejected');
    const recovery = await f.requested('ambient');
    expect(onContinue(f.box.get().home.value!.rows)).toEqual([]);
    recovery.resolve(continuingHome(['film', 35], ['other', 9]));
    for (let step = 0; step < 100 && !onContinue(f.box.get().home.value!.rows).length; step++) await Promise.resolve();
    expect(onContinue(f.box.get().home.value!.rows)).toEqual([['film', 35], ['other', 9]]);
    if (reset) {
      f.reset();
      const load = f.home.load();
      (await f.requested('load')).resolve(continuingHome(['film', 12]));
      await load;
    }
    const newer = await catalogue.remove('film');
    let writes = 0;
    const unsubscribe = f.box.subscribe(() => { writes++; });
    first.answer.resolve(undefined);
    for (let step = 0; step < 20; step++) await Promise.resolve();
    unsubscribe();
    expect(writes).toBe(0);
    expect(f.askedBeyond('ambient', 1)).toBe(false);
    expect(onContinue(f.box.get().home.value!.rows)).toEqual(reset ? [] : [['other', 9]]);
    newer.answer.reject(new Error('refused'));
    expect(await newer.done).toBe('rejected');
    expect(onContinue(f.box.get().home.value!.rows)[0]).toEqual(['film', reset ? 12 : 35]);
    (await f.requested('ambient', 1)).resolve(continuingHome(['film', 35]));
  }
});

test('interleaving rejects a Home snapshot written outside the boundary', async () => {
  const f = interleaving();
  await f.home.ensure();
  expect(() => f.box.update('home', () => initialHome)).toThrow('outside Home');
});
