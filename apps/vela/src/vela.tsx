import { ConfirmActionContext, ConfirmDialog, useConfirmationRequests } from '@vela/skin/src/widgets/common/confirm';
import { documentScale } from '@vela/skin/src/css';
import { titleFrameRoom } from '@vela/skin/src/resolve/vela-base/title-layout';
import type { DiagnosticPlayback } from '@vela/protocol/types';
import { nativeCollections } from '@vela/collection-native';
import { tileArtwork } from './tile-artwork';
import { useKeyboardInset } from '@vela/skin/src/keyboard-viewport';
import { SearchHistoryProvider } from './search-history';
import { searchHistoryKey } from './search-history-data';
import { useSearchHistory } from '@vela/skin/src/widgets/search/search-choices';
import { allowsOfflineRoute, isPlayableDownload, opensMediaPage, searchServers } from '@vela/core';
import { appearanceAsset, installedDigest, installedDocumentInSteps, chosenSkin, packDocument } from '@vela/skin/src/installed';
import type { SkinDocument } from '@vela/protocol/skin';
// The app's state for its routes: the core store (sessions, servers, catalogue, search, playback,
// live TV) under core's provider, the built-in skin documents, and the host each route draws
// with (the active document, the view state documents read, and what presses do). A signed-out
// server sends the viewer to /sign-in.
import { useNavigationContainerRef, usePathname, useRootNavigationState } from 'expo-router';
import { routeOwner } from './return-to';
import { homeReset, focusedRouteKey, shouldResetRoute } from './route-session';
import { router } from './router';
import { createContext, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, Dimensions, Platform } from 'react-native';
import { createVela, homeHiddenLibraries, sendKeepalive, stopSessionsOnPageHide, type UnloadRequest, type Vela as Store, type VelaState } from '@vela/core';
import { VelaProvider as StoreProvider, useVelaState } from '@vela/core/react';
import { VelaPlayer, VelaPlayerView } from '@vela/player';
import { useFold } from '@vela/fold';
import {
  loadFonts,
  RENDERER_VERSION,
  type ResolvedDocument,
  type RouteName,
  type SkinHost,
  type Viewport,
} from '@vela/skin';
import { devicePlatform } from '@vela/skin/src/screen/platform';
import { prepareDocument } from '@vela/skin/src/resolve';
import { isTvFormFactor } from '@vela/skin/src/tv-focus';
import { searchPosterWidth } from '@vela/skin/src/widgets/search/artwork';
import { AppViewportContext, HostContext } from '@vela/skin/src/host';
import { focusElement } from '@vela/skin/src/escape';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { PlexProfileDialog, ServersProvider } from '@vela/skin/src/widgets/auth';
import { LiveProvider, useLiveBindings } from '@vela/skin/src/widgets/guide';
import { NativeList } from '../../../modules/vela-list/src';
import { NativeListContext, NativeMixedListContext } from '@vela/skin/src/native-list';
import { GuideRowDrawing, PagePaintSurface, writeGuideTrace } from '@vela/guide-native';
import { useGuideSurface } from './data/guide-surface';
import { setGuideTraceSink } from '@vela/core';
import { useBackHeld } from '@vela/skin/src/menu-key';
import { useDispatcher } from './actions';
import { adjacentSeasonIds, warmSeasons } from './detail-season';
import { ViewerPicker } from './viewer-picker';
import { useModalClose } from '@vela/skin/src/widgets/common/use-modal-close';
import { useViewerPrompt } from './viewer-prompt';
import { navigatorPadsSystemBars, NO_INSETS, useViewportFrame } from './screen-insets';
import { config } from './data/config';
import { parityAudioSpec, startParityAudio } from './parity';
import { setQuietPlayback } from '@vela/skin/src/quiet-playback';
import {
  MultiFramePreviewHost,
  PreviewBadge,
  previewHostUrl,
  previewReturnPath,
  startPreview,
  usePreviewReload,
  usePreviewSkinDocument,
} from './screen-preview';

// A lab or development build (a pinned server on a device, start routes, or __DEV__) never starts
// playback with sound: it may open a channel or multiview on launch on a shared TV.
setQuietPlayback(__DEV__ || !!config.startRoutes || (Platform.OS !== 'web' && !!config.server));
import { aboutApp, exitConfirmationRequired, hasPlayerPointer, listenWebHandoff, platform, primaryInput, rootBackLeavesApp, screenArtWidth, subscribePrimaryInput } from './data/platform';
import { documentPixelScale } from './document-viewport';
import { tvInterfaceMultiplier, type TvInterfaceSize, responsiveWidth } from '@vela/skin/src/tv-pixel-scale';
import { readInterfaceSize, saveInterfaceSize } from './interface-size';
import { APP_FONTS, assetSource, DOCUMENTS, initialDocument } from './documents';
import { resolveSearchArtwork } from './asset-source';
import { ExitConfirmation, useExitPreference } from './exit-confirmation';
import { pickMusicImportFiles } from './data/music-import-picker';
import { preferences } from './data/preferences';
import { watchViewerVisibility } from './data/viewer-visibility';
import { foregroundViewerStream, viewerEventsPlaybackBusy } from './viewer-event-playback';

/** Device-wide download preferences (Wi-Fi only, storage cap). */
export const DOWNLOAD_SETTINGS = 'downloads.settings';
import { usePlayerSettings } from './player-settings';
import { useAppSettingsSync } from './app-settings-sync';
import { useSeriesTracks } from './series-tracks';
import { useLibraryOrders } from './library-orders';
import { useLibraryViews } from './library-views';
import { useGuideViews } from './guide-views';
import { CALENDAR_DESTINATION, canManageLibraries, isLiveDestination, rowAsRead, rowLink, shownHeroes } from './navigation';
import { AppearancePicker } from './picker';
import { AddToPlaylist } from './playlists/add-to-playlist';
import { useLast } from '@vela/skin/src/presence';

const SKIN_PREFERENCE = 'skin';
import { authArt } from './auth-art';
import { createEnvironmentReader, ROUTE_CACHE_LIMIT } from './env';
import { appRenderTier } from './render-tier';
import { WatchFeedbackProvider } from '@vela/skin/src/widgets/watch-feedback';
import { wireLocalSources } from './local-sources';
import { useCanVisualize } from './visualizer/availability';
import { useMediaAccess } from './media-access';
import { useLiveController } from './live';
import { useMultiviewController } from './multiview';
import { MultiviewProvider, useMultiview } from '@vela/skin/src/widgets/multiview';
import { LaunchGate } from './launch';
import { OpenOnLaunch, useLaunchSettings } from './open-on-launch';
import { openLiveTv, useLiveTvEntry } from './live-tv-entry';
import { launchReady, fontLoadRevision } from './launch-state';
import { usePreviewActivity } from './use-preview-activity';
import { Previews } from './previews';
import { createHostStateSelector } from './host-state';
import { canPollOwnerFeatures, OWNER_FEATURE_POLL_MS } from './owner-feature-poll';
import { useViewState } from './view-state';
import { actionHref, webHref } from './action-href';
import { useTvRemoteSearch } from './tv-remote-search';
import { SystemSearchOpener } from './system-search-opener';
import { searchAccount, viewerSettled } from './system-search';
import { useSearchAddress } from './use-search-address';
import { pageTitle } from './page-title';
import { prefetchLibrary, prefetchLibrariesWhenIdle } from './browse/prefetch';
import { libraryOpenParams } from './browse/library-query';
import { screenOf, screenPath } from './plugin-screens';
import { useTopShelf } from './top-shelf';

export interface Vela {
  /** The core store, for its actions (`vela.store.auth.signIn`, …). */
  store: Store;
  /** The host a route draws with once a document and the initial fonts are ready. */
  host(route: RouteName, entry: string, library?: string, options?: { modal?: boolean }): SkinHost | null;
  doc: ResolvedDocument | null;
  docError: string | null;
  safeArea: typeof NO_INSETS;
  setWatchReady(ready: boolean): void;
  viewerReady: boolean;
  launchSettings: ReturnType<typeof useLaunchSettings>;
  interfaceSize?: { value: TvInterfaceSize; set(size: TvInterfaceSize): void };
  viewport: Viewport;
  liveTvEntry: ReturnType<typeof useLiveTvEntry>;
  viewerPrompt: ReturnType<typeof useViewerPrompt>;
  /** A title's page is on screen (a title or watch route): its details are read and kept current
   * while partial. Call the returned function when it leaves. */
  openTitle(id: string, onOpened?: () => void): () => void;
  openViewerPicker(): void;
  /** The server pack's stage art for the signed-out page, as document image paths ('' for none). */
  authArt: { backdrop: string; wordmark: string; name?: string };
}

const VelaContext = createContext<Vela | null>(null);

export function useVela(): Vela {
  const vela = useContext(VelaContext);
  if (!vela) throw new Error('useVela outside <VelaProvider>');
  return vela;
}


/** A screen's padding for the safe area at its sides, filled with the active document's page.
 * Documents lay out between the side insets (AppHost gives them that width), so the padding is
 * applied once, by every screen, rather than by each document's gutters. */
export function useSideInsets(): { paddingLeft: number; paddingRight: number; backgroundColor: string } {
  const app = useContext(VelaContext);
  const { left, right } = app?.safeArea ?? NO_INSETS;
  const block = app?.doc?.document.ui;
  const page = useMemo(() => resolveUi(block).page, [block]);
  return useMemo(() => ({ paddingLeft: left, paddingRight: right, backgroundColor: page }), [left, right, page]);
}

/** The About line's app facts: fixed for the life of the bundle. */
const ABOUT_APP = aboutApp();

/** Routes a signed-out viewer may stay on. */
const SIGNED_OUT_ROUTES = ['/sign-in', '/connect', '/sign-in-preview'];
/** Apple TV: the system's in-app search opens Search (system-search.ts). */
const appleTv = Platform.OS === 'ios' && Platform.isTV;
if (writeGuideTrace) setGuideTraceSink(writeGuideTrace);

/**
 * The core store belongs to the JavaScript runtime, not to a mount of the app's tree. On Android,
 * Back out of the app destroys its Activity but keeps the process and the runtime, and opening it
 * again mounts the tree anew: it finds the same store (the session, the sign-in, the queue that is
 * still playing) rather than starting a second one beside the first, which nothing would stop.
 */
let runtime: { boot: ReturnType<typeof platform>; store: Store } | undefined;
/** Stores whose session has been settled (`start`): once each, however often the tree mounts. */
const started = new WeakSet<Store>();

function runtimeStore(): NonNullable<typeof runtime> {
  if (!runtime) {
    const boot = platform();
    runtime = { boot, store: createVela({
      ...boot,
      // A host without the reader and audio integrations (Vega) only offers the other experiences.
      libraryExperiences: boot.libraryExperiences ?? { read: false, listen: false },
      clientLaunch: boot.clientLaunch ?? false,
      rendererVersion: RENDERER_VERSION,
    }) };
    // Vela's own pages: bundled documents and the device settings their vela.* sources read.
    wireLocalSources(runtime.store);
    // A closed or reloaded tab, or a page navigated away, stops its playback at the server.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const { disc, playback } = runtime.store;
      const stopOnUnload = (send: (request: UnloadRequest) => void) => {
        disc.closeOnUnload(send);
        return playback.stopOnUnload(send);
      };
      stopSessionsOnPageHide(window, { stopOnUnload });
      // Desktop shells can wait for the requests before disposing their WebView.
      window.addEventListener('vela-window-closing', event => {
        const waitUntil = (event as CustomEvent<{ waitUntil(work: Promise<void>): void }>).detail?.waitUntil;
        if (typeof waitUntil === 'function') stopOnUnload(request => waitUntil(sendKeepalive(request)));
      });
    }
  }
  return runtime;
}

export function VelaProvider({ children }: { children: ReactNode }) {
  const [{ boot, store }] = useState(runtimeStore);
  // Development: probes (tools/perf/screen-record-push.ts) push records through the real store.
  if (__DEV__ && typeof globalThis !== 'undefined') (globalThis as { __velaStore?: unknown }).__velaStore = store;
  const [consoleUrl, setConsoleUrl] = useState(boot.page?.consoleUrl);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<Omit<DiagnosticPlayback, 'at'>>).detail;
      const context = store.playback.diagnosticContext();
      if (!context.sessionId || context.sessionId !== detail.sessionId) return;
      store.diagnostics.ring.playback({ ...context, ...detail });
      store.diagnostics.ring.log('warn', detail.renditions ? 'adaptive VOD recovery' : 'media recovery', JSON.stringify(detail));
    };
    window.addEventListener('vela:playback-recovery', receive);
    return () => window.removeEventListener('vela:playback-recovery', receive);
  }, [store]);
  useEffect(() => {
    if (!started.has(store)) {
      started.add(store);
      // A Studio preview (screen-preview.tsx) enters preview mode before bootstrap is read.
      startPreview(store);
      void start(store);
    }
    return listenWebHandoff(link => {
      setConsoleUrl(link.consoleUrl);
      if (link.code !== undefined) void store.auth.signInWithWebCode(link.code).then(signedIn => {
        if (!signedIn) return;
        if (link.item) router.replace({ pathname: '/title/[id]', params: { id: link.item } });
        else router.replace((previewReturnPath() ?? '/') as never);
      });
    });
  }, [store]);
  useEffect(() => {
    let revision = 0;
    if (!VelaPlayer.onCapabilitiesChanged) return;
    const refresh = () => {
      const current = ++revision;
      void VelaPlayer.capabilities().then(media => {
        if (current === revision) store.setMedia(media);
      }).catch(() => {});
    };
    const unsubscribe = VelaPlayer.onCapabilitiesChanged(refresh);
    // The key window may have appeared between the bootstrap probe and this subscription.
    refresh();
    return () => { revision++; unsubscribe(); };
  }, [store]);
  usePreviewReload(store);
  const hostPreviewUrl = previewHostUrl();
  if (Platform.OS === 'web' && hostPreviewUrl) {
    return (
      <StoreProvider vela={store}>
        <MultiFramePreviewHost previewUrl={hostPreviewUrl} />
      </StoreProvider>
    );
  }
  return (
    <StoreProvider vela={store}>
      <AppProvider store={store} consoleUrl={consoleUrl}>{children}</AppProvider>
    </StoreProvider>
  );
}

/** Settle the session; a development or lab build may then sign in from its configuration. */
async function start(store: Store): Promise<void> {
  await store.start();
  const item = store.auth.takeStartupHandoffItem();
  if (item) router.replace({ pathname: '/title/[id]', params: { id: item } });
  const auth = store.getState().auth;
  if (config.user && config.password && auth.phase === 'signed-out' && auth.serverKind === 'ether') {
    await store.auth.signIn(config.user, config.password);
  }
}

function AppProvider({ store, children, consoleUrl }: { store: Store; children: ReactNode; consoleUrl?: string }) {
  useLayoutEffect(() => watchViewerVisibility(away => store.playback.setViewerVisible(!away)), [store]);
  const GuideSurface = useGuideSurface();
  // Pages and the player subscribe to their own values; player ticks must not
  // redraw the shell and every retained catalogue section behind the video.
  const selectHostState = useMemo(createHostStateSelector, []);
  const state = useVelaState(selectHostState);
  const { auth, servers } = state;
  const signedIn = auth.phase === 'signed-in';
  useMediaAccess(store, signedIn ? auth.revision : null);
  usePlayerSettings(store);
  useAppSettingsSync(store);
  useSeriesTracks(store);
  useLibraryOrders(store);
  useLibraryViews(store);
  useGuideViews(store);
  const { controller: live, pending: liveSettling } = useLiveController(store, signedIn ? auth.revision : null,
    state.home.value?.liveAvailable, GuideSurface?.rowBudgetMs);
  const livePending = liveSettling || auth.phase === 'starting' || auth.phase === 'redeeming';
  const multiview = useMultiviewController(store, signedIn ? auth.revision : null, live);
  const remindersAvailable = state.ownerFeatures.liveRemindersAvailable === true;
  const playbackBusy = useRef(false);
  const viewerStream = useRef<ReturnType<typeof foregroundViewerStream> | undefined>(undefined);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const changed = () => {
      const next = viewerEventsPlaybackBusy(store.getState().playback, live?.view().tile.plan, multiview?.controller.view().tiles);
      if (next === playbackBusy.current) return;
      playbackBusy.current = next;
      viewerStream.current?.setPlaybackBusy(next);
    };
    const unsubscribe = store.subscribe(changed);
    const unwatchLive = live?.subscribe(changed);
    const unwatchMultiview = multiview?.controller.subscribe(changed);
    changed();
    return () => { unsubscribe(); unwatchLive?.(); unwatchMultiview?.(); };
  }, [store, live, multiview]);
  useEffect(() => {
    if (!signedIn) return;
    const stream = viewerStream.current = foregroundViewerStream(() => store.appearance.follow(), remindersAvailable);
    stream.setPlaybackBusy(playbackBusy.current);
    const unwatch = watchViewerVisibility(away => stream.setVisible(!away));
    return () => { unwatch(); stream.setVisible(false); viewerStream.current = undefined; };
  }, [store, signedIn, auth.revision, remindersAvailable]);
  useRouteSession(state);
  // Home reads on a shelf whose titles are all hidden by itself; a change of hidden libraries asks it too.
  const hidden = homeHiddenLibraries(state);
  useTopShelf(auth, state.home, state.playerSettings.episodeSpoilers, hidden);
  useEffect(() => store.home.readOnHidden(), [hidden, store]);

  useEffect(() => {
    if (!signedIn) return;
    void store.home.ensure();
    store.home.ensureLibraries();
  }, [store, signedIn, state.home.load, state.libraries.load]);
  // Once home has drawn, read the first libraries' first pages while the app is idle, so their
  // first visit draws at once.
  const homeReady = signedIn && state.home.load === 'ready';
  useStartRoutes(homeReady);
  useEffect(() => {
    const spec = homeReady ? parityAudioSpec() : null;
    if (spec) startParityAudio(store, spec);
  }, [store, homeReady]);
  const libraryIds = (state.libraries.value ?? []).filter(library => library.kind !== 'live').map(library => library.id).join(',');
  useEffect(() => {
    if (!homeReady || !libraryIds) return;
    return prefetchLibrariesWhenIdle(store, libraryIds.split(','));
  }, [store, homeReady, libraryIds, auth.revision]);

  const manageLibraries = canManageLibraries(auth);
  const serverSwitch = useMemo(
    () => ({ servers, actions: store.servers, brandingName: state.appearance.value?.branding?.name, consoleUrl, openConnect: () => router.push('/connect'),
      ...(state.downloads.supported ? { openDownloads: () => router.push('/downloads') } : {}),
      ...(manageLibraries ? { openLibraries: () => router.push('/libraries') } : {}),
    }),
    [servers, store, state.appearance.value?.branding?.name, consoleUrl, state.downloads.supported, manageLibraries],
  );

  // The providers wrap the app whether or not they have a value: wrapping on sign-in would remount
  // every route under them (a watch route would start its session again).
  return (
    <NativeListContext.Provider value={NativeList}>
      {/* On Apple TV the remote's focus gets into a native list neither from React's controls nor in a modal. */}
      <NativeMixedListContext.Provider value={Platform.OS === 'ios' && Platform.isTV ? undefined : NativeList}>
        <LiveProvider controller={live} pending={livePending} Player={VelaPlayerView}
          nativeFirstPicture={Platform.OS === 'android' && Platform.isTV} GuideRow={GuideRowDrawing} GuideSurface={GuideSurface}>
          <MultiviewProvider value={multiview}>
            <ServersProvider value={signedIn ? serverSwitch : null}>
              <SearchHistoryProvider>
                <AppHost store={store} state={state} live={live}>{children}</AppHost>
              </SearchHistoryProvider>
            </ServersProvider>
          </MultiviewProvider>
        </LiveProvider>
      </NativeMixedListContext.Provider>
    </NativeListContext.Provider>
  );
}

/** A lab build's configured routes, opened once home is ready (config.startRoutes). */
let startRoutesOpened = false;
function useStartRoutes(homeReady: boolean): void {
  useEffect(() => {
    if (!homeReady || !config.startRoutes || startRoutesOpened) return;
    startRoutesOpened = true;
    String(config.startRoutes).split("|").filter(Boolean).forEach((route: string, n: number) => {
      setTimeout(() => router.push(route as never), 1500 + n * 7000);
    });
  }, [homeReady]);
}

/** A signed-out server's viewer goes to its sign-in page; nothing else draws for them. */
function offlineAccess(state: VelaState, pathname: string): boolean {
  if (SIGNED_OUT_ROUTES.includes(pathname)) return true;
  const { downloads, auth } = state;
  // Signed out after the server refused the session, the viewer's kept downloads still play.
  const waitingForSignIn = auth.phase === 'signed-out' && downloads.items.some(item => item.awaitingSignIn && isPlayableDownload(item));
  return downloads.supported && downloads.hydrated && (!!auth.viewerId || waitingForSignIn) &&
    allowsOfflineRoute(auth.phase, pathname, id => downloads.items.some(item => item.titleId === id && isPlayableDownload(item)), waitingForSignIn);
}

function useRouteSession(state: VelaState): void {
  const { auth } = state;
  const { phase, serverId } = auth;
  const pathname = usePathname();
  const navigation = useNavigationContainerRef();
  const navigationState = useRootNavigationState();
  const key = focusedRouteKey(navigationState);
  const currentOwner = routeOwner(auth);
  const lastViewer = useRef<{ serverId: string; owner: string } | undefined>(undefined);
  const lastServer = useRef('');
  const serverChanged = useRef(false);
  // Browser Back can restore a snapshot even after the in-app stack was reset.
  const visit = useRef(0);
  const visited = useRef(new Map<string, number>());
  const sequence = useRef(0);
  const allowed = offlineAccess(state, pathname);
  const waiting = (phase === 'offline' || phase === 'signed-out') && state.downloads.supported && !state.downloads.hydrated;

  useLayoutEffect(() => {
    if (serverId !== lastServer.current && lastServer.current) serverChanged.current = true;
    lastServer.current = serverId;
    if (phase !== 'signed-in' || !key || !currentOwner) return;
    const previous = lastViewer.current;
    const routeVisit = visited.current.get(key);
    const reset = homeReset(navigationState, sequence.current);
    if (!reset) return;
    sequence.current = reset.payload.routeKeySeq;
    lastViewer.current = { serverId, owner: currentOwner };
    if (shouldResetRoute(previous?.owner, currentOwner, serverChanged.current, routeVisit, visit.current)) {
      if (serverChanged.current || previous?.owner !== currentOwner) visit.current++;
      serverChanged.current = false;
      // Replace the entire sections navigator before queued route restores can use its state.
      navigation.dispatchSync(reset);
    } else {
      if (!SIGNED_OUT_ROUTES.includes(pathname)) visited.current.set(key, visit.current);
    }
  }, [currentOwner, key, navigation, navigationState, pathname, phase, serverId]);

  useEffect(() => {
    if (!waiting && (phase === 'signed-out' || phase === 'offline') && !allowed) {
      const search = Platform.OS === 'web' ? window.location.search : '';
      const previous = lastViewer.current;
      const owner = previous?.serverId === serverId ? previous.owner : currentOwner;
      router.replace({ pathname: '/sign-in', params: {
        returnTo: `${pathname}${search}`, returnToServer: serverId, returnToOwner: owner,
      } });
    }
  }, [phase, pathname, allowed, waiting, serverId, currentOwner]);
}

interface AppHostProps {
  store: Store;
  state: VelaState;
  live: ReturnType<typeof useLiveController>['controller'];
  children: ReactNode;
}

/** The active document and the hosts routes draw with. Inside LiveProvider, so env.live reads it. */
function AppHost({ store, state, live, children }: AppHostProps) {
  const { width: windowWidth, height: windowHeight, safeArea, headerTop } = useViewportFrame();
  const height = Math.max(0, windowHeight - useKeyboardInset());
  // Screens are padded by the side insets (useSideInsets): a document lays out in the width between
  // them, and its env(safe-area-inset-left/right) is then zero. A phone's notch in landscape, or the
  // Dynamic Island on the right edge of an unfolded iPhone, never covers a control.
  const width = windowWidth - safeArea.left - safeArea.right;
  const insets = useMemo(() => ({ top: safeArea.top, right: 0, bottom: safeArea.bottom, left: 0 }), [safeArea.top, safeArea.bottom]);
  // The guide reads its own controller. Let its input update before a listings
  // response propagates the live vocabulary through the whole app host.
  const pathname = usePathname();
  const liveView = useDeferredValue(useLiveBindings(!live?.budgetedGuide || pathname !== '/live'));
  const multiviewContext = useMultiview();
  const { focused: previewActive, foreground: previewForeground } = usePreviewActivity(pathname);
  useLayoutEffect(() => live?.setAmbientAllowed(previewActive, previewForeground), [live, previewActive, previewForeground]);
  const heroPreviewing = state.previews.heroId !== '' && state.previews.url !== '';
  const view = useViewState(held => shownHeroes(state, held).map(card => card.id), state.search.query, heroPreviewing, pathname === '/');
  const searchHistory = useSearchHistory();
  const previousSearch = useRef({ query: state.search.query, kind: state.search.kind, library: state.search.library, pathname, scope: searchHistoryKey(state.servers.selectedId, state.auth.viewerId || state.auth.viewer), blockedQuery: undefined as string | undefined });
  useEffect(() => {
    const previous = previousSearch.current;
    const scope = searchHistoryKey(state.servers.selectedId, state.auth.viewerId || state.auth.viewer);
    if (previous.scope !== scope) {
      previousSearch.current = { query: state.search.query, kind: state.search.kind, library: state.search.library, pathname, scope, blockedQuery: state.search.query || undefined };
      return;
    }
    if (previous.blockedQuery !== undefined) {
      if (state.search.query === previous.blockedQuery) return;
      previousSearch.current = { query: state.search.query, kind: state.search.kind, library: state.search.library, pathname, scope, blockedQuery: undefined };
      return;
    }
    if (previous.query.trim() && (!state.search.query.trim() || (previous.pathname === '/search' && pathname !== '/search'))) {
      searchHistory?.remember({ query: previous.query, kind: previous.kind, library: previous.library });
    }
    previousSearch.current = { query: state.search.query, kind: state.search.kind, library: state.search.library, pathname, scope, blockedQuery: undefined };
  }, [pathname, state.servers.selectedId, state.auth.viewerId, state.auth.viewer, state.search.query, state.search.kind, state.search.library, searchHistory]);
  const [docIndex, setDocIndex] = useState(initialDocument);
  /** Whether the viewer chose the document (`?skin=`, the picker); else the server's default applies. */
  const [picked, setPicked] = useState(() => DOCUMENTS[initialDocument()]?.id !== DOCUMENTS[0]?.id);
  const [fontRevision, updateFontLoad] = useReducer(fontLoadRevision, 0);
  const [watchReady, setWatchReady] = useState(false);
  const launchSettings = useLaunchSettings();
  const liveTvEntry = useLiveTvEntry();
  const pathOnShow = useRef(pathname);
  pathOnShow.current = pathname;
  const chooseLiveTv = useCallback(() => openLiveTv(live, liveTvEntry.value, () => pathOnShow.current), [live, liveTvEntry]);
  const fontsReady = fontRevision > 0;
  const nativeFontRevision = Platform.OS === 'web' ? undefined : fontRevision;
  const origin = state.servers.list.find(s => s.selected)?.origin ?? '';
  // Open menus and panels belong to the viewer and sign-in state they were opened in.
  const { resetFlags } = view;
  const session = `${state.auth.phase === 'signed-in'}|${routeOwner(state.auth)}|${origin}`;
  useEffect(() => resetFlags(), [session, resetFlags]);
  useEffect(() => { void store.receipts.flush(); }, [store, pathname]);
  useEffect(() => {
    if (Platform.OS === 'web') {
      const hidden = () => { if (document.hidden) void store.receipts.flush(); };
      const hide = (event: PageTransitionEvent) => {
        if (event.persisted) void store.receipts.flush();
        else store.receipts.flushOnUnload();
      };
      document.addEventListener('visibilitychange', hidden);
      window.addEventListener('pagehide', hide);
      return () => {
        document.removeEventListener('visibilitychange', hidden);
        window.removeEventListener('pagehide', hide);
      };
    }
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') void store.receipts.flush();
    });
    return () => subscription.remove();
  }, [store]);

  const appearance = state.appearance.value;
  const [assetData, setAssetData] = useState<Record<string, string>>({});
  const [installed, setInstalled] = useState<SkinDocument[]>([]);
  const preferenceKey = `${SKIN_PREFERENCE}.${origin}.${state.auth.viewerId || state.auth.viewer}`;
  const [choice, setChoice] = useState(() => preferences.get(preferenceKey) || preferences.get(SKIN_PREFERENCE) || (picked ? DOCUMENTS[docIndex]!.id : ''));
  useEffect(() => { setChoice(preferences.get(preferenceKey) || preferences.get(SKIN_PREFERENCE) || ''); }, [preferenceKey]);
  useEffect(() => {
    void store.appearance.load();
    try { store.downloads.loadSettings(JSON.parse(preferences.get(DOWNLOAD_SETTINGS) || 'null')); } catch { /* defaults */ }
    const revalidateScreens = () => {
      if (store.getState().auth.phase === 'signed-in') void store.screens.revalidateOpenDocuments();
    };
    const foreground = () => Platform.OS === 'web'
      ? document.visibilityState === 'visible' : AppState.currentState === 'active';
    store.screens.setOpeningActive(foreground());
    const active = () => {
      if (!foreground()) return;
      store.screens.setOpeningActive(true);
      store.screens.wakeOpeningRetries();
      void store.appearance.load();
      revalidateScreens();
      if (store.getState().auth.phase === 'offline') void store.auth.retry();
      else {
        void store.downloads.replayProgress();
        // Transfers the network or a closed app interrupted pick up again with fresh credentials.
        void store.downloads.resumeInterrupted();
      }
    };
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') active();
      else store.screens.setOpeningActive(false);
      if (next === 'background') void store.playback.checkpointDownload()?.catch(() => {});
    });
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', () => {
      if (AppState.currentState === 'active') revalidateScreens();
    }) : undefined;
    const progressRetry = setInterval(() => {
      if (AppState.currentState === 'active') void store.downloads.replayProgress();
    }, 30_000);
    const visible = () => {
      if (foreground()) active();
      else store.screens.setOpeningActive(false);
    };
    const pageHidden = () => {
      store.screens.setOpeningActive(false);
      store.appearance.cancelLoad();
      store.home.cancelLiveChannelProbe();
    };
    const pageRestored = (event: PageTransitionEvent) => { if (event.persisted) active(); };
    if (Platform.OS === 'web') {
      window.addEventListener('online', active);
      window.addEventListener('focus', revalidateScreens);
      window.addEventListener('pagehide', pageHidden);
      window.addEventListener('pageshow', pageRestored);
      document.addEventListener('visibilitychange', visible);
    }
    return () => {
      store.screens.setOpeningActive(false);
      subscription.remove();
      focus?.remove();
      clearInterval(progressRetry);
      if (Platform.OS === 'web') {
        window.removeEventListener('online', active);
        window.removeEventListener('focus', revalidateScreens);
        window.removeEventListener('pagehide', pageHidden);
        window.removeEventListener('pageshow', pageRestored);
        document.removeEventListener('visibilitychange', visible);
      }
    };
  }, [store, session]);
  useEffect(() => {
    const abort = new AbortController();
    setInstalled([]);
    const downloads = (appearance?.docs ?? []).filter(ref => !DOCUMENTS.some(d => d.id === ref.id)).map(ref =>
      store.appearance.document(ref.url).then(value => ({ ref, value }), () => null));
    // Keep downloads concurrent but validate one skin at a time. A burst of
    // synchronous viewport resolutions can starve the TV's JS watchdog.
    void (async () => {
      const docs: SkinDocument[] = [];
      for (const download of downloads) {
        const entry = await download;
        if (abort.signal.aborted) return;
        if (!entry) continue;
        const { ref, value } = entry;
        try {
          const known = `skin-resolved.${ref.id}`;
          const digest = installedDigest(JSON.stringify(value) ?? '', RENDERER_VERSION);
          const resolved = preferences.get(known) === digest;
          const doc = await installedDocumentInSteps(value, origin, { resolved, signal: abort.signal });
          if (abort.signal.aborted) return;
          if (doc.id !== ref.id) throw new Error('Skin id mismatch');
          if (!resolved) void preferences.set(known, digest);
          docs.push(doc);
        } catch {
          if (abort.signal.aborted) return;
          console.info('Ignored invalid installed skin', ref.id);
        }
      }
      if (!abort.signal.aborted) setInstalled(docs);
    })();
    return () => abort.abort();
  }, [appearance, origin, store]);
  const documents = useMemo(() => [...DOCUMENTS, ...installed, ...(appearance?.packs ?? []).flatMap(pack => {
    const base = DOCUMENTS.find(d => d.id === pack.engine || (pack.engine === 'cinematic' && d === DOCUMENTS[0]));
    return base && !DOCUMENTS.some(d => d.id === pack.id) ? [packDocument(base, pack)] : [];
  })], [installed, appearance]);
  useEffect(() => {
    let cancelled = false;
    setAssetData({});
    const urls = new Set<string>();
    const visit = (value: unknown) => {
      if (typeof value === 'string') { try { urls.add(appearanceAsset(value, origin)); } catch {} }
      else if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') Object.values(value).forEach(visit);
    };
    visit(installed); visit(appearance?.packs);
    void Promise.all([...urls].map(async url => {
      try {
        const headers = await store.appearance.assetHeaders(url);
        const response = await fetch(url, { headers, redirect: 'error' });
        if (!response.ok) return;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > 8 * 1024 * 1024) return;
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        const type = response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
        if (!cancelled) setAssetData(data => ({ ...data, [url]: `data:${type};base64,${btoa(binary)}` }));
      } catch { /* Unavailable artwork does not prevent the skin from drawing. */ }
    }));
    return () => { cancelled = true; };
  }, [installed, appearance, origin, store]);
  const previewSkin = usePreviewSkinDocument();
  const selectedId = chosenSkin(documents.map(d => d.id), choice, appearance);
  const selectedIndex = documents.findIndex(d => d.id === selectedId);
  const raw = previewSkin ?? documents[selectedIndex]!;
  const packMark = appearance?.packs.find(pack => pack.id === raw.id)?.wordmark;
  const branding = useMemo(() => packMark ? { ...appearance?.branding, wordmark: { url: packMark, width: 240, height: 60 } } : appearance?.branding, [packMark, appearance?.branding]);
  const lastGoodSkin = useRef<ResolvedDocument | null>(null);
  const fold = useFold();
  const folded = fold.posture !== 'flat';
  const platform = devicePlatform();
  // A document's tv styles apply on every ten-foot host (webOS too), not only in a native TV build.
  const tenFoot = isTvFormFactor();
  const [tvInterfaceSize, setTvInterfaceSize] = useState(() => readInterfaceSize(preferences, tenFoot));
  const interfaceSize = useMemo(() => tvInterfaceSize === undefined ? undefined : {
    value: tvInterfaceSize,
    set(size: TvInterfaceSize) {
      setTvInterfaceSize(size);
      try { saveInterfaceSize(preferences, size); } catch { /* Keep the current session usable. */ }
    },
  }, [tvInterfaceSize]);
  const interfaceMultiplier = tvInterfaceMultiplier(tvInterfaceSize);
  const prepared = useMemo(() => {
    try {
      return { read: prepareDocument(raw, 'en', branding, { lazy: !previewSkin, tv: tenFoot, fold: folded, platform }), error: null };
    } catch (error) {
      return { read: null, error: String(error) };
    }
  }, [raw, branding, previewSkin, folded, platform, tenFoot]);
  const resolved = useMemo(() => {
    try {
      const doc = prepared.read?.(width);
      if (!doc) return { doc: previewSkin ? lastGoodSkin.current : null, error: lastGoodSkin.current && previewSkin ? null : prepared.error };
      lastGoodSkin.current = doc;
      return { doc, error: null };
    } catch (error) {
      if (previewSkin && lastGoodSkin.current) {
        return { doc: lastGoodSkin.current, error: null };
      }
      return { doc: null, error: String(error) };
    }
  }, [prepared, width, previewSkin]);

  useEffect(() => {
    updateFontLoad('loading');
    const source = (path: string) => assetData[path] ?? assetSource(path, origin);
    void Promise.all([loadFonts(APP_FONTS, source), loadFonts(raw.fonts, source)]).finally(() => updateFontLoad('settled'));
  }, [raw, origin, assetData]);

  // The appearance picker: the viewer's choice applies at once and is remembered on this device.
  const [pickerOpen, setPickerOpen] = useState(false);
  const openPicker = useCallback(() => setPickerOpen(true), []);
  const closePicker = useCallback(() => setPickerOpen(false), []);
  const [playlistTarget, setPlaylistTarget] = useState<{ titleId: string; titleKind?: string } | null>(null);
  const openAddToPlaylist = useCallback((titleId: string, titleKind?: string) => setPlaylistTarget({ titleId, titleKind }), []);
  const closeAddToPlaylist = useCallback(() => setPlaylistTarget(null), []);
  // The sheet stays drawn while it leaves (presence.tsx).
  const shownPlaylistTarget = useLast(playlistTarget);
  const canPlaylists = state.ownerFeatures.playlistsAvailable === true;
  useEffect(() => { if (!canPlaylists) closeAddToPlaylist(); }, [canPlaylists, closeAddToPlaylist]);
  const multiviewController = multiviewContext?.controller;
  const calendarVisible = pathname === '/calendar';
  useEffect(() => {
    if (state.auth.phase !== 'signed-in' || state.auth.serverKind !== 'ether') return;
    let interval: ReturnType<typeof setInterval> | undefined;
    const poll = () => {
      const playingLive = !!live?.view().tile.plan || !!multiviewController?.view().tiles.some(tile => tile.plan || tile.next);
      if (canPollOwnerFeatures(store.getState(), AppState.currentState, playingLive)) void store.refreshOwnerFeatures();
    };
    const start = () => { interval = setInterval(poll, calendarVisible ? 15_000 : OWNER_FEATURE_POLL_MS); };
    if (AppState.currentState === 'active') start();
    const foreground = AppState.addEventListener('change', next => {
      clearInterval(interval);
      if (next === 'active') {
        void store.refreshOwnerFeatures();
        start();
      }
    });
    return () => { foreground.remove(); clearInterval(interval); };
  }, [store, state.auth.phase, state.auth.serverKind, live, multiviewController, calendarVisible]);
  const backHeld = useBackHeld();
  // The viewer came back to the surface on show (Home, a library's recommended rows; store.ambient,
  // which the focused section names). This only reports the foreground facts; core's policy decides.
  const surfaceVisible = !pickerOpen && !playlistTarget && !state.auth.plexSwitching && !backHeld;
  useEffect(() => {
    if (!surfaceVisible || state.auth.phase !== 'signed-in') return;
    const web = Platform.OS === 'web';
    const refresh = () => {
      if (web ? document.hidden || !document.hasFocus() || document.querySelector('[aria-modal="true"], [role="menu"]')
        : AppState.currentState !== 'active') return;
      void store.ambient.returned();
    };
    const foreground = AppState.addEventListener('change', next => { if (next === 'active') refresh(); });
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', refresh) : undefined;
    // Lite devices only read in response to foregrounding; a TV left on a page costs no polling.
    const idle = appRenderTier() === 'lite' ? undefined : setInterval(refresh, 10 * 60_000);
    if (web) {
      window.addEventListener('focus', refresh);
      document.addEventListener('visibilitychange', refresh);
    }
    return () => {
      foreground.remove();
      focus?.remove();
      clearInterval(idle);
      if (web) {
        window.removeEventListener('focus', refresh);
        document.removeEventListener('visibilitychange', refresh);
      }
    };
  }, [store, surfaceVisible, state.auth.phase]);
  const pickDocument = useCallback((index: number) => {
    if (appearance?.force) return;
    setChoice(documents[index]!.id);
    setDocIndex(index);
    setPicked(true);
    setPickerOpen(false);
    resetFlags();
    void preferences.set(preferenceKey, documents[index]!.id);
  }, [resetFlags, documents, appearance?.force, preferenceKey]);
  useEffect(() => {
    if (picked) return;
    const index = DOCUMENTS.findIndex(doc => doc.id === preferences.get(SKIN_PREFERENCE));
    if (index >= 0) { setDocIndex(index); setPicked(true); }
  // Only at start: a stored choice never overrides one made in this session.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Update the Search address in place so typing keeps the field and its caret.
  const setQuery = useCallback((query: string) => store.search.setQuery(query), [store]);
  const submitSearch = useCallback((query: string) => store.search.submit(query), [store]);
  useSearchAddress(store, state.search.query, pathname, state.auth.phase === 'signed-in');
  const searchLineup = pathname === '/search' && surfaceVisible && state.auth.phase === 'signed-in' && state.auth.serverKind === 'ether';
  useEffect(() => {
    if (searchLineup) return store.search.watchLineup(changed => store.appearance.watchLineup(changed));
  }, [store, searchLineup, state.auth.revision]);
  const [confirmExit, toggleExitConfirmation] = useExitPreference();
  const [viewerPickerOpen, setViewerPickerOpen] = useState(false);
  const [viewerPrompted, setViewerPrompted] = useState(false);
  const openViewerPicker = useCallback(() => setViewerPickerOpen(true), []);
  const promptViewer = useCallback(() => {
    setViewerPrompted(true);
    setViewerPickerOpen(true);
  }, []);
  const groupPrompt = state.auth.groupPickerRevision;
  // The offer whose picker has opened: until then a system search term waits for the choice.
  const [groupOpened, setGroupOpened] = useState<number>();
  const groupOfferDue = groupPrompt === state.auth.revision && state.auth.phase === 'signed-in' && groupOpened !== groupPrompt;
  useEffect(() => {
    if (groupPrompt === state.auth.revision && state.auth.phase === 'signed-in') {
      setGroupOpened(groupPrompt);
      openViewerPicker();
    }
  }, [groupPrompt, state.auth.revision, state.auth.phase, openViewerPicker]);
  const viewerPrompt = useViewerPrompt(promptViewer);
  const [viewerPromptSettings, setViewerPromptSettings] = viewerPrompt;
  const restoreViewerFocus = useRef(false);
  useModalClose(viewerPickerOpen, viewerPickerOpen, () => {
    if (restoreViewerFocus.current) focusElement('profile-menu-trigger');
    restoreViewerFocus.current = false;
  });
  const closeViewerPicker = (restoreFocus = true) => {
    restoreViewerFocus.current = restoreFocus;
    setViewerPickerOpen(false);
    setViewerPrompted(false);
  };
  const closeForSearch = () => {
    resetFlags();
    closePicker();
    closeAddToPlaylist();
    setViewerPickerOpen(false);
  };
  // A prompted "Who's watching?" (and any profile PIN) is a gate: remote Search waits for a viewer.
  useTvRemoteSearch(pathname, state.auth.phase === 'signed-in' && !viewerPrompted, closeForSearch);
  const { request: confirmation, confirmAction } = useConfirmationRequests(tvInterfaceSize !== undefined && !!resolved.doc && fontsReady);
  const { dispatch, loadMore } = useDispatcher({ confirmAction, store, view, live, openPicker, openViewerPicker, toggleExitConfirmation, openAddToPlaylist, setQuery, multiview: multiviewContext?.open ?? null, chooseLiveTv });
  // A foldable partly open (an iPhone Duo held like a book or stood on a table): where the window
  // divides. Flat, the viewport is as on any phone or tablet.
  const viewport: Viewport = useMemo(
    () => ({ width, height, insets, headerTop, tvInterfaceSize, pxScale: tenFoot ? documentPixelScale(windowWidth, windowHeight) * interfaceMultiplier : undefined, sides: { left: safeArea.left, right: safeArea.right }, ...(fold.posture === 'flat' ? {} : { fold }) }),
    [width, height, insets, headerTop, safeArea.left, safeArea.right, fold, tenFoot, tvInterfaceSize, windowWidth, windowHeight, interfaceMultiplier],
  );
  // Auth draws its backdrop across the whole window. Its stage positions the controls
  // using the physical insets because the navigator gives these routes zero padding.
  const screen = Dimensions.get('screen');
  const handsetLandscape = navigatorPadsSystemBars ? screen.width > screen.height : undefined;
  const authViewport: Viewport = useMemo(
    () => ({ ...viewport, width: windowWidth, insets: safeArea, sides: undefined, handsetLandscape }),
    [viewport, windowWidth, safeArea, handsetLandscape],
  );
  // Ordinary content screens can have their system bars consumed by the navigator.
  const contentViewport: Viewport = useMemo(() => navigatorPadsSystemBars
    ? { ...viewport, height: height - insets.top - insets.bottom, insets: NO_INSETS, windowInsets: insets }
    : viewport, [viewport, height, insets]);
  // The shell owns the section's top inset so art can extend behind the header.
  const sectionViewport = useMemo<Viewport>(() => ({
    ...viewport,
    ...navigatorPadsSystemBars && { height: height - insets.bottom, windowInsets: insets },
    insets: { ...insets, top: headerTop, bottom: navigatorPadsSystemBars ? 0 : insets.bottom },
  }), [viewport, height, insets, headerTop]);
  useLayoutEffect(() => {
    const refresh = () => store.setArtWidth(Math.min(3840, screenArtWidth() * interfaceMultiplier));
    refresh();
    const subscription = Dimensions.addEventListener('change', refresh);
    return () => subscription.remove();
  }, [store, interfaceMultiplier]);
  useLayoutEffect(() => {
    store.search.setTileWidth(searchPosterWidth(sectionViewport, Dimensions.get('window').scale));
  }, [store, sectionViewport]);
  const image = useCallback<SkinHost['image']>((path, searchServerId) => {
    const source = searchServerId
      ? resolveSearchArtwork(path, searchServerId, searchServers(store.getState()))
      : assetData[path] ?? assetSource(path, origin);
    if (source === undefined) return undefined;
    // A URL; or a bundled asset, which is a module id natively and an asset object on the web.
    return typeof source === 'string' ? { uri: source } : source;
  }, [origin, assetData, store]);
  const readEnvironment = useMemo(createEnvironmentReader, [state.auth.revision]);
  // env.canVisualize: the shipped visualizer's own check for this device (it turns false if the
  // renderer fails here), which the visualizer block reads.
  const visualizes = useCanVisualize(true);
  // The host's primary input, followed as it changes (SkinHost.primaryInput).
  const input = useSyncExternalStore(subscribePrimaryInput, primaryInput, primaryInput);
  const seasonWarm = useRef<{ timer: ReturnType<typeof setTimeout>; abort: AbortController } | undefined>(undefined);
  useEffect(() => () => {
    clearTimeout(seasonWarm.current?.timer);
    seasonWarm.current?.abort.abort();
  }, [store, state.auth.revision]);
  // Read ahead for navigation destinations and focused search results.
  const prefetch = useCallback<NonNullable<SkinHost['prefetch']>>((action, arg) => {
    if (action === 'select') {
      const [id, kind, , show] = arg.split('|');
      if (id && kind === 'season' && show) {
        clearTimeout(seasonWarm.current?.timer);
        seasonWarm.current?.abort.abort();
        const abort = new AbortController();
        const timer = setTimeout(() => {
          const seasons = store.getState().titles[show]?.value?.seasons ?? [];
          void warmSeasons(adjacentSeasonIds(seasons, id), season => store.catalogue.title(season), abort.signal);
        }, 180);
        seasonWarm.current = { timer, abort };
        return;
      }
      if (id && kind && (opensMediaPage(kind) || ['movie', 'show', 'season', 'episode'].includes(kind))) void store.catalogue.title(id);
    }
    if (action === 'library' && arg && arg !== CALENDAR_DESTINATION && !screenOf(arg)) void prefetchLibrary(store, arg).catch(() => {});
  }, [store]);
  const hosts = useMemo(() => new Map<string, { inputs: unknown[]; host: SkinHost; links: unknown[] }>(),
    [readEnvironment]);
  const host = useCallback((route: RouteName, entry: string, library?: string, options?: { modal?: boolean }): SkinHost | null => {
    if (!resolved.doc || !fontsReady) return null;
    const modalViewport = options?.modal ? contentViewport : undefined;
    const key = `${route}:${entry}:${library ?? ''}${options?.modal ? ':modal' : ''}`;
    const previous = hosts.get(key);
    const routeViewport = route === 'auth' ? authViewport : route === 'watch' ? viewport : (route === 'home' || route === 'library' || route === 'live' || route === 'calendar' || route === 'screen') ? sectionViewport : contentViewport;
    const documentViewport = modalViewport ?? routeViewport;
    const env = readEnvironment({
      state,
      view,
      live: liveView,
      route,
      entry,
      library,
      // The same width the document's own breakpoints are resolved at.
      width: responsiveWidth(documentViewport.width, documentViewport.tvInterfaceSize !== undefined),
      height: documentViewport.height,
      titleFrameRoom: route === 'title' || route === 'person'
        ? titleFrameRoom(documentViewport.height, documentScale(documentViewport)) : undefined,
      skinCount: documents.length,
      skinName: resolved.doc.name,
      app: ABOUT_APP,
      canVisualize: visualizes,
      confirmExit: rootBackLeavesApp && !exitConfirmationRequired ? confirmExit : undefined,
    });
    const playerPointer = hasPlayerPointer();
    const inputs = [resolved.doc, env, documentViewport, dispatch, image, setQuery, view.setFlag, loadMore, view.stepHero, playerPointer, input];
    const reportImpression = state.auth.phase === 'signed-in' && state.auth.serverKind === 'ether'
      ? store.receipts.reportVisible : undefined;
    const links = [state.libraries.value, state.auth.viewerId, state.libraryViews, reportImpression];
    const sameLinks = !!previous && links.every((v, i) => v === previous.links[i]);
    if (previous && sameLinks && previous.host.fontRevision === nativeFontRevision && inputs.every((v, i) => v === previous.inputs[i])) return previous.host;
    const result: SkinHost = {
      doc: resolved.doc,
      fontRevision: nativeFontRevision,
      env,
      viewport: documentViewport,
      playerPointer,
      pickMusicImportFiles,
      primaryInput: input,
      nativeFocusPaint: Platform.isTV,
      nativeGridIntent: Platform.isTV && Platform.OS === 'android',
      // React Native dispatches no pointer events on iOS or Android unless the host turns them on.
      pointerEvents: Platform.OS === 'web',
      stepHero: view.stepHero,
      reportImpression,
      dispatch: previous && inputs.slice(3).every((v, i) => v === previous.inputs[i + 3])
        ? previous.host.dispatch : (action, arg) => dispatch({ route, entry, library }, action, arg),
      // A route's tree redraws whole when its host's functions change; keep them while what they read
      // is the same (a library's link carries its viewer's saved tab and sort).
      href: previous && sameLinks ? previous.host.href : Platform.OS === 'web' ? (action, arg) => {
        const liveLibrary = action === 'library' && isLiveDestination(state.libraries.value, arg);
        const screen = action === 'library' ? screenOf(arg) : '';
        const href = liveLibrary ? '/live' : screen ? screenPath(screen)
          : actionHref({ route, entry, library }, action, arg, action === 'library' ? libraryOpenParams(store, arg) : undefined);
        return href && webHref(href);
      } : undefined,
      image,
      tileArtwork: env.lite ? tileArtwork : undefined,
      nativeCollections,
      pagePaint: PagePaintSurface,
      collectionDiagnostics: process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1',
      openRow: previous?.host.openRow ?? (row => {
        if (row.items.some(item => item.kind === 'channel')) { router.push('/live'); return; }
        store.rows.seed(rowAsRead(store.getState().home.value, row, route === 'home'), route === 'home');
        router.push(rowLink(row.id, route === 'home'));
      }),
      rowHref: previous ? previous.host.rowHref : Platform.OS === 'web' ? row => webHref(row.items.some(item => item.kind === 'channel') ? '/live' : rowLink(row.id, route === 'home')) : undefined,
      refreshHeroArtwork: previous?.host.refreshHeroArtwork ?? (id => store.home.refreshArtwork(id)),
      setQuery,
      submitSearch,
      setFlag: view.setFlag,
      loadMore,
      prefetch,
    };
    hosts.set(key, { inputs, host: result, links });
    if (hosts.size > ROUTE_CACHE_LIMIT) hosts.delete(hosts.keys().next().value!);
    return result;
  }, [hosts, readEnvironment, resolved.doc, fontsReady, nativeFontRevision, state, view, liveView, viewport, contentViewport, sectionViewport, authViewport, dispatch, image, setQuery, submitSearch, loadMore, prefetch, visualizes, confirmExit, input]);

  const openTitle = useCallback((id: string, onOpened?: () => void) => store.catalogue.view(id, onOpened), [store]);
  const art = useMemo(
    () => authArt(state.appearance.value, state.home.value?.defaultSkinId ?? '', choice ? raw.id : '', resolveUi(raw.ui).page),
    [state.appearance.value, state.home.value?.defaultSkinId, choice, raw.id],
  );
  const profiles = state.auth.localProfiles;
  const viewerReady = state.auth.phase === 'signed-in' && !!state.auth.viewerId
    && !viewerPickerOpen && !profiles && !state.auth.plexSwitching;
  const value = useMemo<Vela>(
    () => ({ store, host, doc: resolved.doc, docError: resolved.error, openTitle, openViewerPicker, authArt: art, safeArea, setWatchReady, viewerReady, launchSettings, liveTvEntry, viewerPrompt, interfaceSize, viewport }),
    [store, host, resolved, openTitle, openViewerPicker, art, safeArea, setWatchReady, viewerReady, launchSettings, liveTvEntry, viewerPrompt, interfaceSize, viewport],
  );
  const overlayHost = confirmation || state.auth.plexSwitching || profiles || viewerPickerOpen ? host('home', '') : null;
  const content = (
    <VelaContext.Provider value={value}>
      {Platform.OS === 'web' && <DocumentTitle pathname={pathname} />}
      <PreviewBadge viewport={viewport} />
      <LaunchGate ready={launchReady(state.auth.phase, state.home.load, fontsReady, offlineAccess(state, pathname), !!resolved.error, state.home.slow,
        pathname === '/search',
        pathname.startsWith('/watch/') && watchReady)}
        brandingReady={state.appearance.load === 'ready' || state.appearance.load === 'failed'} branding={appearance?.branding} scale={interfaceMultiplier}>
        <OpenOnLaunch settings={launchSettings.value} live={live} viewerReady={viewerReady} />
        {appleTv && <SystemSearchOpener store={store} phase={state.auth.phase} account={searchAccount(state.auth)} closeOverlays={closeForSearch}
          viewerSettled={viewerSettled({ viewerId: state.auth.viewerId, pickerOpen: viewerPickerOpen, profileList: !!profiles,
            plexSwitching: state.auth.plexSwitching, addingViewer: !!state.auth.addingViewer,
            groupOfferPending: !!state.auth.groupPickerPending, groupOfferDue })} />}
        <Previews store={store} state={state} previewActive={previewActive} onHome={pathname === '/' && !pickerOpen && !viewerPickerOpen} heroIndex={view.heroIndex} heldHero={view.heldHero} still={view.still} searchFocused={view.flags.includes('search-focused')} menuOpen={view.flags.includes('menu')}>
          <WatchFeedbackProvider inTitle={pathname.startsWith('/title/')}>{children}</WatchFeedbackProvider>
        </Previews>
        {(pathname === '/' && state.auth.phase === 'signed-in' || exitConfirmationRequired && pathname === '/sign-in') && <ExitConfirmation
          host={host('home', '')} enabled={confirmExit}
          overlayOpen={!!confirmation || pickerOpen || viewerPickerOpen || !!playlistTarget || !!profiles || state.auth.plexSwitching}
        />}
        {confirmation && overlayHost ? <HostContext.Provider value={overlayHost}>
          <ConfirmDialog title={confirmation.title} message={confirmation.message} action={confirmation.action}
            onCancel={() => confirmation.settle(false)} onConfirm={() => confirmation.settle(true)} />
        </HostContext.Provider> : null}
        {pickerOpen ? <AppearancePicker viewport={viewport} documents={documents} current={selectedIndex} locked={appearance?.force} image={image} branding={appearance?.branding} onPick={pickDocument} onClose={closePicker} /> : null}
        {canPlaylists && shownPlaylistTarget ? <AddToPlaylist key={shownPlaylistTarget.titleId} {...shownPlaylistTarget} open={!!playlistTarget} close={closeAddToPlaylist} viewport={authViewport} /> : null}
        {viewerPickerOpen && overlayHost ? <HostContext.Provider value={overlayHost}>
          <ViewerPicker store={store} activeServer={state.auth.serverId} revision={state.auth.revision} avatar={state.home.value?.viewerAvatar}
            canBrowse={state.auth.plexHomeAvailable || state.auth.serverKind === 'silo'}
            addingViewer={state.auth.addingViewer === true}
            prompted={viewerPrompted} settings={viewerPromptSettings} onSettings={setViewerPromptSettings}
            onClose={closeViewerPicker}
            onBrowse={async () => {
              closeViewerPicker(false);
              if (state.auth.serverKind === 'silo') await store.auth.openViewerProfiles();
              else if (!await store.auth.startPlexProfileSwitch()) openViewerPicker();
            }}
            onAdd={async id => {
              const plex = state.servers.list.find(server => server.id === id)?.kind === 'plex';
              if (!plex) await store.auth.beginAddViewer(id);
              closeViewerPicker(false);
              if (plex) router.push({ pathname: '/connect', params: { plex: '1' } });
              else router.push({ pathname: '/sign-in', params: { addViewer: '1' } });
            }}
            onAddServer={() => { closeViewerPicker(false); router.push('/connect'); }} />
        </HostContext.Provider> : null}
        {profiles && overlayHost ? <HostContext.Provider value={overlayHost}>
          <PlexProfileDialog provider="Silo" profiles={profiles.items} currentProfileId={state.auth.viewerId} error={profiles.error}
            onChoose={(id, pin) => store.auth.chooseViewerProfile(id, pin)} onRestart={() => store.auth.openViewerProfiles()}
            onClose={() => store.auth.closeViewerProfiles()} />
        </HostContext.Provider> : null}
        {state.auth.plexSwitching && overlayHost ? <HostContext.Provider value={overlayHost}>
          <PlexProfileDialog profiles={state.auth.plex?.profiles ?? []} currentProfileId={state.auth.viewerId} error={state.auth.error}
            onChoose={(id, pin) => store.auth.choosePlexProfile(id, pin)} onRestart={async () => {
              if (!await store.auth.startPlexProfileSwitch()) openViewerPicker();
            }} onClose={() => store.auth.cancelPlex()}
            onRelink={state.auth.plexRelink ? () => { store.auth.cancelPlex(); router.push({ pathname: '/connect', params: { plex: '1' } }); } : undefined} />
        </HostContext.Provider> : null}
      </LaunchGate>
    </VelaContext.Provider>
  );
  return <AppViewportContext value={viewport}><ConfirmActionContext.Provider value={confirmAction}>{content}</ConfirmActionContext.Provider></AppViewportContext>;
}

/** Names the web page after what is on show and the server, route by route. */
function DocumentTitle({ pathname }: { pathname: string }) {
  const title = useVelaState(state => pageTitle(pathname, typeof location === 'undefined' ? '' : location.search, state,
    state.appearance.value?.branding?.name || state.servers.list.find(server => server.selected)?.name || 'Vela'));
  useEffect(() => { document.title = title; }, [title]);
  return null;
}
