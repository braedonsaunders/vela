import { expect, test } from 'bun:test';
import {
  INFO_BUTTON, INFO_ROW_DESTINATION, ROW_INFO_MOVE_MAX_AGE_MS, infoAccess, restoreInfoFocus,
  rowInfoAllowed, rowInfoFromMove,
} from '../src/widgets/player/info-access';
import { holdsChrome } from '../src/widgets/player/hold';
import type { Shortcuts } from '../src/widgets/player/keys';
import { remotePress } from '../src/widgets/player/remote-actions';

test('activation and dismissal respect the input that opened Info', () => {
  for (const input of ['touch', 'pointer', 'keyboard', 'remote'] as const) {
    const opened = infoAccess(null, { type: 'activate', input });
    expect(opened.state?.openedBy).toBe(input);
    expect(infoAccess(opened.state, { type: 'activate', input }).consumed).toBe(false);
    const closed = infoAccess(opened.state, { type: 'close' });
    expect(closed.returnFocus).toBe(['keyboard', 'remote'].includes(input) ? INFO_BUTTON : undefined);
    expect(infoAccess(closed.state, { type: 'close' }).consumed).toBe(false);
  }
  const remote = infoAccess(null, { type: 'activate', input: 'remote', opener: 'player-mute' });
  expect(remote.state).toEqual({ openedBy: 'remote', returnFocus: 'player-mute' });
  const opened = infoAccess(null, { type: 'shortcut', opener: 'player-close' });
  expect(infoAccess(opened.state, { type: 'shortcut' }).returnFocus).toBe('player-close');
});

test('row entry belongs to the active visible chrome until another surface takes focus', () => {
  const ready = { visible: true, active: true, presented: false, upNext: false, failed: false };
  expect(rowInfoAllowed(ready)).toBe(true);
  for (const field of ['visible', 'active', 'presented', 'upNext', 'failed'] as const) {
    expect(rowInfoAllowed({ ...ready, [field]: !ready[field] })).toBe(false);
  }
});

test('only a current Down move from an enabled row control to the Info destination opens Info', () => {
  const from = 'player-toggle';
  const move = { direction: 'down', from, to: INFO_ROW_DESTINATION } as const;
  const ready = { supported: true, available: true, origin: from, controls: new Set([from, 'player-mute']) };
  expect(rowInfoFromMove(move, ready)).toBe(from);
  expect(rowInfoFromMove(move, { ...ready, timing: { reportedAt: 0, arrivedAt: 400, now: 400 } })).toBe(from);
  expect(rowInfoFromMove(move, { ...ready, origin: undefined, timing: { reportedAt: 0, arrivedAt: 400, now: 400 } })).toBeUndefined();
  expect(rowInfoFromMove({ ...move, to: '' }, ready)).toBeUndefined();
  for (const direction of ['up', 'left', 'right'] as const) {
    expect(rowInfoFromMove({ ...move, direction }, ready)).toBeUndefined();
  }
  expect(rowInfoFromMove({ ...move, to: 'player-close' }, ready)).toBeUndefined();
  expect(rowInfoFromMove({ ...move, from: 'player-timeline' }, ready)).toBeUndefined();
  expect(rowInfoFromMove({ ...move, from: 'player-mute' }, ready)).toBeUndefined();
  expect(rowInfoFromMove(move, { ...ready, controls: new Set() })).toBeUndefined();
  expect(rowInfoFromMove(move, { ...ready, timing: { reportedAt: 0, arrivedAt: 400, now: ROW_INFO_MOVE_MAX_AGE_MS + 1 } })).toBeUndefined();
  expect(rowInfoFromMove(move, { ...ready, available: false })).toBeUndefined();
  expect(rowInfoFromMove(move, { ...ready, supported: false })).toBeUndefined();
});

test('a native pair expires from the first event in either order even if the timer has not run', () => {
  const from = 'player-toggle';
  const move = { direction: 'down', from, to: INFO_ROW_DESTINATION } as const;
  const ready = { supported: true, available: true, origin: from, controls: new Set([from]) };

  const deadline = 100 + ROW_INFO_MOVE_MAX_AGE_MS;
  for (const reportFirst of [true, false]) {
    const pair = (later: number) => ({
      reportedAt: reportFirst ? 100 : later,
      arrivedAt: reportFirst ? later : 100,
      now: later,
    });
    expect(rowInfoFromMove(move, { ...ready, timing: pair(deadline) })).toBe(from);
    expect(rowInfoFromMove(move, { ...ready, timing: pair(deadline + 1) })).toBeUndefined();
  }
});

test('a rejected handoff restores an enabled opener, Info, More or Play in order', () => {
  const candidates = ['player-sleep-button', INFO_BUTTON, 'player-more-button', 'player-toggle'];
  for (const [index, enabled] of candidates.entries()) {
    const attempted: string[] = [];
    restoreInfoFocus(id => {
      attempted.push(id);
      return id === enabled;
    }, candidates[0]);
    expect(attempted).toEqual(candidates.slice(0, index + 1));
  }
});

test('Info holds playing controls and owns transport shortcuts until dismissal', () => {
  const playing = { state: 'playing', started: true, active: false, failed: false } as const;
  const opened = infoAccess(null, { type: 'shortcut' });
  expect(holdsChrome({ ...playing, panelOpen: !!opened.state })).toBe(true);
  const commands: string[] = [];
  const actions = { infoOpen: true, togglePlay: () => commands.push('toggle'), seekBy: () => commands.push('seek') } as unknown as Shortcuts;
  for (const key of ['playPause', 'fastForward', 'rewind']) remotePress(key, actions);
  expect(commands).toEqual([]);
  const closed = infoAccess(opened.state, { type: 'close' });
  expect(holdsChrome({ ...playing, panelOpen: !!closed.state })).toBe(false);
});
