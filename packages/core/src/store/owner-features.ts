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

/** Every offer counts: a server that gains one after an update must reach the screen, whatever the app remembered. */
export function sameOwnerFeatures(a: OwnerFeatures, b: OwnerFeatures): boolean {
  const shape = ({ clientDiagnostics: diagnostics, ...offers }: OwnerFeatures) => JSON.stringify([
    diagnostics && [diagnostics.available, diagnostics.maxBytes, diagnostics.minIntervalSeconds],
    Object.entries(offers).filter(([, value]) => value !== undefined).sort(([x], [y]) => x < y ? -1 : 1)]);
  return shape(a) === shape(b);
}
