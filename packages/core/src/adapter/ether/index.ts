import { adaptiveVod } from '../../adaptive-vod';
import { timeoutSignal } from '../../protocol/timeout';
import { wait, withReadRetry } from '../../store/read-retry';
import { parseClientLaunch } from '../../client-launch';
import { queryString } from '../../query-string';
import { decadeValues, facetPage, yearValues, selectedYears, yearRange, yearRangeFacet } from '../library-facets';
import { etherCatalogueFacets, etherCatalogueFacetValues } from './facets';
import type * as V from '../../wire';
import type { SkinDocument } from '../../wire';
import type { EventHandler } from '../../protocol/sse';
import type { CatalogueSearch, CollectionOrder, Credentials, Home, ServerAdapter, ServerDescription, TransportCommand } from '../index';
import type {
  AiSearch,
  Appearance,
  AudioFallback,
  ClientDeclaration,
  DescriptiveSearch,
  DownloadResolution,
  MediaDownloads,
  OfflineProgress,
  ResolveDownloadOptions,
  DeviceGrantSignIn,
  DiscMenus,
  EventStream,
  LiveReminders,
  FallbackCommand,
  HistoryRecap,
  Interactions,
  LibraryDuplicates,
  LibraryJumpIndex,
  LibraryJumpKeys,
  LibraryLive,
  LiveRecordings,
  LiveTv,
  Multiview,
  PlaylistImports,
  TileReplan,
  PasswordSignIn,
  PathSwitching,
  PluginScreens,
  ProactiveFallback,
  ScreenDataRead,
  QuickConnectSignIn,
  SwitchCommand,
  TrackChanges,
  TrackCommand,
  TrailerPreviews,
  UnloadRequest,
  UnloadStop,
  Versions,
  ViewerCalendar,
  ViewerWatchlist,
  WebCodeSignIn,
} from '../capabilities';
import type { OfflineProgressEntry, TitleActions } from '../capabilities';
import type { SubtitleSearch } from '../media-actions';
import { VelaError } from '../errors';
import { EtherTransport } from './transport';
import { randomId } from '../../protocol/id';
import { readLineupPages, type ChannelPage, type LineupRevision } from '../../live/pages';
import { viewerActions } from '../../discovery/models';
import { localeContext, msg } from '../../i18n';
import { WATCHLIST_ID, watchlistWireQuery } from '../../watchlist';
import type { ScreenTarget } from '../../screens/keys';
import { streamSearch, type ScreenStreamQuery } from '../../screens/stream';
import { plexHomeSelection, plexTokens } from './plex';
import { etherSubtitleLanguages, etherSubtitleSearch, SUBTITLE_PREPARE_LIMIT_MS, subtitleRetryDelayMs } from './subtitles';
import { parseEtherJumpIndex } from './jump-index';
import type { LibraryJumpBucket } from '../../models';

const CACHED = { cacheable: true };
const bootstrapBody = (value: unknown) => Array.isArray((value as Partial<V.Bootstrap> | null)?.rows);
const jsonRecord = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
const BOOTSTRAP_CACHED = { cacheable: true, persistent: true, accepts: bootstrapBody };
/** Past every cache, ours and the platform's (RequestOptions.fresh). */
const FRESH = { fresh: true };
const PUBLIC = { auth: false };
const PUBLIC_CACHED = { auth: false, cacheable: true };

/** How long a title page waits for the first person-page probe before it is drawn without credit links. */
const PERSON_PROBE_WAIT_MS = 1500;

type Successor = Pick<V.Title, 'id' | 'name'> & { kind: 'movie' | 'episode' } & Partial<V.Title>;

// A minimal successor may omit presentation fields. Only an actual JSON null ends the order.
function playableSuccessor(value: unknown): Successor | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const title = value as Partial<V.Title>;
  if ((title.kind !== 'movie' && title.kind !== 'episode') ||
    typeof title.id !== 'string' || !title.id.trim() || typeof title.name !== 'string' || !title.name.trim() ||
    (title.summary !== undefined && typeof title.summary !== 'string') ||
    (title.artwork !== undefined && (!Array.isArray(title.artwork) || title.artwork.some(art =>
      !art || !Array.isArray(art.sizes) || art.sizes.some(size => !size || typeof size.url !== 'string')))) ||
    (title.genres !== undefined && (!Array.isArray(title.genres) || title.genres.some(genre => typeof genre !== 'string'))) ||
    (title.watch !== undefined && (!title.watch || typeof title.watch.played !== 'boolean' ||
      !Number.isFinite(title.watch.positionSeconds) || title.watch.positionSeconds < 0))) return undefined;
  return { ...title, id: title.id, kind: title.kind, name: title.name };
}

/** Ether speaks the v0 protocol natively, so it offers every capability Vela knows. */
const DESCRIBE_REUSE_MS = 5000;

/** Preserve known statuses and ignore values introduced by a newer server. */
function parseChannelPage<T extends V.Page<V.Channel>>(page: T): T {
  let items: V.Channel[] | undefined;
  for (const [index, channel] of page.items.entries()) {
    if (channel.failing === undefined || channel.failing === 'recently' || channel.failing === 'for_a_day') continue;
    const { failing: _unknown, ...known } = channel;
    (items ??= page.items.slice())[index] = known;
  }
  return items ? { ...page, items } : page;
}

export class EtherAdapter implements ServerAdapter, DiscMenus, PasswordSignIn, WebCodeSignIn, DeviceGrantSignIn,
  QuickConnectSignIn, ClientDeclaration, DescriptiveSearch, AiSearch, TrailerPreviews, Interactions,
  AudioFallback, TrackChanges, PathSwitching, ProactiveFallback, LiveTv, LibraryLive, LibraryJumpIndex, LibraryJumpKeys, EventStream, LiveReminders, Appearance, Versions,
  Multiview, TileReplan, LiveRecordings, SubtitleSearch, ViewerCalendar, ViewerWatchlist, PluginScreens, HistoryRecap, PlaylistImports, LibraryDuplicates, UnloadStop, MediaDownloads, OfflineProgress {
  sendDiagnostics(report: V.DiagnosticReport): Promise<V.DiagnosticReceipt> {
    return this.http.request('POST', '/diagnostics', report);
  }

  private readonly http: EtherTransport;
  private guideWindowLimits: V.ServerCapabilities['liveGuideWindow'];
  private lineupBatchLimit: number | undefined;
  private hasViewerLiveCapabilities = false;
  private readonly credentials: Credentials;
  readonly independentHomeBootstrap = true;
  readonly publicDescription = true;
  readonly independentCrossServerSearch = true;
  readonly needsHomeChannelProbe = true;
  readonly libraryJumpKeys = true;
  supportsPersonFilmography = false;
  supportsLibraryRecommendations = false;
  private personSupport: 'unknown' | 'yes' | 'no' = 'unknown';
  private librarySupport: 'unknown' | 'yes' | 'no' = 'unknown';
  private readonly catalogueFacets = new Map<string, Promise<boolean>>();
  private readonly declaredLibraries = new Map<string, V.Library>();
  private readonly missingPeople = new Set<string>();
  private personProbe: Promise<void> | undefined;

  resetOptionalCapabilities(): void {
    this.guideWindowLimits = undefined;
    this.lineupBatchLimit = undefined;
    this.hasViewerLiveCapabilities = false;
    this.personSupport = this.librarySupport = 'unknown';
    this.personProbe = undefined;
    this.missingPeople.clear();
    this.declaredLibraries.clear();
    this.catalogueFacets.clear();
    this.supportsPersonFilmography = this.supportsLibraryRecommendations = false;
  }

  /** Probe with a visible library: a 404 here identifies an older collections route. */
  async probeLibraryViews(id: string): Promise<void> {
    if (this.declaredLibraries.get(id)?.tabs) { this.librarySupport = 'yes'; this.supportsLibraryRecommendations = true; return; }
    if (this.librarySupport !== 'unknown') return;
    try {
      await this.http.request('GET', `/libraries/${segment(id)}/collections?limit=1`);
      await this.http.request('GET', `/rows${query({ placement: 'library', libraryId: id, limit: 1 })}`);
      this.librarySupport = 'yes'; this.supportsLibraryRecommendations = true;
    } catch (error) {
      if (error instanceof VelaError && (error.status === 404 || error.status === 405)) { this.librarySupport = 'no'; return; }
      throw error;
    }
  }

  async personDetails(id: string): Promise<V.PersonDetail> {
    return this.http.request<V.PersonDetail>('GET', `/people/${segment(id)}`);
  }
  async personTitles(id: string, libraryId?: string, cursor?: string): Promise<V.Page<V.RowEntry>> {
    return this.http.request<V.Page<V.RowEntry>>('GET', `/people/${segment(id)}/titles${query({ libraryId, cursor })}`, undefined, CACHED);
  }
  /** Every shelf of a library, page by page. A cursor the server has expired mid-read restarts
   * the read once from the first page, uncached, so no shelf is skipped or repeated. */
  async libraryRows(id: string, kind: V.Library['kind'], fresh = false, tab?: string): Promise<(V.Row | V.SurfaceRow)[]> {
    try { return await this.readLibraryRows(id, kind, fresh, tab); }
    catch (error) {
      if (!(error instanceof VelaError && error.status === 409 && error.detail.code === 'cursor_expired')) throw error;
      return this.readLibraryRows(id, kind, true, tab);
    }
  }
  /** `tab` names a recommended tab's own shelves (features.pluginLevels.tabRows); the caller sends it only then. */
  private async readLibraryRows(id: string, _kind: V.Library['kind'], fresh: boolean, tab?: string): Promise<(V.Row | V.SurfaceRow)[]> {
    const tabs = this.declaredLibraries.get(id)?.tabs;
    if (tabs && !tabs.some(tab => tab.kind === 'recommended')) return [];
    const result: (V.Row | V.SurfaceRow)[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let n = 0; n < 100; n++) {
      const page = this.declaredLibraries.get(id)?.tabs
        ? await this.http.request<V.Page<V.Row | V.SurfaceRow>>('GET', `/libraries/${segment(id)}/rows${query({ tab, cursor, limit: 100 })}`, undefined, { ...(fresh ? FRESH : CACHED), headers: this.screenHeaders })
        : await this.rows({ placement: 'library', libraryId: id, cursor, limit: 100 }, fresh);
      result.push(...page.items);
      if (page.continuation !== 'more') return result;
      if (!page.nextCursor || seen.has(page.nextCursor)) throw new Error('Invalid library row continuation');
      cursor = page.nextCursor;
      seen.add(cursor);
    }
    throw new Error('Library rows exceed page limit');
  }
  async libraryCollections(id: string, cursor?: string, tab?: string, search?: string): Promise<V.Page<V.RowEntry>> {
    const tabs = this.declaredLibraries.get(id)?.tabs;
    if (tabs && !tabs.some(candidate => (candidate.kind === 'collections' || candidate.kind === 'people') && (!tab || candidate.id === tab))) return { items: [], continuation: 'exhausted' };
    const response = await this.http.request<V.Page<V.LibraryCollectionEntry | V.LibraryFacetCollection | V.LibraryPersonEntry>>('GET', `/libraries/${segment(id)}/collections${query({ cursor, tab, query: search || undefined, limit: 100 })}`, undefined, CACHED);
    return { ...response, items: response.items.map(item => {
      if ('kind' in item && item.kind === 'person') return { ...item, receiptToken: '' };
      const collection = 'collection' in item ? item.collection : item;
      return { id: item.id, receiptToken: 'receiptToken' in item ? item.receiptToken : '', kind: 'collection' as const, targetId: collection.id, name: collection.name, artwork: collection.artwork, itemCount: collection.itemCount };
    }) };
  }
  async libraryGenres(id: string): Promise<{ id: string; label: string }[]> {
    const library = await this.findLibrary(id);
    return (library?.browse.filters.genres ?? []).map(name => ({ id: name, label: name }));
  }

  /** A–Z buckets for the unfiltered title-ascending listing, only from a server that advertises
   * features.libraryJump; each bucket's key starts the listing there (`from`). */
  async libraryJumpIndex(id: string, browse?: Pick<V.LibraryBrowseQuery, 'tab' | 'sort' | 'direction'>): Promise<LibraryJumpBucket[]> {
    const sort = browse?.sort ?? 'title';
    const direction = browse?.direction ?? 'asc';
    if (sort !== 'title' || direction !== 'asc' || browse?.tab) return [];
    if (!(await this.describe()).features?.libraryJump?.available) return [];
    return parseEtherJumpIndex(await this.http.request<V.LibraryJumpContents>('GET', `/libraries/${segment(id)}/jump${query({ sort, direction })}`, undefined, CACHED));
  }

  async libraryLevels(id: string): Promise<V.LibraryLevel[]> {
    const library = this.declaredLibraries.get(id) ?? await this.findLibrary(id);
    return library?.levels ?? [];
  }

  private async findLibrary(id: string): Promise<V.Library | undefined> {
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (let n = 0; n < 100; n++) {
      const page = await this.libraries({ cursor, limit: 100 });
      const library = page.items.find(item => item.id === id);
      if (library) return library;
      if (page.continuation !== 'more') break;
      if (!page.nextCursor || seen.has(page.nextCursor)) throw new Error('Invalid library continuation');
      cursor = page.nextCursor; seen.add(cursor);
    }
    return undefined;
  }

  /** `rendererVersion`: the renderer advertised on bootstrap, library pages and screen calls. */
  constructor(private readonly origin: string, credentials: Credentials, capabilityContext: string, onSessionRejected?: () => void, private readonly rendererVersion?: number,
    /** The Studio live preview token while previewing (sent as X-Vela-Screen-Preview: drafts instead of published documents). */
    private readonly screenPreview: () => string | undefined = () => undefined) {
    this.credentials = credentials;
    this.http = new EtherTransport(origin, credentials, capabilityContext, onSessionRejected);
  }

  /** The renderer (Ether lists screens only to a client that says it) and the display language
   * (Ether localises documents and data to its first tag). */
  private get screenHeaders(): Record<string, string> {
    if (!this.rendererVersion) return {};
    const language = localeContext().locale;
    const preview = this.screenPreview();
    return { ...this.rendererHeader, ...(language ? { 'X-Vela-Language': language } : {}), ...(preview ? { 'X-Vela-Screen-Preview': preview } : {}) };
  }

  private get rendererHeader(): Record<string, string> {
    return this.rendererVersion ? { 'X-Vela-Screen-Renderer': String(this.rendererVersion) } : {};
  }

  setCapabilityContext(context: string): void {
    this.http.setCapabilityContext(context);
  }

  // Session

  /** Validate a stored session by rotating it before the auth resource presents it (one attempt; the caller paces retries). */
  async validateSession(): Promise<V.Tokens | null> {
    const tokens = await this.credentials.get();
    return tokens ? this.http.refresh(tokens, true) : null;
  }

  /** A revocation the server refuses as expired is retried once with freshly rotated tokens. */
  async revokeSession(request: V.RevokeRequest): Promise<V.Ack> {
    const before = await this.credentials.get();
    const revoke = (body: V.RevokeRequest) =>
      this.http.request<V.Ack>('POST', '/auth/revoke', body, { retryAuth: false });
    try {
      return await revoke(request);
    } catch (error) {
      if (!(error instanceof VelaError) || error.status !== 401 || !before) throw error;
      const rotated = await this.http.refresh(before);
      return revoke({ refreshToken: rotated.refreshToken, idempotencyKey: this.credentials.refreshKey() });
    }
  }

  signInWithPassword(request: V.SignInRequest) {
    return this.http.request<V.Tokens>('POST', '/auth/sign-in', request, PUBLIC);
  }

  issueWebCode(request: V.WebCodeIssueRequest) {
    return this.http.request<V.WebCodeIssueResponse>('POST', '/auth/web-code', request);
  }

  redeemWebCode(request: V.WebCodeRedeemRequest) {
    return this.http.request<V.Tokens>('POST', '/auth/web-code/redeem', request, PUBLIC);
  }

  startDeviceGrant(request: V.DeviceGrantRequest) {
    return this.http.request<V.DeviceGrant>('POST', '/auth/device', request, PUBLIC);
  }

  pollDeviceGrant(request: V.DevicePollRequest) {
    return this.http.request<V.GrantPoll>('POST', '/auth/device/poll', request, PUBLIC);
  }

  startQuickConnect(request: V.DeviceGrantRequest) {
    return this.http.request<V.QuickConnect>('POST', '/auth/quick-connect', request, PUBLIC);
  }

  pollQuickConnect(request: V.QuickPollRequest) {
    return this.http.request<V.GrantPoll>('POST', '/auth/quick-connect/poll', request, PUBLIC);
  }

  async groupProfiles(): Promise<V.ProfileChoices | undefined> {
    if ((await this.viewerCapabilities()).features.profileSwitching?.available !== true) return;
    return this.http.request('GET', '/profiles', undefined, FRESH);
  }

  switchGroupProfile(profileId: string, pin: string | undefined, key: string,
    current: () => boolean, save: (tokens: V.Tokens) => void): Promise<void> {
    return this.http.replaceSession(async () => {
      const boundTokens = await this.credentials.get();
      if (!boundTokens || !current()) throw new Error('The active viewer changed.');
      const request = () => this.http.request<V.Tokens>('POST', '/profiles/switch', { profileId, pin },
        { boundTokens, retryAuth: false, headers: { 'Idempotency-Key': key } });
      let tokens: V.Tokens;
      try {
        tokens = await request();
      } catch (error) {
        // A lost response can be replayed with the original bearer, body and key.
        if (error instanceof VelaError && error.status < 500) throw error;
        tokens = await request();
      }
      if (tokens.viewer.id !== profileId) throw new Error('The server returned a different viewer.');
      save(tokens);
    });
  }

  private plexEnrollment?: { selectionToken: string; tokens: V.Tokens };

  async startPlexProfileSwitch(request: V.PlexHomeChallengeRequest): Promise<V.PlexHomeSelection> {
    const boundTokens = await this.credentials.get();
    if (!boundTokens) throw new Error('Sign in required');
    const answer = await this.http.request<V.PlexAccountSignIn>('POST', '/auth/plex/profiles/challenge', request, { retryAuth: false, boundTokens });
    const selection = plexHomeSelection(this.origin, answer, 1);
    this.plexEnrollment = { selectionToken: selection.selectionToken, tokens: boundTokens };
    return selection;
  }

  async enrollPlexProfile(request: V.PlexHomeSignInRequest): Promise<V.Tokens> {
    const challenge = this.plexEnrollment;
    if (!challenge || challenge.selectionToken !== request.selectionToken) throw new Error('Start a new profile selection.');
    const answer = await this.http.request<V.PlexAccountSignIn>('POST', '/auth/plex/profile/enroll',
      request, { retryAuth: false, boundTokens: challenge.tokens });
    if (this.plexEnrollment === challenge) this.plexEnrollment = undefined;
    return plexTokens(answer);
  }

  /** Completion revokes the bearer used to create the challenge; save its replacement atomically. */
  completePlexProfileSwitch(request: V.PlexHomeSignInRequest, save = (tokens: V.Tokens) => this.credentials.set(tokens)): Promise<V.Tokens> {
    return this.http.replaceSession(async () => {
      const answer = await this.http.request<V.PlexAccountSignIn>('POST', '/auth/plex/profile', request, { auth: false });
      const tokens = plexTokens(answer);
      await save(tokens);
      return tokens;
    });
  }

  // The server and its look

  private watchOrderAvailable?: boolean;

  private applyLiveCapabilities(capabilities: V.ServerCapabilities, viewer = true) {
    // Server descriptions are public. They can omit the signed-in viewer's
    // guide endpoints, and may arrive during a lineup read.
    if (!viewer && this.hasViewerLiveCapabilities) return;
    this.hasViewerLiveCapabilities = viewer;
    this.guideWindowLimits = capabilities.liveGuideWindow;
    const batch = capabilities.features?.liveLineupBatch;
    this.lineupBatchLimit = batch?.available === true && Number.isInteger(batch.maxLimit) && batch.maxLimit > 100
      ? Math.min(batch.maxLimit, 2048) : undefined;
  }

  /** Concurrent and back-to-back reads (sign-in, the server list and the catalogue all ask while a
   * page loads) share one request; a read a few seconds later asks the server again. */
  private description?: { at: number; answer: Promise<V.ServerCapabilities> };
  async describe(revalidate = false): Promise<ServerDescription> {
    const now = Date.now();
    // Explicit reads bypass the short reuse window and still revalidate the transport's ETag.
    if (revalidate || !this.description || now - this.description.at > DESCRIBE_REUSE_MS) {
      const answer = this.http.request<V.ServerCapabilities>('GET', '/capabilities', undefined, PUBLIC_CACHED);
      const entry = { at: now, answer };
      this.description = entry;
      answer.catch(() => { if (this.description === entry) this.description = undefined; });
    }
    const answer = await this.description.answer;
    this.watchOrderAvailable = answer.features?.watchOrderNextUp?.available === true;
    this.applyLiveCapabilities(answer, false);
    return answer;
  }

  async viewerLiveFeatures(): Promise<V.ServerCapabilities['features']> {
    return (await this.viewerCapabilities()).features;
  }

  async viewerCapabilities(): Promise<V.ServerCapabilities> {
    const answer = await this.http.request<V.ServerCapabilities>('GET', '/capabilities', undefined, CACHED);
    this.watchOrderAvailable = answer.features?.watchOrderNextUp?.available === true;
    this.applyLiveCapabilities(answer);
    return answer;
  }

  async declareClient(request: V.NegotiateRequest): Promise<void> {
    const answer = await this.http.request<V.NegotiateResponse>('POST', '/negotiate', request);
    if (answer.capabilities) this.applyLiveCapabilities(answer.capabilities);
  }

  async appearance(signal?: AbortSignal) {
    return this.http.request<V.Appearance>('GET', '/appearance', undefined, { cacheable: true, auth: !!(await this.credentials.get()), signal });
  }

  async skinDocument(path: string) {
    return this.http.request<SkinDocument>('GET', path, undefined, {
      cacheable: true, auth: !!(await this.credentials.get()),
      accepts: value => {
        const doc = value as Partial<SkinDocument> | null;
        return doc?.schema === 1 && typeof doc.id === 'string' && typeof doc.name === 'string' &&
          Number.isInteger(doc.renderer) && Array.isArray(doc.swatches);
      },
    });
  }

  async titleActions(id: string, opening = false): Promise<TitleActions> {
    const [detail, capabilities] = await Promise.all([this.detail(id, !opening), this.describe()]);
    const feedback = capabilities.features.notInterested;
    const actions = viewerActions(detail.title);
    const allows = (action: V.TitleViewerAction) => !actions || actions.includes(action);
    const series = detail.title.kind === 'show' || detail.title.kind === 'season';
    const hasEpisodeProgress = series && [...detail.episodes ?? [], ...detail.seasons ?? [], detail.nextUp]
      .some(item => item?.watch?.played || (item?.watch?.positionSeconds ?? 0) > 0);
    return {
      hasEpisodeProgress,
      watched: allows('watched'), favorite: allows('favorite'), watchlist: allows('watchlist'),
      removeFromContinue: allows('resume') && capabilities.features.removeFromContinue?.available === true,
      notInterested: allows('rating') && feedback?.available === true,
      thumbsUp: allows('rating') && feedback?.available === true && feedback.thumbsUp === true,
      watch: detail.title.watch ?? { positionSeconds: 0, played: false, favorite: false, watchlisted: false },
      versions: [],
    };
  }

  setTitleWatch(id: string, request: V.WatchRequest): Promise<V.WatchResponse> {
    return this.http.request<V.WatchResponse>('POST', `/titles/${segment(id)}/watch`, request);
  }

  /** Ether's download grant URL is a capability link: no credential headers. */
  readonly downloadCredentials = 'none' as const;

  async downloadsAvailable(): Promise<boolean> {
    const capabilities = await this.http.request<V.ServerCapabilities>('GET', '/capabilities', undefined, CACHED);
    return capabilities.features.downloads?.enabled === true;
  }

  async downloadOptions(id: string, versionId: string | undefined, client: V.ClientCapabilities): Promise<V.DownloadOptions | null> {
    const { features } = await this.http.request<V.ServerCapabilities>('GET', '/capabilities', undefined, CACHED);
    if (!features.downloads?.enabled || features.downloads.transcoded?.available !== true) return null;
    await this.declareClient({ client, idempotencyKey: randomId() });
    const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
    return this.http.request('GET', `/titles/${segment(id)}/download/options${query}`, undefined, { fresh: true });
  }

  private async prepareDownload(id: string, options: ResolveDownloadOptions & { prepare: NonNullable<ResolveDownloadOptions['prepare']> }) {
    const { signal, qualityId, onProgress } = options.prepare;
    const tokens = await this.credentials.get();
    if (!tokens) throw new Error('Sign in required');
    const request = { versionId: options.versionId, qualityId };
    const headers = { 'Idempotency-Key': options.idempotencyKey ?? randomId() };
    signal.throwIfAborted();
    // Learn the job ID even if Cancel is pressed while the server accepts the request.
    let job = await withReadRetry(() => this.http.request<V.PreparedDownload>(
      'POST', `/titles/${segment(id)}/download/prepare`, request, { headers, boundTokens: tokens },
    ));
    if (!job?.id) throw new Error('The server did not return a download job');
    const path = `/downloads/${segment(job.id)}`;
    options.prepare.onCreated(async () => {
      if (job.state === 'failed' || job.state === 'cancelled') return;
      await this.http.request('DELETE', path, {}, { boundTokens: tokens, retryAuth: false });
    });
    while (['queued', 'preparing', 'encoding', 'finalizing'].includes(job.state)) {
      const percent = job.progress === null || !Number.isFinite(job.progress) ? null
        : Math.floor(100 * Math.max(0, Math.min(1, job.progress)));
      onProgress(percent);
      await wait(1000 * Math.max(1, Math.min(30, job.pollAfterSeconds || 3)), signal);
      job = await withReadRetry(() =>
        this.http.request<V.PreparedDownload>('GET', path, undefined, { fresh: true, signal }), { signal });
    }
    signal.throwIfAborted();
    if (job.state !== 'ready') throw new Error(job.error?.message || 'The server could not prepare this download');
    return job.id;
  }

  async resolveDownload(id: string, options?: ResolveDownloadOptions): Promise<DownloadResolution> {
    const { title } = await this.detail(id);
    const preparedJobId = options?.prepare
      ? await this.prepareDownload(id, { ...options, prepare: options.prepare })
      : options?.preparedJobId;
    const request: V.DownloadRequest = {
      idempotencyKey: options?.idempotencyKey ?? randomId(),
      ...(options?.versionId ? { versionId: options.versionId } : {}),
      ...(options?.client ? { client: withRecapPreviewMarkers(options.client) } : {}),
    };
    const answer = await (preparedJobId
      ? this.http.request<Partial<V.DownloadGrant> & { filename?: string }>('POST', `/downloads/${segment(preparedJobId)}/grant`, {}, { signal: options?.prepare?.signal })
      : this.http.request<Partial<V.DownloadGrant> & { filename?: string }>('POST', `/titles/${segment(id)}/download`, request))
      .catch(error => { throw downloadRefusal(error); });
    if (!answer || typeof answer.url !== 'string' || typeof answer.mimeType !== 'string') {
      throw new Error('The server answered the download request with an incomplete grant');
    }
    // A minimal grant (some Ether builds send no track lists or container) still downloads the
    // original: the player reads its embedded tracks, and the container comes from the file name.
    const extension = /\.([a-z0-9]{1,8})$/i.exec(answer.filename ?? '')?.[1]?.toLowerCase();
    const { filename: _filename, ...rest } = answer;
    const grant: V.DownloadGrant = {
      ...rest,
      url: answer.url,
      mimeType: answer.mimeType,
      container: typeof answer.container === 'string' && answer.container ? answer.container : extension ?? containerOf(answer.mimeType),
      etag: answer.etag as string,
      expiresAt: answer.expiresAt as string,
      audioTracks: Array.isArray(answer.audioTracks) ? answer.audioTracks : [],
      subtitleTracks: Array.isArray(answer.subtitleTracks) ? answer.subtitleTracks : [],
      chapters: Array.isArray(answer.chapters) ? answer.chapters : [],
    };
    const origin = new URL(this.origin).origin;
    const url = new URL(grant.url, origin);
    if (url.origin !== origin || url.username || url.password || !/^\/vela\/v0\/download\/[^/]+$/.test(url.pathname)) {
      throw new Error('Invalid download URL');
    }
    if (typeof grant.etag !== 'string' || !grant.etag.trim() || !Number.isFinite(Date.parse(grant.expiresAt))) {
      throw new Error('The download grant has no valid file identity or expiration');
    }
    const localAsset = (path: string): string | undefined => {
      const asset = new URL(path, origin);
      return asset.origin === origin && !asset.username && !asset.password ? asset.href : undefined;
    };
    const sidecars = grant.subtitleTracks.flatMap(track => {
      if (track.delivery?.kind !== 'external') return [];
      const { format } = track.delivery;
      if ((format !== 'webvtt' && format !== 'ass') || (options?.subtitleFormats && !options.subtitleFormats.includes(format))) return [];
      const url = localAsset(track.delivery.url);
      return url ? [{ trackId: track.id, url, format }] : [];
    });
    const poster = title.artwork.find(art => art.kind === 'poster')?.sizes[0]?.url;
    return {
      ...grant,
      preparedJobId,
      title,
      url: url.href,
      versionId: options?.versionId,
      headers: {},
      selectedAudioTrackId: grant.audioTracks.find(track => track.default)?.id,
      selectedSubtitleTrackId: null,
      sidecars,
      posterUrl: poster ? localAsset(poster) : undefined,
    };
  }

  replayWatchProgress(id: string, entry: OfflineProgressEntry): Promise<V.Ack> {
    const request: V.OfflineWatchRequest = {
      positionSeconds: entry.positionSeconds,
      observedAt: entry.observedAt,
      offline: true,
      idempotencyKey: entry.idempotencyKey,
      ...(entry.completed ? { played: true } : {}),
    };
    return this.http.request<V.Ack>('POST', `/titles/${segment(id)}/watch`, request);
  }

  /** The viewer-level server event stream; its first event is the current appearance. */
  streamViewerEvents(onEvent: EventHandler, signal?: AbortSignal, lineup = false, reminders = false): Promise<void> {
    const options = query({ ...(lineup && { lineup: 1 }), ...(reminders && { reminders: 1 }) });
    return this.http.stream(`/events${options}`, {}, onEvent, signal);
  }

  // Catalogue

  /** A home whose continuation the server has expired is read again without revalidation. */
  async home(fresh = false, signal?: AbortSignal): Promise<Home> {
    try {
      const answer = await this.http.request<V.Bootstrap>('GET', '/bootstrap', undefined, { ...BOOTSTRAP_CACHED, fresh, signal, headers: this.screenHeaders });
      if (answer.capabilities) this.applyLiveCapabilities(answer.capabilities);
      return answer;
    } catch (error) {
      const expired = error instanceof VelaError && error.status === 409 && error.detail.code === 'cursor_expired';
      if (!expired) throw error;
      const answer = await this.http.request<V.Bootstrap>('GET', '/bootstrap', undefined, { ...FRESH, accepts: bootstrapBody, signal, headers: this.screenHeaders });
      if (answer.capabilities) this.applyLiveCapabilities(answer.capabilities);
      return answer;
    }
  }

  /** Rows lists may hold plugin surface rows, which Ether sends only to a client that says its renderer. */
  rows(rowsQuery: V.RowsQuery, fresh = false) {
    return this.http.request<V.RowsPage>('GET', `/rows${query(rowsQuery)}`, undefined, { ...(fresh ? FRESH : CACHED), headers: this.screenHeaders });
  }

  row(id: string, cursor?: string, limit?: number) {
    return this.http.request<V.Row>('GET', `/rows/${segment(id)}${query({ cursor, limit })}`, undefined, CACHED);
  }

  async libraries(librariesQuery: V.LibrariesQuery) {
    const page = await this.http.request<V.Page<V.Library>>('GET', `/libraries${query(librariesQuery)}`, undefined,
      { ...CACHED, headers: this.rendererHeader });
    for (const library of page.items) {
      this.declaredLibraries.set(library.id, library);
      if (library.tabs?.some(tab => tab.kind === 'people')) { this.personSupport = 'yes'; this.supportsPersonFilmography = true; }
    }
    return page;
  }

  private nativeCatalogueFacets(library: V.Library): Promise<boolean> {
    const filters = library.browse?.filters;
    if (!filters?.year || !filters.collectionId || (library.kind !== 'movies' && library.kind !== 'shows')) return Promise.resolve(false);
    // Older servers may list a scalar year filter but reject the catalogue facet syntax.
    let probe = this.catalogueFacets.get(library.id);
    if (!probe) {
      probe = this.http.request('GET', `/libraries/${segment(library.id)}/items?limit=1&facet.year=9999`, undefined, CACHED).then(() => true).catch(error => {
        if (error instanceof VelaError && [400, 404, 501].includes(error.status ?? 0)) return false;
        this.catalogueFacets.delete(library.id);
        throw error;
      });
      this.catalogueFacets.set(library.id, probe);
    }
    return probe;
  }

  private declaresYearRange(library?: V.Library) {
    return library?.browse?.filters.facets?.some(facet => facet.id === yearRangeFacet.id || facet.type === 'yearRange') ?? false;
  }

  private supportsDerivedYearRange(library?: V.Library) {
    const fields = library?.browse?.filters.facets;
    return !this.declaresYearRange(library)
      && !!fields?.some(facet => facet.id === 'year' && facet.type === 'int' && facet.multi);
  }

  private async declaredYears(id: string, tab?: string) {
    const values: V.FacetValue[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page: V.Page<V.FacetValue> = await this.libraryFacets(id, 'year', '', cursor, tab);
      values.push(...page.items);
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error('Invalid year facet continuation');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return values;
  }

  private catalogueLibrary(library: V.Library): V.Library {
    const filters = library.browse.filters;
    const declared = filters.facets ?? [];
    const facets = [...declared, ...etherCatalogueFacets.filter(candidate => !declared.some(facet => facet.id === candidate.id)
      && (candidate.id !== yearRangeFacet.id || !this.declaresYearRange(library))
      && (candidate.id !== 'genre' || filters.genre))];
    return { ...library, browse: { ...library.browse, filters: { ...filters, facets } } };
  }

  private withYearRange(library: V.Library): V.Library {
    const filters = library.browse.filters;
    return { ...library, browse: { ...library.browse, filters: { ...filters, facets: [...(filters.facets ?? []), yearRangeFacet] } } };
  }

  private async catalogueYears(id: string) {
    const boundary = (direction: V.SortDirection) => this.http.request<V.LibraryContents>('GET',
      `/libraries/${segment(id)}/items?sort=year&direction=${direction}&limit=1`, undefined, CACHED).then(result => {
        const first = result.items[0];
        return first?.kind === 'title' ? first.title.year : undefined;
      });
    const [first, last] = await Promise.all([boundary('asc'), boundary('desc')]);
    return yearValues(first, last);
  }

  async libraryFacets(id: string, field: string, search = '', cursor?: string, tab?: string) {
    const library = this.declaredLibraries.get(id);
    const declared = library?.browse.filters.facets?.some(facet => facet.id === field);
    if (library && !declared && etherCatalogueFacets.some(facet => facet.id === field) && await this.nativeCatalogueFacets(library)) {
      if (field === 'year' || field === 'decade') {
        const years = await this.catalogueYears(id);
        return facetPage(field === 'decade' ? decadeValues(years) : years, search, cursor);
      }
      const genres = field === 'genre' ? library.browse.filters.genres
        ?? (await this.libraryGenres(id)).map(genre => genre.label) : [];
      return facetPage(etherCatalogueFacetValues(field, genres), search, cursor);
    }
    return this.http.request<V.Page<V.FacetValue>>('GET', `/libraries/${segment(id)}/facets/${segment(field)}${query({ query: search, cursor, limit: 50, tab })}`, undefined, CACHED);
  }

  async library(id: string, browse: V.LibraryBrowseQuery, { fresh = false, snapshot = false } = {}) {
    if (id === WATCHLIST_ID) return this.watchlistLibrary(browse);
    const range = yearRange(browse.facets?.[yearRangeFacet.id]);
    if (range && !this.declaredLibraries.has(id)) await this.libraryGenres(id);
    const known = this.declaredLibraries.get(id);
    const derivedRange = this.supportsDerivedYearRange(known);
    const nativeRange = range && known && !this.declaresYearRange(known)
      && await this.nativeCatalogueFacets(known);
    if (range && known && (derivedRange || nativeRange)) {
      const years = derivedRange ? await this.declaredYears(id, browse.tab) : await this.catalogueYears(id);
      const exact = browse.facets?.year ?? (browse.year === undefined ? years.map(year => year.id) : [String(browse.year)]);
      const selection = selectedYears(exact, undefined, range);
      if (!selection?.length) return { library: nativeRange ? this.catalogueLibrary(known) : this.withYearRange(known), sort: browse.sort ?? known.browse.defaultSort,
        direction: browse.direction ?? known.browse.defaultDirection, items: [], continuation: 'exhausted' as const, total: 0 };
      const facets: Record<string, string[]> = { ...browse.facets, year: selection };
      delete facets[yearRangeFacet.id];
      browse = { ...browse, year: undefined, facets };
    }
    const path = `/libraries/${segment(id)}/items${libraryBrowseQuery(browse)}`;
    let contents: V.LibraryContents;
    try {
      contents = await this.http.request<V.LibraryContents>('GET', path, undefined, fresh ? FRESH : CACHED);
    } catch (error) {
      const expired = browse.cursor && error instanceof VelaError && error.status === 409 && error.detail.code === 'cursor_expired';
      if (!expired || snapshot) throw error;
      // Standalone page readers can restart here. Snapshot readers restart the entire sequence.
      const { cursor: _cursor, ...first } = browse;
      contents = await this.http.request<V.LibraryContents>('GET', `/libraries/${segment(id)}/items${libraryBrowseQuery(first)}`, undefined, FRESH);
    }
    const library = { ...known, ...contents.library };
    const genres = known?.browse?.filters.genres;
    if (genres && library.browse && !library.browse.filters.genres) {
      library.browse = { ...library.browse, filters: { ...library.browse.filters, genres } };
    }
    this.declaredLibraries.set(id, library);
    if (await this.nativeCatalogueFacets(library)) return { ...contents, library: this.catalogueLibrary(library) };
    return { ...contents, library: this.supportsDerivedYearRange(library) ? this.withYearRange(library) : library };
  }

  libraryLive(id: string, live: V.LibraryLiveQuery) {
    return this.http.request<V.LibraryLiveContents>('GET', `/libraries/${segment(id)}/live${query(live)}`, undefined, CACHED);
  }

  startLibraryLive(id: string, request: V.LibraryLivePlaybackRequest) {
    return this.http.request<V.PlaybackPlan>('POST', `/libraries/${segment(id)}/live/play`, request);
  }

  async collectionPage(id: string, rowId: string, signal?: AbortSignal): Promise<V.CollectionPage | null> {
    try {
      return await this.http.request<V.CollectionPage>('GET', `/collections/${segment(id)}/page${query({ row: rowId })}`, undefined, { ...CACHED, signal });
    } catch (error) {
      if (error instanceof VelaError && error.status === 404) return null;
      throw error;
    }
  }

  collection(id: string, cursor?: string, limit?: number, order?: CollectionOrder) {
    const path = `/collections/${segment(id)}${query({ cursor, limit, ...order })}`;
    return this.http.request<V.CollectionContents>('GET', path, undefined, CACHED);
  }

  favoriteTitles(role: string, cursor?: string, limit?: number) {
    return this.http.request<V.FavoriteTitlesPage>('GET', `/favorites/titles${query({ role, cursor, limit })}`);
  }

  async titleContinuation(id: string, limit?: number): Promise<V.Page<V.RowEntry>> {
    try {
      return await this.http.request<V.Page<V.RowEntry>>('GET', `/titles/${segment(id)}/continuation${query({ limit })}`);
    } catch (error) {
      if (error instanceof VelaError && error.status === 404) return { items: [], continuation: 'exhausted' } as unknown as V.Page<V.RowEntry>;
      throw error;
    }
  }

  recentPlayContexts(limit?: number) {
    return this.http.request<V.RecentPlayContexts>('GET', `/recent${query({ limit })}`);
  }

  historyRecap(recapQuery: { period: V.HistoryRecapPeriod; at?: string; library?: string; tz?: string }) {
    return this.http.request<V.HistoryRecap>('GET', `/history/recap${query(recapQuery)}`);
  }

  startPlaylistImport(request: V.PlaylistImportRequest) {
    return this.http.request<V.PlaylistImportJobRef>('POST', '/playlists/import', request);
  }

  playlistImport(id: string) {
    return this.http.request<V.PlaylistImport>('GET', `/playlists/import/${segment(id)}`);
  }

  savePlaylistImport(id: string, request: V.SavePlaylistImportRequest) {
    return this.http.request<V.PlaylistCard>('POST', `/playlists/import/${segment(id)}/save`, request);
  }

  libraryDuplicates(libraryId: string, cursor?: string, limit?: number) {
    return this.http.request<V.DuplicateGroupsPage>('GET', `/libraries/${segment(libraryId)}/duplicates${query({ cursor, limit })}`);
  }

  titleRecording(id: string) {
    return this.http.request<V.RecordingReleases>('GET', `/titles/${segment(id)}/recording`);
  }

  setDuplicatePreference(libraryId: string, recordingId: string, request: V.DuplicatePreferenceRequest) {
    return this.http.request<V.DuplicateGroup>('POST', `/libraries/${segment(libraryId)}/duplicates/${segment(recordingId)}`, request);
  }

  async titleLyrics(id: string): Promise<V.TitleLyrics | null> {
    try {
      return await this.http.request<V.TitleLyrics>('GET', `/titles/${segment(id)}/lyrics`, undefined, CACHED);
    } catch (error) {
      if (error instanceof VelaError && error.status === 404) return null;
      throw error;
    }
  }

  calendar(window: V.CalendarQuery, signal?: AbortSignal): Promise<V.CalendarResponse> {
    return this.http.request('GET', `/calendar${query(window)}`, undefined, { ...CACHED, signal });
  }

  watchlist(watchlistQuery: V.WatchlistQuery, signal?: AbortSignal): Promise<V.WatchlistContents> {
    return this.http.request('GET', `/watchlist${query(watchlistWireQuery(watchlistQuery))}`, undefined, { ...CACHED, signal });
  }

  /** The watchlist read as a synthetic library, so the library store and grid serve it. */
  private async watchlistLibrary(browse: V.LibraryBrowseQuery): Promise<V.LibraryContents> {
    const page = await this.watchlist(watchlistWireQuery({
      cursor: browse.cursor, limit: browse.limit, sort: browse.sort, direction: browse.direction,
      kind: browse.kind, availability: browse.availability,
    }));
    const library: V.Library = {
      id: WATCHLIST_ID, name: msg('watchlist.title'), kind: 'mixed', artwork: [], dateDisplay: 'year', tabs: [],
      browse: {
        sorts: [
          { id: 'added', directions: ['asc', 'desc'] },
          { id: 'title', directions: ['asc', 'desc'] },
          { id: 'released', directions: ['asc', 'desc'] },
        ],
        defaultSort: 'added', defaultDirection: 'desc',
        filters: { kind: ['movie', 'show'] },
      },
    };
    return { library, items: page.items, nextCursor: page.nextCursor, continuation: page.continuation,
      sort: page.sort ?? 'added', direction: page.direction ?? 'desc', ...(page.total !== undefined ? { total: page.total } : {}) };
  }

  playlists(cursor?: string, limit?: number) {
    return this.http.request<V.Page<V.PlaylistCard>>('GET', `/playlists${query({ cursor, limit })}`, undefined, CACHED);
  }

  playlist(id: string, cursor?: string, limit?: number) {
    return this.http.request<V.CollectionContents>('GET', `/playlists/${segment(id)}${query({ cursor, limit })}`, undefined, CACHED);
  }

  createPlaylist(request: V.CreatePlaylistRequest) {
    return this.http.request<V.PlaylistCard>('POST', '/playlists', request);
  }

  renamePlaylist(id: string, request: V.RenamePlaylistRequest) {
    return this.http.request<V.PlaylistCard>('PATCH', `/playlists/${segment(id)}`, request);
  }

  deletePlaylist(id: string, request: V.Mutation) {
    return this.http.request<V.Ack>('DELETE', `/playlists/${segment(id)}`, request);
  }

  addPlaylistEntries(id: string, request: V.AddPlaylistEntriesRequest) {
    return this.http.request<V.PlaylistEntryCount>('POST', `/playlists/${segment(id)}/entries`, request);
  }

  removePlaylistEntry(id: string, entryId: string, request: V.Mutation) {
    return this.http.request<V.Ack>('DELETE', `/playlists/${segment(id)}/entries/${segment(entryId)}`, request);
  }

  movePlaylistEntry(id: string, entryId: string, request: V.MovePlaylistEntryRequest) {
    return this.http.request<V.Ack>('POST', `/playlists/${segment(id)}/entries/${segment(entryId)}/move`, request);
  }

  titlePlaylists(titleId: string) {
    return this.http.request<V.TitlePlaylists>('GET', `/titles/${segment(titleId)}/playlists`, undefined, CACHED);
  }

  /** `role` reads one child level (features.pluginLevels.childRoles); the caller sends it only then. */
  children(id: string, cursor?: string, limit?: number, role?: string, signal?: AbortSignal, fresh = false, level?: string) {
    return this.http.request<V.ChildrenPage>('GET', `/titles/${segment(id)}/children${query({ role: role || undefined, level, cursor, limit: limit === undefined ? undefined : String(limit) })}`, undefined, { ...CACHED, signal, fresh });
  }

  async launchClientApp(id: string, request: V.ClientLaunchRequest, signal?: AbortSignal): Promise<V.ClientLaunch> {
    const result = await this.http.request<unknown>('POST', `/titles/${segment(id)}/launch`, request, { signal });
    return parseClientLaunch(result, this.origin, id);
  }

  openReading(id: string, request: V.ReadingRequest) {
    return this.http.request<V.ReadingGrant>('POST', `/titles/${segment(id)}/read`, request);
  }

  saveReadingProgress(id: string, request: V.ReadingProgressRequest) {
    return this.http.request<V.Ack>('POST', `/titles/${segment(id)}/reading-progress`, request);
  }

  /** Enumerate a season through the paged children endpoint, preserving cold answers. */
  async seasonEpisodes(id: string, signal?: AbortSignal): Promise<V.Title[] | undefined> {
    const episodes: V.Title[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.children(id, cursor, 100, undefined, signal, true);
      if (page.pending?.includes('episodes')) return undefined;
      episodes.push(...page.items.filter(item => item.kind === 'episode'));
      if (page.continuation === 'exhausted') return episodes;
      cursor = page.nextCursor;
      if (!cursor || seen.has(cursor)) return undefined;
      seen.add(cursor);
    } while (!signal?.aborted);
  }

  async watchOrderNextUp(id: string): Promise<V.Title | null | undefined> {
    if (this.watchOrderAvailable === undefined) await this.describe();
    if (!this.watchOrderAvailable) return undefined;
    const answer = await this.http.request<{ nextUp?: unknown }>('GET', `/titles/${segment(id)}?watchOrderNextUp=1`, undefined, CACHED);
    const next = playableSuccessor(answer.nextUp);
    if (!next || next.id === id) return next === null ? null : undefined;
    if (next.artwork === undefined || next.summary === undefined || next.watch === undefined) {
      const detail = await this.detail(next.id).catch(() => undefined);
      const title = playableSuccessor(detail?.title);
      if (title?.id === next.id && title.kind === next.kind) {
        return { ...next, ...title, summary: title.summary ?? next.summary ?? '', artwork: title.artwork ?? next.artwork ?? [],
          genres: title.genres ?? next.genres ?? [] };
      }
    }
    return { ...next, summary: next.summary ?? '', artwork: next.artwork ?? [], genres: next.genres ?? [] };
  }

  private readonly detailReads = new Map<string, Promise<V.TitleDetail>>();

  /** One title. Reads of it that overlap share an answer, which carries its shelves and is large; a `fresh` one, asked
   * after a change, is always its own. */
  detail(id: string, fresh = false): Promise<V.TitleDetail> {
    if (fresh) return this.readDetail(id, true);
    const running = this.detailReads.get(id);
    if (running) return running;
    const read = this.readDetail(id, false).finally(() => { if (this.detailReads.get(id) === read) this.detailReads.delete(id); });
    this.detailReads.set(id, read);
    return read;
  }

  titleOpening(id: string): void {
    this.detail(id).catch(() => { /* The page asks for itself and shows what went wrong. */ });
  }

  private async readDetail(id: string, fresh: boolean): Promise<V.TitleDetail> {
    // The server writes an event's description in the viewer's zone, as it does the calendar.
    let data = await this.http.request<V.TitleDetail>('GET', `/titles/${segment(id)}${query({ timezone: localeContext().timeZone })}`, undefined, { ...CACHED, fresh });
    // The detail endpoint can include only the first 50 episodes.
    if (data.title?.kind === 'season' && (data.episodes?.length ?? 0) >= 50) {
      const episodes = await this.seasonEpisodes(id).catch(() => undefined);
      if (episodes) data = { ...data, episodes };
    }
    if (this.personSupport === 'unknown') {
      // One probe at a time; one that has not settled yet is retried by a later title.
      const probe = this.personProbe ??= this.probePeople(data).finally(() => { if (this.personProbe === probe) this.personProbe = undefined; });
      // Person discovery decorates credit links; it may not hold the title back for long
      // (a cold person filmography can take many seconds to answer).
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([probe, new Promise<void>(resolve => { timer = setTimeout(resolve, PERSON_PROBE_WAIT_MS); })]);
      clearTimeout(timer);
    }
    // Older Ether servers supply the show's id but omit its display name.
    if (data.title?.showId && data.title.showId !== id && !data.title.showName) {
      try {
        const show = await this.http.request<V.TitleDetail>('GET', `/titles/${segment(data.title.showId)}`, undefined, CACHED);
        return { ...data, title: { ...data.title, showName: show.title.name } };
      } catch {
        // Parent-name decoration is secondary; a removed or temporarily unavailable show must
        // not hide a still-playable episode.
      }
    }
    return data;
  }

  requestTrailerPreview(titleId: string, request: V.TrailerPreviewRequest) {
    return this.http.request<V.TrailerPreviewResponse>('POST', `/titles/${segment(titleId)}/trailer-preview`, request);
  }

  trailerPreviewState(titleId: string) {
    return this.http.request<V.TrailerPreviewResponse>('GET', `/titles/${segment(titleId)}/trailer-preview`);
  }

  async sendInteractions(request: V.InteractionsRequest, options?: { signal?: AbortSignal; unloading?: boolean }): Promise<V.Ack> {
    if (options?.unloading) {
      const outgoing = this.http.unloadRequest('/interactions', request);
      if (!outgoing) throw new Error('No active session for interactions');
      const { url, ...init } = outgoing;
      const response = await fetch(url, { ...init, keepalive: true, redirect: 'error' });
      if (!response.ok) throw new Error(`Interaction delivery failed: ${response.status}`);
      return { accepted: true };
    }
    return this.http.request<V.Ack>('POST', '/interactions', request, { signal: options?.signal, keepalive: true });
  }

  // Search

  search(request: CatalogueSearch, signal?: AbortSignal) {
    return this.http.request<V.SearchResponse>('POST', '/search', { ...request, mode: 'fast' }, { signal });
  }

  searchTypeAhead(request: Omit<V.TypeAheadSearchRequest, 'mode'>, signal?: AbortSignal) {
    return this.http.request<V.TypeAheadSearchResponse>('POST', '/search', { ...request, mode: 'typeahead' }, { signal });
  }

  searchUpdates(handle: string, after: string | undefined, signal?: AbortSignal) {
    return this.http.request<V.TypeAheadUpdatesResponse>('GET', `/search/updates${query({ handle, after })}`, undefined, { signal, fresh: true });
  }

  /** Only with features.unifiedSearch: one ranked list, the server deciding when description matches lead. */
  searchAuto(request: CatalogueSearch, signal?: AbortSignal) {
    return this.http.request<V.SearchResponse>('POST', '/search', { ...request, mode: 'auto' }, { signal });
  }

  searchByDescription(request: CatalogueSearch, signal?: AbortSignal) {
    return this.http.request<V.SearchResponse>('POST', '/search', { ...request, mode: 'descriptive' }, { signal });
  }

  startAiSearch(request: V.AISearchRequest) {
    return this.http.request<V.AISearchJob>('POST', '/search/ai', request);
  }

  aiSearchJob(id: string) {
    return this.http.request<V.AISearchJob>('GET', `/search/ai/${segment(id)}`);
  }

  cancelAiSearch(id: string, request: V.CancelRequest) {
    return this.http.request<V.AISearchJob>('POST', `/search/ai/${segment(id)}/cancel`, request);
  }

  openDiscSession(request: V.DiscSessionRequest, signal?: AbortSignal) {
    return this.http.request<V.DiscSession>('POST', '/disc-sessions', request, { signal });
  }

  discSessionState(id: string, after: number, signal?: AbortSignal) {
    return this.http.request<V.DiscSession>('GET', `/disc-sessions/${segment(id)}/state${query({ after })}`, undefined, { ...FRESH, signal });
  }

  discSessionInput(id: string, input: V.DiscInput, signal?: AbortSignal) {
    return this.http.request<V.DiscSession>('POST', `/disc-sessions/${segment(id)}/input`, input, { signal });
  }

  async closeDiscSession(id: string, idempotencyKey: string, signal?: AbortSignal): Promise<void> {
    await this.http.request('DELETE', `/disc-sessions/${segment(id)}`, { idempotencyKey }, { signal });
  }

  unloadDiscSession(id: string, idempotencyKey: string): UnloadRequest | null {
    return this.http.unloadRequest(`/disc-sessions/${segment(id)}`, { idempotencyKey }, 'DELETE');
  }

  // Playback

  readonly findsVersionsLater = true;

  titleVersions(id: string) {
    return this.http.request<V.TitleVersions>('GET', `/titles/${segment(id)}/versions`);
  }

  clearVersionChoice(id: string, request: V.ClearVersionChoiceRequest) {
    return this.http.request<V.ClearVersionChoiceResponse>('DELETE', `/titles/${segment(id)}/versions/choice`, request);
  }

  startPlayback(request: V.PlaybackRequest, mark?: (event: string) => void, playActionId?: string, signal?: AbortSignal) {
    const archive = request.channelId && (request.programmeId !== undefined || request.startAt !== undefined);
    const client = withRecapPreviewMarkers(request.client);
    // A disconnect before the response asks Ether to cancel the open. Once accepted,
    // keep the session ID readable so the caller can explicitly stop a superseded plan.
    return this.http.request<V.PlaybackPlan | V.PlaybackPreparing>('POST', '/playback',
      { ...request, client, ...(archive ? { kind: 'channel' } : {}) },
      { mark, signal, finishResponse: true, ...(playActionId ? { headers: { 'X-Ether-Perf-Tag': playActionId } } : {}) });
  }

  warmAdaptiveRung(sessionId: string, variant: number): Promise<V.AdaptiveWarmReply> {
    return this.http.request<V.AdaptiveWarmReply>('POST', `/sessions/${segment(sessionId)}/warm`, { variant },
      { signal: timeoutSignal(adaptiveVod.warmWindowMs) });
  }

  reportObservation(sessionId: string, observation: V.PlayerObservation) {
    const { throughputBps, ...report } = observation;
    // mpv reports zero while its cache is full. Ether rejects an out-of-range measurement
    // before recording progress or refreshing the session, so omit it from this sample.
    return this.http.request<V.Ack>('POST', `/sessions/${segment(sessionId)}/observations`,
      throughputBps !== undefined && throughputBps > 0 && throughputBps <= 10_000_000_000 ? observation : report);
  }

  command(sessionId: string, command: TransportCommand) {
    return this.sessionCommand(sessionId, command);
  }

  changeTracks(sessionId: string, command: TrackCommand) {
    return this.sessionCommand(sessionId, command);
  }

  switchPath(sessionId: string, command: SwitchCommand) {
    return this.sessionCommand(sessionId, command);
  }

  switchVersion(sessionId: string, command: Extract<V.SessionCommand, { kind: 'version' }>, signal?: AbortSignal) {
    return this.sessionCommand(sessionId, command, signal);
  }

  goLive(sessionId: string, command: Extract<V.SessionCommand, { kind: 'goLive' }>) {
    return this.sessionCommand(sessionId, command);
  }

  replanTile(sessionId: string, command: Extract<V.SessionCommand, { kind: 'replan' }>) {
    return this.sessionCommand(sessionId, command);
  }

  prepareFallback(sessionId: string, command: FallbackCommand) {
    return this.sessionCommand(sessionId, command);
  }

  sessionSnapshot(sessionId: string, signal?: AbortSignal) {
    // Playback recovery is authority-sensitive (including original_lost): never let a platform
    // HTTP cache hand the player the generation whose grant just failed.
    return this.http.request<V.SessionSnapshot>('GET', `/sessions/${segment(sessionId)}`, undefined, { ...FRESH, signal });
  }

  /** The viewer's app settings, the same on every device; null when this server keeps none (an older Ether). */
  async appSettings(viewerId: string): Promise<unknown> {
    if (!(await this.describe()).features?.appSettings?.available) return null;
    try {
      return await this.asViewer(viewerId, login => this.http.request<unknown>('GET', '/app-settings', undefined, { ...FRESH, ...login }));
    } catch (error) {
      if (error instanceof VelaError && (error.status === 404 || error.status === 405)) return null;
      throw error;
    }
  }

  /** Saves a change to the viewer's app settings (only the fields it names); the server answers what it kept.
   * It takes a first upload only while it keeps none. */
  async saveAppSettings(viewerId: string, settings: object, firstUpload = false): Promise<unknown> {
    if (!(await this.describe()).features?.appSettings?.available) return null;
    const body = { settings, ...(firstUpload ? { firstUpload } : {}), idempotencyKey: randomId() };
    try {
      return await this.asViewer(viewerId, login => this.http.request<unknown>('PUT', '/app-settings', body, login));
    } catch (error) {
      if (error instanceof VelaError && (error.status === 404 || error.status === 405)) return null;
      throw error;
    }
  }

  /** A request sent with this viewer's login, or not at all. During a profile switch the next viewer's
   * login is in place before the app shows them, so the login itself is checked: before the request,
   * after a token refresh, and once more before the answer is used. */
  private async asViewer<T>(viewerId: string, send: (login: { boundTokens: V.Tokens; retryAuth: false }) => Promise<T>): Promise<T> {
    const own = (tokens: V.Tokens | null): V.Tokens => {
      if (tokens?.viewer.id !== viewerId) throw new Error('Another viewer is signed in.');
      return tokens;
    };
    const boundTokens = own(await this.credentials.get());
    let answer: T;
    try {
      answer = await send({ boundTokens, retryAuth: false });
    } catch (error) {
      if (!(error instanceof VelaError) || error.status !== 401) throw error;
      answer = await send({ boundTokens: own(await this.http.refresh(boundTokens)), retryAuth: false });
    }
    own(await this.credentials.get());
    return answer;
  }

  /** A session's trickplay sheet (bearer and device, revalidated by ETag); the route width is the offer's. */
  trickplaySheet(sessionId: string, offer: V.TrickplayMetadata, index: number, etag?: string, signal?: AbortSignal, made?: boolean, slot?: number) {
    if (!Number.isInteger(index) || index < 0 || !Number.isInteger(offer.width) || offer.width <= 0) return Promise.resolve(null);
    const query = made ? '?made=1' : slot === undefined ? '' : `?slot=${slot}`;
    return this.http.bytes(`/sessions/${segment(sessionId)}/trickplay/${offer.width}/${index}.jpg${query}`, etag, signal);
  }

  streamSession(sessionId: string, cursor: string, onEvent: EventHandler, signal?: AbortSignal, onActivity?: () => void): Promise<void> {
    const path = `/sessions/${segment(sessionId)}/events`;
    return this.http.stream(path, { 'Last-Event-ID': cursor }, onEvent, signal, onActivity);
  }

  createAudioFallback(sessionId: string, request: V.AudioFallbackRequest, signal?: AbortSignal) {
    const path = `/sessions/${segment(sessionId)}/audio-fallback`;
    return this.http.request<V.AudioFallbackResponse>('POST', path, request, { signal });
  }

  cancelAudioFallback(sessionId: string, audioId: string, request: V.Mutation, signal?: AbortSignal) {
    const path = `/sessions/${segment(sessionId)}/audio-fallback/${segment(audioId)}`;
    return this.http.request<V.Ack>('DELETE', path, request, { signal });
  }

  // Subtitle search (features.subtitleSearch): an older Ether, or one with the flag off, has none.

  async subtitleLanguages(_sessionId: string) {
    return etherSubtitleLanguages(await this.describe());
  }

  /** Without a language the server searches the viewer's most preferred one and says which. */
  async searchSubtitles(sessionId: string, language?: string) {
    const answer = await this.http.request<V.SubtitleSearchResponse>('GET', `/sessions/${segment(sessionId)}/subtitles/search${query({ language })}`);
    return etherSubtitleSearch(answer, language);
  }

  /** A subtitle the server prepares first (an AI translation) answers 202 until it is ready. Each
   * ask is its own mutation (a replayed 202 would never finish); the server makes an offer's track
   * once per session, so asking again joins the same work. */
  async downloadSubtitle(sessionId: string, offerId: string, idempotencyKey: string): Promise<V.PlaybackPlan> {
    const path = `/sessions/${segment(sessionId)}/subtitles/${segment(offerId)}`;
    const until = Date.now() + SUBTITLE_PREPARE_LIMIT_MS;
    for (let attempt = 0; ; attempt++) {
      const reply = await this.http.request<V.PlaybackPlan | V.PlaybackPreparing>('POST', path, { idempotencyKey: attempt ? `${idempotencyKey}:${attempt}` : idempotencyKey });
      if (reply && 'sessionId' in reply) return reply;
      if (!reply || reply.state !== 'preparing' || Date.now() >= until) throw new VelaError({ class: 'transient', code: 'subtitle_not_ready', message: 'The subtitle is still being prepared', retry: { allowed: true } }, 504);
      await new Promise(resolve => setTimeout(resolve, subtitleRetryDelayMs(reply)));
    }
  }

  /** Whether this server has person pages: credits link to them when it does. */
  private async probePeople(data: V.TitleDetail): Promise<void> {
    const ids = [...new Set([...(data.cast ?? []), ...(data.crew ?? [])].flatMap(person => person.id && !this.missingPeople.has(person.id) ? [person.id] : []))];
    for (const personId of ids) {
      try {
        await this.personDetails(personId);
        await this.http.request('GET', `/people/${segment(personId)}/titles?limit=1`);
        this.personSupport = 'yes'; this.supportsPersonFilmography = true;
        break;
      }
      catch (error) {
        if (error instanceof VelaError && (error.status === 405 || error.status === 404 && ['endpoint_not_found', 'http_error'].includes(error.detail.code))) { this.personSupport = 'no'; break; }
        if (error instanceof VelaError && error.status === 404) this.missingPeople.add(personId);
        // Person discovery decorates credit links; it is never allowed to hide the title.
        else break;
      }
    }
  }

  // Live TV

  channels(cursor?: string, limit?: number, signal?: AbortSignal) {
    return this.http.request<V.Page<V.Channel>>('GET', `/live/channels${query({ cursor, limit })}`, undefined, { ...CACHED, signal }).then(parseChannelPage);
  }

  async guideLineup(first?: (channels: V.Channel[]) => void, prefix?: (channels: readonly V.Channel[]) => void,
    beforePage?: () => Promise<void> | undefined, revision?: LineupRevision): Promise<V.Channel[] | null> {
    const limit = this.lineupBatchLimit;
    if (!limit) return null;
    return readLineupPages(cursor => this.http.request<ChannelPage>(
      'GET', `/live/channels${query({ compact: 1, limit, cursor })}`, undefined, CACHED).then(parseChannelPage), first, prefix, beforePage, revision);
  }

  guide(guideQuery: V.GuideQuery) {
    const path = `/live/guide${query({ ...guideQuery, channelIds: guideQuery.channelIds?.join(',') })}`;
    return this.http.request<V.GuideResponse>('GET', path, undefined, CACHED);
  }

  guideWindowCapacity(): V.ServerCapabilities['liveGuideWindow'] {
    return this.guideWindowLimits;
  }

  async guideWindow(request: V.GuideWindowRequest): Promise<V.GuideWindowResponse | null> {
    const limits = this.guideWindowLimits;
    if (!limits || request.channelIds.length > limits.maxChannels || Date.parse(request.until) - Date.parse(request.from) > limits.maxWindowMinutes * 60000) return null;
    // Conditional POST answers are keyed by the complete body as well as viewer/policy.
    return this.http.request<V.GuideWindowResponse>('POST', '/live/guide/window', request, CACHED);
  }

  // Plugin screens and surfaces (docs/plugin-screens.md; Ether design sections 6 and 7)

  /** A document by its href. Ether serves the current document for a stale `v` (200, no-cache),
   * never a redirect. `fresh`: read past the cache (a Studio reload); drafts are never cached. */
  async screenDocument(href: string, signal?: AbortSignal, fresh = false): Promise<V.ScreenDocument> {
    const path = this.http.boundPath(href);
    if (!path) throw new VelaError({ class: 'request', code: 'invalid_document_href', message: 'A screen document must come from this server.', retry: { allowed: false } }, 400);
    return this.http.request<V.ScreenDocument>('GET', path, undefined, {
      cacheable: !this.screenPreview(), fresh, signal, headers: this.screenHeaders,
      accepts: value => {
        const doc = value as Partial<V.ScreenDocument> | null;
        return doc?.kind === 'screen' && doc.schema === 1 && Number.isFinite(doc.renderer) && jsonRecord(doc.tree) && jsonRecord(doc.sources);
      },
    });
  }

  screenData(target: ScreenTarget, read: ScreenDataRead, signal?: AbortSignal): Promise<V.ScreenData> {
    const params = new URLSearchParams();
    if (read.sources) params.set('sources', read.sources.join(','));
    // Context first, then params: both are p.<name>; a page never declares a param a context names.
    for (const [name, value] of Object.entries(read.context ?? {})) params.set(`p.${name}`, value);
    for (const [name, value] of Object.entries(read.params)) params.set(`p.${name}`, value);
    if (read.tz) params.set('tz', read.tz);
    return this.http.request<V.ScreenData>('GET', `${screenBase(target)}/data${queryString(params)}`, undefined, {
      signal, headers: this.screenHeaders,
      accepts: value => typeof (value as Partial<V.ScreenData> | null)?.rev === 'number'
        && jsonRecord((value as Partial<V.ScreenData>).sources),
    });
  }

  screenAction(target: ScreenTarget, action: string, request: V.ScreenActionRequest, mutation: V.Mutation): Promise<V.ScreenActionAnswer> {
    const base = target.kind === 'screen' ? `/screens/${segment(target.id)}` : `/surfaces/${segment(target.id)}`;
    // The key travels as the header Ether's design names and, as every other Vela mutation, in the body.
    return this.http.request<V.ScreenActionAnswer>('POST', `${base}/actions/${segment(action)}`, { ...request, idempotencyKey: mutation.idempotencyKey },
      { headers: { ...this.screenHeaders, 'Idempotency-Key': mutation.idempotencyKey } }).then(answer => answer ?? {});
  }

  async setSurfaceSetting(id: string, enabled: boolean, mutation: V.Mutation): Promise<void> {
    // Ether refuses any field but `enabled` here, so the key travels in the header only.
    await this.http.request<unknown>('PUT', `/surfaces/${segment(id)}/setting`, { enabled }, { headers: { ...this.screenHeaders, 'Idempotency-Key': mutation.idempotencyKey } });
  }

  streamScreens(live: ScreenStreamQuery, onEvent: EventHandler, signal?: AbortSignal, onActivity?: () => void): Promise<void> {
    return this.http.stream(`/live/stream${streamSearch(live)}`, this.screenHeaders, onEvent, signal, onActivity);
  }


  createMultiview(request: V.MultiviewRequest) {
    return this.http.request<V.MultiviewGroup>('POST', '/multiview', request);
  }

  endMultiview(groupId: string, request: V.Mutation) {
    return this.http.request<unknown>('DELETE', `/multiview/${segment(groupId)}`, request);
  }

  listReminders(window: V.ReminderWindow, signal?: AbortSignal) {
    return this.http.request<V.ReminderList>('GET', `/live/reminders${query(window)}`, undefined, { signal });
  }

  saveReminderPreferences(preferences: Partial<V.ReminderPreferences>) {
    return this.http.request<V.ReminderPreferenceResult>('PATCH', '/live/reminders', preferences);
  }

  markReminder(programmeId: string, mode?: V.ReminderMode) {
    return this.http.request<V.ReminderMarked>('PUT', `/live/reminders/${segment(programmeId)}`, mode && { mode });
  }

  removeReminder(programmeId: string) {
    return this.http.request<V.ReminderRemoved>('DELETE', `/live/reminders/${segment(programmeId)}`);
  }

  answerReminder(id: string, answer: V.ReminderAnswer, revision: number) {
    return this.http.request<V.ReminderAnswerResult>('POST', `/live/reminders/${segment(id)}/answer`, { answer, revision });
  }

  liveRecordings(window: V.LiveRecordingsQuery, signal?: AbortSignal) {
    // This viewer's own schedule changes under them: always a fresh read.
    return this.http.request<V.LiveRecordingsResponse>('GET', `/live/recordings${query({ from: window.from, until: window.until })}`, undefined, { signal });
  }

  recordProgramme(request: V.LiveRecordRequest) {
    return this.http.request<V.LiveRecordResult>('POST', '/live/recordings', request);
  }

  createRecordingRule(request: V.LiveRecordRuleRequest) {
    return this.http.request<V.LiveRecordRuleResult>('POST', '/live/recording-rules', request);
  }

  cancelRecording(id: string, request: V.Mutation, bodyless = false) {
    return this.http.request<V.Ack>('DELETE', `/live/recordings/${segment(id)}`, bodyless ? undefined : request,
      { headers: { 'Idempotency-Key': request.idempotencyKey } });
  }

  cancelRecordingRule(id: string, request: V.Mutation, bodyless = false) {
    return this.http.request<V.Ack>('DELETE', `/live/recording-rules/${segment(id)}`, bodyless ? undefined : request,
      { headers: { 'Idempotency-Key': request.idempotencyKey } });
  }

  /** A stop command for a page being unloaded, sent with the last request's credentials. */
  unloadStop(sessionId: string, at: V.Generations): UnloadRequest[] {
    const request = this.http.unloadRequest(`/sessions/${segment(sessionId)}/commands`, {
      kind: 'stop', ...at, idempotencyKey: `unload-${sessionId}-${at.sourceGeneration}-${at.seekGeneration}` });
    return request ? [request] : [];
  }

  private sessionCommand(sessionId: string, command: V.SessionCommand, signal?: AbortSignal) {
    return this.http.request<V.PlaybackPlan>('POST', `/sessions/${segment(sessionId)}/commands`, command, { signal });
  }
}

export function libraryBrowseQuery(browse: V.LibraryBrowseQuery): string {
  const { facets, ...rest } = browse;
  // Native collections use the authored order until a sort is selected in the collection.
  const authoredOrder = rest.collectionId && !rest.collectionId.startsWith('facet:') && !rest.sort;
  const params = new URLSearchParams(query(authoredOrder ? { ...rest, sort: 'server', direction: 'asc' } : rest).slice(1));
  for (const [field, values] of Object.entries(facets ?? {})) for (const value of new Set(values)) params.append(`facet.${field}`, value);
  return queryString(params);
}

const segment = encodeURIComponent;

/** `/screens/{id}/pages/{page}` or `/surfaces/{id}`. */
function screenBase(target: ScreenTarget): string {
  return target.kind === 'screen' ? `/screens/${segment(target.id)}/pages/${segment(target.page)}` : `/surfaces/${segment(target.id)}`;
}

function query(values: object): string {
  const pairs = Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
  return pairs.length ? `?${pairs.join('&')}` : '';
}

function withRecapPreviewMarkers(client: V.ClientCapabilities): V.ClientCapabilities {
  return { ...client, features: { ...client.features, recapPreviewMarkers: true } };
}

/** Ether's download refusals in words a viewer can act on; the server's message when it is already a sentence. */
function downloadRefusal(error: unknown): unknown {
  if (!(error instanceof VelaError)) return error;
  const code = error.detail.code;
  const words: Record<string, string> = {
    version_unavailable: 'This version can\'t be downloaded from the server right now.',
    download_limit: 'You\'ve reached today\'s download limit on this server.',
    download_not_allowed: 'Downloads aren\'t allowed for this title or account on this server.',
    media_not_generated: 'This title isn\'t ready to download yet.',
  };
  const message = words[code];
  if (!message || (error.detail.message && error.detail.message !== code && /\s/.test(error.detail.message))) return error;
  return new VelaError({ ...error.detail, message }, error.status, error.retryAfter);
}

function containerOf(mimeType: string): string {
  return ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv' } as Record<string, string>)[mimeType.toLowerCase()] ?? 'mkv';
}
