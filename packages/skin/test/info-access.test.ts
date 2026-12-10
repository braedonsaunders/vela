import { expect, test } from 'bun:test';
import { INFO_BUTTON, INFO_CLOSE, infoAccess, pressInput } from '../src/widgets/player/info-access';
import { holdsChrome } from '../src/widgets/player/hold';
import type { Shortcuts } from '../src/widgets/player/keys';
import { remotePress } from '../src/widgets/player/remote-actions';

test('activation and dismissal respect the input that opened Info', () => {
  for (const input of ['touch', 'pointer', 'keyboard', 'remote'] as const) {
    const opened = infoAccess(null, { type: 'activate', input });
    expect(opened.state?.entryFocus).toBe(['keyboard', 'remote'].includes(input) ? INFO_CLOSE : undefined);
    expect(infoAccess(opened.state, { type: 'activate', input }).consumed).toBe(false);
    const closed = infoAccess(opened.state, { type: 'close' });
    expect(closed.returnFocus).toBe(input === 'touch' ? undefined : INFO_BUTTON);
    expect(infoAccess(closed.state, { type: 'close' }).consumed).toBe(false);
  }
  const opened = infoAccess(null, { type: 'shortcut', opener: 'player-close' });
  expect(infoAccess(opened.state, { type: 'shortcut' }).returnFocus).toBe('player-close');
});

test('the active input supplies its own focus behaviour on a ten-foot host', () => {
  expect(pressInput({ pointerType: 'touch' }, true)).toBe('touch');
  expect(pressInput({ pointerType: 'mouse' }, true)).toBe('pointer');
  expect(pressInput({}, true)).toBe('remote');
  expect(pressInput({}, false)).toBe('keyboard');
  expect(pressInput({ touches: [] }, false)).toBe('touch');
});

test('Info holds playing controls and owns transport shortcuts until dismissal', () => {
  const playing = { state: 'playing', started: true, active: false, failed: false } as const;
  const opened = infoAccess(null, { type: 'shortcut' });
  expect(holdsChrome({ ...playing, menuOpen: !!opened.state })).toBe(true);
  const commands: string[] = [];
  const actions = { infoOpen: true, togglePlay: () => commands.push('toggle'), seekBy: () => commands.push('seek') } as unknown as Shortcuts;
  for (const key of ['playPause', 'fastForward', 'rewind']) remotePress(key, actions);
  expect(commands).toEqual([]);
  const closed = infoAccess(opened.state, { type: 'close' });
  expect(holdsChrome({ ...playing, menuOpen: !!closed.state })).toBe(false);
});
