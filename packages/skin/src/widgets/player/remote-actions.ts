import type { Shortcuts } from './keys';
import { reportsPressFocus } from '../../tv-focus';
import { pressed, type RemoteEvent } from './remote-event';

/** Key-down repeats are for held transport keys. Other buttons still act on release. */
export function playerRemotePress(event: RemoteEvent): boolean {
  if (pressed(event)) return true;
  return event.mediaSeekRepeat === true && (event.eventType === 'rewind' || event.eventType === 'fastForward');
}

/** The picture's focus target (chrome.tsx): focused only while the chrome is hidden. */
export const PICTURE_TEST_ID = 'player-stage-input';
export const SCRUBBER_TEST_ID = 'player-scrub';

function remoteStepOwner(focus: string | undefined) {
  if (focus === PICTURE_TEST_ID) return 'picture';
  if (focus === SCRUBBER_TEST_ID) return 'scrubber';
  if (focus === 'none') return 'unfocused';
}

type ScrubberRemoteAction = { type: 'step' | 'repeat'; direction: -1 | 1 } | { type: 'stop' };

export function scrubberRemoteAction(event: RemoteEvent, focused: boolean, disabled: boolean): ScrubberRemoteAction | undefined {
  if (disabled) return;
  const usesPressFocus = reportsPressFocus();
  const ownsPress = usesPressFocus ? remoteStepOwner(event.focus) === 'scrubber' : focused;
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
      if (ownsPress && pressed(event)) return { type: 'step', direction: event.eventType === 'right' ? 1 : -1 };
  }
}

/** Whether a press reached the picture rather than a control. The native focus must be on the
 * picture's target, or on nothing at all while the chrome is hidden. Visibility alone cannot
 * identify a press on the picture. */
export function onPicture(focus: string | undefined, visible: boolean): boolean {
  const owner = remoteStepOwner(focus);
  return owner === 'picture' || (owner === 'unfocused' && !visible);
}

/** Directional input is navigation, even during the render/native focus handoff. Explicit
 * transport buttons still seek, but a stale hidden flag can never turn a direction into one.
 * A press on the picture itself (the chrome hidden) works playback: select plays or pauses and
 * the side presses step by the chosen intervals, each bringing the chrome up (on the timeline after a step,
 * so that further side presses keep stepping). */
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
