import { expect, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { followAppearance, type AppearanceModel } from '../src/appearance';
import type { EventHandler } from '../src/protocol/sse';
import { Appearance } from '../src/store/appearance';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import { idle, StateBox } from '../src/store/state';
import { beginGuideUpdate, dropGuideScopes, followsGuideUpdates, guideUpdatePending, loadGuide, receiveGuideUpdate, type GuideApi } from '../src/live/guide';
import { GuideUpdates } from '../src/live/guide-updates';
import { restoredGuideRow } from '../src/live/guide-rows';
import { LineupInterest } from '../src/store/lineup-interest';
import type { LineupEvent } from '../src/wire';

const lineup = (channelsRevision: string, listings?: LineupEvent['listings']): LineupEvent =>
  ({ type: 'lineup', channelsRevision, ...(listings === undefined ? {} : { listings }) });
const empty = { channels: false, listings: false };
const cached = { channels: true, listings: true };
const range = { from: '2026-11-18T17:00:00Z', until: '2026-11-18T17:30:00Z' };
const interval = { from: Date.parse(range.from), until: Date.parse(range.until) };

test('lineup stream first snapshot saves channels and rechecks only existing caches', () => {
  const clean = new GuideUpdates();
  expect(clean.receive(lineup('one'), true, empty)).toBe(false);
  expect(clean.receive(lineup('one'), true, { channels: true, listings: false })).toBe(false);
  const warm = new GuideUpdates();
  warm.receive(lineup('one'), true, cached);
  expect(warm.take()).toEqual({ channels: 'one', listings: null });
});

test('lineup stream channel changes and listing notices are independent', () => {
  const updates = new GuideUpdates();
  updates.receive(lineup('one'), true, empty);
  updates.receive(lineup('two'), false, cached);
  const channels = updates.take()!;
  expect(channels).toEqual({ channels: 'two', listings: undefined });
  updates.finish(channels, true);
  updates.receive(lineup('two', range), false, cached);
  const listings = updates.take()!;
  expect(listings).toEqual({ channels: undefined, listings: [interval] });
  updates.finish(listings, true);
  updates.receive(lineup('two', 'all'), false, cached);
  expect(updates.take()?.listings).toBeNull();
});

test('lineup stream reconnect refreshes listings even if the lineup is unchanged', () => {
  const updates = new GuideUpdates();
  updates.receive(lineup('one'), true, empty);
  updates.receive(lineup('one', range), true, cached);
  const same = updates.take()!;
  expect(same).toEqual({ channels: undefined, listings: null });
  updates.finish(same, true);
  updates.receive(lineup('two', range), true, cached);
  expect(updates.take()).toEqual({ channels: 'two', listings: null });
});

test('lineup stream queues one follow-up and retries failed revisions across reconnects', () => {
  const updates = new GuideUpdates();
  updates.receive(lineup('one'), true, empty);
  updates.receive(lineup('two'), false, cached);
  const running = updates.take()!;
  updates.receive(lineup('three', range), false, cached);
  updates.receive(lineup('four', 'all'), false, cached);
  expect(updates.take()).toBeUndefined();
  updates.finish(running, false);
  updates.receive(lineup('four'), true, cached);
  const next = updates.take()!;
  expect(next).toEqual({ channels: 'four', listings: null });
  updates.finish(next, false);
  updates.receive(lineup('four'), true, cached);
  const retry = updates.take()!;
  expect(retry).toEqual(next);
  updates.finish(retry, true);
  expect(updates.receive(lineup('four'), false, cached)).toBe(false);
});

test('lineup stream re-reads stale cached windows and defers off-screen channels', async () => {
  const scope = 'lineup-window-test';
  const now = Date.parse(range.from);
  const rows = ['one', 'two'].map((id, i) => ({ id, number: String(i + 1), name: id, kind: 'tv', artwork: [], favorite: false }));
  let channelReads = 0;
  const listings: { channelIds?: string[]; from: string; until: string }[] = [];
  const api: GuideApi = {
    channels: async () => { channelReads++; return { items: rows, continuation: 'exhausted' }; },
    guide: async query => {
      listings.push(query);
      return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
    },
  };
  const read = (ids: string[]) => loadGuide(api, 0, now, scope, undefined, undefined, ids, { from: -1, to: 0 });
  try {
    receiveGuideUpdate(scope, lineup('one'), true);
    await read(['one', 'two']);
    listings.length = 0;
    const outside = { from: '2026-11-26T17:00:00Z', until: '2026-11-26T17:30:00Z' };
    receiveGuideUpdate(scope, lineup('one', outside), false);
    const untouched = beginGuideUpdate(scope)!;
    await read(['one']);
    untouched.finish(true);
    expect(listings).toEqual([]);

    receiveGuideUpdate(scope, lineup('one', range), false);
    const change = beginGuideUpdate(scope)!;
    await read(['one']);
    change.finish(true);
    expect(channelReads).toBe(1);
    expect(listings.length).toBeGreaterThan(0);
    expect(listings.every(query => query.channelIds?.join() === 'one' &&
      Date.parse(query.from) < interval.until && Date.parse(query.until) > interval.from)).toBe(true);
    listings.length = 0;
    await read(['two']);
    expect(listings.length).toBeGreaterThan(0);
    expect(listings.every(query => query.channelIds?.join() === 'two')).toBe(true);

    receiveGuideUpdate(scope, lineup('two'), false);
    expect(guideUpdatePending(scope)).toBe(true);
    dropGuideScopes();
    expect(guideUpdatePending(scope)).toBe(false);
  } finally { dropGuideScopes(); }
});

test('lineup stream keeps selection by id and falls back to its nearest former neighbour', () => {
  const previous = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }));
  const index = new Map([['d', 0], ['other', 1], ['a', 2]]);
  expect(restoredGuideRow(previous, 3, index.size, id => index.get(id))).toBe(0);
  expect(restoredGuideRow(previous, 2, index.size, id => index.get(id))).toBe(0);
  expect(restoredGuideRow(previous, 1, index.size, id => index.get(id))).toBe(2);
  expect(restoredGuideRow(previous, 2, 0, () => undefined)).toBe(-1);
});

test('lineup stream debounces short visits and drops the opt-in after a minute away', () => {
  const clock: { timer?: { run(): void; delay: number } } = {};
  const states: boolean[] = [];
  const interest = new LineupInterest(() => states.push(interest.enabled), ((run: () => void, delay: number) => {
    clock.timer = { run, delay };
    return 1;
  }) as unknown as typeof setTimeout, (() => { clock.timer = undefined; }) as typeof clearTimeout);
  interest.acquire()();
  expect(clock.timer).toBeUndefined();
  const close = interest.acquire();
  expect(clock.timer?.delay).toBe(300);
  clock.timer?.run();
  expect(states).toEqual([true]);
  close();
  expect(clock.timer?.delay).toBe(60_000);
  const closeAgain = interest.acquire();
  expect(clock.timer).toBeUndefined();
  closeAgain();
  clock.timer?.run();
  expect(states).toEqual([true, false]);
});

test('lineup stream shares appearance across opt-in and ignores malformed data', async () => {
  const impressions: number[] = [];
  const updates: [LineupEvent, boolean][] = [];
  const origin = 'https://mock.example';
  const appearance = (revision: number) => JSON.stringify({ type: 'appearance', appearance: {
    revision, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [],
  } });
  const run = (floor: number, frames: [string, string][], optIn: boolean) => followAppearance(origin, async onEvent => {
    for (const [event, data] of frames) await onEvent({ event, data, id: '' });
  }, floor, model => impressions.push(model.revision), () => ({ documents: [], origin }),
  optIn ? (event, snapshot) => updates.push([event, snapshot]) : undefined);
  await run(0, [['message', appearance(5)]], false); // Older server.
  await run(5, [['message', appearance(4)], ['lineup', '{'], ['lineup', 'null'], ['lineup', '{"type":"lineup"}'],
    ['lineup', JSON.stringify(lineup('one'))], ['lineup', JSON.stringify({ ...lineup('one'), listings: { from: 'bad' } })],
    ['message', appearance(6)]], true);
  expect(impressions).toEqual([5, 6]);
  expect(updates).toEqual([[lineup('one'), true], [lineup('one', 'all'), false]]);
});

test('lineup stream foreground owner replaces the connection and keeps the same appearance', async () => {
  const modes: boolean[] = [];
  let emit: EventHandler | undefined;
  let open = 0, peak = 0;
  const adapter = {
    appearance() {},
    skinDocument() {},
    streamSession() {},
    async streamViewerEvents(onEvent: EventHandler, signal: AbortSignal, wantsLineup: boolean) {
      open++;
      peak = Math.max(peak, open);
      modes.push(wantsLineup);
      emit = onEvent;
      signal.throwIfAborted();
      try { await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); }
      finally { open--; }
    },
  };
  const connection = { adapter, record: { id: 'ether-owner-test', kind: 'ether', origin: 'https://mock.example' } };
  const session = {
    epoch: 1, onReset() {}, hasServer: () => true, selected: () => connection,
    ready: async () => connection, tokens: async () => ({ viewer: { id: 'viewer' } }),
  } as unknown as Session;
  const box = new StateBox({ appearance: idle<AppearanceModel>() } as VelaState);
  const appearance = new Appearance(box, session, 1);
  const frame = { event: 'message', id: '1', data: JSON.stringify({ type: 'appearance', appearance: {
    revision: 1, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [],
  } }) };
  const stop = appearance.follow();
  try {
    await Bun.sleep(0);
    expect(modes).toEqual([false]);
    await emit?.(frame);
    const before = box.get().appearance;
    expect(before.value?.revision).toBe(1);
    let changed = 0;
    appearance.watchLineup();
    const forget = appearance.watchLineup(() => { changed++; });
    await Bun.sleep(345);
    expect(modes).toEqual([false, true]);
    expect(peak).toBe(1);
    await emit?.(frame);
    expect(box.get().appearance).toBe(before);
    const noted = (revision: number) => ({ event: 'message', id: '1', data: JSON.stringify({ type: 'appearance', appearance: {
      revision, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [], announcement: 'Movie night',
    } }) });
    await emit?.(noted(1)); // A revision already shown says nothing new.
    expect(box.get().appearance).toBe(before);
    await emit?.(noted(2));
    expect(box.get().appearance.value).toMatchObject({ revision: 2, announcement: 'Movie night' });
    await emit?.({ event: 'lineup', id: '', data: JSON.stringify(lineup('one')) });
    expect(followsGuideUpdates('ether-owner-test|viewer')).toBe(true);
    expect(changed).toBe(1);
    await emit?.({ event: 'lineup', id: '', data: JSON.stringify(lineup('one', 'all')) });
    expect(changed).toBe(1);
    await emit?.({ event: 'lineup', id: '', data: JSON.stringify(lineup('two')) });
    expect(changed).toBe(2);
    forget();
    await emit?.({ event: 'lineup', id: '', data: JSON.stringify(lineup('three')) });
    expect(changed).toBe(2);
  } finally {
    stop();
    await Bun.sleep(0);
    expect(open).toBe(0);
    dropGuideScopes();
  }
});

test('lineup follow-up keeps reconnecting after five failures and clears stream support during the outage', async () => {
  const scope = 'ether-restart|viewer';
  let optedAttempts = 0;
  let lose!: () => void;
  let allowRetry: (() => void) | undefined;
  const delays: number[] = [];
  const wait = (delay: number, signal: AbortSignal) => new Promise<void>(resolve => {
    delays.push(delay);
    const ready = () => { signal.removeEventListener('abort', ready); resolve(); };
    allowRetry = ready;
    signal.addEventListener('abort', ready, { once: true });
  });
  const hold = (signal: AbortSignal) => new Promise<void>(resolve => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  const adapter = {
    appearance() {},
    skinDocument() {},
    streamSession() {},
    async streamViewerEvents(onEvent: EventHandler, signal: AbortSignal, optIn: boolean) {
      if (!optIn) return hold(signal);
      const attempt = ++optedAttempts;
      if (attempt >= 2 && attempt <= 7) throw new Error('Server restarting');
      await onEvent({ event: 'lineup', id: '', data: JSON.stringify(lineup(attempt === 1 ? 'one' : 'two')) });
      if (attempt === 1) return new Promise<void>(resolve => {
        lose = resolve;
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      await hold(signal);
    },
  };
  const connection = { adapter, record: { id: 'ether-restart', kind: 'ether', origin: 'https://mock.example' } };
  const session = {
    epoch: 1, onReset() {}, hasServer: () => true, selected: () => connection,
    ready: async () => connection, tokens: async () => ({ viewer: { id: 'viewer' } }),
  } as unknown as Session;
  const appearance = new Appearance(new StateBox({ appearance: idle<AppearanceModel>() } as VelaState), session, 1, undefined, wait);
  const stop = appearance.follow();
  appearance.watchLineup();
  try {
    await Bun.sleep(350);
    expect(optedAttempts).toBe(1);
    expect(followsGuideUpdates(scope)).toBe(true);
    lose();
    await Bun.sleep(0);
    for (let attempt = 2; attempt <= 8; attempt++) {
      expect(followsGuideUpdates(scope)).toBe(false);
      allowRetry?.();
      await Bun.sleep(0);
      expect(optedAttempts).toBe(attempt);
    }
    expect(delays).toHaveLength(7);
    expect(Math.max(...delays)).toBeLessThanOrEqual(60_000);
    expect(delays.at(-1)).toBeGreaterThanOrEqual(30_000);
    expect(followsGuideUpdates(scope)).toBe(true);
    expect(beginGuideUpdate(scope)?.update.channels).toBe('two');
  } finally {
    stop();
    expect(followsGuideUpdates(scope)).toBe(false);
    dropGuideScopes();
  }
});

test('lineup follow-up stops retrying on viewer stream authorization failures and missing endpoints', async () => {
  for (const status of [401, 403, 404]) {
    let attempts = 0, waits = 0;
    const adapter = {
      appearance() {},
      skinDocument() {},
      streamSession() {},
      async streamViewerEvents() {
        attempts++;
        throw new VelaError({ class: 'request', code: 'http_error', message: 'Stream refused', retry: { allowed: false } }, status);
      },
    };
    const connection = { adapter, record: { kind: 'ether', origin: 'https://mock.example' } };
    const session = { epoch: 1, onReset() {}, ready: async () => connection } as unknown as Session;
    const appearance = new Appearance(new StateBox({ appearance: idle<AppearanceModel>() } as VelaState), session, 1, undefined,
      (_delay, signal) => new Promise<void>(resolve => {
        waits++;
        signal.addEventListener('abort', () => resolve(), { once: true });
      }));
    const stop = appearance.follow();
    try {
      await Bun.sleep(0);
      expect([attempts, waits]).toEqual([1, 0]);
    } finally { stop(); }
  }
});

test('the lineup stream calls the timer functions free of its own object, as browsers demand', () => {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const receivers: unknown[] = [];
  globalThis.setTimeout = function (this: unknown) { receivers.push(this); return 1; } as unknown as typeof setTimeout;
  globalThis.clearTimeout = function (this: unknown) { receivers.push(this); } as unknown as typeof clearTimeout;
  try {
    new LineupInterest(() => {}).acquire()();
  } finally {
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
  }
  expect(receivers.length).toBeGreaterThan(1);
  for (const receiver of receivers) expect(receiver === undefined || receiver === globalThis).toBe(true);
});
