// The side clip choice (Settings → Brain rot mode): kept on this device for each viewer of each server,
// so one person's gameplay clip never follows another profile. Phones, tablets, desktop and the web
// can show it; TV apps cannot draw a second video beside the player.
import { platformEmbedsTrailers, sideClipSettings, type SideClipSettings } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { preferences } from './data/preferences';

const listeners = new Set<() => void>();
const memory = new Map<string, SideClipSettings>();

function read(key: string): SideClipSettings {
  let value = memory.get(key);
  if (!value) {
    try { value = sideClipSettings(preferences.get(key)); } catch { value = sideClipSettings(null); }
    memory.set(key, value);
  }
  return value;
}

export function sideClipAvailable(): boolean {
  return platformEmbedsTrailers({ os: Platform.OS, isTV: Platform.isTV });
}

/** The signed-in viewer's side clip settings and a setter; null when there is no viewer. */
export function useSideClip(): readonly [SideClipSettings, (next: SideClipSettings) => void] | null {
  const scope = useVelaState(state => state.auth.viewerId ? `side-clip.${state.auth.serverId}.${state.auth.viewerId}` : '');
  const subscribe = useCallback((changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; }, []);
  const settings = useSyncExternalStore(subscribe, () => scope ? read(scope) : null);
  const update = useCallback((next: SideClipSettings) => {
    if (!scope) return;
    memory.set(scope, next);
    try { preferences.set(scope, JSON.stringify(next)); } catch { /* Kept for this run. */ }
    for (const changed of listeners) changed();
  }, [scope]);
  return useMemo(() => settings && sideClipAvailable() ? [settings, update] as const : null, [settings, update]);
}
