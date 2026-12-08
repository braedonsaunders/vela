// The viewer's order and hidden libraries for the navigation, stored on this device and scoped to
// `(serverId, viewerId)`. Changes apply to the active server and viewer, and a removed server's
// preferences are pruned.
import {
  libraryOrderKey,
  moveLibrary,
  removeServerLibraryOrders,
  setLibraryHidden,
  storedLibraryOrders,
  type LibraryOrder,
  type LibraryOrderMap,
} from '../library-order';
import type { Destination } from '../models';
import type { Session } from './session';
import type { StateBox } from './state';
import type { VelaState } from './index';

export type LibraryOrdersState = LibraryOrderMap;

export const initialLibraryOrders: LibraryOrdersState = {};

/** The active viewer's preference on the active server, if they have one. */
export function viewerLibraryOrder(state: Pick<VelaState, 'auth' | 'libraryOrders'>): LibraryOrder | undefined {
  const { serverId, viewerId } = state.auth;
  return serverId && viewerId ? state.libraryOrders[libraryOrderKey(serverId, viewerId)] : undefined;
}

/** The libraries whose titles Home leaves out: the viewer's hidden ones on a direct Plex, Jellyfin or
 * Emby connection, whose Home titles name their library. Ether and Silo build Home themselves and
 * their titles name none, so Home leaves nothing out there. */
export function homeHiddenLibraries(state: Pick<VelaState, 'auth' | 'libraryOrders'>): readonly string[] | undefined {
  // A store without sign-in state (some tests build one) hides nothing.
  if (!state.auth) return undefined;
  const kind = state.auth.serverKind;
  return kind === 'ether' || kind === 'silo' ? undefined : viewerLibraryOrder(state)?.hidden;
}

export const LIVE_TV_DESTINATION_ID = 'vela:live-tv';
const liveTvDestination: Destination = { id: LIVE_TV_DESTINATION_ID, name: 'Live TV', kind: 'live', dateDisplay: 'year', backdrop: '' };

export function offersLiveTv(home: VelaState['home']): boolean {
  return home.value?.liveAvailable === true && home.liveChannels !== 'empty' && home.liveChannels !== 'checking';
}

/** Keep a real library's id so existing preferences continue to apply. */
export function manageableLibraries(state: Pick<VelaState, 'home' | 'libraries'>): Destination[] {
  const libraries = state.libraries.value ?? [];
  const hasLiveLibrary = libraries.some(item => item.kind === 'live');
  if (!offersLiveTv(state.home)) return hasLiveLibrary ? libraries.filter(item => item.kind !== 'live') : libraries;
  return hasLiveLibrary ? libraries : [...libraries, liveTvDestination];
}

export class LibraryOrders {
  constructor(
    private readonly box: StateBox<VelaState>,
    session: Session,
  ) {
    session.onForget(serverId => this.removeServer(serverId));
  }

  /** Hydrate stored preferences once at launch, keeping any change made before hydration. */
  load(stored: unknown): void {
    const loaded = storedLibraryOrders(stored);
    this.box.update('libraryOrders', current => ({ ...loaded, ...current }));
  }

  moveUp(id: string, visibleOnly = false): void {
    this.change(preference => moveLibrary(manageableLibraries(this.box.get()), preference, id, -1, visibleOnly));
  }

  moveDown(id: string, visibleOnly = false): void {
    this.change(preference => moveLibrary(manageableLibraries(this.box.get()), preference, id, 1, visibleOnly));
  }

  setHidden(id: string, hidden: boolean): void {
    this.change(preference => setLibraryHidden(manageableLibraries(this.box.get()), preference, id, hidden));
  }

  /** Back to the server's order with every library shown, for the active viewer only. */
  reset(): void {
    const key = this.key();
    if (!key) return;
    this.box.update('libraryOrders', current => {
      if (!(key in current)) return current;
      const { [key]: _removed, ...rest } = current;
      return rest;
    });
  }

  removeServer(serverId: string): void {
    if (!serverId) return;
    this.box.update('libraryOrders', current => removeServerLibraryOrders(current, serverId));
  }

  private key(): string {
    const { serverId, viewerId } = this.box.get().auth;
    return serverId && viewerId ? libraryOrderKey(serverId, viewerId) : '';
  }

  private change(next: (preference: LibraryOrder | undefined) => LibraryOrder): void {
    const key = this.key();
    if (!key) return;
    this.box.update('libraryOrders', current => {
      const preference = next(current[key]);
      const unchanged = preference === current[key] || (!current[key] && !preference.order.length && !preference.hidden.length);
      return unchanged ? current : { ...current, [key]: preference };
    });
  }
}
