import { describe, expect, test } from 'bun:test';
import { shelfLookahead, extendLazyPrefix, gridDrawn, gridSpacerHeight, homeShelfScrollDelay, lazyBatch, lazyExtent, lazyHomeBatch, lazyInitialCount, lazyNear, lazyPitch, lazyReach, matchesLazyDemand, railFocusSlots, scrollAudience, searchGridAhead } from '../src/lazy-items';

test('rail focus keeps its destinations across undrawn and nonfocusable slots', () => {
  const rail = railFocusSlots([true, false, true, true, false, true]);
  expect(rail.slots).toEqual([0, 2, 3, 5]);
  expect(rail.positions).toEqual([0, undefined, 1, 2, undefined, 3]);
  expect(rail.slots[3]).toBe(5);
});

describe('lazily drawn rows and items', () => {
  test('extending a repeat draws only the new slots and keeps the original elements', () => {
    const items = ['one', 'two', 'three'];
    const drawn: { key: string }[] = [];
    const calls: number[] = [];
    const draw = (item: string, slot: number) => {
      calls.push(slot);
      return { key: item };
    };
    const first = extendLazyPrefix(drawn, items, draw, 2);
    const grown = extendLazyPrefix(drawn, items, draw, 3);
    expect(grown).toEqual([{ key: 'one' }, { key: 'two' }, { key: 'three' }]);
    expect(grown[0]).toBe(first[0]);
    expect(grown[1]).toBe(first[1]);
    expect(calls).toEqual([0, 1, 2]);
  });

  test('the lite first commit mounts one shelf with three cards at most', () => {
    expect(lazyInitialCount('y', true)).toBe(1);
    expect(lazyInitialCount('x', true)).toBe(3);
    expect(lazyInitialCount('x', true, true)).toBe(1);
    expect(lazyInitialCount('x', false, true)).toBe(8);
    expect(lazyInitialCount('y', false)).toBe(3);
    expect(lazyInitialCount('x', false)).toBe(8);
  });

  test('a row\'s pitch is first its offset over the drawn count, then its movement per item', () => {
    expect(lazyPitch(null, 8, 2048, 'x')).toBe(256);
    expect(lazyPitch({ count: 8, at: 2048 }, 14, 3584, 'x')).toBe(256);
  });

  test('a page\'s rows wait for two counts: content above them is not their pitch', () => {
    expect(lazyPitch(null, 3, 1800, 'y')).toBeUndefined();
    expect(lazyPitch({ count: 3, at: 1800 }, 5, 2600, 'y')).toBe(400);
    expect(lazyPitch({ count: 3, at: 1800 }, 3, 1800, 'y')).toBeUndefined();
  });

  test('the spacer holds the undrawn items, guessed until a pitch is known', () => {
    expect(lazyExtent(10, 256, 0)).toBe(2560);
    expect(lazyExtent(4, 0, 300)).toBe(1200);
    expect(lazyExtent(4, 0, 0)).toBe(1);
  });

  test('a TV row nobody has moved in holds the cards on screen, and draws ahead once it moves', () => {
    expect(lazyReach('x', false, true, false, true)).toBe(0);
    expect(lazyReach('x', true, true, false, true)).toBe(0);
    expect(lazyReach('x', true, true, false, false)).toBe(1);
    // A finger can fling any row at once, and the page itself still draws its next rows ahead.
    expect(lazyReach('x', false, false, false, true)).toBe(1.5);
    expect(lazyReach('y', false, true, false, true)).toBe(1);
  });

  test('reach: a row draws ahead only while it is itself near the screen', () => {
    const screen = { width: 1920, height: 1080 };
    expect(lazyNear('y', { x: 0, y: 2000, height: 10 }, screen, 1)).toBe(true);
    expect(lazyNear('y', { x: 0, y: 2300, height: 10 }, screen, 1)).toBe(false);
    expect(lazyNear('x', { x: 3000, y: 500, height: 300 }, screen, 1)).toBe(true);
    expect(lazyNear('x', { x: 4000, y: 500, height: 300 }, screen, 1)).toBe(false);
    expect(lazyNear('x', { x: 1000, y: 3000, height: 300 }, screen, 1)).toBe(false);
  });
});

describe('drawing ahead while scrolling and while still', () => {
  test('Home restarts its mount delay with each scroll sample', () => {
    expect(homeShelfScrollDelay(undefined, 1_000)).toBe(0);
    expect(homeShelfScrollDelay(1_000, 1_000)).toBe(350);
    expect(homeShelfScrollDelay(1_000, 1_200)).toBe(150);
    expect(homeShelfScrollDelay(1_264, 1_350)).toBe(264);
    expect(homeShelfScrollDelay(1_264, 1_614)).toBe(0);
    expect(homeShelfScrollDelay(1_264, 1_900)).toBe(0);
  });

  test('a native scroll end supplies the settled time until fresh motion arrives', () => {
    expect(homeShelfScrollDelay(1_000, 1_120, 1_120)).toBe(150);
    expect(homeShelfScrollDelay(1_000, 1_270, 1_120)).toBe(0);
    expect(homeShelfScrollDelay(1_200, 1_270, 1_120)).toBe(280);
  });

  test('zero reach fills only shelves and card slots within the viewport', () => {
    const screen = { width: 1280, height: 720 };
    expect(lazyNear('y', { x: 0, y: 719, height: 440 }, screen, 0)).toBe(true);
    expect(lazyNear('y', { x: 0, y: 720, height: 440 }, screen, 0)).toBe(false);
    expect(lazyNear('x', { x: 850, y: 930, height: 440 }, screen, 0)).toBe(false);
    expect(lazyNear('x', { x: 850, y: 520, height: 440 }, screen, 0)).toBe(true);
    expect(lazyNear('x', { x: 1380, y: 520, height: 440 }, screen, 0)).toBe(false);
    expect(lazyNear('x', { x: 850, y: -530, height: 440 }, screen, 0)).toBe(false);
  });

  test('a held direction advances only its spacer and can ask again at a new count', () => {
    const demand = { axis: 'y', spacerTag: 31, count: 1 } as const;
    expect(matchesLazyDemand('y', 31, 1, demand)).toBe(true);
    expect(matchesLazyDemand('y', 47, 1, demand)).toBe(false);
    expect(matchesLazyDemand('y', undefined, 1, demand)).toBe(false);
    expect(matchesLazyDemand('x', 31, 1, demand)).toBe(false);
    expect(matchesLazyDemand('y', 31, 2, demand)).toBe(false);
    expect(matchesLazyDemand('y', 31, 2, { ...demand, count: 2 })).toBe(true);
    expect(matchesLazyDemand('y', null, 2, { axis: 'y' })).toBe(true);
  });

  test('the settled Home batch fills the remaining space within the normal batch size', () => {
    expect(lazyHomeBatch('y', 2, true, 200, 0)).toBe(1);
    expect(lazyHomeBatch('x', 6, true, 200, 900)).toBe(2);
    expect(lazyHomeBatch('x', 6, true, 200, 201)).toBe(2);
    expect(lazyHomeBatch('x', 6, true, 200, 199)).toBe(1);
    expect(lazyHomeBatch('x', 6, true, 200, -1)).toBe(0);
    expect(lazyHomeBatch('x', 6, true, 0, 900)).toBe(1);
  });

  test('a moving scroll draws only what it is about to reach; a still one draws further ahead', () => {
    expect(lazyReach('y', true, false)).toBe(1);
    expect(lazyReach('y', false, false)).toBe(2);
    expect(lazyReach('x', false, false)).toBe(1.5);
    expect(lazyReach('y', false, true)).toBe(1);
    // A page the viewer stays on draws on at rest, never while it scrolls or on the lightweight tier.
    expect(lazyReach('y', false, true, false, false, 20)).toBe(20);
    expect(lazyReach('y', true, true, false, false, 20)).toBe(1);
    expect(lazyReach('y', false, true, true, false, 20)).toBe(1);
    // The lightweight tier preloads outside the viewport when settled.
    expect(lazyReach('y', false, true, true)).toBe(1);
    expect(lazyReach('x', true, true, true)).toBe(0);
    expect(lazyReach('y', true, true, true)).toBe(0);
    expect(lazyReach('x', false, true, true)).toBe(0.5);
  });

  test('still-time drawing comes in small pieces', () => {
    expect(lazyBatch('y', 2, true)).toBe(2);
    expect(lazyBatch('y', 2, false)).toBe(1);
    expect(lazyBatch('x', 6, false)).toBe(3);
    expect(lazyBatch('x', 1, false)).toBe(1);
    expect(lazyBatch('x', 6, true, true)).toBe(1);
    expect(lazyBatch('x', 6, false, true)).toBe(2);
    expect(lazyBatch('y', 2, true, true)).toBe(1);
  });

  test('a grid draws one batch more while its spacer is within reach, from the count measured', () => {
    expect(gridDrawn(24, 24, 50, 900, 1000, 1.5, 24)).toBe(48);
    expect(gridDrawn(24, 24, 50, 2600, 1000, 1.5, 24)).toBe(24);
    // Many scroll events measured the same count: only the first adds a batch.
    expect(gridDrawn(48, 24, 50, 900, 1000, 1.5, 24)).toBe(48);
    expect(gridDrawn(72, 72, 50, 900, 1000, 1.5, 24)).toBe(72);
  });

  test('wide Android touch search prepares two rows before they reach the viewport', () => {
    const touch = searchGridAhead(2, true);
    const other = searchGridAhead(2, false);
    expect(gridDrawn(2, 2, 40, 1450, 1000, touch.reach, touch.batch)).toBe(6);
    expect(gridDrawn(2, 2, 40, 1450, 1000, other.reach, other.batch)).toBe(2);
    expect(gridDrawn(6, 6, 40, 1800, 1000, touch.reach, touch.batch)).toBe(6);
  });

  test('narrow Android touch search prepares three rows while the spacer is still offscreen', () => {
    const ahead = searchGridAhead(2, false, true);
    expect(gridDrawn(2, 2, 40, 2000, 1000, ahead.reach, ahead.batch)).toBe(8);
    expect(gridDrawn(8, 8, 40, 2800, 1000, ahead.reach, ahead.batch)).toBe(8);
  });

  test('search can measure its sentinel without offering undrawn scroll extent', () => {
    expect(gridSpacerHeight(20, 260, 8, true)).toBe(1);
    expect(gridSpacerHeight(20, 260, 8, false)).toBe(5352);
  });

  test('a grid that grows (Show more: 50 titles to 100) draws on from where it stopped', () => {
    // At 50 titles the grid drew 72 slots and was complete; at 100 the spacer is on screen again.
    expect(gridDrawn(72, 72, 100, 400, 1000, 1.5, 24)).toBe(96);
    expect(gridDrawn(96, 96, 100, 400, 1000, 1.5, 24)).toBe(120);
    expect(gridDrawn(120, 120, 100, 400, 1000, 1.5, 24)).toBe(120);
  });

  test('a vertical box scrolling inside a route (a person or title modal\'s body) tells the route', () => {
    expect(scrollAudience(true, false, false)).toBe('route');
    expect(scrollAudience(false, false, false)).toBe('route');
    expect(scrollAudience(false, false, true)).toBe('route');
    expect(scrollAudience(false, true, true)).toBe('row');
    expect(scrollAudience(false, true, false)).toBeNull();
  });
});

test('idle lookahead builds only the next shelf and its first screen of cards', () => {
  const page = shelfLookahead();
  expect(page.needs(undefined, 1, 0, 1280)).toBe(false);
  page.focus(0);
  expect(page.needs(undefined, 1, 0, 1280)).toBe(true);
  expect(page.needs(undefined, 2, 0, 1280)).toBe(false);
  expect(page.needs(1, 3, 850, 1280)).toBe(true);
  expect(page.needs(1, 5, 1280, 1280)).toBe(false);
  expect(page.needs(2, 1, 250, 1280)).toBe(false);
  page.focus(1);
  expect(page.needs(undefined, 2, 0, 1280)).toBe(true);
  expect(page.needs(1, 3, 850, 1280)).toBe(false);
  page.focus(0);
  expect(page.needs(undefined, 3, 0, 1280)).toBe(false);
});

test('focus without scrolling wakes only the page and next mounted rail once', () => {
  const page = shelfLookahead();
  const calls: string[] = [];
  const stop = page.watch(undefined, () => calls.push('page'));
  page.watch(1, () => calls.push('one'));
  page.watch(2, () => calls.push('two'));
  page.focus(0);
  page.focus(0);
  stop();
  page.focus(1);
  expect(calls).toEqual(['page', 'one', 'two']);
});
