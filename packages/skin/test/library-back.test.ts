import { expect, test } from 'bun:test';
import { backSwitch } from '../src/back-holds';
import { libraryBackStep } from '../src/widgets/library/back-step';

function library() {
  let handler: (() => boolean) | undefined;
  const focusAttempts: string[] = [];
  const step = libraryBackStep(
    (onBack, options) => backSwitch((takeBack, options) => {
      expect(options.step).toBe(true);
      handler = takeBack;
      return () => { handler = undefined; };
    }, onBack, options),
    (tab: string) => { focusAttempts.push(tab); return true; },
  );
  return { step, press: () => handler?.() ?? false, focusAttempts };
}

test('body focus arms one press, even when the focus request does not move focus', () => {
  const { step, press, focusAttempts } = library();
  step.enable(true);
  step.tab('library');
  step.focus(1, false);
  expect(press()).toBe(true);
  expect(press()).toBe(false);
  expect(focusAttempts).toEqual(['library']);
});

for (const focusFirst of [false, true]) {
  for (const [fromStrip, toStrip, name] of [
    [false, false, 'card to card'],
    [true, false, 'tab to card'],
    [false, true, 'card to tab'],
  ] as const) {
    test(`${name} with ${focusFirst ? 'focus before blur' : 'blur before focus'} follows the new target`, () => {
      const { step, press } = library();
      step.enable(true);
      step.tab('library');
      step.focus(1, fromStrip);
      if (!focusFirst) step.blur(1);
      step.focus(2, toStrip);
      if (focusFirst) step.blur(1);
      expect(press()).toBe(!toStrip);
    });
  }
}

test('a disabled region or missing tab leaves Back to navigation', () => {
  const { step, press } = library();
  const unregister = step.tab('library');
  step.focus(1, false);
  expect(press()).toBe(false);
  step.enable(true);
  unregister();
  step.focus(2, false);
  expect(press()).toBe(false);
  step.tab('library');
  // Registering a tab cannot arm the step by itself.
  expect(press()).toBe(false);
});

test('a blur of the focused target, tab removal, and deactivation each release the step', () => {
  const { step, press } = library();
  step.enable(true);
  const unregister = step.tab('library');
  step.focus(1, false);
  step.blur(1);
  expect(press()).toBe(false);
  step.focus(2, false);
  unregister();
  expect(press()).toBe(false);
  step.tab('collections');
  step.focus(3, false);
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
  step.focus(1, false);
  unregisterOutgoing();
  expect(press()).toBe(true);
  expect(focusAttempts).toEqual(['library']);
  step.focus(2, false);
  unregisterIncoming();
  expect(press()).toBe(false);
});
