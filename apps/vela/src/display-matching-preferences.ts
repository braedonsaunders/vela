// Local output preferences belong to the host and are independent of the signed-in viewer.
import { useEffect, useState } from 'react';
import type { DisplayMatchingChoices, DisplayMatchingPreference, DisplayMatchingSettings } from '@vela/skin/src/widgets/playback-settings';

type Host = {
  __VELA_DISPLAY_MATCHING__?: { version: number };
  chrome?: { webview?: {
    postMessage(message: unknown): void;
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  } };
};

function displayMatchingTransport() {
  if (typeof window === 'undefined') return;
  const host = window as unknown as Host;
  if (host.__VELA_DISPLAY_MATCHING__?.version === 1) return host.chrome?.webview;
}

let sequence = 0;
function request(port: NonNullable<ReturnType<typeof displayMatchingTransport>>, change?: { key: DisplayMatchingPreference; enabled: boolean }) {
  const requestId = `display-matching-${++sequence}`;
  return new Promise<DisplayMatchingChoices>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      port.removeEventListener('message', receive);
    };
    const receive = ({ data }: MessageEvent) => {
      if (data?.kind !== 'display-matching-reply' || data.requestId !== requestId) return;
      finish();
      if (typeof data.value?.matchFrameRate === 'boolean' && typeof data.value.matchDynamicRange === 'boolean') resolve(data.value);
      else reject(new Error('Display matching preferences unavailable'));
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error('Display matching preferences timed out'));
    }, 5_000);
    port.addEventListener('message', receive);
    try { port.postMessage({ kind: 'display-matching-preferences', requestId, ...change }); }
    catch (error) { finish(); reject(error); }
  });
}

export function useDisplayMatchingPreferences(active: boolean): DisplayMatchingSettings | undefined {
  const port = displayMatchingTransport();
  const [choices, setChoices] = useState<DisplayMatchingChoices>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!port || !active) return;
    let current = true;
    setPending(true);
    setError(false);
    void request(port).then(
      value => { if (current) setChoices(value); },
      () => { if (current) setError(true); },
    ).finally(() => { if (current) setPending(false); });
    return () => { current = false; };
  }, [port, active]);
  if (!port) return;
  return {
    choices, pending, error,
    pick: (key, enabled) => {
      if (pending || !choices || choices[key] === enabled) return;
      setPending(true);
      setError(false);
      void request(port, { key, enabled }).then(setChoices, () => setError(true)).finally(() => setPending(false));
    },
  };
}
