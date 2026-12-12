import { expect, test } from 'bun:test';
import { gridIntentFocus, gridIntentIndices } from '../src/grid-intent';
import { jumpFocusLoop } from '../src/widgets/library/jump-model';

function setup(total = 200, more = true) {
  const frames: (() => void)[] = [];
  const targets: number[] = [];
  const quiet: (() => void)[] = [];
  const windows: Parameters<Parameters<typeof gridIntentFocus>[0]['window']>[0][] = [];
  const pages: true[] = [];
  const delayed: (() => void)[] = [];
  let now = 0;
  const shape = { columns: 6, shown: 24, total, more };
  const grid = gridIntentFocus({
    later: task => { frames.push(task); }, afterMount: task => { frames.push(task); }, window: value => { windows.push(value); },
    page: () => { pages.push(true); }, whenQuiet: task => { quiet.splice(0, quiet.length, task); },
    now: () => now, afterDelay: task => { delayed.push(task); },
  });
  grid.shape(shape);
  function draw(index: number) {
    return grid.register(index, { requestTVFocus: () => { targets.push(index); } }, index + 1);
  }
  function key(index: number, type = 'down', repeatCount = 0) {
    return grid.key({ eventType: type, eventKeyAction: 0, gridIntent: true, focusTag: index + 1, repeatCount });
  }
  function frame() {
    for (const task of frames.splice(0)) task();
  }
  draw(0);
  grid.focused(0);
  return {
    grid, draw, key, frame, targets, windows, pages, shape, delayed,
    quiet: () => quiet.shift()?.(),
    advance(ms: number) { now += ms; },
  };
}

test('a whole tap train counts into one destination and never focuses an intermediate mount', () => {
  const h = setup();
  for (let i = 0; i < 20; i++) expect(h.key(0)).toBe(true);
  expect(h.grid.pending).toEqual({ row: 20, column: 0 });
  h.frame();
  expect(h.windows).toEqual([{ center: 0, destination: 120 }]);
  expect(gridIntentIndices(h.windows[0]!, 6, 200)).toEqual([...Array.from({ length: 12 }, (_, index) => index), 120]);
  h.draw(114);
  h.frame();
  expect(h.targets).toEqual([]);
  h.draw(120);
  h.frame();
  h.frame();
  expect(h.targets).toEqual([120]);
  h.grid.blurred(0);
  h.grid.focused(120);
  h.frame();
  expect(h.grid.pending).toBeNull();
  h.quiet();
  expect(h.windows.at(-1)).toEqual({ center: 20 });
});

test('a reversal retargets the logical cursor, even while the original focus is unchanged', () => {
  const h = setup();
  for (let i = 0; i < 8; i++) h.key(0);
  h.frame();
  for (const direction of ['up', 'up', 'right']) h.key(0, direction);
  h.draw(48);
  h.draw(37);
  h.frame();
  expect(h.targets).toEqual([37]);
});

test('a burst prefetches once and retains its destination over a page boundary', () => {
  const h = setup(100);
  for (let i = 0; i < 5; i++) h.key(0);
  h.frame();
  expect(h.pages).toEqual([true]);
  for (let i = 0; i < 26; i++) h.key(0);
  h.frame();
  expect(h.pages).toEqual([true]);
  expect(h.grid.pending).toEqual({ row: 31, column: 0 });
  expect(h.targets).toEqual([]);
  h.grid.shape({ ...h.shape, total: 200 });
  h.draw(186);
  h.frame();
  expect(h.targets).toEqual([186]);
});

test('nearby page prefetch waits for focus when the destination is already loaded', () => {
  const h = setup();
  for (let i = 0; i < 31; i++) h.key(0);
  h.frame();
  h.draw(186);
  h.frame();
  expect(h.targets).toEqual([186]);
  expect(h.pages).toHaveLength(0);
  h.grid.focused(186);
  expect(h.pages).toHaveLength(0);
  h.quiet();
  expect(h.pages).toEqual([true]);
});

test('focus within the current viewport does not mount another row in the quiet window', () => {
  const h = setup();
  h.draw(6);
  h.key(0);
  h.frame();
  expect(h.targets).toEqual([6]);
  h.grid.focused(6);
  h.quiet();
  expect(h.windows).toEqual([]);
});

test('a new target waits for native focus acknowledgment and keeps the intervening input', () => {
  const h = setup();
  h.draw(6);
  h.key(0);
  h.frame();
  h.key(0);
  h.draw(12);
  h.frame();
  expect(h.targets).toEqual([6]);
  h.grid.focused(6);
  h.frame();
  expect(h.targets).toEqual([6, 12]);
  expect(h.grid.pending).toEqual({ row: 2, column: 0 });
  h.grid.focused(12);
  expect(h.grid.pending).toBeNull();
});

test('a final partial row clamps to its last card', () => {
  const h = setup(8, false);
  h.draw(5);
  h.draw(7);
  h.grid.focused(5);
  h.key(5);
  h.frame();
  expect(h.targets).toEqual([7]);
});

test('held repeats defer superseded mounts and release flushes their final destination', () => {
  const h = setup();
  for (let i = 0; i < 4; i++) h.key(0);
  h.frame();
  expect(h.windows.at(-1)).toEqual({ center: 0, destination: 24 });
  h.advance(50);
  h.key(0, 'down', 1);
  h.frame();
  h.advance(50);
  h.key(0, 'down', 2);
  h.frame();
  expect(h.delayed).toHaveLength(1);
  expect(h.windows).toHaveLength(1);
  h.grid.key({ eventType: 'down', eventKeyAction: 1 });
  h.frame();
  expect(h.windows.at(-1)).toEqual({ center: 0, destination: 36 });
  h.draw(36);
  h.frame();
  expect(h.targets).toEqual([36]);
});

test('a fresh end-ward press reported as the row exit goes to the letters, and only from this grid', () => {
  let exits = 0;
  let enters = true;
  const grid = gridIntentFocus({
    later: task => task(), afterMount: task => task(), window: () => {}, whenQuiet: () => {},
    now: () => 0, afterDelay: () => {}, exit: () => { exits++; return enters; },
  });
  grid.shape({ columns: 6, shown: 24, total: 200, more: true });
  grid.register(5, { requestTVFocus: () => {} }, 6);
  grid.focused(5);
  expect(grid.key({ eventType: 'right', eventKeyAction: 0, gridExit: true, focusTag: 6 })).toBe(true);
  expect(exits).toBe(1);
  expect(grid.pending).toBeNull();
  // Another grid's card, and the release, are not this grid's exit.
  expect(grid.key({ eventType: 'right', eventKeyAction: 0, gridExit: true, focusTag: 99 })).toBe(false);
  expect(grid.key({ eventType: 'right', eventKeyAction: 1, gridExit: true, focusTag: 6 })).toBe(false);
  expect(exits).toBe(1);
  enters = false;
  expect(grid.key({ eventType: 'right', eventKeyAction: 0, gridExit: true, focusTag: 6 })).toBe(false);
});

test('a first-card request draws an undrawn card before focusing it, and waits for the grid', () => {
  const early = gridIntentFocus({
    later: () => {}, afterMount: () => {}, window: () => {}, whenQuiet: () => {}, now: () => 0, afterDelay: () => {},
  });
  // Before the grid has drawn its shape there is no card to ask for: the caller asks again.
  expect(early.request(0)).toBe(false);

  const h = setup();
  for (let i = 0; i < 30; i++) h.key(0);
  h.frame();
  h.draw(180);
  h.frame();
  h.frame();
  h.grid.blurred(0);
  h.grid.focused(180);
  h.frame();
  h.quiet();
  expect(h.windows.at(-1)).toEqual({ center: 30 });
  // The jumped window's first card is far above the rows drawn around focus.
  h.targets.length = 0;
  // Its row left the drawn window as focus went down.
  h.draw(0)();
  // No card to focus yet: the request waits for it, and the caller moves on to confirming.
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  expect(h.windows.at(-1)).toMatchObject({ center: 30, destination: 0 });
  expect(h.targets).toEqual([]);
  h.draw(0);
  h.frame();
  h.frame();
  expect(h.targets).toEqual([0]);
  // Focus lands: a later ask issues nothing more. The card was focused once.
  h.grid.blurred(180);
  h.grid.focused(0);
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  expect(h.targets).toEqual([0]);
  expect(h.grid.request(200)).toBe(false);
});

/** Focus at 180, far below the first card, whose row is not drawn. */
function awayFromFirst() {
  const h = setup();
  for (let i = 0; i < 30; i++) h.key(0);
  h.frame();
  h.draw(180);
  h.frame();
  h.frame();
  h.grid.blurred(0);
  h.grid.focused(180);
  h.frame();
  h.quiet();
  h.draw(0)();
  h.targets.length = 0;
  return h;
}

test('a viewer who moves on after the first card took focus is not pulled back by a later ask', () => {
  const h = awayFromFirst();
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  h.draw(0);
  h.frame();
  h.frame();
  expect(h.targets).toEqual([0]);
  h.grid.blurred(180);
  h.grid.focused(0);
  // The viewer goes right before the loop's next step.
  h.draw(1);
  h.grid.blurred(0);
  h.grid.focused(1);
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  expect(h.targets).toEqual([0]);
});

test('focus the viewer moves while the first card is still drawing ends the request', () => {
  const h = awayFromFirst();
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  // The viewer moves within the grid before the card mounts.
  h.draw(181);
  h.grid.blurred(180);
  h.grid.focused(181);
  h.draw(0);
  h.frame();
  h.frame();
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  h.frame();
  expect(h.targets).toEqual([]);
});

test('a first-card request dropped before its card mounts leaves focus alone', () => {
  const h = awayFromFirst();
  expect(h.grid.request(0)).toBe(true);
  h.frame();
  h.grid.drop();
  h.draw(0);
  h.frame();
  h.frame();
  expect(h.targets).toEqual([]);
  expect(h.grid.pending).toBeNull();
  // A new jump asks afresh.
  expect(h.grid.request(0)).toBe(true);
  expect(h.targets).toEqual([0]);
});

test('a first-card request native focus dropped is issued again on the next ask', () => {
  const h = setup();
  for (let i = 0; i < 30; i++) h.key(0);
  h.frame();
  h.draw(180);
  h.frame();
  h.frame();
  h.grid.blurred(0);
  h.grid.focused(180);
  h.frame();
  h.quiet();
  h.targets.length = 0;
  // The card is drawn: the request goes to native focus at once.
  expect(h.grid.request(0)).toBe(true);
  expect(h.targets).toEqual([0]);
  // Android declined it (no focus event). The next ask issues it again instead of waiting.
  expect(h.grid.request(0)).toBe(true);
  expect(h.targets).toEqual([0, 0]);
  h.grid.blurred(180);
  h.grid.focused(0);
  h.frame();
  expect(h.grid.pending).toBeNull();
  // Focus is there: nothing more is asked.
  expect(h.grid.request(0)).toBe(true);
  expect(h.targets).toEqual([0, 0]);
});

/** The Jump panel's path: no confirmation of its own, so the grid's `answered` stands in. */
function panelLoop(h: ReturnType<typeof awayFromFirst>) {
  const steps: (() => void)[] = [];
  const settled: boolean[] = [];
  jumpFocusLoop(() => ['open:first'], () => h.grid.request(0), {
    first: 0, step: 100, giveUp: 8000, confirm: () => h.grid.answered(), settled: focused => { settled.push(focused); },
    later: ((run: () => void) => { steps.push(run); return 0; }) as unknown as typeof setTimeout, cancelTimer: (() => {}) as unknown as typeof clearTimeout, now: () => 0,
  });
  return { settled, step: () => steps.shift()?.() };
}

test('the Jump panel retries a first-card request Android dropped at mount until focus lands', () => {
  const h = awayFromFirst();
  const loop = panelLoop(h);
  loop.step();
  h.frame();
  h.draw(0);
  h.frame();
  h.frame();
  // Asked as the card mounted; Android dropped it.
  expect(h.targets).toEqual([0]);
  expect(loop.settled).toEqual([]);
  loop.step();
  expect(h.targets).toEqual([0, 0]);
  h.grid.blurred(180);
  h.grid.focused(0);
  loop.step();
  expect(loop.settled).toEqual([true]);
  expect(h.targets).toEqual([0, 0]);
});

test('the Jump panel does not pull back a viewer who moved on', () => {
  const h = awayFromFirst();
  const loop = panelLoop(h);
  loop.step();
  h.frame();
  h.draw(0);
  h.frame();
  h.frame();
  expect(h.targets).toEqual([0]);
  h.grid.blurred(180);
  h.grid.focused(0);
  h.draw(1);
  h.grid.blurred(0);
  h.grid.focused(1);
  loop.step();
  h.frame();
  expect(loop.settled).toEqual([true]);
  expect(h.targets).toEqual([0]);
});
