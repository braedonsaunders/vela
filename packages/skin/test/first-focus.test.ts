import { expect, test } from 'bun:test';
import type { Focusable } from '../src/escape';
import { firstFocus } from '../src/first-focus';
import { deferOpeningFocus, holdOpeningFocus, releaseOpeningFocus } from '../src/opening-hold';
import { openingPressSince } from '../src/route-focus-policy';

function setup(autonomousFocus = true) {
  const moves: Focusable[] = [];
  const pending = new Set<() => void>();
  let viewerMoved = false;
  let time = 0;
  let active: Focusable | undefined;
  const focus = firstFocus({
    autonomousFocus,
    now: () => time,
    move: target => { moves.push(target); },
    viewerMovedSince: () => viewerMoved,
    pressedSince: () => viewerMoved,
    activeElement: () => active,
    whenLaidOut: (_target, _primary, ready) => ready(),
    schedule: (_ms, callback) => {
      pending.add(callback);
      return () => { pending.delete(callback); };
    },
  });
  const runTimers = () => {
    for (const callback of [...pending]) {
      if (pending.delete(callback)) callback();
    }
  };
  return { focus, moves, runTimers, advanceTo: (value: number) => { time = value; },
    viewerMoves: () => { viewerMoved = true; }, setActive: (target: Focusable) => { active = target; } };
}

test('first layout focuses the primary action once and its focus event settles the route', () => {
  const { focus, moves, runTimers } = setup();
  const primary = {};
  focus.primaryLaidOut(primary);
  focus.primaryLaidOut(primary);
  expect(moves).toHaveLength(1);
  expect(moves[0]).toBe(primary);

  focus.focused(primary);
  focus.offer({}, 'play', true);
  runTimers();
  expect(moves).toEqual([primary]);
});

test('another control taking focus on its own leaves the opening retry active', () => {
  const { focus, moves, runTimers } = setup();
  const primary = {};
  focus.primaryLaidOut(primary);
  focus.focused({});
  runTimers();
  expect(moves).toEqual([primary, primary]);
});

test('browser focus on Disc menu settles the opening even after Play was requested', () => {
  const { focus, moves, runTimers, setActive } = setup(false);
  const play = {};
  const discMenu = {};
  focus.primaryLaidOut(play, true);
  focus.focused(play);
  setActive(discMenu);
  focus.focused(discMenu);
  runTimers();
  focus.primaryLaidOut(play, true);
  expect(moves).toEqual([play]);
});

test('browser focus on Disc menu also wins before Play is laid out', () => {
  const { focus, moves, runTimers } = setup(false);
  focus.focused({});
  focus.primaryLaidOut({}, true);
  runTimers();
  expect(moves).toEqual([]);
});

test('a viewer move before primary layout leaves focus with the viewer', () => {
  const { focus, moves, runTimers, viewerMoves } = setup();
  viewerMoves();
  focus.primaryLaidOut({});
  runTimers();
  expect(moves).toEqual([]);
});

test('the featured title acknowledging opening focus cancels its delayed retry', () => {
  const { focus, moves, runTimers } = setup();
  const featured = {};
  focus.offer(featured, 'select');
  runTimers();
  focus.focused(featured);
  runTimers();
  expect(moves).toEqual([featured]);
});

test('an acknowledged fallback still allows a late primary action to take initial focus', () => {
  const { focus, moves, runTimers } = setup();
  const fallback = {};
  const primary = {};
  focus.offer(fallback, 'select');
  runTimers();
  focus.focused(fallback);
  focus.offer(primary, 'play');
  focus.focused(primary);
  runTimers();
  expect(moves).toEqual([fallback, primary]);
});

test('the featured target can request focus through its guide and acknowledge by control', () => {
  const { focus, moves, runTimers } = setup();
  const featured = {};
  const requests: Focusable[] = [];
  focus.offer(featured, 'select', false, () => {
    requests.push(featured);
    focus.focused(featured);
  });
  runTimers();
  runTimers();
  expect(requests).toEqual([featured]);
  expect(moves).toEqual([]);
});

test('a title primary can replace a provisional season after a slow title read', () => {
  const { focus, moves, runTimers, advanceTo } = setup();
  const season = {};
  const play = {};
  focus.offer(season, 'select');
  runTimers();
  focus.focused(season);
  advanceTo(6000);
  focus.primaryLaidOut(play, true);
  focus.focused(play);
  runTimers();
  expect(moves).toEqual([season, play]);
});

test('an automatic focus handoff to a season is corrected during opening', () => {
  const { focus, moves, runTimers } = setup();
  const play = {};
  focus.primaryLaidOut(play, true);
  focus.focused(play);
  focus.focused({});
  runTimers();
  expect(moves).toEqual([play, play]);
});

test('a detail action taking focus cancels opening Play focus before and after layout', () => {
  for (const playAlreadyRequested of [false, true]) {
    const { focus, moves, runTimers } = setup();
    const play = {};
    if (playAlreadyRequested) focus.primaryLaidOut(play, true);
    focus.claim();
    focus.primaryLaidOut(play, true);
    focus.offer(play, 'play', true);
    runTimers();
    expect(moves).toEqual(playAlreadyRequested ? [play] : []);
  }
});

test('a change of active element cancels the delayed title primary request', () => {
  const { focus, moves, runTimers, setActive } = setup();
  const play = {};
  focus.primaryLaidOut(play, true);
  setActive({});
  runTimers();
  expect(moves).toEqual([play]);
});

test('closing the title or moving deliberately cancels its pending focus retry', () => {
  for (const intervention of ['detach', 'direction']) {
    const { focus, moves, runTimers, viewerMoves } = setup();
    const play = {};
    let attached = true;
    focus.primaryLaidOut(play, true, () => attached);
    if (intervention === 'detach') attached = false;
    else viewerMoves();
    runTimers();
    expect(moves).toEqual([play]);
  }
});

test('the opening Select release gets a grace period but a direction takes over immediately', () => {
  expect(openingPressSince(1000, 0, 1100)).toBe(false);
  expect(openingPressSince(1000, 1100, 1100)).toBe(true);
  expect(openingPressSince(1000, 0, 1450)).toBe(true);
});

test('asking for the content again gives focus to the primary action that arrives', () => {
  const { focus, moves, runTimers, advanceTo } = setup();
  const again = {};
  focus.offer(again, 'retry');
  runTimers();
  focus.focused(again);
  focus.claim();
  focus.offer({}, 'play');
  expect(moves).toEqual([again]);

  advanceTo(60_000);
  focus.reopen();
  // The engine moves focus to the bar when the button goes, before the page has its content.
  focus.focused({});
  const play = {};
  advanceTo(75_000);
  focus.offer(play, 'play');
  expect(moves).toEqual([again, play]);
});

test('a viewer who moves on while the content is read again keeps that focus', () => {
  const { focus, moves, runTimers, viewerMoves } = setup();
  focus.reopen();
  viewerMoves();
  focus.offer({}, 'play');
  runTimers();
  expect(moves).toEqual([]);
});

test('a page that opens under a notice places its first focus once the notice has gone', () => {
  const moves: Focusable[] = [];
  const open = () => firstFocus({
    move: target => { moves.push(target); }, defer: deferOpeningFocus,
    viewerMovedSince: () => false, pressedSince: () => false, activeElement: () => undefined,
    whenLaidOut: (_target, _primary, ready) => ready(), schedule: () => () => undefined,
  });
  const primary = {};
  holdOpeningFocus();
  open().primaryLaidOut(primary);
  expect(moves).toEqual([]);
  expect(releaseOpeningFocus(true)).toBe(true);
  expect(moves).toEqual([primary]);

  // The viewer walked out of the notice: nothing moves the focus they placed.
  holdOpeningFocus();
  open().primaryLaidOut({});
  expect(releaseOpeningFocus(false)).toBe(false);
  expect(releaseOpeningFocus(true)).toBe(false);
  open().primaryLaidOut(primary);
  expect(moves).toEqual([primary, primary]);
});
