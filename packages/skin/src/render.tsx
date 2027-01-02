import { PageOwnsRetry } from './screen/retry';
import { useArtworkAvailability } from './use-artwork-failure';
import type { ArtworkAvailability } from './artwork-failure';
import { PreferredRouteFocus } from './focus-boundary';
// Select the renderer for each node and compose document routes and their host providers.
import { homeFocusOwner, preferredFocusDestination } from './home-focus-owner';
import type { Focusable } from './escape';
import { SearchField, SystemSearchFilters } from './widgets/search/search-field';
import { SearchNavigation } from './widgets/search/navigation';
import { systemSearch } from './widgets/search/system-search';
import { ScreenActive } from './screen-active';
import { HomeWarmup } from './home-warmup';
import { HomeSecondaryContent } from './home-secondary-content';
import { canSkipDisabledPager, pagerState, readsPager, subscribePager } from './pager-book';
import { sameRouteHost } from './route-host';
import { pageUndrawn, routeLoading } from './route-loading';
import { holdForDrawing } from './launch-signal';
import { visibleRowItems } from './row-visible';
import { EpisodeNavigation, episodeNavigation } from './episode-navigation';
import { hasFlowHeader } from './resolve/inherit';
import { ShellPageOnly, shellPagePath, shellPageShows } from './shell-page';
import { PageHeaderBottom } from './page-header';
import { createHeaderPaint, floatsAcrossTop, hasHomeHero, sameShellGeometry, shellHeader } from './shell-header';
import { cloneElement, memo, startTransition, createContext, use, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { Animated as RNAnimated, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSearchPaint, useSearchRenderCommit } from './widgets/search/paint';
import { TrackedHost, useHost, type SkinHost } from './host';
import { useFocusStyles } from './focus';
import { RouteFocusContext, useRouteFocus } from './route-focus';
import { guidedTvFocus, libraryPressScope, systemTvFocus, usesStaticDocumentMotion } from './tv-focus';
import { TitleVersionsScope } from './widgets/title-actions';
import { Arrive, MOTION } from './presence';
import { screenNodeReads, fill, holds, type RNode, type RPress } from './resolve';
import { trailerCard } from './resolve/trailer-card';
import { type Ctx, type Env } from './vocabulary';
import { itemKey, items, sameScreenBindings } from './screen/items';
import { heldChoiceControls } from './screen/transition';
import { BlockView } from './screen/block-view';
import { RichBlock } from './blocks/rich';
import { useScopedReads } from './screen/scoped-reads';
import { hoverBox, plainBox } from './plain-box';
import { liteRender } from './device-tier';
import { hasNavFit, initialNavOverflow, listenForOverflowFocus, sameOverflow } from './nav-fit';
import { opensWithFocus } from './opening-scroll';
import { Box, PlainBox, PreviewCardBox, focusableWithin, selectable } from './render-box';
import { Icon, ImageNode, Slot, TextNode, Widget } from './render-leaf';
import { HorizontalIntentRepeat, LAZY_REPEATS, LazyRepeat } from './render-repeat';
import { ChangeCount, HomeLeadLayout, Host, InstantContent, LetterFacts, Leaving, NavFit, PaintBoundary, ROOT_CONTEXT, RouteLayout, RouteLead, RowScroll, ShellHeader, SurfaceSlots, detailRoute, lazyRepeats, layoutValue, sameGridLane, screenPress, scrollListeners, type GridLane, type RouteLayoutValue, uiOf, web } from './render-shared';
import { CompactHeroCopy, FullWidthSection, HomeEntryControl, HomeEntryDestination, HomeFocusOwner, HomeHeaderControl, HomeHeaderDestination, ReflowTitleActions, ShellBacking } from './render-shared';
import { LetterOverlay, useLetterFacts } from './widgets/library/letter-overlay';
import { entersLetterStrip } from './widgets/library/jump-model';
import { useJumpFocus } from './widgets/library/jump';
import { shouldReflowTitleActions } from './restart-action';

export { ScreenActive } from './screen-active';
export { page } from './render-box';
export { SurfaceSlots, Unfocusable, type SurfaceSlotViews } from './render-shared';

const LoadingLibraryNav = createContext(false);

const HiddenLibraryNav = createContext(false);

const HOME_SLOW_NODE: Extract<RNode, { kind: 'widget' }> = {
  kind: 'widget', widget: 'homeSlow', params: {}, when: [], base: { style: {} }, states: [], group: false, order: 0,
};

export function SkinRoot({ host, node, ctx = ROOT_CONTEXT, fullWidthSection = false, backingColor, pageOnly = false }: {
  host: SkinHost; node: RNode; fullWidthSection?: boolean; ctx?: Ctx;
  /** Solid color the host's navigator draws behind this shell. */
  backingColor?: string;
  pageOnly?: boolean;
}) {
  useFocusStyles();
  useEffect(() => {
    if (host.doc.unsupported.length) console.warn(`${host.doc.name}: rows outside the React Native style matrix: ${host.doc.unsupported.join(', ')}`);
  }, [host.doc]);
  // The destinations the navigation row has no room for (nav.more, dest.more): the shell's own state.
  const [fit, setFit] = useState<{ shell: RNode; out: string[] }>();
  const hasFit = useMemo(() => hasNavFit(node), [node]);
  const { navigation, libraries, canLive } = host.env;
  const initialOut = useMemo(() => hasFit ? initialNavOverflow({ navigation, libraries, canLive }) : undefined,
    [hasFit, navigation, libraries, canLive]);
  const navOut = fit?.shell === node ? fit.out : initialOut;
  const reportNav = useCallback((out: string[] | undefined) => setFit(old => {
    if (!out) return old?.shell === node ? undefined : old;
    return old?.shell === node && sameOverflow(old.out, out) ? old : { shell: node, out };
  }), [node]);
  useEffect(() => {
    if (Platform.OS === 'web' && host.env.isTV && hasFit) return listenForOverflowFocus(document);
  }, [hasFit, host.env.isTV]);
  const resolvedShell = useMemo(() => node === host.doc.shell ? shellHeader(node, ctx, host.env, systemTvFocus()) : null,
    [host.doc.shell, node, ctx, host.env]);
  const committedShell = useRef(resolvedShell);
  const shell = sameShellGeometry(committedShell.current, resolvedShell) ? committedShell.current : resolvedShell;
  useLayoutEffect(() => { committedShell.current = shell; }, [shell]);
  const [layout, setLayout] = useState({ height: 0, bottom: 0, flowHeight: 0, overlayBottom: 0 });
  const reportHeader = useCallback((y: number, height: number, overlapsHome: boolean, overlay: boolean) => {
    const bottom = y + height;
    const flowHeight = overlapsHome ? height : 0;
    const overlayBottom = overlay ? bottom : 0;
    setLayout(old => old.height === height && old.bottom === bottom && old.flowHeight === flowHeight
      && old.overlayBottom === overlayBottom ? old : { height, bottom, flowHeight, overlayBottom });
  }, []);
  const rendersHero = useMemo(() => hasHomeHero(host.doc.routes.home), [host.doc.routes.home]);
  const hero = rendersHero && host.env.route === 'home' && !!host.env.home?.hero.length
    && host.env.query === '' && !host.env.flags.includes('search-focused')
    // A Home that failed to load draws its message where the hero would run under the bar.
    && host.env.load !== 'failed';
  const [paint] = useState(createHeaderPaint);
  const [homeFocus] = useState(homeFocusOwner<object, object>);
  const [homeHeader, setHomeHeader] = useState<Focusable>();
  const [registerHomeHeader] = useState(() => preferredFocusDestination(setHomeHeader));
  const [homeEntry, setHomeEntry] = useState<number>();
  const setPreferredRouteFocus = useContext(PreferredRouteFocus);
  useLayoutEffect(() => {
    setPreferredRouteFocus?.(homeEntry);
    return () => setPreferredRouteFocus?.(undefined);
  }, [homeEntry, setPreferredRouteFocus]);
  const [registerHomeEntry] = useState(() => preferredFocusDestination(setHomeEntry));
  const header = useMemo(() => shell?.headers.length
    ? { ...shell, ...layout, setLayout: reportHeader, hero, paint } : null,
  [shell, layout, reportHeader, hero, paint]);
  // A shell with nothing over its route starts the page at the safe edge, not under the bar the document's
  // declared inset allows for.
  const openTop = !!shell && !shell.headers.length && !floatsAcrossTop(node, ctx, host.env)
    ? host.viewport.headerTop ?? host.viewport.insets.top : undefined;
  const drawn = useMemo(() => (navOut === undefined ? host : { ...host, env: { ...host.env, navOut } }), [host, navOut]);
  const HomeFocusScope = fullWidthSection ? host.nativeCollections?.HomeFocusScope : undefined;
  const path = useMemo(() => pageOnly ? shellPagePath(node) : null, [node, pageOnly]);
  // A page drawn inside the shell keeps the header edge the shell measured for it.
  const outerTop = useContext(PageHeaderBottom);
  const content = <ShellPageOnly.Provider value={path}>
    <PageHeaderBottom.Provider value={pageOnly ? 0 : openTop ?? outerTop}>
      <SkinNode node={node} ctx={ctx} />
    </PageHeaderBottom.Provider>
  </ShellPageOnly.Provider>;
  return (
    <TrackedHost host={drawn}>
      <NavFit.Provider value={reportNav}>
        <FullWidthSection.Provider value={fullWidthSection}>
          <ShellHeader.Provider value={header}>
            <HomeFocusOwner.Provider value={host.env.route === 'home' ? homeFocus : null}>
              <HomeHeaderControl.Provider value={registerHomeHeader}>
                <HomeHeaderDestination.Provider value={homeHeader}>
                  <HomeEntryControl.Provider value={registerHomeEntry}>
                    <HomeEntryDestination.Provider value={homeEntry}>
                      <ShellBacking.Provider value={backingColor}>
                        {HomeFocusScope ? <HomeFocusScope style={{ flex: 1 }}>{content}</HomeFocusScope> : content}
                      </ShellBacking.Provider>
                    </HomeEntryDestination.Provider>
                  </HomeEntryControl.Provider>
                </HomeHeaderDestination.Provider>
              </HomeHeaderControl.Provider>
            </HomeFocusOwner.Provider>
          </ShellHeader.Provider>
        </FullWidthSection.Provider>
      </NavFit.Provider>
    </TrackedHost>
  );
}

function SkinRouteView({ host, node, searchEntry = false, lead = null, hideLibraryViews = false, openingFocus = true, screenPage = false, ctx: rootCtx = ROOT_CONTEXT }: {
  host: SkinHost; node: RNode; searchEntry?: boolean; lead?: ReactNode; hideLibraryViews?: boolean;
  /** The root binding context (a screen document's: screen/items screenRoot). */
  ctx?: Ctx;
  /** Off where focus belongs elsewhere as the route opens (Apple TV's search keyboard above results). */
  openingFocus?: boolean;
  /** A screen document inside a library (music, books, photos): it draws its own loading state, so the
   * library's skeleton cover and floating view switch stay away. */
  screenPage?: boolean;
}) {
  useFocusStyles();
  useSearchPaint(host.env.search, 'settled');
  const { fontScale, width } = useWindowDimensions();
  const reflowTitleActions = host.env.route === 'title' && shouldReflowTitleActions(width, fontScale);
  const compactHero = host.env.route === 'home' && host.env.small && fontScale > 2;
  const opening = useRouteFocus(opensWithFocus(host.env.route, Platform.isTV, Platform.OS));
  const focus = openingFocus && !searchEntry ? opening : null;
  const measureLead = !!lead && host.env.isTV && host.env.route === 'home' && !host.env.query;
  const tvLead = measureLead && host.env.load === 'ready' ? lead : null;
  const [measuredLead, setMeasuredLead] = useState<{ node: ReactNode; height: number }>();
  const shellHeader = tvLead ? use(ShellHeader) : null;
  const flowHeader = shellHeader && !shellHeader.overlayBottom && !(shellHeader.hero && shellHeader.flowHeight) ? shellHeader.height : 0;
  const leadViewportHeight = host.viewport.height - flowHeader;
  const leadHeight = tvLead && measuredLead?.node === tvLead ? measuredLead.height : null;
  const leadLayout = useMemo(() => tvLead ? { height: leadHeight, viewportHeight: leadViewportHeight } : undefined, [tvLead, leadHeight, leadViewportHeight]);
  const leadPending = !!tvLead && leadHeight === null;
  useLayoutEffect(() => leadPending ? holdForDrawing() : undefined, [leadPending]);
  const routeLead = tvLead ? <View pointerEvents="none" style={{ zIndex: 1, opacity: leadPending ? 0 : undefined }}
    onLayout={({ nativeEvent: { layout: { height } } }) => {
      if (height > 0) setMeasuredLead(old => old?.node === tvLead && old.height === height ? old : { node: tvLead, height });
    }}>
    {tvLead}
  </View> : measureLead ? null : lead;
  const episodeNav = useMemo(episodeNavigation, []);
  const loading = useRef<SkinHost | null>(null);
  const gridWaiting = useRef(false);
  const [, reveal] = useState(0);
  const active = useContext(ScreenActive);
  const section = host.env.route === 'home' || host.env.route === 'library';
  const { holdCover: coversRoute, showSlowHome } = routeLoading(host.env);
  const holdCover = coversRoute && !screenPage;
  const [homeSecondaryReady, setHomeSecondaryReady] = useState(false);
  const stageHome = active && liteRender() && guidedTvFocus() && usesStaticDocumentMotion()
    && host.env.route === 'home' && host.env.load === 'ready'
    && !host.env.query && !!host.env.home?.hero.length && hasHomeHero(node);
  const showHomeSecondary = !stageHome || homeSecondaryReady;
  if (!holdCover) {
    loading.current = null;
    gridWaiting.current = false;
  } else if (host.env.load === 'loading') {
    loading.current = host;
  }
  const layout = useMemo<RouteLayoutValue>(() => ({
    ...scrollListeners(),
    scrollY: layoutValue(0),
    handleMounted: layoutValue(false),
    visibleItem: layoutValue(0),
    fastLetter: layoutValue(false),
    lettersShown: layoutValue(false),
    lettersEnterable: layoutValue(false),
    gridLane: layoutValue<GridLane | null | undefined>(undefined, sameGridLane),
    heroEnds: new Map(),
    grid() { gridWaiting.current = true; },
    drawn() {
      if (!loading.current) return;
      loading.current = null;
      reveal(value => value + 1);
    },
    revealHomeSecondary() {
      startTransition(() => setHomeSecondaryReady(true));
    },
  }), []);
  // One subscribed reading of the pointer and form factor for the letters and the grids. The scroll
  // indicator follows the handle's grip in the route Box itself (`handleMounted`).
  const { coarse, mode: letterMode } = useLetterFacts(host);
  const letterFacts = useMemo(() => ({ mode: letterMode, coarse }), [letterMode, coarse]);
  // Kept here, not in the strip: a strip dropped while it holds focus hands focus on through it.
  const jumpFocus = useJumpFocus(host.env.library, layout);
  useLayoutEffect(() => {
    layout.jumpFocus = jumpFocus;
    return () => { layout.jumpFocus = undefined; };
  });
  useEffect(() => {
    if (showHomeSecondary) return;
    // A custom hero may have no primary action, or the viewer may move focus elsewhere.
    const fallback = setTimeout(layout.revealHomeSecondary, 2000);
    return () => clearTimeout(fallback);
  }, [showHomeSecondary, layout]);
  useLayoutEffect(() => {
    if (host.env.load !== 'ready' || !loading.current) return;
    // Non-grid routes (including empty libraries) need a committed layout too.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => { if (!gridWaiting.current) layout.drawn(); });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [host.env.load, layout]);
  const cover = holdCover && host.env.load === 'ready' ? loading.current : null;
  const undrawn = pageUndrawn(host.env, !!cover);
  useLayoutEffect(() => undrawn ? holdForDrawing() : undefined, [undrawn]);
  // The cover is the skeleton held over the content until it has laid out. It is opaque (the page's
  // own ground): a see-through cover showed the skeleton and the content over each other. Once the
  // content is drawn the cover leaves with a short fade.
  const [leaving, setLeaving] = useState<SkinHost | null>(null);
  const shown = useRef<SkinHost | null>(null);
  useLayoutEffect(() => {
    if (!holdCover) {
      shown.current = null;
      setLeaving(null);
    } else if (cover) shown.current = cover;
    else if (shown.current) {
      setLeaving(shown.current);
      shown.current = null;
    }
  }, [cover, holdCover]);
  const ground = uiOf(host.doc).page;
  const clearLeaving = useCallback(() => setLeaving(null), []);
  const loadingLibraryNav = !screenPage && host.env.route === 'library' && (host.env.load !== 'ready' || !!cover || !!leaving);
  // Once TV content is ready, keep its switch in the focus tree even while the cover fades.
  const floatingLibraryNav = loadingLibraryNav && !(Platform.isTV && host.env.load === 'ready');
  const navTop = hasFlowHeader(host.doc.document.slots?.shell) ? 0 : 56 + host.viewport.insets.top;
  const failedLibrary = host.env.load === 'failed';
  const libraryNav = floatingLibraryNav && host.doc.libraryViews && !hideLibraryViews ? (
    <View style={failedLibrary ? { paddingTop: navTop, zIndex: 20 } : { position: 'absolute', top: navTop, left: 0, right: 0, zIndex: 20 }}>
      <Host.Provider value={host}><LoadingLibraryNav.Provider value><SkinNode node={host.doc.libraryViews} ctx={ROOT_CONTEXT} /></LoadingLibraryNav.Provider></Host.Provider>
    </View>
  ) : null;
  const PressScope = host.env.route === 'library' ? libraryPressScope() : undefined;
  const warmHomePages = liteRender() || !!host.nativeCollections?.HomeFocusScope;
  const letters = (!systemTvFocus() || PressScope) && host.env.route === 'library' && active && !loadingLibraryNav && !hideLibraryViews
    && host.env.library?.letterStrip && letterMode && host.doc.libraryLetters;
  const searchRoute = host.env.route === 'search';
  const pageLead = searchEntry ? <SearchField /> : searchRoute && systemSearch() ? <SystemSearchFilters /> : routeLead;
  const content = (
    <>
      {/* The failure has no loading cover. Let the toolbar take up its full height, including chips. */}
      {failedLibrary ? libraryNav : null}
      <HomeSecondaryContent.Provider value={showHomeSecondary}><TrackedHost host={host}><NavFit.Provider value={null}>
        <EpisodeNavigation.Provider value={episodeNav}><RouteFocusContext.Provider value={focus}>
          <RouteLayout.Provider value={layout}><LetterFacts.Provider value={letterFacts}>
          <RouteLead.Provider value={pageLead}><HomeLeadLayout.Provider value={leadLayout}><CompactHeroCopy.Provider value={compactHero}><ReflowTitleActions.Provider value={reflowTitleActions}>
            <InstantContent.Provider value={section && host.env.load === 'ready'}>
              <HiddenLibraryNav.Provider value={hideLibraryViews || floatingLibraryNav}>
                {floatingLibraryNav && host.env.load === 'loading' ? (
                  <View style={{ flex: 1, paddingTop: navTop === 0 ? 48 : 16 }}><SkinNode node={node} ctx={rootCtx} route /></View>
                ) : <SkinNode node={node} ctx={rootCtx} route />}
              </HiddenLibraryNav.Provider>
            </InstantContent.Provider>
          </ReflowTitleActions.Provider></CompactHeroCopy.Provider></HomeLeadLayout.Provider></RouteLead.Provider>
            {letters && <LetterOverlay><SkinNode node={letters} ctx={ROOT_CONTEXT} /></LetterOverlay>}
          </LetterFacts.Provider></RouteLayout.Provider>
        </RouteFocusContext.Provider></EpisodeNavigation.Provider>
      </NavFit.Provider></TrackedHost></HomeSecondaryContent.Provider>
      {holdCover && (cover || leaving) ? (
        <SkeletonCover key={cover ? 'held' : 'leaving'} host={(cover ?? leaving)!} node={node} ground={ground}
          leaving={!cover} onGone={clearLeaving} />
      ) : null}
      {warmHomePages && active && host.env.route === 'home' && host.env.load === 'ready' && !cover && !leaving && !host.env.query
        ? <HomeWarmup host={host} warmArtwork={liteRender()} /> : null}
      {showSlowHome ? (
        <View style={StyleSheet.absoluteFill}>
          <Host.Provider value={host}><Widget node={HOME_SLOW_NODE} ctx={ROOT_CONTEXT} /></Host.Provider>
        </View>
      ) : null}
      {failedLibrary ? null : libraryNav}
    </>
  );
  const pageContent = searchRoute ? <SearchNavigation search={host.env.search}>{content}</SearchNavigation> : content;
  if (PressScope) return <PressScope style={{ flex: 1 }} enabled={!!letters}
    onDirectionPress={({ nativeEvent }) => {
      if (letters && entersLetterStrip(nativeEvent)) layout.enterLetters?.();
    }}>{pageContent}</PressScope>;
  return detailRoute(host, node)
    ? <PaintBoundary>{pageContent}</PaintBoundary>
    : <View style={{ flex: 1 }}>{pageContent}</View>;
}

function SkinRouteWithTitleActions(props: Parameters<typeof SkinRouteView>[0] & {
  prepareTitle?: boolean;
  openingTitleReadPending?: boolean;
}) {
  const { host } = props;
  return host.env.route === 'title'
    ? <TitleVersionsScope key={host.env.entry} id={host.env.detail?.title[0]?.id ?? (props.prepareTitle ? host.env.entry : '')} host={host}
        prepare={props.prepareTitle} openingReadPending={props.openingTitleReadPending}>{scoped => <SkinRouteView {...props} host={scoped} />}</TitleVersionsScope>
    : <SkinRouteView {...props} />;
}

export const SkinRoute = memo(SkinRouteWithTitleActions, (a, b) => a.node === b.node && a.searchEntry === b.searchEntry && a.lead === b.lead && a.ctx === b.ctx
  && a.prepareTitle === b.prepareTitle && a.openingTitleReadPending === b.openingTitleReadPending
  && a.hideLibraryViews === b.hideLibraryViews && a.openingFocus === b.openingFocus && a.screenPage === b.screenPage
  && sameRouteHost(a.host, b.host, [b.node, b.host.doc.libraryViews, b.host.doc.libraryLetters]));

/** The shared switch outside an animated library scene. */
export function SkinLibraryViews({ host }: { host: SkinHost }) {
  return host.doc.libraryViews ? <Host.Provider value={host}><LoadingLibraryNav.Provider value><SkinNode node={host.doc.libraryViews} ctx={ROOT_CONTEXT} /></LoadingLibraryNav.Provider></Host.Provider> : null;
}

/** The skeleton over a route that is still laying out: opaque, then a short fade once released. */
function SkeletonCover({ host, node, ground, leaving, onGone }: {
  host: SkinHost; node: RNode; ground: string; leaving: boolean; onGone(): void;
}) {
  const opacity = useRef(new RNAnimated.Value(1)).current;
  useEffect(() => {
    if (!leaving) return;
    const fade = RNAnimated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: Platform.OS !== 'web' });
    fade.start(() => onGone());
    return () => fade.stop();
  }, [leaving, opacity, onGone]);
  return (
    <RNAnimated.View style={[StyleSheet.absoluteFill, { backgroundColor: ground, opacity }]} pointerEvents="none"
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Host.Provider value={host}><InstantContent.Provider value><SkinNode node={node} ctx={ROOT_CONTEXT} route /></InstantContent.Provider></Host.Provider>
    </RNAnimated.View>
  );
}

/** Keeps a closed menu drawn while its leaving motion runs. The box stays the same element from
 * open to gone, so nothing is mounted twice. */
function MenuPresence({ shown, still, children }: { shown: boolean; still: boolean; children: ReactElement }) {
  const [state, setState] = useState({ shown, leaving: false });
  const closing = state.shown && !shown && !still;
  if (state.shown !== shown) setState({ shown, leaving: closing });
  useEffect(() => {
    if (!state.leaving) return;
    const timer = setTimeout(() => setState(current => ({ ...current, leaving: false })), MOTION.quick);
    return () => clearTimeout(timer);
  }, [state.leaving]);
  if (!shown && !state.leaving && !closing) return null;
  return <Leaving.Provider value={!shown}>{children}</Leaving.Provider>;
}

/** The hero's artwork stage crossfades: the featured title arriving exposes over the one leaving,
 * which stays drawn beneath until the arrival's motion has run, instead of the page's ground
 * showing between them. Only a stage drawn out of flow (absolute) is layered; copy in flow simply
 * re-enters. */
function HeroStage({ node, ctx }: { node: Extract<RNode, { kind: 'repeat' }>; ctx: Ctx }) {
  const { env } = useHost();
  const current = items(node, ctx, env).find(c => holds(node.when, c, env));
  const key = current ? itemKey(node, current, env) : '';
  const layers = useRef<{ key: string; ctx: Ctx }[]>([]);
  const [, refresh] = useState(0);
  if (!current) layers.current = [];
  else if (layers.current[layers.current.length - 1]?.key !== key) layers.current = [...layers.current.filter(layer => layer.key !== key).slice(-1), { key, ctx: current }];
  else layers.current = [...layers.current.slice(0, -1), { key, ctx: current }];
  const settle = (node.item.motion?.duration ?? 0) + (node.item.motion?.delay ?? 0) + 60;
  useEffect(() => {
    if (layers.current.length < 2) return;
    const timer = setTimeout(() => { layers.current = layers.current.slice(-1); refresh(value => value + 1); }, settle);
    return () => clearTimeout(timer);
  }, [key, settle]);
  return <>{layers.current.map(layer => <SkinNode key={layer.key} node={node.item} ctx={layer.ctx} hero />)}</>;
}

/** The hero's copy: the first featured title draws as the section does (instantly once ready); each
 * one after it arrives with the shared motion, so the copy never snaps from one title to the next. */
function HeroCopy({ node, ctx }: { node: Extract<RNode, { kind: 'repeat' }>; ctx: Ctx }) {
  const { env } = useHost();
  const drawn = items(node, ctx, env).filter(c => holds(node.when, c, env));
  const first = useRef<string | null>(null);
  if (first.current === null && drawn[0]) first.current = itemKey(node, drawn[0], env);
  return <>{drawn.map(c => {
    const key = itemKey(node, c, env);
    const item = <SkinNode key={key} node={node.item} ctx={c} hero />;
    return key === first.current ? item : <Arrive key={key} still={env.still}>{item}</Arrive>;
  })}</>;
}

function ownerAllowsPress(press: RPress | undefined, ctx: Ctx, env: Env): boolean {
  if (press?.action === 'playlists' || press?.action === 'addToPlaylist') return env.canPlaylists;
  if (press?.action !== 'plugin') return true;
  const name = fill(press.args?.name, ctx, env);
  return name !== 'ether.favorite' && name !== 'vela.like' || env.favoritesAllowed;
}

/** Redraws its node afresh each time its onChange value changes, so the node's change motion plays
 * from the start; the first draw plays nothing. */
function Changed({ node, ctx, route, hero, artwork }: { node: RNode; ctx: Ctx; route?: boolean; hero?: boolean; artwork?: ArtworkAvailability }) {
  const { env } = useHost();
  const value = fill(node.onChange!.value, ctx, env);
  const last = useRef(value);
  const count = useRef(0);
  if (last.current !== value) {
    last.current = value;
    count.current++;
  }
  return <ChangeCount.Provider value={count.current}>
    <SkinNodeView key={count.current} node={node} ctx={ctx} route={route} hero={hero} artwork={artwork} changed />
  </ChangeCount.Provider>;
}

function OpenLinkControl({ press, node, ctx: given, children }: { press: RPress; node: RNode; ctx: Ctx; children: ReactNode }) {
  const ctx = useScopedReads(given);
  const host = useHost();
  const action = screenPress(press, fill(press.arg, ctx, host.env), node, ctx, host.env);
  const href = action.args.href;
  const reason = host.screenLinkRefusal
    ? host.screenLinkRefusal(typeof href === 'string' ? href : undefined, ctx.screen?.record)
    : 'no screen link handler';
  useEffect(() => {
    if (__DEV__ && reason) console.warn(`[Vela] openLink refused for ${action.control}: ${reason}`);
  }, [action.control, reason]);
  return reason === null ? children : null;
}

function BoxArtwork({ bindings, ctx, parent, box }: {
  bindings: readonly string[];
  ctx: Ctx;
  parent?: ArtworkAvailability;
  box: ReactElement<{ parentArtwork?: ArtworkAvailability }>;
}) {
  const { env } = useHost();
  const artwork = useArtworkAvailability(bindings, ctx, env, parent);
  return cloneElement(box, { parentArtwork: artwork });
}

function withBoxArtwork(node: Extract<RNode, { kind: 'box' }>, ctx: Ctx, parent: ArtworkAvailability | undefined, box: ReactElement<{ parentArtwork?: ArtworkAvailability }>) {
  return node.imageBindings ? <BoxArtwork bindings={node.imageBindings} ctx={ctx} parent={parent} box={box} /> : box;
}

function SkinNodeView({ node, ctx: given, route, hero, changed, artwork }: { node: RNode; ctx: Ctx; route?: boolean; hero?: boolean; changed?: boolean; artwork?: ArtworkAvailability }) {
  // Screens: this node reads records through its own reader, so a push redraws only its readers.
  const ctx = useScopedReads(given);
  useSearchRenderCommit(node.kind, !!(ctx.searchTitle || ctx.searchResult || ctx.searchSource));
  // Development: a probe (tools/perf/screen-record-push.ts) may count which nodes draw.
  if (__DEV__) (globalThis as { __velaRenderProbe?: (node: RNode, ctx: Ctx) => void }).__velaRenderProbe?.(node, ctx);
  // A row's arrows read its pager: they, and nothing else, redraw when the row reports its ends.
  usePager(ctx.row && readsPager(node) ? ctx.row.id : undefined);
  const { env, doc, nativeCollections, nativeGridIntent } = useHost();
  if (!shellPageShows(use(ShellPageOnly), node)) return null;
  // With shelves out of the opening frame, its pagination sentinel must also stay unmounted.
  if ((node.kind === 'repeat' && node.over === 'home.rows' || node.kind === 'widget' && node.widget === 'sentinel')
    && !use(HomeSecondaryContent)) return null;
  if (env.route === 'home' && node.kind === 'widget' && node.widget === 'searchInput') return null;
  if (env.route === 'home' && env.tv && ctx.row && liteRender() && node.kind === 'box'
    && canSkipDisabledPager(node) && holds(node.disabled, ctx, env)) return null;
  if (node.kind === 'box' && node.press?.action === 'retry' && use(PageOwnsRetry)) return null;
  if (node.kind === 'box' && !ownerAllowsPress(node.press, ctx, env)) return null;
  if (node.id === 'vela-library-views' && env.route === 'library' && env.load !== 'ready' && !use(LoadingLibraryNav)) return null;
  if (node.kind === 'box' && node.base.style.position === 'sticky' && use(HiddenLibraryNav)
    && node.children.some(child => child.id === 'vela-library-views')) {
    return <View style={{ opacity: 0, width: '100%' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {withBoxArtwork(node, ctx, artwork, <Box renderNode={SkinNode} node={node} ctx={ctx} route={route} hero={hero} parentArtwork={artwork} />)}
    </View>;
  }
  if (node.id === 'vela-library-views' && (node.kind === 'box' || node.kind === 'widget') && use(HiddenLibraryNav)) {
    return <View style={{ opacity: 0, width: '100%' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {node.kind === 'box' ? withBoxArtwork(node, ctx, artwork, <Box renderNode={SkinNode} node={node} ctx={ctx} parentArtwork={artwork} />) : <Widget node={node} ctx={ctx} />}
    </View>;
  }
  if (node.kind === 'repeat') {
    if (node.over === 'home.hero' && node.item.kind === 'box' && node.item.base.style.position === 'absolute' && !focusableWithin(node.item) && !Platform.isTV && !env.still) {
      return <HeroStage node={node} ctx={ctx} />;
    }
    if (node.over === 'home.hero' && !Platform.isTV && !env.still) return <HeroCopy node={node} ctx={ctx} />;
    // On TV the hero on show keeps one key as the carousel rotates: its buttons update in place, so
    // focus resting on its Play stays there (a new key remounted them and the focus engine moved
    // focus to the pager, where Select picked the first title).
    let shown = 0;
    const steadyHero = node.over === 'home.hero' && Platform.isTV;
    // Cast and Extras are already mounted. Let their native focus engine move
    // directly between controls instead of routing each move through JS.
    const rail = node.over === 'row.items' && nativeGridIntent && use(RowScroll) !== null;
    const surfaceSlots = node.over === 'home.rows' || node.over === 'library.rows' || node.over === 'detail.related' ? use(SurfaceSlots) : null;
    const SurfaceRow = node.over === 'home.rows' || node.over === 'library.rows' ? surfaceSlots?.row : undefined;
    const contexts = items(node, ctx, env, doc.document.traits?.progressFirst).filter(c => holds(node.when, c, env) && (!c.row?.surface || !!SurfaceRow));
    const draw = (c: Ctx) => {
      const key = steadyHero ? `hero-shown-${shown++}` : itemKey(node, c, env);
      // Plugin rows supply their own surface in place of the skin's row template.
      if (c.row?.surface && SurfaceRow) return <SurfaceRow key={key} id={c.row.id} surface={c.row.surface} />;
      const context = c.row && c.row !== ctx.row ? { ...c, rowVisibleCount: visibleRowItems(node.item, c, env) } : c;
      const item = node.over === 'row.items' && env.route === 'home' && c.card?.network
        ? doc.networkTile ?? node.item : node.item;
      return <SkinNode key={key} node={item} ctx={context} hero={node.over === 'home.hero'} />;
    };
    const seasonEpisodes = node.over === 'detail.episodes' && env.detail?.title[0]?.kind === 'season';
    // Native shelves prepare their own cards. Keep the loaded shelf frames
    // available to vertical focus even while an adjacent page is still arriving.
    const nativeHomeRows = node.over === 'home.rows' && env.tv && !!nativeCollections;
    const windowShelves = nativeHomeRows && nativeCollections?.windowHomeShelves === true;
    const repeat = windowShelves ? { axis: 'y' as const, first: 2, batch: 1 }
      : !nativeHomeRows && !node.items && (seasonEpisodes || lazyRepeats()) ? LAZY_REPEATS[node.over] : undefined;
    const homeShelf = env.route === 'home' && (node.over === 'home.rows' || node.over === 'row.items');
    // Some native scrollers move during a held key before the next focus target mounts.
    const clampToDrawnShelves = homeShelf && nativeCollections?.clampHomeScroll === true;
    const lazy = repeat && {
      ...repeat,
      windowShelves,
      viewportOnly: homeShelf && liteRender() && !clampToDrawnShelves,
      quietAfterScroll: homeShelf && !clampToDrawnShelves,
      reserveSpace: !clampToDrawnShelves,
      laterShelf: node.over === 'row.items' && !!ctx.row && ctx.index > 0,
      // Authored rails left to the document renderer also need a populated
      // leading viewport before the vertical Home scroll passes them.
      eagerFirst: windowShelves || homeShelf && node.over === 'row.items' && env.tv && !!nativeCollections,
    };
    if (rail) {
      const positions = contexts.map(context => railFocusable(node.item, context, env));
      return <HorizontalIntentRepeat lazy={lazy} items={contexts} draw={draw} positions={positions} />;
    }
    if (lazy && node.over !== 'detail.related') return <LazyRepeat {...lazy} items={contexts} draw={draw} />;
    const drawn = contexts.map(draw);
    const TitlePanels = node.over === 'detail.related' ? surfaceSlots?.titlePanels : undefined;
    const title = TitlePanels ? env.detail?.title[0] : undefined;
    if (TitlePanels && title) drawn.push(<TitlePanels key="surface-title-panels" id={title.id} kind={title.kind} />);
    return lazy ? <LazyRepeat {...lazy} children={drawn} /> : <>{drawn}</>;
  }
  // A menu or drawer that opens with a motion also leaves with one (not on TV, whose focus motion
  // is the only one).
  if (node.kind === 'box' && node.press?.action !== 'openLink' && node.escape?.length && node.motion && !Platform.isTV) {
    const box = <Box renderNode={SkinNode} node={node} ctx={ctx} route={route} hero={hero} parentArtwork={artwork} />;
    return <MenuPresence shown={holds(node.when, ctx, env, artwork)} still={env.still}>{withBoxArtwork(node, ctx, artwork, box)}</MenuPresence>;
  }
  if (!holds(node.when, ctx, env, artwork) && !heldChoiceControls(node, ctx, env)) return null;
  // Screens: a node whose bound value changes plays its onChange motion (a score pops).
  if (node.onChange && !changed && !liteRender()) return <Changed node={node} ctx={ctx} route={route} hero={hero} artwork={artwork} />;
  switch (node.kind) {
    case 'box': {
      const box = node.press?.action !== 'openLink' && env.route === 'home' && ctx.card && ctx.row?.previewOnFocus && !liteRender() && trailerCard(node)
        ? <PreviewCardBox renderNode={SkinNode} node={node} ctx={ctx} parentArtwork={artwork} />
        : node.press?.action !== 'openLink' && !route && !hero && !(web && hoverBox(node)) && plainBox(node, liteRender() && env.route === 'home' && !!ctx.row && !!ctx.card)
          ? <PlainBox renderNode={SkinNode} node={node} ctx={ctx} parentArtwork={artwork} />
          : <Box renderNode={SkinNode} node={node} ctx={ctx} route={route} hero={hero} parentArtwork={artwork} />;
      const drawn = withBoxArtwork(node, ctx, artwork, box);
      return node.press?.action === 'openLink'
        ? <OpenLinkControl press={node.press} node={node} ctx={ctx}>{drawn}</OpenLinkControl>
        : drawn;
    }
    case 'text': return <TextNode node={node} ctx={ctx} />;
    case 'image': return <ImageNode renderNode={SkinNode} node={node} ctx={ctx} artwork={artwork} />;
    case 'icon': return <Icon node={node} ctx={ctx} />;
    case 'slot': return <Slot node={node} ctx={ctx} />;
    case 'widget': return node.widget === 'cardPreview' && liteRender() ? null : <Widget node={node} ctx={ctx} />;
    // Renderer 19 blocks (docs/plugin-screens.md), drawn by ./blocks through the screen's runtime.
    case 'sections': case 'shelf': case 'grid': case 'marquee': case 'tabs': case 'table':
    case 'lineGraph': case 'player': case 'paramInput': case 'titleCard':
      return <BlockView node={node} ctx={ctx} />;
    // Rich blocks (docs/experiences.md): native engines with named parts (blocks/listen).
    case 'rich': return <RichBlock node={node} ctx={ctx} />;
  }
}

function railFocusable(node: RNode, ctx: Ctx, env: Env): boolean {
  if (node.kind !== 'box' || !holds(node.when, ctx, env) || !ownerAllowsPress(node.press, ctx, env)) return false;
  return !!node.press && node.directionalFocus !== false && selectable(node) && (!node.disabled || !holds(node.disabled, ctx, env))
    || node.children.some(child => railFocusable(child, ctx, env));
}

/** Redraw when the row's pager ends change (nothing without a row). */
function usePager(rowId: string | undefined): void {
  const subscribe = useCallback((listener: () => void) => (rowId ? subscribePager(rowId, listener) : () => {}), [rowId]);
  useSyncExternalStore(subscribe, () => (rowId ? pagerState(rowId) : undefined));
}

// Local focus changes redraw that control/group, not every sibling in its row.
const SkinNode = memo(SkinNodeView, (a, b) => a.node === b.node && a.route === b.route
  && a.hero === b.hero && a.changed === b.changed && a.artwork === b.artwork
  && (a.ctx === b.ctx || Object.keys(a.ctx).length === Object.keys(b.ctx).length
    && (Object.keys(a.ctx) as (keyof Ctx)[]).every(key => a.ctx[key] === b.ctx[key] || key === 'screen' && a.ctx.screen && b.ctx.screen && sameScreenBindings(a.ctx.screen, b.ctx.screen, screenNodeReads.get(a.node)))));

/** Any resolved node drawn in a context (a screen's blocks draw their items through this). */
export function SkinNodeFor({ node, ctx }: { node: RNode; ctx: Ctx }) {
  return <SkinNode node={node} ctx={ctx} />;
}
