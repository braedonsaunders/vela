import { expect, test } from 'bun:test';
import { gridIntentFocus, gridIntentIndices, stepGridIntent } from '../src/grid-intent';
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
  const event = {
    eventType: 'right', eventKeyAction: 0, gridExit: true, focusTag: 6,
    directionPress: { id: 1, phase: 'began', direction: 'right', origin: { index: 5, columns: 6, total: 200, rtl: false } },
  } as const;
  expect(grid.key(event)).toBe(true);
  expect(exits).toBe(1);
  expect(grid.pending).toBeNull();
  expect(grid.key({ ...event, focusTag: 99 })).toBe(false);
  expect(grid.key({ ...event, eventKeyAction: 1, directionPress: { ...event.directionPress, phase: 'ended' } })).toBe(false);
  expect(grid.key({ ...event, directionPress: { ...event.directionPress, phase: 'repeat' } })).toBe(false);
  expect(exits).toBe(1);
  enters = false;
  expect(grid.key(event)).toBe(false);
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

/** The Android TV key bridge's reservation and exit for an intent grid (apps/vela/plugins/android-tv-keys.js:
 * isVelaIntentKey, isVelaIntentEnd and velaGridStep), as the key event it sends. Left and Right resolve
 * against the grid's layout direction; a press it keeps for the letters is the exit only when fresh, and
 * a repeat there is consumed and reported as such. */
function bridge(rtl: boolean, columns: number, total: number, strip: boolean) {
  // `anchored`: the card still waits for the focus the grid requested (velaIntentAnchor), which keeps
  // every direction reserved.
  return (type: 'left' | 'right' | 'up' | 'down', index: number, repeatCount = 0, anchored = false) => {
    const step = type === 'left' ? (rtl ? 'forward' : 'backward') : type === 'right' ? (rtl ? 'backward' : 'forward') : type;
    const within = step === 'up' ? index >= columns
      : step === 'down' ? Math.floor(index / columns) < Math.floor((total - 1) / columns)
      : step === 'backward' ? index % columns > 0
      : step === 'forward' ? index + 1 < total && (index + 1) % columns !== 0
      : false;
    const reserved = within || anchored;
    const end = !reserved && strip && step === 'forward' && (index + 1 >= total || (index + 1) % columns === 0);
    return {
      eventType: type, eventKeyAction: 0, repeatCount, focusTag: index + 1,
      ...(reserved ? { gridIntent: true } : {}), ...(reserved && rtl ? { gridRtl: true } : {}),
      ...(end ? { gridExit: true, directionPress: {
        id: 1, phase: repeatCount === 0 ? 'began' as const : 'repeat' as const,
        direction: type, origin: { index, columns, total, rtl },
      } } : {}),
    };
  };
}

function mirrored(total: number, rtl: boolean, strip = true) {
  const frames: (() => void)[] = [];
  let exits = 0;
  const grid = gridIntentFocus({
    later: task => { frames.push(task); }, afterMount: task => { frames.push(task); }, window: () => {},
    whenQuiet: () => {}, now: () => 0, afterDelay: () => {}, exit: () => { exits++; return true; },
  });
  grid.shape({ columns: 6, shown: total, total, more: false });
  for (let index = 0; index < total; index++) grid.register(index, { requestTVFocus: () => {} }, index + 1);
  const press = bridge(rtl, 6, total, strip);
  // The viewer's arrow toward the row's end edge and back: Right and Left, mirrored in right to left.
  const forward: 'left' | 'right' = rtl ? 'left' : 'right';
  const backward: 'left' | 'right' = rtl ? 'right' : 'left';
  return { grid, press, forward, backward, exits: () => exits, frame: () => { for (const task of frames.splice(0)) task(); } };
}

for (const rtl of [false, true]) {
  const name = rtl ? 'right to left' : 'left to right';

  test(`${name}: the end-ward arrow steps along a full row and a fresh press at its end goes to the letters`, () => {
    const h = mirrored(24, rtl);
    h.grid.focused(0);
    expect(h.grid.key(h.press(h.forward, 0))).toBe(true);
    expect(h.grid.pending).toEqual({ row: 0, column: 1 });
    h.grid.focused(1);
    h.frame();
    // Back toward the start edge.
    expect(h.grid.key(h.press(h.backward, 1))).toBe(true);
    expect(h.grid.pending).toEqual({ row: 0, column: 0 });
    h.grid.focused(0);
    h.frame();
    // The row's last card: a fresh press is the exit, a held one's repeats stay on the card.
    h.grid.focused(5);
    expect(h.grid.key(h.press(h.forward, 5, 3))).toBe(false);
    expect(h.exits()).toBe(0);
    expect(h.grid.pending).toBeNull();
    expect(h.grid.key(h.press(h.forward, 5))).toBe(true);
    expect(h.exits()).toBe(1);
    // The start-ward arrow from the row's first card is not the exit and not reserved.
    h.grid.focused(6);
    expect(h.grid.key(h.press(h.backward, 6))).toBe(false);
    expect(h.exits()).toBe(1);
  });

  test(`${name}: the last card of a partial row is its end`, () => {
    const h = mirrored(15, rtl);
    h.grid.focused(12);
    expect(h.grid.key(h.press(h.forward, 12))).toBe(true);
    expect(h.grid.pending).toEqual({ row: 2, column: 1 });
    h.grid.focused(13);
    h.frame();
    expect(h.grid.key(h.press(h.forward, 13))).toBe(true);
    h.grid.focused(14);
    h.frame();
    expect(h.grid.key(h.press(h.forward, 14, 1))).toBe(false);
    expect(h.exits()).toBe(0);
    expect(h.grid.key(h.press(h.forward, 14))).toBe(true);
    expect(h.exits()).toBe(1);
  });

  test(`${name}: held repeats and a reversal move the pending cursor the way the host reserved them`, () => {
    const h = mirrored(24, rtl);
    h.grid.focused(0);
    // Native focus stays on the first card while the cursor runs ahead.
    for (let repeat = 0; repeat < 3; repeat++) expect(h.grid.key(h.press(h.forward, 0, repeat))).toBe(true);
    expect(h.grid.pending).toEqual({ row: 0, column: 3 });
    // The host reserves the reversal through its anchor (the card still waiting for focus).
    expect(h.grid.key(h.press(h.backward, 0, 0, true))).toBe(true);
    expect(h.grid.pending).toEqual({ row: 0, column: 2 });
    // Unanchored, a start-ward press from the row's first card is the host's: the cursor is dropped.
    expect(h.grid.key(h.press(h.backward, 0))).toBe(false);
    expect(h.grid.pending).toBeNull();
  });

  test(`${name}: without the letters the row end is neither reserved nor an exit`, () => {
    const h = mirrored(24, rtl, false);
    h.grid.focused(5);
    expect(h.press(h.forward, 5)).toEqual({ eventType: h.forward, eventKeyAction: 0, repeatCount: 0, focusTag: 6 });
    expect(h.grid.key(h.press(h.forward, 5))).toBe(false);
    expect(h.exits()).toBe(0);
  });
}

test('a right-to-left step resolves Left forward and Right back; up and down are unchanged', () => {
  const shape = { columns: 6, shown: 24, total: 24, more: false };
  const at = { row: 1, column: 2 };
  expect(stepGridIntent(at, 'left', shape, true)).toEqual({ row: 1, column: 3 });
  expect(stepGridIntent(at, 'right', shape, true)).toEqual({ row: 1, column: 1 });
  expect(stepGridIntent(at, 'left', shape)).toEqual({ row: 1, column: 1 });
  expect(stepGridIntent(at, 'up', shape, true)).toEqual({ row: 0, column: 2 });
  expect(stepGridIntent(at, 'down', shape, true)).toEqual({ row: 2, column: 2 });
});

test('a rail steps by the key in either layout direction: its host reserves it so and reports no grid direction', () => {
  const rail = gridIntentFocus({
    axis: 'horizontal', later: task => task(), afterMount: task => task(), window: () => {}, whenQuiet: () => {},
    now: () => 0, afterDelay: () => {},
  });
  rail.shape({ columns: 8, shown: 8, total: 8 });
  for (let index = 0; index < 8; index++) rail.register(index, { requestTVFocus: () => {} }, index + 1);
  rail.focused(3);
  expect(rail.key({ eventType: 'left', eventKeyAction: 0, gridIntent: true, focusTag: 4 })).toBe(true);
  expect(rail.pending).toEqual({ row: 0, column: 2 });
});

function rail(count: number) {
  const frames: (() => void)[] = [], cards = new Map<string, { requestTVFocus(): void }>(), remove = new Map<string, () => void>();
  const delayed: (() => void)[] = [], deaf = new Set<string>();
  let order: string[] = [], native = '', lost = 0;
  const row = gridIntentFocus({
    axis: 'horizontal', later: task => { frames.push(task); }, afterMount: task => { frames.push(task); }, window: () => {}, whenQuiet: () => {},
    now: () => 0, afterDelay: task => { delayed.push(task); },
  });
  /** Android reports a move of focus only: a request for the card that already has it changes nothing. */
  const take = (id: string) => { if (lost > 0) { lost--; return; } if (deaf.has(id) || native === id) return; native = id; row.focused(order.indexOf(id)); };
  const card = (id: string) => cards.get(id) ?? cards.set(id, { requestTVFocus: () => take(id) }).get(id)!;
  function show(next: string[]) {
    for (const id of order) if (order.indexOf(id) !== next.indexOf(id)) remove.get(id)?.();
    for (const [index, id] of next.entries()) if (order.indexOf(id) !== index) remove.set(id, row.register(index, card(id), id.charCodeAt(0)));
    order = next;
    row.shape({ columns: next.length, shown: next.length, total: next.length });
  }
  function press(type: string) {
    row.key({ eventType: type, eventKeyAction: 0, gridIntent: true, focusTag: native.charCodeAt(0) });
    while (frames.length || delayed.length) (frames.shift() ?? delayed.shift())!();
    return native;
  }
  show([...'ABCDEFGH'].slice(0, count));
  return { show, press, take, lose(count: number) { lost = count; }, deafen(id: string) { deaf.add(id); } };
}

test('a title added in front of the focused card leaves Left and Right working', () => {
  const h = rail(6);
  h.take('D');
  h.show([...'XABCDEF']);
  expect(h.press('right')).toBe('E');
  expect(h.press('left')).toBe('D');
  expect(h.press('left')).toBe('C');
});

test('a title taken away in front of the focused card skips no card', () => {
  const h = rail(6);
  h.take('D');
  h.show([...'BCDEF']);
  expect(h.press('right')).toBe('E');
  expect(h.press('left')).toBe('D');
});

test('titles changing places in a row of the same length keep the focused card as the start', () => {
  const h = rail(6);
  h.take('C');
  h.show([...'FABCDE']);
  expect(h.press('left')).toBe('B');
  expect(h.press('right')).toBe('C');
  expect(h.press('right')).toBe('D');
});

test('a focus request that was lost is made again', () => {
  const h = rail(6);
  h.take('C');
  h.lose(3);
  expect(h.press('right')).toBe('D');
  expect(h.press('left')).toBe('C');
});

test('a card that never takes focus holds neither the row nor the cards behind it', () => {
  const h = rail(6);
  h.take('C');
  h.deafen('D');
  expect(h.press('right')).toBe('C');
  expect(h.press('left')).toBe('B');
  expect(h.press('right')).toBe('C');
  expect(h.press('right')).toBe('C');
  expect(h.press('right')).toBe('E');
});
