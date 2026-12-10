import { expect, test } from 'bun:test';
import {
  INFO_BUTTON, INFO_ROW_DESTINATION, ROW_INFO_MOVE_MAX_AGE_MS, infoAccess, restoreInfoFocus,
  rowInfoAllowed, rowInfoFromMove, advanceRowInfoHandoff, rowInfoDeadline,
  type RowInfoHandoff, type RowInfoHandoffEvent,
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

const opener = 'player-toggle';
const down = { direction: 'down', from: opener, to: INFO_ROW_DESTINATION } as const;

function blurredRow() {
  let state: RowInfoHandoff = null;
  const dispatch = (event: RowInfoHandoffEvent, available = true) => {
    const next = advanceRowInfoHandoff(state, event, { supported: true, available, controls: new Set([opener, INFO_BUTTON]) });
    state = next.state;
    return { opener: state?.opener, deadline: rowInfoDeadline(state), action: next.action };
  };
  dispatch({ type: 'row focus', id: opener });
  expect(dispatch({ type: 'opener blur', id: opener, at: 0 }).deadline).toBe(500);
  return dispatch;
}

for (const first of ['report', 'arrival'] as const) {
  test(`the blur deadline gives way to the first ${first} in an Info handoff`, () => {
    const dispatch = blurredRow();
    const event = first === 'report' ? { type: 'report', move: down } as const : { type: 'arrival' } as const;
    const other = first === 'report' ? { type: 'arrival' } as const : { type: 'report', move: down } as const;
    expect(dispatch({ ...event, at: 100 }).deadline).toBe(600);
    expect(dispatch({ type: 'expiry', at: 500 })).toEqual({ opener, deadline: 600, action: undefined });
    expect(dispatch({ ...other, at: 550 }).action).toEqual({ type: 'open', opener });
  });

  test(`a late second event after ${first} recovers even before the timer runs`, () => {
    const dispatch = blurredRow();
    if (first === 'report') dispatch({ type: 'report', move: down, at: 100 });
    else dispatch({ type: 'arrival', at: 100 });
    const late = first === 'report' ? { type: 'arrival', at: 601 } as const : { type: 'report', move: down, at: 601 } as const;
    expect(dispatch(late).action).toEqual({ type: 'recover', opener });
  });
}

test('a blur alone disarms at 500 ms and a queued arrival recovers to the row', () => {
  const dispatch = blurredRow();
  expect(dispatch({ type: 'expiry', at: 499 }).opener).toBe(opener);
  expect(dispatch({ type: 'expiry', at: 500 })).toEqual({ opener: undefined, deadline: undefined, action: undefined });
  expect(dispatch({ type: 'arrival', at: 550 }).action).toEqual({ type: 'recover', opener: undefined });
});

test('a report before opener blur keeps its own deadline', () => {
  const context = { supported: true, available: true, controls: new Set([opener]) };
  const focused = advanceRowInfoHandoff(null, { type: 'row focus', id: opener }, context);
  const reported = advanceRowInfoHandoff(focused.state, { type: 'report', move: down, at: 100 }, context);
  const blurred = advanceRowInfoHandoff(reported.state, { type: 'opener blur', id: opener, at: 150 }, context);
  expect(rowInfoDeadline(blurred.state)).toBe(600);
});

test('row focus clears the previous report even when the same control is refocused', () => {
  const dispatch = blurredRow();
  dispatch({ type: 'report', move: down, at: 100 });
  expect(dispatch({ type: 'row focus', id: opener }).deadline).toBeUndefined();
  dispatch({ type: 'opener blur', id: opener, at: 200 });
  expect(dispatch({ type: 'arrival', at: 300 }).action).toBeUndefined();
  expect(dispatch({ type: 'expiry', at: 800 }).action).toEqual({ type: 'recover', opener });
});

test('two reports do not extend the deadline or open Info twice', () => {
  const dispatch = blurredRow();
  expect(dispatch({ type: 'report', move: down, at: 100 }).deadline).toBe(600);
  expect(dispatch({ type: 'report', move: down, at: 450 }).deadline).toBe(600);
  expect(dispatch({ type: 'arrival', at: 550 }).action).toEqual({ type: 'open', opener });
  expect(dispatch({ type: 'report', move: down, at: 560 }).deadline).toBeUndefined();
  expect(dispatch({ type: 'arrival', at: 570 }).action).toBeUndefined();
});

test('a focus move off the row disarms and losing availability recovers a pending arrival', () => {
  const dispatch = blurredRow();
  expect(dispatch({ type: 'report', move: { ...down, to: '' }, at: 100 }).opener).toBeUndefined();
  dispatch({ type: 'row focus', id: INFO_BUTTON });
  dispatch({ type: 'arrival', at: 200 });
  expect(dispatch({ type: 'availability', origin: undefined }, false)).toEqual({
    opener: undefined, deadline: undefined, action: { type: 'recover', opener: INFO_BUTTON },
  });
});

test('unmount clears the pending deadline silently', () => {
  const dispatch = blurredRow();
  expect(dispatch({ type: 'arrival', at: 100 }).deadline).toBe(600);
  const disarmed = { opener: undefined, deadline: undefined, action: undefined };
  expect(dispatch({ type: 'unmount' })).toEqual(disarmed);
  expect(dispatch({ type: 'expiry', at: 600 })).toEqual(disarmed);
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
