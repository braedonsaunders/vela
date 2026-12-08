import { expect, test } from 'bun:test';
import { chromeKeyAction, focusZoneProps, keyboardControl } from '../src/widgets/player/key-target';

const el = (tag: string, role: string | null, focusVisible: boolean) => ({
  tagName: tag, getAttribute: (name: string) => (name === 'role' ? role : null),
  matches: (selector: string) => selector === ':focus-visible' && focusVisible,
}) as unknown as EventTarget;

test('Space presses a button only when the viewer reached it with the keyboard', () => {
  expect(keyboardControl(el('BUTTON', null, true))).toBe(true);
  expect(keyboardControl(el('DIV', 'button', true))).toBe(true);
});

test('a button that only holds focus because it was clicked (full screen) leaves Space to play and pause', () => {
  expect(keyboardControl(el('BUTTON', null, false))).toBe(false);
  expect(keyboardControl(el('DIV', 'button', false))).toBe(false);
});

test('anything that is not a control never takes Space', () => {
  expect(keyboardControl(el('DIV', null, true))).toBe(false);
  expect(keyboardControl(null)).toBe(false);
});

const floatingButton = { closest: (selector: string) => selector.startsWith('button') ? {} : null } as unknown as EventTarget;
const targetInZone = { closest: (selector: string) => selector === '[data-player-focus-zone][inert]' ? {} : null } as unknown as EventTarget;

test('Enter and Space consume only presses aimed at a hidden chrome zone', () => {
  for (const key of ['Enter', ' ']) {
    expect(chromeKeyAction({ key, target: targetInZone }, false)).toBe('wake-and-consume');
    expect(chromeKeyAction({ key, target: floatingButton }, false)).toBeUndefined();
    expect(chromeKeyAction({ key, target: null }, false)).toBe('wake');
  }
});

test('hidden chrome leaves Back, hardware media and modifier keys alone', () => {
  for (const key of ['Escape', 'MediaPlayPause', 'MediaStop', 'ChannelUp', 'Shift', 'CapsLock']) {
    expect(chromeKeyAction({ key, target: targetInZone }, false)).toBeUndefined();
  }
});

test('only web focus zones emit the DOM inert attribute', () => {
  expect(focusZoneProps('web', false).inert).toBe(true);
  expect(focusZoneProps('web', true).inert).toBe(false);
  for (const platform of ['android', 'ios', 'tvos', 'vega']) {
    expect(focusZoneProps(platform, false)).toEqual({});
  }
});

test('the first Tab wakes inert chrome without moving focus, and the next Tab navigates', () => {
  expect(chromeKeyAction({ key: 'Tab', target: null }, false)).toBe('wake-and-consume');
  expect(chromeKeyAction({ key: 'Tab', target: null }, true)).toBe('wake');
});

test('activating a bar button or using the timeline keeps visible chrome awake', () => {
  const inBar = { closest: (selector: string) =>
    selector === '[data-player-focus-zone]' || selector.startsWith('button') ? {} : null,
  } as unknown as EventTarget;
  const scrubber = { closest: (selector: string) => selector === '[data-testid="player-scrub"]' ? {} : null } as unknown as EventTarget;
  for (const key of ['Enter', ' ']) {
    expect(chromeKeyAction({ key, target: inBar }, true)).toBe('wake');
  }
  for (const key of ['Home', 'End', 'PageUp', 'PageDown']) {
    expect(chromeKeyAction({ key, target: scrubber }, true)).toBe('wake');
    expect(chromeKeyAction({ key, target: null }, true)).toBeUndefined();
  }
});

test('player shortcuts keep visible chrome awake without revealing hidden bars', () => {
  for (const key of ['k', 'J', 'l', 'm', 'F', 'i']) {
    expect(chromeKeyAction({ key, target: null }, true)).toBe('wake');
    expect(chromeKeyAction({ key, target: null }, false)).toBeUndefined();
  }
});
