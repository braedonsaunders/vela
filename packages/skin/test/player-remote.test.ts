import { expect, test } from 'bun:test';
import { pressFocus, reportPressFocus, setTvHostFacts } from '../src/tv-focus';
import { onPicture, PICTURE_TEST_ID, remotePress } from '../src/widgets/player/remote-actions';
import { handleRemoteIdle, withPressFocus } from '../src/widgets/player/remote-event';
import type { Shortcuts } from '../src/widgets/player/keys';

test('the system remote fills missing focus only when the host reports it', () => {
  const host = { tvFocus: 'system', tvKeyboard: false } as const;
  const press = { eventType: 'left', eventKeyAction: 1, tag: 42 };
  try {
    setTvHostFacts({ ...host, pressFocus: true });
    reportPressFocus(PICTURE_TEST_ID);
    expect(withPressFocus(press)).toEqual({ ...press, focus: PICTURE_TEST_ID });
    for (const focus of ['player-toggle', '', 'none']) {
      const explicit = { ...press, focus };
      expect(withPressFocus(explicit)).toEqual(explicit);
    }

    setTvHostFacts(host);
    reportPressFocus(PICTURE_TEST_ID);
    expect(withPressFocus(press)).toBe(press);
    const explicit = { ...press, focus: '' };
    expect(withPressFocus(explicit)).toBe(explicit);
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('system Menu leaves hidden controls alone and guided Menu still wakes them', () => {
  try {
    for (const tvFocus of ['system', 'guided'] as const) {
      setTvHostFacts({ tvFocus, tvKeyboard: false });
      const activity: string[] = [];
      const idle = {
        wake: () => { activity.push('wake'); return false; },
        stir: () => { activity.push('stir'); },
      };

      handleRemoteIdle({ eventType: 'menu', eventKeyAction: 1 }, idle);
      expect(activity).toEqual(tvFocus === 'system' ? [] : ['wake']);
      activity.length = 0;

      const presses = ['left', 'right', 'up', 'down', 'select', 'playPause'];
      for (const eventType of presses) handleRemoteIdle({ eventType, eventKeyAction: 1 }, idle);
      handleRemoteIdle({ eventType: 'swipeLeft' }, idle);
      expect(activity).toEqual(Array(presses.length + 1).fill('wake'));
      activity.length = 0;

      handleRemoteIdle({ eventType: 'left', eventKeyAction: 0 }, idle);
      handleRemoteIdle({ eventType: 'focus' }, idle);
      handleRemoteIdle({ eventType: 'blur' }, idle);
      expect(activity).toEqual(['stir', 'stir']);
    }
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('directions only wake controls, even if visibility is stale during native focus transfer', () => {
  for (const visible of [false, true]) {
    const calls: string[] = [];
    const actions = { visible, wake: () => calls.push('wake'), seekBy: () => calls.push('seek'), liveKey: () => { calls.push('channel'); return true; } } as unknown as Shortcuts;
    for (const key of ['up', 'right', 'right', 'down', 'left']) remotePress(key, actions);
    expect(calls).toEqual(['wake', 'wake', 'wake', 'wake', 'wake']);
  }
});

test('dedicated transport presses retain their meaning', () => {
  const calls: (string | number)[] = [];
  const actions = { seekBack: 5, seekForward: 30, seekBy: (n: number) => calls.push(n), togglePlay: () => calls.push('toggle'), play: () => calls.push('play'), pause: () => calls.push('pause'), wake: () => calls.push('wake') } as unknown as Shortcuts;
  for (const key of ['rewind', 'fastForward', 'playPause', 'play', 'pause']) remotePress(key, actions);
  expect(calls).toEqual([-5, 30, 'toggle', 'play', 'pause']);
});


test('dedicated channel keys reach live tuning while directions remain navigation', () => {
  const calls: string[] = [];
  const actions = { liveKey: (key: string) => { calls.push(key); return true; }, wake: () => calls.push('wake') } as unknown as Shortcuts;
  remotePress('channelUp', actions);
  remotePress('channelDown', actions);
  expect(calls).toEqual(['ChannelUp', 'wake', 'ChannelDown', 'wake']);
  expect(() => remotePress('channelUp', { wake() {} } as unknown as Shortcuts)).not.toThrow();
});

function recorder(visible: boolean, live = false) {
  const calls: (string | number)[] = [];
  const actions = {
    visible,
    seekBack: 15,
    seekForward: 5,
    wake: (focus?: string) => calls.push(focus ? `wake:${focus}` : 'wake'),
    seekBy: (n: number) => calls.push(n),
    togglePlay: () => calls.push('toggle'),
    ...(live ? { liveKey: () => true } : {}),
  } as unknown as Shortcuts;
  return { calls, actions };
}

test('a press on the focused picture plays, pauses and steps, bringing the chrome up', () => {
  const { calls, actions } = recorder(false);
  for (const key of ['select', 'right', 'left', 'up']) remotePress(key, actions, PICTURE_TEST_ID);
  expect(calls).toEqual(['toggle', 'wake:toggle', 5, 'wake:timeline', -15, 'wake:timeline', 'wake']);
});

test('the picture is trusted over a visibility flag a render behind', () => {
  // Native focus is on the picture although the last render still showed the chrome.
  const { calls, actions } = recorder(true);
  remotePress('select', actions, PICTURE_TEST_ID);
  expect(calls).toEqual(['toggle', 'wake:toggle']);
});

test('a focused control keeps select and the side presses, whatever the flag says', () => {
  for (const visible of [false, true]) {
    for (const focus of ['player-toggle', 'player-scrub', '']) {
      const { calls, actions } = recorder(visible);
      for (const key of ['select', 'right', 'left']) remotePress(key, actions, focus);
      expect(calls).toEqual(['wake', 'wake']);
    }
  }
});

test('with nothing focused, presses act only while the chrome is hidden', () => {
  const hidden = recorder(false);
  remotePress('select', hidden.actions, 'none');
  remotePress('right', hidden.actions, 'none');
  expect(hidden.calls).toEqual(['toggle', 'wake:toggle', 5, 'wake:timeline']);
  const shown = recorder(true);
  remotePress('select', shown.actions, 'none');
  remotePress('right', shown.actions, 'none');
  expect(shown.calls).toEqual(['wake']);
});

test('a live channel has nothing to step through from the picture', () => {
  const { calls, actions } = recorder(false, true);
  remotePress('right', actions, PICTURE_TEST_ID);
  remotePress('select', actions, PICTURE_TEST_ID);
  expect(calls).toEqual(['wake', 'toggle', 'wake:toggle']);
});

test('system TV focus reports distinguish the picture from controls and a visible chrome without focus', () => {
  setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
  try {
    const picture = recorder(false);
    reportPressFocus(PICTURE_TEST_ID);
    for (const key of ['right', 'left', 'select']) remotePress(key, picture.actions, pressFocus());
    expect(picture.calls).toEqual([5, 'wake:timeline', -15, 'wake:timeline', 'toggle', 'wake:toggle']);

    for (const id of ['player-toggle', '', 'none']) {
      const shown = recorder(true);
      reportPressFocus(id);
      for (const key of ['right', 'left', 'select']) remotePress(key, shown.actions, pressFocus());
      expect(shown.calls).toEqual(['wake', 'wake']);
    }
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('a picture press only steps a live channel with a rewind window', () => {
  const { calls, actions } = recorder(false, true);
  remotePress('left', actions, PICTURE_TEST_ID);
  remotePress('left', { ...actions, liveSteps: true }, PICTURE_TEST_ID);
  expect(calls).toEqual(['wake', -15, 'wake:timeline']);
});

test('only the picture and nothing at all count as the picture', () => {
  expect(onPicture(PICTURE_TEST_ID, true)).toBe(true);
  expect(onPicture('none', false)).toBe(true);
  expect(onPicture('none', true)).toBe(false);
  expect(onPicture('player-toggle', false)).toBe(false);
  expect(onPicture(undefined, false)).toBe(false);
});
