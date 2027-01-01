import { expect, test } from 'bun:test';
import { backHolds } from '../src/back-holds';
import { LIBRARY_BACK_HOLD, libraryBackStep, libraryTabChoice } from '../src/widgets/library/back-step';
import { letterBackOwner } from '../src/widgets/library/jump-model';

function frames() {
  const queue = new Set<() => void>();
  return {
    defer(fire: () => void) {
      const entry = () => fire();
      queue.add(entry);
      return () => { queue.delete(entry); };
    },
    flush() {
      const due = [...queue];
      queue.clear();
      for (const fire of due) fire();
    },
  };
}

function library() {
  let handler: (() => boolean) | undefined;
  let holds = 0;
  const focusAttempts: string[] = [];
  const frame = frames();
  const step = libraryBackStep<string, number>(
    onBack => {
      expect(handler).toBeUndefined();
      handler = onBack;
      holds++;
      return () => { handler = undefined; };
    },
    tab => { focusAttempts.push(tab); return true; },
    frame.defer,
  );
  return { step, press: () => handler?.() ?? false, held: () => handler !== undefined, holds: () => holds, flush: frame.flush, focusAttempts };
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
  test(`card to card with ${focusFirst ? 'focus before blur' : 'blur before focus'} keeps one hold throughout`, () => {
    const { step, press, held, holds, flush } = library();
    step.enable(true);
    step.tab('library');
    step.focus(1);
    if (!focusFirst) {
      step.blur(1);
      // A Back between the blur and the next card's focus still goes to the tab.
      expect(held()).toBe(true);
    }
    step.focus(2);
    if (focusFirst) step.blur(1);
    flush();
    expect(holds()).toBe(1);
    expect(press()).toBe(true);
  });
}

test('a Back between one card blurring and the next focusing goes to the tab', () => {
  const { step, press, focusAttempts } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1);
  step.blur(1);
  expect(press()).toBe(true);
  expect(focusAttempts).toEqual(['library']);
});

test('leaving the cards releases Back a frame later', () => {
  const { step, held, flush } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1);
  expect(held()).toBe(true);
  step.blur(1);
  expect(held()).toBe(true);
  flush();
  expect(held()).toBe(false);
});

test('removing the focused card, tab removal, and deactivation release Back at once', () => {
  const { step, held } = library();
  step.enable(true);
  const unregister = step.tab('library');
  step.focus(1);
  step.remove(2);
  expect(held()).toBe(true);
  step.remove(1);
  expect(held()).toBe(false);
  step.focus(2);
  unregister();
  expect(held()).toBe(false);
  step.tab('collections');
  expect(held()).toBe(true);
  step.enable(false);
  expect(held()).toBe(false);
  step.enable(true);
  expect(held()).toBe(false);
});

test('a tab registered after a card took focus holds Back, as does a strip remounted under it', () => {
  const { step, press, held } = library();
  step.enable(true);
  step.focus(1);
  expect(held()).toBe(false);
  const unregister = step.tab('library');
  expect(held()).toBe(true);
  unregister();
  expect(held()).toBe(false);
  step.tab('library');
  expect(press()).toBe(true);
});

test('enabling the region with a card focused holds Back', () => {
  const { step, held } = library();
  step.tab('library');
  step.focus(1);
  expect(held()).toBe(false);
  step.enable(true);
  expect(held()).toBe(true);
});

test('a Back forgets the card, so a tab registered later does not hold Back again', () => {
  const { step, press, held, flush } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1);
  expect(press()).toBe(true);
  step.tab('library');
  expect(held()).toBe(false);
  step.blur(1);
  flush();
  expect(held()).toBe(false);
});

test('a disabled region or missing tab leaves Back to navigation', () => {
  const { step, press, flush } = library();
  const unregister = step.tab('library');
  step.focus(1);
  expect(press()).toBe(false);
  step.enable(true);
  unregister();
  step.focus(2);
  expect(press()).toBe(false);
  step.blur(2);
  flush();
  step.tab('library');
  // Registering a tab with no card focused cannot hold Back by itself.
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
  const frame = frames();
  const taken: string[] = [];
  const step = libraryBackStep<string, number>(onBack => holds.hold(onBack), tab => { taken.push(tab); return true; }, frame.defer);
  step.enable(true);
  step.tab('library');
  step.focus(1);
  // The menu holds Back while open; focus inside it is not a card's, so it does not reach the library.
  const closeMenu = holds.hold(() => { taken.push('menu'); closeMenu(); return true; });
  step.blur(1);
  frame.flush();
  expect(back?.()).toBe(true);
  step.focus(1);
  expect(back?.()).toBe(true);
  expect(taken).toEqual(['menu', 'library']);
  expect(back).toBeUndefined();
});

test('Back remembers the card it left until a card takes focus again', () => {
  const { step, press } = library();
  let changes = 0;
  step.subscribe(() => { changes++; });
  step.enable(true);
  step.tab('library');
  step.focus(3);
  expect(step.returning()).toBeUndefined();
  expect(press()).toBe(true);
  expect(step.returning()).toBe(3);
  // The card's blur as focus moves to the tab does not forget it.
  step.blur(3);
  expect(step.returning()).toBe(3);
  step.focus(3);
  expect(step.returning()).toBeUndefined();
  expect(changes).toBe(2);
});

test('the remembered card is dropped when it goes away, the tab changes or the region closes', () => {
  const { step, press } = library();
  step.enable(true);
  const unregister = step.tab('library');
  step.focus(1);
  press();
  step.remove(2);
  expect(step.returning()).toBe(1);
  step.remove(1);
  expect(step.returning()).toBeUndefined();

  step.focus(1);
  press();
  unregister();
  expect(step.returning()).toBeUndefined();

  step.tab('library');
  step.focus(1);
  press();
  step.enable(false);
  expect(step.returning()).toBeUndefined();
});

test('another tab registering drops the remembered card, while the same tab registering again keeps it', () => {
  const { step, press } = library();
  step.enable(true);
  step.tab('movies');
  step.focus(4);
  press();
  // The same tab remounted (a strip redrawn under it).
  step.tab('movies');
  expect(step.returning()).toBe(4);
  expect(step.selected()).toBe('movies');
  // The incoming tab's strip registers before the outgoing one, still sliding out, unregisters.
  step.tab('collections');
  expect(step.returning()).toBeUndefined();
  expect(step.selected()).toBe('collections');
});

test('a Back whose tab cannot take focus remembers no card', () => {
  let handler: (() => boolean) | undefined;
  const step = libraryBackStep<string, number>(onBack => { handler = onBack; return () => { handler = undefined; }; }, () => false, frames().defer);
  step.enable(true);
  step.tab('library');
  step.focus(1);
  expect(handler?.()).toBe(false);
  expect(step.returning()).toBeUndefined();
});

test('a focused card holds Back without counting as an overlay, and still runs before the page pop and after a menu', () => {
  let back: (() => boolean) | undefined;
  const holds = backHolds({
    listen(handler) { back = handler; return () => { back = undefined; }; },
    now: () => 0,
    later: () => undefined,
    cancel: () => undefined,
  });
  const taken: string[] = [];
  // The section's page pop, registered when the page opened.
  holds.hold(() => { taken.push('pop'); return true; }, { route: true });
  const step = libraryBackStep<string, number>(onBack => holds.hold(onBack, LIBRARY_BACK_HOLD), tab => { taken.push(tab); return true; }, frames().defer);
  step.enable(true);
  step.tab('library');
  step.focus(1);
  // Play/Pause's playable alert follows useBackHolding (surfaces.tsx): a card's hold leaves it free.
  expect(holds.holding()).toBe(false);
  const closeMenu = holds.hold(() => { taken.push('menu'); closeMenu(); return true; });
  expect(holds.holding()).toBe(true);
  expect(back?.()).toBe(true);
  expect(back?.()).toBe(true);
  expect(back?.()).toBe(true);
  expect(taken).toEqual(['menu', 'library', 'pop']);
});

test('right after Back steps from a card to its tab, nothing holds the keys, though the press window is open', () => {
  let back: (() => boolean) | undefined;
  let now = 1000;
  const holds = backHolds({
    listen(handler) { back = handler; return () => { back = undefined; }; },
    now: () => now,
    later: () => undefined,
    cancel: () => undefined,
  });
  holds.hold(() => true, { route: true });
  const step = libraryBackStep<string, number>(onBack => holds.hold(onBack, LIBRARY_BACK_HOLD), () => true, frames().defer);
  step.enable(true);
  step.tab('library');
  step.focus(1);
  expect(back?.()).toBe(true);
  // Down to the card, then Play/Pause, within the same-press window.
  step.focus(1);
  now += 200;
  expect(holds.held()).toBe(true);
  expect(holds.holding()).toBe(false);
});

test('a control beside the cards that takes focus lets go of the card at once, without the frame', () => {
  const { step, press, held, focusAttempts } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1);
  step.blur(1);
  // Focus is now on the letter strip: its Back is its own, before the card's blur settles.
  step.elsewhere();
  expect(held()).toBe(false);
  expect(press()).toBe(false);
  expect(focusAttempts).toEqual([]);
  expect(step.returning()).toBeUndefined();
});

test('the letter strip takes Back from the moment a letter has focus, ahead of the card and the page pop', () => {
  let back: (() => boolean) | undefined;
  const holds = backHolds({
    listen(handler) { back = handler; return () => { back = undefined; }; },
    now: () => 0,
    later: () => undefined,
    cancel: () => undefined,
  });
  const taken: string[] = [];
  holds.hold(() => { taken.push('pop'); return true; }, { route: true });
  const step = libraryBackStep<string, number>(onBack => holds.hold(onBack, LIBRARY_BACK_HOLD), tab => { taken.push(tab); return true; }, frames().defer);
  step.enable(true);
  step.tab('library');
  step.focus(1);
  // A card loses focus to a letter: no frame passes before Back.
  step.blur(1);
  const strip = letterBackOwner(onBack => holds.hold(onBack), () => { taken.push('strip'); return true; });
  strip.own(true);
  strip.own(true);
  step.elsewhere();
  expect(back?.()).toBe(true);
  expect(taken).toEqual(['strip']);
  // Letting go once releases the one hold; the page pop is next.
  strip.own(false);
  strip.own(false);
  expect(back?.()).toBe(true);
  expect(taken).toEqual(['strip', 'pop']);
});

test('the tab that replaces the pressed one takes the remote, until the viewer moves off it', () => {
  let now = 0;
  const choice = libraryTabChoice(() => now, 6000);
  expect(choice.takes('library')).toBe(false);
  choice.choose('library');
  // The strip can be drawn twice: once while the view loads, once with it.
  expect(choice.takes('library')).toBe(true);
  expect(choice.takes('library')).toBe(true);
  expect(choice.takes('collections')).toBe(false);
  choice.left('recommended');
  expect(choice.takes('library')).toBe(true);
  choice.left('library');
  expect(choice.takes('library')).toBe(false);
  choice.choose('library');
  now = 6000;
  expect(choice.takes('library')).toBe(false);
});
