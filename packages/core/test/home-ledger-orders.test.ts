import { expect, test } from 'bun:test';
import { HOME_SLOW_MS, Home, LEDGER_MS, initialHome } from '../src/store/home';
import { StateBox, idle } from '../src/store/state';
import type { VelaState } from '../src/store';
import { Session } from '../src/store/session';
import type { Bootstrap } from '../src/wire';
import { VelaError } from '../src/adapter/errors';
import { Catalogue } from '../src/store/catalogue';
const bootstrap = { viewer: { id: 'v', name: 'Viewer' }, heroes: [], rows: [], defaultSkinId: 'cinematic', capabilities: { skins: [], features: {} } } as unknown as Bootstrap;
const title = (id: string, positionSeconds: number, extra: Record<string, unknown> = {}, watch: Record<string, unknown> = {}) => ({
  id, kind: 'movie', name: id, summary: '', genres: [], durationSeconds: 100,
  artwork: [], watch: { positionSeconds, played: false, favorite: false, watchlisted: false, ...watch }, ...extra,
});
type T = ReturnType<typeof title>;
const item = (t: T) => ({ id: `entry:${t.id}`, kind: 'title', title: t, receiptToken: '' });
const row = (id: string, purpose: string, items: T[], more?: string) => ({
  id, name: id, purpose, receiptToken: '', continuation: more ? 'more' : 'exhausted', ...(more ? { nextCursor: more } : {}), items: items.map(item),
});
const hero = (t: T) => ({ title: t, reason: 'resume', action: { kind: 'resume', titleId: t.id }, receiptToken: '' });
const boot = (rows: unknown[], nextCursor?: string, heroes: unknown[] = []) => ({ ...bootstrap, heroes, rows, ...(nextCursor ? { nextCursor } : {}) }) as unknown as Bootstrap;
const film = (p: number, w: Record<string, unknown> = {}) => title('film', p, {}, w);
const filmBoot = (p: number, nextCursor?: string, w: Record<string, unknown> = {}) => boot([row('continue', 'continue', [film(p, w)])], nextCursor);
const ep = (id: string, p: number, watch: Record<string, unknown> = {}) => title(id, p, { kind: 'episode', showId: 'show', seasonNumber: 1, episodeNumber: id === 'ep' ? 2 : 3 }, watch);
const refused = () => new VelaError({ class: 'request', code: 'bad_request', message: 'refused', retry: { allowed: false } }, 400);
const D = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();

function harness(first: Bootstrap, clock = { now: 0 }) {
  const box = new StateBox({ home: initialHome, libraries: idle() } as unknown as VelaState);
  const gate = () => ({ answer: Promise.withResolvers<unknown>() });
  type Gate = ReturnType<typeof gate>;
  const gates: Record<'ambient' | 'load' | 'shelf' | 'rows' | 'page', Gate[]> = { ambient: [], load: [], shelf: [], rows: [], page: [] };
  let loads = 0;
  const take = (list: Gate[]) => { const next = gate(); list.push(next); return next.answer.promise; };
  const api = {
    home: async (fresh = false) => fresh ? take(gates.ambient) : loads++ ? take(gates.load) : first,
    row: async (_id: string, cursor?: string) => take(cursor ? gates.page : gates.shelf),
    rows: async () => take(gates.rows),
  };
  let resets: () => void = () => {};
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset(fn: () => void) { resets = fn; }, negotiate: async () => {},
    ready: async () => ({ adapter: api, images: async () => undefined }),
    check(epoch: number) { if (epoch !== (this as { epoch: number }).epoch) throw new Error('stale'); } } as unknown as Session;
  const home = new Home(box, session, () => 640, HOME_SLOW_MS, 1, 0, undefined, () => clock.now);
  const reset = () => { (session as unknown as { epoch: number }).epoch++; resets(); };
  const all = () => { const v = box.get().home.value; return v ? [...v.hero, ...v.rows.flatMap(r => r.items)] : []; };
  const shown = (id: string) => all().filter(c => c.id === id).map(c => c.progressSeconds);
  const played = (id: string) => all().filter(c => c.id === id).map(c => [c.progressSeconds, c.played]);
  const issued = async (kind: keyof typeof gates, n = 0) => {
    for (let turn = 0; turn < 100; turn++) {
      const gate = gates[kind][n];
      if (gate) return gate.answer;
      await Promise.resolve();
    }
    throw new Error(`missing ${kind} request #${n}`);
  };
  const asked = async (kind: keyof typeof gates, n = 0) => {
    for (let i = 0; !gates[kind][n]; i++) { if (i > 2000) throw new Error(`never asked ${kind}#${n}`); await new Promise(r => setTimeout(r, 0)); }
    return gates[kind][n]!.answer;
  };
  const settle = async () => { for (let turn = 0; turn < 30; turn++) await new Promise(r => setTimeout(r, 0)); };
  const ledger = () => (home as unknown as { ledger: Map<string, unknown> }).ledger;
  return { box, home, shown, played, issued, asked, settle, reset, gates, ledger, clock };
}
/** The catalogue wired to Home as the store wires it: confirmed changes reach Home. */
const wiredCatalogue = (f: ReturnType<typeof harness>, adapter: object) => {
  const state = f.box.get() as unknown as Record<string, unknown>;
  if (!state.titles) f.box.replace({ ...state, titles: {}, related: {}, rows: {}, library: {}, collections: {},
    search: { query: '', generation: 0, fast: { status: 'idle', items: [], error: '', liveChannels: [], liveProgrammes: [] },
      descriptive: { status: 'idle', items: [], error: '', canRetry: false }, ai: { status: 'idle', items: [], error: '' } } } as never);
  const session = { epoch: 0, onReset() {}, key: () => 'k', check() {}, async ready() { return { adapter }; } };
  return new Catalogue(f.box, session as unknown as Session, () => 640, {}, (id, change) => {
    if (id && change) f.home.changed(id, change);
    void f.home.refresh('mutation');
  }, false, undefined);
};
const stopOf = (titleId: string, positionSeconds: number, viewedAt?: string) => ({ titleId, positionSeconds, finished: false, ...(viewedAt ? { viewedAt } : {}) });
const cont = (items: T[]) => row('continue', 'continue', items);

// ---------- (a) reconcile's own-title publication when not whole ----------
test('A1 not-whole reconcile: older-dated answer does not overwrite a newer later-dated load', async () => {
  const f = harness(filmBoot(10, undefined, { lastViewedAt: D(1) }));
  await f.home.ensure();
  const s = stopOf('film', 42, D(2));
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(95, undefined, { lastViewedAt: D(3) }));
  await l;
  expect(f.shown('film')).toEqual([95]);
  shelf.resolve(cont([film(42, { lastViewedAt: D(2) })]));
  await r; await f.settle();
  expect(f.shown('film')).toEqual([95]);
  // a read after settle with the same server
  const l2 = f.home.load();
  (await f.asked('load', 1)).resolve(filmBoot(95, undefined, { lastViewedAt: D(3) }));
  await l2;
  expect(f.shown('film')).toEqual([95]);
});
test('A2 not-whole reconcile: undated newer load, dated answer: keeps load? and revision bumps', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42, D(2));
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(95));
  await l;
  const before = f.shown('film');
  shelf.resolve(cont([film(42, { lastViewedAt: D(2) })]));
  await r; await f.settle();
  expect({ before, after: f.shown('film'), rev: f.box.get().home.progressRevision }).toEqual({ before: [42], after: [42], rev: 1 });
});
test('A4 not-whole reconcile: stop of film while a load published newer; stale undated answer cannot override later load', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(42));
  await l;
  shelf.resolve(cont([film(42)]));
  await r; await f.settle();
  // other device 95 undated afterwards
  const l2 = f.home.load();
  (await f.asked('load', 1)).resolve(filmBoot(95));
  await l2;
  expect(f.shown('film')).toEqual([95]);
});

// ---------- (b) covered ----------
test('B1 change marks a DIFFERENT episode of same season watched: stop on ep kept over lagging read', async () => {
  const f = harness(boot([cont([ep('ep', 10), ep('ep3', 0)])]));
  await f.home.ensure();
  const s = stopOf('ep', 42);
  f.home.watched(s);
  void f.home.reconcile(s);
  await f.asked('shelf');
  f.home.changed('ep3', { played: true });
  const m = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(boot([cont([ep('ep', 10), ep('ep3', 0, { played: true })])]));
  await m;
  expect(f.shown('ep')).toEqual([42]);
});
test('B1b different episode unwatched: stop kept', async () => {
  const f = harness(boot([cont([ep('ep', 10), ep('ep3', 0, { played: true })])]));
  await f.home.ensure();
  const s = stopOf('ep', 42);
  f.home.watched(s);
  void f.home.reconcile(s);
  await f.asked('shelf');
  f.home.changed('ep3', { played: false });
  const m = f.home.refresh('mutation');
  (await f.asked('ambient')).resolve(boot([cont([ep('ep', 10), ep('ep3', 0)])]));
  await m;
  expect(f.shown('ep')).toEqual([42]);
});
test('B2 unwatch show, THEN new stop on ep: a load that began before the unwatch does not bring the episode back', async () => {
  const f = harness(boot([cont([ep('ep', 10)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.changed('show', { played: false });
  const s = stopOf('ep', 42);
  f.home.watched(s);
  void f.home.reconcile(s);
  await f.asked('ambient'); // the unwatch took the episode off Continue: its reconcile reads Home
  const pre = f.shown('ep');
  load.resolve(boot([cont([ep('ep', 10)])]));
  await l;
  expect({ pre, post: f.shown('ep') }).toEqual({ pre: [], post: [] });
});
test('B2b unwatch show, THEN new stop on ep: read started after the stop (server lags at 0) shows the stop', async () => {
  const f = harness(boot([cont([ep('ep', 10)])]));
  await f.home.ensure();
  f.home.changed('show', { played: false });
  const s = stopOf('ep', 42);
  f.home.watched(s);
  void f.home.reconcile(s);
  await f.asked('ambient'); // the unwatch took the episode off Continue: its reconcile reads Home
  const m = f.home.refresh('mutation');
  (await f.asked('ambient', 1)).resolve(boot([cont([ep('ep', 0)])]));
  await m;
  expect(f.shown('ep')).toEqual([42]);
});
test('B3 episode watched then unwatched quickly: lagging read shows unwatched; read between shows unwatched', async () => {
  const f = harness(boot([row('rec', 'recommendation', [ep('ep', 10)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.changed('ep', { played: true });
  const m = f.home.refresh('mutation'); // waits for load
  f.home.changed('ep', { played: false });
  load.resolve(boot([row('rec', 'recommendation', [ep('ep', 10, { played: true })])]));
  await l;
  const a = f.played('ep');
  (await f.asked('ambient')).resolve(boot([row('rec', 'recommendation', [ep('ep', 0)])]));
  await m;
  expect({ a, b: f.played('ep') }).toEqual({ a: [[0, false]], b: [[0, false]] });
});
test('B4 show marked WATCHED after an episode stop: it leaves Continue at once, and a lagging pre-mark read does not bring it back', async () => {
  const f = harness(boot([cont([ep('ep', 10)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.watched(stopOf('ep', 42));
  f.home.changed('show', { played: true });
  const pre = f.played('ep');
  load.resolve(boot([cont([ep('ep', 10)])]));
  await l;
  expect({ pre, post: f.played('ep') }).toEqual({ pre: [], post: [] });
});
test('B5 change expiring before the stop entry: a load that began before both does not bring the episode back', async () => {
  const clock = { now: 0 };
  const f = harness(boot([cont([ep('ep', 10)])]), clock);
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.changed('show', { played: false });
  clock.now = 60_000;
  f.home.watched(stopOf('ep', 42));
  clock.now = LEDGER_MS + 1;
  load.resolve(boot([cont([ep('ep', 10)])]));
  await l;
  expect(f.shown('ep')).toEqual([]);
});

// ---------- (c) replaced stops ----------
async function twoTitles(answerB: [number, number]) {
  const f = harness(boot([cont([film(10), title('show', 10)])]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const ra = f.home.reconcile(stopOf('film', 42));
  const sa = await f.asked('shelf');
  f.home.watched(stopOf('show', 30));
  const rb = f.home.reconcile(stopOf('show', 30));
  sa.resolve(cont([film(42), title('show', 10)]));
  (await f.asked('shelf', 1)).resolve(cont([film(answerB[0]), title('show', answerB[1])]));
  await ra; await rb; await f.settle();
  return f;
}
test('C1 two titles back to back, second answer agrees on first: later undated 95 for film shows', async () => {
  const f = await twoTitles([42, 30]);
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(95), title('show', 30)])]));
  await l;
  expect(f.shown('film')).toEqual([95]);
});
test('C2 two titles back to back, second answer LAGS on first: later undated 95 for film (another device)', async () => {
  const f = await twoTitles([10, 30]);
  const mid = f.shown('film');
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(95), title('show', 30)])]));
  await l;
  expect({ mid, after: f.shown('film') }).toEqual({ mid: [42], after: [95] });
});
test('C3 three titles back to back, last answer records all', async () => {
  const f = harness(boot([cont([film(10), title('show', 10), title('doc', 10)])]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  void f.home.reconcile(stopOf('film', 42));
  const s1 = await f.asked('shelf');
  f.home.watched(stopOf('show', 30));
  void f.home.reconcile(stopOf('show', 30));
  f.home.watched(stopOf('doc', 50));
  const r = f.home.reconcile(stopOf('doc', 50));
  s1.resolve(cont([film(42), title('show', 10), title('doc', 10)]));
  (await f.asked('shelf', 1)).resolve(cont([film(42), title('show', 30), title('doc', 50)]));
  await r; await f.settle();
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(95), title('show', 96), title('doc', 97)])]));
  await l;
  expect([f.shown('film'), f.shown('show'), f.shown('doc'), f.ledger().size]).toEqual([[95], [96], [97], 3]);
});

test('D3 page landing after sign-out does nothing', async () => {
  const f = harness(filmBoot(10, 'c1'));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const p = f.home.moreRows();
  const page = await f.asked('rows');
  f.reset();
  page.resolve({ items: [row('again', 'recommendation', [film(10)])], continuation: 'exhausted' });
  await p;
  expect([f.box.get().home.value, f.box.get().home.moreRows, f.ledger().size]).toEqual([undefined, 'idle', 0]);
});
test('D4 rowItems page with the stopped title after settle (later-started page) shows the server', async () => {
  const f = harness(boot([row('continue', 'continue', [film(10)], 'r1')]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(row('continue', 'continue', [film(42)], 'r1'));
  await r;
  const p = f.home.rowItems('continue');
  (await f.asked('page')).resolve({ id: 'continue', items: [item(title('x', 3))], continuation: 'exhausted' });
  await p;
  expect([f.shown('film'), f.shown('x')]).toEqual([[42], [3]]);
});

// ---------- (e) copies dated differently ----------
test('E1 hero dated later than the stop, row dated earlier: all copies agree', async () => {
  const f = harness(boot([cont([film(10, { lastViewedAt: D(1) })])], undefined, [hero(film(10, { lastViewedAt: D(1) }))]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42, D(2)));
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(10, { lastViewedAt: D(1) })])], undefined, [hero(film(80, { lastViewedAt: D(3) }))]));
  await l;
  expect(f.shown('film')).toEqual([80, 80]);
});
test('E2 hero undated stale, row dated before stop: stop over both', async () => {
  const f = harness(boot([cont([film(10, { lastViewedAt: D(1) })])], undefined, [hero(film(10))]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42, D(2)));
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(10, { lastViewedAt: D(1) })])], undefined, [hero(film(10))]));
  await l;
  expect(f.shown('film')).toEqual([42, 42]);
});
test('E3 hero undated, row dated after stop: newer row value on both', async () => {
  const f = harness(boot([cont([film(10, { lastViewedAt: D(1) })])], undefined, [hero(film(10))]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42, D(2)));
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(70, { lastViewedAt: D(3) })])], undefined, [hero(film(10))]));
  await l;
  expect(f.shown('film')).toEqual([70, 70]);
});

// ---------- (f) titles that left Home ----------
test('F1 title left Home, reconcile settles, expires; later reads never resurrect a card', async () => {
  const clock = { now: 0 };
  const f = harness(boot([cont([film(10), title('show', 5)])]), clock);
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([title('show', 5)])]));
  await l;
  shelf.resolve(cont([title('show', 5)]));
  await r; await f.settle();
  const gone = f.shown('film');
  const l2 = f.home.load();
  (await f.asked('load', 1)).resolve(boot([cont([film(95), title('show', 5)])]));
  await l2;
  const back = f.shown('film');
  clock.now = LEDGER_MS;
  const l3 = f.home.load();
  (await f.asked('load', 2)).resolve(boot([cont([title('show', 5)])]));
  await l3;
  expect({ gone, back, end: f.shown('film'), size: f.ledger().size }).toEqual({ gone: [], back: [95], end: [], size: 0 });
});
test('F2 title left Home without a reconcile; expires while away; comes back stale: server shown', async () => {
  const clock = { now: 0 };
  const f = harness(filmBoot(10), clock);
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([title('show', 5)])]));
  await l;
  clock.now = LEDGER_MS;
  const l2 = f.home.load();
  (await f.asked('load', 1)).resolve(filmBoot(10));
  await l2;
  expect(f.shown('film')).toEqual([10]);
});

// ---------- general matrix ----------
test('G1 stop, reconcile bounded failure (shelf and Home refused): later read shows server; Home ready', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).reject(refused());
  (await f.asked('ambient')).reject(refused());
  await r; await f.settle();
  const mid = f.shown('film');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(95));
  await l;
  expect({ mid, after: f.shown('film'), load: f.box.get().home.load }).toEqual({ mid: [42], after: [95], load: 'ready' });
});
test('G2 mutation refresh fails during reconcile; stop kept; Home ready', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const m = f.home.refresh('mutation');
  (await f.asked('ambient')).reject(refused());
  await m;
  shelf.resolve(cont([film(42)]));
  await r;
  expect([f.shown('film'), f.box.get().home.load, f.box.get().home.progressRevision]).toEqual([[42], 'ready', 1]);
});
test('G3 sign-out mid reconcile: nothing of the old session shows; new session loads', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  f.reset();
  const e = f.home.ensure();
  (await f.asked('load')).resolve(filmBoot(7));
  await e;
  shelf.resolve(cont([film(42)]));
  await r; await f.settle();
  expect([f.shown('film'), f.box.get().home.load]).toEqual([[7], 'ready']);
});
test('G4 undone viewer action: unwatch then ambient lagging; then second stop same title; another title stop', async () => {
  const f = harness(boot([row('rec', 'recommendation', [film(10)]), cont([title('show', 10)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.changed('film', { played: true });
  f.home.watched(stopOf('show', 30));
  const r = f.home.reconcile(stopOf('show', 30));
  const sh = await f.asked('shelf');
  load.resolve(boot([row('rec', 'recommendation', [film(10)]), cont([title('show', 10)])]));
  await l;
  const a = [f.played('film'), f.shown('show')];
  sh.resolve(cont([title('show', 30)]));
  await r; await f.settle();
  expect([a, f.played('film'), f.shown('show')]).toEqual([[[[0, true]], [30]], [[0, true]], [30]]);
});
test('G5 Home first load failing with stop pending: failed, then retry recovers', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const l = f.home.load();
  (await f.asked('load')).reject(refused());
  await l;
  const st = f.box.get().home.load;
  const l2 = f.home.load();
  (await f.asked('load', 1)).resolve(filmBoot(10));
  await l2;
  expect([st, f.box.get().home.load, f.shown('film')]).toEqual(['failed', 'ready', [42]]);
});
test('G6 load superseded by a stop then fails: ready, not loading forever', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.watched(stopOf('film', 42));
  load.reject(refused());
  await l;
  expect([f.box.get().home.load, f.shown('film')]).toEqual(['ready', [42]]);
});

test('C2d second answer lags on first; other device value DATED later than the stop wins', async () => {
  const f = harness(boot([cont([film(10), title('show', 10)])]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42, D(2)));
  const ra = f.home.reconcile(stopOf('film', 42, D(2)));
  const sa = await f.asked('shelf');
  f.home.watched(stopOf('show', 30));
  const rb = f.home.reconcile(stopOf('show', 30));
  sa.resolve(cont([film(42), title('show', 10)]));
  (await f.asked('shelf', 1)).resolve(cont([film(10), title('show', 30)]));
  await ra; await rb; await f.settle();
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(95, { lastViewedAt: D(3) }), title('show', 30)])]));
  await l;
  expect(f.shown('film')).toEqual([95]);
});
test('C2e second answer lags on first; undated 95 hidden until expiry only', async () => {
  const clock = { now: 0 };
  const f = harness(boot([cont([film(10), title('show', 10)])]), clock);
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const ra = f.home.reconcile(stopOf('film', 42));
  const sa = await f.asked('shelf');
  f.home.watched(stopOf('show', 30));
  const rb = f.home.reconcile(stopOf('show', 30));
  sa.resolve(cont([film(42), title('show', 10)]));
  (await f.asked('shelf', 1)).resolve(cont([film(10), title('show', 30)]));
  await ra; await rb; await f.settle();
  clock.now = LEDGER_MS;
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([film(95), title('show', 30)])]));
  await l;
  expect(f.shown('film')).toEqual([95]);
});
// ---------- (g) readers finishing before the first Home load ----------
const firstLoad = () => Promise.withResolvers<Bootstrap>();
test('G7 a book\'s progress read finishing before the first Home load: Home still loads', async () => {
  const first = firstLoad();
  const f = harness(first.promise as unknown as Bootstrap);
  const e = f.home.ensure();
  const p = f.home.refreshProgress();
  (await f.asked('ambient')).resolve(filmBoot(5));
  await p;
  first.resolve(filmBoot(10));
  await e;
  expect([f.box.get().home.load, f.shown('film')]).toEqual(['ready', [10]]);
});
test('G8 a stop\'s reconcile finishing before the first Home load: Home still loads, with the stop', async () => {
  const first = firstLoad();
  const f = harness(first.promise as unknown as Bootstrap);
  const e = f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('ambient')).resolve(filmBoot(42));
  await r;
  first.resolve(filmBoot(10));
  await e;
  expect([f.box.get().home.load, f.shown('film')]).toEqual(['ready', [42]]);
});
test('G9 a See all resolve finishing before the first Home load: Home still loads', async () => {
  const first = firstLoad();
  const f = harness(first.promise as unknown as Bootstrap);
  const e = f.home.ensure();
  const r = f.home.resolveRow({ id: 'continue' } as never);
  (await f.asked('ambient')).resolve(filmBoot(5));
  await r;
  first.resolve(filmBoot(10));
  await e;
  expect([f.box.get().home.load, f.shown('film')]).toEqual(['ready', [10]]);
});

// ---------- (h) a confirmed change recorded after a read put a stop back ----------
test('H1 confirmed unwatch recorded after an older load put the stop back: Home shows it unwatched at once', async () => {
  const f = harness(boot([row('rec', 'recommendation', [film(10)])]));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([row('rec', 'recommendation', [film(10)])]));
  await l;
  const before = f.played('film');
  f.home.changed('film', { played: false });
  expect({ before, after: f.played('film') }).toEqual({ before: [[42, false]], after: [[0, false]] });
});
test('H2 show marked watched after an episode stop: a lagging pre-mark read shows the episode played', async () => {
  const f = harness(boot([row('rec', 'recommendation', [ep('ep', 10)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.watched(stopOf('ep', 42));
  f.home.changed('show', { played: true });
  const pre = f.played('ep');
  load.resolve(boot([row('rec', 'recommendation', [ep('ep', 20)])]));
  await l;
  expect({ pre, post: f.played('ep') }).toEqual({ pre: [[0, true]], post: [[0, true]] });
});

// ---------- (i) a show hero resuming an episode ----------
const showHero = () => hero(title('show', 0, { kind: 'show' }));
test('I1 a stop of the episode a show hero resumes moves the hero\'s resume, and a stale read keeps it', async () => {
  const f = harness(boot([cont([ep('ep', 20)])], undefined, [showHero()]));
  await f.home.ensure();
  const before = f.box.get().home.value!.heroActions[0]!;
  f.home.watched(stopOf('ep', 42));
  const stopped = f.box.get().home.value!.heroActions[0]!.progress;
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([ep('ep', 20)])], undefined, [showHero()]));
  await l;
  expect([before.targetId, before.progress, stopped, f.box.get().home.value!.heroActions[0]!.progress]).toEqual(['ep', 0.2, 0.42, 0.42]);
});
test('I2 a show hero\'s resume follows its episode\'s place on a reconciled shelf', async () => {
  const f = harness(boot([cont([ep('ep', 20)])], undefined, [showHero()]));
  await f.home.ensure();
  const s = stopOf('ep', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([ep('ep', 50)]));
  await r; await f.settle();
  expect([f.shown('ep'), f.box.get().home.value!.heroActions[0]!.progress]).toEqual([[50], 0.5]);
});

// ---------- (j) Continue removals and season matching ----------
test('J1 a confirmed Continue removal is kept over an older reconcile answer when its refresh fails; the stop\'s answer and bump stay', async () => {
  const f = harness(boot([cont([film(10), title('other', 20)])]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  f.home.changed('other', { continueWatching: false });
  const m = f.home.refresh('mutation');
  (await f.asked('ambient')).reject(refused());
  await m;
  shelf.resolve(cont([film(42), title('other', 20)]));
  await r; await f.settle();
  expect([f.shown('film'), f.shown('other'), f.box.get().home.progressRevision]).toEqual([[42], [], 1]);
});
test('J2 Specials marked watched leaves an episode of another season (its own season id, no number) as it is', async () => {
  const other = (p: number) => title('ep2', p, { kind: 'episode', showId: 'show', seasonId: 'season-2' });
  const f = harness(boot([cont([other(30)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.watched(stopOf('ep2', 42));
  f.home.changed('specials', { played: true, season: { showId: 'show', seasonNumber: 0 } });
  load.resolve(boot([cont([other(30)])]));
  await l;
  expect(f.shown('ep2')).toEqual([42]);
});

// ---------- (k) a page landing while an optimistic change is pending ----------
test('K1 a row page bringing a title marked watched while the mark is pending: a refused mark leaves both copies unwatched', async () => {
  const f = harness(boot([row('a', 'recommendation', [film(10)]), row('b', 'recommendation', [title('x', 3)], 'r1')]));
  await f.home.ensure();
  const state = f.box.get() as unknown as Record<string, unknown>;
  f.box.replace({ ...state, titles: {}, related: {}, rows: {}, library: {}, collections: {},
    search: { query: '', generation: 0, fast: { status: 'idle', items: [], error: '', liveChannels: [], liveProgrammes: [] },
      descriptive: { status: 'idle', items: [], error: '', canRetry: false }, ai: { status: 'idle', items: [], error: '' } } } as never);
  const refusal = Promise.withResolvers<never>();
  const adapter = { titleActions: async () => null, setTitleWatch: () => refusal.promise };
  const catalogue = wiredCatalogue(f, adapter);
  const marking = catalogue.setTitleWatch('film', { played: true });
  await f.settle();
  const p = f.home.rowItems('b');
  (await f.asked('page')).resolve({ id: 'b', items: [item(film(10))], continuation: 'exhausted' });
  await p;
  refusal.reject(new Error('refused'));
  await expect(marking).rejects.toThrow();
  expect(f.played('film')).toEqual([[10, false], [10, false]]);
});
test('A3 not-whole reconcile, answer dated later than lagging load: own place published, later read shows server', async () => {
  const f = harness(filmBoot(10, undefined, { lastViewedAt: D(1) }));
  await f.home.ensure();
  const s = stopOf('film', 42, D(2));
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(10, undefined, { lastViewedAt: D(1) }));
  await l;
  const mid = f.shown('film');
  shelf.resolve(cont([film(44, { lastViewedAt: D(2) })]));
  await r; await f.settle();
  const after = f.shown('film');
  const l2 = f.home.load();
  (await f.asked('load', 1)).resolve(filmBoot(44, undefined, { lastViewedAt: D(2) }));
  await l2;
  expect({ mid, after, last: f.shown('film'), rev: f.box.get().home.progressRevision }).toEqual({ mid: [42], after: [44], last: [44], rev: 1 });
});
test('B2c stop ep, unwatch show, stop ep again: a load that began before the unwatch does not bring the episode back', async () => {
  const f = harness(boot([cont([ep('ep', 10)])]));
  await f.home.ensure();
  f.home.watched(stopOf('ep', 30));
  const l = f.home.load();
  const load = await f.asked('load');
  f.home.changed('show', { played: false });
  const s = stopOf('ep', 42);
  f.home.watched(s);
  load.resolve(boot([cont([ep('ep', 10)])]));
  await l;
  expect(f.shown('ep')).toEqual([]);
});

test('D2 page started before settle brings a duplicate film card, lands after a newer load showing 95', async () => {
  const f = harness(filmBoot(10, 'c1'));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const shelf = await f.asked('shelf');
  const p = f.home.moreRows();
  const page = await f.asked('rows');
  shelf.resolve(cont([film(42)]));
  await r;
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(95, 'c1'));
  await l;
  page.resolve({ items: [row('again', 'recommendation', [film(95)])], continuation: 'exhausted' });
  await p;
  expect(f.shown('film')).toEqual([95, 95]);
});

test('ambient predates W, brings a different Continue title too', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const a = f.home.refresh('ambient', Date.now() + 61000),
    g = await f.asked('ambient');
  f.home.watched(stopOf('film', 42));
  g.resolve(boot([cont([film(20), title('b', 5)])]));
  await a;
  expect([f.shown('film'), f.shown('b'), f.box.get().home.progressRevision]).toEqual([[42], [], 0]);
});
test('mixed R: Continue 42 and stale Next Up 20 for the same movie', async () => {
  const f = harness(boot([cont([film(10)]), row('next', 'nextUp', [film(10)])]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([film(42)]));
  (await f.asked('shelf', 1)).resolve(row('next', 'nextUp', [film(20)]));
  await r;
  expect(f.shown('film')).toEqual([42, 42]);
});
test('near R earlier timestamp within 15 seconds of W', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42, D(2));
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([film(32, { lastViewedAt: D(1) })]));
  await r;
  expect(f.shown('film')).toEqual([42]);
});
test('active R must survive clock crossing 120s', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const g = await f.asked('shelf');
  f.clock.now = 121000;
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(20));
  await l;
  const mid = f.shown('film');
  g.resolve(cont([film(42)]));
  await r;
  expect([mid, f.shown('film')]).toEqual([[42], [42]]);
});
test('older M brings other rows after W', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const m = f.home.refresh('mutation'),
    g = await f.asked('ambient');
  f.home.watched(stopOf('film', 42));
  g.resolve(boot([cont([film(20), title('b', 5)])]));
  await m;
  expect([f.shown('film'), f.shown('b')]).toEqual([[42], []]);
});
test('older M after newer load', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const m = f.home.refresh('mutation'),
    g = await f.asked('ambient');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(42));
  await l;
  g.resolve(filmBoot(20));
  await m;
  expect(f.shown('film')).toEqual([42]);
});
test('newer W during L failure', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const l = f.home.load(),
    g = await f.asked('load');
  f.home.watched(stopOf('film', 42));
  g.reject(refused());
  await l;
  expect([f.shown('film'), f.box.get().home.load]).toEqual([[42], 'ready']);
});
test('W before L before R settles and M fails', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const g = await f.asked('shelf');
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(20));
  await l;
  const mid = f.shown('film');
  const m = f.home.refresh('mutation');
  const mg = await f.asked('ambient');
  g.resolve(cont([film(42)]));
  await r;
  mg.reject(refused());
  await m;
  expect([mid, f.shown('film'), f.box.get().home.progressRevision]).toEqual([[42], [42], 1]);
});
test('reconcile failure during optimistic mark must not make it permanent in a pending load', async () => {
  const f = harness(boot([row('a', 'recommendation', [film(10)])]));
  await f.home.ensure();
  const state = f.box.get() as any;
  f.box.replace({
    ...state,
    titles: {},
    related: {},
    rows: {},
    library: {},
    collections: {},
    search: { query: '', generation: 0, fast: { items: [] }, descriptive: { items: [] }, ai: { items: [] } },
  });
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s),
    g = await f.asked('ambient');
  const l = f.home.load(),
    lg = await f.asked('load');
  const refusal = Promise.withResolvers<never>(),
    adapter = { titleActions: async () => null, setTitleWatch: () => refusal.promise };
  const c = wiredCatalogue(f, adapter);
  const m = c.setTitleWatch('film', { played: true });
  await f.settle();
  g.reject(refused());
  await r;
  refusal.reject(refused());
  await expect(m).rejects.toThrow();
  const before = f.played('film');
  lg.resolve(boot([row('a', 'recommendation', [film(20)])]));
  await l;
  expect([before, f.played('film')]).toEqual([[[42, false]], [[42, false]]]);
});
test('removal from Continue should not release a pending position on a different shelf', async () => {
  const model = (p: number) => boot([cont([film(p)]), row('a', 'recommendation', [film(p)])]);
  const f = harness(model(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const l = f.home.load(),
    g = await f.asked('load');
  f.home.changed('film', { continueWatching: false });
  g.resolve(model(20));
  await l;
  expect(f.shown('film')).toEqual([42]);
});
test('older L in flight at settlement crosses 120s', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s),
    g = await f.asked('shelf');
  const l = f.home.load(),
    lg = await f.asked('load');
  g.resolve(cont([film(42)]));
  await r;
  f.clock.now = 121000;
  lg.resolve(filmBoot(20));
  await l;
  expect(f.shown('film')).toEqual([42]);
});
test('later page after settlement brings undated 95 and leaves the existing copy alone', async () => {
  const f = harness(filmBoot(10, 'c'));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([film(42)]));
  await r;
  const p = f.home.moreRows();
  (await f.asked('rows')).resolve({ items: [row('again', 'recommendation', [film(95)])], continuation: 'exhausted' });
  await p;
  expect(f.shown('film')).toEqual([42, 95]);
});
test('R drain cleanup gap, second stop always gets its read', async () => {
  for (let turns = 0; turns < 8; turns++) {
    const f = harness(filmBoot(10));
    await f.home.ensure();
    const s = stopOf('film', 42);
    f.home.watched(s);
    const r = f.home.reconcile(s);
    let second: Promise<void> | undefined;
    const unsub = f.box.subscribe(() => {
      if (f.box.get().home.progressRevision !== 1 || second) return;
      unsub();
      void (async () => {
        for (let i = 0; i < turns; i++) await Promise.resolve();
        const next = stopOf('film', 60);
        f.home.watched(next);
        second = f.home.reconcile(next);
      })();
    });
    (await f.asked('shelf')).resolve(cont([film(42)]));
    await f.settle();
    expect({ turns, n: f.gates.shelf.length }).toEqual({ turns, n: 2 });
    f.gates.shelf[1]!.answer.resolve(cont([film(60)]));
    await r;
    await second;
  }
});
test('Full R sees stale and confirmed copies, with W confirmed', async () => {
  const f = harness(boot([row('a', 'recommendation', [film(10)])]));
  await f.home.ensure();
  const s = stopOf('film', 42, D(2));
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('ambient')).resolve(
    boot([row('a', 'recommendation', [film(20, { lastViewedAt: D(1) })]), cont([film(42, { lastViewedAt: D(2) })])]),
  );
  await r;
  expect(f.shown('film')).toEqual([42, 42]);
});
const rowIds = (f: ReturnType<typeof harness>) => f.box.get().home.value?.rows.map(r => r.id) ?? [];
const contIds = (f: ReturnType<typeof harness>) => (f.box.get().home.value?.rows.find(r => r.purpose === 'continue')?.items ?? []).map(c => c.id);
test('a load started before a finished stop does not bring back the Continue shelf its reconcile emptied', async () => {
  const f = harness(boot([cont([film(10)]), row('a', 'recommendation', [title('b', 0)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  const s = { titleId: 'film', positionSeconds: 100, finished: true };
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([]));
  await r; await f.settle();
  expect(rowIds(f)).toEqual(['a']);
  const seen: string[][] = [];
  const unsub = f.box.subscribe(() => seen.push(rowIds(f)));
  load.resolve(boot([cont([film(100, { played: true })]), row('a', 'recommendation', [title('b', 0)]), row('c', 'recommendation', [title('d', 0)])]));
  await l; await f.settle();
  unsub();
  for (const ids of seen) expect(ids).toEqual(['a']);
  expect({ rows: rowIds(f), film: f.shown('film'), load: f.box.get().home.load, rev: f.box.get().home.progressRevision })
    .toEqual({ rows: ['a'], film: [], load: 'ready', rev: 1 });
});
test('a load started before a first stop that then fails keeps the Continue shelf the reconcile brought', async () => {
  const f = harness(boot([row('a', 'recommendation', [title('b', 0)])]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('ambient')).resolve(boot([cont([film(42)]), row('a', 'recommendation', [title('b', 0)])]));
  await r; await f.settle();
  expect({ rows: rowIds(f), film: f.shown('film') }).toEqual({ rows: ['continue', 'a'], film: [42] });
  load.reject(refused());
  await l; await f.settle();
  expect({ rows: rowIds(f), film: f.shown('film'), load: f.box.get().home.load, rev: f.box.get().home.progressRevision })
    .toEqual({ rows: ['continue', 'a'], film: [42], load: 'ready', rev: 1 });
});
test('a reconcile that brings a Continue shelf while a later load runs shows it at once, and a failing load changes nothing', async () => {
  const f = harness(boot([row('a', 'recommendation', [title('b', 0)])]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const fresh = await f.asked('ambient');
  const l = f.home.load();
  const load = await f.asked('load');
  fresh.resolve(boot([cont([film(42)]), row('a', 'recommendation', [title('b', 0)])]));
  await r; await f.settle();
  expect({ rows: rowIds(f), film: f.shown('film') }).toEqual({ rows: ['continue', 'a'], film: [42] });
  load.reject(refused());
  await l; await f.settle();
  expect({ rows: rowIds(f), film: f.shown('film'), load: f.box.get().home.load, reads: f.gates.ambient.length })
    .toEqual({ rows: ['continue', 'a'], film: [42], load: 'ready', reads: 1 });
});
test('a title finished after a reconcile that overlapped a load does not come back when the load fails', async () => {
  const f = harness(boot([cont([title('b', 30)]), row('a', 'recommendation', [title('x', 0)])]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const fresh = await f.asked('ambient');
  const l = f.home.load();
  const load = await f.asked('load');
  fresh.resolve(boot([cont([film(42), title('b', 30)]), row('a', 'recommendation', [title('x', 0)])]));
  await r; await f.settle();
  const done = { titleId: 'b', positionSeconds: 100, finished: true };
  f.home.watched(done);
  const rb = f.home.reconcile(done);
  (await f.asked('shelf')).resolve(cont([film(42)]));
  await rb; await f.settle();
  expect(contIds(f)).toEqual(['film']);
  const seen: string[][] = [];
  const unsub = f.box.subscribe(() => seen.push(contIds(f)));
  load.reject(refused());
  await l; await f.settle();
  unsub();
  for (const ids of seen) expect(ids).toEqual(['film']);
  expect({ cont: contIds(f), film: f.shown('film'), reads: f.gates.ambient.length }).toEqual({ cont: ['film'], film: [42], reads: 1 });
});
test('a settled reconcile\'s place stays when a later load fails', async () => {
  const f = harness(boot([row('a', 'recommendation', [title('b', 0)])]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const fresh = await f.asked('ambient');
  const l = f.home.load();
  const load = await f.asked('load');
  fresh.resolve(boot([cont([film(42)]), row('a', 'recommendation', [title('b', 0)])]));
  await r; await f.settle();
  const seen: number[][] = [];
  const unsub = f.box.subscribe(() => seen.push(f.shown('film')));
  load.reject(refused());
  await l; await f.settle();
  f.gates.ambient[1]?.answer.resolve(boot([cont([film(20)]), row('a', 'recommendation', [title('b', 0)])]));
  await f.settle();
  unsub();
  for (const film of seen) expect(film).toEqual([42]);
  expect({ film: f.shown('film'), reads: f.gates.ambient.length }).toEqual({ film: [42], reads: 1 });
});
test('a load started after a first stop that succeeds lays out Home over the reconcile it overlapped', async () => {
  const f = harness(boot([row('a', 'recommendation', [title('b', 0)])]));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const fresh = await f.asked('ambient');
  const l = f.home.load();
  const load = await f.asked('load');
  fresh.resolve(boot([cont([film(42)]), row('a', 'recommendation', [title('b', 0)])]));
  await r; await f.settle();
  load.resolve(boot([cont([film(42)]), row('c', 'recommendation', [title('d', 0)])]));
  await l; await f.settle();
  expect({ rows: rowIds(f), film: f.shown('film'), load: f.box.get().home.load, reads: f.gates.ambient.length })
    .toEqual({ rows: ['continue', 'c'], film: [42], load: 'ready', reads: 1 });
});

test('a reconcile whose every answer stays behind the stop reads three times, keeps the stop and bumps nothing', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const s = stopOf('film', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  const seen: [number[], number][] = [];
  const unsub = f.box.subscribe(() => seen.push([f.shown('film'), f.box.get().home.progressRevision]));
  for (let attempt = 0; attempt < 3; attempt++) (await f.asked('shelf', attempt)).resolve(cont([film(20)]));
  await r; await f.settle();
  unsub();
  for (const snapshot of seen) expect(snapshot).toEqual([[42], 0]);
  expect({ reads: f.gates.shelf.length, film: f.shown('film'), rev: f.box.get().home.progressRevision }).toEqual({ reads: 3, film: [42], rev: 0 });
  // Given up: the next read shows what the server says.
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(20));
  await l;
  expect({ film: f.shown('film'), reads: f.gates.shelf.length }).toEqual({ film: [20], reads: 3 });
});

test('Specials marked unwatched by number, confirmed, then a failed refresh: an episode of Specials with no season id stays off Continue', async () => {
  const f = harness(boot([cont([title('ep', 40, { kind: 'episode', showId: 'show', seasonNumber: 0, episodeNumber: 2 }), film(10)])]));
  await f.home.ensure();
  const write = Promise.withResolvers<object>();
  const catalogue = wiredCatalogue(f, { titleActions: async () => null, setTitleWatch: () => write.promise });
  const seen: string[][] = [];
  const unsub = f.box.subscribe(() => seen.push(contIds(f)));
  const marking = catalogue.setTitleWatch('s0', { played: false }, { kind: 'season', showId: 'show', seasonNumber: 0 });
  await f.settle();
  write.resolve({});
  await marking;
  (await f.asked('ambient')).reject(refused());
  await f.settle();
  unsub();
  for (const ids of seen) expect(ids).toEqual(['film']);
  expect(contIds(f)).toEqual(['film']);
});
test('Specials marked unwatched by number leave an episode with another season id alone', async () => {
  const f = harness(boot([cont([title('ep', 40, { kind: 'episode', showId: 'show', seasonId: 'other', seasonNumber: 0, episodeNumber: 2 }), film(10)])]));
  await f.home.ensure();
  f.home.changed('s0', { played: false, season: { showId: 'show', seasonNumber: 0 } });
  expect({ ids: contIds(f), ep: f.shown('ep') }).toEqual({ ids: ['ep', 'film'], ep: [40] });
});
test('a replay whose confirming read failed still gets a reconcile read while the first stop is unsettled', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  const first = f.home.reconcile(stopOf('film', 42));
  const shelf = await f.asked('shelf');
  const replay = f.home.reconcile(stopOf('film', 80));
  shelf.resolve(cont([film(42)]));
  (await f.asked('shelf', 1)).resolve(cont([film(80)]));
  await Promise.all([first, replay]);
  expect(f.shown('film')).toEqual([80]);
});
test('a deferred reconcile of an earlier shown stop, passed as a new object, does not settle the later stop', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  f.home.watched(stopOf('film', 42));
  f.home.watched(stopOf('film', 75));
  const stale = f.home.reconcile(stopOf('film', 42));
  await f.settle();
  f.gates.shelf[0]?.answer.resolve(cont([film(42)]));
  await stale;
  const load = f.home.load();
  (await f.asked('load')).resolve(filmBoot(10));
  await load;
  expect(f.shown('film')).toEqual([75]);
});
test('while a write is pending, the next read shows the server\'s answer', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const catalogue = wiredCatalogue(f, { titleActions: async () => null, setTitleWatch: () => new Promise(() => {}) });
  void catalogue.setTitleWatch('film', { played: true }).catch(() => {});
  await f.settle();
  expect(contIds(f)).toEqual([]);
  const next = f.home.load();
  (await f.asked('load')).resolve(filmBoot(35));
  await next;
  expect({ ids: contIds(f), film: f.played('film') }).toEqual({ ids: ['film'], film: [[35, false]] });
});

const favourite = (f: ReturnType<typeof harness>) => f.box.get().home.value!.rows[0]!.items[0]!.favorite;
test('a favourite write refused with no read in between is rolled back', async () => {
  const clock = { now: 0 };
  const f = harness(filmBoot(10), clock);
  await f.home.ensure();
  const write = Promise.withResolvers<object>();
  const catalogue = wiredCatalogue(f, { titleActions: async () => null, setTitleWatch: () => write.promise });
  const marking = catalogue.setTitleWatch('film', { favorite: true });
  await f.settle();
  expect(favourite(f)).toBe(true);
  clock.now = 181_000;
  write.reject(refused());
  await expect(marking).rejects.toThrow();
  expect(favourite(f)).toBe(false);
});
test('a favourite write that succeeds after a later read showed the server still applies', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const write = Promise.withResolvers<object>();
  const catalogue = wiredCatalogue(f, { titleActions: async () => null, setTitleWatch: () => write.promise });
  const old = catalogue.setTitleWatch('film', { favorite: true });
  await f.settle();
  const l = f.home.load();
  (await f.asked('load')).resolve(filmBoot(10));
  await l;
  expect(favourite(f)).toBe(false);
  write.resolve({});
  await old;
  expect(favourite(f)).toBe(true);
});
test('of two stops of a title with the same values, the earlier one\'s reconcile does not settle the later', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  f.home.watched({ ...stopOf('film', 42), sequence: 1 });
  f.home.watched({ ...stopOf('film', 42), sequence: 2 });
  const stale = f.home.reconcile({ ...stopOf('film', 42), sequence: 1 });
  await f.settle();
  f.gates.shelf[0]?.answer.resolve(cont([film(42)]));
  await stale;
  const lagging = f.home.load();
  (await f.asked('load')).resolve(filmBoot(20));
  await lagging;
  expect(f.shown('film')).toEqual([42]);
  const next = f.gates.shelf.length;
  const own = f.home.reconcile({ ...stopOf('film', 42), sequence: 2 });
  (await f.asked('shelf', next)).resolve(cont([film(42)]));
  await own;
  const later = f.home.load();
  (await f.asked('load', 1)).resolve(filmBoot(20));
  await later;
  expect(f.shown('film')).toEqual([20]);
});

const favouriteOf = (f: ReturnType<typeof harness>, id: string) => f.box.get().home.value?.rows.flatMap(r => r.items).find(c => c.id === id)?.favorite;
const pendingFavourite = async (f: ReturnType<typeof harness>, id: string) => {
  const catalogue = wiredCatalogue(f, { titleActions: async () => null, setTitleWatch: () => new Promise(() => {}) });
  void catalogue.setTitleWatch(id, { favorite: true }).catch(() => {});
  await f.settle();
};
test('a pending favourite stays while a shelf read that does not bring its title changes Continue', async () => {
  const f = harness(boot([cont([title('b', 10)]), row('rec', 'recommendation', [title('a', 0)])]));
  await f.home.ensure();
  await pendingFavourite(f, 'a');
  expect(favouriteOf(f, 'a')).toBe(true);
  const s = stopOf('b', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([title('b', 42), title('c', 5)]));
  await r; await f.settle();
  expect({ cont: contIds(f), a: favouriteOf(f, 'a') }).toEqual({ cont: ['b', 'c'], a: true });
});
test('a pending favourite gives way to a later load that brings its title', async () => {
  const f = harness(boot([cont([title('b', 10)]), row('rec', 'recommendation', [title('a', 0)])]));
  await f.home.ensure();
  await pendingFavourite(f, 'a');
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([cont([title('b', 10)]), row('rec', 'recommendation', [title('a', 0)])]));
  await l;
  expect(favouriteOf(f, 'a')).toBe(false);
});
test('a pending favourite gives way to a shelf read for its own title', async () => {
  const f = harness(boot([cont([title('a', 10)])]));
  await f.home.ensure();
  await pendingFavourite(f, 'a');
  const s = stopOf('a', 42);
  f.home.watched(s);
  const r = f.home.reconcile(s);
  (await f.asked('shelf')).resolve(cont([title('a', 42)]));
  await r; await f.settle();
  expect({ a: favouriteOf(f, 'a'), place: f.shown('a') }).toEqual({ a: false, place: [42] });
});
for (const order of ['before', 'after'] as const) {
  test(`a row re-minted while a load runs is paged under its new id, and the load lays out Home (resolve ${order} the load)`, async () => {
    const picks = (id: string, items: T[], more?: string) => ({ ...row(id, 'recommendation', items, more), name: 'Picks' });
    const f = harness(boot([picks('r1', [title('x', 0)], 'c1')]));
    await f.home.ensure();
    const l = f.home.load();
    const load = await f.asked('load');
    const paging = f.home.rowItems('r1');
    (await f.asked('page')).reject(new VelaError({ class: 'request', code: 'not_found', message: 'gone', retry: { allowed: false } }, 404));
    const fresh = await f.asked('ambient');
    if (order === 'after') { load.resolve(boot([picks('r3', [title('x', 0)], 'c3')])); await l; }
    fresh.resolve(boot([picks('r2', [title('x', 0)], 'c2')]));
    (await f.asked('page', 1)).resolve(picks('r2', [title('y', 0)]));
    await paging;
    expect({ rows: rowIds(f), y: f.shown('y') }).toEqual({ rows: ['r2'], y: [0] });
    if (order === 'before') {
      load.resolve(boot([picks('r3', [title('x', 0)], 'c3')]));
      await l;
      expect(rowIds(f)).toEqual(['r3']);
    }
  });
}
test('a pending favourite of a title a load dropped is not drawn on the card a later page brings', async () => {
  const f = harness(boot([row('rec', 'recommendation', [title('a', 0)])], 'c1'));
  await f.home.ensure();
  await pendingFavourite(f, 'a');
  const l = f.home.load();
  (await f.asked('load')).resolve(boot([row('rec', 'recommendation', [title('z', 0)])], 'c1'));
  await l;
  const p = f.home.moreRows();
  (await f.asked('rows')).resolve({ items: [row('more', 'recommendation', [title('a', 0)])], continuation: 'exhausted' });
  await p;
  expect(favouriteOf(f, 'a')).toBe(false);
});
test('a load that lands after a row resolve lays out Home and brings its capabilities', async () => {
  const picks = (id: string, more?: string) => ({ ...row(id, 'recommendation', [title('x', 0)], more), name: 'Picks' });
  const f = harness(boot([picks('r1', 'c1')]));
  await f.home.ensure();
  const l = f.home.load();
  const load = await f.asked('load');
  const paging = f.home.rowItems('r1');
  (await f.asked('page')).reject(new VelaError({ class: 'request', code: 'not_found', message: 'gone', retry: { allowed: false } }, 404));
  (await f.asked('ambient')).resolve(boot([picks('r2', 'c2')]));
  (await f.asked('page', 1)).resolve({ ...row('r2', 'recommendation', [title('y', 0)]), name: 'Picks' });
  await paging;
  expect(rowIds(f)).toEqual(['r2']);
  load.resolve({ ...boot([{ ...row('other', 'recommendation', [title('o', 0)]), name: 'Other' }]), capabilities: { skins: [], features: { extras: { available: true } } } } as unknown as Bootstrap);
  await l;
  const features = (f.home as unknown as { session: { features?: Record<string, { available?: boolean }> } }).session.features;
  expect({ rows: rowIds(f), extras: features?.extras?.available === true }).toEqual({ rows: ['other'], extras: true });
});

// Uppercase starts work (W shows a stop and starts reconciliation), lowercase delivers a reply.
// Reachable schedules for one old quiet read Q, a manual load L and W + R.
// Q starts before L because a mutation waits for L, and A won't issue during L or R.
// All three start before R finishes, and all progress replies except R are stale.
function permutations(items: string[]): string[][] {
  return !items.length
    ? [[]]
    : items.flatMap((item, i) => permutations(items.filter((_, j) => i !== j)).map((p) => [item, ...p]));
}
for (const reason of ['ambient', 'mutation'] as const) {
  const orders = permutations(['Q', 'q', 'L', 'l', 'W', 'r']).filter((p) => {
    const before = (a: string, b: string) => p.indexOf(a) < p.indexOf(b);
    return (
      before('Q', 'q') &&
      before('L', 'l') &&
      before('W', 'r') &&
      before('Q', 'L') &&
      before('L', 'r') &&
      (reason === 'mutation' || before('Q', 'W'))
    );
  });
  for (const order of orders)
    for (const lOk of [false, true])
      for (const qOk of [false, true])
        for (const rOk of [false, true])
          test(
            [
              reason,
              order.join(''),
              lOk ? 'load ok' : 'load fails',
              qOk ? 'quiet ok' : 'quiet fails',
              rOk ? 'reconcile ok' : 'reconcile fails',
            ].join(' '),
            async () => {
              const f = harness(filmBoot(10));
              await f.home.ensure();
              let watching = false;
              let l!: Promise<void>, q!: Promise<void>, r!: Promise<void>;
              type Reply = Awaited<ReturnType<typeof f.issued>>;
              let lg!: Reply, qg!: Reply, rg!: Reply;
              const seen: number[][] = [];
              f.box.subscribe(() => {
                if (watching) seen.push(f.shown('film'));
              });
              // Readiness and revision expected after each step: a load superseded by the stop or by
              // a published reconcile settles ready even when it fails; a quiet read that lands
              // before the stop and the load moves the revision, as a published reconcile does.
              let load: 'ready' | 'loading' | 'failed' = 'ready', revision = 0, overtaken = false;
              for (const step of order) {
                switch (step) {
                  case 'Q':
                    q = f.home.refresh(reason, Date.now() + 61000);
                    qg = await f.issued('ambient');
                    break;
                  case 'q':
                    if (qOk) qg.resolve(filmBoot(20));
                    else qg.reject(refused());
                    await q;
                    break;
                  case 'L':
                    l = f.home.load();
                    lg = await f.issued('load');
                    break;
                  case 'l':
                    if (lOk) lg.resolve(filmBoot(20));
                    else lg.reject(refused());
                    await l;
                    break;
                  case 'W':
                    watching = true;
                    const s = stopOf('film', 42);
                    f.home.watched(s);
                    r = f.home.reconcile(s);
                    rg = await f.issued('shelf');
                    break;
                  case 'r':
                    if (rOk) rg.resolve(cont([film(42)]));
                    else {
                      rg.reject(refused());
                      (await f.issued('ambient', 1)).reject(refused());
                    }
                    await r;
                    break;
                }
                if (step === 'L') { load = 'loading'; overtaken = false; }
                if (step === 'W' && load === 'loading') overtaken = true;
                if (step === 'r' && rOk) { revision++; if (load === 'loading') overtaken = true; }
                if (step === 'l') load = lOk || overtaken ? 'ready' : 'failed';
                if (step === 'q' && reason === 'ambient' && qOk && order.indexOf('q') < order.indexOf('W') && order.indexOf('q') < order.indexOf('L')) revision++;
                expect({ step, load: f.box.get().home.load, revision: f.box.get().home.progressRevision }).toEqual({ step, load, revision });
              }
              expect(seen.length).toBeGreaterThan(0);
              for (const snapshot of seen) expect(snapshot).toEqual([42]);
              expect(f.box.get().home.progressRevision).toBe(
                (rOk ? 1 : 0) +
                  (reason === 'ambient' &&
                  qOk &&
                  order.indexOf('q') < order.indexOf('W') &&
                  order.indexOf('q') < order.indexOf('L')
                    ? 1
                    : 0),
              );
              if (order.indexOf('L') < order.indexOf('W') && order.indexOf('W') < order.indexOf('l'))
                expect(f.box.get().home.load).toBe('ready');
            },
          );
}

test('a deferred reconcile for the previous stop cannot settle a replay', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const first = stopOf('film', 42);
  f.home.watched(first);
  f.home.watched(stopOf('film', 75));
  const stale = f.home.reconcile(first);
  await f.settle();
  f.gates.shelf[0]?.answer.resolve(cont([film(42)]));
  await stale;
  const load = f.home.load();
  (await f.asked('load')).resolve(filmBoot(10));
  await load;
  expect(f.shown('film')).toEqual([75]);
});

test('a confirmed favourite survives an older shelf and gets one replacement read after a failed load', async () => {
  const f = harness(filmBoot(10));
  await f.home.ensure();
  const stop = stopOf('film', 42);
  f.home.watched(stop);
  const r = f.home.reconcile(stop);
  const shelf = await f.issued('shelf');
  f.home.changed('film', { favorite: true });
  const m = f.home.refresh('mutation');
  const stale = await f.issued('ambient');
  const l = f.home.load();
  stale.resolve(filmBoot(20));
  (await f.issued('load')).reject(refused());
  await Promise.all([l, m]);
  shelf.resolve(cont([film(42)]));
  await r;
  expect(f.box.get().home.value!.rows[0]!.items[0]!.favorite).toBe(true);
  (await f.issued('ambient', 1)).reject(refused());
  await f.settle();
  expect(f.gates.ambient.length).toBe(2);
});

test('unwatch by number cannot override a conflicting season id', async () => {
  const other = title('ep', 30, { kind: 'episode', showId: 'show', seasonId: 'other', seasonNumber: 1 });
  const f = harness(boot([cont([other])]));
  await f.home.ensure();
  f.home.changed('season', { played: false, season: { showId: 'show', seasonNumber: 1 } });
  expect(f.shown('ep')).toEqual([30]);
});



test('an unrelated page does not revoke an ambient read', async () => {
  const f = harness(filmBoot(10, 'more'));
  await f.home.ensure();
  const read = f.home.refresh('ambient', Date.now() + 61_000);
  const reply = await f.issued('ambient');
  const page = f.home.moreRows();
  (await f.issued('rows')).resolve({ items: [], continuation: 'exhausted' });
  await page;
  reply.resolve(filmBoot(42));
  await read;
  expect(f.shown('film')).toEqual([42]);
});

test('a later server date can rewind every copy and clear an old played flag', async () => {
  const model = (n: number) => boot([cont([film(n, { played: true })]), row('again', 'recommendation', [film(n)])]);
  const f = harness(model(10));
  await f.home.ensure();
  const stop = stopOf('film', 42, D(2));
  f.home.watched(stop);
  const read = f.home.reconcile(stop);
  (await f.issued('shelf')).resolve(cont([film(5, { lastViewedAt: D(3) })]));
  await read;
  expect(f.played('film')).toEqual([[5, false], [5, false]]);
});
