// The viewer's own order for their libraries in the navigation, and the ones they hid from it,
// remembered per viewer and per server. Libraries the viewer has not placed yet (new ones) follow
// in the server's order; a library the server no longer lists keeps its place, so a server that
// is briefly offline does not lose the viewer's choices. Pure: no store, no storage.

/** One viewer's choices on one server: library ids in their order, and the hidden ones. */
export interface LibraryOrder {
  order: string[];
  hidden: string[];
}

export type LibraryOrderMap = Record<string, LibraryOrder>;

/** A library in the viewer's order, and whether they hid it from the navigation. */
export interface OrderedLibrary<T> {
  library: T;
  hidden: boolean;
}

/** Every library the server lists, in the viewer's order, each with whether it is hidden. */
export function orderLibraries<T extends { id: string }>(libraries: readonly T[], preference: LibraryOrder | undefined): OrderedLibrary<T>[] {
  const place = new Map((preference?.order ?? []).map((id, index) => [id, index]));
  const hidden = new Set(preference?.hidden ?? []);
  const placed = libraries.filter(library => place.has(library.id)).sort((a, b) => place.get(a.id)! - place.get(b.id)!);
  const added = libraries.filter(library => !place.has(library.id));
  return [...placed, ...added].map(library => ({ library, hidden: hidden.has(library.id) }));
}

/** The libraries the navigation lists: in the viewer's order, without the hidden ones. Without
 * a preference this is the server's list itself. */
export function arrangeLibraries<T extends { id: string }>(libraries: T[], preference: LibraryOrder | undefined): T[] {
  if (!preference?.order.length && !preference?.hidden.length) return libraries;
  return orderLibraries(libraries, preference).filter(item => !item.hidden).map(item => item.library);
}

/** Row entries that are not titles (a card's kind for them; a title's media role may share a name). */
const ENTRY_KINDS = ['collection', 'playlist', 'directory', 'person', 'channel'];

/** The titles that are not in a library the viewer hid (Home's rows and heroes). While any library
 * is hidden, a title that names no library (none could be found, or not yet) is left out too, so a
 * hidden library's title never shows; entries that are not titles stay. The same list when none is
 * left out, and always when nothing is hidden. */
export function withoutHiddenLibraries<T extends { libraryId?: string; kind?: string; media?: unknown }>(titles: T[], hidden: readonly string[] | undefined): T[] {
  if (!hidden?.length) return titles;
  const kept = titles.filter(title => title.libraryId === undefined
    ? !title.media && title.kind !== undefined && ENTRY_KINDS.includes(title.kind)
    : !hidden.includes(title.libraryId));
  return kept.length === titles.length ? titles : kept;
}

/** Titles with the library a server named after it answered (a movie or series id: an episode by
 * its showId). A title that names a library keeps it. The same list when none changes. */
export function withNamedLibraries<T extends { id: string; showId?: string; libraryId?: string }>(titles: T[], named: ReadonlyMap<string, string>): T[] {
  let changed = false;
  const next = titles.map(title => {
    const libraryId = title.libraryId === undefined ? named.get(title.showId || title.id) : undefined;
    if (!libraryId) return title;
    changed = true;
    return { ...title, libraryId };
  });
  return changed ? next : titles;
}

/** How many heroes Home shows. */
export const HERO_SLOTS = 6;

/** The viewer's own rows, where they look a title up: these keep every title, also one the banner
 * shows. Only rows that suggest something leave out what the banner already features. */
export function keepsHeroTitles(purpose: string): boolean {
  return purpose === 'continue' || purpose === 'nextUp' || purpose === 'watchlist';
}

/** The heroes Home shows: the first HERO_SLOTS candidates, in rank order, that are not in a library
 * the viewer hid. The hero on show (`held`) that ranks below them now, still not hidden, takes the
 * last slot. The same list when none is left out. */
export function shownHeroCards<T extends { id?: string; libraryId?: string; kind?: string; media?: unknown }>(heroes: T[], hidden: readonly string[] | undefined, held?: string): T[] {
  const kept = withoutHiddenLibraries(heroes, hidden);
  if (!(kept?.length > HERO_SLOTS)) return kept;
  const shown = kept.slice(0, HERO_SLOTS);
  const hero = held === undefined || shown.some(item => item.id === held) ? undefined : kept.find(item => item.id === held);
  return hero ? [...shown.slice(0, HERO_SLOTS - 1), hero] : shown;
}

/** What tells a library apart from others with its name: its kind when the name is shared across
 * kinds, and also its one-based place among those with the same name and kind in the server's
 * order (so it stays when the viewer moves rows). */
export interface LibraryQualifier {
  kind: string;
  position?: number;
}

/** The qualifier of each library whose name another library in the server's list shares; a library
 * with a name of its own has none. */
export function libraryQualifiers(libraries: readonly { id: string; name: string; kind: string }[]): Map<string, LibraryQualifier> {
  const byName = new Map<string, { id: string; kind: string }[]>();
  for (const { id, name, kind } of libraries) byName.set(name, [...(byName.get(name) ?? []), { id, kind }]);
  const qualifiers = new Map<string, LibraryQualifier>();
  for (const shared of byName.values()) {
    if (shared.length < 2) continue;
    for (const { id, kind } of shared) {
      const same = shared.filter(other => other.kind === kind);
      qualifiers.set(id, same.length > 1 ? { kind, position: same.findIndex(other => other.id === id) + 1 } : { kind });
    }
  }
  return qualifiers;
}

/** Move a library one place up (-1) or down (1) past the next library the server lists now;
 * libraries it no longer lists keep their places. At either end nothing changes. */
export function moveLibrary(libraries: readonly { id: string }[], preference: LibraryOrder | undefined, id: string, step: -1 | 1, visibleOnly = false): LibraryOrder {
  const current = preference ?? { order: [], hidden: [] };
  const listed = new Set(libraries.filter(library => !visibleOnly || !current.hidden.includes(library.id)).map(library => library.id));
  if (!listed.has(id)) return current;
  const placed = new Set(current.order);
  const order = [...current.order, ...libraries.map(library => library.id).filter(item => !placed.has(item))];
  const from = order.indexOf(id);
  let to = from + step;
  while (to >= 0 && to < order.length && !listed.has(order[to]!)) to += step;
  if (to < 0 || to >= order.length) return current;
  [order[from], order[to]] = [order[to]!, order[from]!];
  return { order, hidden: current.hidden };
}

/** Hide a library from the navigation, or show it again. Each change places the libraries the
 * server lists now after the viewer's order, as a move does, so a library it lists later goes at
 * the end. */
export function setLibraryHidden(libraries: readonly { id: string }[], preference: LibraryOrder | undefined, id: string, hidden: boolean): LibraryOrder {
  const current = preference ?? { order: [], hidden: [] };
  if (current.hidden.includes(id) === hidden) return current;
  const placed = new Set(current.order);
  const order = [...current.order, ...libraries.map(library => library.id).filter(item => !placed.has(item))];
  return { order, hidden: hidden ? [...current.hidden, id] : current.hidden.filter(item => item !== id) };
}

/** Collision-free key for one `(serverId, viewerId)` pair. */
export function libraryOrderKey(serverId: string, viewerId: string): string {
  return JSON.stringify([serverId, viewerId]);
}

export function parseLibraryOrderKey(key: string): { serverId: string; viewerId: string } | null {
  try {
    const parsed = JSON.parse(key);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [serverId, viewerId] = parsed;
    if (typeof serverId !== 'string' || typeof viewerId !== 'string' || !serverId || !viewerId) return null;
    return { serverId, viewerId };
  } catch {
    return null;
  }
}

/** Drop every preference belonging to a removed server. */
export function removeServerLibraryOrders(map: LibraryOrderMap, serverId: string): LibraryOrderMap {
  let changed = false;
  const next: LibraryOrderMap = {};
  for (const [key, value] of Object.entries(map)) {
    const parsed = parseLibraryOrderKey(key);
    if (!parsed || parsed.serverId === serverId) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : map;
}

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))] : [];

/** Read persisted preferences defensively: malformed keys and entries are dropped. */
export function storedLibraryOrders(value: unknown): LibraryOrderMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: LibraryOrderMap = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!parseLibraryOrderKey(key) || !entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;
    const order = ids(raw.order), hidden = ids(raw.hidden);
    if (order.length || hidden.length) result[key] = { order, hidden };
  }
  return result;
}
