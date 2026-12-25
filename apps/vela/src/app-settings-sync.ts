// The viewer's Settings choices follow them across devices: an Ether server with app settings keeps
// them (the owner can change them from the console too), and this device keeps the last copy for
// offline use. The server's copy wins when Vela starts or the viewer changes; the first sign-in to a
// server that has none sends this device's choices once. A server without app settings (an older
// Ether, Plex, Jellyfin) leaves them on this device, as before. See AppSettingsSync in @vela/core.
import { useEffect } from 'react';
import { appSettingsFrom, appSettingsParts, AppSettingsSync, storedPlayerSettings, type AppSettingsSyncState, type Vela } from '@vela/core';

/** The signed-in viewer of the store, as a key; '' when nobody is. */
function viewerScope(store: Vela): string {
  const { auth } = store.getState();
  return auth.phase === 'signed-in' && auth.serverId && auth.viewerId ? JSON.stringify([auth.serverId, auth.viewerId]) : '';
}
import { preferences } from './data/preferences';
import { readSideClip, sideClipScope, subscribeSideClip, writeSideClip } from './side-clip-preference';

const SYNC_STATE = 'app-settings-sync';

function readState(key: string): AppSettingsSyncState {
  try {
    const raw = JSON.parse(preferences.get(key) ?? 'null') as Partial<AppSettingsSyncState> | null;
    const pending = raw?.pending && typeof raw.pending === 'object' && !Array.isArray(raw.pending) ? raw.pending : undefined;
    return { uploaded: raw?.uploaded === true, ...(pending ? { pending } : {}) };
  } catch {
    return { uploaded: false };
  }
}

export function useAppSettingsSync(store: Vela): void {
  useEffect(() => {
    let scope = '';
    let sync: AppSettingsSync | null = null;
    let player: unknown;
    const update = () => {
      const { auth, playerSettings } = store.getState();
      const next = viewerScope(store);
      if (next === scope) {
        // Most store updates (player ticks above all) leave the settings alone.
        if (playerSettings !== player) {
          player = playerSettings;
          sync?.changed();
        }
        return;
      }
      player = playerSettings;
      sync?.stop();
      sync = null;
      scope = next;
      if (!next) return;
      const clipScope = sideClipScope(auth.serverId, auth.viewerId);
      const stateKey = `${SYNC_STATE}.${next}`;
      const started = new AppSettingsSync({
        fetch: () => store.playerSettings.serverAppSettings(),
        // A change goes only to the viewer who made it: after a profile switch the session belongs
        // to someone else, and the change waits for this viewer's next start instead.
        save: async change => {
          if (viewerScope(store) !== next) throw new Error('Another viewer is signed in.');
          return store.playerSettings.saveServerAppSettings(change);
        },
        local: () => appSettingsFrom(storedPlayerSettings(store.getState().playerSettings), readSideClip(clipScope)),
        apply: settings => {
          const { player, clip } = appSettingsParts(settings);
          // The player settings hook keeps this device's copy of what is loaded here.
          store.playerSettings.load({ ...storedPlayerSettings(store.getState().playerSettings), ...player });
          writeSideClip(clipScope, clip);
        },
        readState: () => readState(stateKey),
        writeState: state => { try { preferences.set(stateKey, JSON.stringify(state)); } catch { /* Kept for this run. */ } },
      });
      sync = started;
      void started.start();
    };
    update();
    const unsubscribe = store.subscribe(update);
    const unsubscribeClip = subscribeSideClip(() => sync?.changed());
    return () => {
      unsubscribe();
      unsubscribeClip();
      sync?.stop();
    };
  }, [store]);
}
