// The zoom, channel filter and named Guide each viewer last chose in the Live TV guide, stored on
// this device and scoped to `(serverId, viewerId)`, so the guide opens on them again. Only what
// differs from the defaults (3 hours, All channels, no named Guide) is kept, so choosing the
// defaults again clears the entry. Changes apply to the active server and viewer, and a removed
// server's entries are pruned. Follows store/library-views.ts.
import { libraryOrderKey, parseLibraryOrderKey } from '../library-order';
import type { Session } from './session';
import type { StateBox } from './state';
import type { VelaState } from './index';

export type GuideZoom = 0 | 1 | 2;
export type GuideScale = 'automatic' | 'wider' | 'closer';

const isGuideScale = (value: unknown): value is GuideScale =>
  value === 'automatic' || value === 'wider' || value === 'closer';

/** Older devices stored the scale as 4½, 3 or 2 hours. */
export function guideScaleOf(choice?: GuideViewChoice): GuideScale {
  if (isGuideScale(choice?.scale)) return choice.scale;
  return choice?.zoom === 0 ? 'wider' : choice?.zoom === 2 ? 'closer' : 'automatic';
}

/** A viewer's guide choice: zoom (0=4½h, 1=3h, 2=2h), a channel filter, and a named Guide's id. */
export interface GuideViewChoice {
  zoom?: GuideZoom;
  scale?: GuideScale;
  filter?: string;
  tab?: string;
}

/** The full guide view with defaults filled in. */
export interface GuideView {
  zoom: GuideZoom;
  filter: string;
  tab: string;
}

export const DEFAULT_GUIDE_VIEW: GuideView = { zoom: 1, filter: 'all', tab: '' };

export type GuideViewsState = Record<string, GuideViewChoice>;

export const initialGuideViews: GuideViewsState = {};

/** Collision-free key for one `(serverId, viewerId)`. Reuses the library-order key shape. */
export function guideViewKey(serverId: string, viewerId: string): string {
  return libraryOrderKey(serverId, viewerId);
}

function parseGuideViewKey(key: string): { serverId: string } | null {
  const parsed = parseLibraryOrderKey(key);
  return parsed ? { serverId: parsed.serverId } : null;
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** A persistable filter: `all` (default, never stored), `favourites`, `listed`, or `group:<name>`. */
function validFilter(value: unknown): string | undefined {
  const filter = text(value);
  if (!filter) return undefined;
  if (filter === 'favourites' || filter === 'listed') return filter;
  if (filter.startsWith('group:') && filter.length > 6) return filter;
  return undefined;
}

const zoomOf = (value: unknown): GuideZoom | undefined => value === 0 || value === 1 || value === 2 ? value : undefined;

const entry = (zoom: GuideZoom | undefined, filter: string | undefined, tab: string | undefined, scale?: GuideScale): GuideViewChoice | undefined =>
  zoom !== undefined || filter || tab || scale ? { ...(scale ? { scale } : {}), ...(zoom !== undefined ? { zoom } : {}), ...(filter ? { filter } : {}), ...(tab ? { tab } : {}) } : undefined;

/** Keep the parts of a choice that differ from the defaults. */
export function guideViewChoice(choice: GuideViewChoice, defaults: GuideView = DEFAULT_GUIDE_VIEW): GuideViewChoice | undefined {
  const zoom = zoomOf(choice.zoom);
  const filter = validFilter(choice.filter);
  return entry(
    zoom !== undefined && zoom !== defaults.zoom ? zoom : undefined,
    filter && filter !== defaults.filter ? filter : undefined,
    text(choice.tab) && choice.tab !== defaults.tab ? text(choice.tab) : undefined,
    // Automatic is the default; it is only kept to answer for an older saved zoom beside it.
    isGuideScale(choice.scale) && (choice.scale !== 'automatic' || zoom !== undefined) ? choice.scale : undefined,
  );
}

/** The full view for a stored (sparse) choice. */
export function guideViewOf(choice: GuideViewChoice | undefined, defaults: GuideView = DEFAULT_GUIDE_VIEW): GuideView {
  const kept = guideViewChoice(choice ?? {}, defaults);
  return {
    zoom: kept?.zoom ?? defaults.zoom,
    filter: kept?.filter ?? defaults.filter,
    tab: kept?.tab ?? defaults.tab,
  };
}

/** Drop every entry belonging to a removed server (and malformed keys). */
export function removeServerGuideViews(map: GuideViewsState, serverId: string): GuideViewsState {
  let changed = false;
  const next: GuideViewsState = {};
  for (const [key, value] of Object.entries(map)) {
    const parsed = parseGuideViewKey(key);
    if (!parsed || parsed.serverId === serverId) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : map;
}

/** Read persisted entries defensively: malformed keys and entries are dropped, defaults are not stored. */
export function storedGuideViews(value: unknown): GuideViewsState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: GuideViewsState = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!parseGuideViewKey(key) || !raw || typeof raw !== 'object') continue;
    const { zoom, filter, tab, scale } = object(raw);
    const kept = guideViewChoice({ zoom: zoomOf(zoom), filter: validFilter(filter), tab: text(tab), scale: isGuideScale(scale) ? scale : undefined });
    if (kept) result[key] = kept;
  }
  return result;
}

/** The active viewer's saved guide choice on the active server, if they have one. */
export function viewerGuideView(state: Pick<VelaState, 'auth' | 'guideViews'>): GuideViewChoice | undefined {
  const { serverId, viewerId } = state.auth;
  return serverId && viewerId ? state.guideViews[guideViewKey(serverId, viewerId)] : undefined;
}

export class GuideViews {
  constructor(
    private readonly box: StateBox<VelaState>,
    session: Session,
  ) {
    session.onForget(serverId => this.removeServer(serverId));
  }

  /** Hydrate stored entries once at launch, keeping any choice made before hydration. */
  load(stored: unknown): void {
    const loaded = storedGuideViews(stored);
    this.box.update('guideViews', current => ({ ...loaded, ...current }));
  }

  /** Keep the fields `change` names for the active viewer, leaving the others as held; a field
   * equal to the default is cleared, and an entry left with nothing is removed. */
  remember(change: GuideViewChoice): void {
    const { serverId, viewerId } = this.box.get().auth;
    if (!serverId || !viewerId) return;
    const key = guideViewKey(serverId, viewerId);
    const edited = guideViewChoice(change) ?? {};
    this.box.update('guideViews', current => {
      const held = current[key];
      const next = entry(
        'zoom' in change ? edited.zoom : held?.zoom,
        'filter' in change ? edited.filter : held?.filter,
        'tab' in change ? edited.tab : held?.tab,
        'scale' in change ? edited.scale : held?.scale,
      );
      if (!next) {
        if (!held) return current;
        const { [key]: _removed, ...rest } = current;
        return rest;
      }
      const same = held && held.zoom === next.zoom && held.scale === next.scale && held.filter === next.filter && held.tab === next.tab;
      return same ? current : { ...current, [key]: next };
    });
  }

  removeServer(serverId: string): void {
    if (!serverId) return;
    this.box.update('guideViews', current => removeServerGuideViews(current, serverId));
  }
}
