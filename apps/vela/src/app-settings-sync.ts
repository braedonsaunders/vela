// The viewer's Settings choices follow them across devices: an Ether server with app settings keeps
// them (the owner can change them from the console too), and this device keeps the last copy for
// offline use. Streaming quality is not among them and stays on each device. The server's copy wins
// when Vela starts, comes back to the foreground or changes viewer; the first sign-in to a server that has none sends this
// device's choices once. A server without app settings (an older Ether, Plex, Jellyfin) leaves them
// on this device, as before. See AppSettingsSync in @vela/core.
import { useEffect } from 'react';
import { appSettingsFrom, appSettingsScope, appSettingsParts, AppSettingsSync, storedPlayerSettings, type AppSettingsSyncState, type Vela } from '@vela/core';
import { preferences } from './data/preferences';
import { watchViewerVisibility } from './data/viewer-visibility';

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
    let phase = '';
    const update = () => {
      const { auth, playerSettings } = store.getState();
      const next = appSettingsScope(auth);
      const reconnected = phase === 'offline' && auth.phase === 'signed-in';
      phase = auth.phase;
      if (next === scope) {
        // Most store updates (player ticks above all) leave the settings alone.
        if (playerSettings !== player) {
          player = playerSettings;
          sync?.changed();
        }
        if (reconnected) sync?.resume();
        return;
      }
      player = playerSettings;
      sync?.stop();
      sync = null;
      scope = next;
      if (!next) return;
      const viewer = { serverId: auth.serverId, viewerId: auth.viewerId };
      const stateKey = `${SYNC_STATE}.${next}`;
      const started = new AppSettingsSync({
        // Both go out with this viewer's login or not at all: after a profile switch the session belongs
        // to someone else, and a change waits for this viewer's next start instead.
        fetch: () => store.playerSettings.serverAppSettings(viewer),
        save: (change, firstUpload) => store.playerSettings.saveServerAppSettings(viewer, change, firstUpload),
        local: () => appSettingsFrom(storedPlayerSettings(store.getState().playerSettings)),
        apply: settings => {
          // The player settings hook keeps this device's copy of what is loaded here.
          store.playerSettings.load({ ...storedPlayerSettings(store.getState().playerSettings), ...appSettingsParts(settings) });
        },
        readState: () => readState(stateKey),
        writeState: state => { try { preferences.set(stateKey, JSON.stringify(state)); } catch { /* Kept for this run. */ } },
      });
      sync = started;
      void started.start();
    };
    update();
    const unsubscribe = store.subscribe(update);
    let away: boolean | undefined;
    const stopWatching = watchViewerVisibility(value => {
      if (away && !value) sync?.resume();
      away = value;
    });
    return () => {
      unsubscribe();
      stopWatching();
      sync?.stop();
    };
  }, [store]);
}
