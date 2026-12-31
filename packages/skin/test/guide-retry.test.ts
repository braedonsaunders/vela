import { expect, test } from 'bun:test';
import { guideClockRows, localeContext, setLocale, VelaError } from '@vela/core';
import { LiveController, sameGuideChrome, type LiveOptions } from '../src/widgets/guide/controller';
import { leftFor, liveGuideLeft, rebasedGuideLeft } from '../src/widgets/guide/geometry';
import { guideTailPending } from '../src/widgets/guide/timeline';
import { coversRange } from '../src/widgets/guide/navigation';
import { appleTabletGuideRead } from '../src/widgets/guide/native-data';

const MINUTE = 60000;
const unavailable = (retryAfter: string | null = null) => new VelaError({ class: 'capacity', code: 'service_unavailable', message: 'Unavailable', retry: { allowed: true } }, 503, retryAfter);
let sequence = 0;
function clock(start = Date.parse('2026-11-18T12:00:00Z')) {
  let now = start, id = 0;
  const tasks = new Map<number, { at: number; run(): void }>();
  const timing: NonNullable<LiveOptions['timing']> = {
    now: () => now,
    set: (run, delay) => { tasks.set(++id, { at: now + delay, run }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: timer => { tasks.delete(timer as unknown as number); },
  };
  const settle = () => Bun.sleep(0);
  return { timing, settle, jump(delay: number) { now += delay; }, async advance(delay: number) {
    const until = now + delay;
    while (true) {
      const next = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > until) break;
      now = next[1].at; tasks.delete(next[0]); next[1].run(); await settle();
    }
    now = until; await settle();
  } };
}
function setup(retryAfter: string | null = null) {
  const time = clock();
  let reads = 0, guideReads = 0, failing = true, permanent = false;
  const controller = new LiveController({
    timing: time.timing, scope: `guide-backoff-${++sequence}`, memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => {
        reads++;
        if (failing) throw permanent ? new VelaError({ class: 'policy', code: 'forbidden', message: 'Forbidden', retry: { allowed: false } }, 403) : unavailable(retryAfter);
        return { items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' };
      },
      guide: async q => { guideReads++; return { from: q.from, until: q.until, items: [], continuation: 'exhausted' }; },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  return { controller, time, open: () => controller.open('guide'), reads: () => reads, guideReads: () => guideReads,
    fail: (value: boolean) => { failing = value; }, permanent: () => { permanent = true; } };
}

test('initial failures wait 30s then 60s; clock ticks and manual retry cannot form bursts', async () => {
  const s = setup(); s.open();
  try {
    await s.time.settle(); expect(s.reads()).toBe(1);
    for (let i = 0; i < 20; i++) { s.controller.retry(); s.controller.chooseDay(0); s.controller.setGuideChannels([String(i)]); }
    await s.time.advance(29999); expect(s.reads()).toBe(1);
    await s.time.advance(1); expect(s.reads()).toBe(2);
    await s.time.advance(59999); expect(s.reads()).toBe(2);
    s.fail(false); await s.time.advance(1);
    expect(s.reads()).toBe(3); expect(s.controller.view().load).toBe('ready');
  } finally { s.controller.dispose(); }
});

test('Retry-After blocks minute ticks, focus changes and route reentry until its deadline', async () => {
  const s = setup('600'); let close = s.open();
  try {
    await s.time.settle();
    for (let i = 0; i < 9; i++) {
      s.controller.setGuideRange(i * 60, i * 60 + 180); s.controller.setRetainedChannels([String(i)]);
      close(); close = s.open();
      await s.time.advance(MINUTE);
      expect(s.reads()).toBe(1); expect(s.guideReads()).toBe(0);
    }
    s.fail(false); await s.time.advance(MINUTE);
    expect(s.reads()).toBe(2); expect(s.controller.view().load).toBe('ready');
  } finally { close(); s.controller.dispose(); }
});

test('backgrounding cancels retry wakeups and foregrounding retains the deadline', async () => {
  const s = setup('120'); s.open();
  try {
    await s.time.settle(); s.controller.setVisible(false);
    await s.time.advance(90000); expect(s.reads()).toBe(1);
    s.controller.setVisible(true); await s.time.advance(29999); expect(s.reads()).toBe(1);
    s.fail(false); await s.time.advance(1); expect(s.reads()).toBe(2);
  } finally { s.controller.dispose(); }
});

test('leaving the last surface cancels retry wakeups without forgetting the deadline', async () => {
  const s = setup(); const close = s.open();
  try {
    await s.time.settle(); close(); await s.time.advance(20000); expect(s.reads()).toBe(1);
    s.open(); await s.time.advance(9999); expect(s.reads()).toBe(1);
    s.fail(false); await s.time.advance(1); expect(s.reads()).toBe(2);
  } finally { s.controller.dispose(); }
});

test('failed resume retains the last good guide and only a later resume revalidates again', async () => {
  const s = setup('120'); s.fail(false); s.open();
  try {
    await s.time.settle(); await s.time.advance(5 * MINUTE);
    expect(s.reads()).toBe(1);
    const last = s.controller.view().guide; expect(last).not.toBeNull();
    s.fail(true); s.controller.setVisible(false); s.controller.setVisible(true); await s.time.settle();
    expect(s.reads()).toBe(2); expect(s.controller.view().guide?.channels[0]?.name).toBe(last?.channels[0]?.name);
    expect(s.controller.view().load).toBe('ready');
    await s.time.advance(119999); expect(s.reads()).toBe(2);
    s.fail(false); await s.time.advance(1); expect(s.reads()).toBe(3);
    await s.time.advance(60 * MINUTE); expect(s.reads()).toBe(3);
    s.controller.setVisible(false); s.controller.setVisible(true); await s.time.settle(); expect(s.reads()).toBe(4);
  } finally { s.controller.dispose(); }
});

test('resuming beyond all retained days does not show last week’s guide as ready', async () => {
  const s = setup(); s.fail(false); s.open();
  try {
    await s.time.advance(200);
    expect(s.controller.view().load).toBe('ready');
    s.controller.setVisible(false);
    s.time.jump(7 * 24 * 60 * MINUTE);
    s.permanent(); s.fail(true);
    s.controller.setVisible(true);
    await s.time.settle();
    expect(s.controller.view().guide).toBeNull();
    expect(s.controller.view().load).toBe('failed');
  } finally { s.controller.dispose(); }
});

 test('an idle guide makes zero channel or programme requests over an hour of local ticks', async () => {
  const s = setup(); s.fail(false); s.open();
  try {
    await s.time.advance(200);
    const channels = s.reads(), programmes = s.guideReads();
    await s.time.advance(60 * MINUTE);
    expect(s.reads()).toBe(channels); expect(s.guideReads()).toBe(programmes);
    s.controller.setGuideChannels(['one']); s.controller.setGuideRange(720, 750); s.controller.chooseDay(0);
    await s.time.advance(200);
    expect(s.reads()).toBe(channels); expect(s.guideReads()).toBe(programmes);
  } finally { s.controller.dispose(); }
});

 test('the clock prefetches one missing window when less than an hour remains', async () => {
  const s = setup(); s.fail(false); s.controller.setGuideRange(710, 760); s.open();
  try {
    await s.time.advance(90 * MINUTE);
    const channels = s.reads(), programmes = s.guideReads();
    await s.time.advance(60 * MINUTE);
    expect(s.reads()).toBe(channels); expect(s.guideReads() - programmes).toBe(1);
    await s.time.advance(20 * MINUTE);
    expect(s.guideReads() - programmes).toBe(1);
  } finally { s.controller.dispose(); }
});

test('permanent refusals do not schedule a transient retry', async () => {
  const s = setup(); s.permanent(); s.open();
  try {
    await s.time.settle(); await s.time.advance(59000);
    expect(s.reads()).toBe(1); expect(s.controller.view().load).toBe('failed');
  } finally { s.controller.dispose(); }
});

test('retries an unavailable row when its window expires without rereading ready neighbors', async () => {
  const time = clock();
  const requestIds: string[][] = [];
  let unavailableRow = true;
  const retryAt = time.timing.now() + 5000;
  const controller = new LiveController({
    timing: time.timing, scope: `guide-partial-retry-${++sequence}`,
    memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({
        items: ['one', 'two'].map(id => ({ id, name: id, number: id, kind: 'tv', favorite: false, artwork: [] })),
        continuation: 'exhausted',
      }),
      guide: async () => { throw new Error('Unexpected legacy request'); },
      guideWindow: async request => {
        requestIds.push(request.channelIds);
        return {
          from: request.from, until: request.until, revision: 'window', validUntil: new Date(retryAt).toISOString(),
          channels: request.channelIds.map(channelId => ({
            channelId, state: channelId === 'two' && unavailableRow ? 'unavailable' : 'ready', programmes: [],
          })),
        };
      },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  controller.setGuideChannels(['one', 'two']);
  controller.setGuideRange(720, 760);
  const close = controller.open('guide', false);
  try {
    await time.advance(4999);
    expect(controller.view().guide?.channels).toMatchObject([
      { id: 'one', listingsLoaded: true }, { id: 'two', listingsLoaded: false, listingsUnavailable: true },
    ]);
    expect(requestIds).toEqual([['one', 'two']]);
    unavailableRow = false;
    await time.advance(1);
    expect(requestIds).toEqual([['one', 'two'], ['two']]);
    expect(controller.view().guide?.channels[1]).toMatchObject({ id: 'two', listingsLoaded: true, listingsUnavailable: false });
  } finally { close(); controller.dispose(); }
});

test('a freshly opened guide stays loading through a preparing response and recovers automatically', async () => {
  const time = clock();
  let guideReads = 0;
  const controller = new LiveController({
    timing: time.timing, scope: `guide-preparing-${++sequence}`, memory: { get: () => null, set: () => {} },
    openWatch: () => {},
    source: {
      channels: async () => ({
        items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }],
        continuation: 'exhausted',
      }),
      guide: async q => {
        if (++guideReads === 1) throw new VelaError({
          class: 'source', code: 'preparing', message: 'Finding a source…',
          retry: { allowed: true, afterSeconds: 2, maxAttempts: 40 },
        }, 503, '2');
        return { ...q, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected tune'); },
      stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.settle();
    const initialReads = guideReads;
    expect(initialReads).toBeGreaterThan(0);
    await time.advance(1999);
    expect(guideReads).toBe(initialReads);
    expect(controller.view().load).toBe('loading');
    await time.advance(1);
    expect(guideReads).toBeGreaterThan(initialReads);
    expect(controller.view().load).toBe('ready');
  } finally { close(); controller.dispose(); }
});

test('entering Live TV makes a fresh read after the Home preview could not load listings', async () => {
  const s = setup();
  s.permanent();
  const closeHome = s.controller.open('home');
  try {
    await s.time.settle();
    expect(s.controller.view().load).toBe('failed');
    s.fail(false);
    const closeGuide = s.open();
    try {
      await s.time.settle();
      expect(s.reads()).toBe(2);
      expect(s.controller.view().load).toBe('ready');
    } finally { closeGuide(); }
  } finally { closeHome(); s.controller.dispose(); }
});

test('a bare 503 with Retry-After stays loading on the first guide open for a bounded period', async () => {
  const time = clock();
  let attempts = 0;
  const controller = new LiveController({
    timing: time.timing, scope: `guide-gateway-retry-${++sequence}`,
    memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => {
        attempts++;
        if (attempts <= 4) throw new VelaError({ class: 'transient', code: 'http_error', message: 'Unavailable',
          retry: { allowed: false } }, 503, '5');
        return { items: [], continuation: 'exhausted' };
      },
      guide: async q => ({ ...q, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.settle();
    await time.advance(14999);
    expect(attempts).toBe(3);
    expect(controller.view().load).toBe('loading');
    await time.advance(1);
    expect(attempts).toBe(4);
    expect(controller.view().load).toBe('failed');
    await time.advance(5000);
    expect(attempts).toBe(5);
    expect(controller.view().load).toBe('ready');
  } finally { close(); controller.dispose(); }
});

test('entering Live TV preserves Retry-After from a failed Home read', async () => {
  const s = setup('60');
  const closeHome = s.controller.open('home');
  try {
    await s.time.settle();
    s.fail(false);
    const closeGuide = s.open();
    try {
      await s.time.advance(59999);
      expect(s.reads()).toBe(1);
      await s.time.advance(1);
      expect(s.reads()).toBe(2);
      expect(s.controller.view().load).toBe('ready');
    } finally { closeGuide(); }
  } finally { closeHome(); s.controller.dispose(); }
});

test('Live TV replaces a failing Home read that was still in flight during navigation', async () => {
  const time = clock();
  let reads = 0;
  let rejectHome!: (error: Error) => void;
  const homeRead = new Promise<never>((_, reject) => { rejectHome = reject; });
  const controller = new LiveController({
    timing: time.timing, scope: `guide-home-handoff-${++sequence}`, memory: { get: () => null, set: () => {} },
    openWatch: () => {},
    source: {
      channels: async () => ++reads === 1 ? homeRead : { items: [], continuation: 'exhausted' },
      guide: async q => ({ ...q, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); },
      stop: async () => {},
    },
  });
  const closeHome = controller.open('home');
  const closeGuide = controller.open('guide');
  try {
    expect(reads).toBe(1);
    rejectHome(new VelaError({ class: 'policy', code: 'forbidden', message: 'Forbidden', retry: { allowed: false } }, 403));
    await time.settle();
    expect(reads).toBe(2);
    expect(controller.view().load).toBe('ready');
  } finally { closeGuide(); closeHome(); controller.dispose(); }
});

test('a guide-only listing answer arriving after return to Home is not published', async () => {
  const time = clock();
  const channels = Array.from({ length: 60 }, (_, index) => ({
    id: String(index), name: String(index), number: String(index + 1), kind: 'tv' as const, favorite: false, artwork: [],
  }));
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let started = false;
  const controller = new LiveController({
    timing: time.timing, scope: `obsolete-guide-surface-${++sequence}`, memory: { get: () => null, set: () => {} },
    openWatch: () => {},
    source: {
      channels: async () => ({ items: channels, continuation: 'exhausted' }),
      guide: async q => {
        if (!q.channelIds?.includes('59')) return { ...q, items: [], continuation: 'exhausted' };
        started = true;
        await held;
        return { ...q, items: [{ id: q.from, channelId: '59', name: 'Far guide listing', summary: '',
          start: q.from, end: q.until, artwork: [] }], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const closeHome = controller.open('home', false);
  try {
    await time.advance(200);
    expect(controller.view().load).toBe('ready');
    const closeGuide = controller.open('guide', false);
    controller.setGuideChannels(['59']);
    await time.advance(200);
    expect(started).toBe(true);
    closeGuide();
    release();
    await time.advance(200);
    expect(guideClockRows(controller.view().guide!).find(row => row.id === '59')?.programmes).toEqual([]);
  } finally { closeHome(); controller.dispose(); }
});

test('native guide chrome can retain its view across listing-only deliveries', async () => {
  const s = setup();
  s.fail(false);
  const close = s.open();
  try {
    await s.time.advance(100);
    const ready = s.controller.view();
    const guide = ready.guide!;
    expect(guide).not.toBeNull();
    expect(sameGuideChrome(ready, { ...ready, guide: { ...guide, channels: [...guideClockRows(guide)] },
      tile: { ...ready.tile } })).toBe(true);
    expect(sameGuideChrome(ready, { ...ready, clock: 'next minute',
      guide: { ...guide, nowMinute: guide.nowMinute + 1, days: guide.days.map(day => ({ ...day })) } }, true)).toBe(true);
    expect(sameGuideChrome(ready, { ...ready,
      guide: { ...guide, days: guide.days.map(day => ({ ...day, label: 'new label' })) } }, true)).toBe(false);
    expect(sameGuideChrome(ready, { ...ready, guide: { ...guide, minutes: guide.minutes + 30 } })).toBe(false);
    expect(sameGuideChrome(ready, { ...ready, tile: { ...ready.tile, fullscreen: true } })).toBe(false);
    expect(sameGuideChrome(ready, { ...ready, tile: { ...ready.tile, fullscreen: true } }, true, false)).toBe(true);
    const playbackReturn = { ...ready, tunedId: 'watched', rememberedId: 'watched' };
    expect(sameGuideChrome(ready, playbackReturn, true, false)).toBe(true);
    expect(sameGuideChrome(ready, { ...playbackReturn, zapping: '42' }, true, false)).toBe(false);
    expect(sameGuideChrome({ ...ready, zapping: '42' }, { ...playbackReturn, zapping: '42' }, true, false)).toBe(false);
    expect(sameGuideChrome(ready, playbackReturn, true)).toBe(false);
    expect(sameGuideChrome(ready, { ...ready, guide: { ...guide, tuneOrder: [...guide.tuneOrder] } })).toBe(false);
  } finally { close(); s.controller.dispose(); }
});

test('a failure from an obsolete viewport still gates the next viewport request', async () => {
  const time = clock(); let reads = 0, reject!: (error: unknown) => void;
  const pending = new Promise<never>((_, fail) => { reject = fail; });
  const controller = new LiveController({
    timing: time.timing, scope: `obsolete-viewport-${++sequence}`, memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => { if (++reads === 1) return pending; return { items: [], continuation: 'exhausted' }; },
      guide: async q => ({ ...q, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  controller.open('guide');
  try {
    controller.setGuideChannels(['new-viewport']);
    reject(unavailable()); await time.settle();
    await time.advance(29999); expect(reads).toBe(1);
    await time.advance(1); expect(reads).toBe(2); expect(controller.view().load).toBe('ready');
  } finally { controller.dispose(); }
});

test.each([30, 92])('reopening at %i minutes past midnight keeps the queued previous day', async minute => {
  const midnight = new Date(2026, 11, 4).getTime();
  const time = clock(midnight + minute * MINUTE);
  const controller = new LiveController({
    timing: time.timing, scope: `midnight-preview-${++sequence}`, memory: { get: () => null, set: () => {} },
    openWatch: () => {}, openCatchUp: () => {}, catchUp: { archive: true, maxDays: 3, timeshift: false },
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async q => ({ ...q, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.advance(200);
    expect(controller.view().guide?.dayStarts).toEqual({ 0: 0 });
    controller.setGuideRange(-120, 300);
    // Launch finishes before the coalesced range request starts.
    close();
    controller.open('guide', true);
    await time.settle();
    expect(controller.view().guide?.dayStarts).toEqual({ [-1]: 0, 0: 1440 });
    expect(controller.view().guide?.nowMinute).toBe(1440 + (time.timing.now() - midnight) / MINUTE);
  } finally { controller.dispose(); }
});

test('an initial request spanning midnight loads today before publishing programme focus', async () => {
  const time = clock(Date.parse('2026-11-18T23:59:30Z'));
  let release!: () => void, reads = 0;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const controller = new LiveController({
    timing: time.timing, scope: `midnight-open-${++sequence}`, memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => { reads++; await pending; return { items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }; },
      guide: async q => ({ ...q, items: [{ id: q.from, channelId: 'one', name: 'Programme', summary: '', start: q.from, end: q.until, artwork: [] }], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  controller.open('guide');
  try {
    await time.advance(31000); expect(controller.view().guide).toBeNull();
    release(); await time.settle(); await time.advance(250);
    expect(controller.view().load).toBe('ready');
    expect(controller.view().guide?.day).toBe(0);
    const guide = controller.view().guide!;
    expect(guide.startsAt! + guide.dayStarts![0]! * MINUTE).toBe(Date.parse('2026-11-19T00:00:00Z'));
    expect(guide.nowMinute).toBeGreaterThanOrEqual(guide.dayStarts![0]!);
    expect(guide.channels[0]?.nowId).toContain('2026-11-19');
    expect(reads).toBe(1);
  } finally { controller.dispose(); }
});


test('continuous viewport changes fetch at the first deadline, not after scrolling settles', async () => {
  const time = clock(); let reads = 0;
  const source = {
    channels: async () => ({ items: Array.from({ length: 140 }, (_, i) => ({ id: String(i), name: String(i), number: String(i), kind: 'tv' as const, artwork: [], favorite: false })), continuation: 'exhausted' as const }),
    guide: async (q: import('@vela/protocol/types').GuideQuery) => { reads++; return { from: q.from, until: q.until, items: [], continuation: 'exhausted' as const }; },
    tune: async () => { throw new Error('No preview'); }, stop: async () => {},
  };
  const controller = new LiveController({ source, timing: time.timing, scope: 'viewport-coalesce', memory: { get: () => null, set: () => {} }, openWatch: () => {} });
  const close = controller.open('guide');
  try {
    await time.settle(); const initial = reads;
    controller.setGuideChannels(['110']);
    await time.advance(50);
    controller.setGuideChannels(['111']);
    await time.advance(49); expect(reads).toBe(initial);
    await time.advance(1); expect(reads).toBeGreaterThan(initial);
  } finally { close(); controller.dispose(); }
});

test('held time navigation publishes nearby listings before requesting the distant lookahead', async () => {
  const time = clock();
  let farStart = Infinity;
  let farCalls = 0;
  let releaseFar!: () => void;
  const farRead = new Promise<void>(resolve => { releaseFar = resolve; });
  const source: LiveOptions['source'] = {
    channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
    guide: async query => {
      if (Date.parse(query.from) >= farStart) {
        farCalls++;
        await farRead;
      }
      return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
    },
    tune: async () => { throw new Error('Unexpected preview'); },
    stop: async () => {},
  };
  const controller = new LiveController({ source, timing: time.timing, scope: 'held-time-priority', memory: { get: () => null, set: () => {} }, openWatch: () => {} });
  controller.setGuideRange(660, 750);
  const close = controller.open('guide');
  try {
    await time.advance(200);
    const initial = controller.view().guide!;
    expect(coversRange(initial.loadedRanges!, 920, 1030)).toBe(false);
    farStart = initial.startsAt! + 1080 * MINUTE;
    controller.setGuideRange(720, 1450, { from: 720, to: 1080 });
    await time.advance(100);
    expect(farCalls).toBe(0);
    expect(coversRange(controller.view().guide!.loadedRanges!, 920, 1030)).toBe(true);
    expect(coversRange(controller.view().guide!.loadedRanges!, 1080, 1200)).toBe(false);

    // Requesting the same coverage again while a key waits keeps the far read.
    controller.setGuideRange(720, 1450, { from: 720, to: 1080 });
    await time.advance(100);
    expect(farCalls).toBeGreaterThan(0);
    expect(coversRange(controller.view().guide!.loadedRanges!, 920, 1030)).toBe(true);
    releaseFar();
    await time.settle();
    expect(coversRange(controller.view().guide!.loadedRanges!, 1080, 1200)).toBe(true);
  } finally {
    releaseFar();
    close();
    controller.dispose();
  }
});

test('a standing iPad guide publishes the visible columns before reading one future bucket', async () => {
  const time = clock();
  const read = appleTabletGuideRead({ from: 540, to: 660 }, 1440);
  const requested: { from: number; to: number }[] = [];
  const controller = new LiveController({
    timing: time.timing, scope: 'ipad-guide-lookahead', memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guideWindowCapacity: () => ({ maxChannels: 128, maxWindowMinutes: 180 }),
      guide: async query => {
        requested.push({ from: Date.parse(query.from), to: Date.parse(query.until) });
        return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected preview'); },
      stop: async () => {},
    },
  });
  controller.setGuideRange(540, 660);
  const close = controller.open('guide');
  try {
    await time.advance(200);
    const origin = controller.view().guide!.startsAt!;
    const edge = origin + read.near.to * MINUTE;
    controller.setGuideRange(read.from, read.to, read.near);
    await time.advance(100);
    expect(coversRange(controller.view().guide!.loadedRanges!, 540, 660)).toBe(true);
    expect(requested.filter(query => query.from >= edge)).toEqual([]);
    await time.advance(200);
    expect(requested.filter(query => query.from >= edge)).toEqual([{ from: edge, to: edge + 180 * MINUTE }]);
    expect(coversRange(controller.view().guide!.loadedRanges!, 900, 1080)).toBe(true);
  } finally { close(); controller.dispose(); }
});

test('native guide can reach a future day before its listings and reads only its viewport', async () => {
  const time = clock();
  const channels = Array.from({ length: 20_000 }, (_, i) => ({
    id: `horizon-${i}`, name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
  }));
  const calls: { from: number; ids: string[] }[] = [];
  const controller = new LiveController({
    nativeGuideTime: true,
    timing: time.timing, scope: 'native-guide-calendar-runway', memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: channels, continuation: 'exhausted' }),
      guide: async query => {
        calls.push({ from: Date.parse(query.from), ids: [...query.channelIds ?? []] });
        return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected preview'); },
      stop: async () => {},
    },
  });
  const close = controller.open('guide');
  try {
    await time.advance(300);
    // 20,000 rows are projected in slices of real time, so a slow machine needs more turns and later timers.
    for (let turn = 0; turn < 500 && !controller.view().guide; turn++) await time.advance(20);
    const model = controller.view().guide!;
    const end = model.minutes;
    const lastDay = model.dayStarts![6]!;
    expect(lastDay).toBeGreaterThan(1440);
    expect(coversRange(model.loadedRanges!, lastDay, end)).toBe(false);
    expect(model.ticks.some(tick => tick.minute === lastDay)).toBe(true);

    const before = calls.length;
    const from = end - 180;
    controller.setGuideViewport(guideClockRows(model), 10_000, 8, 'right');
    controller.setGuideRange(from, end);
    await time.advance(450);
    const later = controller.view().guide!;
    expect(later.startsAt).toBe(model.startsAt);
    expect(later.minutes).toBe(end);
    expect(coversRange(later.loadedRanges!, from, end)).toBe(true);
    const newReads = calls.slice(before);
    const finalStart = model.startsAt! + from * MINUTE;
    expect(newReads.some(call => call.from === finalStart && call.ids.includes('horizon-10000'))).toBe(true);
    expect(newReads.every(call => call.ids.length > 0 && call.ids.length < 64)).toBe(true);
    expect(newReads.every(call => call.from < model.startsAt! + 1440 * MINUTE || call.from >= finalStart)).toBe(true);
  } finally { close(); controller.dispose(); }
});

test('a cold native fling reads the landing rows before its passing viewport and rest runway', async () => {
  const time = clock();
  const channels = Array.from({ length: 20_000 }, (_, i) => ({
    id: `landing-${i}`, name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
  }));
  const requested: string[][] = [];
  const controller = new LiveController({
    nativeGuideTime: true,
    timing: time.timing, scope: 'landing-first-20000', memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: channels, continuation: 'exhausted' }),
      guide: async query => {
        requested.push([...query.channelIds ?? []]);
        return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected preview'); },
      stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await waitForGuidePublication(time, () => controller.view().guide?.channels.length === 20_000);
    const rows = guideClockRows(controller.view().guide!);
    requested.length = 0;
    controller.setGuideViewport(rows, 100, 6, 'down');
    controller.prioritizeTouchGuideLanding(rows, 210, 216);
    controller.setGuideViewport(rows, 210, 6, 'rest');
    await waitForGuidePublication(time, () => requested.some(ids => ids.includes(rows[250]!.id)));
    expect(requested[0]).toEqual(rows.slice(210, 216).map(row => row.id));
    expect(requested.some(ids => ids.includes(rows[250]!.id))).toBe(true);
  } finally { close(); controller.dispose(); }
});

test('a native guide reads the new time for known rows while the channel lineup is still paging', async () => {
  const time = clock();
  const early = Array.from({ length: 100 }, (_, i) => ({
    id: `partial-${i}`, name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
  }));
  let release!: () => void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  const controller = new LiveController({
    nativeGuideTime: true,
    timing: time.timing, scope: 'native-guide-partial-lineup-travel', memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async cursor => {
        if (!cursor) return { items: early, continuation: 'more', nextCursor: 'tail' };
        await tail;
        return { items: [{ ...early[0]!, id: 'last', number: '20000' }], continuation: 'exhausted' };
      },
      guide: async query => ({ from: query.from, until: query.until, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected preview'); },
      stop: async () => {},
    },
  });
  const close = controller.open('guide');
  try {
    await time.advance(300);
    const opening = controller.view().guide!;
    expect(opening.partialLineup).toBe(true);
    expect(coversRange(opening.loadedRanges!, 1260, 1440)).toBe(false);
    controller.setGuideViewport(guideClockRows(opening), 20, 6, 'right');
    controller.setGuideRange(1260, 1440);
    await time.advance(400);
    const moved = controller.view().guide!;
    expect(moved.partialLineup).toBe(true);
    expect(coversRange(moved.loadedRanges!, 1260, 1440)).toBe(true);
    release();
    await waitForGuidePublication(time, () => controller.view().guide?.partialLineup !== true);
    expect(controller.view().guide?.channels.at(-1)?.id).toBe('last');
  } finally { release(); close(); controller.dispose(); }
});

test.each([1_500, 10_000, 20_000])('settled touch fills nearby rows at the new time with %i channels', async count => {
  const time = clock();
  const channels = Array.from({ length: count }, (_, i) => ({
    id: `row-${i}`, name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
  }));
  const reads: { from: number; to: number; ids: string[] }[] = [];
  let maxChannels = 24;
  const controller = new LiveController({
    timing: time.timing, scope: `touch-rows-${count}`, memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: channels, continuation: 'exhausted' }),
      guideWindowCapacity: () => ({ maxChannels, maxWindowMinutes: 180 }),
      guide: async query => {
        reads.push({ from: Date.parse(query.from), to: Date.parse(query.until), ids: [...query.channelIds ?? []] });
        return { from: query.from, until: query.until, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected preview'); },
      stop: async () => {},
    },
  });
  const close = controller.open('guide');
  try {
    await time.advance(200);
    await waitForGuidePublication(time, () => controller.view().guide?.channels.length === count);
    const rows = guideClockRows(controller.view().guide!);
    expect(rows).toHaveLength(count);
    controller.setGuideRange(540, 660);
    controller.setGuideViewport(rows, 0, 6, 'right');
    await time.advance(400);
    const visibleStart = controller.view().guide!.startsAt! + 540 * MINUTE;
    expect(controller.setSettledTouchGuideViewport(rows, 0, 6)).toBe(false);
    await time.advance(200);
    expect(reads.some(read => read.ids.includes('row-40'))).toBe(false);

    maxChannels = 128;
    expect(controller.setSettledTouchGuideViewport(rows, 0, 6)).toBe(true);
    await time.advance(400);
    await waitForGuidePublication(time, () => reads.some(read => read.from <= visibleStart && read.to > visibleStart && read.ids.includes('row-40')));
    expect(reads.some(read => read.ids.includes('row-79'))).toBe(false);
  } finally { close(); controller.dispose(); }
});

for (const away of ['behind a channel', 'on another page'] as const) {
  test(`the whole lineup reaches a guide that was ${away} when it arrived`, async () => {
    const time = clock();
    const channels = Array.from({ length: 100 }, (_, i) => ({
      id: String(i), name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
    }));
    let finish!: () => void;
    const remaining = new Promise<void>(resolve => { finish = resolve; });
    const controller = new LiveController({
      nativeTvGuide: true, timing: time.timing, scope: `native-tv-away-${++sequence}`,
      memory: { get: () => null, set: () => {} }, openWatch: () => {},
      source: {
        channels: async () => { throw new Error('Expected bulk lineup'); },
        guideLineup: async first => {
          first?.(channels.slice(0, 40));
          await remaining;
          return channels;
        },
        guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
        tune: async () => { throw new Error('Unexpected preview'); }, stop: async () => {},
      },
    });
    let close = controller.open('guide', false);
    const leaveApp = controller.open('home', false);
    try {
      // The opening rows are drawn and nothing is being read any more except the rest of the lineup.
      await time.advance(3000);
      expect(controller.view().guide!.partialLineup).toBe(true);
      if (away === 'behind a channel') controller.setGuideCovered(true);
      else close();
      await time.advance(1000);
      finish();
      await time.settle();
      await time.advance(1000);
      if (away === 'behind a channel') controller.setGuideCovered(false);
      else close = controller.open('guide', false);
      await waitForGuidePublication(time, () => controller.view().guide?.channels.length === 100);
      expect(controller.view().guide!.partialLineup).toBeFalsy();
    } finally { finish(); close(); leaveApp(); controller.dispose(); }
  });
}

test('Android TV can load Right runway while the opening lineup still has pages outstanding', async () => {
  const time = clock();
  const channels = Array.from({ length: 100 }, (_, i) => ({
    id: String(i), name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
  }));
  let finish!: () => void;
  const remaining = new Promise<void>(resolve => { finish = resolve; });
  const controller = new LiveController({
    nativeTvGuide: true, timing: time.timing, scope: 'native-tv-pending-lineup',
    memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => { throw new Error('Expected bulk lineup'); },
      guideLineup: async first => {
        first?.(channels.slice(0, 40));
        await remaining;
        return channels;
      },
      guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected preview'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.advance(200);
    const initial = controller.view().guide!;
    expect(initial.partialLineup).toBe(true);
    expect(coversRange(initial.loadedRanges!, 1080, 1260)).toBe(false);
    const runway = controller.tvGuideRunways().at(-1)!;
    expect(runway.channels).toHaveLength(9);
    expect(coversRange(runway.loadedRanges!, 1080, 1260)).toBe(true);
    finish();
    await time.settle();
    await time.advance(500);
    expect(controller.view().guide!.channels).toHaveLength(100);
  } finally { finish(); close(); controller.dispose(); }
});

function listingsHarness(at: string, count: number, delay: (from: string) => number, emptyAfter = Infinity, lineupPage = count) {
  const time = clock(Date.parse(at));
  const channels = Array.from({ length: count }, (_, i) => ({
    id: String(i), name: `Channel ${i}`, number: String(i + 1), kind: 'tv' as const, artwork: [], favorite: false,
  }));
  const calls: { from: string; until: string; ids: string[] }[] = [];
  let active = 0, peak = 0, landed = 0, lineupReads = 0;
  const controller = new LiveController({
    timing: time.timing, scope: `guide-behaviour-${++sequence}`, memory: { get: () => null, set: () => {} },
    openWatch: () => {}, openCatchUp: () => {}, catchUp: { archive: true, maxDays: 3, timeshift: false },
    source: {
      channels: async cursor => {
        lineupReads++;
        const from = Number(cursor ?? 0);
        const to = from + lineupPage;
        return { items: channels.slice(from, to), ...(to < count
          ? { continuation: 'more', nextCursor: String(to) } as const
          : { continuation: 'exhausted' } as const) };
      },
      guide: async () => { throw new Error('Unexpected legacy request'); },
      guideWindow: async ({ from, until, channelIds }) => {
        calls.push({ from, until, ids: channelIds });
        peak = Math.max(peak, ++active);
        const wait = delay(from);
        if (wait) await new Promise<void>(resolve => time.timing.set(resolve, wait));
        active--;
        landed++;
        return { from, until, revision: 'window', validUntil: new Date(time.timing.now() + MINUTE).toISOString(),
          channels: channelIds.map(channelId => ({ channelId, state: 'ready', programmes: Date.parse(from) >= emptyAfter ? [] : [
            { id: `${channelId}:${from}`, name: 'Listing', summary: '', channelId, start: from, end: until, artwork: [] },
          ] })),
        };
      },
      tune: async () => { throw new Error('Unexpected preview'); }, stop: async () => {},
    },
  });
  return { controller, time, calls, peak: () => peak, landed: () => landed, lineupReads: () => lineupReads,
    rows: () => guideClockRows(controller.view().guide!) };
}

async function waitForGuidePublication(time: ReturnType<typeof clock>, ready: () => boolean) {
  // Large lineups yield to the real event loop during projection. The fake
  // clock also needs to run any scheduled listing reads before a view can land.
  for (let turn = 0; turn < 64 && !ready(); turn++) {
    await Bun.sleep(1);
    await time.advance(25);
  }
  expect(ready()).toBe(true);
}

test('a covered guide keeps the published lineup and skips minute projection and listing reads', async () => {
  const s = listingsHarness('2026-12-28T10:26:25Z', 100, () => 0, Infinity, 100);
  const { controller, time } = s;
  const close = controller.open('guide', false);
  try {
    await waitForGuidePublication(time, () => controller.view().load === 'ready');
    await time.advance(1000);
    const before = controller.view().guide!;
    const reads = s.calls.length;
    const lineup = s.lineupReads();
    controller.setGuideCovered(true);
    await time.advance(2 * MINUTE);
    expect(controller.view().guide).toBe(before);
    expect(s.calls).toHaveLength(reads);
    controller.setGuideCovered(false);
    expect(guideClockRows(controller.view().guide!)).toBe(guideClockRows(before));
    expect(s.lineupReads()).toBe(lineup);
  } finally {
    close();
    controller.dispose();
  }
});

test('the retained guide stays paused until the native reveal acknowledges', async () => {
  const s = listingsHarness('2026-12-28T10:26:25Z', 100, () => 0, Infinity, 100);
  const { controller, time } = s;
  const close = controller.open('guide', false);
  const visibility: boolean[] = [];
  const unsubscribe = controller.subscribeGuideVisibility(visible => visibility.push(visible));
  const coverageDuringWatch: boolean[] = [];
  const stopReading = controller.subscribe(() => coverageDuringWatch.push(controller.guideIsCovered));
  try {
    await waitForGuidePublication(time, () => controller.view().load === 'ready');
    const before = controller.view().guide!;
    const reads = s.calls.length;
    const lineup = s.lineupReads();
    coverageDuringWatch.length = 0;
    controller.watch('1', true);
    expect(coverageDuringWatch.length).toBeGreaterThan(0);
    expect(coverageDuringWatch.every(Boolean)).toBe(true);
    controller.revealGuide();
    controller.revealGuide();
    await time.advance(2 * MINUTE);
    expect(controller.guideIsCovered).toBe(true);
    expect(controller.view().guide).toBe(before);
    expect(s.calls).toHaveLength(reads);
    expect(visibility).toEqual([true, false, true]);
    controller.setGuideCovered(true);
    controller.guideRevealed();
    expect(controller.guideIsCovered).toBe(true);
    controller.revealGuide();
    controller.guideRevealed();
    expect(controller.guideIsCovered).toBe(false);
    expect(guideClockRows(controller.view().guide!)).toBe(guideClockRows(before));
    expect(s.lineupReads()).toBe(lineup);
    expect(visibility).toEqual([true, false, true, false, true]);
  } finally {
    stopReading();
    unsubscribe();
    close();
    controller.dispose();
  }
});

test('returning to the guide from Home does not restart pagination before the native landing viewport arrives', async () => {
  const s = listingsHarness('2026-12-28T10:26:25Z', 15000, () => 0, Infinity, 100);
  const { controller, time } = s;
  let close = controller.open('guide', false);
  try {
    await time.advance(1000);
    await waitForGuidePublication(time, () => controller.view().guide?.channels.length === 15000);
    controller.setGuideViewport(s.rows(), 0, 56);
    controller.setGuideRange(0, 720);
    await time.advance(500);
    controller.setGuideViewport(s.rows(), 72, 88);
    await time.advance(500);
    expect(s.rows()[101]?.programmes.length).toBeGreaterThan(0);
    const pages = s.lineupReads();
    expect(pages).toBe(150);

    close();
    // This Home had no live surface, so the guide restarts the local clock on re-entry.
    await time.advance(45000);
    close = controller.open('guide', false);
    await time.advance(100);
    await waitForGuidePublication(time, () => controller.view().guide !== null);
    controller.setGuideViewport(s.rows(), 0, 56);
    controller.setGuideRange(0, 720);
    await time.advance(500);
    expect(s.lineupReads()).toBe(pages);
    expect(s.rows().slice(0, 4).every(row => row.programmes.length > 0)).toBe(true);
  } finally { close(); controller.dispose(); }
});

test('reopening from Home prepares listings for the reported landing viewport', async () => {
  const s = listingsHarness('2026-11-18T12:00:00Z', 15000, () => 30);
  s.controller.setGuideRange(540, 900);
  let close = s.controller.open('guide', false);
  try {
    await s.time.advance(2000);
    await waitForGuidePublication(s.time, () => s.controller.view().guide !== null);
    s.controller.setGuideViewport(s.rows(), 0, 4);
    s.controller.setGuideRange(540, 900);
    await s.time.advance(1000);

    s.controller.setGuideViewport(s.rows(), 40, 8, 'right');
    s.controller.setGuideRange(900, 1260);
    await s.time.advance(1000);
    const home = s.controller.open('home', false);
    close();
    await s.time.advance(500);

    s.controller.setGuideViewport(s.rows(), 200, 4);
    s.controller.setGuideRange(540, 900);
    await s.time.advance(1000);
    close = s.controller.open('guide', false);
    home();
    await s.time.advance(1000);
    expect(s.rows().slice(200, 204).every(row => row.programmes.some(p => p.at <= 720 && 720 < p.at + p.span))).toBe(true);
  } finally { close(); s.controller.dispose(); }
});

test.each([
  ['18:47', 1127, 1080, false, false],
  ['22:49', 1369, 1320, true, false],
  ['23:55', 1435, 1380, true, true],
  ['00:10', 10, 1410, false, false],
  ['00:23', 23, 1410, false, false],
] as const)('opening at %s has the live geometry on the first page', async (wall, minute, left, nextDay, empty) => {
  const midnight = Date.parse('2026-11-19T00:00:00Z');
  const s = listingsHarness(`2026-11-18T${wall}:00Z`, 1, from => Date.parse(from) >= midnight ? 1500 : 0, empty ? midnight : Infinity);
  const close = s.controller.open('guide', false);
  try {
    await s.time.advance(0);
    const first = s.controller.view().guide!;
    const preceding = minute < 30;
    const now = minute + (preceding ? 1440 : 0);
    expect(first.nowMinute).toBe(now);
    expect(first.dayStarts).toEqual(nextDay ? { 0: 0, 1: 1440 } : preceding ? { [-1]: 0, 0: 1440 } : { 0: 0 });
    expect(first.minutes).toBe(nextDay || preceding ? 2880 : 1440);
    expect(rebasedGuideLeft(liveGuideLeft(first.nowMinute), 0, 180, first.minutes)).toBe(left);
    expect(leftFor(first.nowMinute, 90, first.minutes)).toBe(Math.max(0, now - 30));
    expect(s.calls.some(call => Date.parse(call.from) >= midnight)).toBe(nextDay);
    if (nextDay) {
      expect(guideTailPending(first, left, left + 180)).toBe(true);
      expect(s.rows()[0]!.programmes.every(programme => programme.at < 1440)).toBe(true);
    }
    await s.time.advance(1600);
    const loaded = s.controller.view().guide!;
    expect(loaded.startsAt).toBe(first.startsAt);
    expect(loaded.minutes).toBe(first.minutes);
    expect(loaded.nowMinute).toBe(first.nowMinute);
    if (nextDay) {
      expect(guideTailPending(loaded, left, left + 180)).toBe(false);
      expect(s.rows()[0]!.programmes.some(programme => programme.at === 1440)).toBe(!empty);
      s.controller.chooseDay(1);
      expect(s.controller.view().guide!.day).toBe(1);
      s.controller.chooseDay(0);
      expect(s.controller.view().guide!.nowMinute).toBe(minute);
    }
  } finally { close(); s.controller.dispose(); }
});

test.each([
  ['2026-03-09T03:55:00Z', '2026-03-09T04:00:00Z', 1380, 1440],
  ['2026-11-02T04:55:00Z', '2026-11-02T05:00:00Z', 1500, 1440],
  ['2026-03-08T04:55:00Z', '2026-03-08T05:00:00Z', 1440, 1380],
  ['2026-11-01T03:55:00Z', '2026-11-01T04:00:00Z', 1440, 1500],
] as const)('an opening at %s uses the real lengths of both DST days', async (at, midnight, today, tomorrow) => {
  const previous = localeContext();
  setLocale(JSON.stringify({ ...previous, timeZone: 'America/New_York' }));
  const s = listingsHarness(at, 1, from => from >= midnight ? 1500 : 0);
  const close = s.controller.open('guide', false);
  try {
    await s.time.advance(0);
    const first = s.controller.view().guide!;
    expect(first.nowMinute).toBe(today - 5);
    expect(first.dayStarts?.[1]).toBe(today);
    expect(first.minutes).toBe(today + tomorrow);
    expect(first.ticks.find(tick => tick.minute === today)?.id).toBe(String(Date.parse(midnight)));
    expect(rebasedGuideLeft(liveGuideLeft(first.nowMinute), 0, 180, first.minutes)).toBe(today - 60);
    await s.time.advance(1600);
    expect(s.controller.view().guide!.minutes).toBe(first.minutes);
    expect(s.rows()[0]!.programmes.some(programme => programme.at === today)).toBe(true);
  } finally { close(); s.controller.dispose(); setLocale(JSON.stringify(previous)); }
});

test.each([[300, 31], [1500, 12]])('held Down at 18 rows/s over 320 rows with a %i ms source', async (latency, requests) => {
  const s = listingsHarness('2026-11-18T12:00:00Z', 20_000, () => latency);
  const visible = 8;
  s.controller.setGuideRange(720, 750);
  const close = s.controller.open('guide', false);
  try {
    await waitForGuidePublication(s.time, () => s.controller.view().guide?.channels.length === 20_000);
    await s.time.advance(2 * latency + 200);
    const before = s.calls.length;
    const landed = s.landed();
    const missing: number[] = [];
    const interval = 1000 / 18;
    s.controller.setGuideViewport(s.rows(), 0, visible);
    let reported = { start: 0, end: visible };
    for (let first = 1; first <= 320; first++) {
      await s.time.advance(interval);
      const rows = s.rows();
      const entering = first + visible - 1;
      if (!rows[entering]?.programmes.length) missing.push(entering);
      // Fire TV reports four-row buckets while the painted viewport moves a row at a time.
      const start = Math.floor(first / 4) * 4;
      const end = Math.ceil((first + visible) / 4) * 4;
      if (start !== reported.start || end !== reported.end) {
        s.controller.setGuideViewport(rows, start, end - start);
        reported = { start, end };
      }
    }
    expect(s.landed() - landed).toBeGreaterThanOrEqual(8);
    expect(missing).toEqual([]);
    await s.time.advance(2 * latency + 400);
    expect(s.calls.length - before).toBe(requests);
    expect(s.peak()).toBeLessThanOrEqual(2);
    const requested = s.calls.flatMap(({ from, until, ids }) => ids.map(id => `${from}/${until}/${id}`));
    expect(new Set(requested).size).toBe(requested.length);
    const resting = s.calls.length;
    await s.time.advance(3000);
    expect(s.calls).toHaveLength(resting);
  } finally { close(); s.controller.dispose(); }
});

test('returning to Live from the archive reserves tomorrow before the new window can land', async () => {
  const midnight = Date.parse('2026-11-19T00:00:00Z');
  const s = listingsHarness('2026-11-18T18:47:00Z', 1, from => Date.parse(from) >= midnight ? 1500 : 0);
  const close = s.controller.open('guide', false);
  try {
    await s.time.advance(0);
    s.controller.chooseDay(-1);
    await s.time.advance(0);
    expect(s.controller.view().guide?.day).toBe(-1);
    await s.time.advance(242 * MINUTE);
    expect(s.calls.every(call => Date.parse(call.from) < midnight)).toBe(true);
    s.controller.chooseDay(0);
    const live = s.controller.view().guide!;
    expect(live.dayStarts).toEqual({ [-1]: 0, 0: 1440, 1: 2880 });
    const left = liveGuideLeft(live.nowMinute);
    expect(rebasedGuideLeft(left, 0, 180, live.minutes)).toBe(1440 + 1320);
    expect(guideTailPending(live, left, left + 180)).toBe(true);
    await s.time.advance(1600);
    expect(s.controller.view().guide?.minutes).toBe(live.minutes);
    expect(guideTailPending(s.controller.view().guide!, left, left + 180)).toBe(false);
  } finally { close(); s.controller.dispose(); }
});

test('a completed read from the previous filter cannot publish, and the latest window fills next', async () => {
  const s = listingsHarness('2026-11-18T12:00:00Z', 180, () => 300);
  s.controller.setGuideRange(720, 750);
  const close = s.controller.open('guide', false);
  try {
    await s.time.advance(800);
    s.controller.setGuideChannels(['100']);
    await s.time.advance(100);
    expect(s.calls.at(-1)?.ids).toEqual(['100']);
    const old = s.controller.view().guide;
    s.controller.setGuideView({ filter: 'favourites' });
    s.controller.setGuideChannels(['150']);
    await s.time.advance(300);
    expect(s.controller.view().guide).toBe(old);
    expect(s.calls.at(-1)?.ids).toEqual(['150']);
    await s.time.advance(300);
    expect(s.rows()[100]?.programmes).toEqual([]);
    expect(s.rows()[150]?.programmes).toHaveLength(1);
  } finally { close(); s.controller.dispose(); }
});

test('midnight keeps the same geometry when the reserved day is still loading', async () => {
  const midnight = Date.parse('2026-11-19T00:00:00Z');
  const s = listingsHarness('2026-11-18T23:59:50Z', 1, from => Date.parse(from) >= midnight ? 15000 : 0);
  const close = s.controller.open('guide', false);
  try {
    await s.time.advance(0);
    const opening = s.controller.view().guide!;
    expect(opening.dayStarts).toEqual({ 0: 0, 1: 1440 });
    await s.time.advance(10100);
    const pending = s.controller.view().guide!;
    expect(pending.dayStarts).toEqual({ [-1]: 0, 0: 1440 });
    expect(pending.minutes).toBe(opening.minutes);
    expect(pending.nowMinute).toBeGreaterThanOrEqual(1440);
    expect(pending.startsAt).toBe(opening.startsAt);
    await s.time.advance(21000);
    expect(s.controller.view().guide?.dayStarts).toEqual({ [-1]: 0, 0: 1440 });
    expect(s.controller.view().guide?.nowMinute).toBeGreaterThanOrEqual(1440);
  } finally { close(); s.controller.dispose(); }
});


test('cold open at 00:23 reserves yesterday before its listings arrive without archive playback', async () => {
  const midnight = Date.parse('2026-11-19T00:00:00Z');
  const time = clock(midnight + 23 * MINUTE);
  const timeWindows: { from: string; until: string }[] = [];
  const controller = new LiveController({
    timing: time.timing, scope: `early-guide-${++sequence}`, memory: { get: () => null, set: () => {} },
    openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async q => {
        const from = Date.parse(q.from);
        timeWindows.push(q);
        if (from < midnight) await new Promise<void>(resolve => time.timing.set(resolve, 750));
        return { ...q, items: [{ id: q.from, channelId: 'one', name: 'Programme', summary: '', start: q.from, end: q.until, artwork: [] }], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.advance(100);
    const opening = controller.view().guide!;
    expect(opening.startsAt! + liveGuideLeft(opening.nowMinute) * MINUTE).toBe(midnight - 30 * MINUTE);
    expect(opening.nowMinute).toBe(1463);
    expect(guideTailPending(opening, 1410, 1590)).toBe(true);
    await time.advance(800);
    const loaded = controller.view().guide!;
    expect(loaded.dayStarts).toEqual(opening.dayStarts);
    expect(loaded.startsAt).toBe(opening.startsAt);
    expect(guideTailPending(loaded, 1410, 1590)).toBe(false);
    expect(timeWindows.filter(q => Date.parse(q.from) < midnight)).toEqual([
      expect.objectContaining({ from: '2026-11-18T23:30:00.000Z', until: '2026-11-19T00:00:00.000Z' }),
    ]);
    expect(guideClockRows(loaded)[0]!.programmes.some(p => p.at === 1410 && !p.replay)).toBe(true);
  } finally { close(); controller.dispose(); }
});

test('a same-date time-zone change reloads Today’s bounds while the guide is open', async () => {
  const before = localeContext();
  const s = setup(); s.fail(false);
  try {
    setLocale(JSON.stringify({ ...before, timeZone: 'UTC' }));
    s.open();
    await s.time.advance(5 * MINUTE);
    expect(s.controller.view().guide?.startsAt).toBe(Date.parse('2026-11-18T00:00:00Z'));
    setLocale(JSON.stringify({ ...before, timeZone: 'America/Los_Angeles' }));
    await s.time.advance(MINUTE + 200);
    expect(s.controller.view().guide?.startsAt).toBe(Date.parse('2026-11-18T08:00:00Z'));
    expect(s.controller.view().day).toBe(0);
  } finally {
    s.controller.dispose();
    setLocale(JSON.stringify(before));
  }
});

test('returning to the guide refreshes changed lineup metadata without polling or rereading ready programmes', async () => {
  const time = clock();
  let channels = [{ id: 'one', favorite: true }, { id: 'two', favorite: false }];
  let lineupReads = 0;
  const programmeReads: string[][] = [];
  const controller = new LiveController({
    timing: time.timing, scope: `guide-lineup-reentry-${++sequence}`,
    memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => {
        lineupReads++;
        return { items: channels.map(c => ({ ...c, name: c.id, number: c.id, kind: 'tv', artwork: [] })), continuation: 'exhausted' };
      },
      guide: async query => {
        programmeReads.push(query.channelIds ?? []);
        return { ...query, items: [], continuation: 'exhausted' };
      },
      tune: async () => { throw new Error('Unexpected preview'); }, stop: async () => {},
    },
  });
  let close = controller.open('guide', false);
  try {
    await time.advance(1000);
    expect(lineupReads).toBe(1);
    const reads = programmeReads.length;
    channels = [{ id: 'two', favorite: true }];
    await time.advance(60_000);
    expect(lineupReads).toBe(1);
    const seen: boolean[] = [];
    const unsubscribe = controller.subscribe(() => seen.push(Boolean(controller.view().guide)));
    try {
      close(); close = controller.open('guide', false);
      await time.advance(1000);
      expect(seen).not.toContain(false);
    } finally { unsubscribe(); }
    expect(lineupReads).toBe(2);
    expect(controller.view().guide?.channels.map(c => [c.id, c.favorite])).toEqual([['two', true]]);
    expect(programmeReads).toHaveLength(reads);
    close(); close = controller.open('guide', false);
    await time.advance(1000);
    expect(lineupReads).toBe(2);
  } finally { close(); controller.dispose(); }
});

test('Android TV sends its opening runway before requesting a second lineup page', async () => {
  const timing = clock();
  const calls: string[] = [];
  const early = Array.from({ length: 60 }, (_, at) => ({
    id: String(at), name: String(at), number: String(at), kind: 'tv' as const, favorite: false, artwork: [],
  }));
  const windows: import('@vela/protocol/types').GuideWindowRequest[] = [];
  let release!: () => void, releaseTail!: () => void;
  const firstAnswer = new Promise<void>(resolve => { release = resolve; });
  const tail = new Promise<void>(resolve => { releaseTail = resolve; });
  const controller = new LiveController({
    timing: timing.timing, nativeTvGuide: true, scope: `guide-tv-first-${++sequence}`,
    memory: { get: () => '12', set: () => {} }, openWatch: () => {},
    source: {
      channels: async cursor => {
        calls.push(cursor ? 'second page' : 'first page');
        if (cursor) return { items: [], continuation: 'exhausted' };
        return { items: early, nextCursor: 'next', continuation: 'more' };
      },
      guideWindowCapacity: () => ({ maxChannels: 64, maxWindowMinutes: 1560 }),
      guideWindow: async query => {
        calls.push('window');
        windows.push(query);
        if (windows.length === 1) await firstAnswer;
        if (windows.length === 2) await tail;
        return { ...query, revision: 'runway', validUntil: new Date(timing.timing.now() + MINUTE).toISOString(),
          channels: query.channelIds.map(channelId => ({ channelId, state: 'ready', programmes: [{
            id: channelId, channelId, name: 'Opening programme', summary: '', artwork: [],
            start: query.from, end: query.until,
          }] })) };
      },
      guide: async query => ({ ...query, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await timing.settle();
    expect(calls).toEqual(['first page', 'window']);
    const opening = controller.view().guide!;
    expect(opening.partialLineup).toBe(true);
    expect(opening.channels.some(row => row.id === '12')).toBe(true);
    expect(opening.loadedRanges).toEqual([]);
    release();
    await timing.settle();
    expect(calls).toContain('second page');
    const [firstWindow] = windows;
    const now = timing.timing.now();
    expect(firstWindow?.channelIds).toEqual(early.slice(7, 20).map(row => row.id));
    expect(Date.parse(firstWindow!.from)).toBe(now - 120 * MINUTE);
    expect(Date.parse(firstWindow!.until)).toBe(now + 240 * MINUTE);
    expect(controller.tvGuideRunways().at(-1)?.channels.find(row => row.id === '12')?.programmes[0]?.name)
      .toBe('Opening programme');
    releaseTail();
    await timing.settle();

    const rows = guideClockRows(controller.view().guide!);
    const count = windows.length;
    controller.setTvGuideViewport(rows, 11, 16, now + 719 * MINUTE, 'right');
    await timing.settle();
    expect(windows).toHaveLength(count);
    controller.setTvGuideViewport(rows, 11, 16, now + 720 * MINUTE, 'right');
    await timing.settle();
    expect(Date.parse(windows.at(-1)!.until)).toBe(now + 2160 * MINUTE);
    controller.setTvGuideViewport(rows, 11, 16, now, 'left');
    await timing.settle();
    expect(Date.parse(windows.at(-1)!.from)).toBe(now - 1440 * MINUTE);
    const beforeDown = windows.length;
    controller.setTvGuideViewport(rows, 31, 36, now, 'down');
    await timing.settle();
    expect(windows).toHaveLength(beforeDown);
    controller.setTvGuideViewport(rows, 35, 40, now, 'down', true);
    await timing.settle();
    expect(windows).toHaveLength(beforeDown + 1);
    expect(windows.at(-1)?.channelIds).toEqual(early.slice(31, 44).map(row => row.id));
  } finally { release(); releaseTail(); close(); controller.dispose(); }
});

test('Android TV opens with saved rows while it verifies the lineup', async () => {
  const time = clock();
  const scope = `guide-tv-saved-${++sequence}`;
  const removed = { id: 'removed', name: 'Removed channel', number: '1', kind: 'tv' as const, favorite: false, artwork: [] };
  const current = { ...removed, id: 'current', name: 'Current channel' };
  let finish!: () => void;
  const loading = new Promise<void>(resolve => { finish = resolve; });
  const requested: string[] = [];
  const controller = new LiveController({
    nativeTvGuide: true, timing: time.timing, scope,
    memory: { get: () => removed.id, set: () => {} }, openWatch: () => {},
    openingMemory: {
      read: () => JSON.stringify({ scope, filter: 'all', anchor: removed.id, rows: [removed] }), write: () => {}, clear: () => {},
    },
    source: {
      channels: async () => { await loading; return { items: [current], continuation: 'exhausted' }; },
      guide: async q => { requested.push(...q.channelIds ?? []); return { ...q, items: [], continuation: 'exhausted' }; },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.advance(200);
    expect(controller.view().guide?.partialLineup).toBe(true);
    expect(guideClockRows(controller.view().guide!).map(row => row.id)).toEqual([removed.id]);
    expect(requested).toContain(removed.id);
    finish();
    await waitForGuidePublication(time, () => controller.view().guide?.partialLineup !== true);
    expect(guideClockRows(controller.view().guide!).map(row => row.id)).toEqual([current.id]);
    expect(requested).toContain(current.id);
  } finally { finish(); close(); controller.dispose(); }
});

test('Android TV refreshes an expired runway without waiting for the viewer to scroll', async () => {
  const time = clock();
  const channels = [{ id: 'one', name: 'One', number: '1', kind: 'tv' as const, favorite: false, artwork: [] }];
  const start = time.timing.now();
  let cancelled = false;
  let wideReads = 0;
  const controller = new LiveController({
    timing: time.timing, nativeTvGuide: true, scope: `guide-tv-expiry-${++sequence}`,
    memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: channels, continuation: 'exhausted' }),
      guideWindowCapacity: () => ({ maxChannels: 64, maxWindowMinutes: 1560 }),
      guideWindow: async query => {
        if (Date.parse(query.until) - Date.parse(query.from) > 3 * 60 * MINUTE) wideReads++;
        const programmes = cancelled ? [] : [{
          id: 'programme', name: 'Programme', channelId: 'one', summary: '', artwork: [],
          start: new Date(start).toISOString(), end: new Date(start + MINUTE).toISOString(),
        }];
        return { ...query, revision: String(wideReads), validUntil: new Date(time.timing.now() + MINUTE).toISOString(),
          channels: [{ channelId: 'one', state: 'ready', programmes }] };
      },
      guide: async query => ({ ...query, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.advance(200);
    const read = () => guideClockRows(controller.tvGuideRunways().at(-1)!)[0]!.programmes.map(p => p.id);
    const rows = guideClockRows(controller.view().guide!);
    controller.setTvGuideViewport(rows, 0, 1, start, 'rest');
    expect(read()).toEqual(['programme']);
    expect(wideReads).toBe(2);
    cancelled = true;
    await time.advance(2 * MINUTE);
    expect(wideReads).toBe(3);
    expect(read()).toEqual([]);
  } finally { close(); controller.dispose(); }
});

test('a damaged opening lineup is cleared and the guide opens with the server lineup', async () => {
  const time = clock();
  const channel = { id: 'one', name: 'One', number: '1', kind: 'tv' as const, favorite: false, artwork: [] };
  let cache: string | null = '{"rows":';
  let cleared = 0;
  const controller = new LiveController({
    timing: time.timing, scope: `guide-damaged-${++sequence}`, openWatch: () => {},
    memory: { get: () => channel.id, set: () => {} },
    openingMemory: {
      read: () => cache, write: value => { cache = value; },
      clear: () => { cache = null; cleared++; },
    },
    source: {
      channels: async () => ({ items: [channel], continuation: 'exhausted' }),
      guide: async q => ({ ...q, items: [], continuation: 'exhausted' }),
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  const close = controller.open('guide', false);
  try {
    await time.advance(500);
    expect(cleared).toBe(1);
    expect(guideClockRows(controller.view().guide!).map(row => row.id)).toEqual([channel.id]);
  } finally { close(); controller.dispose(); }
});
