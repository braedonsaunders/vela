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

test('only Enter and Space aimed at a hidden chrome zone are consumed on wake', () => {
  for (const key of ['Enter', ' ']) {
    expect(chromeKeyAction({ key, target: targetInZone })).toBe('wake-and-consume');
    expect(chromeKeyAction({ key, target: floatingButton })).toBeUndefined();
    expect(chromeKeyAction({ key, target: null })).toBe('wake');
  }
});

test('hidden chrome leaves Back, hardware media and modifier keys alone', () => {
  for (const key of ['Escape', 'MediaPlayPause', 'MediaStop', 'ChannelUp', 'Shift', 'CapsLock']) {
    expect(chromeKeyAction({ key, target: targetInZone })).toBeUndefined();
  }
});

test('only web focus zones emit the DOM inert attribute', () => {
  expect(focusZoneProps('web', false).inert).toBe(true);
  expect(focusZoneProps('web', true).inert).toBe(false);
  for (const platform of ['android', 'ios', 'tvos', 'vega']) {
    expect(focusZoneProps(platform, false)).toEqual({});
  }
});
