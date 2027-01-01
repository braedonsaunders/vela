import type { Shortcuts } from './keys';
import { capturesTvRemote, playerHoldsPressFocus, reportsPressFocus } from '../../tv-focus';
import { fromViewer, pressed, type RemoteEvent } from './remote-event';

/** Key-down repeats are for held transport keys. Other buttons still act on release. */
export function playerRemotePress(event: RemoteEvent): boolean {
  if (pressed(event)) return true;
  return event.mediaSeekRepeat === true && (event.eventType === 'rewind' || event.eventType === 'fastForward');
}

/** The picture's focus target (chrome.tsx): focused only while the chrome is hidden. */
export const PICTURE_TEST_ID = 'player-stage-input';
export const SCRUBBER_TEST_ID = 'player-scrub';

type ScrubberRemoteAction = { type: 'step' | 'repeat' | 'swipe'; direction: -1 | 1 } | { type: 'stop' };

export function scrubberRemoteAction(event: RemoteEvent, focused: boolean, disabled: boolean): ScrubberRemoteAction | undefined {
  if (disabled) return;
  const usesPressFocus = reportsPressFocus();
  const ownsPress = usesPressFocus ? event.focus === SCRUBBER_TEST_ID : focused;
  switch (event.eventType) {
    // Touch events do not carry native press focus. Horizontal focus containment
    // keeps the swipe on the focused timeline while the event reaches JS.
    case 'swipeLeft':
    case 'swipeRight':
      if (focused) return { type: 'swipe', direction: event.eventType === 'swipeRight' ? 1 : -1 };
      return;
    case 'longLeft':
    case 'longRight':
      // A hold can end after native focus has left the timeline.
      if (Number(event.eventKeyAction) !== 0) {
        if (ownsPress || usesPressFocus) return { type: 'stop' };
      } else if (ownsPress) {
        return { type: 'repeat', direction: event.eventType === 'longRight' ? 1 : -1 };
      }
      return;
    case 'left':
    case 'right':
      if (!usesPressFocus && focused && pressed(event)) return { type: 'step', direction: event.eventType === 'right' ? 1 : -1 };
  }
}

/** Whether a press reached the picture rather than a control. The native focus must be on the
 * picture's target, or on nothing at all while the chrome is hidden. Visibility alone cannot
 * identify a press on the picture. */
export function onPicture(focus: string | undefined, visible: boolean): boolean {
  return focus === PICTURE_TEST_ID || (focus === 'none' && !visible);
}

/** The bar is up only because the viewer changed channel: it is informational, focus stays
 * on the picture, and Up/Down keeps tuning. Any other viewer press, or the bar hiding, ends it. */
export interface ChannelFlip { active: boolean }

export function setChannelFlip(actions: Pick<Shortcuts, 'channelFlip' | 'onChannelFlipChange'>, active: boolean): void {
  const flip = actions.channelFlip;
  if (!flip || flip.active === active) return;
  flip.active = active;
  actions.onChannelFlipChange?.(active);
}

export function channelFlipActive(actions: Shortcuts): boolean {
  return actions.channelFlip?.active === true;
}

function pressChannel(key: 'ChannelUp' | 'ChannelDown', actions: Shortcuts): void {
  const tuned = actions.liveKey?.(key);
  // Only a remote tuning press starts the informational state: on-screen channel
  // buttons and pickers call the controller directly and never reach this path.
  if (tuned !== false && actions.liveCanZap && actions.liveKey) setChannelFlip(actions, true);
  actions.wake();
}

/** A host without press focus can report no focus ID. The picture then supplies its own focus. */
function pressPictureChannel(type: 'up' | 'down', actions: Shortcuts, focus?: string): boolean {
  if (actions.infoOpen || actions.menuOpen || !actions.liveCanZap || !actions.liveKey) return false;
  // While flipping, tuning continues even though the bar is up, and even when a host
  // has already moved native focus into the bar as it appeared: the flip owns Up/Down.
  if (channelFlipActive(actions)) {
    pressChannel(type === 'up' ? 'ChannelUp' : 'ChannelDown', actions);
    return true;
  }
  if (actions.visible) return false;
  const picture = onPicture(focus, false)
    || (focus === undefined && !reportsPressFocus() && actions.pictureFocused?.());
  if (!picture) return false;
  pressChannel(type === 'up' ? 'ChannelUp' : 'ChannelDown', actions);
  return true;
}

/** Left, Right or Select while flipping enters the bar instead of acting on the picture:
 * the viewer is asking for the controls, so that press must not also seek or toggle play.
 * `wake('toggle')` plus the flip ending makes the toggle the bar's focus target. */
function enterBarFromFlip(actions: Shortcuts): boolean {
  if (!channelFlipActive(actions)) return false;
  setChannelFlip(actions, false);
  actions.wake('toggle');
  return true;
}

/** Transport and Select shortcuts, plus directions on hosts without the press-focus capability.
 * Side presses on the picture can step, and vertical presses can tune live channels. */
export function remotePress(type: string, actions: Shortcuts, focus?: string): void {
  if (actions.infoOpen) { setChannelFlip(actions, false); return; }
  switch (type) {
    case 'channelUp': pressChannel('ChannelUp', actions); return;
    case 'channelDown': pressChannel('ChannelDown', actions); return;
    case 'playPause': setChannelFlip(actions, false); if (!actions.alertKey?.()) actions.togglePlay(); return;
    case 'play': setChannelFlip(actions, false); actions.play(); return;
    case 'stop': setChannelFlip(actions, false); (actions.stop ?? actions.pause)(); return;
    case 'pause': setChannelFlip(actions, false); actions.pause(); return;
    case 'rewind': setChannelFlip(actions, false); actions.seekBy(-actions.seekBack); return;
    case 'fastForward': setChannelFlip(actions, false); actions.seekBy(actions.seekForward); return;
  }
  // With a channel dialled, Menu does nothing here: Back (keys.ts) cancels the dial
  // in that same press, and this duplicate delivery must not also end the flip.
  if (type === 'menu' && actions.liveDialled?.()) return;
  // Any other viewer press ends the flip. Swipe, Menu and unlisted presses fall
  // through with no action of their own here, but they still end it.
  if (type !== 'up' && type !== 'down' && type !== 'select' && type !== 'left' && type !== 'right'
    && type !== 'focus' && type !== 'blur') setChannelFlip(actions, false);
  const picture = onPicture(focus, actions.visible);
  switch (type) {
    case 'select':
      // A dialled channel is committed at once and the flip stays: Select only
      // enters the bar when nothing is dialled.
      if (actions.liveDialled?.() && actions.liveCommit) { actions.liveCommit(); return; }
      if (enterBarFromFlip(actions)) return;
      if (picture) {
        actions.togglePlay();
        actions.wake('toggle');
      }
      return;
    case 'left':
    case 'right':
      if (enterBarFromFlip(actions)) return;
      // A channel plays at the live edge: nothing to step through, unless it has a rewind window.
      if (picture && (!actions.liveKey || actions.liveSteps)) {
        actions.seekBy(type === 'right' ? actions.seekForward : -actions.seekBack);
        actions.wake('timeline');
        return;
      }
      actions.wake();
      return;
    case 'up':
    case 'down':
      if (!pressPictureChannel(type, actions, focus)) { setChannelFlip(actions, false); actions.wake(); }
      return;
  }
}

// The reported pair was about 90 ms apart. Allow the 60–120 ms replay range plus one
// 60 ms margin for reveal and event delivery. Subsequent presses keep the initial deadline.
const STEP_HANDOFF_MS = 180;

export type StepHandoff = { until: number };
export type RemoteTimeline = {
  focused: boolean;
  disabled: boolean;
  pendingPress?: { current: TimelinePress | null };
  /** explicit grabs the timeline: nothing commits until Select. */
  step(direction: -1 | 1, explicit?: boolean): void;
  startRepeat?(direction: -1 | 1): void;
  refreshRepeat?(direction: -1 | 1): void;
  stopRepeat?(direction?: -1 | 1): void;
  cancelPress?(direction: -1 | 1): void;
  finishHold?(): void;
  otherInput?(): void;
  onBackground?(): void;
};

export type TimelinePress = { id?: number; direction: -1 | 1; state: 'down' | 'held' | 'released' | 'interrupted' };

/** Route all timeline holds through the same active listener as the picture.
 * A held arrow belongs to the timeline until up, even if the timeline unmounts. */
export function routeTimelineArrow(event: RemoteEvent, timeline: RemoteTimeline | null, presses: Map<string, TimelinePress>): boolean {
  const { eventType } = event;
  if (!capturesTvRemote() || (eventType !== 'left' && eventType !== 'right')) {
    if (!timeline) return false;
    const action = scrubberRemoteAction(event, timeline.focused, timeline.disabled);
    // Select reaches the timeline as a press; a long-down is judged by the timeline itself.
    const longDown = (eventType === 'longLeft' || eventType === 'longRight') && Number(event.eventKeyAction) === 0;
    if (!longDown && !['select', 'longSelect', 'focus', 'blur'].includes(eventType)) timeline.otherInput?.();
    switch (action?.type) {
      case 'step': timeline.step(action.direction); break;
      case 'swipe':
        timeline.stopRepeat?.();
        timeline.step(action.direction, true);
        break;
      case 'repeat': timeline.startRepeat?.(action.direction); break;
      case 'stop': timeline.stopRepeat?.(eventType === 'longRight' ? 1 : -1); break;
    }
    return false;
  }
  const direction = eventType === 'right' ? 1 : -1;
  const focused = timeline?.focused && !timeline.disabled;
  const fact = event.directionPress;
  const phase = fact?.phase ?? (pressed(event) ? 'ended' : (event.repeatCount ?? 0) > 0 ? 'repeat' : 'began');
  if (phase === 'began') {
    timeline?.stopRepeat?.();
    const press: TimelinePress = { id: fact?.id, direction, state: 'down' };
    presses.set(eventType, press);
    if (focused && timeline.pendingPress) timeline.pendingPress.current = press;
    return false;
  }
  const press = presses.get(eventType);
  if (fact && press?.id !== fact.id) return true;
  if (press && timeline?.pendingPress?.current === press) timeline.pendingPress.current = null;
  if (press?.state === 'interrupted') return true;
  if (phase === 'cancelled') {
    if (press) press.state = 'interrupted';
    timeline?.cancelPress?.(direction);
    return true;
  }
  if (press?.state === 'released') return true;
  if (phase === 'repeat') {
    if (focused && press) {
      if (press.state === 'down') {
        press.state = 'held';
        timeline.startRepeat?.(direction);
      }
      // A captured up stays ours even when the timeline has lost the hold.
      timeline.refreshRepeat?.(direction);
    }
    return false;
  }
  const held = press?.state === 'held';
  if (press) press.state = 'released';
  if (held) {
    timeline?.stopRepeat?.(direction);
    return true;
  }
  if (focused) timeline.step(direction);
  return false;
}

/** Own completed directions on press-focus hosts and cancel a handoff on other viewer input. */
export function routePressFocusEvent(
  event: RemoteEvent,
  actions: Shortcuts,
  timeline: RemoteTimeline | null,
  handoff: StepHandoff | null,
  now: number,
): { owner?: 'picture' | 'timeline' | 'navigation'; handoff: StepHandoff | null } {
  const { eventType, focus } = event;
  const horizontal = eventType === 'left' || eventType === 'right';
  if (!horizontal && eventType !== 'up' && eventType !== 'down') {
    // Select and every other viewer press end the flip here; remotePress then runs
    // the press (Select enters the bar from the flip, the rest act as usual).
    if (fromViewer(event) && pressed(event) && eventType !== 'select' && eventType !== 'channelUp' && eventType !== 'channelDown'
      && !(eventType === 'menu' && actions.liveDialled?.())) setChannelFlip(actions, false);
    return { handoff: fromViewer(event) ? null : handoff };
  }
  if (!pressed(event)) return { handoff };

  if ((eventType === 'up' || eventType === 'down') && pressPictureChannel(eventType, actions, focus)) {
    return { owner: 'picture', handoff: null };
  }

  const canStep = !actions.infoOpen && !actions.menuOpen && !actions.stepBlocked;
  if (!horizontal || !canStep) {
    setChannelFlip(actions, false);
    if (!actions.infoOpen) actions.wake();
    return { owner: 'navigation', handoff: null };
  }

  // A side press while flipping enters the bar (the toggle takes focus as the flip
  // ends); it does not step the picture, even on a channel with a rewind window.
  if (enterBarFromFlip(actions)) {
    return { owner: 'navigation', handoff: null };
  }

  const pending = handoff && now < handoff.until ? handoff : null;
  const direction = eventType === 'right' ? 1 : -1;
  const delta = direction > 0 ? actions.seekForward : -actions.seekBack;
  const picture = focus === PICTURE_TEST_ID || (!pending && onPicture(focus, actions.visible));
  // Catch-up still has channel keys, but its mounted timeline can seek without a live window.
  const canSeekDirectly = !actions.liveKey || actions.liveSteps;
  if (picture && canSeekDirectly) {
    actions.seekBy(delta);
    actions.wake('timeline');
    // A host whose focus requests wait for presses keeps the picture focused while a press begun on it is
    // down (stage-input.ts): a later press names the picture or the timeline, never nothing.
    const opens = !actions.visible && !playerHoldsPressFocus();
    return { owner: 'picture', handoff: pending ?? (opens ? { until: now + STEP_HANDOFF_MS } : null) };
  }
  if (!picture && (focus === SCRUBBER_TEST_ID || pending)) {
    if (timeline ? !timeline.disabled : pending && canSeekDirectly) {
      // The chrome can receive a second press before React mounts the timeline.
      if (timeline) timeline.step(direction);
      else actions.seekBy(delta);
      // Let this press finish the step even if focus landed on another named control.
      return { owner: 'timeline', handoff: focus && focus !== 'none' ? null : pending };
    }
  }

  actions.wake();
  return { owner: 'navigation', handoff: null };
}
