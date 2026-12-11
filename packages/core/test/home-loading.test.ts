import { expect, setSystemTime, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { HOME_REFRESH_FAILURE_FLOOR_MS, HOME_REFRESH_SPACING_MS, HOME_SLOW_MS, Home, homePresentation, initialHome, reconcilesHome } from '../src/store/home';
import { StateBox, idle, type Load } from '../src/store/state';
import type { VelaState } from '../src/store';
import { Session } from '../src/store/session';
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
  // Only a row that is not a progress shelf changed.
  suggested = 'other';
  await home.refresh('ambient', time + HOME_REFRESH_SPACING_MS);
  expect(box.get().home.value!.rows[1]!.items[0]!.id).toBe('other');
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

/** Home showing `film` at 10, with an ambient read, a load and a shelf read each held until the test lets it answer. */
function interleaving(reconcileSpacingMs = 0) {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const gate = () => ({ answer: Promise.withResolvers<unknown>(), asked: Promise.withResolvers<void>() });
  type Gate = ReturnType<typeof gate>;
  const gates: Record<'ambient' | 'load' | 'shelf', Gate[]> = { ambient: [], load: [], shelf: [] };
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
      return loads++ ? take(gates.load) as Promise<Bootstrap> : progressBootstrap('film', 10);
    },
    row: async () => take(gates.shelf),
  };
  let resets: () => void = () => {};
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { resets = fn; }, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} } as unknown as Session;
  const home = new Home(box, session, () => 640, HOME_SLOW_MS, 1, reconcileSpacingMs);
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
  return { box, home, session, progress, asked, askedOrDone, reset, settle, askedBeyond };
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

test('a load started after a stop publishes the server\'s answer if it lands first, as on main, and the reconcile then publishes', async () => {
  const f = interleaving();
  await f.home.ensure();
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  const reconciling = f.home.reconcile({ titleId: 'film', positionSeconds: 42, finished: false });
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  // The load is the newer read: its answer stands until the reconcile's.
  (await f.asked('load')).resolve(progressBootstrap('film', 20));
  await loading;
  expect(f.progress()).toBe(20);
  shelf.resolve(shelfRow('film', 42));
  await reconciling;
  expect(f.progress()).toBe(42);
  expect(f.box.get().home.progressRevision).toBe(1);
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
