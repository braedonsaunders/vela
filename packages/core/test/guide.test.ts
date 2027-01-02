import { beforeAll, describe, expect, test } from 'bun:test';
import { setLocale } from '../src/i18n';
import { VelaError } from '../src/adapter/errors';
import { advanceGuideClock, guideFocus, liveIdentity, loadGuide, loadGuideRunway, sameGuideClockDay, type GuideApi } from '../src/live/guide';
import { guideClockProgramme, guideClockReplay, guideClockRows, guideClockSnapshot, guideProgrammeAt } from '../src/live/guide-clock';
import type * as V from '../src/wire';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
// 14:10 UTC on a Tuesday, read in UTC (the guide's zone is the locale context's; the device's otherwise).
beforeAll(() => setLocale(JSON.stringify({ locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'UTC', utcOffset: 0 })));
const NOW = Date.parse('2026-03-10T14:10:00Z');
const MIDNIGHT = Date.parse('2026-03-10T00:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

const channel = (n: number, extra: Partial<V.Channel> = {}): V.Channel =>
  ({ id: `c${n}`, number: String(100 + n), name: `Channel ${n}`, kind: 'tv', artwork: [], favorite: false, ...extra });
const programme = (channelId: string, id: string, start: number, end: number, extra: Partial<V.Programme> = {}): V.Programme =>
  ({ id, channelId, name: id, summary: '', start: iso(start), end: iso(end), artwork: [], ...extra });

/** A guide server over fixed listings, recording each request. Pages hold `pageSize` items. */
function fakeApi(channels: V.Channel[], programmes: V.Programme[], pageSize = 1000) {
  const guideQueries: V.GuideQuery[] = [];
  const channelCursors: (string | undefined)[] = [];
  const pageOf = <T>(items: T[], cursor?: string): V.Page<T> => {
    const start = Number(cursor ?? 0), more = start + pageSize < items.length;
    return { items: items.slice(start, start + pageSize), continuation: more ? 'more' : 'exhausted', ...(more ? { nextCursor: String(start + pageSize) } : {}) };
  };
  const api: GuideApi = {
    async channels(cursor) { channelCursors.push(cursor); return pageOf(channels, cursor); },
    async guide(q) {
      guideQueries.push(q);
      const from = Date.parse(q.from), until = Date.parse(q.until);
      const ids = q.channelIds && new Set(q.channelIds);
      const items = programmes.filter(p => Date.parse(p.end) > from && Date.parse(p.start) < until && (!ids || ids.has(p.channelId)));
      return { ...pageOf(items, q.cursor), from: q.from, until: q.until };
    },
  };
  return { api, guideQueries, channelCursors };
}

// The guide caches listings per scope; each test reads its own.
let scopes = 0;
const scope = () => `test-${++scopes}`;

test('the current listings read can start while the visible window is still paginating', async () => {
  const visibleAt = MIDNIGHT + DAY + 6 * HOUR;
  const data = fakeApi([channel(1)], [
    programme('c1', 'current', NOW - MINUTE, NOW + HOUR),
    programme('c1', 'first', visibleAt, visibleAt + HOUR),
    programme('c1', 'second', visibleAt + HOUR, visibleAt + 2 * HOUR),
  ], 1);
  const read = data.api.guide;
  let firstCursor = false;
  let currentBeforeCursorFinished = false;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  data.api.guide = async query => {
    if (query.from === iso(visibleAt) && query.cursor) {
      firstCursor = true;
      await pending;
    }
    if (query.from === iso(MIDNIGHT + 12 * HOUR)) currentBeforeCursorFinished = true;
    return read(query);
  };
  const loaded = loadGuide(data.api, 1, NOW, scope(), undefined, undefined, ['c1'], { from: 360, to: 500 });
  try {
    for (let turn = 0; turn < 20 && !(firstCursor && currentBeforeCursorFinished); turn++) await Promise.resolve();
    expect(firstCursor).toBe(true);
    expect(currentBeforeCursorFinished).toBe(true);
  } finally {
    release();
    await loaded;
  }
  expect(guideClockRows(await loaded)[0]!.programmes.map(p => p.id)).toEqual(['first', 'second']);
});

test('what the server says about recording a programme reaches the guide, before and after the clock moves', async () => {
  const { api } = fakeApi([channel(1)], [
    programme('c1', 'film', NOW + HOUR, NOW + 2 * HOUR, { seriesEligible: false }),
    programme('c1', 'event:c1:cup', NOW + 2 * HOUR, NOW + 3 * HOUR, { seriesEligible: false, guideGap: true }),
    programme('c1', 'show', NOW + 3 * HOUR, NOW + 4 * HOUR),
  ]);
  const model = await loadGuide(api, 0, NOW, scope());
  const facts = (list: typeof model.channels[number]['programmes']) =>
    ['film', 'event:c1:cup', 'show'].map(id => list.find(p => p.id === id)).map(p => [p?.seriesEligible, p?.guideGap === true]);
  const expected = [[false, false], [false, true], [true, false]];
  expect(facts(model.channels[0]!.programmes)).toEqual(expected);
  expect(facts(model.channels[0]!.programmes.map(p => guideClockProgramme(p, NOW + MINUTE)))).toEqual(expected);
  for (const p of model.channels[0]!.programmes) for (const at of [NOW, NOW + MINUTE, NOW + 6 * HOUR]) expect(guideClockReplay(p, at)).toBe(guideClockProgramme(p, at).replay);
});

for (const status of [404, 503]) {
  test(`Android TV runway uses paged listings when the wide endpoint returns ${status}`, async () => {
    const channels = [channel(1), channel(2)];
    const { api, guideQueries } = fakeApi(channels, [
      programme('c1', 'first', NOW, NOW + HOUR),
      programme('c1', 'second', NOW + HOUR, NOW + 2 * HOUR),
      programme('c1', 'tomorrow', NOW + 23 * HOUR, NOW + DAY),
    ], 1);
    api.guideWindowCapacity = () => ({ maxChannels: 64, maxWindowMinutes: 1560 });
    api.guideWindow = async () => { throw new VelaError({ class: 'request', code: 'unavailable', message: 'Wide endpoint unavailable', retry: { allowed: true } }, status); };
    const result = await loadGuideRunway(api, scope(), NOW, 0, { channels, from: NOW - 2 * HOUR, until: NOW + DAY }, { clock: () => NOW });
    expect(guideClockRows(result).map(row => [row.listingsLoaded, row.programmes.map(p => p.id)])).toEqual([
      [true, ['first', 'second', 'tomorrow']], [true, []],
    ]);
    expect(guideQueries.some(q => q.cursor === '1')).toBe(true);
    expect(guideQueries.every(q => Date.parse(q.until) - Date.parse(q.from) <= 6 * HOUR)).toBe(true);
  });
}

test('Android TV runway ticks stay on the local half-hour across midnight', async () => {
  const channels = [channel(1)];
  const { api } = fakeApi(channels, []);
  const from = NOW - 2 * HOUR;
  const runway = await loadGuideRunway(api, scope(), NOW, 1, { channels, from, until: NOW + DAY }, {});
  expect(runway.startsAt).toBe(from);
  expect(runway.ticks[0]?.minute).toBe(20);
  expect(runway.ticks.find(tick => tick.id === String(MIDNIGHT + DAY))?.hour).toBe(true);
  expect(runway.ticks.every(tick => Number(tick.id) % (30 * MINUTE) === 0)).toBe(true);
});

test('publishes visible listings before the runway and retains their projected rows', async () => {
  const channels = Array.from({ length: 4 }, (_, index) => channel(index));
  const { api, guideQueries } = fakeApi(channels, channels.map(({ id }) => programme(id, id, NOW, NOW + HOUR)));
  const cache = scope();
  let first: ReturnType<typeof guideClockRows> | undefined;
  let yielded = 0;
  const result = await loadGuide(api, 0, NOW, cache, undefined, undefined, channels.map(c => c.id), undefined, {
    rowBudgetMs: 0, visibleRows: ['c2', 'c3'],
    onVisible(model) { first = guideClockRows(model); },
    async yieldRows() { yielded++; },
  });
  const rows = guideClockRows(result);
  expect(first?.filter(row => row.listingsLoaded).map(row => row.id)).toEqual(['c2', 'c3']);
  expect(rows.every(row => row.listingsLoaded)).toBe(true);
  expect(rows[2] === first?.[2]).toBe(true);
  expect(rows[3] === first?.[3]).toBe(true);
  expect(yielded).toBeGreaterThanOrEqual(2);
  const reads = guideQueries.length;
  const repeated = await loadGuide(api, 0, NOW, cache, undefined, undefined, channels.map(c => c.id));
  expect(guideClockRows(repeated).every((row, index) => row === rows[index])).toBe(true);
  expect(guideQueries).toHaveLength(reads);
});

test('stops deferred runway projection when the caller closes the visible window', async () => {
  const channels = Array.from({ length: 4 }, (_, index) => channel(index));
  const { api } = fakeApi(channels, channels.map(({ id }) => programme(id, id, NOW, NOW + HOUR)));
  let cancelled = false;
  let visible = false;
  await expect(loadGuide(api, 0, NOW, scope(), undefined, undefined, channels.map(c => c.id), undefined, {
    rowBudgetMs: 8, visibleRows: ['c0'],
    cancelled: () => cancelled,
    onVisible(model) {
      visible = guideClockRows(model).filter(row => row.listingsLoaded).length === 1;
      cancelled = true;
    },
  })).rejects.toMatchObject({ status: 499 });
  expect(visible).toBe(true);
});

test('a budgeted guide clock releases the preceding viewport snapshots', async () => {
  const channels = Array.from({ length: 20 }, (_, index) => channel(index));
  const { api } = fakeApi(channels, channels.map(({ id }) => programme(id, id, NOW, NOW + HOUR)));
  const key = scope();
  async function scroll() {
    const previous: WeakRef<Awaited<ReturnType<typeof loadGuide>>>[] = [];
    let current: Awaited<ReturnType<typeof loadGuide>> | undefined;
    for (const { id } of channels) {
      if (current) previous.push(new WeakRef(current));
      current = await loadGuide(api, 0, NOW, key, undefined, undefined, [id], undefined, {
        rowBudgetMs: 8, projectRequestedChannels: true, retain: current,
      });
    }
    return { current: current!, previous };
  }
  const { current, previous } = await scroll();
  for (let poll = 0; poll < 4; poll++) {
    await Bun.sleep(0);
    Bun.gc(true);
  }
  // Conservative roots can keep a few completed promises alive. The prior
  // clock retained every viewport, even those at the start of a long hold.
  expect(previous.filter(ref => ref.deref() === undefined).length).toBeGreaterThan(previous.length / 2);
  const later = advanceGuideClock(current, NOW + MINUTE);
  expect(guideClockRows(later)).toBe(guideClockRows(current));
  expect(later.channels[19]?.nowRemaining).toBe('59 min left');
});

test('a skipped Santiago midnight starts at the first instant of the selected date', async () => {
  const { api } = fakeApi([channel(1)], []);
  const locale = JSON.stringify({ locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'America/Santiago', utcOffset: -180 });
  const now = Date.parse('2026-09-06T15:00:00Z');
  const today = await loadGuide(api, 0, now, scope(), undefined, locale);
  const yesterday = await loadGuide(api, -1, now, scope(), undefined, locale, undefined, undefined, { archiveDays: 1 });
  expect(today.startsAt).toBe(Date.parse('2026-09-06T04:00:00Z'));
  expect(today.minutes).toBe(1380);
  expect(yesterday.startsAt! + yesterday.minutes * MINUTE).toBe(today.startsAt!);
});

test('a repeated Havana midnight starts at its first occurrence', async () => {
  const { api } = fakeApi([channel(1)], []);
  const locale = JSON.stringify({ locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'America/Havana', utcOffset: -300 });
  const guide = await loadGuide(api, 0, Date.parse('2020-11-01T15:00:00Z'), scope(), undefined, locale);
  expect(guide.startsAt).toBe(Date.parse('2020-11-01T04:00:00Z'));
  expect(guide.minutes).toBe(1500);
});

describe('loadGuide window', () => {
  test('today spans the local day, with now, landing, ticks and a week of days', async () => {
    const { api, guideQueries } = fakeApi([channel(1)], []);
    const model = await loadGuide(api, 0, NOW, scope());
    expect(model.minutes).toBe(1440);
    expect(model.nowMinute).toBe(850);
    expect(model.landing).toBe(850);
    expect(model.dayLabel).toBe('Today');
    expect(model.ticks).toHaveLength(48);
    expect(model.ticks[0]).toMatchObject({ minute: 0, hour: true, id: String(MIDNIGHT) });
    expect(model.ticks[1]).toMatchObject({ minute: 30, hour: false });
    expect(model.days.map(d => d.offset)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(model.days.slice(0, 2).map(d => d.label)).toEqual(['Today', 'Tomorrow']);
    // Today's whole-day window is also the current window: one guide read.
    expect(guideQueries).toEqual([{ from: iso(MIDNIGHT), until: iso(MIDNIGHT + DAY), cursor: undefined, limit: 100, channelIds: undefined }]);
  });

  test('a later day is not airing and lands at the same clock time', async () => {
    const { api, guideQueries } = fakeApi([channel(1)], []);
    const model = await loadGuide(api, 2, NOW, scope());
    expect(model.nowMinute).toBe(-1);
    expect(model.landing).toBe(850);
    expect(guideQueries[0]).toMatchObject({ from: iso(MIDNIGHT + 2 * DAY), until: iso(MIDNIGHT + 3 * DAY) });
    // Now/next uses reusable fixed three-hour windows.
    expect(guideQueries[1]).toMatchObject({ from: iso(Date.parse('2026-03-10T12:00:00Z')), until: iso(Date.parse('2026-03-10T15:00:00Z')) });
  });

  test('bounded ranges reuse fixed three-hour requests and clamp to the day', async () => {
    const { api, guideQueries } = fakeApi([channel(1)], []);
    const cacheScope = scope();
    const model = await loadGuide(api, 0, NOW, cacheScope, undefined, undefined, ['c1'], { from: 700, to: 1090 });
    expect(model.loadedRanges).toEqual([{ from: 540, to: 720 }, { from: 720, to: 900 }, { from: 900, to: 1080 }, { from: 1080, to: 1260 }]);
    const reads = guideQueries.length;
    await loadGuide(api, 0, NOW, cacheScope, undefined, undefined, ['c1'], { from: 720, to: 1100 });
    expect(guideQueries.length).toBe(reads);
    guideQueries.length = 0;
    await loadGuide(api, 0, NOW, scope(), undefined, undefined, ['c1'], { from: -100, to: 5000 });
    expect(guideQueries.every(q => Date.parse(q.from) >= MIDNIGHT && Date.parse(q.until) <= MIDNIGHT + DAY)).toBe(true);
  });

  test.each([-1, 7, 1.5])('refuses day %p', async day => {
    const { api } = fakeApi([], []);
    await expect(loadGuide(api, day, NOW, scope())).rejects.toThrow('Invalid guide day');
  });

  test('local days keep 23 or 25 hours while every request fits the protocol window', async () => {
    const locale = JSON.stringify({ locale: 'en', formatLocale: 'en-US', resolvedLocale: 'en', timeZone: 'America/New_York', utcOffset: -300 });
    const { api, guideQueries } = fakeApi([channel(1)], []);
    const spring = await loadGuide(api, 0, Date.parse('2026-03-08T15:00:00Z'), scope(), undefined, locale);
    expect(spring.minutes).toBe(23 * 60);
    expect(guideQueries[0]).toMatchObject({ from: '2026-03-08T05:00:00.000Z', until: '2026-03-09T04:00:00.000Z' });
    const autumn = await loadGuide(api, 0, Date.parse('2026-11-01T15:00:00Z'), scope(), undefined, locale);
    expect(autumn.minutes).toBe(25 * 60);
    expect(autumn.ticks).toHaveLength(50);
    expect(guideQueries.at(-1)).toMatchObject({ from: '2026-11-02T04:00:00.000Z', until: '2026-11-02T05:00:00.000Z' });
  });
});

describe('loadGuide channel batches', () => {
  test('requested channels are read in batches of 100', async () => {
    const channels = Array.from({ length: 250 }, (_, i) => channel(i));
    const { api, guideQueries } = fakeApi(channels, []);
    await loadGuide(api, 0, NOW, scope(), undefined, undefined, channels.map(c => c.id));
    expect(guideQueries.map(q => q.channelIds?.length)).toEqual([100, 100, 50]);
    expect(guideQueries[2]!.channelIds![0]).toBe('c200');
  });

  test('an empty selection loads the first 30 channels, favourites first', async () => {
    const channels = Array.from({ length: 40 }, (_, i) => channel(i, { favorite: i >= 35 }));
    const { api, guideQueries } = fakeApi(channels, []);
    const model = await loadGuide(api, 0, NOW, scope(), undefined, undefined, []);
    const requested = guideQueries[0]!.channelIds!;
    expect(requested).toHaveLength(30);
    expect(requested.slice(0, 5)).toEqual(['c35', 'c36', 'c37', 'c38', 'c39']);
    expect(model.channels.filter(c => c.listingsLoaded)).toHaveLength(30);
    expect(model.channels.find(c => c.id === 'c34')?.listingsLoaded).toBe(false);
    // Without a selection every channel counts as loaded.
    const all = await loadGuide(api, 0, NOW, scope());
    expect(all.channels.every(c => c.listingsLoaded)).toBe(true);
  });

  test('every channel and guide page is read', async () => {
    const channels = Array.from({ length: 5 }, (_, i) => channel(i));
    const programmes = channels.map(c => programme(c.id, `${c.id}-now`, NOW - HOUR, NOW + HOUR));
    const { api, guideQueries, channelCursors } = fakeApi(channels, programmes, 2);
    const model = await loadGuide(api, 0, NOW, scope());
    expect(channelCursors).toEqual([undefined, '2', '4']);
    expect(guideQueries.map(q => q.cursor)).toEqual([undefined, '2', '4']);
    expect(model.channels.every(c => c.listed)).toBe(true);
  });
});

describe('loadGuide pagination failures', () => {
  const guideWith = (pages: (cursor?: string) => V.GuideResponse): GuideApi => ({
    channels: async () => ({ items: [channel(1)], continuation: 'exhausted' }),
    guide: async q => pages(q.cursor),
  });
  const envelope = { from: iso(MIDNIGHT), until: iso(MIDNIGHT + DAY), items: [] };

  test('an unknown continuation is never shown as complete', async () => {
    const api = guideWith(() => ({ ...envelope, continuation: 'unknown' }));
    await expect(loadGuide(api, 0, NOW, scope())).rejects.toThrow('Guide pagination is incomplete');
  });

  test('a repeated or missing cursor is refused', async () => {
    const loop = guideWith(() => ({ ...envelope, continuation: 'more', nextCursor: 'same' }));
    await expect(loadGuide(loop, 0, NOW, scope())).rejects.toThrow('Invalid guide continuation');
    const missing = guideWith(() => ({ ...envelope, continuation: 'more' }));
    await expect(loadGuide(missing, 0, NOW, scope())).rejects.toThrow('Invalid guide continuation');
  });

  test('an expired cursor restarts from the first page, also when the listings change again', async () => {
    let calls = 0;
    const api = guideWith(cursor => {
      calls++;
      if (calls === 2 || calls === 4) throw new VelaError({ class: 'conflict', code: 'cursor_expired', message: 'expired', retry: { allowed: false } }, 409);
      return cursor ? { ...envelope, continuation: 'exhausted' } : { ...envelope, continuation: 'more', nextCursor: 'p2' };
    });
    await loadGuide(api, 0, NOW, scope());
    expect(calls).toBe(6);
  });

  test('listings that never hold still for one read end in an error, not a loop', async () => {
    let calls = 0;
    const api = guideWith(cursor => {
      calls++;
      if (cursor) throw new VelaError({ class: 'conflict', code: 'cursor_expired', message: 'expired', retry: { allowed: false } }, 409);
      return { ...envelope, continuation: 'more', nextCursor: 'p2' };
    });
    await expect(loadGuide(api, 0, NOW, scope())).rejects.toThrow('expired');
    expect(calls).toBe(8);
  });

  test('a failed window is not cached', async () => {
    let fail = true;
    const api = guideWith(() => {
      if (fail) throw new Error('offline');
      return { ...envelope, continuation: 'exhausted' };
    });
    const id = scope();
    await expect(loadGuide(api, 0, NOW, id)).rejects.toThrow('offline');
    await Promise.resolve();
    fail = false;
    await expect(loadGuide(api, 0, NOW + 31000, id)).resolves.toBeDefined();
  });

  test('ready listings are retained until explicit revalidation', async () => {
    const { api, guideQueries, channelCursors } = fakeApi([channel(1)], []);
    const id = scope();
    await loadGuide(api, 0, NOW, id);
    await loadGuide(api, 0, NOW + 4 * MINUTE, id);
    expect(guideQueries).toHaveLength(1);
    expect(channelCursors).toHaveLength(1);
    await loadGuide(api, 0, NOW + 60 * MINUTE, id);
    expect(guideQueries).toHaveLength(1);
    await loadGuide(api, 0, NOW + 60 * MINUTE, id, undefined, undefined, undefined, undefined, { revalidate: {} });
    expect(guideQueries).toHaveLength(2);
  });
});

describe('channel metadata revalidation', () => {
  test('a fresh wire response with identical channels and listings retains projected rows', async () => {
    const entries = [programme('c1', 'show', NOW, NOW + HOUR, { genres: ['News'] })];
    const base = fakeApi([channel(1, { guides: [{ id: 'news', name: 'News' }] })], entries);
    const api: GuideApi = {
      channels: async (...args) => structuredClone(await base.api.channels(...args)),
      guide: async q => structuredClone(await base.api.guide(q)),
    };
    const key = scope();
    const load = (revalidate?: object) => loadGuide(api, 0, NOW, key, undefined, undefined, ['c1'],
      { from: 840, to: 900 }, { revalidate, rowBudgetMs: 8 });
    const first = guideClockRows(await load())[0]!;
    expect(guideClockRows(await load({}))[0]).toBe(first);
    entries[0] = { ...entries[0]!, name: 'Updated programme' };
    const changed = guideClockRows(await load({}))[0]!;
    expect(changed).not.toBe(first);
    expect(changed.programmes[0]?.name).toBe('Updated programme');
  });

  test('extending coverage keeps the prepared cells within its overlapping time window', async () => {
    const { api } = fakeApi([channel(1)], [
      programme('c1', 'overlap', NOW, NOW + 20 * MINUTE),
      programme('c1', 'next', NOW + HOUR, NOW + 2 * HOUR),
    ]);
    const key = scope();
    const at = async (to: number) => guideClockRows(await loadGuide(api, 0, NOW, key, undefined, undefined,
      ['c1'], { from: 840, to }, { rowBudgetMs: 8 }))[0]!;
    const first = await at(870);
    const extended = await at(990);
    expect(first.programmes).toHaveLength(1);
    expect(extended.programmes).toHaveLength(2);
    expect(extended.programmes[0]).toBe(first.programmes[0]);
  });

  test('clock ticks and full-watch identity reuse the guide lineup', async () => {
    const { api, channelCursors } = fakeApi([channel(1)], []);
    const key = scope();
    await loadGuide(api, 0, NOW, key);
    for (let i = 1; i < 5; i++) await loadGuide(api, 0, NOW + i * MINUTE, key);
    expect((await liveIdentity(api, 'c1', NOW + 4 * MINUTE, undefined, key)).title).toBe('Channel 1');
    expect(channelCursors).toEqual([undefined]);
  });

  test('a transient metadata refresh propagates backoff and then revalidates the lineup', async () => {
    const base = fakeApi([channel(1)], []);
    let reads = 0;
    const api: GuideApi = { ...base.api, channels: async () => {
      if (++reads === 2) throw new VelaError({ class: 'transient', code: 'service_unavailable', message: 'Unavailable', retry: { allowed: true } }, 503);
      return { items: [channel(1, { name: reads >= 3 ? 'Renamed channel' : 'Original channel' })], continuation: 'exhausted' };
    } };
    const key = scope();
    await loadGuide(api, 0, NOW, key);
    await expect(loadGuide(api, 0, NOW + 5 * MINUTE, key, undefined, undefined, undefined, undefined, { revalidate: {} })).rejects.toMatchObject({ status: 503 });
    await expect(loadGuide(api, 0, NOW + 5 * MINUTE + 10000, key)).rejects.toMatchObject({ status: 503 });
    expect(reads).toBe(2);
    const recovered = await loadGuide(api, 0, NOW + 5 * MINUTE + 31000, key);
    expect(recovered.channels[0]?.name).toBe('Renamed channel');
    await loadGuide(api, 0, NOW + 6 * MINUTE, key);
    expect(reads).toBe(3);
  });

  test('a permanent metadata refusal is never hidden behind a stale lineup', async () => {
    const base = fakeApi([channel(1)], []);
    let refused = false;
    const api: GuideApi = { ...base.api, channels: async () => {
      if (refused) throw new VelaError({ class: 'policy', code: 'forbidden', message: 'Forbidden', retry: { allowed: false } }, 403);
      return base.api.channels();
    } };
    const key = scope();
    await loadGuide(api, 0, NOW, key);
    refused = true;
    await expect(loadGuide(api, 0, NOW + 5 * MINUTE, key, undefined, undefined, undefined, undefined, { revalidate: {} })).rejects.toMatchObject({ status: 403 });
  });
});

describe('loadGuide projection', () => {
  const channels = [
    channel(1, { group: 'News', guides: [{ id: 'g-news', name: 'News' }] }),
    channel(2, { favorite: true, group: 'Sport', guides: [{ id: 'g-sport', name: 'Sport' }, { id: 'g-news', name: 'News' }] }),
    channel(3, { group: 'News' }),
  ];
  const programmes = [
    // Started yesterday, airing now: clamped to the window start.
    programme('c1', 'p1-a', MIDNIGHT - HOUR, NOW - 10 * MINUTE),
    programme('c1', 'p1-b', NOW - 10 * MINUTE, NOW + 50 * MINUTE, { genres: ['Evening News'], seasonNumber: 2, episodeNumber: 5, episodeTitle: 'Pilot', rating: 'PG' }),
    programme('c1', 'p1-c', NOW + 50 * MINUTE, MIDNIGHT + DAY + HOUR),
    programme('c2', 'p2-a', MIDNIGHT + 13 * HOUR, MIDNIGHT + 16 * HOUR, { genres: ['Football'] }),
    // Invalid: ends before it starts.
    programme('c2', 'p2-bad', MIDNIGHT + 17 * HOUR, MIDNIGHT + 16 * HOUR),
  ];

  test('favourites come first; groups and guides keep first appearance in server order', async () => {
    const { api } = fakeApi(channels, programmes);
    const model = await loadGuide(api, 0, NOW, scope());
    expect(model.channels.map(c => c.id)).toEqual(['c2', 'c1', 'c3']);
    expect(model.tuneOrder).toEqual(['c1', 'c2', 'c3']);
    expect(model.groups).toEqual(['Sport', 'News']);
    expect(model.guides).toEqual([{ id: 'g-news', name: 'News' }, { id: 'g-sport', name: 'Sport' }]);
    expect(model.channels[0]!.guideIds).toEqual(['g-sport', 'g-news']);
    expect(model.channels.find(c => c.id === 'c3')).toMatchObject({ listed: false, programmes: [], now: '' });
  });

  test('programmes are placed in window minutes, clamped, with airing state', async () => {
    const { api } = fakeApi(channels, programmes);
    const model = await loadGuide(api, 0, NOW, scope());
    const c1 = model.channels.find(c => c.id === 'c1')!;
    expect(c1.programmes.map(p => [p.id, p.at, p.span, p.airing, p.ended])).toEqual([
      ['p1-a', 0, 840, false, true],
      ['p1-b', 840, 60, true, false],
      ['p1-c', 900, 540, false, false],
    ]);
    const airing = c1.programmes[1]!;
    expect(airing.progress).toBe(16.7);
    expect(airing.remainingLabel).toBe('50 min left');
    expect(airing.episode).toBe('S2 E5 · Pilot');
    expect(airing).toMatchObject({ genre: 'Evening News', tone: 0, rating: 'PG' });
    expect(c1.programmes[2]!.startsLabel).toBe('Starts in 50 min');
    expect(c1).toMatchObject({ now: 'p1-b', nowId: 'p1-b', next: 'p1-c', nowProgress: 16.7, nowRemaining: '50 min left', nowGenre: 'Evening News' });
    // The invalid programme is dropped.
    expect(model.channels.find(c => c.id === 'c2')!.programmes.map(p => p.id)).toEqual(['p2-a']);
  });

  test('genre tones are stable palette slots', async () => {
    const tones = ['World News', 'Sports', 'Movies', 'Kids', 'Documentary', 'Drama', 'Comedy', 'Music', 'Lifestyle', 'Weather', ''];
    const list = tones.map((genre, i) => programme('c1', `t${i}`, MIDNIGHT + i * HOUR, MIDNIGHT + (i + 1) * HOUR, { genres: genre ? [genre] : [] }));
    const { api } = fakeApi([channel(1)], list);
    const model = await loadGuide(api, 0, NOW, scope());
    expect(model.channels[0]!.programmes.map(p => p.tone)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, -1]);
  });
});

test('a season counted by its year is written without a thousands separator', async () => {
  const { api } = fakeApi([channel(1)], [programme('c1', 'p1', NOW - 10 * MINUTE, NOW + 50 * MINUTE, { seasonNumber: 2027, episodeNumber: 1 })]);
  const guide = await loadGuide(api, 0, NOW, scope());
  expect(guide.channels[0]!.programmes[0]!.episode).toBe('S2027 E1');
});

describe('guideFocus', () => {
  test('places a timestamp by local day offset and minute', () => {
    expect(guideFocus('2026-03-10T18:30:00Z', NOW)).toEqual({ day: 0, minute: 1110, available: true });
    expect(guideFocus('2026-03-12T00:15:00Z', NOW)).toEqual({ day: 2, minute: 15, available: true });
    expect(guideFocus('2026-03-16T23:59:00Z', NOW).day).toBe(6);
  });

  test('outside the week or unparseable is day -1', () => {
    expect(guideFocus('2026-03-17T00:00:00Z', NOW).day).toBe(-1);
    expect(guideFocus('2026-03-09T23:00:00Z', NOW).day).toBe(-1);
    expect(guideFocus('not a date', NOW)).toEqual({ day: -1, minute: 0, available: false });
  });

  test('uses the viewer zone', () => {
    const tokyo = JSON.stringify({ locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'Asia/Tokyo', utcOffset: 540 });
    // 18:30 UTC on the 10th is 03:30 on the 11th in Tokyo, the day after Tokyo's "today".
    expect(guideFocus('2026-03-10T18:30:00Z', NOW, tokyo)).toEqual({ day: 1, minute: 210, available: true });
  });
});

describe('liveIdentity', () => {
  test('names the channel and what is airing', async () => {
    const { api, guideQueries } = fakeApi([channel(1)], [programme('c1', 'Evening Show', NOW - HOUR, NOW + HOUR)]);
    expect(await liveIdentity(api, 'c1', NOW)).toEqual({ title: 'Channel 1 · Evening Show' });
    expect(guideQueries[0]).toMatchObject({ channelIds: ['c1'], from: iso(NOW), until: iso(NOW + MINUTE) });
  });

  test('falls back to the channel name, then a generic title', async () => {
    const { api } = fakeApi([channel(1)], []);
    expect(await liveIdentity(api, 'c1', NOW)).toEqual({ title: 'Channel 1' });
    expect((await liveIdentity(api, 'missing', NOW)).title).toBeTruthy();
  });
});

test('guide viewport expansion and minute projections reuse completed channel pages until explicit revalidation', async () => {
  const { api, guideQueries } = fakeApi([channel(1), channel(2), channel(3)], [
    programme('c1', 'one', NOW - MINUTE, NOW + HOUR),
    programme('c2', 'two', NOW - MINUTE, NOW + HOUR),
    programme('c3', 'three', NOW - MINUTE, NOW + HOUR),
  ]);
  const id = scope();
  await loadGuide(api, 0, NOW, id, undefined, undefined, ['c1', 'c2']);
  const expanded = await loadGuide(api, 0, NOW, id, undefined, undefined, ['c1', 'c2', 'c3']);
  expect(guideQueries.map(q => q.channelIds)).toEqual([['c1', 'c2'], ['c3']]);
  expect(expanded.channels.find(c => c.id === 'c2')?.programmes[0]?.name).toBe('two');
  for (let minute = 1; minute < 5; minute++) {
    await loadGuide(api, 0, NOW + minute * MINUTE, id, undefined, undefined, ['c2', 'c3']);
  }
  expect(guideQueries).toHaveLength(2);
  await loadGuide(api, 0, NOW + 5 * MINUTE, id, undefined, undefined, ['c2', 'c3']);
  expect(guideQueries).toHaveLength(2);
  await loadGuide(api, 0, NOW + 5 * MINUTE, id, undefined, undefined, ['c2', 'c3'], undefined, { revalidate: {} });
  expect(guideQueries).toHaveLength(3);
  expect(guideQueries[2]?.channelIds).toEqual(['c2', 'c3']);
});

test('a 30-to-48 channel expansion reads 24 pages once, rather than repeating the first 15', async () => {
  const channels = Array.from({ length: 48 }, (_, i) => channel(i));
  const programmes = channels.flatMap(c => Array.from({ length: 48 }, (_, i) =>
    programme(c.id, `${c.id}-${i}`, MIDNIGHT + i * 30 * MINUTE, MIDNIGHT + (i + 1) * 30 * MINUTE)));
  const { api, guideQueries } = fakeApi(channels, programmes, 100);
  const id = scope();
  await loadGuide(api, 0, NOW, id, undefined, undefined, []);
  expect(guideQueries).toHaveLength(15);
  await loadGuide(api, 0, NOW, id, undefined, undefined, channels.map(c => c.id));
  expect(guideQueries).toHaveLength(24);
  for (let minute = 1; minute < 5; minute++) {
    await loadGuide(api, 0, NOW + minute * MINUTE, id, undefined, undefined, channels.slice(10, 30).map(c => c.id));
  }
  expect(guideQueries).toHaveLength(24);
});

test('concurrent overlapping guide views share in-flight channel pages', async () => {
  const { api, guideQueries } = fakeApi([channel(1), channel(2), channel(3)], []);
  const id = scope();
  await Promise.all([
    loadGuide(api, 0, NOW, id, undefined, undefined, ['c1', 'c2']),
    loadGuide(api, 0, NOW, id, undefined, undefined, ['c2', 'c3']),
  ]);
  expect(guideQueries.map(q => q.channelIds)).toEqual([['c1', 'c2'], ['c3']]);
});

test('overlapping channel windows preserve projected rows and invalidate on clock changes', async () => {
  const { api } = fakeApi([channel(1), channel(2)], [programme('c1', 'now', NOW - HOUR, NOW + HOUR)]);
  const id = scope();
  const a = await loadGuide(api, 0, NOW, id, undefined, undefined, ['c1'], { from: 700, to: 1000 });
  const b = await loadGuide(api, 0, NOW, id, undefined, undefined, ['c1', 'c2'], { from: 700, to: 1000 });
  expect(a.channels[0]).toBe(b.channels[0]);
  expect(a.channels[1]?.listingsLoaded).toBe(false);
  expect(b.channels[1]?.listingsLoaded).toBe(true);
  const c = await loadGuide(api, 0, NOW + MINUTE, id, undefined, undefined, ['c1', 'c2'], { from: 700, to: 1000 });
  expect(guideClockRows(c)[0]).toBe(guideClockRows(b)[0]);
  expect(c.channels[0]).not.toBe(b.channels[0]);
  expect(c.channels[0]!.nowProgress).toBeGreaterThan(b.channels[0]!.nowProgress);
});

 test('local clock projection changes airing, now/next and progress without adapter calls', async () => {
  const { api, guideQueries, channelCursors } = fakeApi([channel(1)], [
    programme('c1', 'First', NOW - 10 * MINUTE, NOW + 10 * MINUTE),
    programme('c1', 'Second', NOW + 10 * MINUTE, NOW + 30 * MINUTE),
    programme('c1', 'Third', NOW + 30 * MINUTE, NOW + HOUR),
  ]);
  const initial = await loadGuide(api, 0, NOW, scope());
  const reads = guideQueries.length;
  const later = advanceGuideClock(initial, NOW + 15 * MINUTE);
  expect(later.channels[0]?.now).toBe('Second');
  expect(later.channels[0]?.next).toBe('Third');
  expect(later.channels[0]?.nowProgress).toBe(25);
  expect(later.channels[0]?.nowRemaining).toBe('15 min left');
  expect(later.channels[0]?.programmes[0]?.ended).toBe(true);
  expect(later.channels[0]?.programmes[1]?.airing).toBe(true);
  expect(guideQueries).toHaveLength(reads); expect(channelCursors).toHaveLength(1);
});

test('a rewound picture names the programme of its own moment, never the one on air', async () => {
  const { api } = fakeApi([channel(1)], [
    programme('c1', 'First', NOW - 30 * MINUTE, NOW - 10 * MINUTE),
    programme('c1', 'Second', NOW - 10 * MINUTE, NOW + 30 * MINUTE),
  ]);
  const guide = advanceGuideClock(await loadGuide(api, 0, NOW, scope()), NOW + MINUTE);
  const { startLabel } = guide.channels[0]!.programmes[1]!;
  expect(guideProgrammeAt(guide, 'c1', NOW)?.name).toBe('Second');
  expect(guideProgrammeAt(guide, 'c1', NOW - 15 * MINUTE)).toMatchObject({ name: 'First', endLabel: startLabel });
  expect(guideProgrammeAt(guide, 'c1', NOW - 40 * MINUTE)).toBeUndefined();
  expect(guideProgrammeAt(guide, 'other', NOW)).toBeUndefined();
  expect(guideProgrammeAt(null, 'c1', NOW)).toBeUndefined();
});

test('a narrower time request reuses retained complete coverage without clipping programmes', async () => {
  const { api, guideQueries } = fakeApi([channel(1)], [programme('c1', 'spanning', NOW - HOUR, NOW + HOUR)]);
  const key = scope();
  await loadGuide(api, 0, NOW, key);
  const count = guideQueries.length;
  const narrow = await loadGuide(api, 0, NOW, key, undefined, undefined, ['c1'], { from: 720, to: 900 });
  expect(guideQueries).toHaveLength(count);
  expect(narrow.channels[0]?.programmes[0]?.span).toBe(120);
});

test('a clock snapshot leaves the lineup lazy until a caller reads its channels', async () => {
  const initial = await loadGuide(fakeApi([channel(1)], []).api, 0, NOW, scope());
  let rowPasses = 0;
  const rows = new Proxy(guideClockRows(initial), {
    get(target, property, receiver) {
      if (property === 'map') rowPasses++;
      return Reflect.get(target, property, receiver);
    },
  });
  const model = { ...initial, channels: rows };
  const snapshot = guideClockSnapshot(model, NOW + MINUTE, { nowMinute: model.nowMinute + 1, nowLabel: '', landing: 0 });
  expect(guideClockRows(snapshot)).toBe(rows);
  expect(Object.keys(snapshot)).toContain('channels');
  expect(rowPasses).toBe(0);

  const copied = { ...snapshot };
  expect(copied.channels).toBe(snapshot.channels);
  expect(rowPasses).toBe(1);
});

test('clock ticks reuse programme artwork while updating progress and labels', async () => {
  const { api } = fakeApi([channel(1)], [
    programme('c1', 'First', NOW - 30 * MINUTE, NOW + 30 * MINUTE, {
      artwork: [{ id: 'first-still', kind: 'still', tag: 'still-v1', sizes: [{ url: '/first.jpg', width: 640, height: 360 }] }],
    }),
  ]);
  let imageReads = 0;
  const sized = (url: URL) => { imageReads++; return url.href; };
  const initial = await loadGuide(api, 0, NOW, scope(), { origin: 'https://mock.example', sized });
  const later = advanceGuideClock(initial, NOW + MINUTE);
  const first = initial.channels[0]?.programmes[0];
  const updated = later.channels[0]?.programmes[0];
  expect(imageReads).toBe(0);
  expect(updated).toMatchObject({
    art: 'https://mock.example/first.jpg',
    startLabel: first?.startLabel,
    durationLabel: first?.durationLabel,
    remainingLabel: '29 min left',
  });
  expect(updated?.progress).toBeGreaterThan(first!.progress);
  expect(first?.art).toBe('https://mock.example/first.jpg');
  expect(imageReads).toBe(1);
});

test('the clock retains listing geometry while visible programmes cross their boundaries', async () => {
  const { api, guideQueries } = fakeApi([channel(1, { archiveDays: 1 }), channel(2)], [
    programme('c1', 'first', NOW - MINUTE, NOW + MINUTE, { startOver: true, catchUp: true }),
    programme('c1', 'second', NOW + MINUTE, NOW + 11 * MINUTE),
    programme('c2', 'unrelated', NOW + HOUR, NOW + 2 * HOUR),
  ]);
  const initial = await loadGuide(api, 0, NOW, scope(), undefined, undefined, undefined, undefined, { archive: true });
  const [first, second] = guideClockRows(initial)[0]!.programmes;
  const initialReads = guideQueries.length;
  const later = advanceGuideClock(initial, NOW + MINUTE);
  const laterAgain = advanceGuideClock(later, NOW + 2 * MINUTE);

  expect(guideClockRows(laterAgain)).toBe(guideClockRows(initial));
  expect(later.ticks).toBe(initial.ticks);
  expect(later.loadedRanges).toBe(initial.loadedRanges);
  expect(later.nowMinute).toBe(initial.nowMinute + 1);
  expect(later.channels[0]?.now).toBe('second');
  expect(later.channels[0]?.programmes[0]).toMatchObject({
    id: first?.id, at: first?.at, span: first?.span, ended: true, airing: false, replay: 'catchUp', progress: 0, remainingLabel: '',
  });
  expect(guideClockProgramme(second!, NOW + 2 * MINUTE)).toMatchObject({ airing: true, progress: 10, remainingLabel: '9 min left' });
  expect(laterAgain.channels[1]?.programmes[0]?.startsLabel).toBe('Starts in 58 min');
  expect(initial.channels[0]?.programmes[0]?.replay).toBe('startOver');
  expect(guideQueries).toHaveLength(initialReads);
});

test('local midnight relabels retained blocks without rebuilding their listings', async () => {
  const midnight = MIDNIGHT + DAY;
  const { api } = fakeApi([channel(1)], [programme('c1', 'across midnight', midnight - MINUTE, midnight + MINUTE)]);
  const model = await loadGuide(api, 0, midnight - MINUTE, scope());
  expect(sameGuideClockDay(model, midnight)).toBe(false);
  const later = advanceGuideClock(model, midnight);
  expect(later.day).toBe(-1);
  expect(later.nowMinute).toBe(-1);
  expect(later.days[0]?.label).toBe('Today');
  expect(later.channels[0]?.now).toBe('across midnight');
  expect(guideClockRows(later)).toBe(guideClockRows(model));
});

test('programme art keeps the fit of the image selected for the guide', async () => {
  const { api } = fakeApi([channel(1)], [programme('c1', 'news', NOW - MINUTE, NOW + HOUR, {
    artwork: [
      { id: 'poster', tag: 'v1', kind: 'poster', fit: 'cover', sizes: [{ url: '/poster', width: 400, height: 600 }] },
      { id: 'still', tag: 'v1', kind: 'still', fit: 'contain', sizes: [{ url: '/still', width: 640, height: 360 }] },
    ],
  })]);
  const model = await loadGuide(api, 0, NOW, scope());
  const projected = model.channels[0]?.programmes[0];
  expect(projected?.art).toBe('/still');
  expect(projected?.artFit).toBe('contain');
});

test('whole-hour ticks follow local time after Lord Howe advances by half an hour', async () => {
  const { api } = fakeApi([channel(1)], []);
  const locale = JSON.stringify({ locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'Australia/Lord_Howe', utcOffset: 660 });
  const guide = await loadGuide(api, 0, Date.parse('2026-10-04T06:00:00Z'), scope(), undefined, locale);
  const tick = (utc: string) => guide.ticks.find(value => value.id === String(Date.parse(utc)));
  expect(tick('2026-10-03T15:30:00Z')).toMatchObject({ label: '2:30 AM', hour: false });
  expect(tick('2026-10-03T16:00:00Z')).toMatchObject({ label: '3:00 AM', hour: true });
});
