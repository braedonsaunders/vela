// The Vela store: the app's data state and the actions that change it, framework-free. What
// each source does lives in a slice (auth, servers, home, catalogue, search, playback, live,
// appearance, receipts, previews, downloads), and React reads the state through `@vela/core/react`.
import type { AppearanceModel } from '../appearance';
import type { GuideModel } from '../live/guide';
import type { CollectionModel, Destination, DetailModel, LibraryModel, Row } from '../models';
import { setLocale, type LocaleContext } from '../i18n';
import type { ClientCapabilities, MediaClass } from '../wire';
import { Appearance } from './appearance';
import { Auth, initialAuth, type AuthState } from './auth';
import { Rows } from './rows';
import { Calendar, initialCalendar, type CalendarState } from './calendar';
import { Catalogue } from './catalogue';
import { Ambient } from './ambient';
import { Disc, initialDisc, type DiscStoreState } from './disc';
import { Downloads, initialDownloads, type DownloadsState } from './downloads';
import { Home, initialHome, reconcilesHome, type HomeState } from './home';
import { initialLive, Live, type LiveState } from './live';
import { initialPlayback, Playback, type PlaybackState } from './playback';
import { initialScreens, Screens, type ScreensState } from './screens';
import type { MediaCapabilities, VelaPlatform } from './platform';
import { initialPreviews, Previews, type PreviewState } from './previews';
import { initialPlaylists, Playlists, type PlaylistsState } from './playlists';
import { initialMusic, Music, type MusicState } from './music';
import { Receipts } from './receipts';
import { Reminders, initialReminders, type RemindersState } from './reminders';
import { initialSearch, Search, SEARCH_INTERVAL_MS, type SearchState } from './search';
import { Media, type ChildrenModel } from './media';
import { Audio, initialAudio, type AudioState } from './audio';
import { initialServers, Servers, type ServersState } from './servers';
import { initialPlayerSettings, PlayerSettings, type PlayerSettingsState } from './player-settings';
import { initialSeriesTracks, SeriesTracks, type SeriesTracksState } from './series-tracks';
import { initialLibraryOrders, LibraryOrders, type LibraryOrdersState } from './library-orders';
import { initialLibraryViews, LibraryViews, type LibraryViewsState } from './library-views';
import { GuideViews, initialGuideViews, type GuideViewsState } from './guide-views';
import { PlexRelocator } from './plex-relocate';
import { Diagnostics } from './diagnostics';
import { Session } from './session';
import { ownerFeatures, type OwnerFeatures } from './owner-features';
import { initialWatchlist, type WatchlistState } from './watchlist';
import { idle, StateBox, type Loadable } from './state';

export interface VelaState {
  auth: AuthState;
  titleFeedback: { hidden: ReadonlySet<string>; revision: number };
  servers: ServersState;
  home: HomeState;
  ownerFeatures: OwnerFeatures;
  libraries: Loadable<Destination[]>;
  /** Title details by title ID. */
  titles: Record<string, Loadable<DetailModel>>;
  /** Related rows by title ID. */
  related: Record<string, Loadable<Row[]>>;
  rows: Record<string, Loadable<Row>>;
  /** Library views by `libraryKey(id, query)`. */
  library: Record<string, Loadable<LibraryModel>>;
  /** Collections by collection ID. */
  collections: Record<string, Loadable<CollectionModel>>;
  /** A media title's children (tracks, albums, books, parts) by title ID. */
  children: Record<string, Loadable<ChildrenModel>>;
  playlists: PlaylistsState;
  calendar: CalendarState;
  watchlist: WatchlistState;
  music: MusicState;
  search: SearchState;
  /** The audio app's search, kept to its library: apart from the app's search and its query. */
  musicSearch: SearchState;
  playback: PlaybackState;
  disc: DiscStoreState;
  /** The audio queue and its engine's state (music, audiobooks). */
  audio: AudioState;
  live: LiveState;
  /** Plugin screens and surfaces: documents, pages, actions in flight and alerts (records live in `screens.records`). */
  screens: ScreensState;
  appearance: Loadable<AppearanceModel>;
  reminders: RemindersState;
  /** The trailer preview playing now. */
  previews: PreviewState;
  /** This device's player settings: the streaming cap on each network, and the picture's fit. */
  playerSettings: PlayerSettingsState;
  /** Remembered per-series audio and subtitle choices on this device, keyed by (server, viewer, show). */
  seriesTracks: SeriesTracksState;
  /** The viewer's order and hidden libraries for the navigation on this device, keyed by (server, viewer). */
  libraryOrders: LibraryOrdersState;
  /** The tab and sort each viewer last chose in each library on this device, keyed by (server, viewer, library). */
  libraryViews: LibraryViewsState;
  /** The zoom, filter and named Guide each viewer last chose in the Live TV guide on this device, keyed by (server, viewer). */
  guideViews: GuideViewsState;
  /** Offline original-file downloads and their progress outbox (iPhone and iPad). */
  downloads: DownloadsState;
}

export interface VelaOptions extends VelaPlatform {
  /** The skin renderer this app draws; built-in documents needing a newer one are not offered. */
  rendererVersion: number;
}

export interface Vela {
  getState(): VelaState;
  subscribe(listener: () => void): () => void;
  /** Settle the session (redeem a sign-in link, validate what is stored), then read the server list
   * and the server's public appearance. */
  start(): Promise<void>;
  /** The display's locale, time zone and offset; labels read afterwards use it. */
  setLocale(context: LocaleContext): void;
  /** The player's capabilities changed (a new engine, an output change): servers are told again. */
  setMedia(media: MediaCapabilities): void;
  refreshOwnerFeatures(): Promise<void>;
  /** What this client declares it can play (as negotiated with servers), once the player has said. */
  client(): Promise<ClientCapabilities>;
  /** The width artwork is sized for; reads after this use it. */
  setArtWidth(width: number): void;
  auth: Auth;
  servers: Servers;
  home: Home;
  catalogue: Catalogue;
  /** The surface on show (Home, a library's recommended rows) and its quiet read as the viewer returns. */
  ambient: Ambient;
  rows: Rows;
  search: Search;
  /** The audio app's search (scopeTo its library), answering in `musicSearch`. */
  musicSearch: Search;
  playback: Playback;
  diagnostics: Diagnostics;
  disc: Disc;
  live: Live;
  screens: Screens;
  appearance: Appearance;
  reminders: Reminders;
  receipts: Receipts;
  previews: Previews;
  playlists: Playlists;
  calendar: Calendar;
  music: Music;
  media: Media;
  audio: Audio;
  playerSettings: PlayerSettings;
  seriesTracks: SeriesTracks;
  libraryOrders: LibraryOrders;
  libraryViews: LibraryViews;
  guideViews: GuideViews;
  downloads: Downloads;
}

const initialState: VelaState = {
  auth: initialAuth,
  titleFeedback: { hidden: new Set(), revision: 0 },
  servers: initialServers,
  home: initialHome,
  ownerFeatures: ownerFeatures(),
  libraries: idle(),
  titles: {},
  related: {},
  rows: {},
  library: {},
  collections: {},
  children: {},
  playlists: initialPlaylists,
  calendar: initialCalendar,
  watchlist: initialWatchlist,
  music: initialMusic,
  search: initialSearch,
  musicSearch: initialSearch,
  playback: initialPlayback,
  disc: initialDisc,
  audio: initialAudio,
  live: initialLive,
  screens: initialScreens,
  appearance: idle(),
  reminders: initialReminders,
  previews: initialPreviews,
  playerSettings: initialPlayerSettings,
  seriesTracks: initialSeriesTracks,
  libraryOrders: initialLibraryOrders,
  libraryViews: initialLibraryViews,
  guideViews: initialGuideViews,
  downloads: initialDownloads,
};

/** Art widths come in steps, so a window resized by a few pixels reads the same images; never wider than 4K. */
const ART_STEP = 320;
const MAX_ART_WIDTH = 3840;
const bucket = (width: number) => Math.min(MAX_ART_WIDTH, Math.max(ART_STEP, Math.ceil(width / ART_STEP) * ART_STEP));

export function createVela(options: VelaOptions): Vela {
  const secretsAvailable = options.secrets.canStore;
  const box = new StateBox<VelaState>(secretsAvailable === undefined ? initialState
    : { ...initialState, auth: { ...initialState.auth, secretsAvailable } });
  const session = new Session(options, next => box.update('ownerFeatures', current =>
    next.favoritesAllowed === current.favoritesAllowed && next.playlistsAvailable === current.playlistsAvailable
      && next.calendarAvailable === current.calendarAvailable && next.watchlistAvailable === current.watchlistAvailable
      && next.clientDiagnostics?.available === current.clientDiagnostics?.available
      && next.clientDiagnostics?.maxBytes === current.clientDiagnostics?.maxBytes
      && next.clientDiagnostics?.minIntervalSeconds === current.clientDiagnostics?.minIntervalSeconds ? current : next));
  session.setRelocator(new PlexRelocator(box, session));
  let artWidth = bucket(options.artWidth);
  const width = () => artWidth;
  const disc = new Disc(box, session);
  const downloads = new Downloads(box, session, options);
  const auth = new Auth(box, session, options, downloads);
  const servers = new Servers(box, session, options, downloads);
  const previews = new Previews(box, session);
  const home = new Home(box, session, width);
  const catalogue = new Catalogue(box, session, width, {}, (id, change) => {
    if (id && change) home.changed(id, change);
    void home.refresh('mutation');
  }, options.trailerEmbed === true, options.clientLaunch, home);
  const playlists = new Playlists(box, session, width);
  const music = new Music(box, session, width);
  // Library views hear of a forgotten server first: one that cannot be reset stops the removal
  // before any other store has dropped what it holds.
  const libraryViews = new LibraryViews(box, session);
  const guideViews = new GuideViews(box, session);
  const seriesTracks = new SeriesTracks(box, session);
  const search = new Search(box, session, width, SEARCH_INTERVAL_MS, 'search', catalogue.progressCard, () => home.blockedLibraryIds());
  const musicSearch = new Search(box, session, width, SEARCH_INTERVAL_MS, 'musicSearch', catalogue.progressCard, () => home.blockedLibraryIds());
  const publishProgress = (watched: Parameters<Catalogue['watched']>[0], media?: MediaClass) => {
    if (!catalogue.watched(watched)) return false;
    home.watched(watched, reconcilesHome(media));
    search.refreshProgress();
    musicSearch.refreshProgress();
    return true;
  };
  const diagnostics = new Diagnostics(session);
  const playback = new Playback(
    box,
    session,
    publishProgress,
    (watched, media) => {
      catalogue.reconcile(watched, saved => {
        if (publishProgress(saved, media) && reconcilesHome(media)) void home.reconcile(saved);
      });
      if (!watched.pending && reconcilesHome(media)) void home.reconcile(watched);
    },
    seriesTracks,
    downloads,
    options.markPlayStart,
    options.streamingPlaybackEvents,
    options.playbackPreferences,
    diagnostics.ring,
  );
  const reminders = new Reminders(box, session);
  const appearance = new Appearance(box, session, options.rendererVersion, options.page?.origin, undefined, reminders);
  const audio = new Audio(box, session, playback);
  const receipts = new Receipts(session);
  const closeDisc = session.beforeEndSession;
  session.beforeEndSession = async connection => {
    await closeDisc?.(connection);
    if (connection.record.id === session.servers.read().selectedId) await receipts.flush();
  };
  session.beforeViewerChange = async () => {
    playback.cancelSilentSource();
    if (session.hasServer()) await session.beforeEndSession?.(session.selected());
    await audio.stop();
    await playback.stop();
    await receipts.flush();
  };
  audio.setContinuation(id => music.continuation(id));
  const screens = new Screens(box, session, options.rendererVersion);
  const vela: Vela = {
    refreshOwnerFeatures: async () => {
      if (box.get().auth.phase === 'signed-in') await session.refreshOwnerFeatures();
    },
    getState: box.get,
    subscribe: box.subscribe,
    async start() {
      if (secretsAvailable !== false) void servers.migrateCompatibility().catch(() => {});
      await Promise.all([auth.start(), downloads.hydrate()]);
      const serverStatus = servers.refresh().catch(() => {});
      if (box.get().auth.phase === 'offline') { await serverStatus; return; }
      await Promise.all([serverStatus, appearance.load()]);
    },
    setLocale(context) {
      setLocale(JSON.stringify(context));
    },
    setMedia(media) {
      if (secretsAvailable === false) return;
      session.setMedia(media);
      previews.setClient(session.client);
    },
    client: () => session.declared(),
    setArtWidth(next) {
      artWidth = bucket(next);
    },
    auth,
    servers,
    home,
    catalogue,
    ambient: new Ambient(home, catalogue),
    playlists,
    calendar: new Calendar(box, session),
    music,
    rows: new Rows(box, session, width, row => home.resolveRow(row), undefined, () => home.libraryTrust(), id => home.openedFromHome(id)),
    search,
    musicSearch,
    playback,
    diagnostics,
    disc,
    live: new Live(box, session, playback),
    screens,
    appearance,
    reminders,
    receipts,
    previews,
    media: new Media(box, session, width, () => void home.refreshProgress()),
    audio,
    playerSettings: new PlayerSettings(box, session),
    seriesTracks,
    libraryOrders: new LibraryOrders(box, session),
    libraryViews,
    guideViews,
    downloads,
  };
  // Vela's own pages read `vela.*` sources through these same stores and the active server.
  screens.attachLocal(vela, { ready: () => session.ready(), features: () => session.features });
  return vela;
}
export type { GuideModel };
