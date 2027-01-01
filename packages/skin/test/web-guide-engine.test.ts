import { expect, test } from 'bun:test';
import { firstEndingAfter, GuideEngine, mergeRow } from '../src/widgets/guide/web/engine';
import type { NativeGuideProps } from '../src/widgets/guide/native-grid';
import { GuidePainter } from '../src/widgets/guide/web/paint';
import { guideChannelFailures } from '../src/widgets/guide/channel-failure';
import { guideProgrammeColours } from '../src/widgets/guide/contrast';
import { resolveUi } from '../src/resolve/ui';
import type { GuideLook } from '../src/widgets/guide/look';
import { guideChannelStar } from '../src/widgets/guide/channel-star';
import type { RowDrawing } from '../src/widgets/guide/drawing';

type Data = NativeGuideProps['data'];
const epoch = 30000 * 60_000;
const channels = Array.from({ length: 30 }, (_, i) => ({
  id: `c${i}`, name: `Channel ${i}`, number: String(i), logo: '', logoKey: '', favourite: false,
}));
const slot = (id: string, at: number, span = 30) => ({ id, at, span });
const raw = (id: string, cells: Data['rows'][number]['cells'], loaded = true, listed = true) => ({
  ...channels[Number(id.slice(1))]!, cells, loaded, listed, unavailable: false,
});
function drawing(channelId: string, cells: Data['rows'][number]['cells'], from = 0, to = 240): RowDrawing {
  return {
    channelId, originX: from * 4, width: (to - from) * 4, height: 72, radius: 8,
    colours: { background: '#000', surface: '#000', cell: '#fff', live: '#fff', liveEdge: '#fff',
      edge: '#fff', fill: '#fff', accent: '#fff', ink: '#fff', secondary: '#fff' },
    font: 'sans-serif', boldFont: 'sans-serif', titleSize: 14, detailSize: 12,
    cells: cells.map(cell => ({ id: cell.id, x: cell.at * 4, width: cell.span * 4, airing: false,
      elapsed: 0, title: cell.id, label: cell.id, tone: '', detail: '' })),
  };
}
function payload(rows: Data['rows'], startsAt = epoch, minutes = 1440, from = 0, to = 240): Data {
  return { startsAt, minutes, now: 60, scale: 4, row: 72, rail: 288, emptyLabel: 'No listings',
    logoStar: guideChannelStar, favouriteLabel: 'favourite',
    ticks: [], dayLabel: 'Today', nowLabel: '1:00 AM', chrome: {
      background: '#000', surface: '#000', rail: '#000', railOn: '#000', separator: '#000',
      logo: '#000', ink: '#fff', secondary: '#fff', accent: '#fff', now: '#fff',
    },
    rows, drawings: rows.map(row => drawing(row.id, row.cells, from, to)), loadedRanges: [{ from, to }],
  };
}
function engine() {
  const guide = new GuideEngine();
  guide.setChannels(channels);
  guide.setData(payload(channels.map(channel => raw(channel.id, [
    slot('previous', 0, 30), slot('current', 30, 90), slot('next', 120, 30),
  ]))));
  guide.resize(1008, 404);
  guide.setCommand({ serial: 0, channel: 'c0', minute: 60, left: 30, focus: true, startsAt: epoch });
  return guide;
}

test('a partial response and overlapping day window retain previously painted cells', () => {
  const first = [slot('before-window', 30, 90), slot('original', 120)];
  const row = mergeRow(undefined, raw('c0', first), drawing('c0', first), 30000, 4);
  const partial = [slot('new', 150)];
  const next = mergeRow(row, raw('c0', partial, false), drawing('c0', partial, 60, 180), 30000, 4);
  expect(next.cells.map(cell => cell.id)).toEqual(['before-window', 'original', 'new']);
  const confirmed = mergeRow(next, raw('c0', partial), drawing('c0', partial, 60, 180), 30000, 4,
    [{ from: 60, to: 180 }]);
  expect(confirmed.cells.map(cell => cell.id)).toEqual(['before-window', 'new']);
  expect(firstEndingAfter(confirmed.ends, 30120)).toBe(1);
});

test('a complete empty window removes cancelled cells even if the channel has listings elsewhere', () => {
  const original = [slot('cancelled', 120), slot('outside', 180)];
  const row = mergeRow(undefined, raw('c0', original), drawing('c0', original), 30000, 4);
  const revised = mergeRow(row, raw('c0', []), drawing('c0', [], 60, 180), 30000, 4,
    [{ from: 60, to: 180 }]);
  expect(revised.cells.map(cell => cell.id)).toEqual(['outside']);
});

test('a late listing applies to the pending key step, and lookahead cannot jump selection', () => {
  const guide = engine();
  guide.setData(payload([raw('c0', [], false)], epoch, 1440, 240, 300));
  guide.setCommand({ serial: 1, channel: 'c0', minute: 270, left: 210, focus: true });
  guide.keyDown('ArrowRight', 10);
  guide.keyUp('ArrowRight');
  expect(guide.minute).toBe(270);
  expect(guide.requested).toBe(330);
  guide.setData(payload([raw('c0', [slot('late', 330)])], epoch, 1440, 300, 390));
  expect(guide.minute).toBe(330);
  expect(guide.cell()?.id).toBe('late');
  guide.keyDown('ArrowRight', 110);
  guide.advance(310, 16);
  const held = guide.minute;
  const lookahead = guide.requested;
  expect(lookahead).toBeGreaterThan(held);
  guide.setData(payload([raw('c0', [slot('ahead', 360, 300)])], epoch, 1440, 300, 660));
  expect(guide.minute).toBe(held);
});

test('a held direction glides at frame cadence after the immediate first step', () => {
  const guide = engine();
  guide.keyDown('ArrowDown', 10);
  expect(guide.channel?.id).toBe('c1');
  guide.keyDown('ArrowDown', 100);
  expect(guide.channel?.id).toBe('c1');
  for (let time = 150; time < 650; time += 16) guide.advance(time, 16);
  expect(guide.channel?.id).toBe('c5');
  expect(guide.y).toBeGreaterThan(250);
  guide.keyUp('ArrowDown');
  const offset = guide.y;
  guide.advance(800, 16);
  expect(guide.y).toBe(offset);
});

test('an archive prepend retains the absolute selection and scroll position', () => {
  const guide = engine();
  guide.setData(payload([], epoch - 1440 * 60_000, 2880, 1410, 1680));
  expect(guide.minute).toBe(1500);
  expect(guide.x / guide.scale).toBe(1470);
  expect(guide.cell()?.id).toBe('current');
});

test('native wheel offsets do not jump back to the last selected channel on a listing update', () => {
  const guide = engine();
  guide.scroll(700, 31 * 72);
  const before = guide.y;
  guide.setData(payload([], epoch, 1440, 180, 360));
  expect(guide.y).toBe(before);
  expect(guide.window().first).toBeGreaterThan(20);
  expect(guide.channel?.id).toBe('c0');
});

test('a five-second glide at 20,000 channels leaves listings in every visible row', () => {
  const guide = engine();
  guide.setChannels(Array.from({ length: 20_000 }, (_, i) => ({
    id: `c${i}`, name: `Channel ${i}`, number: String(i + 1), logo: '', logoKey: '', favourite: false,
  })));
  guide.setData(payload(guide.channels.slice(0, 60).map(channel => ({
    ...channel, loaded: true, listed: true, unavailable: false,
    cells: Array.from({ length: 36 }, (_, i) => slot(`${channel.id}:${i}`, i * 30)),
  })), epoch, 1440, 0, 1080));
  const frame = 1000 / 60;
  let elapsed = 0;
  for (const direction of ['ArrowDown', 'ArrowRight'] as const) {
    guide.keyDown(direction, elapsed);
    for (let i = 1; i <= 300; i++) {
      const before = direction === 'ArrowDown' ? guide.y : guide.x;
      guide.advance(elapsed + i * frame, frame);
      const after = direction === 'ArrowDown' ? guide.y : guide.x;
      if (i > 10) expect(after).toBeGreaterThan(before);
      const { first, last, from, to } = guide.window();
      for (let row = first; row < last; row++) expect(guide.pending(row, from, to)).toBe(false);
      expect(guide.cell()).toBeDefined();
    }
    guide.keyUp(direction);
    elapsed += 5000;
    const { x, y } = guide;
    guide.advance(elapsed + frame, frame);
    expect({ x: guide.x, y: guide.y }).toEqual({ x, y });
  }
});

test('lineup metadata and a retained focus request do not cancel a glide', () => {
  const guide = engine();
  guide.keyDown('ArrowDown', 10);
  guide.advance(360, 16);
  const { y, index } = guide;
  guide.setChannels(channels.map(channel => ({ ...channel, logo: 'updated.png' })));
  guide.setCommand({ serial: 1, channel: 'c0', minute: 60, focus: true, retainPosition: true });
  guide.advance(376, 16);
  expect(guide.index).toBeGreaterThanOrEqual(index);
  expect(guide.y).toBeGreaterThan(y);
});

test('a preceding-day listing can complete a pending left press across the prepend', () => {
  const guide = engine();
  guide.setCommand({ serial: 1, channel: 'c0', minute: 10, left: 0, focus: true });
  guide.keyDown('ArrowLeft', 0);
  guide.keyUp('ArrowLeft');
  expect(guide.requested).toBeCloseTo(-0.01);
  expect(guide.waitingForStep).toBe(true);
  guide.resize(900, 404);
  guide.setData(payload([raw('c0', [slot('late', 1410)])], epoch - 1440 * 60_000, 2880, 1410, 1440));
  expect(guide.cell()?.id).toBe('late');
  expect(guide.minute).toBeCloseTo(1439.99);
  expect(guide.waitingForStep).toBe(false);
});

test('detented wheel input accumulates from the last target and settles at its requested offset', () => {
  const guide = engine();
  guide.wheel(0, 100);
  guide.advance(16, 16);
  expect(guide.y).toBeGreaterThan(0);
  expect(guide.y).toBeLessThan(100);
  guide.wheel(0, 100);
  for (let at = 32; at <= 1000; at += 16) guide.advance(at, 16);
  expect(guide.y).toBe(200);
  expect(guide.moving).toBe(false);
});

test('an opening guide replaces a confirmed gap with an airing row at the landing minute', () => {
  for (const minute of [0, 60, 720, 1430]) {
    const guide = new GuideEngine();
    guide.setChannels(channels);
    guide.resize(1008, 404);
    const airing = raw('c2', [slot('on-air', minute)]);
    guide.setData(payload([raw('c0', [], false), raw('c1', []), airing], epoch, 1440, minute, minute + 30));
    guide.setCommand({ serial: 0, channel: 'c0', minute, focus: false, openOnAiring: true });
    expect(guide.waitingForOpening).toBe(true);
    expect(guide.channel?.id).toBe('c0');

    guide.setData(payload([raw('c0', []), raw('c1', []), airing], epoch, 1440, minute, minute + 30));
    expect(guide.waitingForOpening).toBe(false);
    expect(guide.channel?.id).toBe('c2');
    expect(guide.cell()?.id).toBe('on-air');
    expect(guide.y).toBe(0);
  }
});

test('an explicit return restores the programme while retaining the wheel position', () => {
  const guide = engine();
  guide.scroll(350, 150);
  expect(guide.setCommand({ serial: 0, channel: 'c0', minute: 60, focus: true })).toBe(false);
  expect([guide.x, guide.y]).toEqual([350, 150]);
  guide.setCommand({ serial: 1, channel: 'c3', minute: 120, focus: true, retainPosition: true, restoreSelection: true });
  expect(guide.channel?.id).toBe('c3');
  expect(guide.cell()?.id).toBe('next');
  expect([guide.x, guide.y]).toEqual([350, 150]);
});

test('text zoom resizes the rows and ruler around the same containing row', () => {
  const guide = engine();
  guide.scroll(guide.x, guide.rowHeight * 2.25);
  const { first } = guide.window();
  const row = guide.rowHeight;
  const ruler = guide.ruler;
  guide.resize(guide.width, guide.height, 2);
  expect(guide.window().first).toBe(first);
  expect(guide.y).toBe(row * 4.5);
  expect(guide.rowHeight).toBe(row * 2);
  expect(guide.ruler).toBe(ruler * 2);
});

test('lineup stream web selection keeps its screen height and time across insertion and removal', () => {
  const guide = engine();
  guide.setCommand({ serial: 1, channel: 'c10', minute: 110, left: 60, focus: true });
  guide.scroll(240, 8 * guide.rowHeight + 17);
  const screenY = guide.index * guide.rowHeight - guide.y;
  const x = guide.x;
  const inserted = [...channels.slice(0, 9), { ...channels[0]!, id: 'new' }, ...channels.slice(9)];
  guide.setChannels(inserted);
  expect(guide.channel?.id).toBe('c10');
  expect(guide.index * guide.rowHeight - guide.y).toBe(screenY);
  expect([guide.x, guide.minute]).toEqual([x, 110]);
  guide.setChannels(inserted.filter(channel => channel.id !== 'c10' && channel.id !== 'c11'));
  expect(guide.channel?.id).toBe('c9');
  expect(guide.index * guide.rowHeight - guide.y).toBe(screenY);
  expect([guide.x, guide.minute]).toEqual([x, 110]);
});

test('the web rail can mark a favourite before listings arrive and accepts a cleared mark', () => {
  const engine = new GuideEngine();
  const channel = { ...channels[0]!, favourite: true };
  engine.setChannels([channel]);
  expect(engine.favourite(channel)).toBe(true);
  const unloaded = raw(channel.id, [], false);
  engine.setData(payload([unloaded]));
  expect(engine.favourite(channel)).toBe(true);
  engine.setData(payload([{ ...unloaded, android: { favourite: false, group: '', listed: false, unavailable: false, progress: null } }]));
  expect(engine.favourite(channel)).toBe(false);
});

test('adding or removing a reminder refreshes the cached cell without changing its title', () => {
  const slots = [slot('later', 120)];
  const row = raw('c0', slots);
  const paint = drawing('c0', slots);
  const original = mergeRow(undefined, row, paint, 0, 4);
  const withBell = { ...paint, cells: paint.cells.map(cell => ({ ...cell, reminder: true })) };
  const marked = mergeRow(original, row, withBell, 0, 4);
  expect(marked).not.toBe(original);
  expect(marked.cells[0]).toMatchObject({ title: 'later', reminder: true });
  const cleared = mergeRow(marked, row, paint, 0, 4);
  expect(cleared).not.toBe(marked);
  expect(cleared.cells[0]?.reminder).toBeUndefined();
});

test.each([false, true])('the web painter replaces the rail subtitle and keeps the logo sign, RTL %p', rtl => {
  const guide = engine();
  const ui = resolveUi(undefined);
  const { railOn } = guideProgrammeColours(ui);
  const channelFailures = guideChannelFailures(ui, ui.page, railOn);
  const rows = [
    { ...raw('c0', [slot('current', 30, 90)]), android: { progress: 50, group: '', favourite: false, listed: true, unavailable: false } },
    raw('c1', []), raw('c2', [], true, false),
  ];
  guide.setData({ ...payload(rows), channelFailures });
  const lineup = channels.slice(0, 3).map((channel, index) => ({ ...channel, group: index === 1 ? 'Documentaries' : '' }));
  guide.setChannels(lineup.map((channel, index) => index === 0 ? { ...channel, failing: 'recently' }
    : index === 1 ? { ...channel, failing: 'for_a_day' } : channel));

  let currentX = 0;
  const signs: { glyph: string; ink: string; x: number }[] = [];
  const subtitles: { text: string; ink: string; font: string }[] = [];
  const fills: string[] = [];
  let bars = 0;
  const context = new Proxy({
    fillStyle: '',
    font: '',
    translate(x: number) { currentX = x; },
    measureText(value: string) { return { width: value.length * 6 }; },
    fill() { fills.push(this.fillStyle); },
    fillRect(x: number, _y: number, _w: number, h: number) {
      if (x === 140 && h === 2 && this.fillStyle === ui.track) bars++;
    },
    fillText(glyph: string) {
      if (glyph === '!') signs.push({ glyph, ink: this.fillStyle, x: currentX });
      if (['Failed recently', 'Down over a day', 'No listings', 'Documentaries'].includes(glyph)) {
        subtitles.push({ text: glyph, ink: this.fillStyle, font: this.font });
      }
    },
  }, { get(target, key) { return Reflect.get(target, key) ?? (() => {}); } });
  const canvas = { ownerDocument: { createElement: () => ({ getContext: () => context }) } } as unknown as HTMLCanvasElement;
  const painter = new GuidePainter(canvas, context as unknown as CanvasRenderingContext2D, () => {});
  painter.prepare({ ui, rail: ui.page, railOn, track: ui.track, inkQuiet: ui.inkQuiet,
    font: () => ({ fontFamily: 'sans-serif' }) } as unknown as GuideLook);
  painter.setLayout(rtl, 1);
  expect(painter.paint(guide, 1)).toBe(true);
  const x = 70 + (rtl ? 58 - 3 - 6 : 3 + 6);
  expect(signs).toEqual([
    { glyph: '!', ink: channelFailures.recently.ink, x },
    { glyph: '!', ink: channelFailures.for_a_day.ink, x },
  ]);
  expect(fills.filter(fill => fill === ui.highlight || fill === ui.live)).toEqual([ui.highlight, ui.live]);
  expect(subtitles).toContainEqual({ text: 'Failed recently', ink: channelFailures.recently.railOnInk, font: '400 12px sans-serif' });
  expect(subtitles).toContainEqual({ text: 'Down over a day', ink: channelFailures.for_a_day.railInk, font: '400 12px sans-serif' });
  expect(subtitles).toContainEqual({ text: 'No listings', ink: ui.inkQuiet, font: '400 12px sans-serif' });
  expect(subtitles.some(({ text }) => text === 'Documentaries')).toBe(false);
  expect(bars).toBe(0);

  // Warm the row images, then clear the failure without changing the listing or viewport.
  expect(painter.paint(guide, 1)).toBe(true);
  guide.setChannels(lineup);
  subtitles.length = 0;
  signs.length = 0;
  expect(painter.paint(guide, 1)).toBe(true);
  expect(signs).toEqual([]);
  expect(subtitles).toContainEqual({ text: 'Documentaries', ink: ui.inkQuiet, font: '400 12px sans-serif' });
  expect(bars).toBe(1);
});
