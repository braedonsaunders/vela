import type { TVRemoteEvent } from 'react-native';
import { pressFocus, reportsPressFocus, systemTvFocus } from '../../tv-focus';
import type { Idle } from './idle-visibility';

/** Native focus accompanying the press: a testID, "" for a view without one, or "none". */
export type RemoteEvent = TVRemoteEvent & { focus?: string; repeatCount?: number; directionSequence?: number };

export function withPressFocus(event: RemoteEvent): RemoteEvent {
  return reportsPressFocus() ? { ...event, focus: event.focus ?? pressFocus() } : event;
}

/** A completed press, counted once. tvOS reports a button tap when it ends (key-up, 1). Android
 * TV sends key-up, and key-down (0) as well only for a long press or when key-down events are
 * turned on, so a key-down never counts. Swipes carry no key action. */
export function pressed(event: RemoteEvent): boolean {
  return Number(event.eventKeyAction ?? -1) !== 0;
}

/** The viewer touched the remote: a press or a swipe, not a focus change the app made. */
export function fromViewer(event: RemoteEvent): boolean {
  return event.eventType !== 'focus' && event.eventType !== 'blur';
}

export function handleRemoteIdle(event: RemoteEvent, { wake, stir }: Pick<Idle, 'wake' | 'stir'>): void {
  // The same Menu notification reaches BackHandler, which may have just hidden the chrome.
  if (!pressed(event) || (event.eventType === 'menu' && systemTvFocus())) return;
  if (fromViewer(event)) wake();
  else stir();
}
