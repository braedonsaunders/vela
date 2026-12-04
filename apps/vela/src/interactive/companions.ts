import type { ClientLaunch } from '@vela/core';
import { useCallback, useEffect, useRef, useState } from 'react';

export type CompanionSlot = { joined?: boolean; url?: string };

export function useCompanions() {
  const [slots, setSlots] = useState<Record<number, CompanionSlot>>({});
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const clear = useCallback((slot: number) => {
    clearTimeout(timers.current.get(slot));
    timers.current.delete(slot);
    setSlots(previous => ({ ...previous, [slot]: {} }));
  }, []);
  const reset = useCallback(() => {
    for (const timeout of timers.current.values()) clearTimeout(timeout);
    timers.current.clear();
    setSlots({});
  }, []);
  useEffect(() => () => {
    for (const timeout of timers.current.values()) clearTimeout(timeout);
  }, []);

  const message = useCallback((type: string, payload: { slot?: number; url?: string; transport?: string } | undefined, launch: ClientLaunch) => {
    if (type !== 'controllerJoined' && type !== 'controllerLeft' && type !== 'controllerReserved') return false;
    const slot = payload?.slot;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || !launch.companion || slot < launch.companion.firstSlot || slot > launch.companion.lastSlot) return true;
    clear(slot);
    if (type === 'controllerJoined') setSlots(previous => ({ ...previous, [slot]: { joined: true } }));
    if (type === 'controllerReserved') {
      const url = pairingUrl(payload?.url, payload?.transport, launch.playerUrl);
      if (url) {
        // One QR at a time. Previously paired players keep their slots.
        setSlots(previous => ({ ...Object.fromEntries(Object.entries(previous).filter(([, value]) => value.joined)), [slot]: { url } }));
        timers.current.set(slot, setTimeout(() => clear(slot), 120_000));
      }
    }
    return true;
  }, [clear]);

  return { slots, clear, reset, message };
}

function pairingUrl(raw: unknown, transport: string | undefined, playerUrl: string): string | undefined {
  if (typeof raw !== 'string' || raw.length > 256) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return;
    if (transport === 'lan') {
      const local = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(url.hostname)
        && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname);
      if (url.protocol === 'http:' && local && url.port && /^\/companion\/[A-Za-z\d_-]{22,}\/?$/.test(url.pathname)) return url.href;
    } else if (url.origin === new URL(playerUrl).origin && /\/vela\/v0\/companion\/[A-Za-z\d._~-]+\/?$/.test(url.pathname)) {
      return url.href;
    }
  } catch { /* ignore an invalid pairing address */ }
}

// Native JS engines do not all provide TextEncoder. Count UTF-8 bytes without a buffer.
function utf8Size(text: string): number {
  let size = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    size += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return size;
}

/** Read the plugin's exact scoped bundle without account credentials. */
export async function readCompanionBundle(companion: NonNullable<ClientLaunch['companion']>, signal: AbortSignal): Promise<string> {
  const files = await Promise.all(['index.html', ...companion.assets].map(async (name) => {
    const url = new URL(name, companion.pageUrl);
    const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
    if (!response.ok || Number(response.headers.get('Content-Length')) > 96 * 1024) throw new Error('Companion page unavailable');
    const contents = await response.text();
    if (utf8Size(contents) > 96 * 1024) throw new Error('Companion file is too large');
    return [name, contents] as const;
  }));
  const bundle = JSON.stringify({ firstSlot: companion.firstSlot, lastSlot: companion.lastSlot,
    configuration: companion.configuration, assets: Object.fromEntries(files) });
  if (utf8Size(bundle) > 384 * 1024) throw new Error('Companion page is too large');
  return bundle;
}
