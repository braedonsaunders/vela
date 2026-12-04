import { decadeValues, facetPage, facetValue, yearValues } from '../library-facets';
import { siloFacetGroups, siloFacets, siloFacetValues, type SiloFilters } from './facets';
import type { CatalogueSearch, Credentials, Home, ServerDescription } from '..';
import type * as V from '../../wire';
import { VelaError } from '../errors';
import { queryString } from '../../query-string';
import { SiloClient, siloError } from './client';

export const segment = encodeURIComponent;
export function query(path: string, values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) params.set(key, String(value));
  return path + queryString(params);
}

interface NativePage<T> { items: T[]; page?: { has_more?: boolean; next_cursor?: string }; total?: number }
interface Images { poster_url?: string; backdrop_url?: string; logo_url?: string; thumb_url?: string }
interface NativeLibrary extends Images { id: string; name: string; type: string; sort_order?: number }
interface NativeCollection extends Images { id: string; title: string; item_count?: number; source?: string; library_id?: string }
interface PersonalCollection extends Images { id: string; name: string; description?: string; item_count?: number }
interface NativeSection {
  id: string; title: string; section_type: string; hidden?: boolean; removed?: boolean;
  items: NativeItem[]; collections?: NativeCollection[];
}
interface NativeCredit { id?: string; person_id?: string; name: string; character?: string; job?: string; photo_url?: string }
export interface NativeTrack { id?: string; index?: number; title?: string; language?: string; codec?: string; channels?: number; default?: boolean }
export interface NativeVersion {
  file_id: string; file_name: string; resolution?: string; duration?: number; file_size?: number;
  codec_video?: string; codec_audio?: string; container?: string; audio_tracks?: NativeTrack[]; subtitle_tracks?: NativeTrack[];
}
export interface NativeItem extends Images {
  content_id: string; play_content_id?: string; type: string; title: string; overview?: string; year?: number;
  release_date?: string; air_date?: string; first_air_date?: string; genres?: string[]; duration_seconds?: number;
  runtime?: number; content_rating?: string; series_id?: string; series_title?: string; season_number?: number; episode_number?: number;
  position_seconds?: number; progress_updated_at?: string;
  user_data?: { position_seconds?: number; played?: boolean; is_favorite?: boolean; in_watchlist?: boolean };
  user_state?: { played?: boolean; is_favorite?: boolean; in_watchlist?: boolean; not_interested?: boolean };
  versions?: NativeVersion[]; cast?: NativeCredit[]; crew?: NativeCredit[];
}

const kinds: Record<string, V.TitleKind | undefined> = { movie: 'movie', series: 'show', season: 'season', episode: 'episode' };
const mediaTypes: Record<string, string | undefined> = { movie: 'movie', show: 'series', episode: 'episode' };
const purposes: Record<string, V.RowPurpose | undefined> = {
  recently_added: 'recentlyAdded', recently_released: 'recentlyReleased', continue_watching: 'continue',
  next_up: 'nextUp', collection_posters: 'collection', watchlist: 'watchlist',
};
const sorts = { title: 'title', added: 'added_at', released: 'release_date', year: 'year', rating: 'rating', duration: 'runtime' } as const;
const librarySorts = Object.keys(sorts) as (keyof typeof sorts)[];
const offered = { available: true };

function page<T>(items: T[], nextCursor?: string): V.Page<T> {
  return { items, nextCursor, continuation: nextCursor ? 'more' : 'exhausted' };
}
function localPage<T>(items: T[], cursor?: string, limit = 100): V.Page<T> {
  const offset = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
  const end = offset + Math.max(1, limit);
  return page(items.slice(offset, end), end < items.length ? String(end) : undefined);
}
const seasonId = (series: string, number: number) => `season/${segment(series)}/${number}`;

export class SiloCatalogue {
  protected readonly client: SiloClient;
  constructor(base: string, protected readonly credentials: Credentials, rejected: () => void) {
    this.client = new SiloClient(base, credentials, rejected);
  }

  async describe(): Promise<ServerDescription> {
    const [identity, info, branding, providers, device] = await Promise.all([
      this.client.public<{ server_id: string }>('system/identity'),
      this.client.public<{ server_version: string }>('system/info'),
      this.client.public<{ server_name: string }>('theme/branding'),
      this.client.public<{ password_login: boolean }>('auth/providers'),
      this.client.public<{ state: string }>('auth/device/capability').catch(() => undefined),
    ]);
    return { protocolVersion: 0, defaultSkinId: 'cinematic', skins: [], server: { id: identity.server_id, name: branding.server_name || 'Silo', version: info.server_version },
      searchKinds: ['movie', 'show', 'episode'], searchLibraries: true,
      features: { passwordSignIn: { available: providers.password_login }, deviceGrant: { available: device?.state === 'available' },
        initialTrackSelection: offered, sessionTrackChanges: offered, versions: offered, removeFromContinue: offered,
        notInterested: { ...offered, thumbsUp: false } } };
  }

  protected artwork(id: string, kind: V.ArtworkRef['kind'], raw?: string): V.ArtworkRef[] {
    if (!raw) return [];
    try { return [{ id: `${id}:${kind}`, kind, tag: id, sizes: [{ width: 0, height: 0, url: this.client.media(raw) }] }]; }
    catch { return []; }
  }
  private images(id: string, image: Images) {
    return [...this.artwork(id, 'poster', image.poster_url), ...this.artwork(id, 'backdrop', image.backdrop_url),
      ...this.artwork(id, 'logo', image.logo_url), ...this.artwork(id, 'thumb', image.thumb_url)];
  }

  protected watch(item: NativeItem): V.WatchState {
    return { positionSeconds: item.position_seconds ?? item.user_data?.position_seconds ?? 0,
      played: item.user_state?.played ?? item.user_data?.played ?? false,
      favorite: item.user_state?.is_favorite ?? item.user_data?.is_favorite ?? false,
      watchlisted: item.user_state?.in_watchlist ?? item.user_data?.in_watchlist ?? false,
      notInterested: item.user_state?.not_interested, lastViewedAt: item.progress_updated_at };
  }

  private title(item: NativeItem): V.Title {
    return { id: item.content_id, kind: kinds[item.type]!, name: item.title, summary: item.overview ?? '',
      year: item.year, genres: item.genres ?? [], airDate: item.air_date ?? item.release_date ?? item.first_air_date,
      durationSeconds: item.duration_seconds ?? item.versions?.[0]?.duration ?? (item.runtime ? item.runtime * 60 : undefined),
      rating: item.content_rating, artwork: this.images(item.content_id, item), watch: this.watch(item),
      showId: item.series_id, showName: item.series_title, seasonNumber: item.season_number, episodeNumber: item.episode_number,
      seasonId: item.series_id && item.season_number !== undefined ? seasonId(item.series_id, item.season_number) : undefined };
  }

  private entries(items: NativeItem[]): V.RowEntry[] {
    return items.filter(item => item.content_id && kinds[item.type]).map(item => ({
      id: item.content_id, kind: 'title', receiptToken: '', title: this.title(item),
    }));
  }
  private collectionCard(item: NativeCollection, library?: string): V.RowEntry {
    const libraryId = item.library_id || library;
    const id = item.source === 'user' || !libraryId ? `user/${segment(item.id)}` : `library/${segment(libraryId)}/${segment(item.id)}`;
    return { id, targetId: id, kind: 'collection', name: item.title, artwork: this.images(id, item), itemCount: item.item_count, receiptToken: '' };
  }

  private sectionPath(library?: string) {
    return library ? `library/${segment(library)}/sections` : 'home/sections';
  }
  private section(section: NativeSection, library?: string, cursor?: string, limit?: number): V.Row {
    const id = library ? `library/${segment(library)}/${segment(section.id)}` : `home/${segment(section.id)}`;
    const items = section.collections?.length
      ? section.collections.map(item => this.collectionCard(item, library)) : this.entries(section.items ?? []);
    return { id, key: id, name: section.title, purpose: purposes[section.section_type] ?? 'recommendation',
      library, receiptToken: '', ...localPage(items, cursor, limit) };
  }
  private async sections(library?: string, limit?: number, signal?: AbortSignal): Promise<V.Row[]> {
    const answer = await this.client.request<{ sections: NativeSection[] }>(this.sectionPath(library), 'GET', undefined, signal);
    return answer.sections.filter(section => !section.hidden && !section.removed)
      .map(section => this.section(section, library, undefined, limit)).filter(row => row.items.length);
  }
  async home(_fresh?: boolean, signal?: AbortSignal): Promise<Home> {
    const [rows, capabilities, tokens] = await Promise.all([this.sections(undefined, undefined, signal), this.describe(), this.credentials.get()]);
    if (!tokens) throw siloError(401, 'sign_in_required', 'Sign in required');
    return { rows, capabilities, viewer: tokens.viewer, defaultSkinId: 'cinematic' };
  }
  async rows(request: V.RowsQuery): Promise<V.Page<V.Row>> {
    if (request.placement === 'detail') return page([]);
    return page(await this.sections(request.libraryId, request.limit));
  }
  async row(id: string, cursor?: string, limit?: number): Promise<V.Row> {
    const parts = id.split('/');
    const library = parts[0] === 'library' && parts.length === 3 ? decodeURIComponent(parts[1]!) : undefined;
    if (!(library || (parts[0] === 'home' && parts.length === 2))) throw siloError(404, 'row_not_found', 'Unknown row');
    const section = await this.client.request<NativeSection>(`${this.sectionPath(library)}/${parts.at(-1)}/items`);
    if (section.hidden || section.removed) throw siloError(404, 'row_not_found', 'Unknown row');
    return this.section(section, library, cursor, limit);
  }
  libraryRows(id: string): Promise<V.Row[]> { return this.sections(id); }
  async libraryGenres(id: string): Promise<{ id: string; label: string }[]> {
    const result = await this.filterData(id);
    return result.genres.map(genre => ({ id: genre, label: genre }));
  }

  private readonly filterMetadata = new Map<string, { expires: number; data: Promise<SiloFilters> }>();

  private async filterData(id: string, technical = false) {
    const viewer = (await this.credentials.get())?.viewer;
    const scope = [id, viewer?.id, viewer?.policyRevision];
    const key = JSON.stringify([...scope, technical]);
    const cached = this.filterMetadata.get(JSON.stringify([...scope, true])) ?? this.filterMetadata.get(key);
    if (cached && cached.expires > Date.now()) return cached.data;
    const data = this.client.request<SiloFilters>(query('catalog/filters', { library_id: id, type: 'video', skip_technical: technical ? undefined : 'true' }));
    this.filterMetadata.set(key, { expires: Date.now() + 60_000, data });
    void data.catch(() => { if (this.filterMetadata.get(key)?.data === data) this.filterMetadata.delete(key); });
    return data;
  }

  async libraryFacets(id: string, field: string, search = '', cursor?: string): Promise<V.Page<V.FacetValue>> {
    if (field === 'actor' || field === 'director') {
      if (!search.trim()) return facetPage([], search, cursor);
      // People search spans titles the viewer can access. The browse rule matches the selected
      // name and credit role only inside this library.
      const result = await this.client.request<NativePage<{ name: string }>>(query('catalog/people', {
        q: search.trim(), limit: 100,
      }));
      return facetPage([...new Set(result.items.map(person => person.name))].map(name => facetValue(name)), '', cursor);
    }
    if (field === 'year' || field === 'decade') {
      // Silo exposes year predicates but no distinct years in catalog/filters.
      const boundary = (sort: string) => this.client.request<NativePage<NativeItem>>(query('catalog', {
        library_id: id, type: 'video', sort, year_min: 1, year_max: 9999, limit: 1, skip_total: 'true',
      })).then(result => result.items[0]?.year);
      const [first, last] = await Promise.all([boundary('year'), boundary('-year')]);
      const years = yearValues(first, last);
      return facetPage(field === 'decade' ? decadeValues(years) : years, search, cursor);
    }
    const data = ['genre', 'content_rating', 'studio', 'country', 'resolution'].includes(field)
      ? await this.filterData(id, field === 'resolution') : { genres: [] };
    return facetPage(siloFacetValues(data, field), search, cursor);
  }

  private async visibleLibraries(): Promise<V.Library[]> {
    const { items } = await this.client.request<NativePage<NativeLibrary>>('user/libraries');
    return items.filter(item => ['movies', 'tv', 'shows', 'series', 'mixed'].includes(item.type)).map(item => ({
      id: item.id, name: item.name, kind: item.type === 'movies' ? 'movies' : item.type === 'mixed' ? 'mixed' : 'shows',
      artwork: this.images(item.id, item),
      tabs: [{ id: 'recommended', label: 'Recommended', kind: 'recommended' }, { id: 'library', label: 'Library', kind: 'library' },
        { id: 'collections', label: 'Collections', kind: 'collections' }],
      browse: { sorts: librarySorts.map(id => ({ id, directions: ['asc', 'desc'] })), defaultSort: 'title',
        defaultDirection: 'asc', filters: { facets: [], played: true, favorite: true } },
    }));
  }
  async libraries(request: V.LibrariesQuery): Promise<V.Page<V.Library>> {
    return localPage(await this.visibleLibraries(), request.cursor, request.limit);
  }
  async library(id: string, request: V.LibraryBrowseQuery): Promise<V.LibraryContents> {
    const library = (await this.visibleLibraries()).find(item => item.id === id);
    if (!library) throw siloError(404, 'library_not_found', 'Unknown library');
    const sort = librarySorts.find(key => key === request.sort) ?? 'title';
    const direction = request.direction ?? 'asc';
    const groups = siloFacetGroups(request);
    const [result, data] = await Promise.all([this.client.request<NativePage<NativeItem>>(query('catalog', {
      library_id: id, q: request.query || undefined, type: mediaTypes[request.kind ?? ''] ?? 'video',
      sort: (direction === 'desc' ? '-' : '') + sorts[sort], genre: request.genre,
      year_min: request.year, year_max: request.year, cursor: request.cursor, limit: request.limit,
      groups: groups.length ? JSON.stringify(groups) : undefined,
    })), this.filterData(id, true)]);
    library.browse.filters.facets = siloFacets(data);
    return { library, sort, direction, total: result.total, ...page(this.entries(result.items), result.page?.next_cursor) };
  }
  async libraryCollections(id: string, cursor?: string, _tab?: string, search?: string): Promise<V.Page<V.RowEntry>> {
    const [server, personal] = await Promise.all([
      this.client.request<{ collections: NativeCollection[] }>(`library/${segment(id)}/collections`),
      this.client.request<NativePage<PersonalCollection>>(`library/${segment(id)}/user-collections`)
        .catch(error => { if (error instanceof VelaError && error.status === 404) return { items: [] }; throw error; }),
    ]);
    const items = [...server.collections.map(item => this.collectionCard(item, id)),
      ...personal.items.map(item => this.collectionCard({ ...item, title: item.name, source: 'user' }))];
    return localPage(items.filter(item => !search || ('name' in item && item.name.toLowerCase().includes(search.toLowerCase()))), cursor);
  }
  async collection(id: string, cursor?: string, limit?: number): Promise<V.CollectionContents> {
    const [kind, first, second] = id.split('/');
    if (kind === 'library' && first && second) {
      const path = `library/${first}/collections`;
      const [listing, result] = await Promise.all([
        this.client.request<{ collections: NativeCollection[] }>(path),
        this.client.request<NativePage<NativeItem>>(query(`${path}/${second}/items`, { cursor, limit })),
      ]);
      const meta = listing.collections.find(card => card.id === decodeURIComponent(second));
      return { collection: { id, kind: 'collection', name: meta?.title ?? 'Collection', artwork: meta ? this.images(id, meta) : [] },
        ...page(this.entries(result.items), result.page?.next_cursor) };
    }
    if (kind !== 'user' || !first) throw siloError(404, 'collection_not_found', 'Unknown collection');
    const path = `collections/${first}`;
    const [meta, result] = await Promise.all([
      this.client.request<PersonalCollection>(path),
      this.client.request<NativePage<NativeItem>>(query('catalog', { source: 'user_collection', collection_id: decodeURIComponent(first), cursor, limit })),
    ]);
    return { collection: { id, kind: 'collection', name: meta.name, summary: meta.description, artwork: this.images(id, meta) },
      ...page(this.entries(result.items), result.page?.next_cursor) };
  }

  protected item(id: string): Promise<NativeItem> {
    return this.client.request(`catalog/items/${segment(id)}`);
  }
  private titleCredits(credits: NativeCredit[] = []) {
    return credits.map(person => ({ id: person.person_id ?? person.id, name: person.name, role: person.character ?? person.job,
      artwork: this.artwork(person.person_id ?? person.id ?? person.name, 'person', person.photo_url)[0] }));
  }

  async detail(id: string): Promise<V.TitleDetail> {
    const season = /^season\/([^/]+)\/(\d+)$/.exec(id);
    if (season) {
      const resource = `catalog/series/${season[1]}/seasons/${season[2]}`;
      const [item, episodes] = await Promise.all([
        this.client.request<NativeItem>(resource),
        this.children(id),
      ]);
      return { title: this.title({ ...item, content_id: id, type: 'season', series_id: decodeURIComponent(season[1]!) }),
        canPlay: false, episodes: episodes.items, extras: [], chapters: [], cast: [] };
    }
    const item = await this.item(id);
    if (!kinds[item.type]) throw siloError(404, 'title_not_found', 'Unsupported title kind');
    const seasons = item.type === 'series' ? (await this.children(id)).items : undefined;
    return { title: this.title(item), canPlay: Boolean(item.versions?.length) && item.type !== 'series',
      seasons, extras: [], chapters: [], cast: this.titleCredits(item.cast), crew: this.titleCredits(item.crew) };
  }
  async children(id: string, cursor?: string, limit?: number, _role?: string, signal?: AbortSignal): Promise<V.ChildrenPage> {
    const season = /^season\/([^/]+)\/(\d+)$/.exec(id);
    const path = season ? `catalog/series/${season[1]}/seasons/${season[2]}/episodes` : `catalog/series/${segment(id)}/seasons`;
    const response = await this.client.request<NativePage<NativeItem>>(query(path, { cursor, limit }), 'GET', undefined, signal);
    return page(response.items.map(item => this.title(season
      ? { ...item, type: 'episode', series_id: item.series_id ?? decodeURIComponent(season[1]!), season_number: item.season_number ?? Number(season[2]) }
      : { ...item, type: 'season', series_id: id, content_id: seasonId(id, item.season_number ?? 0) })), response.page?.next_cursor);
  }

  async search(request: CatalogueSearch, signal?: AbortSignal): Promise<V.SearchResponse> {
    const result = await this.client.request<NativePage<NativeItem>>(query('catalog', {
      q: request.query, library_id: request.library, type: mediaTypes[request.kind ?? ''] ?? 'video',
      cursor: request.cursor, limit: request.limit,
    }), 'GET', undefined, signal);
    return { query: request.query, generation: request.generation,
      ...page(result.items.filter(item => kinds[item.type]).map(item => this.title(item)), result.page?.next_cursor) };
  }

  async personDetails(id: string): Promise<V.PersonDetail> {
    const person = await this.client.request<{ id: string; name: string; photo_url?: string; bio?: string; birth_date?: string; death_date?: string }>(`catalog/people/${segment(id)}`);
    return { id: person.id, name: person.name, photo: this.artwork(id, 'person', person.photo_url)[0] ?? null,
      roles: [], knownFor: '', biography: person.bio, birthday: person.birth_date, deathDate: person.death_date };
  }
  async personTitles(id: string, libraryId?: string, cursor?: string): Promise<V.Page<V.RowEntry>> {
    const result = await this.client.request<NativePage<NativeItem>>(query('catalog', { source: 'person', person_id: id, library_id: libraryId, cursor, type: 'video' }));
    return page(this.entries(result.items), result.page?.next_cursor);
  }
}
