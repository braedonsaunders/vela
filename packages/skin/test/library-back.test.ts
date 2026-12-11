import { expect, test } from 'bun:test';
import { backHolds } from '../src/back-holds';
import { libraryBackStep } from '../src/widgets/library/back-step';

function library() {
  let handler: (() => boolean) | undefined;
  const focusAttempts: string[] = [];
  const step = libraryBackStep<string, number>(
    onBack => {
      expect(handler).toBeUndefined();
      handler = onBack;
      return () => { handler = undefined; };
    },
    tab => { focusAttempts.push(tab); return true; },
  );
  return { step, press: () => handler?.() ?? false, held: () => handler !== undefined, focusAttempts };
}

test('card focus holds one press, even when the focus request does not move focus', () => {
  const { step, press, focusAttempts } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1);
  expect(press()).toBe(true);
  expect(press()).toBe(false);
  expect(focusAttempts).toEqual(['library']);
});

for (const focusFirst of [false, true]) {
  test(`card to card with ${focusFirst ? 'focus before blur' : 'blur before focus'} keeps the hold`, () => {
    const { step, press } = library();
    step.enable(true);
    step.tab('library');
    step.focus(1);
    if (!focusFirst) step.blur(1);
    step.focus(2);
    if (focusFirst) step.blur(1);
    expect(press()).toBe(true);
  });
}

test('leaving the cards releases Back', () => {
  const { step, held } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1);
  expect(held()).toBe(true);
  step.blur(1);
  expect(held()).toBe(false);
});

test('a disabled region or missing tab leaves Back to navigation', () => {
  const { step, press } = library();
  const unregister = step.tab('library');
  step.focus(1);
  expect(press()).toBe(false);
  step.enable(true);
  unregister();
  step.focus(2);
  expect(press()).toBe(false);
  step.tab('library');
  // Registering a tab cannot hold Back by itself.
  expect(press()).toBe(false);
});

test('a blur of the focused card, tab removal, and deactivation each release Back', () => {
  const { step, press } = library();
  step.enable(true);
  const unregister = step.tab('library');
  step.focus(1);
  step.blur(1);
  expect(press()).toBe(false);
  step.focus(2);
  unregister();
  expect(press()).toBe(false);
  step.tab('collections');
  step.focus(3);
  step.enable(false);
  expect(press()).toBe(false);
  step.enable(true);
  expect(press()).toBe(false);
});

test('unregistering an outgoing strip keeps the incoming target and its hold', () => {
  const { step, press, focusAttempts } = library();
  step.enable(true);
  const unregisterOutgoing = step.tab('recommendations');
  const unregisterIncoming = step.tab('library');
  step.focus(1);
  unregisterOutgoing();
  expect(press()).toBe(true);
  expect(focusAttempts).toEqual(['library']);
  step.focus(2);
  unregisterIncoming();
  expect(press()).toBe(false);
});

test('a menu opened over a focused card takes Back first, then the card steps to the tab', () => {
  let back: (() => boolean) | undefined;
  const holds = backHolds({
    listen(handler) { back = handler; return () => { back = undefined; }; },
    now: () => 0,
    later: () => undefined,
    cancel: () => undefined,
  });
  const taken: string[] = [];
  const step = libraryBackStep<string, number>(onBack => holds.hold(onBack), tab => { taken.push(tab); return true; });
  step.enable(true);
  step.tab('library');
  step.focus(1);
  // The menu holds Back while open; focus inside it is not a card's, so it does not reach the library.
  const closeMenu = holds.hold(() => { taken.push('menu'); closeMenu(); return true; });
  step.blur(1);
  expect(back?.()).toBe(true);
  step.focus(1);
  expect(back?.()).toBe(true);
  expect(taken).toEqual(['menu', 'library']);
  expect(back).toBeUndefined();
});
