// The screens slice against a scripted adapter: first reads, re-reads by deps with the old data
// kept, overtaken answers dropped, lazy sources, per-source errors, optimistic patches, the
// stream's topics, frames and reconnect, and records released with the pages that read them.
import { afterEach, expect, spyOn, test } from 'bun:test';
import type * as V from '../src/wire';
import type { PluginScreens, ScreenDataRead } from '../src/adapter/capabilities';
import type { ScreenTarget } from '../src/screens/keys';
import type { ScreenStreamQuery } from '../src/screens/stream';
import type { EventHandler } from '../src/protocol/sse';
import { documentMatches, initialScreens, Screens } from '../src/store/screens';
import { VelaError } from '../src/adapter/errors';
import type { Session } from '../src/store/session';
import { msg } from '../src/i18n';
import { failed, StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import pagingDocument from '@vela/protocol/fixtures/screens/paging/index.json';
import firstPage from '@vela/protocol/fixtures/screens/paging/data-first.json';
import lastPage from '@vela/protocol/fixtures/screens/paging/data-last.json';
import retryPage from '@vela/protocol/fixtures/screens/paging/data-retry.json';

const INDEX: ScreenTarget = { kind: 'screen', id: 'sports', page: 'index' };
const HREF = '/vela/v0/screens/sports/pages/index/document?v=1&r=19&l=en';
const DOC = {
  schema: 1, kind: 'screen', renderer: 19, screen: 'sports', page: 'index', version: '2', title: 'Sports', presentation: 'section',
  sources: {
    viewer: { from: 'viewer', deps: [] },
    hero: { from: 'liveEvents', deps: ['league'] },
    schedule: { from: 'liveSchedule', deps: ['league', 'date'] },
    standings: { from: 'liveTables', lazy: true, deps: ['league'] },
  },
  tree: { type: 'box' },
} as unknown as V.ScreenDocument;

interface Call { target: ScreenTarget; read: ScreenDataRead; signal?: AbortSignal; resolve(data: Partial<V.ScreenData>): void; reject(error: unknown): void }

class FakeApi implements PluginScreens {
  calls: Call[] = [];
  actions: { action: string; request: V.ScreenActionRequest; key: string; resolve(answer: V.ScreenActionAnswer): void; reject(error: unknown): void }[] = [];
  streams: { query: ScreenStreamQuery; onEvent: EventHandler; signal?: AbortSignal; ready?: () => void; close(): void; fail?(error: Error): void }[] = [];
  /** Refuse every stream with this status and problem code. */
  refuseStreams = 0;
  refuseCode = 'invalid_topic';
  document: V.ScreenDocument = DOC;
  /** Answer data reads at once with this, unless null (then they wait for resolve). */
  auto: ((read: ScreenDataRead) => Partial<V.ScreenData>) | null = null;
  documentReads: { href: string; fresh: boolean }[] = [];
  documentFailure: unknown = null;
  async screenDocument(href: string, _signal?: AbortSignal, fresh = false) {
    this.documentReads.push({ href, fresh });
    if (this.documentFailure) throw this.documentFailure;
    return this.document;
  }
  screenData(target: ScreenTarget, read: ScreenDataRead, signal?: AbortSignal): Promise<V.ScreenData> {
    return new Promise((resolve, reject) => {
      const call: Call = { target, read, signal, resolve: data => resolve({ rev: 0, sources: {}, records: {}, ...data } as V.ScreenData), reject };
      this.calls.push(call);
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      if (this.auto) call.resolve(this.auto(read));
    });
  }
  screenAction(_target: ScreenTarget, action: string, request: V.ScreenActionRequest, mutation: V.Mutation): Promise<V.ScreenActionAnswer> {
    return new Promise((resolve, reject) => { this.actions.push({ action, request, key: mutation.idempotencyKey, resolve, reject }); });
  }
  settings: { id: string; enabled: boolean }[] = [];
  failSetting = false;
  async setSurfaceSetting(id: string, enabled: boolean) { if (this.failSetting) throw new Error('nope'); this.settings.push({ id, enabled }); }
  streamScreens(query: ScreenStreamQuery, onEvent: EventHandler, signal?: AbortSignal, ready?: () => void): Promise<void> {
    if (this.refuseStreams) {
      this.streams.push({ query, onEvent, close: () => {} });
      return Promise.reject(Object.assign(new Error('refused'), { status: this.refuseStreams, detail: { code: this.refuseCode } }));
    }
    return new Promise((resolve, reject) => {
      const stream = { query, onEvent, signal, ready, close: () => resolve(), fail: reject };
      this.streams.push(stream);
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  }
}

function harness(renderer = 19, readiness?: Promise<void>, retryMs = [20, 40, 80]) {
  const api = new FakeApi();
  const box = new StateBox<VelaState>({ screens: initialScreens } as VelaState);
  const resets = new Set<() => void>();
  let keys = 0;
  const session = {
    epoch: 0, hasServer: () => true, selected: () => ({ adapter: api }),
    ready: async () => {
      if (readiness) await readiness;
      return { adapter: api };
    },
    key: () => `key-${++keys}`, onReset: (listener: () => void) => { resets.add(listener); return () => resets.delete(listener); },
  } as unknown as Session;
  const screens = new Screens(box, session, renderer, () => 5, retryMs);
  const advanceEpoch = () => { (session as { epoch: number }).epoch++; };
  const reset = () => { advanceEpoch(); for (const listener of resets) listener(); };
  return { api, box, screens, reset, advanceEpoch, page: (key: string) => box.get().screens.pages[key]! };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
async function until(check: () => boolean) {
  const deadline = Date.now() + 1500;
  while (!check() && Date.now() < deadline) await flush();
  expect(check()).toBe(true);
}
const settle = () => new Promise(resolve => setTimeout(resolve, 160));
const event = (id: string, rev: number, value: Record<string, unknown> = {}) => ({ [`event:${id}`]: { rev, value: { id, ...value } } });
let opened: { release(): void }[] = [];
afterEach(() => { for (const handle of opened) handle.release(); opened = []; });
function open(h: ReturnType<typeof harness>, params: Record<string, string> = {}, from?: string, pinnedParams?: string[]) {
  const handle = h.screens.open({ target: INDEX, href: HREF, params, pinnedParams }, from);
  opened.push(handle);
  return handle;
}

test('source continuation keeps the page mounted, retries the same cursor and stops at the end', async () => {
  const h = harness(28);
  h.api.document = pagingDocument as V.ScreenDocument;
  const handle = h.screens.open({ target: { kind: 'screen', id: 'directory', page: 'index' },
    href: '/vela/v0/screens/directory/pages/index/document', params: {} });
  opened.push(handle);
  const { key } = handle;
  await flush();
  h.api.calls[0]!.resolve(firstPage);
  await flush();
  const first = h.page(key);
  const failed = h.screens.nextSourcePage(key, 'directory');
  await h.screens.nextSourcePage(key, 'directory');
  await flush();
  expect(h.api.calls).toHaveLength(2);
  expect(h.api.calls[1]!.read).toEqual({ sources: ['directory'], params: { after: 'second' }, context: {}, tz: expect.any(String) });
  h.api.calls[1]!.resolve(retryPage);
  await failed;
  expect(h.page(key).sources).toBe(first.sources);
  expect(h.page(key).continuations?.directory).toBe('failed');

  const retried = h.screens.nextSourcePage(key, 'directory');
  await flush();
  expect(h.api.calls[2]!.read).toEqual(h.api.calls[1]!.read);
  h.api.calls[2]!.resolve(lastPage);
  await retried;
  expect(h.page(key).params).toBe(first.params);
  expect(h.page(key).sources.directory).toEqual({ entries: lastPage.sources.directory.entries, nextCursor: '' });
  expect(h.page(key).continuations?.directory).toBeUndefined();
  await h.screens.nextSourcePage(key, 'directory');
  expect(h.api.calls).toHaveLength(3);
});

test('a first read asks for every eager source, then the page is ready with its records, rev and topic', async () => {
  const h = harness();
  const { key } = open(h, { league: 'nfl', date: '' });
  expect(key).toBe('screen:sports/index?league=nfl');
  expect(h.page(key).load).toBe('loading');
  await flush();
  expect(h.api.calls[0]!.read).toEqual({ params: { league: 'nfl' }, context: {}, tz: expect.any(String) });
  h.api.calls[0]!.resolve({ rev: 7, sources: { hero: { events: [{ $record: 'event:a' }] }, viewer: { spoilerFree: false } }, records: event('a', 3), live: { topic: 'lt1.a' } });
  await flush();
  const page = h.page(key);
  expect(page).toMatchObject({ load: 'ready', rev: 7, topic: 'lt1.a', params: { league: 'nfl' }, pending: {}, errors: {} });
  expect(h.screens.records.get('event:a')).toEqual({ rev: 3, value: { id: 'a' } });
  expect(h.box.get().screens.documents[HREF]?.load).toBe('ready');
});

test('a param change re-reads only the sources depending on it, keeping their old value pending', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 10, sources: { viewer: { n: 1 }, hero: { league: 'nfl' }, schedule: { date: 'd1' } }, live: { topic: 't1' } });
  const first = open(h, { league: 'nfl', date: 'd1' });
  await flush(); await flush();
  const before = h.page(first.key);
  h.api.auto = null;
  first.release();
  const next = open(h, { league: 'nfl', date: 'd2' }, first.key);
  await flush();
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['schedule']);
  const pending = h.page(next.key);
  expect(pending.params).toEqual({ league: 'nfl', date: 'd2' });
  expect(pending.pending).toEqual({ schedule: true });
  expect(pending.changing).toEqual(['schedule']);
  expect(pending.sources.schedule).toEqual({ date: 'd1' }); // Only its picker can read the held value.
  expect(pending.sources.viewer).toBe(before.sources.viewer);
  expect(pending.topic).toBe('t1');
  h.api.calls.at(-1)!.resolve({ rev: 11, sources: { schedule: { date: 'd2' } }, live: { topic: 't2' } });
  await flush();
  expect(h.page(next.key)).toMatchObject({ pending: {}, sources: { schedule: { date: 'd2' }, hero: { league: 'nfl' } }, rev: 11, topic: 't2' });
  expect(h.page(next.key).changing).toEqual([]);
  // A league change re-reads both league sources.
  next.release();
  const third = open(h, { league: 'nba', date: 'd2' }, next.key);
  await flush();
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['hero', 'schedule']);
  expect(h.page(third.key).pending).toEqual({ hero: true, schedule: true });
});

test('pinning an opening default rereads quietly and a tap overtakes the pin read', async () => {
  const h = harness();
  const first = open(h);
  await flush();
  h.api.calls[0]!.resolve({ rev: 1, sources: { viewer: {}, hero: ['opening'], schedule: ['opening game'] } });
  await flush();
  const before = h.page(first.key);

  first.release();
  const pin = open(h, { league: 'opening' }, first.key, ['league']);
  await flush();
  const pinRead = h.api.calls[1]!;
  expect(pinRead.read).toMatchObject({ params: { league: 'opening' }, sources: ['hero', 'schedule'] });
  expect(h.page(pin.key).sources).toBe(before.sources);
  expect(h.page(pin.key)).toMatchObject({ pending: {}, changing: [] });

  pin.release();
  const choice = open(h, { league: 'chosen' }, pin.key);
  await flush();
  const choiceRead = h.api.calls[2]!;
  expect(choiceRead.read).toMatchObject({ params: { league: 'chosen' }, sources: ['hero', 'schedule'] });
  expect(h.page(choice.key).changing).toEqual(['hero', 'schedule']);
  choiceRead.resolve({ rev: 2, sources: { hero: ['chosen'], schedule: ['chosen game'] } });
  await flush();
  pinRead.resolve({ rev: 3, sources: { hero: ['opening'], schedule: ['late opening game'] } });
  await flush();
  expect(h.page(choice.key)).toMatchObject({ params: { league: 'chosen' }, pending: {}, sources: { schedule: ['chosen game'] } });
});

test('choosing the implicit address during a pin read still sends the viewer request', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { viewer: {}, hero: ['opening'], schedule: [] } });
  const first = open(h);
  await flush();
  await flush();
  h.api.auto = null;
  first.release();
  const pin = open(h, { league: 'opening' }, first.key, ['league']);
  await flush();
  pin.release();
  const choice = open(h, {}, pin.key);
  await flush();
  expect(choice.key).toBe(first.key);
  expect(h.api.calls[2]!.read).toMatchObject({ params: {}, sources: ['hero', 'schedule'] });
  expect(h.page(choice.key)).toMatchObject({ pending: {}, sources: { hero: ['opening'] } });
  h.api.calls[2]!.resolve({ rev: 2, sources: { hero: ['viewer choice'], schedule: [] } });
  h.api.calls[1]!.resolve({ rev: 3, sources: { hero: ['late pin'], schedule: [] } });
  await flush();
  expect(h.page(choice.key).sources.hero).toEqual(['viewer choice']);
});

test('an answer overtaken by a later read of the same source is dropped', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { hero: 'first' } });
  const { key } = open(h);
  await flush(); await flush();
  h.api.auto = null;
  h.screens.refresh(key);           // a whole read (hero among them)
  await h.screens.loadDocument(HREF);
  void h.screens.retry(key, ['hero']); // a later read of hero alone
  await flush();
  const [whole, named] = h.api.calls.slice(-2);
  named!.resolve({ rev: 3, sources: { hero: 'newest' } });
  await flush();
  whole!.resolve({ rev: 2, sources: { hero: 'stale', viewer: 'v' } });
  await flush();
  expect(h.page(key).sources).toMatchObject({ hero: 'newest', viewer: 'v' });
  expect(h.page(key).pending).toEqual({});
});

test('lazy sources are read when needed, once, and join refreshes', async () => {
  const h = harness();
  h.api.auto = read => ({ rev: 1, sources: Object.fromEntries((read.sources ?? ['viewer', 'hero', 'schedule']).map(name => [name, name])) });
  const { key } = open(h);
  await h.screens.loadDocument(HREF);
  await flush(); await flush();
  await h.screens.need(key, ['standings', 'standings']);
  await h.screens.need(key, ['standings']);
  const reads = h.api.calls.map(call => call.read.sources);
  expect(reads).toEqual([undefined, ['standings']]);
  expect(h.page(key).sources.standings).toBe('standings');
  h.screens.refresh(key);
  await flush();
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['hero', 'schedule', 'standings', 'viewer']);
});

test('a source error leaves the rest drawn and retry reads only it; a failed first read fails the page', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' }, errors: { schedule: { code: 'unavailable' } } });
  const { key } = open(h);
  await flush(); await flush();
  expect(h.page(key)).toMatchObject({ load: 'ready', sources: { hero: 'h' }, errors: { schedule: 'unavailable' } });
  h.api.auto = () => ({ rev: 2, sources: { schedule: 's' } });
  await h.screens.retry(key);
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['schedule']);
  expect(h.page(key)).toMatchObject({ sources: { hero: 'h', schedule: 's' }, errors: {} });

  const failing = harness();
  const other = open(failing, { league: 'x' });
  await flush();
  failing.api.calls[0]!.reject(new VelaError({ class: 'not-found', code: 'not_found', message: 'Not found', retry: { allowed: false } }, 404));
  await flush();
  expect(failing.page(other.key)).toMatchObject({ load: 'failed', failure: 'not_found', error: 'Not found' });
  const rejected = failing.screens.retry(other.key);
  await flush();
  expect(failing.page(other.key).load).toBe('failed');
  failing.api.calls.at(-1)!.reject(new Error('Offline again'));
  await rejected;
  expect(failing.page(other.key).load).toBe('failed');

  const recovered = failing.screens.retry(other.key);
  await flush();
  expect(failing.page(other.key).load).toBe('failed');
  expect(failing.api.calls.at(-1)!.read.sources).toBeUndefined();
  failing.api.calls.at(-1)!.resolve({ rev: 1, sources: { hero: 'h' } });
  await recovered;
  expect(failing.page(other.key).load).toBe('ready');
});

test('retrying a missing screen document retains its failure until a new document arrives', async () => {
  const h = harness();
  h.api.documentFailure = new Error('Offline');
  await h.screens.loadDocument(HREF);
  expect(h.box.get().screens.documents[HREF]?.load).toBe('failed');

  h.api.documentFailure = null;
  const retry = h.screens.loadDocument(HREF, true);
  expect(h.box.get().screens.documents[HREF]?.load).toBe('failed');
  await retry;
  expect(h.box.get().screens.documents[HREF]?.load).toBe('ready');
});

test('an optimistic record patch shows at once and gives way to the answer; a failure undoes it', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { teams: { entities: [{ $record: 'entity:phi' }] } }, records: { 'entity:phi': { rev: 4, value: { name: 'Eagles', favourite: false } } } });
  const { key } = open(h);
  await flush(); await flush();
  const original = h.screens.records.get('entity:phi');
  const pressed = h.screens.action(key, { name: 'ether.favorite', args: { ref: 'entity:phi', on: 'true' }, optimistic: { record: 'entity:phi', path: 'favourite', value: 'true' }, control: 'chip-phi' });
  await flush();
  expect(h.screens.records.get('entity:phi')!.value).toEqual({ name: 'Eagles', favourite: true });
  expect(h.box.get().screens.busy[`${key}#chip-phi`]).toBe(true);
  const sent = h.api.actions[0]!;
  expect(sent.action).toBe('ether.favorite');
  expect(sent.request).toEqual({ page: 'index', params: {}, args: { ref: 'entity:phi', on: 'true' }, tz: expect.any(String) });
  expect(sent.key).toBe('key-1');
  sent.resolve({ records: { 'entity:phi': { rev: 5, value: { name: 'Eagles', favourite: true } } }, refresh: ['yours'], toast: 'Saved' });
  expect((await pressed).toast).toBe('Saved');
  expect(h.screens.records.get('entity:phi')).toEqual({ rev: 5, value: { name: 'Eagles', favourite: true } });
  expect(h.box.get().screens.busy).toEqual({});
  await flush();
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['yours']);

  const failing = h.screens.action(key, { name: 'ether.favorite', optimistic: { record: 'entity:phi', path: 'favourite', value: false } });
  await flush();
  expect((h.screens.records.get('entity:phi')!.value as { favourite: boolean }).favourite).toBe(false);
  h.api.actions[1]!.reject(new Error('rate limited'));
  await expect(failing).rejects.toThrow('rate limited');
  expect(h.screens.records.get('entity:phi')).toEqual({ rev: 5, value: { name: 'Eagles', favourite: true } });
  expect(original).toEqual({ rev: 4, value: { name: 'Eagles', favourite: false } });
});

test('an optimistic source patch is undone unless the answer replaced the source', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { viewer: { spoilerFree: false, canSetSpoilerFree: true } } });
  const { key } = open(h);
  await flush(); await flush();
  const pressed = h.screens.action(key, { name: 'ether.spoilerFree', args: { on: 'true' }, optimistic: { source: 'viewer', path: 'spoilerFree', value: 'true' } });
  await flush();
  expect(h.page(key).sources.viewer).toEqual({ spoilerFree: true, canSetSpoilerFree: true });
  h.api.actions[0]!.resolve({ sources: { viewer: { spoilerFree: true, canSetSpoilerFree: true, from: 'server' } } });
  await pressed;
  expect(h.page(key).sources.viewer).toEqual({ spoilerFree: true, canSetSpoilerFree: true, from: 'server' });
  const undone = h.screens.action(key, { name: 'ether.spoilerFree', optimistic: { source: 'viewer', path: 'spoilerFree', value: false } });
  await flush();
  h.api.actions[1]!.resolve({});
  await undone;
  expect(h.page(key).sources.viewer).toEqual({ spoilerFree: true, canSetSpoilerFree: true, from: 'server' });
});

test('the stream follows the open pages\' topics since their lowest rev, and stops when they close', async () => {
  const h = harness();
  let n = 0;
  h.api.auto = () => ({ rev: 100 + ++n, sources: { hero: { events: [{ $record: 'event:a' }] } }, records: event('a', 50), live: { topic: `t${n}` } });
  const pages = [1, 2, 3, 4, 5].map(i => open(h, { league: `l${i}` }));
  await settle();
  const stream = h.api.streams.at(-1)!;
  // The first page opened is the oldest shown: four topics follow.
  expect(stream.query).toEqual({ topics: ['t2', 't3', 't4', 't5'], since: 102, alerts: false });
  const stopAlerts = h.screens.followAlerts();
  await settle();
  expect(h.api.streams.at(-1)!.query.alerts).toBe(true);
  stopAlerts();
  for (const page of pages) page.release();
  opened = [];
  await settle();
  expect(h.box.get().screens.stream).toBe('idle');
});

const alert = (id: string) => ({ id, event: 'alert', data: JSON.stringify({
  id, kind: 'close', title: id, body: '', at: '2026-11-25T00:00:00Z', plugin: 'sports',
}) });

async function startAlertHandoff(refuseCode?: string) {
  const h = harness();
  opened.push({ release: h.screens.followAlerts() });
  await settle();
  const first = h.api.streams[0]!;
  first.ready?.();
  if (refuseCode) {
    h.api.refuseStreams = 400;
    h.api.refuseCode = refuseCode;
  }
  h.api.auto = () => ({ rev: 10, sources: {}, live: { topic: 'new-topic' } });
  open(h);
  await settle();
  return { ...h, first, next: h.api.streams[1]! };
}

for (const code of ['invalid_request', 'too_many_topics']) {
  test(`a replacement refused with ${code} closes the retiring alert stream`, async () => {
    const h = await startAlertHandoff(code);
    expect(h.next.query.topics).toEqual(['new-topic']);
    expect(h.box.get().screens.stream).toBe('idle');
    expect(h.first.signal?.aborted).toBe(true);
    await settle();
    expect(h.api.streams).toHaveLength(2);
  });
}

for (const exit of ['close', 'error']) {
  test(`a retiring stream releases its alert ownership on ${exit}`, async () => {
    const h = await startAlertHandoff();
    if (exit === 'close') h.first.close();
    else h.first.fail!(new Error('connection dropped'));
    await flush();
    await h.first.onEvent(alert('late'));
    expect(h.box.get().screens.alerts).toEqual([]);
    h.next.ready?.();
    await h.next.onEvent(alert('replacement'));
    expect(h.box.get().screens.alerts.map(value => value.id)).toEqual(['replacement']);
  });
}

test('alert delivery requires the current session epoch during a handoff', async () => {
  const h = await startAlertHandoff();
  h.advanceEpoch();
  await h.first.onEvent(alert('previous-viewer'));
  expect(h.box.get().screens.alerts).toEqual([]);
  h.reset();
});

for (const removal of ['dismissal', 'eviction']) {
  test(`a replacement cannot re-show an alert after ${removal}`, async () => {
    const h = await startAlertHandoff();
    await h.first.onEvent(alert('duplicate'));
    if (removal === 'dismissal') h.screens.dismissAlert('duplicate');
    else for (let i = 0; i < 5; i++) await h.first.onEvent(alert(`other-${i}`));
    h.next.ready?.();
    await h.next.onEvent(alert('duplicate'));
    expect(h.box.get().screens.alerts.some(value => value.id === 'duplicate')).toBe(false);
  });
}

test('alerts continue on the retiring stream until the replacement answers', async () => {
  const h = harness();
  const stopAlerts = h.screens.followAlerts();
  opened.push({ release: stopAlerts });
  await settle();
  const first = h.api.streams.at(-1)!;
  first.ready?.();
  h.api.auto = () => ({ rev: 10, sources: {}, live: { topic: 'new-topic' } });
  const page = open(h);
  await settle();
  const next = h.api.streams.at(-1)!;
  expect(next.query.topics).toEqual(['new-topic']);
  expect(first.signal?.aborted).toBe(false);
  await first.onEvent({ id: '', event: 'source', data: JSON.stringify({
    screen: 'sports', page: 'index', source: 'ghost', rev: 11, value: true,
  }) });
  expect(h.page(page.key).sources.ghost).toBeUndefined();
  await first.onEvent(alert('in-flight'));
  expect(h.box.get().screens.alerts.map(value => value.id)).toEqual(['in-flight']);
  next.ready?.();
  expect(first.signal?.aborted).toBe(true);
  await first.onEvent(alert('retired'));
  await next.onEvent(alert('in-flight'));
  await next.onEvent(alert('replacement'));
  expect(h.box.get().screens.alerts.map(value => value.id)).toEqual(['in-flight', 'replacement']);
  stopAlerts();
  await settle();
  expect(next.signal?.aborted).toBe(true);
});

test('frames: records move the pages reading them, a source replaces its page\'s (newer only), alerts stack', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 10, sources: { hero: { events: [{ $record: 'event:a' }] }, live: { events: [] } }, records: { ...event('a', 5), ...event('b', 5) }, live: { topic: 't' } });
  const { key } = open(h);
  const surface = h.screens.open({ target: { kind: 'surface', id: 'sports.ticker' }, href: '/vela/v0/surfaces/sports.ticker/document?v=1', context: { chrome: true } });
  opened.push(surface);
  await flush(); await flush();
  let heard = 0;
  const stop = h.screens.records.subscribe('event:b', () => heard++);
  h.screens.receive('records', JSON.stringify({ records: { 'event:a': { rev: 20, value: { id: 'a', score: '1' } } } }));
  expect(h.page(key).rev).toBe(20);
  expect(heard).toBe(0);
  h.screens.receive('records', JSON.stringify({ records: { 'event:b': { rev: 30, value: { id: 'b' } } } }));
  expect(heard).toBe(1);
  expect(h.page(key).rev).toBe(20); // the page does not read event:b
  stop();
  h.screens.receive('source', JSON.stringify({ screen: 'sports', page: 'index', source: 'live', rev: 25, value: { events: [{ $record: 'event:b' }] } }));
  expect(h.page(key).sources.live).toEqual({ events: [{ $record: 'event:b' }] });
  expect(h.page(key).rev).toBe(25);
  h.screens.receive('source', JSON.stringify({ screen: 'sports', page: 'index', source: 'live', rev: 24, value: 'older' }));
  expect(h.page(key).sources.live).toEqual({ events: [{ $record: 'event:b' }] });
  h.screens.receive('source', JSON.stringify({ surface: 'sports.ticker', source: 'live', rev: 26, value: 'ticker' }));
  expect(h.page(surface.key).sources.live).toBe('ticker');
  expect(h.page(key).sources.live).not.toBe('ticker');
  for (let i = 0; i < 7; i++) h.screens.receive('alert', JSON.stringify({ id: `al${i}`, kind: 'close', title: 'Close', body: 'b', at: '2026-11-24T00:00:00Z' }));
  h.screens.receive('alert', JSON.stringify({ id: 'al6', kind: 'close', title: 'Close', body: 'b', at: '2026-11-24T00:00:00Z' }));
  expect(h.box.get().screens.alerts.map(alert => alert.id)).toEqual(['al2', 'al3', 'al4', 'al5', 'al6']);
  h.screens.dismissAlert('al4');
  expect(h.box.get().screens.alerts.map(alert => alert.id)).toEqual(['al2', 'al3', 'al5', 'al6']);
});

test('a replayed score source cannot replace another channel’s contextual score', async () => {
  const h = harness();
  const target = { kind: 'surface', id: 'sports.scorebug' } as const;
  const href = '/vela/v0/surfaces/sports.scorebug/document';
  const game = (channel: string) => ({ event: { $record: `event:${channel}` } });
  h.api.auto = read => {
    const channel = read.context?.channel?.slice('channel:'.length);
    if (!channel) throw new Error('The score read omitted its channel context');
    return { rev: channel === 'football' ? 10 : 20, sources: { game: game(channel) }, records: event(channel, 1), live: { topic: channel } };
  };
  const hockey = h.screens.open({ target, href, context: { channel: 'channel:hockey', event: 'event:hockey' } });
  const football = h.screens.open({ target, href, context: { channel: 'channel:football', event: 'event:football' } });
  opened.push(hockey, football);
  await flush();
  const replay = JSON.stringify({ surface: target.id, source: 'game', rev: 20, value: game('hockey') });
  h.screens.receive('source', replay);
  expect(h.page(football.key).sources.game).toEqual(game('football'));
  expect(h.page(hockey.key).sources.game).toEqual(game('hockey'));
  await flush();
  expect(h.api.calls.at(-1)!.read).toMatchObject({ sources: ['game'], context: { channel: 'channel:football', event: 'event:football' } });
  hockey.release();
  h.screens.receive('source', replay);
  await flush();
  expect(h.page(football.key).sources.game).toEqual(game('football'));
  h.screens.receive('records', JSON.stringify({ records: event('football', 30, { score: '7' }) }));
  expect(h.screens.records.get('event:football')?.value).toMatchObject({ score: '7' });
});

test('after a drop the stream reconnects since the pages\' revs then', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 10, sources: { hero: { events: [{ $record: 'event:a' }] } }, records: event('a', 5), live: { topic: 't' } });
  open(h);
  await settle();
  expect(h.api.streams[0]!.query.since).toBe(10);
  h.screens.receive('records', JSON.stringify({ records: event('a', 40, { score: '2' }) }));
  h.api.streams[0]!.close();
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(h.api.streams.length).toBe(2);
  expect(h.api.streams[1]!.query).toEqual({ topics: ['t'], since: 40, alerts: false });
});

test('records leave with the last page that reads them, unless a view still does', async () => {
  const h = harness();
  h.api.auto = read => ({ rev: 1, sources: { hero: { events: [{ $record: `event:${read.params.league}` }] } }, records: event(read.params.league!, 1) });
  const handles = Array.from({ length: 9 }, (_, i) => open(h, { league: `l${i}` }));
  await flush(); await flush();
  const watching = h.screens.records.subscribe('event:l1', () => {});
  for (const handle of handles) handle.release();
  opened = [];
  await flush();
  // The six most recently hidden pages stay; the first three (and their records) go, but l1 has a reader.
  expect(Object.keys(h.box.get().screens.pages).length).toBe(6);
  expect(h.screens.records.get('event:l0')).toBeUndefined();
  expect(h.screens.records.get('event:l1')).toBeDefined();
  expect(h.screens.records.get('event:l2')).toBeUndefined();
  expect(h.screens.records.get('event:l8')).toBeDefined();
  watching();
});

test('a page shown again within moments is not read again; later it is, keeping what it drew', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' } });
  const first = open(h);
  await flush(); await flush();
  first.release();
  const again = open(h);
  await flush();
  expect(h.api.calls.length).toBe(1);
  again.release();
  const now = Date.now;
  Date.now = () => now() + 5000;
  try {
    h.api.auto = null;
    const later = open(h);
    await flush();
    expect(h.api.calls.length).toBe(2);
    expect(h.page(later.key)).toMatchObject({ load: 'ready', sources: { hero: 'h' }, pending: { hero: true } });
  } finally { Date.now = now; }
});

test('a document needing a newer renderer is refused whole', async () => {
  const h = harness();
  h.api.document = { ...DOC, renderer: 20 };
  await h.screens.loadDocument(HREF);
  const document = h.box.get().screens.documents[HREF]!;
  expect(document.load).toBe('failed');
  expect(document.error).toContain('renderer 20');
  expect(document.code).toBe('update_required');
  expect(document.value).toBeUndefined();
});

test('return and foreground revalidate the published version and preserve an unchanged document', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { hero: 'held' } });
  const first = open(h);
  await flush();
  const original = h.box.get().screens.documents[HREF]!.value;
  await h.screens.revalidateOpenDocuments();
  expect(h.box.get().screens.documents[HREF]!.value).toBe(original);
  expect(h.api.calls).toHaveLength(1);
  first.release();
  h.api.document = { ...DOC, version: '3', title: 'New layout' };
  open(h, {}, first.key);
  await flush();
  expect(h.api.documentReads.at(-1)).toEqual({ href: HREF, fresh: true });
  expect(h.box.get().screens.documents[HREF]!.value?.title).toBe('New layout');
  h.api.document = { ...DOC, version: '4', title: 'Foreground layout' };
  await h.screens.revalidateOpenDocuments();
  expect(h.box.get().screens.documents[HREF]!.value?.title).toBe('Foreground layout');
});

test('a page opened again at a new address reads that document, and its data, once', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { hero: 'held' } });
  const first = open(h);
  await flush();
  first.release();
  h.api.document = { ...DOC, version: '3', title: 'Updated plugin' };
  h.api.documentReads = [];
  const calls = h.api.calls.length;
  const next = `${HREF}&v=next`;
  opened.push(h.screens.open({ target: INDEX, href: next, params: {} }));
  await flush();
  expect(h.api.documentReads.map(read => read.href)).toEqual([next]);
  expect(h.api.calls.length).toBe(calls + 1);
  expect(h.box.get().screens.pages[first.key]!.href).toBe(next);
});

test('a plugin action refreshes a recently hidden sibling once on return and rejects its older answer', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: ['old-team'], hero: 'held' } });
  const a = open(h, { league: 'a' });
  const b = open(h, { league: 'b' });
  const unrelated = h.screens.open({ target: { kind: 'screen', id: 'other', page: 'index' }, href: '/other' });
  opened.push(unrelated);
  await flush();
  h.api.auto = null;
  h.screens.refresh(b.key);
  await flush();
  const beforeAction = h.api.calls.at(-1)!;
  b.release();
  const action = h.screens.action(a.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ sources: { viewer: ['new-team'] } });
  await action;
  expect(h.api.calls).toHaveLength(4);
  open(h, { league: 'b' }, a.key);
  await flush();
  expect(h.api.calls).toHaveLength(5);
  expect(h.api.calls[4]!.read.params).toEqual({ league: 'b' });
  expect(h.page(b.key).sources.viewer).toEqual(['new-team']);
  h.api.calls[4]!.resolve({ sources: { viewer: ['new-team'], hero: 'held', schedule: [] } });
  await flush();
  beforeAction.resolve({ rev: 99, sources: { viewer: ['old-team'] }, live: { topic: 'stale' } });
  await flush();
  expect(h.page(b.key)).toMatchObject({ sources: { viewer: ['new-team'] }, pending: {} });
  expect(h.page(b.key).topic).toBeUndefined();
});

test('after a follow, a sibling whose reread fails keeps the followed teams, and says so while it retries', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: [], hero: 'held', schedule: ['before'] } });
  const today = open(h);
  const tomorrow = open(h, { date: 'tomorrow' });
  await flush();
  today.release();
  h.api.auto = null;
  const action = h.screens.action(tomorrow.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ sources: { viewer: ['team'], schedule: ['tomorrow'] } });
  await action;
  // The day picked decides the schedule, so that answer is not this page's.
  expect(h.page(today.key).sources).toMatchObject({ viewer: ['team'], schedule: ['before'] });
  expect(h.page(today.key).changing).toContain('schedule');
  expect(h.page(today.key).changing).not.toContain('viewer');
  expect(h.page(today.key).pending.schedule).toBe(true);
  h.api.auto = () => ({ sources: {}, errors: { viewer: { code: 'unavailable', retry: true }, schedule: { code: 'unavailable', retry: true } } });
  open(h);
  await flush();
  expect(h.page(today.key).pending).toEqual({ viewer: true, schedule: true });
  expect(h.page(today.key).sources.viewer).toEqual(['team']);
  await settle();
  await flush();
  expect(h.page(today.key)).toMatchObject({ pending: {}, errors: { viewer: 'unavailable', schedule: 'unavailable' }, sources: { viewer: ['team'] } });
});

test('an action that answers a failed source ends its failure', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { hero: 'held' }, errors: { viewer: { code: 'unavailable' } } });
  const a = open(h);
  await flush();
  expect(h.page(a.key).errors).toEqual({ viewer: 'unavailable' });
  const action = h.screens.action(a.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ sources: { viewer: ['team'] } });
  await action;
  expect(h.page(a.key)).toMatchObject({ errors: {}, sources: { viewer: ['team'] } });
});

test('a new parameter key seeded from the acting page reads all eager sources after a plugin action', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: ['old-team'], hero: 'held', schedule: 'old-day' } });
  const a = open(h, { date: 'first' });
  await flush();
  const action = h.screens.action(a.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ records: {} });
  await action;
  h.api.auto = null;
  const b = open(h, { date: 'second' }, a.key);
  await flush();
  expect(h.api.calls).toHaveLength(2);
  expect(h.api.calls[1]!.read.sources).toEqual(['hero', 'schedule', 'viewer']);
  expect(h.page(b.key)).toMatchObject({ load: 'ready', sources: { hero: 'held' }, changing: ['schedule'] });
});

test('an open sibling masks its outdated sources while rereading after a successful action', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: ['old-team'], hero: 'held', schedule: [] } });
  const a = open(h);
  const b = h.screens.open({ target: { kind: 'screen', id: 'sports', page: 'detail' }, href: '/detail' });
  opened.push(b);
  await flush();
  h.api.auto = null;
  const action = h.screens.action(a.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ sources: { viewer: ['new-team'] } });
  await action;
  await flush();
  expect(h.api.calls).toHaveLength(3);
  expect(h.api.calls[2]!.target).toEqual({ kind: 'screen', id: 'sports', page: 'detail' });
  expect(h.page(b.key).pending.viewer).toBe(true);
  // Only the source the answer names is known to be old: the rest of the page stays drawn.
  expect(h.page(b.key).changing).toEqual(['viewer']);
  h.api.calls[2]!.resolve({ sources: { viewer: ['new-team'] } });
  await flush();
  expect(h.page(b.key).sources.viewer).toEqual(['new-team']);
});

test('a parameter picked during reopen reads the viewer source even while the old key has a silent read in flight', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: ['old-team'], hero: 'hero', schedule: 'schedule' } });
  const all = open(h);
  const filtered = open(h, { league: 'nba' });
  await flush();
  all.release();
  h.api.auto = null;
  const action = h.screens.action(filtered.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ sources: { viewer: ['new-team'] } });
  await action;
  const reopened = open(h, {}, filtered.key);
  await flush();
  const reopenRead = h.api.calls[2]!;
  expect(reopenRead.read.params).toEqual({});
  expect(h.page(reopened.key)).toMatchObject({ pending: {}, sources: { viewer: ['new-team'] } });
  reopened.release();
  const pinned = open(h, { standingsLeague: 'nba' }, reopened.key);
  await flush();
  const pinRead = h.api.calls[3]!;
  expect(pinRead.read.sources).toContain('viewer');
  reopenRead.resolve({ sources: { viewer: ['new-team'] } });
  await flush();
  expect(h.page(reopened.key).sources.viewer).toEqual(['new-team']);
  expect(h.page(pinned.key).sources.viewer).toEqual(['new-team']);
  pinRead.resolve({ sources: { viewer: ['new-team'] } });
  await flush();
  expect(h.page(pinned.key).sources.viewer).toEqual(['new-team']);
});

test('a successful action refreshes its Home surface on return and leaves another plugin alone', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: ['old-team'] } });
  const screen = open(h);
  const surface = { target: { kind: 'surface', id: 'sports.tonight' } as const, href: '/sports-home' };
  const home = h.screens.open(surface);
  const other = h.screens.open({ target: { kind: 'surface', id: 'sportscast.tonight' }, href: '/another-home' });
  opened.push(home, other);
  await flush();
  home.release();
  h.api.auto = null;
  const action = h.screens.action(screen.key, { name: 'follow' });
  await flush();
  h.api.actions[0]!.resolve({ sources: { viewer: ['new-team'] } });
  await action;
  expect(h.api.calls).toHaveLength(3);
  opened.push(h.screens.open(surface));
  await flush();
  expect(h.api.calls).toHaveLength(4);
  expect(h.api.calls[3]!.target).toEqual(surface.target);
  h.api.calls[3]!.resolve({ sources: { viewer: ['new-team'] } });
  await flush();
  expect(h.page(home.key).sources.viewer).toEqual(['new-team']);
  expect(h.page(other.key).sources.viewer).toEqual(['old-team']);
});

test('links, settings and a session reset', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { game: { event: { $record: 'event:a' } } }, records: { 'event:a': { rev: 1, value: { links: [{ label: 'x', url: { href: 'https://g.example/1', host: 'g.example' } }] } } } });
  const { key } = open(h);
  await flush(); await flush();
  expect([...h.screens.links(key)]).toEqual(['https://g.example/1']);
  await h.screens.setSurfaceEnabled('sports.ticker', true);
  expect(h.api.settings).toEqual([{ id: 'sports.ticker', enabled: true }]);
  expect(h.box.get().screens.settings).toEqual({ 'sports.ticker': true });
  h.api.failSetting = true;
  await expect(h.screens.setSurfaceEnabled('sports.ticker', false)).rejects.toThrow('nope');
  expect(h.box.get().screens.settings).toEqual({ 'sports.ticker': true });
  h.reset();
  expect(h.screens.records.get('event:a')).toBeUndefined();
  expect(h.page(key).load).toBe('loading'); // still on show: read again under the new session
  await flush(); await flush();
  expect(h.page(key).load).toBe('ready');
});

test('a surface setting waiting for session readiness cannot write after a viewer switch', async () => {
  let ready!: () => void;
  const waiting = new Promise<void>(resolve => { ready = resolve; });
  const h = harness(19, waiting);
  const save = h.screens.setSurfaceEnabled('sports.ticker', false);
  h.reset();
  ready();
  await save;
  expect(h.api.settings).toEqual([]);
  expect(h.box.get().screens.settings).toEqual({});
});

test('when Ether ends the stream the open pages are read again, and a 404 then fails the page', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 10, sources: { hero: 'h' }, live: { topic: 't' } });
  const { key } = open(h);
  await settle();
  const reads = h.api.calls.length;
  h.api.auto = null;
  h.api.streams[0]!.close();
  await flush(); await flush();
  expect(h.api.calls.length).toBeGreaterThan(reads);
  h.api.calls.at(-1)!.reject(Object.assign(new Error('Not found'), { status: 404 }));
  await flush();
  expect(h.page(key)).toMatchObject({ load: 'failed', failure: 'not_found' });
});

test('no variant for this renderer reads as update_required', async () => {
  const h = harness();
  const { key } = open(h);
  await flush();
  h.api.calls[0]!.reject(Object.assign(new Error('Update the app'), { status: 404, detail: { code: 'update_required' } }));
  await flush();
  expect(h.page(key).failure).toBe('update_required');
});

test('more than 16 sources are read in batches of 16', async () => {
  const h = harness();
  h.api.auto = read => ({ rev: 1, sources: Object.fromEntries((read.sources ?? ['hero']).map(name => [name, name])) });
  const { key } = open(h);
  await flush(); await flush();
  await h.screens.retry(key, Array.from({ length: 20 }, (_, n) => `s${n}`));
  expect(h.api.calls.slice(1).map(call => call.read.sources!.length)).toEqual([16, 4]);
  expect(h.page(key).sources.s19).toBe('s19');
});

test('an action answer with every source (lazy ones too) replaces them; lazy ones join refreshes', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' } });
  const { key } = open(h);
  await h.screens.loadDocument(HREF);
  await flush(); await flush();
  const pressed = h.screens.action(key, { name: 'ether.favorite', args: {} });
  await flush();
  h.api.actions[0]!.resolve({ records: {}, sources: { hero: 'h2', standings: 'st' } });
  await pressed;
  expect(h.page(key).sources).toMatchObject({ hero: 'h2', standings: 'st' });
  h.screens.refresh(key);
  await flush();
  expect(h.api.calls.at(-1)!.read.sources).toContain('standings');
});

test('a timed-out source is read again after 1.5, 3 and 6 s (here scaled), pending meanwhile, then keeps its error', async () => {
  const h = harness();
  let calls = 0;
  h.api.auto = read => {
    calls++;
    if (!read.sources) return { rev: 1, sources: { hero: 'h', live: 'old' } };
    return { rev: 1 + calls, sources: {}, errors: { live: { code: 'timeout', retry: true } } };
  };
  const { key } = open(h);
  await flush(); await flush();
  h.api.auto = read => read.sources ? { rev: 2, sources: {}, errors: { live: { code: 'timeout', retry: true } } } : { rev: 1, sources: {} };
  void h.screens.retry(key, ['live']);
  await flush(); await flush();
  // Timed out: still pending, its old value drawn, no error yet.
  expect(h.page(key)).toMatchObject({ pending: { live: true }, sources: { live: 'old' }, errors: {} });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['live']);
  expect(h.page(key).pending.live).toBe(true);
  // Late answer lands on the second retry.
  h.api.auto = () => ({ rev: 9, sources: { live: 'fresh' } });
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(h.page(key)).toMatchObject({ sources: { live: 'fresh' }, pending: {}, errors: {} });
  const total = h.api.calls.length;
  await new Promise(resolve => setTimeout(resolve, 120));
  expect(h.api.calls.length).toBe(total); // answered: no more retries

  // Never answering: three retries, then the error stays.
  h.api.auto = () => ({ rev: 10, sources: {}, errors: { live: { code: 'timeout', retry: true } } });
  void h.screens.retry(key, ['live']);
  await new Promise(resolve => setTimeout(resolve, 260));
  const reads = h.api.calls.slice(total).map(call => call.read.sources);
  expect(reads).toEqual([['live'], ['live'], ['live'], ['live']]);
  expect(h.page(key)).toMatchObject({ pending: {}, errors: { live: 'timeout' }, sources: { live: 'fresh' } });
  // A timeout without retry is an error at once.
  h.api.auto = () => ({ rev: 11, sources: {}, errors: { hero: { code: 'timeout', retry: false } } });
  await h.screens.retry(key, ['hero']);
  expect(h.page(key).errors.hero).toBe('timeout');
  expect(h.page(key).pending.hero).toBeUndefined();
});

const expired = () => new VelaError({ class: 'policy', code: 'preview_expired', message: 'Preview expired, reload from Studio', retry: { allowed: false } }, 403);

test('preview: the token is the session\'s, documents and open pages are read again, and leaving clears it', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' } });
  const { key } = open(h);
  await h.screens.loadDocument(HREF);
  await flush(); await flush();
  const reads = h.api.calls.length;
  await h.screens.setPreview('tok-1');
  expect(h.screens.preview()).toBe('tok-1');
  expect(h.box.get().screens.preview).toEqual({ token: 'tok-1', expired: false });
  expect(h.api.documentReads.at(-1)).toEqual({ href: HREF, fresh: true });
  await flush();
  expect(h.api.calls.length).toBeGreaterThan(reads);
  expect(h.page(key).load).toBe('ready');
  await h.screens.setPreview('');
  expect(h.screens.preview()).toBeUndefined();
  expect(h.box.get().screens.preview).toBeNull();
});

test('reload re-reads the matching documents past the cache; a failing or refused draft keeps the last good one', async () => {
  const h = harness();
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' } });
  open(h);
  const other = '/vela/v0/surfaces/sports.scorebug/document?v=1';
  await h.screens.loadDocument(HREF);
  await h.screens.loadDocument(other);
  h.api.documentReads = [];
  h.api.document = { ...DOC, title: 'Draft' };
  await h.screens.reload('sports', 'index');
  expect(h.api.documentReads).toEqual([{ href: HREF, fresh: true }]);
  expect(h.box.get().screens.documents[HREF]!.value!.title).toBe('Draft');
  // A draft that does not compile: the last good document keeps drawing, the failure beside it.
  h.api.documentFailure = new VelaError({ class: 'request', code: 'invalid_document', message: 'Compile error at /tree', retry: { allowed: false } }, 422);
  await h.screens.reload();
  const kept = h.box.get().screens.documents[HREF]!;
  expect(kept).toMatchObject({ load: 'ready', error: 'Compile error at /tree' });
  expect(kept.value!.title).toBe('Draft');
  h.api.documentFailure = null;
  h.api.document = { ...DOC, renderer: 99 };
  await h.screens.reload('sports.scorebug');
  expect(h.box.get().screens.documents[other]).toMatchObject({ load: 'ready', error: expect.stringContaining('renderer 99') });
  expect(documentMatches(HREF, 'sports')).toBe(true);
  expect(documentMatches(HREF, 'sports', 'game')).toBe(false);
  expect(documentMatches(other, 'sports.scorebug')).toBe(true);
  expect(documentMatches(other, 'sports')).toBe(false);
  expect(documentMatches(other)).toBe(true);
});

test('an expired preview token is one flag for the tab: the page fails with preview_expired, the stream stops, a reload tries again', async () => {
  const h = harness();
  await h.screens.setPreview('old');
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' }, live: { topic: 't' } });
  const { key } = open(h);
  await settle();
  expect(h.box.get().screens.stream).not.toBe('idle');
  h.api.auto = null;
  h.screens.refresh(key);
  await flush();
  h.api.calls.at(-1)!.reject(expired());
  await flush();
  expect(h.box.get().screens.preview).toEqual({ token: 'old', expired: true });
  expect(h.page(key).failure).toBe('preview_expired');
  await settle();
  expect(h.box.get().screens.stream).toBe('idle');
  h.api.documentFailure = expired();
  await h.screens.loadDocument('/vela/v0/screens/sports/pages/game/document');
  expect(h.box.get().screens.documents['/vela/v0/screens/sports/pages/game/document']!.failure).toBe('preview-expired');
  h.api.documentFailure = null;
  h.api.auto = () => ({ rev: 2, sources: { hero: 'h2' }, live: { topic: 't' } });
  await h.screens.reload();
  expect(h.box.get().screens.preview!.expired).toBe(false);
  await flush();
  await settle();
  expect(h.page(key).sources.hero).toBe('h2');
});

test('a stream Ether keeps refusing never becomes a loop of data reads, even though every read issues a fresh topic', async () => {
  const h = harness();
  let n = 0;
  // Ether's topic tokens carry an expiry, so every data read answers a different topic.
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' }, live: { topic: `t${++n}` } });
  h.api.refuseStreams = 400;
  open(h);
  await new Promise(resolve => setTimeout(resolve, 600));
  // The first read, and at most one renewal a minute; reconnects back off instead of re-reading.
  expect(h.api.calls.length).toBeLessThanOrEqual(2);
  const attempts = h.api.streams.length;
  expect(attempts).toBeGreaterThan(1); // it does keep trying, with backoff
  expect(h.box.get().screens.stream).toBe('retrying');
});

test('a stream that ends renews the pages at most once a minute too', async () => {
  const h = harness();
  let n = 0;
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' }, live: { topic: `t${++n}` } });
  open(h);
  await settle();
  for (let i = 0; i < 5; i++) {
    h.api.streams.at(-1)!.close();
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  expect(h.api.calls.length).toBeLessThanOrEqual(2);
});

test('a plain 400 from the stream is a client bug: no page re-read, no reconnect until a page opens', async () => {
  const h = harness();
  let n = 0;
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' }, live: { topic: `t${++n}` } });
  h.api.refuseStreams = 400;
  h.api.refuseCode = 'invalid_request';
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (...args: unknown[]) => { warned.push(String(args[0])); };
  try {
    const first = open(h);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(h.api.streams.length).toBe(1);
    expect(h.api.calls.length).toBe(1);
    expect(h.box.get().screens.stream).toBe('idle');
    expect(warned.some(line => line.includes('invalid_request'))).toBe(true);
    // A refresh (a new topic) does not reconnect either.
    h.screens.refresh(first.key);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(h.api.streams.length).toBe(1);
    // Opening a page tries again.
    h.api.refuseStreams = 0;
    open(h, { league: 'nba' });
    await settle(); await settle();
    expect(h.api.streams.length).toBe(2);
  } finally { console.warn = warn; }
});

test('400 invalid_topic reads the pages once for fresh topics, then backs off', async () => {
  const h = harness();
  let n = 0;
  h.api.auto = () => ({ rev: 1, sources: { hero: 'h' }, live: { topic: `t${++n}` } });
  h.api.refuseStreams = 400;
  h.api.refuseCode = 'invalid_topic';
  open(h);
  await new Promise(resolve => setTimeout(resolve, 500));
  expect(h.api.calls.length).toBe(2);
  expect(h.api.streams.length).toBeGreaterThan(2);
  expect(h.box.get().screens.stream).toBe('retrying');
});

test('any source error that allows a retry (unavailable as well as timeout) is read again; one that does not, is not', async () => {
  const h = harness();
  h.api.auto = read => read.sources ? { rev: 2, sources: {}, errors: { schedule: { code: 'unavailable', retry: true } } } : { rev: 1, sources: { hero: 'h' }, errors: { schedule: { code: 'unavailable', retry: true } } };
  const { key } = open(h);
  await flush(); await flush();
  // Cold: pending, no error shown yet.
  expect(h.page(key)).toMatchObject({ pending: { schedule: true }, errors: {} });
  h.api.auto = () => ({ rev: 3, sources: { schedule: { date: 'd' } } });
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(h.api.calls.at(-1)!.read.sources).toEqual(['schedule']);
  expect(h.page(key)).toMatchObject({ pending: {}, errors: {}, sources: { schedule: { date: 'd' } } });
  // An error without retry stays at once (not_found, unsupported).
  h.api.auto = () => ({ rev: 4, sources: {}, errors: { schedule: { code: 'not_found' } } });
  const reads = h.api.calls.length;
  await h.screens.retry(key, ['schedule']);
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(h.api.calls.length).toBe(reads + 1);
  expect(h.page(key).errors.schedule).toBe('not_found');
});

test('a param change while a source waits for its retry reads that source for the new page too (lab: schedule lost)', async () => {
  const h = harness();
  // The first read: schedule timed out (retry allowed), the rest answered.
  h.api.auto = () => ({ rev: 1, sources: { viewer: 'v', hero: 'h' }, errors: { schedule: { code: 'timeout', retry: true } }, live: { topic: 't1' } });
  await h.screens.loadDocument(HREF);
  const first = open(h, { league: 'nfl' });
  await flush(); await flush();
  expect(h.page(first.key).pending.schedule).toBe(true);
  // A param no loaded source reads (as the teams tabs' default does) opens the next page before the retry fires.
  h.api.auto = read => ({ rev: 2, sources: Object.fromEntries((read.sources ?? []).map(name => [name, name === 'schedule' ? { events: [1] } : name])), live: { topic: 't2' } });
  first.release();
  const next = open(h, { league: 'nfl', teamsLeague: 'ncaam' }, first.key);
  await flush(); await flush();
  expect(h.api.calls.at(-1)!.read.sources).toContain('schedule');
  expect(h.page(next.key).sources.schedule).toEqual({ events: [1] });
  expect(h.page(next.key).pending).toEqual({});
  // The hidden page's retry timer does not read for it.
  const reads = h.api.calls.length;
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(h.api.calls.length).toBe(reads);
});

test('a failed opening recovers the document and data without leaving the page', async () => {
  const h = harness();
  h.api.documentFailure = new SyntaxError('Unexpected end of input');
  const { key } = open(h);
  await flush();
  h.api.calls[0]!.reject(new TypeError('Network request failed'));
  await flush();
  expect(h.box.get().screens.documents[HREF]).toMatchObject({ load: 'failed', error: msg('screen.unavailable') });
  expect(h.page(key)).toMatchObject({ load: 'failed', error: msg('screen.unavailable') });
  h.api.documentFailure = null;
  h.api.auto = () => ({ sources: { hero: 'recovered' } });
  await settle();
  expect(h.box.get().screens.documents[HREF]?.load).toBe('ready');
  expect(h.page(key)).toMatchObject({ load: 'ready', sources: { hero: 'recovered' } });
});

test('opening keeps its failure actionable beyond the source retry limit', async () => {
  const h = harness(19, undefined, [2, 4, 8]);
  const { key } = open(h);
  const broken = new TypeError('Network request failed');
  for (let attempt = 0; attempt < 5; attempt++) {
    await until(() => h.api.calls.length === attempt + 1);
    if (attempt) expect(h.page(key).load).toBe('failed');
    h.api.calls[attempt]!.reject(broken);
  }
  await until(() => h.api.calls.length === 6);
  h.api.calls[5]!.resolve({ sources: { hero: 'recovered' } });
  await until(() => h.page(key).load === 'ready');
});

test('opening probes stop when backgrounded or released and wake on foreground or connection', async () => {
  const h = harness(19, undefined, [10_000]);
  const page = open(h);
  await until(() => h.api.calls.length === 1);
  h.api.calls[0]!.reject(new TypeError('Network request failed'));
  await until(() => h.page(page.key).load === 'failed');
  h.screens.wakeOpeningRetries();
  await until(() => h.api.calls.length === 2);
  h.screens.setOpeningActive(false);
  expect(h.api.calls[1]!.signal?.aborted).toBe(true);
  h.screens.wakeOpeningRetries();
  await flush();
  await flush();
  expect(h.api.calls).toHaveLength(2);
  h.screens.setOpeningActive(true);
  await until(() => h.api.calls.length === 3);
  page.release();
  expect(h.api.calls[2]!.signal?.aborted).toBe(true);
  h.screens.wakeOpeningRetries();
  await flush();
  await flush();
  expect(h.api.calls).toHaveLength(3);
});

test('a permanently failed document and page get one quiet read per visit and foreground return', async () => {
  const h = harness(19, undefined, [2, 4, 8]);
  const missing = new VelaError({ class: 'not-found', code: 'screen_not_found', message: 'Page unavailable', retry: { allowed: false } }, 404);
  h.api.documentFailure = missing;
  const first = open(h);
  await until(() => h.api.calls.length === 1);
  h.api.calls[0]!.reject(missing);
  await until(() => h.page(first.key).load === 'failed');
  h.screens.wakeOpeningRetries();
  await settle();
  expect(h.api.calls).toHaveLength(1);
  expect(h.api.documentReads).toHaveLength(1);

  first.release();
  const loads: string[] = [];
  const stop = h.box.subscribe(() => {
    loads.push(h.page(first.key).load, h.box.get().screens.documents[HREF]!.load);
  });
  try {
    const second = open(h);
    await until(() => h.api.calls.length === 2);
    h.api.calls[1]!.reject(missing);
    await settle();
    expect(h.api.calls).toHaveLength(2);
    expect(h.api.documentReads).toHaveLength(2);
    expect(h.page(second.key).load).toBe('failed');
    expect(loads).not.toContain('loading');

    h.screens.setOpeningActive(false);
    h.api.documentFailure = null;
    h.screens.setOpeningActive(true);
    h.screens.wakeOpeningRetries();
    await until(() => h.api.calls.length === 3);
    expect(h.page(second.key).load).toBe('failed');
    h.api.calls[2]!.resolve({ sources: { hero: 'recovered' } });
    await settle();
    expect(h.api.calls).toHaveLength(3);
    expect(h.api.documentReads).toHaveLength(3);
    expect(h.box.get().screens.documents[HREF]?.load).toBe('ready');
    expect(h.page(second.key)).toMatchObject({ load: 'ready', sources: { hero: 'recovered' } });
    expect(loads).not.toContain('loading');
  } finally { stop(); }
});

test('re-entering or foregrounding quietly reads a missing source without reloading the rest of its page', async () => {
  const h = harness(19, undefined, [2, 4, 8]);
  const first = open(h);
  await until(() => h.api.calls.length === 1);
  const errors = { schedule: { code: 'not_found' } };
  h.api.calls[0]!.resolve({ sources: { hero: 'held' }, errors });
  await until(() => h.page(first.key).load === 'ready');
  first.release();
  const second = open(h);
  await until(() => h.api.calls.length === 2);
  expect(h.api.calls[1]!.read.sources).toEqual(['schedule']);
  h.api.calls[1]!.resolve({ errors });
  await settle();
  expect(h.api.calls).toHaveLength(2);
  h.screens.setOpeningActive(false);
  h.screens.setOpeningActive(true);
  await until(() => h.api.calls.length === 3);
  expect(h.api.calls[2]!.read.sources).toEqual(['schedule']);
  expect(h.page(second.key)).toMatchObject({ load: 'ready', sources: { hero: 'held' }, pending: {}, errors: { schedule: 'not_found' } });
  h.api.calls[2]!.resolve({ sources: { schedule: 'recovered' } });
  await settle();
  expect(h.api.calls).toHaveLength(3);
  expect(h.page(second.key)).toMatchObject({ load: 'ready', sources: { hero: 'held', schedule: 'recovered' }, errors: {} });
});

test('load failures preserve authored and server messages and log technical exceptions', () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const parser = new SyntaxError('JSON Parse error: Unexpected end of input');
  const network = new TypeError('Network request failed');
  try {
    expect(failed(parser).error).toBe(msg('media.ui.loadFailed'));
    expect(failed(network).error).toBe(msg('media.ui.loadFailed'));
    expect(failed(new Error('Update the app.')).error).toBe('Update the app.');
    expect(failed(Object.assign(new Error('Call to function rejected'), { code: 'ERR_NATIVE' })).error).toBe(msg('media.ui.loadFailed'));
    expect(failed(new VelaError({ class: 'policy', code: 'not_available', message: 'Choose a different team.', retry: { allowed: false } }, 403)).error)
      .toBe('Choose a different team.');
    expect(warning.mock.calls.map(call => call[1])).toEqual([parser, network, expect.objectContaining({ code: 'ERR_NATIVE' })]);
  } finally { warning.mockRestore(); }
});

test('a changed choice stays masked after its source exhausts retries and retry keeps the new params', async () => {
  const h = harness();
  h.api.auto = () => ({ sources: { viewer: 'held', schedule: 'today' } });
  const first = open(h);
  await flush();
  first.release();
  h.api.auto = () => ({ sources: { schedule: 'partial' }, errors: { schedule: { code: 'unavailable', retry: true } } });
  const next = open(h, { date: 'yesterday' }, first.key);
  await flush();
  expect(h.page(next.key)).toMatchObject({ changing: ['schedule'], pending: { schedule: true } });
  await settle();
  expect(h.api.calls).toHaveLength(5);
  expect(h.page(next.key)).toMatchObject({ changing: ['schedule'], pending: {}, errors: { schedule: 'unavailable' } });
  h.api.auto = () => ({ sources: { schedule: 'yesterday' } });
  await h.screens.retry(next.key, ['schedule']);
  expect(h.api.calls.at(-1)?.read).toMatchObject({ sources: ['schedule'], params: { date: 'yesterday' } });
  expect(h.page(next.key)).toMatchObject({ changing: [], errors: {}, sources: { viewer: 'held', schedule: 'yesterday' } });
});

test('scheduled refresh takes a new published document at the current href without reopening', async () => {
  let tick!: () => void;
  const realInterval = globalThis.setInterval;
  const captureInterval = (callback: () => void, delay: number) => {
    if (delay === 60_000) tick = callback;
    return realInterval(() => {}, delay);
  };
  const intervals = spyOn(globalThis, 'setInterval').mockImplementation(captureInterval as unknown as typeof setInterval);
  const h = harness();
  h.api.document = { ...DOC, refresh: 60 };
  h.api.auto = () => ({ sources: { hero: 'first' } });
  const handle = open(h, { date: 'yesterday' });
  try {
    await flush();
    const original = h.box.get().screens.documents[HREF]?.value;
    tick();
    await flush();
    expect(h.box.get().screens.documents[HREF]?.value).toBe(original);
    expect(h.api.calls).toHaveLength(2);
    h.api.document = { ...DOC, refresh: 60, version: '3' };
    h.api.auto = () => ({ sources: { hero: 'updated' } });
    tick();
    await flush();
    expect(h.api.documentReads.at(-1)).toEqual({ href: HREF, fresh: true });
    expect(h.box.get().screens.documents[HREF]?.value?.version).toBe('3');
    expect(h.api.calls).toHaveLength(3);
    expect(h.page(handle.key)).toMatchObject({ params: { date: 'yesterday' }, sources: { hero: 'updated' } });
  } finally { handle.release(); intervals.mockRestore(); }
});
