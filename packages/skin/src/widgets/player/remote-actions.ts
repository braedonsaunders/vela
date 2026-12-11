import type { Shortcuts } from './keys';
import { reportsFocusGuard, reportsPressFocus } from '../../tv-focus';
import { fromViewer, pressed, type RemoteEvent } from './remote-event';

/** Key-down repeats are for held transport keys. Other buttons still act on release. */
export function playerRemotePress(event: RemoteEvent): boolean {
  if (pressed(event)) return true;
  return event.mediaSeekRepeat === true && (event.eventType === 'rewind' || event.eventType === 'fastForward');
}

/** The picture's focus target (chrome.tsx): focused only while the chrome is hidden. */
export const PICTURE_TEST_ID = 'player-stage-input';
export const SCRUBBER_TEST_ID = 'player-scrub';
/** The player bar's controls that claim focus as the chrome comes up (the timeline, the play toggle, Next
 * episode at the end). The Apple TV host holds only these controls' focus requests while a press begun on
 * the picture is down (TVRemotePresses.swift); any other request passes straight through. */
export const PLAYER_CLAIM_IDS: readonly string[] = [SCRUBBER_TEST_ID, 'player-toggle', 'player-next-episode'];

type ScrubberRemoteAction = { type: 'step' | 'repeat'; direction: -1 | 1 } | { type: 'stop' };

export function scrubberRemoteAction(event: RemoteEvent, focused: boolean, disabled: boolean): ScrubberRemoteAction | undefined {
  if (disabled) return;
  const usesPressFocus = reportsPressFocus();
  const ownsPress = usesPressFocus ? event.focus === SCRUBBER_TEST_ID : focused;
  switch (event.eventType) {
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

/** Transport and Select shortcuts, plus directions on hosts without the press-focus capability.
 * A side press on the picture steps and reveals the timeline. Other directions wake the controls. */
export function remotePress(type: string, actions: Shortcuts, focus?: string): void {
  if (actions.infoOpen) return;
  switch (type) {
    case 'channelUp': actions.liveKey?.('ChannelUp'); actions.wake(); return;
    case 'channelDown': actions.liveKey?.('ChannelDown'); actions.wake(); return;
    case 'playPause': if (!actions.alertKey?.()) actions.togglePlay(); return;
    case 'play': actions.play(); return;
    case 'stop': (actions.stop ?? actions.pause)(); return;
    case 'pause': actions.pause(); return;
    case 'rewind': actions.seekBy(-actions.seekBack); return;
    case 'fastForward': actions.seekBy(actions.seekForward); return;
  }
  const picture = onPicture(focus, actions.visible);
  switch (type) {
    case 'select':
      if (picture) {
        actions.togglePlay();
        actions.wake('toggle');
      }
      return;
    case 'left':
    case 'right':
      // A channel plays at the live edge: nothing to step through, unless it has a rewind window.
      if (picture && (!actions.liveKey || actions.liveSteps)) {
        actions.seekBy(type === 'right' ? actions.seekForward : -actions.seekBack);
        actions.wake('timeline');
        return;
      }
      actions.wake();
      return;
    case 'up':
    case 'down': actions.wake(); return;
  }
}

// The reported pair was about 90 ms apart. Allow the 60–120 ms replay range plus one
// 60 ms margin for reveal and event delivery. Subsequent presses keep the initial deadline.
const STEP_HANDOFF_MS = 180;

export type StepHandoff = { until: number };
export type RemoteTimeline = { focused: boolean; disabled: boolean; step(direction: -1 | 1): void };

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
    return { handoff: fromViewer(event) ? null : handoff };
  }
  if (!pressed(event)) return { handoff };

  const canStep = !actions.infoOpen && !actions.menuOpen && !actions.stepBlocked;
  if (!horizontal || !canStep) {
    if (!actions.infoOpen) actions.wake();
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
    // A host with the native focus guard keeps the picture focused while a press begun on it is down
    // (stage-input.ts): a later press names the picture or the timeline, never nothing.
    const opens = !actions.visible && !reportsFocusGuard();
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
