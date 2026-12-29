import type { ServerCapabilities } from '../wire';

export interface OwnerFeatures {
  clientDiagnostics?: ServerCapabilities['features']['clientDiagnostics'];
  favoritesAllowed: boolean;
  calendarAvailable: boolean;
  watchlistAvailable: boolean;
  liveRemindersAvailable?: true;
  /** Undefined preserves the entry point’s legacy behavior on older servers. */
  playlistsAvailable: boolean | undefined;
}

export function ownerFeatures(features?: Partial<ServerCapabilities['features']>): OwnerFeatures {
  return {
    ...(features?.clientDiagnostics ? { clientDiagnostics: features.clientDiagnostics } : {}),
    calendarAvailable: features?.calendar?.available === true,
    watchlistAvailable: features?.watchlist?.available === true,
    ...(features?.liveReminders?.available === true ? { liveRemindersAvailable: true } : {}),
    favoritesAllowed: features?.favorites?.available !== false,
    playlistsAvailable: features?.playlists?.available,
  };
}
