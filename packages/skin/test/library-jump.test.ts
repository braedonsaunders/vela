// Eligibility, URL persistence, active bucket resolution, grid column layout and post-jump focus targeting for letter jump.
import { describe, expect, test } from 'bun:test';
import type { LibraryJumpBucket, LibraryModel } from '@vela/core';
import { filteredBy, flipped, jumpIndexEligible, paramsOf, queryOf, sortedBy } from '../../../apps/vela/src/browse/library-query';
import { activeJumpBucket, bucketAt, currentTitle, firstPosterTarget, handleEnd, handleFraction, handlePresence, handleShowing, HANDLE_COLUMN, HANDLE_HIDE_MS, letterMode, fitLetters, jumpFocusLoop, jumpGridColumns, jumpGridRows, laneBox, laneOffset, letterFontSize, letterJumpDebounce, letterSpace, letterStripBuckets, spreadLetters, stripReplacesJump, HELD_MOVE_MS, heldMoveLock, populatedLetters, tenFootRows, tenFootUnit, CARD_STEP_MS, keepRowInView } from '../src/widgets/library/jump-model';
import { bucketAtFraction, handleDrag, handleGrab } from '../src/widgets/library/letter-drag';
import type { LibraryPage } from '../src/widgets/library/model';

const model = (over: Partial<LibraryModel> = {}): LibraryModel => ({
  id: 'movies',
  name: 'Movies',
  kind: 'movies',
  media: 'video',
  dateDisplay: 'year',
  backdrop: '',
  sorts: [
    { id: 'title', label: 'Title', directions: ['asc', 'desc'] },
    { id: 'added', label: 'Recently added', directions: ['desc', 'asc'] },
  ],
  sort: 'title',
  direction: 'asc',
  kinds: [],
  genres: [],
  kindFilter: '',
  genreFilter: '',
  playedFilter: '',
  favoriteFilter: false,
  yearFilter: 0,
  canYear: true,
  canPlayed: true,
  canFavorite: false,
  items: [],
  more: false,
  pages: 1,
  ...over,
});

describe('jumpIndexEligible', () => {
  const base = { view: 'library', layout: 'grid' };

  test('allows unfiltered title-ascending movie and show grids', () => {
    expect(jumpIndexEligible(model({ kind: 'movies' }), {}, base)).toBe(true);
    expect(jumpIndexEligible(model({ kind: 'shows' }), { sort: 'title', direction: 'asc' }, base)).toBe(true);
    expect(jumpIndexEligible(model({ kind: 'movies' }), { start: 340 }, base)).toBe(true);
  });

  test('hides on ineligible views: non-grid, non-library tab, facet collection, non-movie/show, non-video, descending, other sort, or any filter/query', () => {
    expect(jumpIndexEligible(undefined, {}, base)).toBe(false);
    expect(jumpIndexEligible(model(), {}, { view: 'recommended', layout: 'grid' })).toBe(false);
    expect(jumpIndexEligible(model(), {}, { view: 'library', layout: 'list' })).toBe(false);
    expect(jumpIndexEligible(model(), {}, { ...base, facetTitle: 'Sci-Fi' })).toBe(false);
    expect(jumpIndexEligible(model({ kind: 'mixed' }), {}, base)).toBe(false);
    expect(jumpIndexEligible(model({ kind: 'movies', media: 'music' }), {}, base)).toBe(false);
    expect(jumpIndexEligible(model({ direction: 'desc' }), {}, base)).toBe(false);
    expect(jumpIndexEligible(model(), { direction: 'desc' }, base)).toBe(false);
    expect(jumpIndexEligible(model({ sort: 'added' }), {}, base)).toBe(false);
    expect(jumpIndexEligible(model(), { sort: 'added' }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { genre: 'Action' }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { year: 1999 }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { played: false }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { favorite: true }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { query: 'war' }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { kind: 'movie' }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { collectionId: 'c1' }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { facets: { studio: ['a24'] } }, base)).toBe(false);
    expect(jumpIndexEligible(model(), { tab: 'albums' }, base)).toBe(false);
  });
});

describe('library-query start parameter persistence & clearing', () => {
  test('round-trips valid positive start offsets through URL params for Back and reload', () => {
    const query = queryOf({ start: '340' });
    expect(query.start).toBe(340);
    expect(paramsOf(query).start).toBe('340');

    expect(queryOf({ start: '0' }).start).toBeUndefined();
    expect(queryOf({ start: '-5' }).start).toBeUndefined();
    expect(queryOf({ start: 'abc' }).start).toBeUndefined();
    // Drops start when URL also carries an ineligible sort/direction/filter.
    expect(queryOf({ sort: 'added', start: '340' }).start).toBeUndefined();
    expect(queryOf({ dir: 'desc', start: '340' }).start).toBeUndefined();
    expect(queryOf({ genre: 'Drama', start: '340' }).start).toBeUndefined();
    expect(queryOf({ sort: 'title', dir: 'asc', start: '340' }).start).toBe(340);
  });

  test('libraryFilter start sets/clears offset; sort, flip and any other filter clear start', () => {
    const jumped = filteredBy({}, 'start|340');
    expect(jumped.start).toBe(340);
    expect(filteredBy(jumped, 'start|').start).toBeUndefined();
    expect(filteredBy(jumped, 'start|0').start).toBeUndefined();

    expect(sortedBy(jumped, model(), 'added').start).toBeUndefined();
    expect(flipped(jumped, model()).start).toBeUndefined();
    expect(filteredBy(jumped, 'genre|Action').start).toBeUndefined();
    expect(filteredBy(jumped, 'year|2020').start).toBeUndefined();
    expect(filteredBy(jumped, 'played|false').start).toBeUndefined();
    expect(filteredBy(jumped, 'query|star').start).toBeUndefined();
    expect(filteredBy(jumped, 'clear|{}').start).toBeUndefined();
  });
});

describe('activeJumpBucket, jumpGridColumns and firstPosterTarget', () => {
  const buckets: LibraryJumpBucket[] = [
    { key: '#', label: '#', count: 4, startOffset: 0 },
    { key: 'A', label: 'A', count: 20, startOffset: 4 },
    { key: 'W', label: 'W', count: 35, startOffset: 340 },
  ];

  test('computes balanced column counts across phone, tablet, desktop and TV inner widths', () => {
    expect(jumpGridColumns(360 - 34, false)).toBe(6);
    expect(jumpGridColumns(390 - 34, false)).toBe(7);
    expect(jumpGridColumns(430 - 34, false)).toBe(7);
    expect(jumpGridColumns(416 - 34, false)).toBe(7);
    expect(jumpGridColumns(560 - 34, true)).toBe(7);
    expect(jumpGridColumns(0, false)).toBe(1);
    expect(jumpGridRows(['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G'], 7)).toEqual([
      ['#', 'A', 'B', 'C', 'D', 'E', 'F'],
      ['G'],
    ]);
  });

  test('resolves active bucket for a jumped start offset', () => {
    expect(activeJumpBucket(buckets, undefined)).toBeUndefined();
    expect(activeJumpBucket(buckets, 0)).toBeUndefined();
    expect(activeJumpBucket(buckets, 4)?.label).toBe('A');
    expect(activeJumpBucket(buckets, 340)?.label).toBe('W');
    expect(activeJumpBucket(buckets, 350)?.label).toBe('W');
  });

  test('firstPosterTarget waits while loading or showing an older offset, then targets the first poster', () => {
    const poster = { id: 'w1', kind: 'movie', receipt: 'r1' } as LibraryModel['items'][number];
    const oldPage: LibraryPage = { loading: true, moreLoading: false, model: model({ startOffset: undefined, items: [poster] }) };
    expect(firstPosterTarget(oldPage, 340)).toBeUndefined();

    const wrongOffset: LibraryPage = { loading: false, moreLoading: false, model: model({ startOffset: undefined, items: [poster] }) };
    expect(firstPosterTarget(wrongOffset, 340)).toBeUndefined();

    const readyJumped: LibraryPage = { loading: false, moreLoading: false, model: model({ startOffset: 340, items: [poster] }) };
    expect(firstPosterTarget(readyJumped, 340)).toEqual(['select:w1|movie|r1']);

    const readyTop: LibraryPage = { loading: false, moreLoading: false, model: model({ startOffset: undefined, items: [poster] }) };
    expect(firstPosterTarget(readyTop, 0)).toEqual(['select:w1|movie|r1']);

    // A jump that fell back to the top (no key, or the server refused it) lands on the top's first poster.
    const fellBack: LibraryPage = { loading: false, moreLoading: false, jumpFellBack: 340, model: model({ startOffset: undefined, items: [poster] }) };
    expect(firstPosterTarget(fellBack, 340)).toEqual(['select:w1|movie|r1']);
    expect(firstPosterTarget({ ...fellBack, loading: true }, 340)).toBeUndefined();
    // Only for the jump being attempted: another letter picked from the fallen-back view, or the same
    // one while it is read again (no fall back on show), waits for its own window.
    expect(firstPosterTarget(fellBack, 500)).toBeUndefined();
    expect(firstPosterTarget({ ...fellBack, jumpFellBack: undefined }, 340)).toBeUndefined();
  });
});

describe('letter strip buckets', () => {
  const buckets: LibraryJumpBucket[] = [
    { key: '#', label: '#', count: 4, startOffset: 0 },
    { key: 'A', label: 'A', count: 20, startOffset: 4 },
    { key: 'H', label: 'H', count: 36, startOffset: 24 },
    { key: 'W', label: 'W', count: 20, startOffset: 60 },
  ];

  test('uses the bucket count, even if only one page of titles is loaded', () => {
    expect(letterStripBuckets(undefined)).toBeUndefined();
    expect(letterStripBuckets([{ ...buckets[0]!, count: 90 }])).toBeUndefined();
    expect(letterStripBuckets(buckets.slice(0, -1))).toBeUndefined();
    expect(letterStripBuckets(buckets)).toBe(buckets);
  });

  test('looks up both jump boundaries and rows between them', () => {
    for (const [index, key] of [[0, '#'], [3, '#'], [4, 'A'], [23, 'A'], [24, 'H'], [79, 'W']] as const) {
      expect(bucketAt(buckets, index)?.key).toBe(key);
    }
    expect(bucketAt([], 0)).toBeUndefined();
  });

});

describe('letter strip fit', () => {
  const alphabet: LibraryJumpBucket[] = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((key, index) => ({
    key, label: key, count: index === 13 ? 30 : 5, startOffset: index * 5,
  }));
  const keys = (letters: readonly LibraryJumpBucket[]) => letters.map(bucket => bucket.key).join('');
  const fine = { preferred: 26, minimum: 18 };
  const coarse = { preferred: 44, minimum: 32 };

  test('a desktop window shows every letter at the compact row', () => {
    // 1440×900: about 760 px below the toolbar.
    expect(fitLetters(alphabet, 760, fine)).toEqual({ row: 26, letters: alphabet, scroll: false });
  });

  test('a shorter strip keeps every letter in smaller rows down to the minimum', () => {
    expect(fitLetters(alphabet, 600, fine)).toEqual({ row: 22, letters: alphabet, scroll: false });
    expect(fitLetters(alphabet, 27 * 32, coarse)).toEqual({ row: 32, letters: alphabet, scroll: false });
  });

  test('below the minimum the letters spread across the alphabet with both ends kept', () => {
    const phone = fitLetters(alphabet, 560, coarse);
    expect(phone.row).toBe(32);
    expect(phone.letters).toHaveLength(17);
    expect(phone.letters[0]!.key).toBe('#');
    expect(phone.letters.at(-1)!.key).toBe('Z');
    expect(keys(fitLetters(alphabet, 180, fine).letters)).toBe('#CFILNQTWZ');
    expect(keys(spreadLetters(alphabet, 5))).toBe('#GMTZ');
    expect(spreadLetters(alphabet, 1)).toEqual([]);
    expect(spreadLetters(alphabet, 27)).toBe(alphabet);
    expect(fitLetters(alphabet, 0, fine).letters).toEqual([]);
  });

  test('TV rows take the same share of a 1080-point and a 540-dp canvas', () => {
    expect(tenFootUnit(1920, 1080)).toBe(1);
    expect(tenFootUnit(960, 540)).toBe(0.5);
    expect(tenFootRows(1, 1)).toEqual({ preferred: 29, minimum: 20 });
    expect(tenFootRows(0.5, 1)).toEqual({ preferred: 15, minimum: 10 });
    // Large text grows the comfortable row, never the floor.
    expect(tenFootRows(1, 1.5)).toEqual({ preferred: 44, minimum: 20 });
  });

  // The ten-foot strip's height (strip top to frame bottom) in each built-in grid skin's Movies
  // library, measured in Chromium with the webOS host at 1920×1080, 1280×720 and 1536×864 px (the
  // last is the 1080-point tvOS canvas and the 540-dp Android TV canvas at their own px scales,
  // 1.25 and 0.625; the strip's 14-point inset is not scaled). Index lists, so it draws no strip.
  const measured: Record<string, { web1080: number; web720: number; at864: number }> = {
    cinematic: { web1080: 948, web720: 588, at864: 732 },
    mochi: { web1080: 810.2, web720: 450.2, at864: 594.2 },
    marquee: { web1080: 884, web720: 524, at864: 668 },
    jellytwin: { web1080: 938, web720: 578, at864: 722 },
    lounge: { web1080: 633.5, web720: 390.5, at864: 487.2 },
    latenight: { web1080: 882, web720: 522, at864: 666 },
    kids: { web1080: 896, web720: 536, at864: 680 },
    broadcast: { web1080: 932, web720: 572, at864: 716 },
  };
  for (const [skin, space] of Object.entries(measured)) {
    test(`every letter fits the ${skin} skin's ten-foot strip at the floor or above`, () => {
      const hosts = [
        { name: 'tvOS 1920×1080 pt', height: 1.25 * (space.at864 + 14) - 14, unit: tenFootUnit(1920, 1080) },
        { name: 'Android TV 960×540 dp', height: 0.625 * (space.at864 + 14) - 14, unit: tenFootUnit(960, 540) },
        { name: 'web 1920×1080', height: space.web1080, unit: tenFootUnit(1920, 1080) },
        { name: 'web 1280×720', height: space.web720, unit: tenFootUnit(1280, 720) },
      ];
      for (const host of hosts) {
        const rows = tenFootRows(host.unit, 1);
        const fit = fitLetters(alphabet, host.height, rows);
        expect({ host: host.name, letters: fit.letters.length }).toEqual({ host: host.name, letters: 27 });
        expect(fit.row).toBeGreaterThanOrEqual(rows.minimum);
      }
    });
  }

  test('empty letters never take a row', () => {
    const sparse = alphabet.map(bucket => ({ ...bucket, count: 'AEIOU'.includes(bucket.key) ? 0 : bucket.count }));
    expect(keys(populatedLetters(sparse))).toBe('#BCDFGHJKLMNPQRSTVWXYZ');
    expect(populatedLetters(alphabet)).toBe(alphabet);
    expect(fitLetters(sparse, 22 * 22, { preferred: 29, minimum: 20 })).toEqual({ row: 22, letters: populatedLetters(sparse), scroll: false });
  });

  test('the spread does not depend on the counts', () => {
    const busy = alphabet.map(bucket => ({ ...bucket, count: bucket.key === 'Q' ? 500 : 1 }));
    expect(keys(spreadLetters(busy, 5))).toBe('#GMTZ');
  });

  test('the hit column is the free lane past the grid, never the cards or the scrollbar', () => {
    const frame = { x: 0, width: 400 };
    // Phone: cards end at 382 and the route frame at 400.
    expect(laneBox({ from: 382 }, frame, 18)).toEqual({ left: 382, width: 18 });
    // A narrower gutter than the painted letter hides the strip.
    expect(laneBox({ from: 386 }, frame, 18)).toBeUndefined();
    // Desktop web: the scroller's content ends before its 15 px scrollbar.
    expect(laneBox({ from: 1367, to: 1425 }, { x: 0, width: 1440 }, 24)).toEqual({ left: 1367, width: 58 });
    // Right-to-left: the lane runs from the frame's start to the grid.
    expect(laneBox({ to: 18 }, { x: 0, width: 400 }, 18)).toEqual({ left: 0, width: 18 });
    // A frame offset in the window.
    expect(laneBox({ from: 1000, to: 1050 }, { x: 100, width: 960 }, 24)).toEqual({ left: 900, width: 50 });
  });

  test('a wide glyph fits the lane at large text', () => {
    expect(letterFontSize(13, 24, 24)).toBe(13);
    expect(letterFontSize(26, 24, 40)).toBeCloseTo(20 / 0.95);
    expect(letterFontSize(26, 18, 28)).toBeCloseTo(14 / 0.95);
    expect(letterFontSize(26, 40, 18)).toBeCloseTo(18 * 0.72);
  });
});

describe('focus after a jump', () => {
  const clock = () => {
    let time = 0;
    let queued: (() => void) | undefined;
    const later = ((run: () => void) => { queued = run; return 1; }) as unknown as typeof setTimeout;
    const cancelTimer = (() => { queued = undefined; }) as unknown as typeof clearTimeout;
    return {
      later, cancelTimer, now: () => time,
      tick(ms: number) { time += ms; const run = queued; queued = undefined; run?.(); },
      get waiting() { return !!queued; },
    };
  };
  const options = { first: 50, step: 100, giveUp: 8000 };

  test('settles focused once the first poster takes focus', () => {
    const time = clock();
    const settled: boolean[] = [];
    let ready = false;
    jumpFocusLoop(() => ready ? ['select:a'] : undefined, () => true, { ...options, ...time, settled: focused => settled.push(focused) });
    time.tick(50);
    expect(settled).toEqual([]);
    ready = true;
    time.tick(100);
    expect(settled).toEqual([true]);
    expect(time.waiting).toBe(false);
  });

  test('settles unfocused for an empty window, so the strip lets the viewer leave', () => {
    const time = clock();
    const settled: boolean[] = [];
    jumpFocusLoop(() => [], () => true, { ...options, ...time, settled: focused => settled.push(focused) });
    time.tick(50);
    expect(settled).toEqual([false]);
  });

  test('settles unfocused when the window stalls past the give-up time', () => {
    const time = clock();
    const settled: boolean[] = [];
    jumpFocusLoop(() => undefined, () => true, { ...options, ...time, settled: focused => settled.push(focused) });
    time.tick(50);
    for (let step = 0; step < 79 && time.waiting; step++) time.tick(100);
    expect(settled).toEqual([]);
    time.tick(100);
    expect(settled).toEqual([false]);
    expect(time.waiting).toBe(false);
  });

  test('a poster that never takes focus also gives up', () => {
    const time = clock();
    const settled: boolean[] = [];
    jumpFocusLoop(() => ['select:a'], () => false, { ...options, ...time, settled: focused => settled.push(focused) });
    time.tick(50);
    while (time.waiting) time.tick(100);
    expect(settled).toEqual([false]);
  });

  test('a poster that rejects focus is not success: it settles unfocused at the give-up time', () => {
    const time = clock();
    const settled: boolean[] = [];
    let pressed = 0;
    jumpFocusLoop(() => ['select:a'], () => { pressed++; return true; }, {
      ...options, ...time, confirm: () => false, settled: focused => settled.push(focused),
    });
    time.tick(50);
    time.tick(100);
    expect(settled).toEqual([]);
    while (time.waiting) time.tick(100);
    expect(settled).toEqual([false]);
    expect(pressed).toBeGreaterThan(1);
  });

  test('success waits for confirmed focus', () => {
    const time = clock();
    const settled: boolean[] = [];
    let moved = false;
    jumpFocusLoop(() => ['select:a'], () => { moved = true; return true; }, {
      ...options, ...time, confirm: () => moved, settled: focused => settled.push(focused),
    });
    time.tick(50);
    expect(settled).toEqual([]);
    time.tick(100);
    expect(settled).toEqual([true]);
  });

  test('cancel stops without settling', () => {
    const time = clock();
    const settled: boolean[] = [];
    const loop = jumpFocusLoop(() => undefined, () => true, { ...options, ...time, settled: focused => settled.push(focused) });
    loop.cancel();
    expect(time.waiting).toBe(false);
    expect(settled).toEqual([]);
  });
});

test('direction changes queue only the latest jump and Select cancels the queued jump', () => {
  let pending: (() => void) | undefined;
  const later = ((run: () => void, ms: number) => {
    expect(ms).toBe(300);
    pending = run;
    return 1;
  }) as typeof setTimeout;
  const cancel = (() => { pending = undefined; }) as typeof clearTimeout;
  const debounce = letterJumpDebounce(later, cancel);
  const jumped: string[] = [];
  debounce.queue(() => jumped.push('A'));
  debounce.queue(() => jumped.push('B'));
  expect(jumped).toEqual([]);
  pending?.();
  expect(jumped).toEqual(['B']);

  debounce.queue(() => jumped.push('C'));
  debounce.cancel();
  jumped.push('C');
  pending?.();
  expect(jumped).toEqual(['B', 'C']);
});

describe('letter strip space and the Jump button', () => {
  const bounds = { x: 0, width: 1440, height: 700 };
  const lane = { from: 1382, to: 1425 };

  test('first frame: the frame or the grid still measures, so Jump stays', () => {
    const measuring = letterSpace(lane, false, undefined, 24);
    expect(measuring).toMatchObject({ width: 0 });
    expect(measuring!.height).toBeUndefined();
    expect(letterSpace(undefined, true, bounds, 24)!.height).toBeUndefined();
    expect(stripReplacesJump(undefined, 0, 27)).toBe(false);
  });

  test('no toolbar: no strip, so nothing hides Jump', () => {
    expect(letterSpace(lane, false, { x: 0, width: 0, height: 0 }, 24)).toBeNull();
  });

  test('a native grid with no items publishes no lane: no strip', () => {
    expect(letterSpace(undefined, false, bounds, 24)).toBeNull();
  });

  test('Jump hides only when every bucket is drawn', () => {
    expect(letterSpace(lane, false, bounds, 24)).toEqual({ height: 700, width: 43, lane: 24, inset: 9.5, left: 1382 });
    expect(stripReplacesJump(700, 27, 27)).toBe(true);
    expect(stripReplacesJump(700, 15, 27)).toBe(false);
    expect(stripReplacesJump(700, 0, 27)).toBe(false);
  });

  test('a phone handle floats at the frame\'s end edge: it needs a grid and a toolbar, not a free lane', () => {
    const narrow = { from: 388, to: 390 };
    expect(letterSpace(narrow, false, { x: 0, width: 390, height: 600 }, 18, true)).toEqual({ height: 600, width: HANDLE_COLUMN, lane: 0, inset: 0, left: 0, handle: true });
    expect(letterSpace(narrow, false, { x: 0, width: 390, height: 600 }, 18)).toBeNull();
    expect(letterSpace(narrow, false, undefined, 18, true)!.height).toBeUndefined();
    expect(letterSpace(undefined, false, bounds, 18, true)).toBeNull();
    expect(letterSpace(narrow, false, { x: 0, width: 0, height: 0 }, 18, true)).toBeNull();
  });

  test('a lane narrower than the wanted paint (a 4K web TV in a 40 px gutter) paints narrower instead of vanishing', () => {
    const space = letterSpace({ from: 3800, to: 3840 }, false, { x: 0, width: 3840, height: 1900 }, 56);
    expect(space).toEqual({ height: 1900, width: 40, lane: 40, inset: 0, left: 3800 });
    expect(letterFontSize(36, space!.lane, 40)).toBeLessThanOrEqual((40 - 4) / 0.95);
    // Too narrow for any legible letter: no strip.
    expect(letterSpace({ from: 3830, to: 3840 }, false, { x: 0, width: 3840, height: 1900 }, 56)).toBeNull();
  });

  test('native right-to-left places the lane from the physical left through end', () => {
    // RTL: the lane runs from the frame's left edge to the grid's start (physical left of the track).
    const box = laneBox({ to: 40 }, { x: 0, width: 1024 }, 28)!;
    expect(box).toEqual({ left: 0, width: 40 });
    expect(laneOffset(box.left, true)).toEqual({ end: 0 });
    expect(laneOffset(984, false)).toEqual({ left: 984 });
  });
});

describe('phone letter handle', () => {
  const viewport = (width: number, height: number) => ({ width, height, insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  // A sparse letter (B, one title) between full ones, and one bucket holding most of the library.
  const buckets: LibraryJumpBucket[] = [
    { key: '#', label: '#', count: 10, startOffset: 0 },
    { key: 'A', label: 'A', count: 10, startOffset: 10 },
    { key: 'B', label: 'B', count: 1, startOffset: 20 },
    { key: 'C', label: 'C', count: 2000, startOffset: 21 },
    { key: 'Z', label: 'Z', count: 9, startOffset: 2021 },
  ];

  test('touch phones in portrait and landscape take the handle; mouse desktops, tablets and TVs keep the base rule', () => {
    const touch = true, mouse = false;
    expect(letterMode(viewport(390, 844), false, touch)).toBe('handle');
    expect(letterMode(viewport(844, 390), false, touch)).toBe('handle');
    // Wide landscape phones too.
    expect(letterMode(viewport(956, 440), false, touch)).toBe('handle');
    expect(letterMode(viewport(997, 448), false, touch)).toBe('handle');
    expect(letterMode(viewport(820, 1180), false, touch)).toBe('strip');
    expect(letterMode(viewport(1180, 600), false, touch)).toBe('strip');
    // A mouse or trackpad keeps #166's rule exactly: the strip, or Jump alone below 600 wide.
    expect(letterMode(viewport(900, 500), false, mouse)).toBe('strip');
    expect(letterMode(viewport(850, 500), false, mouse)).toBe('strip');
    expect(letterMode(viewport(1440, 420), false, mouse)).toBe('strip');
    expect(letterMode(viewport(1440, 900), false, mouse)).toBe('strip');
    expect(letterMode(viewport(400, 844), false, mouse)).toBeUndefined();
    // Ten-foot: the strip, whatever the size or pointer.
    expect(letterMode(viewport(1920, 1080), true, touch)).toBe('strip');
    expect(letterMode(viewport(960, 540), true, touch)).toBe('strip');
  });

  test('the title at the top is the first visible one once the jumped window has loaded', () => {
    const page = (jumpStart: number | undefined, startOffset: number | undefined, loading = false): LibraryPage =>
      ({ loading, moreLoading: false, jumpStart, model: model({ startOffset }) });
    expect(currentTitle(undefined, 4)).toBe(4);
    expect(currentTitle(page(undefined, undefined), 12)).toBe(12);
    expect(currentTitle(page(21, 21), 30)).toBe(51);
    expect(currentTitle(page(21, 0), 30)).toBe(21);
    expect(currentTitle(page(21, 21, true), 30)).toBe(21);
  });

  test('every letter gets an equal slice, so sparse letters are reachable and huge ones do not crowd them out', () => {
    expect(bucketAtFraction(buckets, -1)?.key).toBe('#');
    expect(bucketAtFraction(buckets, 0)?.key).toBe('#');
    expect(bucketAtFraction(buckets, 0.45)?.key).toBe('B');
    expect(bucketAtFraction(buckets, 0.999)?.key).toBe('Z');
    expect(bucketAtFraction(buckets, 1)?.key).toBe('Z');
    expect(bucketAtFraction(buckets, 2)?.key).toBe('Z');
    expect(bucketAtFraction([], 0.5)).toBeUndefined();
    const alphabet = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((key, index) => ({ key, label: key, count: 3, startOffset: index * 3 }));
    for (const list of [buckets, alphabet]) for (const bucket of list) {
      // A letter's first title rests at the top of its own slice and maps back to it.
      expect(bucketAtFraction(list, handleFraction(list, bucket.startOffset))).toBe(bucket);
      expect(bucketAtFraction(list, handleFraction(list, bucket.startOffset + bucket.count - 1))).toBe(bucket);
    }
  });

  test('inside its slice the handle follows the title through the bucket', () => {
    expect(handleFraction(buckets, 0)).toBe(0);
    expect(handleFraction(buckets, 21)).toBe(0.6);
    expect(handleFraction(buckets, 1021)).toBeCloseTo(0.7);
    expect(handleFraction(buckets, 2029)).toBeLessThan(1);
    expect(handleFraction(buckets, 2029)).toBeGreaterThan(0.95);
    expect(handleFraction(buckets, 5000)).toBe(1);
    expect(handleFraction([], 3)).toBe(0);
  });

  test('a drag follows the finger from the grab point and asks for nothing until release', () => {
    const c = buckets[3]!;
    const drag = handleDrag(buckets, c, 0.65, 500);
    expect(drag.bucket()).toBe(c);
    expect(drag.move(-110)?.key).toBe('B');
    expect(drag.move(-1000)?.key).toBe('#');
    expect(drag.fraction()).toBe(0);
    expect(drag.move(1000)?.key).toBe('Z');
    expect(drag.fraction()).toBe(1);
    expect(drag.release()?.key).toBe('Z');
  });

  test('a tap, or a drag back to the starting letter, jumps nowhere', () => {
    const c = buckets[3]!;
    const tap = handleDrag(buckets, c, 0.65, 500);
    expect(tap.move(3)).toBe(c);
    expect(tap.release()).toBeUndefined();
    const back = handleDrag(buckets, c, 0.65, 500);
    back.move(-110);
    back.move(10);
    expect(back.bucket()).toBe(c);
    expect(back.release()).toBeUndefined();
    // A short tap low in A's slice stays on A.
    const short = handleDrag(buckets, buckets[1]!, 0.39, 500);
    short.move(2);
    expect(short.release()).toBeUndefined();
  });

  test('a grab follows only the finger that took it', () => {
    const c = buckets[3]!;
    const finger = (identifier: number, pageY: number, others: { identifier: number; pageY: number }[] = []) =>
      ({ identifier, pageY, touches: [{ identifier, pageY }, ...others] });
    const grab = handleGrab(handleDrag(buckets, c, 0.65, 500), finger(3, 400), '600:390x844');
    expect(grab.move(finger(3, 290), '600:390x844')).toBe('moved');
    expect(grab.drag.bucket()?.key).toBe('B');
    // A second finger moves: the reported touch is the other one, the grabbing finger still holds.
    expect(grab.move({ identifier: 5, pageY: 800, touches: [{ identifier: 3, pageY: 290 }, { identifier: 5, pageY: 800 }] }, '600:390x844')).toBe('moved');
    expect(grab.drag.bucket()?.key).toBe('B');
    // The grabbing finger has lifted, another moves: nothing follows it.
    expect(grab.move({ identifier: 5, pageY: 900, touches: [{ identifier: 5, pageY: 900 }] }, '600:390x844')).toBe('ignored');
    expect(grab.drag.bucket()?.key).toBe('B');
    expect(grab.drag.release()?.key).toBe('B');
    // A mouse: no touch list, the pointer itself.
    const mouse = handleGrab(handleDrag(buckets, c, 0.65, 500), { identifier: 0, pageY: 400 }, 'g');
    expect(mouse.move({ identifier: 0, pageY: 900 }, 'g')).toBe('moved');
    expect(mouse.drag.bucket()?.key).toBe('Z');
  });

  test('a grab gives up, with no jump, on a second finger it cannot tell apart or a new track', () => {
    const c = buckets[3]!;
    const blind = handleGrab(handleDrag(buckets, c, 0.65, 500), { pageY: 400 }, 'g');
    expect(blind.move({ pageY: 380 }, 'g')).toBe('moved');
    expect(blind.move({ pageY: 800, touches: [{ identifier: 1, pageY: 380 }, { identifier: 2, pageY: 800 }] }, 'g')).toBe('cancel');
    const rotated = handleGrab(handleDrag(buckets, c, 0.65, 500), { identifier: 1, pageY: 400 }, '600:390x844');
    expect(rotated.move({ identifier: 1, pageY: 300 }, '180:844x390')).toBe('cancel');
    expect(rotated.move({ identifier: 1, pageY: 300 }, '0:390x844')).toBe('cancel');
  });

  test('a second finger ends a drag on touching down where fingers cannot be told apart', () => {
    const c = buckets[3]!;
    const blind = handleGrab(handleDrag(buckets, c, 0.65, 500), { pageY: 400 }, 'g');
    expect(blind.touched({ pageY: 400, touches: [{ identifier: 1, pageY: 400 }] })).toBe('held');
    expect(blind.touched({ pageY: 700, touches: [{ identifier: 1, pageY: 400 }, { identifier: 2, pageY: 700 }] })).toBe('cancel');
    const known = handleGrab(handleDrag(buckets, c, 0.65, 500), { identifier: 1, pageY: 400 }, 'g');
    expect(known.touched({ identifier: 2, pageY: 700, touches: [{ identifier: 1, pageY: 400 }, { identifier: 2, pageY: 700 }] })).toBe('held');
  });

  test('a release on a track that changed after the last frame jumps nowhere', () => {
    const c = buckets[3]!;
    const grab = handleGrab(handleDrag(buckets, c, 0.65, 500), { identifier: 1, pageY: 400 }, '600:390x844:390x844');
    expect(grab.move({ identifier: 1, pageY: 900 }, '600:390x844:390x844')).toBe('moved');
    expect(grab.release('600:390x844:844x390')).toBeUndefined();
    const steady = handleGrab(handleDrag(buckets, c, 0.65, 500), { identifier: 1, pageY: 400 }, 'g');
    expect(steady.move({ identifier: 1, pageY: 900 }, 'g')).toBe('moved');
    expect(steady.release('g')?.key).toBe('Z');
  });

  test('a drag that ends with no jump lets the handle go; a jump keeps it until its window lands', () => {
    const idle = { start: 0, loadedStart: 0, loading: false, pending: false };
    const [m, z] = [buckets[2]!, buckets[buckets.length - 1]!];
    // Cancelled, or released where it started: released, so a grab and its end in one batch
    // cannot leave the handle held.
    expect(handleEnd(undefined, idle)).toEqual({ jump: undefined, top: false, hold: false });
    expect(handleEnd(buckets[0], idle)).toEqual({ jump: undefined, top: true, hold: false });
    expect(handleEnd(m, idle)).toEqual({ jump: m, top: false, hold: true });
    // Still held while an earlier jump's window is pending or loading.
    expect(handleEnd(undefined, { ...idle, start: z.startOffset, pending: true }).hold).toBe(true);
    expect(handleEnd(z, { ...idle, start: z.startOffset, loading: true })).toEqual({ jump: undefined, top: false, hold: true });
    let shown = false;
    const timers = new Map<number, () => void>();
    let next = 0;
    const later = ((run: () => void) => { timers.set(++next, run); return next; }) as unknown as typeof setTimeout;
    const cancelTimer = ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout;
    const showing = handleShowing(value => { shown = value; }, later, cancelTimer);
    // A grant holds it; a cancel in the same batch, before `drag` ever changes, lets it go.
    showing.scrolled();
    showing.hold(true);
    showing.hold(handleEnd(undefined, idle).hold);
    expect(timers.size).toBe(1);
    [...timers.values()].forEach(run => run());
    expect(shown).toBe(false);
  });

  test('the handle shows on scroll, waits while held and hides once the timer runs out', () => {
    const timers = new Map<number, () => void>();
    let next = 0;
    const later = ((run: () => void, ms: number) => {
      expect(ms).toBe(HANDLE_HIDE_MS);
      timers.set(++next, run);
      return next;
    }) as unknown as typeof setTimeout;
    const cancel = ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout;
    const fire = () => {
      const runs = [...timers.values()];
      timers.clear();
      for (const run of runs) run();
    };
    const seen: boolean[] = [];
    const showing = handleShowing(shown => seen.push(shown), later, cancel);

    showing.hold(true);
    showing.hold(false);
    expect(seen).toEqual([]);
    expect(timers.size).toBe(0);

    showing.scrolled();
    showing.scrolled();
    expect(seen).toEqual([true]);
    expect(timers.size).toBe(1);
    fire();
    expect(seen).toEqual([true, false]);

    // A drag (or a jumped window loading) holds it: no timer runs until it lets go.
    showing.scrolled();
    showing.hold(true);
    expect(timers.size).toBe(0);
    showing.scrolled();
    expect(timers.size).toBe(0);
    showing.hold(false);
    expect(timers.size).toBe(1);
    expect(seen).toEqual([true, false, true]);
    fire();
    expect(seen).toEqual([true, false, true, false]);

    showing.scrolled();
    showing.cancel();
    expect(timers.size).toBe(0);
  });
});

describe('held arrow on tvOS', () => {
  const clock = () => {
    let now = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    let id = 0;
    return {
      now: () => now,
      later: ((run: () => void, ms: number) => { timers.set(++id, { at: now + ms, run }); return id; }) as unknown as typeof setTimeout,
      cancel: ((handle: number) => { timers.delete(handle); }) as unknown as typeof clearTimeout,
      tick(ms: number) {
        now += ms;
        for (const [key, timer] of [...timers]) if (timer.at <= now) { timers.delete(key); timer.run(); }
      },
    };
  };
  const right = (eventKeyAction: number) => ({ eventType: 'right', eventKeyAction });
  const longRight = (eventKeyAction: number) => ({ eventType: 'longRight', eventKeyAction });
  const setup = () => {
    const time = clock();
    const seen: boolean[] = [];
    const lock = heldMoveLock(locked => seen.push(locked), time.later, time.cancel, time.now);
    /** The focus engine moves from one card to the next: blur, then focus in the same update. */
    const step = () => { lock.left(); lock.moved(); };
    return { time, seen, lock, step };
  };

  test('a held Right closes the letters from its first move until it is let go, however long', () => {
    const { time, seen, lock, step } = setup();
    step(); // second-to-last card -> last card, the press still down
    time.tick(500); // the first repeat would come now; the long press is reported with it
    lock.key(longRight(0));
    time.tick(3000);
    step(); // a mid-row hold keeps moving cards
    time.tick(30_000); // no timer opens a hold, however long
    expect(seen).toEqual([true]);
    lock.key(longRight(1));
    expect(seen).toEqual([true, false]);
  });

  test('a fresh press after the release enters: the press that reached the last card has ended', () => {
    const { time, seen, lock, step } = setup();
    step();
    time.tick(90);
    lock.key(right(1));
    expect(seen).toEqual([true, false]);
  });

  test('a card focused by code does not close the letters, so a quick fresh Right still enters', () => {
    const { time, seen, lock } = setup();
    lock.moved(); // focus placed on the last card from the letters or by a jump: no card blurred
    lock.key(right(1)); // a fresh Right 200 ms later, released
    time.tick(200);
    expect(seen).toEqual([]);
    // A card blurred long before does not count either.
    lock.left();
    time.tick(CARD_STEP_MS + 1);
    lock.moved();
    expect(seen).toEqual([]);
  });

  test('any release opens, so a long press whose end was missed is undone by the next key', () => {
    const { time, seen, lock, step } = setup();
    step();
    lock.key(longRight(0));
    // the long press's own end is lost; the next ordinary press's release opens
    lock.key(right(1));
    expect(seen).toEqual([true, false]);
    time.tick(CARD_STEP_MS + 1);
    step();
    lock.key(longRight(0));
    lock.key({ eventType: 'menu', eventKeyAction: 1 });
    expect(seen).toEqual([true, false, true, false]);
  });

  test('a tap whose release JS hears before the card focus does not close the letters', () => {
    const { time, seen, lock, step } = setup();
    lock.key(right(1)); // the release first
    time.tick(10);
    step(); // then the focus update of that same tap
    expect(seen).toEqual([]);
    // A later held press is still caught.
    time.tick(CARD_STEP_MS + 1);
    step();
    expect(seen).toEqual([true]);
  });

  test('a tap then a hold begun within 100 ms: the hold still closes the letters', () => {
    const { time, seen, lock, step } = setup();
    step(); // the tap moves to the second-to-last card
    time.tick(80);
    lock.key(right(1)); // its release, after the move: it belongs to that move
    time.tick(40);
    step(); // a new press, held, moves to the last card
    expect(seen).toEqual([true, false, true]);
    time.tick(400);
    lock.key(longRight(0));
    time.tick(3000);
    expect(seen).toEqual([true, false, true]);
    lock.key(longRight(1));
    expect(seen).toEqual([true, false, true, false]);
  });

  test('a long press on a card closes the letters even when its move did not', () => {
    const { seen, lock } = setup();
    lock.moved(); // focus placed by code: open
    lock.key(longRight(0)); // a hold starts on that card
    expect(seen).toEqual([true]);
    lock.key(longRight(1));
    expect(seen).toEqual([true, false]);
    // A hold in the letters (no card focused) does not close them.
    lock.left();
    lock.key(longRight(0));
    expect(seen).toEqual([true, false]);
  });

  test('leaving the app opens the letters', () => {
    const { seen, lock, step } = setup();
    step();
    lock.key(longRight(0));
    lock.interrupt();
    expect(seen).toEqual([true, false]);
  });

  test('a move with no release heard and no long press (a swipe) opens after a short wait', () => {
    const { time, seen, step } = setup();
    step();
    time.tick(HELD_MOVE_MS - 1);
    expect(seen).toEqual([true]);
    time.tick(1);
    expect(seen).toEqual([true, false]);
  });
});

describe('ten-foot letters that do not fit at the floor', () => {
  // Lounge, the tightest built-in skin, at Android TV's 540 dp: 279 dp for the strip, rows of 10.
  const height = 279;
  const rows = tenFootRows(0.5, 1);
  const make = (count: number) => Array.from({ length: count }, (_, index) =>
    ({ key: `k${index}`, label: `L${index}`, count: 1 + index, startOffset: index * 50 }));

  for (const count of [28, 30, 40]) test(`${count} buckets: every one drawn, the strip scrolls, the focused one always in view`, () => {
    const buckets = [...make(count), { key: 'empty', label: 'E', count: 0, startOffset: count * 50 }];
    const fit = fitLetters(buckets, height, rows, true);
    expect(fit.scroll).toBe(true);
    expect(fit.row).toBe(rows.minimum);
    expect(fit.letters.map(bucket => bucket.key)).toEqual(make(count).map(bucket => bucket.key));
    // A pointer host keeps spreading.
    expect(fitLetters(buckets, height, rows).letters.length).toBeLessThan(count);
    // Down from the first letter to the last and back up: the focused row stays wholly inside the window.
    let offset = 0;
    const walk = [...Array(count).keys(), ...[...Array(count).keys()].reverse()];
    for (const index of walk) {
      offset = keepRowInView(offset, index, fit.row, count, height);
      expect(index * fit.row).toBeGreaterThanOrEqual(offset);
      expect((index + 1) * fit.row).toBeLessThanOrEqual(offset + height);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThanOrEqual(count * fit.row - height);
    }
    expect(keepRowInView(0, count - 1, fit.row, count, height)).toBe(count * fit.row - height);
    expect(keepRowInView(999, 0, fit.row, count, height)).toBe(0);
  });

  test('letters that fit at the floor do not scroll', () => {
    const fit = fitLetters(make(27), height, rows, true);
    expect(fit.scroll).toBe(false);
    expect(fit.letters.length).toBe(27);
  });
});

describe('the phone handle and the scroll indicator', () => {
  test('the handle counts as present from its fade-in, through a drag, until its fade-out ends', () => {
    let now = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    let id = 0;
    const later = ((run: () => void, ms: number) => { timers.set(++id, { at: now + ms, run }); return id; }) as unknown as typeof setTimeout;
    const cancel = ((handle: number) => { timers.delete(handle); }) as unknown as typeof clearTimeout;
    const tick = (ms: number) => {
      now += ms;
      for (const [key, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (timer.at <= now) { timers.delete(key); timer.run(); }
    };
    const reported: boolean[] = [];
    const presence = handlePresence(present => reported.push(present), 150, later, cancel);
    // The handle component draws `shown` and hands it on, as its layout effect does.
    const showing = handleShowing(shown => presence.shown(shown, false), later, cancel);

    expect(reported).toEqual([]);
    showing.scrolled(); // fade-in starts: the indicator gives way at once
    expect(reported).toEqual([true]);
    tick(1000);
    showing.hold(true); // a drag holds the grip
    tick(5000);
    expect(reported).toEqual([true]);
    showing.hold(false);
    tick(HANDLE_HIDE_MS - 1);
    expect(reported).toEqual([true]);
    tick(1); // the grip starts to fade and stops taking input; it is still drawn
    expect(reported).toEqual([true]);
    tick(149);
    expect(reported).toEqual([true]);
    tick(1); // faded to nothing: the indicator comes back
    expect(reported).toEqual([true, false]);
    // A scroll during the fade keeps it present without a gap.
    showing.scrolled();
    tick(HANDLE_HIDE_MS + 50);
    showing.scrolled();
    tick(200);
    expect(reported).toEqual([true, false, true]);
    // Reduce Motion draws no fade: gone at once.
    presence.shown(false, true);
    expect(reported).toEqual([true, false, true, false]);
    // The track lost its height while shown (a rotation): not present at once, no fade awaited.
    presence.shown(true, false);
    presence.cancel();
    tick(0);
    expect(reported).toEqual([true, false, true, false, true, false]);
    // Unmounted while shown: not present.
    presence.shown(true, false);
    presence.cancel();
    expect(reported).toEqual([true, false, true, false, true, false, true, false]);
  });
});
