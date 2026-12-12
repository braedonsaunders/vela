// The remote, for whichever controls hold focus on a TV: one subscription for the whole app
// (tv-key-relay.ts), instead of one per card that subscribed again on every redraw.
import { useEffect, useRef } from 'react';
import { DeviceEventEmitter, Platform, TVEventHandler } from 'react-native';
import { tvKeyRelay, type TVKeyHandler } from './tv-key-relay';
import { capturesTvRemote } from './tv-focus';

export type { TVKey, TVKeyHandler } from './tv-key-relay';

const relay = tvKeyRelay();
let subscribed = false;

function subscribe(): void {
  if (subscribed || typeof TVEventHandler?.addListener !== 'function') return;
  subscribed = true;
  TVEventHandler.addListener(event => relay.dispatch(event));
}

/** The remote's presses while `active` (the control holds focus); `handler` may change every draw. */
export function useFocusedTVKeys(active: boolean, handler: TVKeyHandler): void {
  const latest = useRef(handler);
  latest.current = handler;
  const listening = Platform.isTV && active;
  useEffect(() => {
    if (!listening) return;
    subscribe();
    return relay.add(latest);
  }, [listening]);
}

const captured = tvKeyRelay();
let capturing = false;

function capture(): void {
  if (capturing) return;
  capturing = true;
  DeviceEventEmitter.addListener('velaAndroidTVKey', event => captured.dispatch(event));
}

/** Direction presses while `active`, from where the host delivers them: a host that captures the
 * remote ahead of native focus (capturesTvRemote) reports them there, since its system handler is
 * not reliably given arrows native focus consumed (a focus guide's trap); others as above. */
export function useFocusedDirectionKeys(active: boolean, handler: TVKeyHandler): void {
  const latest = useRef(handler);
  latest.current = handler;
  const listening = Platform.isTV && active;
  const fromCapture = capturesTvRemote();
  useEffect(() => {
    if (!listening) return;
    if (fromCapture) {
      capture();
      return captured.add(latest);
    }
    subscribe();
    return relay.add(latest);
  }, [listening, fromCapture]);
}
