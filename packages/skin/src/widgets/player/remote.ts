// Physical navigation events from the Android activity or the host TV event handler.
import { useEffect, useRef } from 'react';
import { capturesTvRemote, remoteEventSource } from '../../tv-focus';
import { DeviceEventEmitter, useTVEventHandler } from 'react-native';
import { withPressFocus, type RemoteEvent } from './remote-event';

export { fromViewer, pressed, type RemoteEvent } from './remote-event';

const none = (_handler: (event: RemoteEvent) => void) => undefined;

function useAndroidRemote(handler: (event: RemoteEvent) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener('velaAndroidTVKey', event => latest.current(event));
    return () => subscription.remove();
  }, []);
}

function useSystemRemote(handler: (event: RemoteEvent) => void) {
  useTVEventHandler(event => handler(withPressFocus(event)));
}

/** Android activity capture survives native focus consumption; tvOS uses its navigation emitter. */
export function useRemote(handler: (event: RemoteEvent) => void) {
  const source = remoteEventSource();
  const useHostRemote = source === 'android' ? useAndroidRemote : source === 'system' ? useSystemRemote : none;
  useHostRemote(handler);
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
