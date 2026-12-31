import { expect, spyOn, test } from 'bun:test';
import { dropGuideScopes, guideOpeningRows, loadGuide, loadGuideRunway, refreshGuideLineup, type GuideRunwayModel } from '../src/live/guide';
import { Auth, initialAuth } from '../src/store/auth';
import { Session } from '../src/store/session';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import { MemoryStore } from './helpers';
import { guideClockRows } from '../src/live/guide-clock';
import { copyGuideRows, guideListedRows, guideRailAt, guideRowById, guideRowIndex, guideRowsBasis, guideRowsBetween, keepGuideRows } from '../src/live/guide-rows';
import type { Channel, GuideWindowRequest } from '../src/wire';

const NOW = Date.parse('2026-03-10T12:00:00Z');
const makeChannels = (length: number): Channel[] => Array.from({ length }, (_, i) => ({
  id: `c${i}`, number: String(i + 1), name: `Channel ${i}`, kind: 'tv', group: `Group ${i % 100}`, guides: [], artwork: [], favorite: i === 700,
}));
const channels = makeChannels(15_000);
function api(rows = channels) {
  return {
    channels: async () => ({ items: rows, continuation: 'exhausted' as const }), guideLineup: async () => rows,
    guide: async () => { throw new Error('The window request answers this'); },
    guideWindow: async (query: GuideWindowRequest) => ({
      from: query.from, until: query.until, revision: '1', validUntil: new Date(NOW + 3_600_000).toISOString(),
      channels: query.channelIds.map(channelId => ({ channelId, state: 'ready' as const, programmes: [{
        id: `${channelId}-now`, channelId, name: 'On now', summary: '', artwork: [],
        start: new Date(NOW - 1_800_000).toISOString(), end: new Date(NOW + 1_800_000).toISOString(),
      }] })),
    }),
  };
}
const load = (scope: string, ids: string[], rows?: Channel[]) => loadGuide(api(rows) as never, 0, NOW, scope, undefined, undefined, ids, { from: 600, to: 780 }, { clock: () => NOW });

test('blank lineup construction yields through the caller’s scheduler', async () => {
  let wall = 0, yields = 0;
  const timer = spyOn(performance, 'now').mockImplementation(() => wall += 15);
  try {
    const model = await loadGuide(api(makeChannels(130)), 0, NOW, 'rows-scheduler', undefined, undefined, ['c0'],
      { from: 600, to: 780 }, { clock: () => NOW, yieldRows: async () => { yields++; } });
    expect(yields).toBe(1);
    expect(guideClockRows(model)).toHaveLength(130);
  } finally { timer.mockRestore(); }
});

test('a background lineup refresh leaves the guide free to load newly visible rows', async () => {
  const scope = 'rows-background-refresh';
  const original = makeChannels(4);
  const updated = original.map(channel => ({ ...channel, name: `Updated ${channel.name}` }));
  const pending = Promise.withResolvers<Channel[]>();
  const refreshStarted = Promise.withResolvers<void>();
  let reads = 0;
  const source = { ...api(original), guideLineup: () => {
    if (++reads === 1) return Promise.resolve(original);
    refreshStarted.resolve();
    return pending.promise;
  } };
  const window = (ids: string[]) =>
    loadGuide(source, 0, NOW, scope, undefined, undefined, ids, { from: 600, to: 780 }, { clock: () => NOW });
  await window(['c0']);
  const refresh = refreshGuideLineup(source, scope, () => NOW, undefined);
  await refreshStarted.promise;
  let visibleRow: ReturnType<typeof guideRowById>;
  const scroll = window(['c1']).then(model => { visibleRow = guideRowById(guideClockRows(model), 'c1'); });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(visibleRow).toMatchObject({ name: 'Channel 1', listingsLoaded: true });
  } finally {
    pending.resolve(updated);
    await Promise.all([refresh, scroll]);
  }
  expect(await refresh).toBe(true);
  expect(guideRowById(guideClockRows(await window(['c1'])), 'c1')?.name).toBe('Updated Channel 1');
});

test('opening a 20,000-channel lineup resolves artwork only for rows read by the viewport', async () => {
  const firstRowsRead: number[] = [];
  const lineup: Channel[] = Array.from({ length: 20_000 }, (_, i) => ({
    id: `logo-${i}`, number: String(i + 1), kind: 'tv', favorite: false,
    get name() {
      if (firstRowsRead.length < 3) firstRowsRead.push(i);
      return `Channel ${i}`;
    },
    guides: [{ id: 'news', name: 'News' }, { id: 'news', name: 'News' }],
    artwork: [{ id: `logo-${i}`, tag: '1', kind: 'logo', sizes: [{ width: 160, height: 90, url: `/logos/${i}` }] }],
  }));
  const requestedLogos: string[] = [];
  const source = { ...api(), guideLineup: async () => lineup };
  const model = await loadGuide(source, 0, NOW, 'rows-lazy-logos', {
    origin: 'https://guide.test',
    sized: url => { requestedLogos.push(url.pathname); return url.href; },
  }, undefined, [], { from: 600, to: 780 }, { clock: () => NOW, opening: ['logo-19904'], initialLineup: true });
  const rows = guideClockRows(model);
  expect(rows).toHaveLength(20_000);
  expect(requestedLogos).toHaveLength(0);
  expect(firstRowsRead).toEqual([19902, 19903, 19904]);
  const viewport = rows.slice(19903, 19908);
  expect(viewport.map(row => row.logo)).toEqual([19903, 19904, 19905, 19906, 19907].map(i => `https://guide.test/logos/${i}`));
  expect(requestedLogos).toEqual([19903, 19904, 19905, 19906, 19907].map(i => `/logos/${i}`));
  const row = rows[400]!;
  expect(Object.getOwnPropertyDescriptor(row, 'logo')?.enumerable).toBe(true);
  expect({ ...row }).toMatchObject({ logo: 'https://guide.test/logos/400', guideIds: ['news'] });
  expect(row.guideIds).toBe(row.guideIds);
  expect(row.logo).toBe('https://guide.test/logos/400');
  expect(requestedLogos).toEqual([19903, 19904, 19905, 19906, 19907, 400].map(i => `/logos/${i}`));
});

test('a listings answer replaces only its own rows of a 20,000-channel lineup', async () => {
  const lineup = makeChannels(20_000);
  const first = guideClockRows(await load('rows-a', ['c1', 'c2', 'c700'], lineup));
  const requested = Array.from({ length: 30 }, (_, i) => `c${9000 + i}`);
  const next = guideClockRows(await load('rows-a', ['c1', 'c2', 'c700', ...requested], lineup));
  expect(first).toHaveLength(20_000);
  // Favourites lead the guide.
  expect(guideListedRows(first)).toEqual([0, 2, 3]);
  expect([...guideRowsBetween(first, next)!].sort((a, b) => a - b))
    .toEqual([0, 2, 3, ...requested.map(id => Number(id.slice(1)))]);
  expect(next.filter((row, at) => row !== first[at]).map(row => row.id)).toEqual(requested);
  expect(guideRowsBasis(next)!.index).toBe(guideRowsBasis(first)!.index);
  expect(guideRowsBasis(next)!.base).toBe(guideRowsBasis(first)!.base);
  expect(next[9000]!.programmes.map(programme => programme.id)).toEqual(['c9000-now']);
  expect(next[9030]).toMatchObject({ id: 'c9030', listingsLoaded: false, listed: false, programmes: [] });
});

test('a budgeted 20,000-channel guide streams its rail without creating blank rows', async () => {
  let namesRead = 0;
  const lineup = makeChannels(20_000).map(channel => ({
    ...channel,
    get name() { namesRead++; return channel.name; },
  }));
  const model = await loadGuide(api(lineup), 0, NOW, 'rows-budgeted-rail', undefined, undefined, ['c9000'],
    { from: 600, to: 780 }, { rowBudgetMs: 8, visibleRows: ['c9000'] });
  const rows = guideClockRows(model);
  const basis = guideRowsBasis(rows)!;
  expect(rows).toHaveLength(20_000);
  expect(namesRead).toBeLessThan(96);
  const afterProjection = namesRead;
  for (let i = 0; i < 20_000; i++) expect(guideRailAt(basis.base, i)?.id).toBeTruthy();
  expect(namesRead).toBe(afterProjection);
  const copy = copyGuideRows(rows);
  expect(namesRead).toBe(afterProjection);
  expect(copy[9000]).toBe(guideRowById(rows, 'c9000')!);
  const window = copy.slice(16_000, 16_004);
  expect(window.map(row => row.name)).toEqual(['Channel 16000', 'Channel 16001', 'Channel 16002', 'Channel 16003']);
  expect(namesRead).toBe(afterProjection + 4);
});

test('a channel is found by its place in the lineup and in a filtered list', async () => {
  const rows = guideClockRows(await load('rows-b', ['c1']));
  expect(guideRowIndex(rows, 'c700')).toBe(0);
  expect(guideRowById(rows, 'c14999')?.number).toBe('15000');
  expect(guideRowIndex(rows, 'gone')).toBe(-1);
  expect(guideRowIndex(rows, '')).toBe(-1);
  const kept = rows.filter(row => row.group === 'Group 5');
  expect(guideRowIndex(kept, 'c105')).toBe(1);
  expect(guideRowIndex(kept.slice(1), 'c105')).toBe(0);
  expect(guideRowIndex(kept, 'c1')).toBe(-1);
});

test('a group is picked once for a lineup and still shows each new answer', async () => {
  const first = guideClockRows(await load('rows-c', ['c1'])), next = guideClockRows(await load('rows-c', ['c1', 'c105']));
  let asked = 0;
  const keep = (row: { group: string }) => { asked++; return row.group === 'Group 5'; };
  expect(keepGuideRows(first, 'group:Group 5|', keep)).toHaveLength(150);
  const again = keepGuideRows(next, 'group:Group 5|', keep);
  expect(asked).toBe(15000);
  expect(again[1]).toBe(next[guideRowIndex(next, 'c105')]!);
  expect(again[1]!.listed).toBe(true);
});

test('a guide opens on the first page of its lineup while the rest is read', async () => {
  let rest!: () => void;
  const slow = { ...api(), guideLineup: async (first?: (page: Channel[]) => void) => {
    first?.(channels.slice(0, 2000));
    await new Promise<void>(resolve => { rest = resolve; });
    return channels;
  } };
  const open = (scope: string, needs: string[], ids: string[] = []) => loadGuide(slow as never, 0, NOW, scope, undefined, undefined, ids, { from: 600, to: 780 },
    { clock: () => NOW, initialLineup: true, opening: needs });
  const early = await open('rows-d', ['c1500']);
  expect(early.partialLineup).toBe(true);
  expect(guideClockRows(early)).toHaveLength(2000);
  expect(guideRowById(guideClockRows(early), 'c1499')?.listed).toBe(true);
  expect(guideRowById(guideClockRows(early), 'c1500')?.listed).toBe(true);
  // A remembered channel on a later page waits for the whole lineup.
  let late: Awaited<ReturnType<typeof open>> | undefined;
  const waiting = open('rows-d', ['c9000']).then(model => { late = model; });
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(late).toBeUndefined();
  rest();
  await waiting;
  expect(late!.partialLineup).toBeUndefined();
  expect(guideClockRows(late!)).toHaveLength(15000);
});

test('the saved opening channel can appear before a paginated lineup is complete', async () => {
  let complete!: () => void;
  const tail = new Promise<void>(resolve => { complete = resolve; });
  const source = {
    ...api(), guideLineup: undefined,
    channels: async (cursor?: string) => {
      if (!cursor) return { items: channels.slice(0, 100), continuation: 'more' as const, nextCursor: 'second' };
      if (cursor === 'second') return { items: channels.slice(100, 200), continuation: 'more' as const, nextCursor: 'tail' };
      await tail;
      return { items: channels.slice(200), continuation: 'exhausted' as const };
    },
  };
  const open = (opening?: string[]) => loadGuide(source, 0, NOW, 'rows-later-page', undefined, undefined,
    ['c150'], { from: 600, to: 780 }, { clock: () => NOW, opening });
  try {
    const opening = await open(['c150']);
    const rows = guideClockRows(opening);
    expect(opening.partialLineup).toBe(true);
    expect(rows).toHaveLength(200);
    for (const id of ['c148', 'c149', 'c150', 'c151', 'c152']) {
      expect(guideRowById(rows, id)?.listingsLoaded).toBe(true);
    }
    complete();
    expect(guideClockRows(await open())).toHaveLength(15_000);
  } finally { complete(); }
});


test('a saved group at the end of a lineup gets fresh listings before the provider pages arrive', async () => {
  const anchor = 'c14999';
  await load('rows-before-relaunch', [anchor]);
  const openingRows = guideOpeningRows('rows-before-relaunch', anchor, 'Group 99')!;
  expect(openingRows).toHaveLength(30);
  expect(openingRows.every(row => row.group === 'Group 99')).toBe(true);
  expect(openingRows.at(-1)?.id).toBe(anchor);
  let complete!: () => void;
  const tail = new Promise<void>(resolve => { complete = resolve; });
  const source = { ...api(), guideLineup: async () => { await tail; return channels; } };
  const open = (rows?: Channel[]) => loadGuide(source, 0, NOW, 'rows-after-relaunch', undefined, undefined,
    [anchor], { from: 600, to: 780 }, { clock: () => NOW, opening: rows ? [anchor] : undefined, openingRows: rows });
  try {
    const first = await open(openingRows);
    expect(first.partialLineup).toBe(true);
    expect(guideClockRows(first)).toHaveLength(30);
    expect(guideRowById(guideClockRows(first), anchor)?.programmes).toHaveLength(1);
    complete();
    expect(guideClockRows(await open())).toHaveLength(15_000);
  } finally { complete(); }
});

test('two known channels do not gate or replace the first provider page', async () => {
  let finish!: () => void;
  const rest = new Promise<void>(resolve => { finish = resolve; });
  const first = channels.slice(0, 100);
  const whole = [...channels, ...channels.slice(0, 510).map((channel, i) => ({
    ...channel, id: `extra-${i}`, number: String(channels.length + i + 1),
  }))];
  const source = {
    ...api(), guideLineup: undefined,
    channels: async (cursor?: string) => {
      if (!cursor) return { items: first, continuation: 'more' as const, nextCursor: 'rest' };
      await rest;
      return { items: whole.slice(100), continuation: 'exhausted' as const };
    },
  };
  const open = (opening?: string[]) => loadGuide(source as never, 0, NOW, 'rows-two-known', undefined, undefined,
    ['c1', 'c2', 'c1500'], { from: 600, to: 780 }, { clock: () => NOW, opening });
  try {
    const early = await open(['c2']);
    const rows = guideClockRows(early);
    expect(early.partialLineup).toBe(true);
    expect(rows).toHaveLength(100);
    expect(rows.slice(0, 8).map(row => row.number)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(rows.slice(0, 8).every(row => row.listingsLoaded)).toBe(true);
    expect(guideRowIndex(rows, 'c2')).toBe(2);
    finish();
    const complete = await open();
    expect(complete.partialLineup).toBeUndefined();
    expect(complete.startsAt).toBe(early.startsAt);
    expect(guideClockRows(complete)).toHaveLength(15510);
    expect(guideRowById(guideClockRows(complete), 'c2')?.listed).toBe(true);
  } finally { finish(); }
}, 3000);

test('only the current and previous large guide scopes stay warm', async () => {
  const loadScope = (scope: string) => load(scope, ['c1'], makeChannels(15_000));
  await loadScope('large-a|viewer');
  await loadScope('large-b|viewer');
  expect(guideOpeningRows('large-a|viewer', 'c1')).toHaveLength(30);
  await loadScope('large-c|viewer');
  expect(guideOpeningRows('large-a|viewer', 'c1')).toBeUndefined();
  expect(guideOpeningRows('large-b|viewer', 'c1')).toHaveLength(30);
  expect(guideOpeningRows('large-c|viewer', 'c1')).toHaveLength(30);
  await loadScope('large-b|viewer');
  await loadScope('large-d|viewer');
  expect(guideOpeningRows('large-c|viewer', 'c1')).toBeUndefined();
  expect(guideOpeningRows('large-b|viewer', 'c1')).toHaveLength(30);
});

test('forgetting a server and signing out drop the retained guide lineups', async () => {
  const opening = new Set<string>();
  const platform = {
    secrets: new MemoryStore(), device: { name: 'Test', platform: 'web' as const }, appVersion: 'test', artWidth: 640,
    media: { containers: [], videoCodecs: [], audioCodecs: [], subtitleFormats: [], hls: false, mse: false },
    clearGuideOpening: (serverId: string, viewerId: string) => { opening.delete(`${serverId}|${viewerId}`); },
  };
  const session = new Session(platform);
  const first = session.servers.add('ether', 'One', 'https://one.example');
  const second = session.servers.add('ether', 'Two', 'https://two.example');
  await load(`${first.id}|viewer`, ['c1'], makeChannels(15_000));
  await load(`${second.id}|viewer`, ['c1'], makeChannels(15_000));
  session.forget(first.id);
  expect(guideOpeningRows(`${first.id}|viewer`, 'c1')).toBeUndefined();
  expect(guideOpeningRows(`${second.id}|viewer`, 'c1')).toHaveLength(30);
  await load('other-server|viewer', ['c1'], makeChannels(15_000));
  session.selected = () => session.connection(second.id);
  session.tokens = async () => null;
  opening.add(`${second.id}|viewer`).add(`${second.id}|other-viewer`).add('other-server|viewer');
  const auth = new Auth(new StateBox({ auth: { ...initialAuth, viewerId: 'viewer' } } as VelaState), session, platform);
  // Sign-out clears the guide before refreshing public server options.
  session.resetSession = () => {};
  await auth.signOut();
  expect([...opening]).toEqual([`${second.id}|other-viewer`, 'other-server|viewer']);
  expect(guideOpeningRows(`${second.id}|viewer`, 'c1')).toBeUndefined();
  expect(guideOpeningRows('other-server|viewer', 'c1')).toBeUndefined();
});

test('a dropped scope is not restored by a pending 15,000-channel reply', async () => {
  let requested!: () => void;
  let complete!: (rows: Channel[]) => void;
  const started = new Promise<void>(resolve => { requested = resolve; });
  const response = new Promise<Channel[]>(resolve => { complete = resolve; });
  const scope = 'large-delayed|viewer';
  const source = { ...api(), guideLineup: () => { requested(); return response; } };
  const pending = loadGuide(source as never, 0, NOW, scope, undefined, undefined, ['c1'], { from: 600, to: 780 }, { clock: () => NOW });
  await started;
  dropGuideScopes('large-delayed');
  complete(makeChannels(15_000));
  expect(guideClockRows(await pending)).toHaveLength(15_000);
  expect(guideOpeningRows(scope, 'c1')).toBeUndefined();
});


test('TV paints the near bulk window while a limited server completes the rest of its runway', async () => {
  const rows = makeChannels(2);
  const source = api(rows);
  const hour = 3_600_000;
  const from = NOW - hour, until = NOW + 5 * hour;
  const requested: GuideWindowRequest[] = [];
  let release!: () => void, publish!: (model: GuideRunwayModel) => void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  const visible = new Promise<GuideRunwayModel>(resolve => { publish = resolve; });
  const whole = loadGuideRunway({
    ...source, guideWindowCapacity: () => ({ maxChannels: 2, maxWindowMinutes: 180 }),
    guideWindow: async query => {
      requested.push(query);
      if (Date.parse(query.from) !== from) await tail;
      return source.guideWindow(query);
    },
  }, 'tv-limited-runway', NOW, 0, { channels: rows, from, until }, { clock: () => NOW, onVisible: publish });
  try {
    const early = await visible;
    expect(early.channels.map(row => row.listingsLoaded)).toEqual([true, true]);
    expect(early.loadedRanges!.map(range => [early.startsAt! + range.from * 60000, early.startsAt! + range.to * 60000]))
      .toEqual([[from, from + 3 * hour]]);
    expect(requested.map(query => Date.parse(query.from))).toEqual([from, from + 3 * hour]);
    release();
    const model = await whole;
    expect(model.loadedRanges!.map(range => [model.startsAt! + range.from * 60000, model.startsAt! + range.to * 60000]))
      .toEqual([[from, until]]);
  } finally { release(); }
});

test('a saved TV opening frame still follows the complete lineup without viewport input', async () => {
  const rows = makeChannels(80);
  let complete!: (lineup: Channel[]) => void;
  const whole = new Promise<Channel[]>(resolve => { complete = resolve; });
  let notified = 0;
  const opening = await loadGuide({ ...api(rows), guideLineup: async () => whole },
    0, NOW, 'tv-cached-opening-completion', undefined, undefined, ['c12'], { from: 600, to: 780 },
    { opening: ['c12'], openingRows: rows.slice(0, 30), clock: () => NOW, onLineupReady: () => { notified++; } });
  expect(opening.partialLineup).toBe(true);
  expect(notified).toBe(0);
  complete(rows);
  await Bun.sleep(0);
  expect(notified).toBe(1);
});

test('TV advances through each confirmed slice without waiting for a farther slice', async () => {
  const rows = makeChannels(2);
  const source = api(rows);
  const hour = 3_600_000;
  const from = NOW - hour, until = NOW + 8 * hour;
  let release!: () => void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  const visible: [number, number][] = [];
  const whole = loadGuideRunway({
    ...source, guideWindowCapacity: () => ({ maxChannels: 2, maxWindowMinutes: 180 }),
    guideWindow: async query => {
      if (Date.parse(query.from) >= from + 6 * hour) await tail;
      return source.guideWindow(query);
    },
  }, 'tv-slow-tail-runway', NOW, 0, { channels: rows, from, until }, {
    clock: () => NOW, onVisible: model => {
      const range = model.loadedRanges![0]!;
      visible.push([model.startsAt! + range.from * 60000, model.startsAt! + range.to * 60000]);
    },
  });
  try {
    for (let turn = 0; turn < 200 && visible.at(-1)?.[1] !== from + 6 * hour; turn++) await Bun.sleep(5);
    expect(visible.at(-1)).toEqual([from, from + 6 * hour]);
  } finally {
    release();
    await whole;
  }
});

test('a device that paints slowly takes the slices that arrived meanwhile in one update', async () => {
  const rows = makeChannels(2);
  const source = api(rows);
  const hour = 3_600_000;
  const from = NOW - hour, until = NOW + 26 * hour;
  const ends: number[] = [];
  let busy = 0;
  const model = await loadGuideRunway({
    ...source, guideWindowCapacity: () => ({ maxChannels: 2, maxWindowMinutes: 180 }),
    guideWindow: async query => {
      await Bun.sleep((Date.parse(query.from) - from) / hour * 4);
      return source.guideWindow(query);
    },
  }, 'tv-slow-paint-runway', NOW, 0, { channels: rows, from, until }, {
    clock: () => NOW, onVisible: partial => {
      ends.push(partial.startsAt! + partial.loadedRanges![0]!.to * 60000);
      const started = performance.now();
      while (performance.now() - started < 60) busy++;
    },
  });
  expect(ends[0]).toBe(from + 3 * hour);
  expect(ends.length).toBeLessThanOrEqual(2);
  expect(model.loadedRanges!.map(range => model.startsAt! + range.to * 60000)).toEqual([until]);
});

test('TV retains per-channel ready ranges when another slice is unavailable', async () => {
  const rows = makeChannels(2);
  const source = api(rows);
  const hour = 3_600_000;
  const from = NOW - hour, until = NOW + 5 * hour;
  const model = await loadGuideRunway({
    ...source, guideWindowCapacity: () => ({ maxChannels: 2, maxWindowMinutes: 180 }),
    guideWindow: async query => {
      const result = await source.guideWindow(query);
      return Date.parse(query.from) === from ? result : { ...result, channels: result.channels.map((row, index) =>
        index ? row : { ...row, state: 'unavailable', programmes: [] }) };
    },
  }, 'tv-mixed-coverage', NOW, 0, { channels: rows, from, until }, { clock: () => NOW });
  expect(model.channels.map(row => row.listingsLoaded)).toEqual([true, true]);
  const intervals = (id: string) => model.runwayRowCoverage.get(id)?.map(range => [
    model.startsAt! + range.from * 60000, model.startsAt! + range.to * 60000,
  ]);
  expect(intervals(rows[0]!.id)).toEqual([[from, from + 3 * hour]]);
  expect(intervals(rows[1]!.id)).toEqual([[from, from + 3 * hour], [from + 3 * hour, until]]);
});

test('a listing snapshot shares untouched rows without reading or copying the lineup', async () => {
  const model = await load('sparse-guide-snapshot', ['c1']);
  const base = guideRowsBasis(guideClockRows(model))!.base;
  let reads = 0;
  const counted = new Proxy(base, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const first = copyGuideRows(counted, true);
  const listed = guideRowById(guideClockRows(model), 'c1')!;
  first[1] = listed;
  const second = copyGuideRows(first);
  first[1] = base[1]!;
  expect(reads).toBe(0);
  expect(second).toHaveLength(15_000);
  expect(second[1]).toBe(listed);
  expect(second.slice(-2)).toEqual(base.slice(-2));
  expect(reads).toBe(2);
});

test('the guide projects failures through both its rows and its lazy rail', async () => {
  const [first, second, third] = makeChannels(3);
  const rows: Channel[] = [{ ...first!, failing: 'recently' }, { ...second!, failing: 'for_a_day' }, third!];
  const model = await loadGuide(api(rows), 0, NOW, 'channel-failures', undefined, undefined, ['c0'], { from: 600, to: 780 }, {
    clock: () => NOW, rowBudgetMs: 8,
  });
  expect(model.tuneOrder).toEqual(['c0', 'c1', 'c2']);
  expect(guideRowById(model.channels, 'c0')?.failing).toBe('recently');
  expect(guideRailAt(model.channels, 1)?.failing).toBe('for_a_day');
  expect(guideRailAt(model.channels, 2)?.failing).toBeUndefined();
});
