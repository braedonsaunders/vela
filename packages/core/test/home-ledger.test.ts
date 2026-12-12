import { expect, setSystemTime, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { HOME_SLOW_MS, Home, LEDGER_MS, initialHome } from '../src/store/home';
import { StateBox, idle } from '../src/store/state';
import type { VelaState } from '../src/store';
import { Session } from '../src/store/session';
import type { Bootstrap } from '../src/wire';

const bootstrap = { viewer: { id: 'v', name: 'Viewer' }, heroes: [], rows: [], defaultSkinId: 'cinematic', capabilities: { skins: [], features: {} } } as unknown as Bootstrap;
const title = (id: string, positionSeconds: number, extra: Record<string, unknown> = {}, watch: Record<string, unknown> = {}) => ({
  id, kind: 'movie', name: id, summary: '', genres: [], durationSeconds: 100,
  artwork: [], watch: { positionSeconds, played: false, favorite: false, watchlisted: false, ...watch }, ...extra,
});
const item = (t: ReturnType<typeof title>) => ({ id: `entry:${t.id}`, kind: 'title', title: t, receiptToken: '' });
const row = (id: string, purpose: string, items: ReturnType<typeof title>[], more?: string) => ({
  id, name: id, purpose, receiptToken: '', continuation: more ? 'more' : 'exhausted', ...(more ? { nextCursor: more } : {}), items: items.map(item),
});
const boot = (rows: unknown[], nextCursor?: string) => ({ ...bootstrap, rows, ...(nextCursor ? { nextCursor } : {}) }) as unknown as Bootstrap;
const filmBoot = (p: number, nextCursor?: string, watch: Record<string, unknown> = {}) => boot([row('continue', 'continue', [title('film', p, {}, watch)])], nextCursor);
const twoBoot = (a: number, b: number) => boot([row('continue', 'continue', [title('film', a), title('show', b)])]);
const refused = () => new VelaError({ class: 'request', code: 'bad_request', message: 'refused', retry: { allowed: false } }, 400);

function harness(first: Bootstrap, clock = { now: 0 }) {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const gate = () => ({ answer: Promise.withResolvers<unknown>(), asked: Promise.withResolvers<void>() });
  type Gate = ReturnType<typeof gate>;
  const gates: Record<'ambient' | 'load' | 'shelf' | 'rows' | 'page', Gate[]> = { ambient: [], load: [], shelf: [], rows: [], page: [] };
  let loads = 0;
  const take = (list: Gate[]) => { const next = gate(); list.push(next); next.asked.resolve(); return next.answer.promise; };
  const api = {
    home: async (fresh = false) => fresh ? take(gates.ambient) : loads++ ? take(gates.load) : first,
    row: async (_id: string, cursor?: string) => take(cursor ? gates.page : gates.shelf),
    rows: async () => take(gates.rows),
  };
  let resets: () => void = () => {};
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { resets = fn; }, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }), check() {} } as unknown as Session;
  const home = new Home(box, session, () => 640, HOME_SLOW_MS, 1, 0, undefined, () => clock.now);
  const reset = () => { (session as unknown as { epoch: number }).epoch++; resets(); };
  const shown = (id: string) => [...box.get().home.value!.hero, ...box.get().home.value!.rows.flatMap(r => r.items)].filter(c => c.id === id).map(c => c.progressSeconds);
  const asked = async (kind: keyof typeof gates, n = 0) => {
    while (!gates[kind][n]) await new Promise(resolve => setTimeout(resolve, 0));
    return gates[kind][n]!.answer;
  };
  const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const size = () => (home as unknown as { ledger: Map<string, unknown> }).ledger.size;
  return { box, home, shown, asked, settle, reset, gates, size, clock };
}

// A further page of rows asked before a stop's reconcile settled lands after a later read showed the server.
test('moreRows started before settle, landing after a newer load, does not bring the settled stop back', async () => {
  const f = harness(filmBoot(10, 'c1'));
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const paging = f.home.moreRows();
  const page = await f.asked('rows');
  shelf.resolve(row('continue', 'continue', [title('film', 42)]));
  await reconciling;
  // Another device moves the film on; a load started after the settle shows it.
  const loading = f.home.load();
  (await f.asked('load')).resolve(filmBoot(95, 'c1'));
  await loading;
  expect(f.shown('film')).toEqual([95]);
  page.resolve({ items: [row('other', 'recommendation', [title('other', 0)])], continuation: 'exhausted' });
  await paging;
  expect({ film: f.shown('film'), appended: f.shown('other') }).toEqual({ film: [95], appended: [0] });
});

test('a row page (rowItems) started before settle, landing after a newer load, does not bring the settled stop back', async () => {
  const first = boot([row('continue', 'continue', [title('film', 10)], 'r1')]);
  const f = harness(first);
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const paging = f.home.rowItems('continue');
  const page = await f.asked('page');
  shelf.resolve(row('continue', 'continue', [title('film', 42)], 'r1'));
  await reconciling;
  const loading = f.home.load();
  (await f.asked('load')).resolve(boot([row('continue', 'continue', [title('film', 95)], 'r1')]));
  await loading;
  expect(f.shown('film')).toEqual([95]);
  page.resolve({ ...row('continue', 'continue', [title('x', 5)]) });
  await paging;
  expect({ film: f.shown('film'), appended: f.shown('x') }).toEqual({ film: [95], appended: [5] });
});


test('a reconcile reading Home itself, landing after a newer load, does not roll another title back', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const stop = { titleId: 'show', positionSeconds: 30, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const fresh = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).resolve(twoBoot(95, 30));
  await loading;
  expect(f.shown('film')).toEqual([95]);
  fresh.resolve(twoBoot(20, 30));
  await reconciling;
  expect(f.shown('film')).toEqual([95]);
});

test('a failing newer load with an older ambient read out: revocation survives the failure', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const refreshing = f.home.refresh('ambient', Date.now() + 61_000);
  const ambient = await f.asked('ambient');
  const loading = f.home.load();
  (await f.asked('load')).reject(refused());
  await loading;
  const afterFail = f.box.get().home.load;
  ambient.resolve(filmBoot(20));
  await refreshing;
  expect({ afterFail, load: f.box.get().home.load, progress: f.shown('film') }).toEqual({ afterFail: 'failed', load: 'failed', progress: [10] });
});

// viewer changes.
const ep = (p: number, watch: Record<string, unknown> = {}) => title('ep', p, { kind: 'episode', showId: 'show', seasonNumber: 1, episodeNumber: 2 }, watch);
test('season unwatched (season number only) while the stopped episode is not on Home: a later read shows the reset', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const stop = { titleId: 'ep', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('ambient');
  f.home.changed('season-1', { played: false, season: { showId: 'show', seasonNumber: 1 } });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient', 1)).resolve(boot([row('next', 'recommendation', [ep(0)]), row('continue', 'continue', [title('film', 10)])]));
  await mutating;
  expect(f.shown('ep')).toEqual([0]);
});

test('season marked watched after a stop of one of its episodes: a read after the mark shows played, not the stop', async () => {
  const f = harness(boot([row('continue', 'continue', [ep(10)])]));
  await f.home.ensure();
  const stop = { titleId: 'ep', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  f.home.changed('season-1', { played: true, season: { showId: 'show', seasonNumber: 1 } });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(boot([row('season', 'recommendation', [ep(0, { played: true })])]));
  await mutating;
  const card = f.box.get().home.value!.rows.flatMap(r => r.items).find(c => c.id === 'ep')!;
  expect([card.progressSeconds, card.played]).toEqual([0, true]);
});

test('show unwatched with a stop pending on one of its episodes; the stop\'s older shelf answer then lands', async () => {
  const f = harness(boot([row('continue', 'continue', [ep(10)])]));
  await f.home.ensure();
  const stop = { titleId: 'ep', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  f.home.changed('show', { played: false });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(boot([row('next', 'recommendation', [ep(0)])]));
  await mutating;
  expect(f.shown('ep')).toEqual([0]);
  shelf.resolve(row('continue', 'continue', [ep(42)]));
  await reconciling;
  await f.settle();
  expect(f.shown('ep')).toEqual([0]);
});

test('episode marked watched while its stop is pending; older shelf answer lands after', async () => {
  const f = harness(boot([row('continue', 'continue', [ep(10)])]));
  await f.home.ensure();
  const stop = { titleId: 'ep', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  f.home.changed('ep', { played: true });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(boot([row('next', 'recommendation', [ep(0, { played: true })])]));
  await mutating;
  shelf.resolve(row('continue', 'continue', [ep(42)]));
  await reconciling;
  await f.settle();
  const cards = f.box.get().home.value!.rows.flatMap(r => r.items).filter(c => c.id === 'ep');
  expect(cards.map(c => [c.progressSeconds, c.played])).toEqual([[0, true]]);
});

test('unwatching a different title leaves a pending stop kept', async () => {
  const f = harness(twoBoot(10, 10));
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  void f.home.reconcile(stop);
  await f.asked('shelf');
  f.home.changed('show', { played: false });
  const mutating = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(twoBoot(20, 0));
  await mutating;
  expect([f.shown('film'), f.shown('show')]).toEqual([[42], [0]]);
});

// settled-at-generation and two stops.
test('a load started before settle lands late after a read that showed the server: dropped', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const stop = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(stop);
  const reconciling = f.home.reconcile(stop);
  const shelf = await f.asked('shelf');
  const loading = f.home.load();
  const load = await f.asked('load');
  shelf.resolve(row('continue', 'continue', [title('film', 42)]));
  await reconciling;
  const mutating = f.home.refresh('mutation');
  // mutation waits for the load; resolve load first then mutation answers 95
  load.resolve(filmBoot(20));
  await loading;
  expect(f.shown('film')).toEqual([42]);
  (await f.asked('ambient')).resolve(filmBoot(95));
  await mutating;
  expect(f.shown('film')).toEqual([95]);
});

test('two stops on one title, reconciles interleaved, first settles before the second stop; lagging load', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const first = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(first);
  const r1 = f.home.reconcile(first);
  const loading = f.home.load();
  const load = await f.asked('load');
  (await f.asked('shelf')).resolve(row('continue', 'continue', [title('film', 42)]));
  await r1;
  const second = { titleId: 'film', positionSeconds: 60, finished: false };
  f.home.watched(second);
  const r2 = f.home.reconcile(second);
  const shelf2 = await f.asked('shelf', 1);
  load.resolve(filmBoot(42));
  await loading;
  expect(f.shown('film')).toEqual([60]);
  shelf2.resolve(row('continue', 'continue', [title('film', 60)]));
  await r2;
  expect(f.shown('film')).toEqual([60]);
  expect(f.box.get().home.progressRevision).toBe(2);
});

test('stop of another title replaces the first reconcile: a newer undated server value for the first after both settle', async () => {
  const f = harness(twoBoot(10, 10));
  await f.home.ensure();
  const film = { titleId: 'film', positionSeconds: 42, finished: false };
  f.home.watched(film);
  const rf = f.home.reconcile(film);
  const s1 = await f.asked('shelf');
  const show = { titleId: 'show', positionSeconds: 30, finished: false };
  f.home.watched(show);
  const rs = f.home.reconcile(show);
  s1.resolve(twoBoot(42, 10).rows[0]);
  (await f.asked('shelf', 1)).resolve(twoBoot(42, 30).rows[0]);
  await rf; await rs; await f.settle();
  // Both reconciles done. Another device moves the film to 95 (undated).
  const loading = f.home.load();
  (await f.asked('load')).resolve(twoBoot(95, 30));
  await loading;
  expect(f.shown('film')).toEqual([95]);
});

// expiry and wall clock.
test('expiry exactly at LEDGER_MS on the injected clock, and the wall clock moving does not expire', async () => {
  const clock = { now: 500 };
  const f = harness(filmBoot(10), clock);
  await f.home.ensure();
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  setSystemTime(new Date(Date.now() + 86_400_000));
  try {
    const a = f.home.load();
    (await f.asked('load')).resolve(filmBoot(20));
    await a;
    expect(f.shown('film')).toEqual([42]);
    clock.now += LEDGER_MS - 1;
    const b = f.home.load();
    (await f.asked('load', 1)).resolve(filmBoot(20));
    await b;
    expect(f.shown('film')).toEqual([42]);
    clock.now += 1;
    const c = f.home.load();
    (await f.asked('load', 2)).resolve(filmBoot(20));
    await c;
    expect(f.shown('film')).toEqual([20]);
  } finally { setSystemTime(); }
});

test('an entry expiring while a read is out: the read publishes the server', async () => {
  const clock = { now: 0 };
  const f = harness(filmBoot(10), clock);
  await f.home.ensure();
  f.home.watched({ titleId: 'film', positionSeconds: 42, finished: false });
  const a = f.home.load();
  const load = await f.asked('load');
  clock.now = LEDGER_MS;
  load.resolve(filmBoot(20));
  await a;
  expect(f.shown('film')).toEqual([20]);
});

// long session.
test('a long session of stops, reconciles and changes keeps the ledger bounded', async () => {
  const clock = { now: 0 };
  const f = harness(filmBoot(10), clock);
  await f.home.ensure();
  let max = 0, reads = 0;
  for (let n = 0; n < 600; n++) {
    clock.now += 1_000;
    const stop = { titleId: `t${n % 400}`, positionSeconds: n, finished: false };
    f.home.watched(stop);
    // Every fifth stop is reconciled; its title is not on Home, so the reconcile reads Home.
    if (n % 5 === 0) {
      const reconciling = f.home.reconcile(stop);
      (await f.asked('ambient', reads++)).resolve(filmBoot(10));
      await reconciling;
    }
    if (n % 3 === 0) f.home.changed(`s${n}`, { played: n % 2 === 0 });
    max = Math.max(max, f.size());
  }
  expect(f.box.get().home.progressRevision).toBe(120);
  // Writes per 120 s: 120 stops + 40 changes.
  expect(max).toBeLessThanOrEqual(161);
  clock.now += LEDGER_MS;
  const loading = f.home.load();
  (await f.asked('load')).resolve(filmBoot(5));
  await loading;
  expect(f.size()).toBe(0);
});
