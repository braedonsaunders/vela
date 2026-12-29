// Viewer playback choices stay with the viewer across switches. Network metering is a host fact.
import { useEffect } from 'react';
import { storedPlayerSettings, type Vela, type VelaState } from '@vela/core';
import { onNetwork } from '@vela/player';
import { preferences } from './data/preferences';

const PLAYER_SETTINGS = 'player-settings';
const MIGRATED = 'player-settings-migrated';

const serialize = (settings: VelaState['playerSettings']) => JSON.stringify(storedPlayerSettings(settings));

export function usePlayerSettings(store: Vela): void {
  useEffect(() => {
    let scope = '';
    let saved = '';
    let restoring = false;
    const update = () => {
      if (restoring) return;
      const { auth, playerSettings } = store.getState();
      if (!auth.serverId || !auth.viewerId || (auth.phase !== 'signed-in' && auth.phase !== 'offline')) {
        scope = '';
        return;
      }
      const key = `${PLAYER_SETTINGS}.${JSON.stringify([auth.serverId, auth.viewerId])}`;
      if (scope !== key) {
        scope = key;
        restoring = true;
        let stored: unknown = null;
        try {
          let raw = preferences.get(key);
          if (preferences.get(MIGRATED) !== '1') {
            raw ??= preferences.get(PLAYER_SETTINGS);
            if (raw) preferences.set(key, raw);
            preferences.set(MIGRATED, '1');
          }
          stored = raw ? JSON.parse(raw) : null;
        } catch { /* Unreadable choices keep their defaults. */ }
        store.playerSettings.load(stored);
        saved = serialize(store.getState().playerSettings);
        restoring = false;
        return;
      }
      const next = serialize(playerSettings);
      if (next === saved) return;
      saved = next;
      try { preferences.set(key, next); } catch { /* Keep this choice in memory for the current run. */ }
    };
    update();
    const unsubscribe = store.subscribe(update);
    const stopNetwork = onNetwork((metered, connected) => {
      store.playerSettings.setMetered(metered);
      if (connected) store.screens.wakeOpeningRetries();
    });
    return () => { unsubscribe(); stopNetwork(); };
  }, [store]);
}
