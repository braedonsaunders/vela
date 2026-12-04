import { searchServers } from '@vela/core';
// The view state a document reads (env) for one route, from the store's state and the app's own
// view state. A value the store has not read yet is honest about it: loading, or absent.
import { Platform } from 'react-native';
import { isLandscapePhone } from '@vela/skin/src/widgets/guide/geometry';
import { detailDateDisplay, manageableLibraries, viewerLibraryOrder, type Card, type VelaState } from '@vela/core';
import { aboutOf, searchView, type About, type Env, type RouteName } from '@vela/skin';
import type { LiveEnv } from '@vela/skin/src/widgets/guide';
import { inlineSeason, seriesDetail } from './detail-season';
import { screenDestinationId, withScreens } from './plugin-screens';
import { CALENDAR_DESTINATION, canManageLibraries, homeForNavigation, navigationOf } from './navigation';
import type { ViewState } from './view-state';
import { sameDestinations, sameFields } from './env-identity';
import { appRenderTier } from './render-tier';

export const ROUTE_CACHE_LIMIT = 32;

export interface EnvInput {
  state: VelaState;
  view: ViewState;
  live: LiveEnv['live'];
  route: RouteName;
  entry: string;
  library?: string;
  width: number;
  height?: number;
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

export function environment({ state, view, live, route, entry, library, width, height, skinCount, skinName, app, canVisualize, confirmExit }: EnvInput, resume?: Card): Env {
  const home = state.home;
  const navigation = navigationOf(state);
  const canLive = navigation.some(item => item.kind === 'live');
  const title = route === 'title' || route === 'watch' ? state.titles[entry] : undefined;
  const source = title?.value;
  const season = inlineSeason(source);
  const selectedDetailRaw = seriesDetail(source, season ? state.titles[season]?.value : undefined, resume);
  const dateDisplay = state.libraries.value?.find(item => item.id === library)?.dateDisplay;
  const selectedDetail = selectedDetailRaw ? detailDateDisplay(selectedDetailRaw, dateDisplay) : undefined;
  return {
    confirmExit,
    trailerPreviews: state.playerSettings.trailerPreviews,
    canVisualize: canVisualize === true,
    viewer: state.auth.viewer,
    viewerAvatar: home.value?.viewerAvatar ?? '',
    section: route === 'library' ? entry : route === 'live' ? 'live' : route === 'calendar' ? CALENDAR_DESTINATION : route === 'screen' ? screenDestinationId(entry) : 'home',
    query: state.search.query,
    small: width < 640,
    landscapePhone: isLandscapePhone(width, height ?? 0, Platform.isTV || (Platform.OS === 'ios' && Platform.isPad)),
    shortLandscape: !Platform.isTV && width < 1600 && height !== undefined && width > height && height < 500,
    tv: width >= 1600 || Platform.isTV,
    isTV: Platform.isTV,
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
    home: homeForNavigation(home.value, canLive),
    heroIndex: home.value ? view.heroIndex % Math.max(1, home.value.hero.length) : 0,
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
    entry,
    flags: view.flags,
    rowLoading: home.rowsLoading,
    // Search draws in home's view, and on Apple TV's own search route.
    search: route === 'home' || route === 'search' ? searchView(state.search, searchServers(state).length >= 2 && !state.search.library) : undefined,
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
    const inputs = [appRenderTier(), state.auth.viewer, state.auth.plexHomeAvailable, state.ownerFeatures, state.home, state.libraries.value, state.search.query,
      state.auth.crossServerSearch, state.auth.phase, state.auth.serverKind, state.servers,
      route === 'home' || route === 'search' ? state.search : undefined, title, state.titles[season],
      resume, view.flags, view.heroIndex, view.still,
      input.live, input.width, input.height, input.skinCount, input.skinName, input.app, state.auth.serverName, state.auth.serverVersion, state.servers.list.find(item => item.selected)?.kindLabel, library, state.previews.cardId, state.previews.rowId, route === 'home' ? state.previews.heroId : '', input.canVisualize, input.confirmExit, state.playerSettings.trailerPreviews,
      state.auth.serverId, state.auth.viewerId, viewerLibraryOrder(state), state.downloads.supported];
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
