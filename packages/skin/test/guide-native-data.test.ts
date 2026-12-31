import { expect, test } from 'bun:test';
import { guideRowIndex, keepGuideRows, setGuideRowsBasis, type GuideChannel, type GuideRunwayModel } from '@vela/core';
import { androidGuideRowCache, androidTouchDrawingWindow, androidTVGuideDrawingWindow, appleGuidePaintRows, appleTabletGuideDrawingWindow, appleTabletGuideRead, compatibleNativeGuideListings, guideRowDelivery, guideRowInView, mergeNativeTvGuideRow, nativeCursorMoved, nativeGuideChannels, nativeGuideCommandChannel, nativeGuideIndex, nativeGuideLineup, nativeGuidePayloadRows, nativeGuidePlaybackTarget, nativeGuideRowUpdates, nativeGuideWindowStart, nativeTouchChannelCount, nativeTouchDrawingWindow, nativeTouchTimeRead, nativeTvConfirmedRow, nativeTvPaintedRow, newGuidePlaceId, settledTouchRowRunway, tvGuideDrawingWindow } from '../src/widgets/guide/native-data';
import type { GuideLook } from '../src/widgets/guide/look';
import { guideHeroSelection } from '../src/widgets/guide/focus-selection';
import { logoIdentity } from '../src/widgets/guide/logo';
import { guideReadRows } from '../src/widgets/guide/geometry';

test('Android TV carries through listings outside the confirmed priority answer for the same row', () => {
  const base = { id: 'one', logo: 'channel-logo', listed: true, programmes: [
    { id: 'earlier', at: 0, span: 30 }, { id: 'cancelled', at: 90, span: 30 }, { id: 'later', at: 240, span: 30 },
  ] } as GuideChannel;
  const runway = { ...base, logo: '', listingsLoaded: true, programmes: [
    { id: 'replacement', at: 120, span: 30 },
  ] } as GuideChannel;
  const painted = mergeNativeTvGuideRow(base, runway, [{ from: 90, to: 210 }]);
  expect(painted.programmes.map(p => p.id)).toEqual(['earlier', 'replacement', 'later']);
  expect(painted.logo).toBe('channel-logo');
});

test('Android TV selection obeys a fresh empty answer and falls back only outside its coverage', () => {
  const model = (from: number, to: number, programmes: GuideChannel['programmes']) => ({
    startsAt: 0, channels: [{ id: 'one', programmes }], ticks: [],
    runwayRowCoverage: new Map([['one', [{ from, to }]]]),
  }) as unknown as GuideRunwayModel;
  const old = model(60, 180, [
    { id: 'earlier', at: 90, span: 20 }, { id: 'cancelled', at: 120, span: 30 },
  ] as GuideChannel['programmes']);
  const fresh = model(120, 180, []);
  expect(nativeTvConfirmedRow([old, fresh], 0, 'one', 125)?.programmes).toEqual([]);
  expect(nativeTvConfirmedRow([old, fresh], 0, 'one', 95)?.programmes[0]?.id).toBe('earlier');
  expect(nativeTvConfirmedRow([old, fresh], 0, 'one', 181)).toBeUndefined();
});

test('the header names a programme from the row the TV canvas paints, not from the ordinary listings', () => {
  const row = (name: string, listingsLoaded = true) => ({ id: 'one', listed: true, listingsLoaded, programmes: [
    { id: 'slot', name, at: 120, span: 60 },
  ] }) as unknown as GuideChannel;
  const model = (channel: GuideChannel, covered = true) => ({
    startsAt: 0, channels: [channel], ticks: [],
    runwayRowCoverage: new Map(covered ? [['one', [{ from: 60, to: 240 }]]] : []),
  }) as unknown as GuideRunwayModel;
  const base = row('Renamed');
  const chosen = { channel: 'one', programme: 'slot', snapshot: undefined };
  const header = (models: GuideRunwayModel[]) =>
    guideHeroSelection([nativeTvPaintedRow(base, models, 0)], undefined, chosen)?.programme?.name;
  expect(header([model(row('Before')), model(row('Painted'))])).toBe('Painted');
  expect(header([])).toBe('Renamed');
  expect(header([model(row('Painted'), false)])).toBe('Renamed');
  expect(header([model(row('Painted', false))])).toBe('Renamed');
});

test('an Android delta formats and sends only replaced rows, even when the frame clock changes', () => {
  let formatted = 0;
  const look = { ui: {}, font: () => ({}), tone: () => { formatted++; return '#abc'; } } as unknown as GuideLook;
  const read = androidGuideRowCache(look, true, true, 6, 64, 0);
  const make = (i: number) => ({
    id: String(i), name: `Channel ${i}`, listingsLoaded: true, listed: true, logo: '',
    programmes: [{ id: String(i), at: 0, span: 30, name: 'Programme', startLabel: '8:00 PM', endLabel: '8:30 PM', tone: 1 }],
  }) as unknown as GuideChannel;
  const before = Array.from({ length: 60 }, (_, i) => make(i));
  const after = before.map((channel, i) => i < 30 ? channel : make(i));
  const sender = guideRowDelivery<ReturnType<typeof read>['row']>();
  const render = (channels: GuideChannel[], now: number) => ({
    now, ...sender.send(channels.map(channel => read(channel, 0, 60, false, undefined).row)),
  });
  const first = render(before, 2);
  expect(first.rows).toHaveLength(60);
  expect(read(before[0]!, 0, 60, false, undefined).drawing.cells[0]?.clock).toMatchObject({
    startLabel: '8:00 PM', endLabel: '8:30 PM',
  });
  expect(formatted).toBe(60);
  expect(sender.acknowledge(first.delivery, false)).toBe(false);
  const next = render(after, 3);
  expect(next.rows).toHaveLength(30);
  expect(Object.keys(next.keep)).toHaveLength(30);
  expect(formatted).toBe(90);
  expect(sender.acknowledge(next.delivery, false)).toBe(false);
  const clock = render(after, 4);
  expect(clock.rows).toHaveLength(0);
  expect(formatted).toBe(90);
  expect(sender.acknowledge(clock.delivery, true)).toBe(true);
  const full = render(after, 5);
  expect(full.base).toBe(0);
  expect(full.rows).toHaveLength(60);
  expect(formatted).toBe(90);
});

test('an Android delta resends a row reverting while a newer write may still apply', () => {
  const sender = guideRowDelivery<{ id: string; loaded: boolean }>();
  const previous = { id: 'row', loaded: false };
  const first = sender.send([previous]);
  sender.acknowledge(first.delivery, false);
  const intermediate = sender.send([{ ...previous, loaded: true }]);
  const newest = sender.send([previous]);
  expect(newest.base).toBe(first.delivery);
  expect(newest.rows).toEqual([previous]);
  expect(sender.acknowledge(newest.delivery, false)).toBe(false);
  expect(sender.acknowledge(intermediate.delivery, true)).toBe(false);
});

test('Android skips the second copy of a delivery until its rows, its frame or the view itself changes', () => {
  const sender = guideRowDelivery<{ id: string }>();
  const rows = [{ id: 'one' }, { id: 'two' }];
  expect(sender.repeats(rows, 'frame')).toBe(false);
  expect(sender.repeats([...rows], 'frame')).toBe(true);
  expect(sender.repeats(rows, 'later')).toBe(false);
  expect(sender.repeats([rows[0]!, { id: 'two' }], 'later')).toBe(false);
  expect(sender.repeats(rows.slice(0, 1), 'later')).toBe(false);
  expect(sender.repeats(rows, 'later')).toBe(false);
  const packet = sender.send(rows);
  sender.acknowledge(packet.delivery, true);
  expect(sender.repeats(rows, 'later')).toBe(false);
  sender.lost();
  expect(sender.repeats(rows, 'later')).toBe(false);
});

test('Android TV keeps a prepared row when listings arrive outside its window', () => {
  const look = { ui: {}, font: () => ({}), tone: () => '#abc' } as unknown as GuideLook;
  const prepare = androidGuideRowCache(look, false, false, 6, 64, 0, false, true);
  const channel = { id: 'row', name: 'Channel', logo: '', listed: true, listingsLoaded: true,
    programmes: [{ id: 'current', at: 0, span: 30, name: 'Programme', tone: -1 }] } as unknown as GuideChannel;
  const original = prepare(channel, 0, 60, false, undefined);
  const later = { ...channel, programmes: [...channel.programmes, { ...channel.programmes[0]!, id: 'later', at: 75 }] };
  expect(prepare(later, 0, 60, false, undefined)).toBe(original);
  expect(prepare(later, 0, 120, false, undefined)).not.toBe(original);
});

test('the wide Android touch runway keeps the paint row when a listing page changes outside its window', () => {
  const look = { ui: {}, font: () => ({}), tone: () => '#abc' } as unknown as GuideLook;
  const prepare = androidGuideRowCache(look, false, true, 6, 64, 0, false, true);
  const programme = { id: 'current', at: 0, span: 30, name: 'Programme', tone: -1 };
  const channel = { id: 'row', name: 'Channel', logo: '', listed: true, listingsLoaded: true,
    programmes: [programme] } as unknown as GuideChannel;
  const original = prepare(channel, 0, 60, false, undefined);
  const later = { ...channel, programmes: [...channel.programmes, { ...channel.programmes[0]!, id: 'later', at: 75 }] };
  expect(prepare(later, 0, 60, false, undefined)).toBe(original);
  expect(prepare({ ...later, favorite: true }, 0, 60, false, undefined)).not.toBe(original);
  expect(prepare({ ...later, programmes: [{ ...later.programmes[0]!, name: 'Updated' }] },
    0, 60, false, undefined).drawing.cells[0]?.clock?.name).toBe('Updated');
});

test('Apple TV paints the visible rows when motion reaches either end of the lineup', () => {
  expect(appleGuidePaintRows(0, 150, 9, -1)).toEqual({ start: 0, end: 64 });
  expect(appleGuidePaintRows(14991, 15000, 9, 1)).toEqual({ start: 14936, end: 15000 });
  expect(appleGuidePaintRows(0, 12, 9, -1)).toEqual({ start: 0, end: 12 });

  const up = appleGuidePaintRows(660, 15000, 9, -1);
  const down = appleGuidePaintRows(660, 15000, 9, 1);
  expect(up.start).toBeLessThan(down.start);
  for (const range of [up, down]) {
    expect(range.start).toBeLessThanOrEqual(660);
    expect(range.end).toBeGreaterThanOrEqual(669);
    expect(range.end - range.start).toBe(64);
  }
});

test('moving in a native guide counts as the viewer being there, a refresh of the same place does not', () => {
  const at = { channel: 'ch-301', minute: 1050 };
  expect(nativeCursorMoved({ channel: 'ch-302', minute: 1050 }, at)).toBe(true);
  expect(nativeCursorMoved({ channel: 'ch-301', minute: 1080 }, at)).toBe(true);
  expect(nativeCursorMoved({ ...at, press: true }, at)).toBe(true);
  expect(nativeCursorMoved({ ...at, press: false }, at)).toBe(false);
  expect(nativeCursorMoved({ channel: 'ch-301', minute: 1050.4 }, at)).toBe(false);
});

test('holding Left has the next programmes ready before the view reaches the ones it keeps in reserve', () => {
  // The view stops at the end of the outermost programme it holds: up to a two-hour film past the loaded edge.
  const longest = 120;
  for (let from = 1260; from > 360; from -= 30) {
    const held = tvGuideDrawingWindow({ from, to: from + 180, drive: 'left' }, 1440);
    expect(from - held.from).toBeGreaterThan(longest + 60);
    expect(held.to).toBe(tvGuideDrawingWindow({ from, to: from + 180 }, 1440).to);
  }
  expect(tvGuideDrawingWindow({ from: 90, to: 270, drive: 'left' }, 1440).from).toBe(0);
});

test('Apple TV keeps its raster bounds across nearby moves and clamps them to the timeline', () => {
  expect(tvGuideDrawingWindow({ from: 270, to: 450 }, 1440)).toEqual({ from: 180, to: 540 });
  expect(tvGuideDrawingWindow({ from: 300, to: 480 }, 1440)).toEqual({ from: 180, to: 540 });
  expect(tvGuideDrawingWindow({ from: 330, to: 510 }, 1440)).toEqual({ from: 180, to: 720 });
  expect(tvGuideDrawingWindow({ from: 0, to: 180 }, 200)).toEqual({ from: 0, to: 200 });
  expect(tvGuideDrawingWindow({ from: 330, to: 510 }, 1440, 120)).toEqual({ from: 180, to: 720 });
  expect(tvGuideDrawingWindow({ from: 270, to: 450 }, 1440, 120)).toEqual({ from: 0, to: 720 });
});

test('native and RN logo identities agree when a recycled row changes channel or URL', () => {
  const channel = (id: string, logo: string) => ({ id, logo, programmes: [] }) as unknown as GuideChannel;
  const a = nativeGuideChannels([channel('fox', '/fox')], 0, 60)[0]!;
  const b = nativeGuideChannels([channel('tlc', '/tlc')], 0, 60)[0]!;
  expect(a.logoKey).toBe(logoIdentity('fox', '/fox'));
  expect(b.logoKey).toBe(logoIdentity('tlc', '/tlc'));
  expect(a.logoKey).not.toBe(b.logoKey);
  expect(nativeGuideChannels([channel('fox', '')], 0, 60)[0]!.logoKey).not.toBe(a.logoKey);
});

test('10,000 native channel descriptors keep only intersecting programme geometry and stable IDs', () => {
  const programmes = [{ id: 'before', at: 0, span: 60 }, { id: 'overlap', at: 60, span: 180 }, { id: 'after', at: 240, span: 30 }];
  const rows = Array.from({ length: 10000 }, (_, i) => ({ id: `channel-${i}`, programmes })) as unknown as GuideChannel[];
  const projected = nativeGuideChannels(rows, 120, 240);
  expect(projected.length).toBe(10000);
  expect(projected[9999]!.id).toBe('channel-9999');
  expect(projected.every(row => row.cells.length === 1 && row.cells[0]!.id === 'overlap')).toBe(true);
  expect(projected[0]!.cells[0]).toEqual({ id: 'overlap', at: 60, span: 180 });
  expect(nativeGuideChannels(rows.slice(0, 1), 240, 270)[0]!.cells).toEqual([{ id: 'after', at: 240, span: 30 }]);
});

test('native lineup keeps its identity across programme loads and changes image identity on replacement', () => {
  const a = [{ id: 'fox', name: 'Fox', number: '1', logo: '/fox', programmes: [] }] as unknown as GuideChannel[];
  const first = nativeGuideLineup(a);
  const updated = [{ ...a[0]!, programmes: [{ id: 'programme' }] }] as unknown as GuideChannel[];
  expect(nativeGuideLineup(updated, first)).toBe(first);
  const changed = nativeGuideLineup([{ ...a[0]!, logo: '/new' }], first);
  expect(changed).not.toBe(first);
  expect(changed[0]!.logoKey).not.toBe(first[0]!.logoKey);
});

test('a native lineup with window logos reads artwork only in its paint rows', () => {
  const reads: number[] = [];
  const rows = Array.from({ length: 20_000 }, (_, i) => ({
    id: `channel-${i}`, name: `Channel ${i}`, number: String(i + 1), programmes: [],
    get logo() { reads.push(i); return `/logo/${i}`; },
  })) as unknown as GuideChannel[];
  const lineup = nativeGuideLineup(rows, [], true, undefined, undefined, true);
  expect(lineup).toHaveLength(20_000);
  expect(lineup[400]?.logo).toBe('');
  expect(nativeGuideLineup(rows.slice(), lineup, true, rows, undefined, true)).toBe(lineup);
  expect(reads).toHaveLength(0);
  const window = nativeGuideChannels(rows.slice(400, 405), 0, 180);
  expect(window.map(row => row.logo)).toEqual([400, 401, 402, 403, 404].map(i => `/logo/${i}`));
  expect(reads).toEqual([400, 401, 402, 403, 404]);
});

test('a shared lineup basis restricts metadata comparisons to changed listing rows', () => {
  const base = Array.from({ length: 15_000 }, (_, i) => ({
    id: `channel-${i}`, name: `Channel ${i}`, number: String(i), logo: '', group: 'Local', favorite: false,
    programmes: [],
  })) as unknown as GuideChannel[];
  const lineup = nativeGuideLineup(base, [], true);
  const loaded = base.slice();
  loaded[23] = { ...base[23]!, listingsLoaded: true };
  let inspected = 0;
  const tracked = new Proxy(loaded, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) inspected++;
      return Reflect.get(target, key, receiver);
    },
  });

  expect(nativeGuideLineup(tracked, lineup, true, base, () => new Set([23]))).toBe(lineup);
  expect(inspected).toBe(1);
  expect(nativeGuideIndex(lineup).get('channel-14999')).toBe(14999);

  loaded[23] = { ...loaded[23]!, group: 'Sports', favorite: true };
  const changed = nativeGuideLineup(loaded, lineup, true, base, () => new Set([23]));
  expect(changed).not.toBe(lineup);
  expect(changed[23]).toMatchObject({ group: 'Sports', favourite: true });
  const filtered = loaded.slice(23, 24);
  expect(nativeGuideIndex(nativeGuideLineup(filtered, changed, true)).get('channel-23')).toBe(0);
});

test('Android rail payload carries zero-percent live progress and distinguishes unknown progress', () => {
  const base = { id: 'fox', name: 'Fox', group: 'Local', favorite: true, logo: '',
    listingsLoaded: true, listed: true, nowId: 'on-air', nowProgress: 0, programmes: [] } as unknown as GuideChannel;
  const rows = [base, { ...base, id: 'tlc', nowId: '', listingsLoaded: false }];
  const [airing, pending] = nativeGuideChannels(rows, 0, 60, {});
  expect(airing?.android).toEqual({ favourite: true, group: 'Local', listed: true, unavailable: false, progress: 0 });
  expect(pending?.android?.progress).toBeNull();
  expect(nativeGuideChannels(rows, 0, 60)[0]?.android).toBeUndefined();
});

test('a listings answer reuses a 20,000-channel native lineup without walking it', () => {
  const base = Array.from({ length: 20000 }, (_, i) => ({
    id: `channel-${i}`, name: `Channel ${i}`, number: String(i), logo: '', group: i % 2 ? 'odd' : 'even', programmes: [],
  })) as unknown as GuideChannel[];
  const index = new Map(base.map((channel, i) => [channel.id, i]));
  setGuideRowsBasis(base, { base, changed: new Set(), index });
  const first = nativeGuideLineup(base);
  const updated = base.slice();
  const changed = new Set(Array.from({ length: 30 }, (_, i) => 19_968 + i));
  for (const at of changed) updated[at] = { ...updated[at]!, listed: true, listingsLoaded: true };
  let reads = 0;
  const measured = new Proxy(updated, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  setGuideRowsBasis(measured, { base, changed, index });
  const next = nativeGuideLineup(measured, first, false, base);
  expect(next).toBe(first);
  expect(nativeGuideIndex(next)).toBe(nativeGuideIndex(first));
  expect(reads).toBe(30);

  const filter = (row: GuideChannel) => row.group === 'odd';
  const before = keepGuideRows(base, 'odd', filter);
  const after = keepGuideRows(measured, 'odd', filter);
  expect(guideRowIndex(after, 'channel-19997')).toBe(9998);
  expect(after[9998]?.listingsLoaded).toBe(true);
  const filteredLineup = nativeGuideLineup(before);
  expect(nativeGuideLineup(after, filteredLineup, false, before)).toBe(filteredLineup);
  expect(keepGuideRows(base, 'odd', filter)[9998]).toBe(base[19_997]);
});

test('an expanded lineup includes the previous viewport channel at its new position', () => {
  const window = { first: 1, channel: 'news' };
  const complete = nativeGuideIndex([{ id: 'new-favourite' }, { id: 'sports' }, { id: 'news' }]);
  expect(nativeGuideWindowStart(window, complete)).toBe(2);
  expect(nativeGuideWindowStart(window, nativeGuideIndex([{ id: 'sports' }]))).toBe(1);
  expect(nativeGuideWindowStart({ first: 1 }, complete)).toBe(1);
});

test('touch preparation extends toward the fling within the timeline and a bounded margin', () => {
  const viewport = { from: 240, to: 420 };
  expect(nativeTouchDrawingWindow(viewport, 720)).toEqual({ from: 180, to: 480 });
  expect(nativeTouchDrawingWindow({ ...viewport, requestedMinute: 600 }, 720)).toEqual({ from: 180, to: 600 });
  expect(nativeTouchDrawingWindow({ ...viewport, requestedMinute: 120 }, 720)).toEqual({ from: 60, to: 480 });
  expect(nativeTouchDrawingWindow({ from: 0, to: 90, requestedMinute: -60 }, 200)).toEqual({ from: 0, to: 150 });
  expect(nativeTouchDrawingWindow({ from: 90, to: 180, requestedMinute: 240 }, 200)).toEqual({ from: 30, to: 200 });
  expect(nativeTouchDrawingWindow({ ...viewport, requestedMinute: 300 }, 720)).toEqual({ from: 180, to: 480 });
});

test('wide Android touch keeps prepared columns on both sides of a predicted edge', () => {
  expect(nativeTouchDrawingWindow({ from: 300, to: 480, requestedMinute: 660 }, 1440, true))
    .toEqual({ from: 180, to: 720 });
  expect(nativeTouchDrawingWindow({ from: 300, to: 480, requestedMinute: 180 }, 1440, true))
    .toEqual({ from: 60, to: 600 });
  expect(nativeTouchDrawingWindow({ from: 30, to: 210, requestedMinute: 240 }, 300, true))
    .toEqual({ from: 0, to: 300 });
});

test('native touch time commands keep the viewport row while channel commands still target a row', () => {
  const index = new Map([['visible', 18000], ['selected', 12]]);
  expect(nativeGuideCommandChannel(undefined, true, true, false, 'visible', 'selected', index)).toBe('');
  expect(nativeGuideCommandChannel('visible', true, true, false, '', 'selected', index)).toBe('visible');
  expect(nativeGuideCommandChannel(undefined, false, true, true, 'visible', 'selected', index)).toBe('visible');
  expect(nativeGuideCommandChannel(undefined, false, true, true, 'filtered-out', 'selected', index)).toBe('selected');
});

test('a retained guide returns focus without moving its cursor when the watch route reports another channel', () => {
  const cursor = { channel: 'channel-948', minute: 822.5 };
  expect(nativeGuidePlaybackTarget(true, 'channel-2', cursor)).toEqual({ ...cursor, retainPosition: true });
  expect(nativeGuidePlaybackTarget(false, 'channel-2', cursor)).toEqual({
    channel: 'channel-2', minute: 822.5, retainPosition: false,
  });
});

test('each guide names its own place, and only wholly visible rows count as in view', () => {
  expect(newGuidePlaceId()).not.toBe(newGuidePlaceId());
  const shown = { first: 32, last: 46 };
  expect([34, 35, 44, 45].map(row => guideRowInView(row, shown))).toEqual([false, true, true, false]);
  expect(guideRowInView(0, { first: 0, last: 14 })).toBe(true);
  expect(guideRowInView(33, { ...shown, visibleFirst: 33 })).toBe(true);
});

test('the touch guide count uses the singular label and formats large lineups', () => {
  expect(nativeTouchChannelCount(1)).toBe('1 channel');
  expect(nativeTouchChannelCount(20000)).toBe('20,000 channels');
});

test('an empty native window distinguishes unlisted channels from a gap or pending listings', () => {
  const base = { id: 'local', programmes: [], listed: true, listingsLoaded: true } as unknown as GuideChannel;
  const [gap, pending, empty, unavailable] = nativeGuideChannels([base,
    { ...base, listingsLoaded: false, listed: false },
    { ...base, listed: false },
    { ...base, listingsLoaded: false, listed: false, listingsUnavailable: true },
  ], 1080, 1260);
  expect(gap).toMatchObject({ cells: [], loaded: true, listed: true, unavailable: false });
  expect(pending).toMatchObject({ cells: [], loaded: false, listed: false, unavailable: false });
  expect(empty).toMatchObject({ cells: [], loaded: true, listed: false, unavailable: false });
  expect(unavailable).toMatchObject({ cells: [], loaded: false, listed: false, unavailable: true });
});


test('TV payload includes newly fetched rows ahead of the current viewport without walking the lineup', () => {
  const base = Array.from({ length: 20_000 }, (_, i) => ({ id: String(i), programmes: [] })) as unknown as GuideChannel[];
  const index = nativeGuideIndex(base);
  const fresh = base.slice();
  const changed = new Set([80, 100, 114, 400]);
  for (const at of changed) fresh[at] = { ...base[at]!, programmes: [{ id: 'listed', at: 0, span: 60 }] as GuideChannel['programmes'] };
  let reads = 0;
  const tracked = new Proxy(fresh, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  setGuideRowsBasis(tracked, { base, changed, index });
  expect(nativeGuidePayloadRows(base, tracked, index, 100, 103, true)).toEqual([
    fresh[100], base[101], base[102], fresh[80], fresh[114],
  ]);
  expect(reads).toBe(10);
  expect(nativeGuidePayloadRows(base, tracked, index, 100, 103, false)).toEqual([fresh[100], base[101], base[102]]);
});


test('TV payload resends an unacknowledged row and a row reverting while a newer write is in flight', () => {
  const confirmed = new Map([['first', 'old'], ['steady', 'steady']]);
  const current = new Map([['first', 'old'], ['steady', 'steady'], ['new', 'listed']]);
  const pending = new Map([['first', 'newer'], ['new', 'listed']]);
  expect([...nativeGuideRowUpdates(current, confirmed, [pending])]).toEqual([['first', 'old'], ['new', 'listed']]);
  expect([...nativeGuideRowUpdates(current, confirmed, [])]).toEqual([['new', 'listed']]);
});


test('a remote preloads row runway, then narrows the channel set for time movement', () => {
  expect(guideReadRows(207, 15_000, 5, 0, 0, 'rest')).toEqual({ start: 180, end: 278 });
  expect(guideReadRows(207, 15_000, 5, 0, 0, 'down')).toEqual({ start: 188, end: 286 });
  expect(guideReadRows(207, 15_000, 5, 0, 0, 'up')).toEqual({ start: 130, end: 226 });
  expect(guideReadRows(207, 15_000, 5, 0, 0, 'right')).toEqual({ start: 196, end: 218 });
  expect(guideReadRows(2, 8, 5, 0, 0, 'up')).toEqual({ start: 0, end: 8 });
});

test('Android time flings read beyond the predicted edge and keep a bucket on reversal', () => {
  expect(nativeTouchTimeRead({ from: 540, to: 660, requestedMinute: 810 }, 'right'))
    .toEqual({ from: 360, to: 1260 });
  expect(nativeTouchTimeRead({ from: 570, to: 690, requestedMinute: 835 }, 'right'))
    .toEqual({ from: 360, to: 1260 });
  expect(nativeTouchTimeRead({ from: 540, to: 660, requestedMinute: 450 }, 'left'))
    .toEqual({ from: 0, to: 900 });
});

test('TV paints three-hour buckets with a six-hour runway and one-hour reversal margin', () => {
  const window = { from: 450, to: 620 };
  expect(androidTVGuideDrawingWindow({ ...window, drive: 'right' }, 1440)).toEqual({ from: 360, to: 1080 });
  expect(androidTVGuideDrawingWindow({ ...window, drive: 'left' }, 1440)).toEqual({ from: 0, to: 720 });
  expect(androidTVGuideDrawingWindow({ from: 1300, to: 1430, drive: 'right' }, 1440)).toEqual({ from: 1080, to: 1440 });
  expect(androidTVGuideDrawingWindow({ ...window, drive: 'rest' }, 1440)).toEqual({ from: 360, to: 720 });
});

test('Android TV can paint an extended day before the guide chrome updates', () => {
  const rendered = { startsAt: 100, minutes: 1440, day: 0 };
  const extended = { ...rendered, minutes: 2880 };
  expect(compatibleNativeGuideListings(rendered, extended, true)).toBe(extended);
  expect(compatibleNativeGuideListings(rendered, extended, false)).toBeNull();
  expect(compatibleNativeGuideListings(extended, rendered, true)).toBeNull();
  expect(compatibleNativeGuideListings(rendered, { ...extended, startsAt: 0 }, true)).toBeNull();
  expect(compatibleNativeGuideListings(rendered, { ...extended, day: 1 }, true)).toBeNull();
});

test('Android touch paints both directions from a standing or moved viewport', () => {
  expect(androidTouchDrawingWindow({ from: 720, to: 900 }, 1440)).toEqual({ from: 450, to: 1170 });
  expect(androidTouchDrawingWindow({ from: 735, to: 915 }, 1440)).toEqual({ from: 450, to: 1170 });
  expect(androidTouchDrawingWindow({ from: 20, to: 80 }, 120)).toEqual({ from: 0, to: 120 });
});

test('iPad prepares one extra rightward guide bucket before the first fling', () => {
  const viewport = { from: 540, to: 660 };
  const read = appleTabletGuideRead(viewport, 1440);
  expect(read).toEqual({ from: 360, to: 1080, near: { from: 360, to: 900, blockMinutes: 180 } });
  expect(appleTabletGuideRead({ from: 570, to: 690 }, 1440)).toEqual(read);
  expect(appleTabletGuideDrawingWindow(viewport, 1440)).toEqual({ from: 480, to: 900 });
  expect(appleTabletGuideDrawingWindow({ ...viewport, requestedMinute: 780 }, 1440)).toEqual({ from: 480, to: 1020 });
  expect(appleTabletGuideRead(viewport, 960).to).toBe(960);
  expect(appleTabletGuideDrawingWindow(viewport, 840).to).toBe(840);
});

test('the native lineup delivers favourite changes without requiring a logo or programme window', () => {
  const ordinary = { id: 'one', name: 'News', number: '1', logo: '', favorite: false } as GuideChannel;
  const initial = nativeGuideLineup([ordinary]);
  expect(initial[0]?.favourite).toBe(false);
  const starred = { ...ordinary, favorite: true };
  const next = nativeGuideLineup([starred], initial, false, [ordinary], () => new Set([0]));
  expect(next).not.toBe(initial);
  expect(next[0]).toMatchObject({ favourite: true, logo: '', logoKey: initial[0]!.logoKey });
  expect(nativeGuideLineup([{ ...starred }], next)).toBe(next);
});

test('wide touch runway requires the host capability and a settled, full guide', () => {
  const wide = { capable: true };
  expect(settledTouchRowRunway({ ...wide, moving: false, drive: null })).toBe(true);
  expect(settledTouchRowRunway({ ...wide, drive: 'rest' })).toBe(true);
  expect(settledTouchRowRunway({ ...wide, moving: true, drive: null })).toBe(false);
  expect(settledTouchRowRunway({ ...wide, drive: 'right' })).toBe(false);
  expect(settledTouchRowRunway({ ...wide, drive: 'down', moving: false })).toBe(false);
  expect(settledTouchRowRunway({ ...wide, small: true })).toBe(false);
  expect(settledTouchRowRunway({ ...wide, compact: true })).toBe(false);
  expect(settledTouchRowRunway({ ...wide, nowList: true })).toBe(false);
  expect(settledTouchRowRunway({ moving: false })).toBe(false);
});

test('the native lineup delivers and clears failure marks without a programme window', () => {
  const ordinary = { id: 'one', name: 'News', number: '1', logo: '', favorite: false } as GuideChannel;
  const initial = nativeGuideLineup([ordinary]);
  const failing = { ...ordinary, failing: 'recently' as const };
  const next = nativeGuideLineup([failing], initial, false, [ordinary], () => new Set([0]));
  expect(next[0]?.failing).toBe('recently');
  expect(nativeGuideLineup([{ ...failing }], next)).toBe(next);
  const recovered = nativeGuideLineup([ordinary], next, false, [failing], () => new Set([0]));
  expect(recovered).toEqual(initial);
});
