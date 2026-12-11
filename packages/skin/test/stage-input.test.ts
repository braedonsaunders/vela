import { expect, test } from 'bun:test';
import { guardRemoteFocus, reportsFocusGuard, setRemoteFocusGuard, setTvHostFacts } from '../src/tv-focus';
import { PICTURE_TEST_ID, PLAYER_CLAIM_IDS, SCRUBBER_TEST_ID, routePressFocusEvent } from '../src/widgets/player/remote-actions';
import type { Shortcuts } from '../src/widgets/player/keys';
import { keepsStageOnReveal, stageInputFocusable, stageInputMounted, stageStillKept, timelineOnReveal } from '../src/widgets/player/stage-input';

const host = { visible: false, systemFocus: true, pressFocus: true, focusGuard: true, timelineReady: true };

test('a timeline reveal keeps the picture only from a hidden picture, on a guarded host, with a timeline to focus', () => {
  expect(keepsStageOnReveal('timeline', host)).toBe(true);
  expect(keepsStageOnReveal('toggle', host)).toBe(false);
  expect(keepsStageOnReveal(undefined, host)).toBe(false);
  expect(keepsStageOnReveal('timeline', { ...host, visible: true })).toBe(false);
  expect(keepsStageOnReveal('timeline', { ...host, systemFocus: false })).toBe(false);
  expect(keepsStageOnReveal('timeline', { ...host, pressFocus: false })).toBe(false);
  expect(keepsStageOnReveal('timeline', { ...host, focusGuard: false })).toBe(false);
  // A disabled or absent scrubber: a kept picture would hold focus with nothing visible focused.
  expect(keepsStageOnReveal('timeline', { ...host, timelineReady: false })).toBe(false);
});

test('kept, the view stays mounted and focusable with the chrome up; not kept, it goes', () => {
  const tv = { tv: true, upNext: false, failed: false };
  expect(stageInputMounted({ ...tv, visible: false, kept: false })).toBe(true);
  expect(stageInputMounted({ ...tv, visible: true, kept: true })).toBe(true);
  // Kept until the scrubber's focus, a blur away from the view, or the chrome hiding: each clears `kept`.
  expect(stageInputMounted({ ...tv, visible: true, kept: false })).toBe(false);
  expect(stageInputMounted({ ...tv, visible: true, kept: true, upNext: true })).toBe(false);
  expect(stageInputMounted({ ...tv, visible: true, kept: true, failed: true })).toBe(false);
  expect(stageInputMounted({ tv: false, visible: true, kept: false, upNext: false, failed: false })).toBe(true);
  expect(stageInputFocusable(false, false)).toBe(true);
  expect(stageInputFocusable(true, true)).toBe(true);
  expect(stageInputFocusable(true, false)).toBe(false);
});

test('the focus guard reaches the host only once the host has installed it', () => {
  const guarded: unknown[] = [];
  try {
    expect(reportsFocusGuard()).toBe(false);
    guardRemoteFocus(PICTURE_TEST_ID);
    expect(guarded).toEqual([]);
    setRemoteFocusGuard((id, handoff, controls) => guarded.push([id, handoff, controls]));
    expect(reportsFocusGuard()).toBe(true);
    guardRemoteFocus(PICTURE_TEST_ID, SCRUBBER_TEST_ID, PLAYER_CLAIM_IDS);
    guardRemoteFocus(null);
    expect(guarded).toEqual([[PICTURE_TEST_ID, SCRUBBER_TEST_ID, PLAYER_CLAIM_IDS], [null, null, []]]);
  } finally {
    setRemoteFocusGuard(undefined);
  }
});

test('with the focus guard, a picture step opens no timed handoff; without it, it still does', () => {
  try {
    setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
    for (const guarded of [true, false]) {
      setRemoteFocusGuard(guarded ? () => {} : undefined);
      const actions = { visible: false, seekBack: 15, seekForward: 5, wake() {}, seekBy() {} } as unknown as Shortcuts;
      const result = routePressFocusEvent({ eventType: 'right', eventKeyAction: 1, focus: PICTURE_TEST_ID }, actions, null, null, 0);
      expect(result.owner).toBe('picture');
      expect(result.handoff === null).toBe(guarded);
      // A side press on a named button after an early blur navigates; it is no seek.
      const calls: string[] = [];
      const shown = { visible: true, seekBack: 15, seekForward: 5, wake: () => calls.push('wake'), seekBy: () => calls.push('seek') } as unknown as Shortcuts;
      const timeline = { focused: false, disabled: false, step: () => calls.push('step') };
      routePressFocusEvent({ eventType: 'left', eventKeyAction: 1, focus: 'player-toggle' }, shown, timeline, result.handoff, 90);
      expect(calls).toEqual(guarded ? ['wake'] : ['step']);
    }
  } finally {
    setRemoteFocusGuard(undefined);
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('a second side press ending on the kept picture steps again; the host, not JavaScript, re-asks for the timeline', () => {
  try {
    setTvHostFacts({ tvFocus: 'system', tvKeyboard: false, pressFocus: true });
    setRemoteFocusGuard(() => {});
    const calls: (string | number)[] = [];
    const actions = {
      visible: true, seekBack: 15, seekForward: 5,
      wake: (focus?: string) => calls.push(`wake:${focus}`),
      seekBy: (n: number) => calls.push(n),
    } as unknown as Shortcuts;
    const result = routePressFocusEvent({ eventType: 'right', eventKeyAction: 1, focus: PICTURE_TEST_ID }, actions, null, null, 60);
    expect(result.owner).toBe('picture');
    // A visible chrome keeps nothing new (TVRemotePresses re-asks natively, checking focus as it runs).
    expect(keepsStageOnReveal('timeline', { ...host, visible: true })).toBe(false);
    expect(calls).toEqual([5, 'wake:timeline']);
  } finally {
    setRemoteFocusGuard(undefined);
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  }
});

test('a reveal from the hidden bar knows its timeline from chrome facts, with no scrubber mounted yet', () => {
  // On TV the hidden bar renders no scrubber, so no remote target exists at the reveal: the stage is kept.
  const vod = { blocked: false, live: false, liveSeekable: false, duration: 3600 };
  expect(timelineOnReveal(vod)).toBe(true);
  expect(keepsStageOnReveal('timeline', { ...host, timelineReady: timelineOnReveal(vod) })).toBe(true);
  expect(timelineOnReveal({ ...vod, blocked: true })).toBe(false);
  expect(timelineOnReveal({ ...vod, duration: 0 })).toBe(false);
  expect(timelineOnReveal({ ...vod, live: true })).toBe(false);
  expect(timelineOnReveal({ ...vod, live: true, liveSeekable: true })).toBe(true);
});

test('the host holds only claims by the player bar\'s own controls, the timeline among them', () => {
  // TVRemotePresses holds a focus request only when its target carries one of these IDs (or the hand-off
  // ID): a sheet, a menu, a text field or a focus guide passes straight through.
  expect(PLAYER_CLAIM_IDS).toContain(SCRUBBER_TEST_ID);
  expect(PLAYER_CLAIM_IDS).toContain('player-toggle');
  expect(PLAYER_CLAIM_IDS).not.toContain(PICTURE_TEST_ID);
  expect(PLAYER_CLAIM_IDS.some(id => /menu|sheet|search|input/.test(id))).toBe(false);
});

test('a kept picture is released once the timeline is no longer a hand-off target', () => {
  const vod = { blocked: false, live: false, liveSeekable: false, duration: 3600 };
  expect(stageStillKept(true, vod)).toBe(true);
  expect(stageStillKept(false, vod)).toBe(false);
  // Playback ended (blocked) before focus moved: ended playback keeps the chrome up, so the picture would stay.
  expect(stageStillKept(true, { ...vod, blocked: true })).toBe(false);
  // The live window stopped being seekable while kept.
  const seekableLive = { ...vod, live: true, liveSeekable: true };
  expect(stageStillKept(true, seekableLive)).toBe(true);
  expect(stageStillKept(true, { ...seekableLive, liveSeekable: false })).toBe(false);
  expect(stageStillKept(true, { ...vod, duration: 0 })).toBe(false);
  // Released, the view is unmounted with the chrome up.
  const tv = { tv: true, visible: true, upNext: false, failed: false };
  expect(stageInputMounted({ ...tv, kept: stageStillKept(true, { ...vod, blocked: true }) })).toBe(false);
});
