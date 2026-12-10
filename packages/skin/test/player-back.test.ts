import { expect, test } from 'bun:test';
import { watchBackAction } from '../src/widgets/player/back-action';

const watch = {
  routeFocused: true,
  upNext: false,
  menuOpen: false,
  info: false,
  failed: false,
  disc: false,
  controlsVisible: true,
};

for (const tv of [true, false]) {
  const host = tv ? 'TV' : 'non-TV';
  const state = { ...watch, tv };

  test(`Back closes Up Next, a menu or Info before the controls on ${host}`, () => {
    expect(watchBackAction({ ...state, upNext: true, info: true })).toBe('menu');
    expect(watchBackAction({ ...state, menuOpen: true, info: true })).toBe('menu');
    expect(watchBackAction({ ...state, menuOpen: true })).toBe('menu');
    expect(watchBackAction({ ...state, info: true })).toBe('info');
    expect(watchBackAction({ ...state, info: true, controlsVisible: false })).toBe('info');
    expect(watchBackAction(state)).toBe(tv ? 'controls' : 'exit');
    expect(watchBackAction({ ...state, controlsVisible: false })).toBe('exit');
  });

  test(`Back leaves failed playback and disc controls on ${host}`, () => {
    expect(watchBackAction({ ...state, failed: true })).toBe('exit');
    expect(watchBackAction({ ...state, failed: true, info: true })).toBe('exit');
    expect(watchBackAction({ ...state, failed: true, menuOpen: true })).toBe('menu');
    expect(watchBackAction({ ...state, disc: true, menuOpen: true })).toBe('exit');
    expect(watchBackAction({ ...state, disc: true, info: true })).toBe('info');
    expect(watchBackAction({ ...state, disc: true, info: true, menuOpen: true })).toBe('menu');
  });

  test(`a covered watch cannot handle Up Next, Info or the controls on ${host}`, () => {
    const covered = { ...state, routeFocused: false };
    expect(watchBackAction({ ...covered, upNext: true })).toBe('exit');
    expect(watchBackAction({ ...covered, menuOpen: true, info: true })).toBe('exit');
    expect(watchBackAction(covered)).toBe('exit');
    expect(watchBackAction({ ...covered, menuOpen: true })).toBe(tv ? 'exit' : 'menu');
  });
}
