import { expect, spyOn, test } from 'bun:test';
import { guideClockRows, guideUpdatePending, VelaError } from '@vela/core';
import { closeGuideUpdateStream, dropGuideScopes, receiveGuideUpdate } from '../../core/src/live/guide';
import type { Channel } from '@vela/protocol/types';
import { followAppearance } from '../../core/src/appearance';
import { readEvents } from '../../core/src/protocol/sse';
import { nativeGuideMoving, nativeTouchChannelCount } from '../src/widgets/guide/native-data';
import { LiveController, type LiveOptions } from '../src/widgets/guide/controller';

const row = (id: string): Channel => ({ id, number: id, name: id, kind: 'tv', artwork: [], favorite: false });

function fixture(scope: string, paged = false) {
  let now = Date.parse('2026-11-18T17:00:00Z'), serial = 0;
  const tasks = new Map<number, { at: number; run(): void }>();
  const timing: NonNullable<LiveOptions['timing']> = {
    now: () => now,
    set: (run, delay) => { tasks.set(++serial, { at: now + delay, run }); return serial as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { tasks.delete(id as unknown as number); },
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    await Bun.sleep(0);
    for (;;) {
      const next = [...tasks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      now = next[1].at;
      tasks.delete(next[0]);
      next[1].run();
      await Bun.sleep(0);
    }
    now = end;
  };
  const server = {
    rows: ['1', '2', '3'].map(row),
    reads: 0,
    pages: 0,
    revision: undefined as string | undefined,
    finished: 0,
    listings: [] as string[][],
    fail: false,
    barrier: undefined as Promise<void> | undefined,
  };
  const watched: string[] = [];
  let listeners = 0;
  let remembered: string | null = null;
  let pagingRows: Channel[], pagingRevision: string | undefined;
  const controller = new LiveController({
    ...(paged && { nativeGuideTime: true }),
    scope, timing, watchLineup: () => { listeners++; return () => { listeners--; }; }, memory: { get: () => remembered, set: (_key, value) => { remembered = value; } },
    openWatch: id => { watched.push(id); },
    source: {
      channels: async cursor => {
        server.pages++;
        if (!cursor) {
          server.reads++;
          pagingRows = server.rows;
          pagingRevision = server.revision;
        }
        if (paged) {
          const start = Number(cursor ?? 0), end = start + 100;
          const items = pagingRows.slice(start, end);
          const more = end < pagingRows.length;
          if (cursor) await server.barrier;
          if (!more) server.finished++;
          return { items, channelsRevision: pagingRevision, continuation: more ? 'more' : 'exhausted', nextCursor: more ? String(end) : undefined };
        }
        const items = server.rows;
        await server.barrier;
        if (server.fail) throw new VelaError({ class: 'transient', code: 'unavailable', message: 'Guide unavailable', retry: { allowed: true } }, 503, '8');
        return { items, continuation: 'exhausted' };
      },
      guide: async query => {
        server.listings.push(query.channelIds ?? []);
        return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected tune'); },
      stop: async () => {},
    },
  });
  const change = (channelsRevision: string, snapshot = false, immediate = false, allListings = false) =>
    receiveGuideUpdate(scope, { type: 'lineup', channelsRevision, ...(allListings ? { listings: 'all' as const } : {}) }, snapshot, immediate);
  const order = () => controller.view().guide?.tuneOrder;
  return { controller, advance, changed: change, server, order, watched, remember: (id: string) => { remembered = id; }, listeners: () => listeners, dispose: () => { controller.dispose(); dropGuideScopes(); } };
}

function slowLineup(scope: string) {
  const s = fixture(scope, true);
  s.server.rows = Array.from({ length: 2000 }, (_, index) => row(String(index + 1)));
  const hold = () => {
    const gate = Promise.withResolvers<void>();
    s.server.barrier = gate.promise;
    return () => { s.server.barrier = undefined; gate.resolve(); };
  };
  const rows = () => guideClockRows(s.controller.view().guide!);
  return { ...s, hold, rows };
}

test('the first lineup snapshot during a cold 2,000-channel read never starts another read', async () => {
  const s = slowLineup('lineup-cold-snapshot');
  const release = s.hold();
  try {
    s.controller.open('guide', false);
    await s.advance(150);
    expect(s.server.pages).toBe(2);
    expect(s.server.finished).toBe(0);
    s.changed('one', true, true);
    release();
    await s.advance(6500);
    expect(s.order()).toHaveLength(2000);
    expect(s.server.reads).toBe(1);
    expect(s.server.pages).toBe(20);
  } finally { release(); s.dispose(); }
});

test.each(['first lineup', 'refreshing lineup'] as const)('landing and resting rows request listings within one tick of a %s', async phase => {
  const s = slowLineup('lineup-viewport-' + phase);
  const cold = phase === 'first lineup';
  let release = () => {};
  try {
    if (cold) release = s.hold();
    else s.changed('one', true);
    s.controller.open('guide', false);
    await s.advance(500);
    if (!cold) {
      expect(s.order()).toHaveLength(2000);
      release = s.hold();
      s.changed('two', false);
      await s.advance(6000);
    }
    expect(s.server.finished).toBe(cold ? 0 : 1);
    expect(s.server.reads).toBe(cold ? 1 : 2);
    if (cold) s.changed('one', true, true);
    const rows = s.rows();
    expect(rows.length).toBeGreaterThanOrEqual(100);
    s.server.listings.length = 0;
    s.controller.prioritizeTouchGuideLanding(rows, 48, 52);
    s.controller.setGuideViewport(rows, 8, 5, 'down');
    await s.advance(1);
    expect(s.server.listings[0]).toEqual(['49', '50', '51', '52']);
    expect(s.rows()[48]?.listingsLoaded).toBe(true);

    s.controller.setGuideViewport(s.rows(), 82, 5, 'rest');
    await s.advance(1);
    expect(s.server.listings.some(ids => ['83', '84', '85', '86', '87'].every(id => ids.includes(id)))).toBe(true);
    expect(s.rows()[82]?.listingsLoaded).toBe(true);
    expect(s.server.finished).toBe(cold ? 0 : 1);
    release();
    await s.advance(6500);
    expect(s.server.reads).toBe(cold ? 1 : 2);
    expect(s.order()).toHaveLength(2000);
    expect(s.rows()[82]?.listingsLoaded).toBe(true);
  } finally { release(); s.dispose(); }
});

test.each(['later event', 'page revision'] as const)('a real opening lineup change is kept when known from a %s', async evidence => {
  const s = slowLineup('lineup-cold-' + evidence);
  s.server.revision = 'one';
  const release = s.hold();
  try {
    s.controller.open('guide', false);
    await s.advance(150);
    expect(s.server.finished).toBe(0);
    s.changed(evidence === 'later event' ? 'one' : 'two', true, true);
    s.server.rows = [...s.server.rows.slice(0, -1), row('new')];
    s.server.revision = 'two';
    if (evidence === 'later event') s.changed('two');
    release();
    await s.advance(6500);
    expect(s.server.reads).toBe(2);
    expect(s.order()?.at(-1)).toBe('new');
  } finally { release(); s.dispose(); }
});

test('a list drawn before its route opens the guide follows the lineup, on every visit', async () => {
  const s = fixture('lineup-list-first');
  try {
    // Launch reads the guide ahead of the page, so its list has rows from its first frame.
    const launch = s.controller.open('guide', false);
    await s.advance(100);
    launch();
    const hide = s.controller.presentChannelList();
    // The list stays drawn while the route around it closes and opens the guide again.
    for (let visit = 1; visit <= 2; visit++) {
      expect(s.listeners()).toBe(0);
      const close = s.controller.open('guide', false);
      expect(s.listeners()).toBe(1);
      close();
      expect(s.listeners()).toBe(0);
    }
    s.controller.open('guide', false);
    expect(s.listeners()).toBe(1);
    hide();
    expect(s.listeners()).toBe(0);
  } finally { s.dispose(); }
});

test('On now updates the lineup immediately at rest on a first and second visit', async () => {
  const s = fixture('lineup-visible-list');
  const random = spyOn(Math, 'random').mockReturnValue(0.99);
  try {
    s.changed('initial', true);
    for (let visit = 0; visit < 2; visit++) {
      const close = s.controller.open('guide', false);
      const hide = s.controller.presentChannelList();
      await s.advance(100);
      expect(s.order()).toEqual(['1', '2', '3']);
      s.controller.setGuideUpdateViewport(guideClockRows(s.controller.view().guide!), 1, 1);
      s.server.rows = ['1', '2', '3', '4'].map(row);
      s.changed(`added-${visit}`);
      await s.advance(100);
      expect(s.order()).toEqual(['1', '2', '3', '4']);
      s.server.rows = ['1', '2', '3'].map(row);
      s.changed(`removed-${visit}`);
      await s.advance(100);
      expect(s.order()).toEqual(['1', '2', '3']);
      hide();
      close();
    }
  } finally { random.mockRestore(); s.dispose(); }
});

test.each(['on now', 'grid', 'rail', 'TV groups'] as const)('wire lineup revision rereads the active %s lineup', async surface => {
  const scope = `wire-lineup-${surface}`;
  const s = fixture(scope);
  const encoder = new TextEncoder();
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  const stream = followAppearance('https://fixture.example',
    onEvent => readEvents(new Response(new ReadableStream({ start(controller) { wire = controller; } })), onEvent), 0,
    () => {}, () => ({ documents: [], origin: '' }),
    (event, snapshot) => receiveGuideUpdate(scope, event, snapshot));
  const publish = (rev: string) => wire.enqueue(encoder.encode(
    `event: lineup\ndata: ${JSON.stringify({ type: 'lineup', channelsRevision: rev })}\n\n`));
  try {
    if (surface === 'rail') s.controller.open('watch', false);
    else s.controller.open('guide', false);
    if (surface === 'on now') s.controller.presentChannelList();
    publish('initial');
    await s.advance(6000);
    const before = s.server.reads;
    expect(s.order()).toEqual(['1', '2', '3']);
    s.controller.setGuideMotion(nativeGuideMoving({ drive: surface === 'on now' ? null : 'rest' }));
    s.server.rows = [...s.server.rows, { ...row('4'), group: 'New group' }];
    publish('added');
    await s.advance(6000);
    expect(s.server.reads).toBe(before + 1);
    const model = s.controller.view().guide!;
    expect(model.tuneOrder).toEqual(['1', '2', '3', '4']);
    expect(nativeTouchChannelCount(guideClockRows(model).length)).toBe('4 channels');
    expect(model.groups).toContain('New group');
    s.server.rows = s.server.rows.slice(0, -1);
    publish('removed');
    await s.advance(6000);
    expect(s.server.reads).toBe(before + 2);
    expect(s.order()).toEqual(['1', '2', '3']);
    expect(s.controller.view().guide?.groups).not.toContain('New group');
  } finally { wire.close(); await stream; s.dispose(); }
});

test('lineup stream defers inactive changes and replaces the open guide at rest', async () => {
  const s = fixture('lineup-inactive');
  try {
    s.changed('one', true);
    const close = s.controller.open('guide', false);
    await s.advance(100);
    expect(s.order()).toEqual(['1', '2', '3']);
    close();
    const before = s.server.reads;
    s.server.rows = ['0', '1', '3'].map(row);
    s.changed('two');
    await s.advance(6000);
    expect(s.server.reads).toBe(before);
    s.controller.open('guide', false);
    s.controller.setGuideMotion(true);
    await s.advance(6000);
    expect(s.order()).toEqual(['1', '2', '3']);
    s.controller.setGuideMotion(false);
    await s.advance(6000);
    expect(s.server.reads).toBe(before + 1);
    expect(s.order()).toEqual(['0', '1', '3']);
    expect(s.controller.view().load).toBe('ready');
  } finally { s.dispose(); }
});

test('lineup stream collapses changes during a read and zaps from a removed channel', async () => {
  const s = fixture('lineup-coalesce');
  try {
    s.changed('one', true);
    s.controller.open('guide', false);
    s.controller.open('watch');
    s.controller.enterWatch('2');
    await s.advance(100);
    const before = s.server.reads;
    let finish!: () => void;
    s.server.barrier = new Promise<void>(resolve => { finish = resolve; });
    s.server.rows = ['1', '3', '4'].map(row);
    s.changed('two');
    await s.advance(6000);
    expect(s.server.reads).toBe(before + 1);
    s.changed('three');
    s.changed('four');
    await s.advance(6000);
    expect(s.server.reads).toBe(before + 1);
    s.server.rows = ['0', '1', '3', '4'].map(row);
    s.server.barrier = undefined;
    finish();
    await s.advance(6000);
    expect(s.server.reads).toBe(before + 2);
    expect(s.order()).toEqual(['0', '1', '3', '4']);
    expect(s.controller.view().tile.channelId).toBe('2');
    expect(s.watched).toEqual([]);
    s.controller.zapWatch(1, '2');
    expect(s.watched).toEqual(['3']);
  } finally { s.dispose(); }
});

test('lineup stream retries a reconnect revision after backoff with the last guide still visible', async () => {
  const scope = 'lineup-failed';
  const s = fixture(scope);
  try {
    s.changed('one', true);
    s.controller.open('guide', false);
    await s.advance(100);
    const before = s.server.reads;
    s.server.fail = true;
    s.server.rows = ['1', '3'].map(row);
    s.changed('two', true);
    await s.advance(5001);
    expect(s.server.reads).toBe(before + 1);
    expect(s.order()).toEqual(['1', '2', '3']);
    expect(guideUpdatePending(scope)).toBe(true);
    s.server.fail = false;
    s.changed('two', true);
    await s.advance(8000);
    expect(s.server.reads).toBe(before + 2);
    expect(s.order()).toEqual(['1', '3']);
    expect(guideUpdatePending(scope)).toBe(false);
  } finally { s.dispose(); }
});

test('lineup stream an older Ether still refreshes a reopened guide after one minute', async () => {
  const s = fixture('lineup-old-server');
  try {
    const close = s.controller.open('guide', false);
    await s.advance(100);
    const before = s.server.reads;
    close();
    await s.advance(61_000);
    expect(s.server.reads).toBe(before);
    s.server.rows = ['1', '3'].map(row);
    s.controller.open('guide', false);
    await s.advance(4500);
    expect(s.server.reads).toBe(before + 1);
    expect(s.order()).toEqual(['1', '3']);
  } finally { s.dispose(); }
});

test('lineup follow-up reads an unread viewport while an event is still waiting', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.8);
  const s = fixture('lineup-delay-viewport');
  try {
    s.server.rows = Array.from({ length: 80 }, (_, index) => row(String(index + 1)));
    s.changed('one', true);
    s.controller.open('guide', false);
    await s.advance(150);
    expect(s.server.listings.flat()).not.toContain('80');
    const reads = s.server.reads;
    s.changed('two', false, false, true);
    s.controller.setGuideMotion(true);
    s.controller.setGuideChannels(['80']);
    s.controller.setGuideMotion(false);
    await s.advance(150);
    expect(s.server.listings.flat()).toContain('80');
    expect(s.server.reads).toBe(reads);
    s.server.listings.length = 0;
    await s.advance(4000);
    expect(s.server.reads).toBe(reads + 1);
    expect(s.server.listings.flat()).toContain('80');
    expect(s.server.listings.flat()).not.toContain('40');
  } finally { random.mockRestore(); s.dispose(); }
});

test('lineup follow-up refreshes deliberate snapshots immediately and staggers lost-stream snapshots', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.8);
  const s = fixture('lineup-snapshot-delay');
  try {
    s.changed('one', true);
    s.controller.open('guide', false);
    await s.advance(150);
    s.server.listings.length = 0;
    s.changed('one', true, true);
    await s.advance(1);
    expect(s.server.listings.length).toBeGreaterThan(0);

    s.server.listings.length = 0;
    s.changed('one', true);
    await s.advance(3999);
    expect(s.server.listings).toEqual([]);
    await s.advance(1);
    expect(s.server.listings.length).toBeGreaterThan(0);
  } finally { random.mockRestore(); s.dispose(); }
});

test('lineup follow-up uses the one-minute guide rule during a stream outage', async () => {
  const scope = 'lineup-fallback-during-outage';
  const s = fixture(scope);
  try {
    s.changed('one', true);
    const close = s.controller.open('guide', false);
    await s.advance(150);
    const before = s.server.reads;
    close();
    closeGuideUpdateStream(scope);
    await s.advance(61_000);
    s.server.rows = ['1', '3'].map(row);
    s.controller.open('guide', false);
    await s.advance(4001);
    expect(s.server.reads).toBe(before + 1);
    expect(s.order()).toEqual(['1', '3']);
  } finally { s.dispose(); }
});

test('On now can open lineup events without a grid and update the covered watch list', async () => {
  const s = fixture('lineup-on-now');
  try {
    s.changed('one', true);
    s.controller.open('guide', false);
    await s.advance(100);
    expect(s.listeners()).toBe(0);
    s.controller.presentChannelList();
    expect(s.listeners()).toBe(1);

    s.server.rows = [{ ...row('0'), group: 'News', favorite: true }, { ...row('1'), group: 'News' }, row('3')];
    s.changed('two');
    await s.advance(6000);
    const guide = s.controller.view().guide!;
    expect(guide.tuneOrder).toEqual(['0', '1', '3']);
    expect(guide.groups).toEqual(['News']);
    expect(guideClockRows(guide).filter(row => row.group === 'News')).toHaveLength(2);
    expect(guideClockRows(guide).filter(row => row.favorite).map(row => row.id)).toEqual(['0']);

    s.controller.open('watch');
    s.controller.enterWatch('1');
    s.remember('1');
    s.controller.setGuideCovered(true);
    s.server.rows = [row('0'), row('3'), row('4')];
    s.changed('three');
    await s.advance(6000);
    expect(s.controller.guideIsCovered).toBe(true);
    expect(s.order()).toEqual(['0', '3', '4']);
    expect(s.controller.view().tile.channelId).toBe('1');
    expect(s.controller.view().rememberedId).toBe('');
    s.controller.zapWatch(1, '1');
    expect(s.watched).toEqual(['3']);
  } finally { s.dispose(); }
});
