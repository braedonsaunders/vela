import { isTvFormFactor } from '@vela/skin/src/tv-focus';
import { isStationCard, searchServers } from '@vela/core';
// The view state a document reads (env) for one route, from the store's state and the app's own
// view state. A value the store has not read yet is honest about it: loading, or absent.
import { Platform } from 'react-native';
import { isLandscapePhone } from '@vela/skin/src/widgets/guide/geometry';
import { detailDateDisplay, homeHiddenLibraries, manageableLibraries, viewerLibraryOrder, type Card, type VelaState } from '@vela/core';
import { aboutOf, searchView, type About, type Env, type RouteName } from '@vela/skin';
import type { LiveEnv } from '@vela/skin/src/widgets/guide';
import { inlineSeason, seriesDetail } from './detail-season';
import { screenDestinationId, withScreens } from './plugin-screens';
import { CALENDAR_DESTINATION, canManageLibraries, memoHomeForNavigation, navigationOf } from './navigation';
import type { ViewState } from './view-state';
import { sameDestinations, sameFields } from './env-identity';
import { appRenderTier } from './render-tier';

export const ROUTE_CACHE_LIMIT = 32;

/** Home as the viewer sees it, the same object while what it is made from is the same. */
const shownHomeOf = memoHomeForNavigation();

export interface EnvInput {
  state: VelaState;
  view: ViewState;
  live: LiveEnv['live'];
  route: RouteName;
  entry: string;
  library?: string;
  width: number;
  height?: number;
  titleFrameRoom?: number;
  skinCount: number;
  skinName: string;
  /** This build and where it runs (aboutApp); the server's facts come from the state. */
  app: Pick<About, 'version' | 'build' | 'platform'>;
  /** This device can run the music visualizer now (apps/vela/src/visualizer/availability). */
  canVisualize?: boolean;
  confirmExit?: boolean;
}

function load(value: { load: string; value?: unknown } | undefined): Env['load'] {
  if (value?.value !== undefined || value?.load === 'ready') return 'ready';
  if (value?.load === 'failed') return 'failed';
  return 'loading';
}

/** Whether the title route entry is a plugin radio station, including when its detail read failed. */
function routeIsStation(state: VelaState, entry: string): boolean {
  const loaded = state.titles[entry]?.value?.title[0];
  if (loaded && isStationCard(loaded)) return true;
  const home = state.home.value;
  if (home?.hero.some(card => card.id === entry && isStationCard(card))) return true;
  if (home?.rows.some(row => row.items.some(card => card.id === entry && isStationCard(card)))) return true;
  return Object.values(state.library).some(held =>
    held?.value?.items?.some(card => card.id === entry && isStationCard(card)) ?? false);
}

export function environment({ state, view, live, route, entry, library, width, height, titleFrameRoom, skinCount, skinName, app, canVisualize, confirmExit }: EnvInput, resume?: Card): Env {
  const home = state.home;
  const navigation = navigationOf(state);
  const canLive = navigation.some(item => item.kind === 'live');
  const shownHome = shownHomeOf(home.value, canLive, homeHiddenLibraries(state), view.heldHero);
  const title = route === 'title' || route === 'watch' ? state.titles[entry] : undefined;
  const source = title?.value;
  const season = inlineSeason(source);
  const selectedDetailRaw = seriesDetail(source, season ? state.titles[season]?.value : undefined, resume);
  const dateDisplay = state.libraries.value?.find(item => item.id === library)?.dateDisplay;
  const selectedDetail = selectedDetailRaw ? detailDateDisplay(selectedDetailRaw, dateDisplay) : undefined;
  return {
    confirmExit,
    episodeSpoilers: state.playerSettings.episodeSpoilers,
    trailerPreviews: state.playerSettings.trailerPreviews,
    canVisualize: canVisualize === true,
    viewer: state.auth.viewer,
    viewerAvatar: home.value?.viewerAvatar ?? '',
    section: route === 'library' ? entry : route === 'live' ? 'live' : route === 'calendar' ? CALENDAR_DESTINATION : route === 'screen' ? screenDestinationId(entry) : route === 'search' ? 'search' : 'home',
    query: route === 'home' ? '' : state.search.query,
    small: !isTvFormFactor() && width < 640,
    landscapePhone: isLandscapePhone(width, height ?? 0, isTvFormFactor() || (Platform.OS === 'ios' && Platform.isPad)),
    shortLandscape: !isTvFormFactor() && width < 1600 && height !== undefined && width > height && height < 500,
    tv: width >= 1600 || isTvFormFactor(),
    isTV: isTvFormFactor(),
    native: Platform.OS !== 'web',
    still: view.still,
    lite: appRenderTier() === 'lite',
    canLive,
    canPlaylists: state.ownerFeatures.playlistsAvailable === true,
    favoritesAllowed: state.ownerFeatures.favoritesAllowed,
    canSwitchProfile: state.auth.phase === 'signed-in',
    canManageLibraries: canManageLibraries(state.auth),
    canDownloads: state.downloads.supported,
    width,
    height,
    titleFrameRoom,
    home: shownHome,
    heroIndex: shownHome ? view.heroIndex % Math.max(1, shownHome.hero.length) : 0,
    libraries: withScreens(manageableLibraries(state), home.value?.screens),
    navigation,
    skinCount,
    skinName,
    about: aboutOf(state, app),
    homeLoading: !home.value && home.load === 'loading',
    homeSlow: home.slow,
    detail: selectedDetail,
    season,
    route,
    load: route === 'title' || route === 'watch' ? load(title) : load(home),
    loadFailure: route === 'title' || route === 'watch' ? title?.failure : home.failure,
    loadStation: route === 'title' || route === 'watch' ? routeIsStation(state, entry) : false,
    entry,
    flags: view.flags,
    rowLoading: home.rowsLoading,
    search: route === 'search' ? searchView(state.search, searchServers(state).length >= 2 && !state.search.library) : undefined,
    live,
    // Only home draws heroes: its hero preview starting or stopping need not redraw other routes.
    preview: { cardId: state.previews.cardId, rowId: state.previews.rowId, heroId: route === 'home' ? state.previews.heroId : '' },
  };
}

/** Keep a route's environment stable while unrelated store slices change. */
export function createEnvironmentReader() {
  const routes = new Map<string, { inputs: unknown[]; env: Env; resume: unknown; title: unknown; seasonTitle: unknown; search: unknown }>();
  return (input: EnvInput): Env => {
    const { state, view, route, entry, library } = input;
    const title = route === 'title' || route === 'watch' ? state.titles[entry] : undefined;
    const home = state.home.value;
    const resume = title?.value?.title[0]?.kind === 'show' && !title.value.nextUp?.length
      ? [...(home?.hero ?? []), ...(home?.rows.flatMap(row => row.items) ?? [])]
        .find(card => card.showId === entry && card.kind === 'episode' && card.progressSeconds > 0 && !card.played)
      : undefined;
    const season = inlineSeason(title?.value);
    const inputs = [appRenderTier(), state.auth.viewer, state.auth.plexHomeAvailable, state.ownerFeatures, state.watchlist, state.home, state.libraries.value, route === 'home' ? '' : state.search.query,
      state.auth.crossServerSearch, state.auth.phase, state.auth.serverKind, state.servers,
      route === 'search' ? state.search : undefined, title, state.titles[season],
      resume, view.flags, view.heroIndex, view.heldHero, view.still,
      input.live, input.width, input.height, input.titleFrameRoom, input.skinCount, input.skinName, input.app, state.auth.serverName, state.auth.serverVersion, state.servers.list.find(item => item.selected)?.kindLabel, library, state.previews.cardId, state.previews.rowId, route === 'home' ? state.previews.heroId : '', input.canVisualize, input.confirmExit, state.playerSettings.trailerPreviews,
      state.playerSettings.episodeSpoilers, state.auth.serverId, state.auth.viewerId, viewerLibraryOrder(state), state.downloads.supported];
    const key = `${route}:${entry}:${library ?? ''}`, previous = routes.get(key);
    if (previous && inputs.every((v, i) => v === previous.inputs[i])) return previous.env;
    const env = environment(input, resume);
    // Season scoping need not replace the detail model for menu/pager changes.
    if (previous && title?.value && previous.title === title && previous.seasonTitle === state.titles[season]
      && previous.env.season === env.season && previous.resume === resume) env.detail = previous.env.detail;
    if (previous?.search === state.search && previous.env.search?.canSearchAll === env.search?.canSearchAll) env.search = previous.env.search;
    if (previous && previous.env.preview?.cardId === env.preview?.cardId && previous.env.preview?.heroId === env.preview?.heroId) env.preview = previous.env.preview;
    // Values rebuilt on every read keep their identity while they say the same: nodes redraw when
    // what they read changes (TrackedHost), and the shell's navigation reads the libraries.
    if (previous && sameDestinations(previous.env.libraries, env.libraries)) env.libraries = previous.env.libraries;
    if (previous && sameDestinations(previous.env.navigation, env.navigation)) env.navigation = previous.env.navigation;
    if (previous && sameFields(previous.env.about, env.about)) env.about = previous.env.about;
    routes.set(key, { inputs, env, resume, title, seasonTitle: state.titles[season], search: state.search });
    if (routes.size > ROUTE_CACHE_LIMIT) routes.delete(routes.keys().next().value!);
    return env;
  };
}
