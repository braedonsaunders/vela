// The side clip choice (Settings → Brain rot mode): kept for each viewer of each server, so one
// person's gameplay clip never follows another profile. An Ether server with app settings keeps the
// viewer's copy (app-settings-sync.ts); this device keeps the last one for offline use. Phones,
// tablets, desktop and the web can show it; TV apps cannot draw a second video beside the player.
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

/** The preference key for one viewer of one server. */
export const sideClipScope = (serverId: string | undefined, viewerId: string | undefined) => viewerId ? `side-clip.${serverId}.${viewerId}` : '';

/** One viewer's side clip settings, from memory or this device's copy. */
export function readSideClip(scope: string): SideClipSettings {
  return read(scope);
}

/** Changes one viewer's side clip settings, keeping this device's copy for offline use. */
export function writeSideClip(scope: string, next: SideClipSettings): void {
  if (!scope) return;
  memory.set(scope, next);
  try { preferences.set(scope, JSON.stringify(next)); } catch { /* Kept for this run. */ }
  for (const changed of listeners) changed();
}

/** Hears every change to any viewer's side clip settings (app settings sync sends them to the server). */
export function subscribeSideClip(changed: () => void): () => void {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

export function sideClipAvailable(): boolean {
  return platformEmbedsTrailers({ os: Platform.OS, isTV: Platform.isTV });
}

/** The signed-in viewer's side clip settings and a setter; null when there is no viewer. */
export function useSideClip(): readonly [SideClipSettings, (next: SideClipSettings) => void] | null {
  const scope = useVelaState(state => sideClipScope(state.auth.serverId, state.auth.viewerId));
  const settings = useSyncExternalStore(subscribeSideClip, () => scope ? read(scope) : null);
  const update = useCallback((next: SideClipSettings) => writeSideClip(scope, next), [scope]);
  return useMemo(() => settings && sideClipAvailable() ? [settings, update] as const : null, [settings, update]);
}
