// The tab and sort each viewer last chose in each library, stored on this device and scoped to
// `(serverId, viewerId, libraryId)`, so the library opens on them again. Only what differs from
// the library's own opening is kept, so choosing that opening again clears the entry. Changes
// apply to the active server and viewer, and a removed server's entries are pruned.
import type * as V from '../wire';
import type { Session } from './session';
import type { StateBox } from './state';
import type { VelaState } from './index';

/** A library's tab (its id, or a view name on a server without tabs), sort and direction. */
export interface LibraryViewChoice {
  view?: string;
  sort?: V.LibrarySort;
  direction?: V.SortDirection;
}

export type LibraryViewsState = Record<string, LibraryViewChoice>;

export const initialLibraryViews: LibraryViewsState = {};

/** Collision-free key for one `(serverId, viewerId, libraryId)`. */
export function libraryViewKey(serverId: string, viewerId: string, libraryId: string): string {
  return JSON.stringify([serverId, viewerId, libraryId]);
}

function parseLibraryViewKey(key: string): { serverId: string } | null {
  try {
    const parsed = JSON.parse(key);
    if (!Array.isArray(parsed) || parsed.length !== 3 || !parsed.every(part => typeof part === 'string' && part)) return null;
    return { serverId: parsed[0] as string };
  } catch {
    return null;
  }
}

const entry = (view: string | undefined, sort: V.LibrarySort | undefined, direction: V.SortDirection | undefined): LibraryViewChoice | undefined =>
  view || sort ? { ...(view ? { view } : {}), ...(sort ? { sort, ...(direction ? { direction } : {}) } : {}) } : undefined;

/** What to keep of a choice: the tab unless it is the library's first, the sort and direction
 * unless both are the library's default. Nothing when the choice is the library's opening. */
export function libraryViewChoice(choice: LibraryViewChoice, defaults: LibraryViewChoice): LibraryViewChoice | undefined {
  const view = choice.view !== defaults.view ? choice.view : undefined;
  const sorted = !!choice.sort && (choice.sort !== defaults.sort || (choice.direction ?? defaults.direction) !== defaults.direction);
  return entry(view, sorted ? choice.sort : undefined, choice.direction);
}

/** Drop every entry belonging to a removed server. */
export function removeServerLibraryViews(map: LibraryViewsState, serverId: string): LibraryViewsState {
  let changed = false;
  const next: LibraryViewsState = {};
  for (const [key, value] of Object.entries(map)) {
    const parsed = parseLibraryViewKey(key);
    if (!parsed || parsed.serverId === serverId) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : map;
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;

/** Read persisted entries defensively: malformed keys and entries are dropped. */
export function storedLibraryViews(value: unknown): LibraryViewsState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: LibraryViewsState = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!parseLibraryViewKey(key) || !raw || typeof raw !== 'object') continue;
    const { view, sort, direction } = raw as Record<string, unknown>;
    const kept = entry(text(view), text(sort) as V.LibrarySort | undefined, direction === 'asc' || direction === 'desc' ? direction : undefined);
    if (kept) result[key] = kept;
  }
  return result;
}

/** The active viewer's saved choice for a library on the active server, if they have one. */
export function viewerLibraryView(state: Pick<VelaState, 'auth' | 'libraryViews'>, libraryId: string): LibraryViewChoice | undefined {
  const { serverId, viewerId } = state.auth;
  return serverId && viewerId && libraryId ? state.libraryViews[libraryViewKey(serverId, viewerId, libraryId)] : undefined;
}

export class LibraryViews {
  constructor(
    private readonly box: StateBox<VelaState>,
    session: Session,
  ) {
    session.onForget(serverId => this.removeServer(serverId));
  }

  /** Hydrate stored entries once at launch, keeping any choice made before hydration. */
  load(stored: unknown): void {
    const loaded = storedLibraryViews(stored);
    this.box.update('libraryViews', current => ({ ...loaded, ...current }));
  }

  /** Keep what the viewer chose for a library, for the active viewer; a choice equal to the
   * library's `defaults` (its first tab, its default sort and direction) clears the entry. */
  remember(libraryId: string, choice: LibraryViewChoice, defaults: LibraryViewChoice): void {
    const { serverId, viewerId } = this.box.get().auth;
    if (!serverId || !viewerId || !libraryId) return;
    const key = libraryViewKey(serverId, viewerId, libraryId);
    const next = libraryViewChoice(choice, defaults);
    this.box.update('libraryViews', current => {
      const held = current[key];
      if (!next) {
        if (!held) return current;
        const { [key]: _removed, ...rest } = current;
        return rest;
      }
      const same = held && held.view === next.view && held.sort === next.sort && held.direction === next.direction;
      return same ? current : { ...current, [key]: next };
    });
  }

  removeServer(serverId: string): void {
    if (!serverId) return;
    this.box.update('libraryViews', current => removeServerLibraryViews(current, serverId));
  }
}
