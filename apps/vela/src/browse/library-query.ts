// A library view's sort and filters as the library route's URL parameters, so a reload, a shared
// link and Back keep the view. A parameter that is absent, or not a value the protocol knows,
// leaves that part to the server's default. The document's sort and filter actions are applied
// here to give the next view.
import { watchStateFacet, libraryFilters, libraryKey, libraryTabs, viewerLibraryView, type Destination, type LibraryFilters, type LibraryModel, type LibraryQuery, type LibraryViewChoice, type Vela, type VelaState } from '@vela/core';

/** The route's search parameters, as expo-router hands them over. */
export type LibraryParams = {
  view?: string;
  facetTitle?: string;
  query?: string;
  facets?: string;
  savedFilters?: string;
  sort?: string;
  dir?: string;
  kind?: string;
  genre?: string;
  year?: string;
  played?: string;
  fav?: string;
  collectionId?: string;
  start?: string;
  availability?: string;
};

type LibraryStore = Pick<Vela, 'getState' | 'catalogue'>;

/** Whether a library keeps each viewer's tab and sort: Watch and Read libraries. */
export function keepsLibraryView(library: Destination | undefined): library is Destination {
  const experience = library?.experience ?? 'watch';
  return !!library && (experience === 'watch' || experience === 'read');
}

/** The tab a library keeps: not a declared Live tab, nor Genres on a server without tabs. */
export const keptView = (tabs: Destination['tabs'], view: string | undefined) => view && (libraryTabs(tabs)?.some(tab => tab.id === view && tab.kind !== 'live') ?? view !== 'genres') ? view : undefined;

/** The views a library keeps (its tabs, else a tabless server's views) and its opening: its first tab, default sort and direction. */
export function libraryOpening(store: LibraryStore, library: Destination): { views: string[]; defaults: LibraryViewChoice } {
  const views = libraryTabs(library.tabs)?.map(tab => tab.id) ?? (store.catalogue.libraryRecommendationsAvailable ? ['recommended', 'library', 'collections'] : ['library']);
  return { views: views.filter(view => keptView(library.tabs, view)), defaults: { view: views[0], sort: library.browse?.defaultSort, direction: library.browse?.defaultDirection } };
}

/** The parameters a fresh open of library `id` starts from for the active server and viewer: the
 * tab, sort, direction and filters they last picked in a Watch or Read library, each only while the library
 * still offers it (a sort with the saved direction, else its default), else left to the library's
 * opening. Presses, web links, read-ahead and a title's close all build its destination with these. */
export function libraryOpenParams(store: LibraryStore, id: string): Pick<LibraryParams, 'view' | 'sort' | 'dir' | 'savedFilters'> {
  const state = store.getState();
  const library = state.libraries.value?.find(item => item.id === id);
  const saved = viewerLibraryView(state, id);
  if (!saved || !keepsLibraryView(library)) return {};
  const view = saved.view && libraryOpening(store, library).views.includes(saved.view) ? saved.view : undefined;
  const direction = saved.direction ?? library.browse?.defaultDirection;
  const sort = direction && library.browse?.sorts.find(option => option.id === saved.sort && option.directions.includes(direction));
  return {
    ...(view ? { view } : {}),
    ...(sort ? { sort: sort.id, ...(saved.direction ? { dir: saved.direction } : {}) } : {}),
    ...(saved.filters ? { savedFilters: JSON.stringify(saved.filters) } : {}),
  };
}

/** What a Watch or Read library page hands its presses to: only the field the viewer changed (the
 * tab, sort and direction, or filters), applied to the saved choice as stored at that moment and kept
 * against the library's opening, which clears a field set to the opening's own. A tab the memory
 * does not keep (a Live tab or legacy Genres) changes nothing, unless it is the opening's. */
export function libraryRemember(store: LibraryStore & Pick<Vela, 'libraryViews'>, id: string, library: Destination | undefined): ((change: LibraryViewChoice) => void) | undefined {
  if (!keepsLibraryView(library)) return undefined;
  return change => {
    const { views, defaults } = libraryOpening(store, library);
    if (change.view !== undefined && change.view !== defaults.view && !views.includes(change.view)) return;
    store.libraryViews.remember(id, change, defaults);
  };
}

type Sort = NonNullable<LibraryQuery['sort']>;
type Direction = NonNullable<LibraryQuery['direction']>;
type Kind = NonNullable<LibraryQuery['kind']>;

const SORTS: Record<Sort, true> = {
  index: true,
  server: true,
  title: true,
  added: true,
  released: true,
  year: true,
  rating: true,
  duration: true,
  popularity: true,
  updated: true,
  lastViewed: true,
};
const KINDS: Record<Kind, true> = { movie: true, show: true, season: true, episode: true };

const isSort = (value: string | undefined): value is Sort => !!value && value in SORTS;
const isKind = (value: string | undefined): value is Kind => !!value && value in KINDS;
const isDirection = (value: string | undefined): value is Direction => value === 'asc' || value === 'desc';

function year(text: string | undefined): number | undefined {
  const value = Number(text);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

function played(text: string | undefined): boolean | undefined {
  if (text === 'true') return true;
  if (text === 'false') return false;
  return undefined;
}

function startOffset(text: string | undefined): number | undefined {
  if (!text || !/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function hasAnyFilter(query: Pick<LibraryQuery, 'query' | 'facets' | 'kind' | 'genre' | 'year' | 'played' | 'favorite' | 'collectionId' | 'tab'>): boolean {
  return !!(
    query.query
    || query.kind
    || query.genre
    || query.year !== undefined
    || query.played !== undefined
    || query.favorite
    || query.collectionId
    || query.tab
    || (query.facets && Object.keys(query.facets).length > 0)
  );
}

/** Whether a library view is eligible for first-character letter jumping: an unfiltered
 * title-ascending grid of a video movie or show section, or a plugin library view tab. */
export function jumpIndexEligible(
  model: Pick<LibraryModel, 'kind' | 'media' | 'sort' | 'direction' | 'tabs'> | undefined,
  query: LibraryQuery,
  options: { view: string; layout: string; facetTitle?: string },
): boolean {
  if (!model) return false;
  if ((options.view !== 'library' && options.view !== 'view') || options.layout !== 'grid' || options.facetTitle) return false;
  if ((model.media ?? 'video') !== 'video') return false;
  if (model.kind !== 'movies' && model.kind !== 'shows') return false;
  const sort = query.sort ?? model.sort;
  const direction = query.direction ?? model.direction;
  if (sort !== 'title' || direction !== 'asc') return false;
  // A view tab names the listing, not a filter. When the query names a tab, it must be one
  // this library declares for the view on show; the server still refuses a filtered tab.
  const tab = query.tab ? model.tabs?.find(candidate => candidate.id === query.tab) : undefined;
  if (query.tab && !tab) return false;
  if (options.view === 'view' && tab?.kind !== 'view') return false;
  if (options.view === 'library' && query.tab && tab?.kind !== 'library') return false;
  return !hasAnyFilter({ ...query, tab: undefined });
}

export function queryOf(params: LibraryParams): LibraryQuery {
  const query: LibraryQuery = {
    query: params.query || undefined,
    facets: parseFacets(params.facets),
    sort: isSort(params.sort) ? params.sort : undefined,
    direction: isDirection(params.dir) ? params.dir : undefined,
    kind: isKind(params.kind) ? params.kind : undefined,
    availability: params.availability === 'available' || params.availability === 'waiting' ? params.availability : undefined,
    genre: params.genre || undefined,
    year: year(params.year),
    played: played(params.played),
    favorite: params.fav === 'true' ? true : undefined,
    collectionId: params.collectionId || undefined,
  };
  const start = startOffset(params.start);
  const titleAsc = (!query.sort || query.sort === 'title') && (!query.direction || query.direction === 'asc');
  return start !== undefined && titleAsc && !hasAnyFilter(query) ? { ...query, start } : query;
}

/** A normal navigation link snapshots the saved filters into its own parameter. Explicit
 * browse links supply ordinary filter params and win as a whole, including collection links.
 * History keeps the snapshot even if the saved preference later changes. */
export function filtersToRestore(params: LibraryParams): LibraryFilters | undefined {
  if (!params.savedFilters || params.facetTitle || [params.kind, params.genre, params.year, params.played,
    params.fav, params.facets, params.collectionId, params.query, params.start].some(value => value !== undefined)) return undefined;
  try {
    const filters = libraryFilters(JSON.parse(params.savedFilters));
    return Object.keys(filters).length ? filters : undefined;
  } catch { return undefined; }
}

/** Restore the URL snapshot using only metadata already on hand. A browse answer can include
 * dynamic facets missing from the library listing. Missing metadata leaves the selection intact. */
export function libraryRouteQuery(state: Pick<VelaState, 'libraries' | 'library' | 'ownerFeatures'>, id: string, params: LibraryParams) {
  const query = queryOf(params);
  const saved = filtersToRestore(params);
  if (!saved) return { query, remembered: false };
  const model = Object.values(state.library).find(entry => entry.value?.id === id)?.value;
  const declared = state.libraries.value?.find(library => library.id === id)?.browse?.filters;
  const filters = model?.browseFilters ?? declared;
  const favoritesAllowed = state.ownerFeatures?.favoritesAllowed !== false;
  const available = libraryFilters({
    kind: saved.kind && (!filters || filters.kind?.includes(saved.kind)) ? saved.kind : undefined,
    genre: saved.genre && (!filters || (filters.genre && (!filters.genres || filters.genres.includes(saved.genre)))) ? saved.genre : undefined,
    year: filters && !filters.year ? undefined : saved.year,
    played: filters && !filters.played ? undefined : saved.played,
    // Some adapters learn Favorites and facets from the first browse response.
    favorite: favoritesAllowed && (model?.browseFilters ? filters?.favorite : declared?.favorite !== false) ? saved.favorite : undefined,
    facets: Object.fromEntries(Object.entries(saved.facets ?? {}).filter(([id]) =>
      (favoritesAllowed || watchStateFacet(id) !== 'favorite') &&
      (filters?.facets ? filters.facets.some(facet => facet.id === id) : !model?.browseFilters))),
  });
  return { query: { ...query, ...available }, remembered: Object.keys(available).length > 0 };
}

export function withoutLibraryFilters(query: LibraryQuery): LibraryQuery {
  const { kind, availability, genre, year, played, favorite, facets, ...unfiltered } = query;
  return unfiltered;
}

/** Only a rejected saved browse can fall back. Transport, auth and temporary failures keep Retry. */
export function rejectedSavedFilters(read: VelaState['library'][string] | undefined): boolean {
  return read?.load === 'failed' && !read.value && read.failure !== 'temporary' && (read.status === 400 || read.status === 422);
}

/** Every parameter, an absent part as undefined so setting them clears it from the URL. */
export function paramsOf(query: LibraryQuery): Record<Exclude<keyof LibraryParams, 'view' | 'facetTitle' | 'savedFilters'>, string | undefined> {
  return {
    query: query.query,
    facets: query.facets && Object.keys(query.facets).length ? JSON.stringify(query.facets) : undefined,
    sort: query.sort,
    dir: query.direction,
    kind: query.kind,
    genre: query.genre,
    year: query.year === undefined ? undefined : String(query.year),
    played: query.played === undefined ? undefined : String(query.played),
    fav: query.favorite ? 'true' : undefined,
    collectionId: query.collectionId,
    availability: query.availability,
    start: query.start !== undefined && Number.isSafeInteger(query.start) && query.start > 0 ? String(query.start) : undefined,
  };
}

/** A collection URL carries the label/count shown by its entry and the tab it returns to. */
export function collectionRoute(
  id: string,
  query: LibraryQuery,
  target: string,
  view: string,
  card?: { name: string; facts: string },
) {
  return {
    pathname: '/library/[id]' as const,
    params: {
      id,
      ...paramsOf(query),
      view,
      facetTitle: [card?.name ?? target, card?.facts].filter(Boolean).join(' · '),
    },
  };
}

export function collectionHref(
  id: string,
  query: LibraryQuery,
  target: string,
  view: string,
  card?: { name: string; facts: string },
): string {
  const route = collectionRoute(id, query, target, view, card);
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(route.params)) if (name !== 'id' && value) params.set(name, value);
  const suffix = params.toString();
  return `/library/${encodeURIComponent(id)}${suffix ? `?${suffix}` : ''}`;
}

/** `librarySort {opt.id}`: that sort, keeping the direction when the sort offers it. */
export function sortedBy(query: LibraryQuery, model: LibraryModel | undefined, id: string): LibraryQuery {
  if (!isSort(id)) return query;
  const option = model?.sorts.find(o => o.id === id);
  const kept = option && model && option.directions.includes(model.direction) ? model.direction : undefined;
  return { ...query, sort: id, direction: kept ?? option?.directions[0], start: undefined };
}

/** `librarySortFlip`: the sort in force, the other way round; with `asc` or `desc`, in that direction. */
export function flipped(query: LibraryQuery, model: LibraryModel | undefined, to = ''): LibraryQuery {
  if (!model) return query;
  const direction = to === 'asc' || to === 'desc' ? to : model.direction === 'asc' ? 'desc' : 'asc';
  return { ...query, sort: model.sort, direction, start: undefined };
}

/** `libraryFilter name|value`: kind, genre, year, played, favorite or start; an empty value clears it; `clear|facets` clears them all. */
export function filteredBy(query: LibraryQuery, arg: string): LibraryQuery {
  const [name = '', ...rest] = arg.split('|');
  const value = rest.join('|');
  switch (name) {
    case 'start':
      return { ...query, start: startOffset(value) };
    case 'query': return { ...query, query: value || undefined, start: undefined };
    case 'facets': return { ...query, facets: parseFacets(value), start: undefined };
    case 'availability':
      return { ...query, availability: value === 'available' || value === 'waiting' ? value : undefined, start: undefined };
    case 'kind':
      return { ...query, kind: isKind(value) ? value : undefined, start: undefined };
    case 'genre':
      return { ...query, genre: value || undefined, start: undefined };
    case 'year':
      return { ...query, year: year(value), start: undefined };
    case 'played':
      return { ...query, played: played(value), start: undefined };
    case 'favorite':
      return { ...query, favorite: value === 'true' ? true : undefined, start: undefined };
    // Every filter at once (the Filters panel's Clear all); the facets given are kept (an opened
    // facet collection's own). Search and sort stay.
    case 'clear':
      return { ...query, facets: parseFacets(value), kind: undefined, availability: undefined, genre: undefined, year: undefined, played: undefined, favorite: undefined, start: undefined };
    default:
      return query;
  }
}

/** The browse toolbar updates the route query. Searchable Smart Views use their own tab query. */
export function queryForLibraryTab(query: LibraryQuery, tab: NonNullable<LibraryModel['tabs']>[number] | undefined, tabQuery: string): LibraryQuery {
  if (!tab || query.collectionId) return query;
  return {
    ...query,
    tab: tab.id,
    sort: tab.sort ?? query.sort,
    direction: tab.direction ?? query.direction,
    query: tab.kind === 'view' ? (tab.search && tabQuery || undefined) : query.query,
    start: undefined,
  };
}

/** What a library view asks for, as core keys it, without a letter jump's window, with the search as
 * the adapters send it (spaces around it dropped) and no empty facet lists (nothing is sent for them).
 * Sort and direction count as asked for: choosing the one already in force names it, which is a new
 * request, and an answer's echo of them never enters. Another value is another answer. */
export function libraryAnswerQuery(id: string, query: LibraryQuery): string {
  const facets = Object.entries(query.facets ?? {}).filter(([, values]) => values?.length);
  return libraryKey(id, { ...query, query: query.query?.trim() || undefined, facets: facets.length ? Object.fromEntries(facets) : undefined, start: undefined });
}

/** A model read for another view, shown while this one is read, with this view's sort and
 * filters in force, so the controls answer at once. */
export function asQueried(model: LibraryModel, query: LibraryQuery): LibraryModel {
  return {
    ...model,
    query: query.query,
    facetFilters: query.facets,
    sort: query.sort ?? model.sort,
    direction: query.direction ?? model.direction,
    kindFilter: query.kind ?? '',
    availabilityFilter: query.availability ?? '',
    genreFilter: query.genre ?? '',
    playedFilter: query.played === undefined ? '' : String(query.played),
    favoriteFilter: query.favorite === true,
    yearFilter: query.year ?? 0,
  };
}

function parseFacets(text?: string): Record<string, string[]> | undefined {
  try {
    const value = JSON.parse(text ?? 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return Object.fromEntries(Object.entries(value).filter((pair): pair is [string, string[]] => Array.isArray(pair[1]) && pair[1].every(v => typeof v === 'string')));
  } catch { return undefined; }
}
