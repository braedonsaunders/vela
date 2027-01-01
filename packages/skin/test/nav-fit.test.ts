// A navigation row kept to one line (`fit: 'nav'`): which destinations leave for More, the copy
// that measures the row, the bindings documents read, and the skins whose top bars use it.
import { describe, expect, test } from 'bun:test';
import { fitKey, hasNavFit, initialNavOverflow, measureCopy, measuredNavOverflow, navFitMeasurements, navMenuFrame, navOverflow, navSelectionOffset, sameOverflow, type FitItem, type NavFitCell } from '../src/nav-fit';
import { holds, resolveDocument, type RNode } from '../src/resolve';
import { accessor, type Env } from '../src/vocabulary';
import { navItem } from '../src/resolve/vela-base/shell';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import broadcast from '@vela/protocol/fixtures/skins/broadcast/document';
import jellytwin from '@vela/protocol/fixtures/skins/jellytwin/document';
import kids from '@vela/protocol/fixtures/skins/kids/document';
import latenight from '@vela/protocol/fixtures/skins/latenight/document';
import lounge from '@vela/protocol/fixtures/skins/lounge/document';
import mochi from '@vela/protocol/fixtures/skins/mochi/document';
import type { SkinDocument } from '@vela/protocol/skin';

// A row laid out from 6px padding with a 4px gap: Home, five libraries, More, Search.
function laidOut(widths: [string | null, number][], padding = 6, gap = 4) {
  const items: FitItem[] = widths.map(([key, width]) => ({ key, width }));
  const row = widths.reduce((total, [, width]) => total + width, padding * 2) + gap * (widths.length - 1);
  return { items, row, gap };
}
const bar = laidOut([['home', 80], ['movies', 90], ['shows', 100], ['world', 140], ['live', 80], ['books', 80], ['more', 90], [null, 110]]);

describe('navOverflow', () => {
  test('a row that fits without More keeps every destination', () => {
    const withoutMore = bar.row - 90 - 4;
    expect(navOverflow(withoutMore, bar.row, bar.gap, bar.items)).toEqual([]);
    expect(navOverflow(2000, bar.row, bar.gap, bar.items)).toEqual([]);
  });

  test('destinations leave from the end, last first, making room for More and Search', () => {
    // Home, Movies, Shows, More, Search: 6 + 80 + 90 + 100 + 90 + 110 + 4 gaps of 4 + 6 = 498.
    expect(navOverflow(498, bar.row, bar.gap, bar.items)).toEqual(['world', 'live', 'books']);
    expect(navOverflow(496, bar.row, bar.gap, bar.items)).toEqual(['shows', 'world', 'live', 'books']);
    // Just short of every destination without More: More (90) needs Books' and Live's room.
    expect(navOverflow(bar.row - 96, bar.row, bar.gap, bar.items)).toEqual(['live', 'books']);
  });

  test('sub-pixel layout does not push out a tab that fits', () => {
    expect(navOverflow(497.4, bar.row, bar.gap, bar.items)).toEqual(['world', 'live', 'books']);
  });

  test('keeps Calendar at its measured width and moves trailing destinations into More', () => {
    const calendarBar = laidOut([['home', 60], ['movies', 68], ['shows', 82], ['@vela/calendar', 80],
      ['world', 120], ['live', 80], ['more', 70]]);
    expect(navOverflow(388, calendarBar.row, calendarBar.gap, calendarBar.items)).toEqual(['world', 'live']);
    expect(navOverflow(376, calendarBar.row, calendarBar.gap, calendarBar.items)).toEqual(['@vela/calendar', 'world', 'live']);
  });

  test('a crowded dial reserves room for More and keeps the active tail destination reachable', () => {
    const crowded = laidOut([
      ['home', 100], ['movies', 110], ['shows', 135], ['@vela/calendar', 141], ['adult', 101],
      ['music', 99], ['books', 99], ['audiobooks', 176], ['live', 122], ['sports', 112], ['games', 110],
      ['photos', 114], ['podcasts', 130], ['more', 103],
    ], 0, 2);
    const out = navOverflow(1180, crowded.row, crowded.gap, crowded.items);
    expect(out).toEqual(['live', 'sports', 'games', 'photos', 'podcasts']);
    const env = { navOut: out, section: 'sports' } as Env;
    expect(accessor('nav.moreOn')!({ index: 0 }, env)).toBe('true');
  });

  test('Home always stays, however little room there is', () => {
    expect(navOverflow(10, bar.row, bar.gap, bar.items)).toEqual(['movies', 'shows', 'world', 'live', 'books']);
  });

  test('keeps the startup overflow until every current cell reports', () => {
    const cells = bar.items.map(({ key }, index) => ({ id: String(index), key }));
    const widths = new Map(cells.slice(0, 2).map(({ id }, index) => [id, bar.items[index]!.width!]));
    expect(measuredNavOverflow(498, bar.row, bar.gap, cells, widths, false)).toBeUndefined();
    for (const [index, { id }] of cells.entries()) widths.set(id, bar.items[index]!.width!);
    widths.set('removed', 2000);
    expect(measuredNavOverflow(498, bar.row, bar.gap, cells, widths, false)).toEqual(['world', 'live', 'books']);
    expect(measuredNavOverflow(0, bar.row, bar.gap, cells, widths, true)).toBeUndefined();
  });

  test('a retained Late Night row still fits after reconnecting without new cell layouts', () => {
    const labels = laidOut([
      ['home', 106], ['movies', 132], ['shows', 156], ['calendar', 156],
      ['music', 118], ['live', 144], ['sports', 131], ['more', 96],
    ], 0, 3);
    const cells = labels.items.map(({ key }, index) => ({ id: String(index), key }));
    const layout = navFitMeasurements();
    layout.room(1277);
    layout.row(labels.row);
    layout.expect(cells, labels.gap);
    for (const [index, cell] of cells.entries()) layout.item(cell.id, labels.items[index]!.width!);
    expect(layout.overflow()).toEqual([]);

    layout.room(0);
    layout.row(0);
    layout.expect(cells.map(cell => ({ ...cell })), labels.gap);
    expect(layout.overflow()).toEqual([]);

    const withoutSports = cells.filter(cell => cell.key !== 'sports');
    layout.expect(withoutSports, labels.gap);
    layout.row(labels.row - 134);
    expect(layout.overflow()).toEqual([]);
    layout.expect(cells, labels.gap);
    layout.row(labels.row);
    expect(layout.overflow()).toEqual(['sports']);
    layout.item('6', 131);
    expect(layout.overflow()).toEqual([]);
  });

  test('narrowing a measured row makes More available even if a re-enabled library has no layout report', () => {
    const labels = laidOut([
      ['home', 170], ['movies', 210], ['shows', 240], ['world', 245],
      ['books', 180], ['more', 95], [null, 150],
    ]);
    const cells: NavFitCell[] = labels.items.map(({ key }, index) => ({ id: String(index), key }));
    const widths = new Map(cells.map(({ id }, index) => [id, labels.items[index]!.width!]));
    const disabled = cells.filter(({ key }) => key !== 'books');
    widths.delete('4');
    expect(measuredNavOverflow(2300, labels.row - 180 - labels.gap, labels.gap, disabled, widths, false)).toEqual([]);
    expect(measuredNavOverflow(950, labels.row, labels.gap, cells, widths, true)).toEqual(['shows', 'world', 'books']);
    widths.set('4', 180);
    expect(measuredNavOverflow(950, labels.row, labels.gap, cells, widths, true)).toEqual(['world', 'books']);
    expect(measuredNavOverflow(2300, labels.row, labels.gap, cells, widths, true)).toEqual([]);
  });

  test('a wider label only needs a fresh width for that cell and the row', () => {
    const cells = bar.items.map(({ key }, index) => ({ id: String(index), key }));
    const widths = new Map(cells.map(({ id }, index) => [id, bar.items[index]!.width!]));
    expect(measuredNavOverflow(740, bar.row, bar.gap, cells, widths, true)).toEqual([]);
    widths.set('1', 180);
    expect(measuredNavOverflow(740, bar.row + 90, bar.gap, cells, widths, true)).toEqual(['live', 'books']);
  });

  test('nothing measured or no room yet reports nothing out', () => {
    expect(navOverflow(500, 0, 0, [])).toEqual([]);
    expect(navOverflow(0, bar.row, bar.gap, bar.items)).toEqual([]);
  });

  test('an item not laid out (display: none, reported at width 0) is left out of the row', () => {
    const shown = laidOut([['home', 80], ['movies', 90], ['more', 60]]);
    const hidden = [{ key: 'tv', width: 0 }, ...shown.items];
    expect(navOverflow(shown.row - 64, shown.row, shown.gap, hidden)).toEqual([]);
    expect(navOverflow(shown.row - 66, shown.row, shown.gap, hidden)).toEqual(['movies']);
  });

  test('answers compare by their keys in order', () => {
    expect(sameOverflow(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameOverflow(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameOverflow([], ['a'])).toBe(false);
  });
});

test('the fitted destination menu opens below the trigger and within title-safe edges', () => {
  const viewport = { width: 1280, height: 720, insets: { left: 35, right: 35, bottom: 25 } };
  expect(navMenuFrame(viewport, { right: 944, bottom: 91 }, 320)).toEqual({ left: 43, right: 336, top: 91, bottom: 33 });
  expect(navMenuFrame(viewport, { right: 210, bottom: 91 }, 320).right).toBe(917);
  expect(navMenuFrame(viewport, { right: 1280, bottom: 700 }, 320)).toMatchObject({ right: 43, top: 643 });
});

describe('the measuring copy', () => {
  const pill = (resolveDocument(lounge, 1440).shell! as RNode);
  const row = find(pill, node => node.kind === 'box' && node.fit === 'nav') as Extract<RNode, { kind: 'box' }>;

  test('lays the row out at natural width, always drawn, never named or pressed', () => {
    const copy = measureCopy({ ...row, base: { style: { ...row.base.style, flex: '1', width: '100%', 'overflow-x': 'auto', position: 'absolute' } } });
    expect(copy.fit).toBeUndefined();
    expect(copy.when).toEqual([]);
    expect(copy.press).toBeUndefined();
    expect(copy.id).toBeUndefined();
    expect(copy.base.style).toMatchObject({ 'flex-shrink': '0', display: 'flex', 'flex-direction': 'row' });
    for (const rowName of ['flex', 'width', 'max-width', 'overflow-x', 'position']) expect(copy.base.style[rowName]).toBeUndefined();
  });

  test('items are keyed by destination, More, or nothing', () => {
    const more = find(row, node => node.navMore === true)!;
    expect(fitKey(more, undefined)).toBe('more');
    expect(fitKey(row, { action: 'home', arg: '' })).toBe('home');
    expect(fitKey(row, { action: 'live', arg: '' })).toBe('live');
    expect(fitKey(row, { action: 'library', arg: 'books' })).toBe('books');
    // A library's slot is keyed by its library, even where it presses Live TV.
    expect(fitKey(row, { action: 'live', arg: '' }, 'tv-library')).toBe('tv-library');
    expect(fitKey(row, { action: 'search', arg: '' })).toBeNull();
  });

  test('primary labels and their controls keep their natural width', () => {
    const destination = navItem([{ test: 'dest.on' }], { action: 'library', arg: '{dest.id}' }, '{dest.name}');
    if (destination.type !== 'box') throw new Error('Expected a navigation control');
    const label = destination.children?.find(node => node.type === 'text');
    expect(destination.style?.['flex-shrink']).toBe('0');
    expect(label?.style?.['flex-shrink']).toBe('0');
  });
});

describe('the More bindings', () => {
  const libraries = [{ id: 'movies', name: 'Movies', kind: 'movies', backdrop: '' }, { id: 'tv', name: 'Live', kind: 'live', backdrop: '' }];
  const env = (extra: Partial<Env>) => ({ libraries, section: 'home', ...extra }) as Env;
  const read = (key: string, e: Env, dest = libraries[0]) => accessor(key)!({ index: 0, dest }, e);

  test('the first paint keeps destinations reachable through More until their widths are known', () => {
    const initial = initialNavOverflow({ navigation: libraries, libraries, canLive: true });
    expect(initial).toEqual(['movies', 'tv']);
    const pending = env({ navOut: initial, section: 'movies' });
    expect(read('nav.more', pending)).toBe('true');
    expect(read('dest.more', pending)).toBe('true');
    expect(read('nav.moreOn', pending)).toBe('true');
    expect(initialNavOverflow({ navigation: [], libraries: [], canLive: false })).toEqual([]);
    expect(initialNavOverflow({ navigation: [], libraries: [], canLive: true })).toEqual(['live']);
    expect(hasNavFit(resolveDocument(latenight, 1440).shell!)).toBe(true);
    expect(hasNavFit(resolveDocument(latenight, 390).shell!)).toBe(false);
  });

  test('nothing is out until the row reports it', () => {
    expect(read('nav.more', env({}))).toBe('false');
    expect(read('dest.more', env({}))).toBe('false');
    expect(read('nav.moreOn', env({}))).toBe('false');
  });

  test('a library left out is in More, and More is current while it is on show', () => {
    expect(read('nav.more', env({ navOut: ['movies'] }))).toBe('true');
    expect(read('dest.more', env({ navOut: ['movies'] }))).toBe('true');
    expect(read('nav.moreOn', env({ navOut: ['movies'] }))).toBe('false');
    expect(read('nav.moreOn', env({ navOut: ['movies'], section: 'movies' }))).toBe('true');
    expect(read('nav.liveMore', env({ navOut: ['live'] }))).toBe('true');
    // A live library stands for Live TV.
    expect(read('nav.moreOn', env({ navOut: ['tv'], section: 'live' }))).toBe('true');
  });

  test('the measuring copy draws More and every destination', () => {
    const measuring = env({ navMeasuring: true, navOut: [] });
    expect(read('nav.more', measuring)).toBe('true');
    expect(read('dest.more', env({ navMeasuring: true, navOut: ['movies'] }))).toBe('false');
  });
});

function find(node: RNode, match: (node: RNode) => boolean): RNode | undefined {
  if (match(node)) return node;
  if (node.kind === 'box') for (const child of node.children) { const found = find(child, match); if (found) return found; }
  if (node.kind === 'repeat') return find(node.item, match);
  return undefined;
}
function all(node: RNode, match: (node: RNode) => boolean, out: RNode[] = []): RNode[] {
  if (match(node)) out.push(node);
  if (node.kind === 'box') for (const child of node.children) all(child, match, out);
  if (node.kind === 'repeat') all(node.item, match, out);
  return out;
}

// Every skin with a top bar of destinations keeps it to one line with a More menu at desktop and TV widths.
const bars: [string, SkinDocument][] = [['cinematic', cinematicDoc], ['lounge', lounge], ['kids', kids], ['mochi', mochi], ['latenight', latenight], ['broadcast', broadcast], ['jellytwin', jellytwin]];
describe.each(bars)('%s keeps its top bar to one line', (_, doc) => {
  test.each([1024, 1440, 1920])('at %ipx', width => {
    const shell = resolveDocument(doc, width).shell!;
    const rows = all(shell, node => node.kind === 'box' && node.fit === 'nav');
    expect(rows).toHaveLength(1);
    const row = rows[0] as Extract<RNode, { kind: 'box' }>;
    // The room is its parent's width, so the row never scrolls or clips.
    for (const rowName of ['overflow-x', 'overflow', 'mask-image', 'flex']) expect(row.base.style[rowName]).toBeUndefined();
    // Every library tab in the row can leave for More.
    const repeat = find(row, node => node.kind === 'repeat' && node.over === 'nav.destinations') as Extract<RNode, { kind: 'repeat' }>;
    const dest = { id: 'books', name: 'Books', kind: 'books', backdrop: '' };
    const env = (navOut: string[]) => ({ libraries: [dest], section: 'home', navOut, flags: [], canLive: true }) as unknown as Env;
    expect(holds(repeat.item.when, { index: 0, dest }, env([]))).toBe(true);
    expect(holds(repeat.item.when, { index: 0, dest }, env(['books']))).toBe(false);
    // More: one control in the row, opening a menu that Escape closes back onto it.
    const more = all(row, node => node.navMore === true);
    expect(more).toHaveLength(1);
    const trigger = find(more[0]!, node => node.kind === 'box' && node.press?.action === 'only' && node.press.arg === 'more') as Extract<RNode, { kind: 'box' }>;
    expect(trigger).toBeDefined();
    expect(trigger.a11y?.current).toHaveLength(1);
    expect(trigger.a11y?.expanded).toHaveLength(1);
    const menu = find(shell, node => node.escape?.includes('more') ?? false)!;
    expect(menu.returnFocus).toBe(trigger.id);
    expect(trigger.press!.focus).toBe(menu.id);
    expect(find(menu, node => node.kind === 'repeat' && node.over === 'nav.destinations')).toBeDefined();
  });
});

test('a partially clipped current tab scrolls fully into the navigation viewport', () => {
  expect(navSelectionOffset(0, 500, 460, 95)).toBe(55);
  expect(navSelectionOffset(55, 500, 405, 95)).toBe(55);
  expect(navSelectionOffset(55, 500, -20, 95)).toBe(35);
});
