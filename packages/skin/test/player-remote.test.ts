import { expect, test } from 'bun:test';
import { setTvHostFacts } from '../src/tv-focus';
import { onPicture, PICTURE_TEST_ID, playerRemotePress, remotePress, routePressFocusEvent, SCRUBBER_TEST_ID, scrubberRemoteAction } from '../src/widgets/player/remote-actions';
import type { StepHandoff } from '../src/widgets/player/remote-actions';
import { handleRemoteIdle, type RemoteEvent } from '../src/widgets/player/remote-event';
import type { Shortcuts } from '../src/widgets/player/keys';

test('Menu leaves hidden controls alone only when the host also delivers it to BackHandler', () => {
  try {
    for (const [tvFocus, menuPressReachesBackHandler] of [['system', true], ['system', false], ['guided', false]] as const) {
      setTvHostFacts({ tvFocus, tvKeyboard: false, menuPressReachesBackHandler });
      const activity: string[] = [];
      const idle = {
        wake: () => { activity.push('wake'); return false; },
        stir: () => { activity.push('stir'); },
      };

      handleRemoteIdle({ eventType: 'menu', eventKeyAction: 1 }, idle);
      expect(activity).toEqual(menuPressReachesBackHandler ? [] : ['wake']);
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

test('a held-direction update without a key action keeps the controls awake', () => {
  const calls: string[] = [];
  handleRemoteIdle({ eventType: 'longRight' }, {
    wake: () => { calls.push('wake'); return true; },
    stir: () => { calls.push('stir'); },
  });
  expect(calls).toEqual(['wake']);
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

test('each system TV press uses only the focus carried on that event', () => {
  const sendPresses = (actions: Shortcuts, focused?: { focus: string }) => {
    for (const eventType of ['right', 'left', 'select']) {
      const event: RemoteEvent = { eventType, eventKeyAction: 1, ...focused };
      remotePress(event.eventType, actions, event.focus);
    }
  };

  setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
  try {
    for (const focus of ['player-toggle', '', 'none']) {
      const shown = recorder(true);
      sendPresses(shown.actions, { focus });
      expect(shown.calls).toEqual(['wake', 'wake']);
    }

    const picture = recorder(false);
    sendPresses(picture.actions, { focus: PICTURE_TEST_ID });
    expect(picture.calls).toEqual([5, 'wake:timeline', -15, 'wake:timeline', 'toggle', 'wake:toggle']);

    for (const visible of [false, true]) {
      const missing = recorder(visible);
      sendPresses(missing.actions);
      expect(missing.calls).toEqual(['wake', 'wake']);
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

test('a second arrow steps as soon as the native timeline has focus', () => {
  setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
  try {
    for (const [eventType, delta, direction] of [['left', -15, -1], ['right', 5, 1]] as const) {
      const picture = recorder(false);
      const first = { eventType, eventKeyAction: 1, focus: PICTURE_TEST_ID };
      const firstDecision = routePressFocusEvent(first, picture.actions, null, null, 0);
      expect(firstDecision.owner).toBe('picture');
      expect(picture.calls).toEqual([delta, 'wake:timeline']);
      expect(scrubberRemoteAction(first, false, false)).toBeUndefined();

      const shown = recorder(true);
      const second = { ...first, focus: SCRUBBER_TEST_ID };
      const timeline = { focused: false, disabled: false, step: (value: number) => shown.calls.push(value) };
      expect(routePressFocusEvent(second, shown.actions, timeline, firstDecision.handoff, 90).owner).toBe('timeline');
      expect(shown.calls).toEqual([direction]);
      expect(scrubberRemoteAction(second, false, false)).toBeUndefined();
    }
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('a stale React scrubber focus cannot claim a picture or control press', () => {
  setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
  try {
    for (const focus of [PICTURE_TEST_ID, 'player-toggle', '', 'none', undefined]) {
      const event = { eventType: 'right', eventKeyAction: 1, focus };
      const shown = recorder(true);
      const timeline = { focused: true, disabled: false, step: (value: number) => shown.calls.push(value) };
      const result = routePressFocusEvent(event, shown.actions, timeline, null, 0);
      expect(result.owner).toBe(focus === PICTURE_TEST_ID ? 'picture' : 'navigation');
      expect(shown.calls).toEqual(focus === PICTURE_TEST_ID ? [5, 'wake:timeline'] : ['wake']);
      expect(scrubberRemoteAction(event, true, false)).toBeUndefined();
    }
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('a native timeline hold starts repeating and its release can stop after focus leaves', () => {
  setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
  try {
    const down = { eventType: 'longRight', eventKeyAction: 0, focus: SCRUBBER_TEST_ID };
    expect(scrubberRemoteAction(down, false, false)).toEqual({ type: 'repeat', direction: 1 });
    expect(scrubberRemoteAction({ ...down, focus: 'player-toggle' }, true, false)).toBeUndefined();
    expect(scrubberRemoteAction(down, true, true)).toBeUndefined();
    expect(scrubberRemoteAction({ ...down, eventKeyAction: 1, focus: undefined }, false, false)).toEqual({ type: 'stop' });
    expect(scrubberRemoteAction({ ...down, eventKeyAction: undefined }, true, false)).toEqual({ type: 'stop' });
    expect(scrubberRemoteAction({ ...down, eventType: 'right' }, true, false)).toBeUndefined();
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('hosts without the press-focus capability keep React scrubber focus and key handling', () => {
  try {
    for (const capturedRemote of [false, true]) {
      setTvHostFacts({ tvFocus: 'guided', tvKeyboard: false, capturedRemote });
      const right = { eventType: 'right', eventKeyAction: 1, focus: capturedRemote ? SCRUBBER_TEST_ID : undefined };
      expect(scrubberRemoteAction(right, false, false)).toBeUndefined();
      expect(scrubberRemoteAction(right, true, false)).toEqual({ type: 'step', direction: 1 });
      expect(scrubberRemoteAction({ ...right, eventType: 'longLeft', eventKeyAction: 0 }, true, false))
        .toEqual({ type: 'repeat', direction: -1 });
      expect(scrubberRemoteAction({ ...right, eventType: 'longLeft' }, true, false)).toEqual({ type: 'stop' });
    }
  } finally {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('only the picture and nothing at all count as the picture', () => {
  expect(onPicture(PICTURE_TEST_ID, true)).toBe(true);
  expect(onPicture('none', false)).toBe(true);
  expect(onPicture('none', true)).toBe(false);
  expect(onPicture('player-toggle', false)).toBe(false);
  expect(onPicture(undefined, false)).toBe(false);
});

test('only forwarded media seek repeats act on key-down', () => {
  for (const eventType of ['rewind', 'fastForward']) {
    expect(playerRemotePress({ eventType, eventKeyAction: 0 })).toBe(false);
    expect(playerRemotePress({ eventType, eventKeyAction: 0, mediaSeekRepeat: true })).toBe(true);
    expect(playerRemotePress({ eventType, eventKeyAction: 1 })).toBe(true);
  }
  expect(playerRemotePress({ eventType: 'right', eventKeyAction: 0, mediaSeekRepeat: true })).toBe(false);
  expect(playerRemotePress({ eventType: 'playPause', eventKeyAction: 0 })).toBe(false);
});

function pictureHandoff() {
  const { calls, actions } = recorder(false);
  let handoff: StepHandoff | null = null;
  const timeline = { focused: false, disabled: false, step: (direction: -1 | 1) => { calls.push(direction * 15); } };
  const input = (at: number, event: RemoteEvent, mounted = true) => {
    const decision = routePressFocusEvent(event, actions, mounted ? timeline : null, handoff, at);
    handoff = decision.handoff;
    return decision.owner;
  };
  const press = (at: number, focus?: string, eventType = 'left', mounted = true) =>
    input(at, { eventType, eventKeyAction: 1, ...(focus === undefined ? {} : { focus }) }, mounted);
  return { actions, calls, input, press };
}

for (const focus of ['', 'none', undefined, 'player-toggle']) {
  test(`a quick second arrow steps on the timeline with press focus ${focus === undefined ? 'absent' : JSON.stringify(focus)}`, () => {
    const { actions, calls, press } = pictureHandoff();
    expect(press(0, PICTURE_TEST_ID, 'left', false)).toBe('picture');
    actions.visible = true;
    expect(press(90, focus)).toBe('timeline');
    expect(calls.filter(call => typeof call === 'number')).toEqual([-15, -15]);
  });
}

test('picture focus still owns exactly one step, and a step can arrive before the timeline mounts', () => {
  const picture = pictureHandoff();
  expect(picture.press(0, PICTURE_TEST_ID, 'left', false)).toBe('picture');
  expect(picture.press(60, PICTURE_TEST_ID)).toBe('picture');
  expect(picture.calls.filter(call => typeof call === 'number')).toEqual([-15, -15]);

  const early = pictureHandoff();
  expect(early.press(0, PICTURE_TEST_ID, 'left', false)).toBe('picture');
  expect(early.press(90, 'none', 'left', false)).toBe('timeline');
  expect(early.calls.filter(call => typeof call === 'number')).toEqual([-15, -15]);
});

test('Up and Down navigate during a handoff and end it', () => {
  for (const key of ['up', 'down']) {
    const { actions, calls, press } = pictureHandoff();
    press(0, PICTURE_TEST_ID);
    actions.visible = true;
    expect(press(60, 'player-toggle', key)).toBe('navigation');
    expect(press(90, 'player-toggle')).toBe('navigation');
    expect(calls.filter(call => typeof call === 'number')).toEqual([-15]);
  }
});

test('native timeline focus or the first named control step ends the handoff', () => {
  for (const focus of [SCRUBBER_TEST_ID, 'player-toggle']) {
    const { actions, press } = pictureHandoff();
    press(0, PICTURE_TEST_ID);
    actions.visible = true;
    expect(press(60, focus)).toBe('timeline');
    expect(press(90, 'player-forward')).toBe('navigation');
    expect(press(120, '')).toBe('navigation');
  }
});

test('other viewer inputs end the handoff while focus notifications preserve it', () => {
  for (const event of [
    { eventType: 'swipeDown' },
    { eventType: 'select', eventKeyAction: 1 },
    { eventType: 'playPause', eventKeyAction: 1 },
    { eventType: 'menu', eventKeyAction: 1 },
    { eventType: 'longLeft', eventKeyAction: 0 },
  ]) {
    const { actions, calls, input, press } = pictureHandoff();
    press(0, PICTURE_TEST_ID);
    actions.visible = true;
    expect(input(60, event)).toBeUndefined();
    expect(press(120, 'player-toggle')).toBe('navigation');
    expect(calls.filter(call => typeof call === 'number')).toEqual([-15]);
  }

  const { actions, input, press } = pictureHandoff();
  press(0, PICTURE_TEST_ID);
  actions.visible = true;
  expect(input(30, { eventType: 'blur' })).toBeUndefined();
  expect(input(60, { eventType: 'focus' })).toBeUndefined();
  expect(press(90, '')).toBe('timeline');
});

test('ambiguous presses do not extend the initial handoff deadline', () => {
  const { actions, press } = pictureHandoff();
  press(0, PICTURE_TEST_ID);
  actions.visible = true;
  expect(press(179, '')).toBe('timeline');
  expect(press(180, '')).toBe('navigation');
});

test('a live channel without rewind cannot open a handoff or step on the timeline', () => {
  const { actions, calls, press } = pictureHandoff();
  actions.liveKey = () => false;
  expect(press(0, PICTURE_TEST_ID)).toBe('navigation');
  actions.visible = true;
  expect(press(90, SCRUBBER_TEST_ID, 'left', false)).toBe('navigation');
  expect(calls).toEqual(['wake', 'wake']);
});

test('a mounted catch-up timeline steps even with channel keys and no live rewind window', () => {
  const { actions, calls, press } = pictureHandoff();
  actions.liveKey = () => false;
  actions.liveSteps = false;
  actions.visible = true;
  expect(press(0, SCRUBBER_TEST_ID)).toBe('timeline');
  expect(calls).toEqual([-15]);
});

test('a mounted timeline can receive a pending step when direct seeking is unavailable', () => {
  for (const mounted of [false, true]) {
    const { actions, calls, press } = pictureHandoff();
    expect(press(0, PICTURE_TEST_ID, 'left', false)).toBe('picture');
    actions.visible = true;
    actions.liveKey = () => false;
    actions.liveSteps = false;
    expect(press(90, '', 'left', mounted)).toBe(mounted ? 'timeline' : 'navigation');
    expect(calls.filter(call => typeof call === 'number')).toEqual(mounted ? [-15, -15] : [-15]);
  }
});

test('held transport keys never dispatch a timeline hold or step', () => {
  for (const eventType of ['rewind', 'fastForward']) {
    const repeat = { eventType, eventKeyAction: 0, mediaSeekRepeat: true, focus: SCRUBBER_TEST_ID };
    expect(playerRemotePress(repeat)).toBe(true);
    expect(scrubberRemoteAction(repeat, true, false)).toBeUndefined();
  }
  const hold = { eventType: 'longRight', eventKeyAction: 0 };
  expect(playerRemotePress(hold)).toBe(false);
  expect(scrubberRemoteAction(hold, true, false)).toEqual({ type: 'repeat', direction: 1 });
});
