// Physical navigation events from the Android activity or the host TV event handler.
import { useEffect, useRef } from 'react';
import { capturesTvRemote, isTvFocus, remoteEventSource } from '../../tv-focus';
import { DeviceEventEmitter, TVEventHandler, useTVEventHandler } from 'react-native';
import type { RemoteEvent } from './remote-event';
import type { BackSteps } from './back-steps';

export { fromViewer, pressed, type RemoteEvent } from './remote-event';

const CAPTURED_REMOTE_EVENT = 'velaAndroidTVKey';
const none = (_handler: (event: RemoteEvent) => void) => undefined;

function useAndroidRemote(handler: (event: RemoteEvent) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(CAPTURED_REMOTE_EVENT, event => latest.current(event));
    return () => subscription.remove();
  }, []);
}

/** Route focus keeps one listener for the active host's directional input. */
export function observeRemote(handler: (event: RemoteEvent) => void) {
  if (capturesTvRemote()) return DeviceEventEmitter.addListener(CAPTURED_REMOTE_EVENT, handler);
  if (isTvFocus()) return TVEventHandler?.addListener?.(handler);
}

/** Android activity capture survives native focus consumption; tvOS uses its navigation emitter. */
export function useRemote(handler: (event: RemoteEvent) => void) {
  const source = remoteEventSource();
  const useHostRemote = source === 'android' ? useAndroidRemote : source === 'system' ? useTVEventHandler : none;
  useHostRemote(handler);
}

/** useRemote for one of a player's own listeners: events its Back hand-off window swallows (back-steps.ts) are
 * skipped, and a held event the window lets go later reaches `handler` then, once. */
export function usePlayerRemote(steps: Pick<BackSteps, 'swallows' | 'onRelease'> | undefined, handler: (event: RemoteEvent) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useRemote(event => { if (!steps?.swallows(event)) latest.current(event); });
  useEffect(() => steps?.onRelease(event => latest.current(event as RemoteEvent)), [steps]);
}

/** Opt-in observation of a host's input quiet signal. Unsupported hosts never emit it. */
export function useDirectionQuiet(active: boolean, handler: (sequence: number) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!active || !capturesTvRemote()) return;
    const subscription = DeviceEventEmitter.addListener('velaAndroidTVDirectionQuiet', (event: { sequence: number }) => latest.current(event.sequence));
    return () => subscription.remove();
  }, [active]);
}
