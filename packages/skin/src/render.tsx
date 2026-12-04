import { KeyboardScrollRegion } from './keyboard-viewport';
import { CARD_RESIZE_MS, CardPreviewLayout } from './widgets/common/preview';
import { rowCardAspect } from './resolve/row-presentation';
import { paintBackground } from './background-paint';
import { searchTimingEnabled } from '@vela/core';
import { ScreenActive } from './screen-active';
import { HomeWarmup } from './home-warmup';
import { HomeSecondaryContent } from './home-secondary-content';
import { pagerEnds, pagerState, pagerStep, readsPager, reportPager, subscribePager } from './pager-book';
export { ScreenActive } from './screen-active';
import { sameRouteHost } from './route-host';
import { GRID_DRAWN, GRID_OPEN, gridFocus, rowOf, type GridFocus, type GridKey } from './grid-focus';
import { GRID_INTENT, GRID_POSITION, gridIntentFocus, gridIntentIndices, type GridIntentWindow } from './grid-intent';
import { LAZY_STILL_MS, gridDrawn, lazyBatch, lazyExtent, lazyInitialCount, lazyNear, lazyPitch, lazyReach, scrollAudience, type LazySample } from './lazy-items';
import { WebLibraryGrid } from './web-library-grid';
import { drawnAs, msg } from '@vela/core';
import { fitHeroResumePart, growHeroResume, hasHeroResumeDetail, heroResumeDetail, heroResumeLayout, heroResumePadding, restartAction, secondaryPlayAction } from './restart-action';
import { CardContextMenu, type CardMenuAnchor, type CardMenuOpenMode } from './widgets/card-context-menu';
import { visibleRowItems } from './row-visible';
import { EpisodeNavigation, episodeNavigation } from './episode-navigation';
import { inheritText as inheritFrom } from './text-inheritance';
import { MediaFrameViewport, TitleChromeLayout } from './blocks/media/viewport';
import { hasFlowHeader } from './resolve/inherit';
import { declaredPageTop, PageHeaderBottom, pageViewport, usePageTopForRows } from './page-header';
import { clearHeaderPaint, createHeaderPaint, hasHomeHero, headerFill, headerSharesHero, headerTopClearance, heroBehindHeader, shellHeader } from './shell-header';
import { isHeroControl, isHeroSegment } from './hero-pager';
import { holdHero } from './hero-hold';
import { HERO_RAIL_FOCUSED } from './hero-rotation';
import {
  androidHeroKeyDirection, androidHeroPageDirection, appleHeroInput, heroAfterTurn, heroButtonRank,
  heroFocusCarry, heroHorizontalMove, type AndroidHeroKey, type HeroDirection, type HeroInput,
} from './hero-focus';
// The skin document renderer: one recursive component per node kind over a resolved document
// (resolve.ts). A node's style is its state's layer with the hover, focus, group and pressed
// overlays in force, translated per the style matrix (translate.ts); text rows inherit down the
// tree through context and are drawn at text nodes. Presses dispatch the document's actions to
// the host, which owns navigation and data; nothing in a document executes.
import MaskedView from '@react-native-masked-view/masked-view';
import { BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import { BackdropImage } from './widgets/common/backdrop-image';
import type { ComponentRef, ComponentType } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { Children, Fragment, memo, cloneElement, startTransition, createContext, forwardRef, use, useImperativeHandle, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { Animated as RNAnimated, DeviceEventEmitter, Dimensions, findNodeHandle, Platform, Pressable, processColor, RefreshControl, StyleSheet, Text, TVFocusGuideView, View, type GestureResponderEvent, type HostInstance, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type TextStyle, type ViewStyle } from 'react-native';
import Animated, { makeMutable, type SharedValue } from 'react-native-reanimated';
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import type { Viewport } from './css';
import { markSearchRenderEvent, profileSearchImage, useSearchCardLayout, useSearchPaint, useSearchRenderCommit } from './widgets/search/paint';
import { GroupContext, HostContext, InheritedContext, TrackedHost, WidgetInteractionContext, measure, useHost, type GroupState, type ScreenArg, type ScreenPress, type SkinHost } from './host';
import { EscapeScope, focusElement, focusPressed, focusTarget, leaveButton, noteOpener, notePress, scopeOpen, trackButton, type Focusable } from './escape';
import { SYMBOLS, viewBoxAspect } from './icons';
import { useFocusStyles } from './focus';
import { FocusPaintFrame, FocusPressable, GroupFocusPaint, type FocusPaint, type PaintStyle } from './focus-pressable';
import { focusStyle, hasGroupLook, supportsGroupFocusPaint } from './focus-style';
import { isFocusVisible } from './focus-visible';
import { RouteFocusContext, useRouteFocus, useRouteFocusContext, viewerPressedSince } from './route-focus';
import { RevealContext, homeFocus, leaveHomeCard, noteTopBar, revealer, isRevealing, type HomeFocus } from './tv-reveal';
import { guidedTvFocus, systemTvFocus, usesStaticDocumentMotion } from './tv-focus';
import { useFocusedTVKeys } from './tv-keys';
import { selectEnv, selectViewport } from './host-source';
import { memoizeViewportStyle } from './viewport-style';
import { FOCUSABLE_WIDGETS, WIDGETS } from './widgets';
import { ExpandableSummary } from './summary';
import { viewerAvatarFor } from './viewer-avatar';
import { ViewerAvatar } from './widgets/common/viewer-avatar';
import { TitleVersionsScope } from './widgets/title-actions';
import { SearchField } from './widgets/search/search-field';
import { animation } from './motion';
import { Arrive, EASE_IN, MOTION } from './presence';
import { needsAnimatedFrame } from './animated-frame';
import { useHeroSwipe } from './hero-swipe';
import { resolveUi } from './resolve/ui';
import { fill, fillRow, holds, type CssT, type Layer, type RNode, type RPress, type ResolvedDocument } from './resolve';
import { INHERITED, boxStyle, textStyle, type Css, type Effects } from './translate';
import { itemKey as vocabularyKey, type Card, type Ctx, type Env } from './vocabulary';
import { itemKey, items } from './screen/items';
import { deref as derefValue, screenImageSrc } from './screen/scope';
import { luminance } from './screen/colour';
import { BlockView } from './screen/block-view';
import { RichBlock } from './blocks/rich';
import { useScopedReads } from './screen/scoped-reads';
import { stickyLimit, stickyOffset, type StickyLayout } from './sticky-layout';
import { GEOMETRY, guidedScrollStyles, partition, scrollGuide, scrollStyles } from './scroll-styles';
import { pointerPolicy, type PointerMode } from './pointer-policy';
import { plainBox } from './plain-box';
import { liteRender } from './device-tier';
import { moveWebRowFocus } from './web-row-navigation';
import { rowLinkAvailable } from './row-link-available';
import { fitKey, hasNavFit, initialNavOverflow, measureCopy, navOverflow, sameOverflow, type FitItem } from './nav-fit';
import { opensAtTop, opensWithFocus, pinOpeningScroll, viewerScrolledSince } from './opening-scroll';
import { rowLinkTakesDirectionalFocus } from './focus-stop-policy';

const ROOT_CONTEXT: Ctx = { index: 0 };
const NOTHING = () => {};
const subscribeNothing = () => NOTHING;
const skinHeaderMode = () => 'skin' as const;
function contextCard(id: string, kind: string, name: string, image = ''): Card {
  return {
    id, kind, name, summary: '', airDate: '', year: 0, rating: '', durationSeconds: 0,
    progressSeconds: 0, played: false, favorite: false, watchlisted: false, showId: '',
    showName: '', episodeContext: '', contextParts: [], seasonId: '', seasonNumber: 0,
    episodeNumber: 0, genres: [], durationLabel: '', yearLabel: '', progressLabel: '',
    seasonNumberLabel: '', episodeNumberLabel: '', facts: '', poster: image, backdrop: image,
    logo: '', accent: '', receipt: '',
  };
}
function channelCard(channel: NonNullable<Ctx['ch']>): Card {
  return {
    ...contextCard(channel.id, 'channel', channel.now || channel.name, channel.nowArt),
    summary: channel.next, favorite: channel.favorite, showName: channel.name,
    episodeContext: channel.nowEpisode, genres: channel.nowGenre ? [channel.nowGenre] : [],
    facts: [channel.number, channel.name].filter(Boolean).join(' · '), logo: channel.logo,
  };
}
const Host = HostContext;
const Inherited = InheritedContext;
const Group = GroupContext;
type ReportGroupInteraction = (kind: 'hover' | 'focus', on: boolean) => void;
const GroupReporter = createContext<ReportGroupInteraction | null>(null);
function useGroupLook(node?: RNode): GroupState | null {
  return node && hasGroupLook(node) ? use(Group) : null;
}
/** The direction of the parent's flex layout (native shrinking follows it; see shrinkFor). */
const Direction = createContext<'row' | 'column'>('column');
const PointerInheritance = createContext<PointerMode>('auto');
/** A direct child of a route: on TV one focus band (see tvGuide). */
const Band = createContext(false);
/** On TV, a section of a scroll with nothing focusable from it on: a reading stop (readingStops). */
const ReadingStop = createContext(false);
/** A surface over the picture while the player's chrome is hidden: its presses take no focus (a
 * pointer or touch still reaches them), so the remote never lands on an overlay it cannot see the
 * controls around. */
export const Unfocusable = createContext(false);
/** Plugin surfaces in skin pages (docs/plugin-screens.md: Surfaces), given by the app: a Home row
 * whose row is a surface (drawn in place of the skin's row), and title panels after a title's
 * related rows. Without them (or with surfaces off) those places draw as before. */
export interface SurfaceSlotViews {
  row?: ComponentType<{ id: string; surface: string }>;
  titlePanels?: ComponentType<{ id: string; kind: string }>;
  /** Renderer 20: a published plugin slot in a built-in page (`plugin:<slot id>`), with its context filled. */
  slot?: ComponentType<{ slot: string; context: Record<string, string>; limit?: number }>;
}
export const SurfaceSlots = createContext<SurfaceSlotViews | null>(null);
/** Visible content inside a labelled press target is presentation; the overlay button names it. */
const PressLabelContent = createContext<false | 'press' | 'action' | 'resume'>(false);
const labelledActions = new Set(['play', 'playExtra', 'openDiscMenu', 'openVersions']);
function wrapActionRow(node: Extract<RNode, { kind: 'box' }>, rows: Css) {
  if (!node.press && rows['flex-direction'] === 'row' && node.children.some(child => child.kind === 'box' && child.press && labelledActions.has(child.press.action))) {
    rows['flex-wrap'] ??= 'wrap';
  }
}
interface TVHeroGroup {
  focus: ReturnType<typeof heroFocusCarry<Focusable>>;
  step?: SkinHost['stepHero'];
  pending?: { direction: HeroDirection; inputs: HeroInput[] };
}
const HeroInteraction = createContext<boolean | TVHeroGroup>(false);
/** First content layout releases the skeleton covering a newly loaded route. */
const InstantContent = createContext(false);
/** A menu or drawer (a box with `escape`) whose flag has just closed: drawn a moment longer while it
 * leaves (MenuPresence). */
const Leaving = createContext(false);
interface ScrollListeners {
  scrolled(): void;
  onScroll(listener: () => void): () => void;
}
function scrollListeners(): ScrollListeners {
  const listeners = new Set<() => void>();
  return {
    scrolled() { for (const listener of listeners) listener(); },
    onScroll(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
interface RouteLayoutValue {
  grid(): void;
  drawn(): void;
  revealHomeSecondary(): void;
  /** The route scrolled: grids drawing ahead of the viewer hear of it. */
  scrolled(): void;
  onScroll(listener: () => void): () => void;
  heroEnds: Map<object, number>;
}
const RouteLayout = createContext<RouteLayoutValue | null>(null);
/** What a host draws first in a route's own scroll, before the document's nodes (SkinRoute's `lead`). */
const RouteLead = createContext<ReactNode>(null);
const HomeScrollFocus = createContext<HomeFocus | null>(null);
/** A horizontal row's scroll, which its lazily drawn items hear of (LazyRepeat). */
const RowScroll = createContext<ScrollListeners | null>(null);
const RevealPreview = createContext<((card: HostInstance) => void) | null>(null);

const LoadingLibraryNav = createContext(false);
const HiddenLibraryNav = createContext(false);
/** The shell's navigation row (`fit: 'nav'`) reports the destinations it has no room for here. */
const NavFit = createContext<((out: string[] | undefined) => void) | null>(null);
const ShellHeader = createContext<{
  headers: RNode[];
  height: number;
  bottom: number;
  flowHeight: number;
  overlayBottom: number;
  setLayout(y: number, height: number, overlapsHome: boolean, overlay: boolean): void;
  hero: boolean;
  paint: ReturnType<typeof createHeaderPaint>;
} | null>(null);
const InHeader = createContext(false);
/** Inside the hidden copy that measures a navigation row: boxes draw their layout only. */
const Measuring = createContext(false);
/** Scroll views of row pagers, by row id, so pageNext/pagePrev can move them. */
interface Scroller {
  scrollTo(options: { x?: number; y?: number; animated: boolean }): void;
  getNativeScrollRef?(): HostInstance | null;
  getInnerViewRef?(): unknown;
}
const pagers = new Map<string, { view: Scroller; x: number; width: number; contentWidth: number }>();
/** The masked-view package's class types predate React 19's JSX types. */
const Masked = MaskedView as unknown as ComponentType<{ style?: ViewStyle; maskElement: ReactNode; children: ReactNode; pointerEvents?: 'box-none' }>;

const AView = Animated.View;
const AText = Animated.Text;
const frameFor = (node: RNode) => web || needsAnimatedFrame(node) ? AView : View;
const AScroll = Animated.ScrollView;
const web = Platform.OS === 'web';
/** A box that is also a TV focus guide (react-native-web has no focus guide, so only on TV). */
const AGuide = Platform.isTV ? Animated.createAnimatedComponent(TVFocusGuideView) : AView;
const HOME_SLOW_NODE: Extract<RNode, { kind: 'widget' }> = {
  kind: 'widget', widget: 'homeSlow', params: {}, when: [], base: { style: {} }, states: [], group: false, order: 0,
};


export function SkinRoot({ host, node, ctx = ROOT_CONTEXT }: { host: SkinHost; node: RNode; /** The root binding context (a screen's). */ ctx?: Ctx }) {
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
  const headers = useMemo(() => node === host.doc.shell ? shellHeader(node, ctx, host.env) : [], [host.doc.shell, node, ctx, host.env]);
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
    && host.env.query === '' && !host.env.flags.includes('search-focused');
  const [paint] = useState(createHeaderPaint);
  const header = useMemo(() => headers.length
    ? { headers, ...layout, setLayout: reportHeader, hero, paint } : null,
  [headers, layout, reportHeader, hero, paint]);
  const drawn = useMemo(() => (navOut === undefined ? host : { ...host, env: { ...host.env, navOut } }), [host, navOut]);
  return (
    <TrackedHost host={drawn}>
      <NavFit.Provider value={reportNav}>
        <ShellHeader.Provider value={header}><SkinNode node={node} ctx={ctx} /></ShellHeader.Provider>
      </NavFit.Provider>
    </TrackedHost>
  );
}

/** The measuring copy's overflow: always none, and always the same list. */
const NAV_MEASURING_OUT: string[] = [];

/** The hidden copy of a navigation row (`fit: 'nav'`): a clipped layer across its parent's box
 * (the room), in which every item and the More control lie side by side at natural width; it reports
 * which destinations do not fit. Nothing in it takes focus or is read out. */
function NavFitMeasure({ node, ctx, report }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx; report(out: string[] | undefined): void }) {
  const host = useHost();
  const measuringHost = useMemo(() => ({ ...host, env: { ...host.env, navMeasuring: true, navOut: NAV_MEASURING_OUT } }), [host]);
  const copy = useMemo(() => measureCopy(node), [node]);
  const room = useRef(0);
  const row = useRef(0);
  const items = useRef(new Map<string, FitItem>());
  const frame = useRef<number | null>(null);
  const update = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const measured = [...items.current.values()].sort((a, b) => a.x - b.x);
      // A hidden or not-yet-laid-out shell has no measurements to replace its last fit.
      if (room.current <= 0 || row.current <= 0 || !measured.some(item => item.width > 0)) return;
      report(navOverflow(room.current, row.current, measured));
    });
  }, [report]);
  useEffect(() => {
    update();
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      report(undefined);
    };
  }, [report, update]);
  const measure = useMemo<FitMeasure>(() => ({
    row(width) { row.current = width; update(); },
    item(key, item) {
      if (item) items.current.set(key, item); else items.current.delete(key);
      update();
    },
  }), [update]);
  return (
    <View collapsable={false} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 1, overflow: 'hidden', opacity: 0 }}
      onLayout={event => { room.current = event.nativeEvent.layout.width; update(); }}>
      <View style={{ position: 'absolute', left: 0, top: 0, width: 10000, flexDirection: 'row', alignItems: 'flex-start' }}>
        {/* A tracked host: the copy's nodes draw again only for what they read, not for every flag
            and turn of the hero (each change redrew the whole navigation's copy). */}
        <TrackedHost host={measuringHost}>
          <Measuring.Provider value>
            <Box node={copy} ctx={ctx} measure={measure} />
          </Measuring.Provider>
        </TrackedHost>
      </View>
    </View>
  );
}

/** The first press drawn in a node (its own, else a drawn descendant's), with its argument filled. */
function drawnPress(node: RNode, c: Ctx, e: Env): { action: string; arg: string } | undefined {
  if (node.kind !== 'box' || !holds(node.when, c, e)) return undefined;
  if (node.press) return { action: node.press.action, arg: fill(node.press.arg, c, e) };
  for (const child of node.children) {
    const press = drawnPress(child, c, e);
    if (press) return press;
  }
  return undefined;
}

interface FitMeasure { row(width: number): void; item(key: string, item: FitItem | null): void }

/** One item of the measuring copy, reporting its extent (and leaving the count when it goes). */
function FitCell({ id, fit, measure, children }: { id: string; fit: string | null; measure: FitMeasure; children: ReactNode }) {
  useEffect(() => () => measure.item(id, null), [id, measure]);
  return (
    <View onLayout={event => { const { x, width } = event.nativeEvent.layout; measure.item(id, { key: fit, x, width }); }}>
      {children}
    </View>
  );
}

/** Clip a layer in its own stacking context. An inset moves only the paint edge, so
 * covering a route keeps the same scroll viewport and focus coordinates for Back. */
function PaintBoundary({ children, top = 0 }: { children: ReactNode; top?: number }) {
  return (
    <View style={{ flex: 1, minHeight: 0, overflow: 'hidden', zIndex: 0, marginTop: top }}>
      <View style={{ flex: 1, minHeight: 0, marginTop: -top }}>{children}</View>
    </View>
  );
}

function detailRoute(host: SkinHost, node: RNode): boolean {
  return host.env.route === 'title' || host.env.route === 'person' || node.testId === 'detail-route';
}

/** A route tree: its root's children scroll in the route's own vertical ScrollView. `after` is a
 * tree drawn in the same view after the route's own nodes (search, in home's view, while a query is
 * open); `lead` is the host's own element drawn first in that scroll (Apple TV search's Back). */
function SkinRouteView({ host, node, after, lead = null, hideLibraryViews = false, openingFocus = true, ctx: rootCtx = ROOT_CONTEXT }: {
  host: SkinHost; node: RNode; after?: RNode; lead?: ReactNode; hideLibraryViews?: boolean;
  /** The root binding context (a screen document's: screen/items screenRoot). */
  ctx?: Ctx;
  /** Off where focus belongs elsewhere as the route opens (Apple TV's search keyboard above results). */
  openingFocus?: boolean;
}) {
  useFocusStyles();
  useSearchPaint(host.env.search, 'settled');
  const opening = useRouteFocus(opensWithFocus(host.env.route, Platform.isTV, Platform.OS));
  const focus = openingFocus ? opening : null;
  const episodeNav = useMemo(episodeNavigation, []);
  const loading = useRef<SkinHost | null>(null);
  const gridWaiting = useRef(false);
  const [, reveal] = useState(0);
  const active = useContext(ScreenActive);
  const section = host.env.route === 'home' || host.env.route === 'library';
  const [homeSecondaryReady, setHomeSecondaryReady] = useState(false);
  const stageHome = active && liteRender() && guidedTvFocus() && usesStaticDocumentMotion()
    && host.env.route === 'home' && host.env.load === 'ready'
    && !host.env.query && !!host.env.home?.hero.length && hasHomeHero(node);
  const showHomeSecondary = !stageHome || homeSecondaryReady;
  if (section && host.env.load === 'loading') loading.current = host;
  const layout = useMemo<RouteLayoutValue>(() => ({
    ...scrollListeners(),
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
  const cover = host.env.load === 'ready' ? loading.current : null;
  // The cover is the skeleton held over the content until it has laid out. It is opaque (the page's
  // own ground): a see-through cover showed the skeleton and the content over each other. Once the
  // content is drawn the cover leaves with a short fade.
  const [leaving, setLeaving] = useState<SkinHost | null>(null);
  const shown = useRef<SkinHost | null>(null);
  useLayoutEffect(() => {
    if (cover) shown.current = cover;
    else if (shown.current) {
      setLeaving(shown.current);
      shown.current = null;
    }
  }, [cover]);
  const ground = uiOf(host.doc).page;
  const clearLeaving = useCallback(() => setLeaving(null), []);
  const loadingLibraryNav = host.env.route === 'library' && (host.env.load !== 'ready' || !!cover || !!leaving);
  // Once TV content is ready, keep its switch in the focus tree even while the cover fades.
  const floatingLibraryNav = loadingLibraryNav && !(Platform.isTV && host.env.load === 'ready');
  const navTop = hasFlowHeader(host.doc.document.slots?.shell) ? 0 : 56 + host.viewport.insets.top;
  const content = (
    <>
      <HomeSecondaryContent.Provider value={showHomeSecondary}><TrackedHost host={host}><NavFit.Provider value={null}>
        <EpisodeNavigation.Provider value={episodeNav}><RouteFocusContext.Provider value={focus}>
          <RouteLayout.Provider value={layout}><RouteLead.Provider value={lead}>
            <InstantContent.Provider value={section && host.env.load === 'ready'}>
              <HiddenLibraryNav.Provider value={hideLibraryViews || floatingLibraryNav}>
                {floatingLibraryNav && host.env.load !== 'ready' ? (
                  <View style={{ flex: 1, paddingTop: navTop === 0 ? 48 : 16 }}><SkinNode node={node} ctx={rootCtx} route after={after} /></View>
                ) : <SkinNode node={node} ctx={rootCtx} route after={after} />}
              </HiddenLibraryNav.Provider>
            </InstantContent.Provider>
          </RouteLead.Provider></RouteLayout.Provider>
        </RouteFocusContext.Provider></EpisodeNavigation.Provider>
      </NavFit.Provider></TrackedHost></HomeSecondaryContent.Provider>
      {cover || leaving ? (
        <SkeletonCover key={cover ? 'held' : 'leaving'} host={(cover ?? leaving)!} node={node} ground={ground}
          leaving={!cover} onGone={clearLeaving} />
      ) : null}
      {liteRender() && active && showHomeSecondary && host.env.route === 'home' && host.env.load === 'ready' && !cover && !leaving && !host.env.query
        ? <HomeWarmup host={host} onScroll={layout.onScroll} /> : null}
      {host.env.route === 'home' && host.env.homeSlow ? (
        <View style={StyleSheet.absoluteFill}>
          <Host.Provider value={host}><Widget node={HOME_SLOW_NODE} ctx={ROOT_CONTEXT} /></Host.Provider>
        </View>
      ) : null}
      {floatingLibraryNav && host.doc.libraryViews && !hideLibraryViews ? (
        <View style={{ position: 'absolute', top: navTop, left: 0, right: 0, zIndex: 20 }}>
          <Host.Provider value={host}><LoadingLibraryNav.Provider value><SkinNode node={host.doc.libraryViews} ctx={ROOT_CONTEXT} /></LoadingLibraryNav.Provider></Host.Provider>
        </View>
      ) : null}
    </>
  );
  return detailRoute(host, node)
    ? <PaintBoundary>{content}</PaintBoundary>
    : <View style={{ flex: 1 }}>{content}</View>;
}

function SkinRouteWithTitleActions(props: Parameters<typeof SkinRouteView>[0]) {
  const { host } = props;
  return host.env.route === 'title'
    ? <TitleVersionsScope key={host.env.entry} id={host.env.detail?.title[0]?.id ?? ''} host={host}>{scoped => <SkinRouteView {...props} host={scoped} />}</TitleVersionsScope>
    : <SkinRouteView {...props} />;
}

export const SkinRoute = memo(SkinRouteWithTitleActions, (a, b) => a.node === b.node && a.after === b.after && a.lead === b.lead && a.ctx === b.ctx
  && a.hideLibraryViews === b.hideLibraryViews && a.openingFocus === b.openingFocus
  && sameRouteHost(a.host, b.host, [b.node, b.after, b.host.doc.libraryViews]));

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

/** A menu's leaving motion: it lifts a little and fades, quicker than it came (presence.tsx). It
 * takes no presses while it goes. */
const MENU_LEAVE = {
  animationName: { from: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] }, to: { opacity: 0, transform: [{ translateY: -4 }, { scale: 0.97 }] } },
  animationDuration: MOTION.quick, animationTimingFunction: EASE_IN, animationFillMode: 'both', pointerEvents: 'none',
};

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

/** A screen press with its arguments and optimistic patch filled where it was drawn. */
function screenPress(press: RPress, arg: string, node: RNode, ctx: Ctx, env: Env): ScreenPress {
  const args = Object.fromEntries(Object.entries(press.args ?? {}).map(([name, value]) => {
    const raw = press.argValues?.[name];
    return [name, raw ? screenArg(raw(ctx, env), fill(value, ctx, env), ctx) : fill(value, ctx, env)];
  }));
  const o = press.optimistic;
  return {
    action: press.action, arg, args,
    ...(o ? { optimistic: { ...(o.record ? { record: fill(o.record, ctx, env) } : {}), ...(o.source ? { source: o.source } : {}), path: o.path,
      value: o.raw ? screenArg(o.raw(ctx, env), fill(o.value, ctx, env), ctx) : fill(o.value, ctx, env) } } : {}),
    control: fill(node.id, ctx, env) || fill(node.testId, ctx, env) || fill(node.label, ctx, env) || `${press.action}:${arg}`,
  };
}

/** A whole-hole argument's raw value when it is one a plugin action takes, else its text. */
function screenArg(raw: unknown, text: string, ctx: Ctx): ScreenArg {
  const value = ctx.screen ? derefValue(raw, ctx.screen.record) : raw;
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  if (Array.isArray(value) && value.every(v => typeof v === 'string')) return value as string[];
  return text;
}

/** How many times a node's onChange value has changed while drawn (screens). */
const ChangeCount = createContext(0);

/** Redraws its node afresh each time its onChange value changes, so the node's change motion plays
 * from the start; the first draw plays nothing. */
function Changed({ node, ctx, route, after, hero }: { node: RNode; ctx: Ctx; route?: boolean; after?: RNode; hero?: boolean }) {
  const { env } = useHost();
  const value = fill(node.onChange!.value, ctx, env);
  const last = useRef(value);
  const count = useRef(0);
  if (last.current !== value) {
    last.current = value;
    count.current++;
  }
  return <ChangeCount.Provider value={count.current}>
    <SkinNodeView key={count.current} node={node} ctx={ctx} route={route} after={after} hero={hero} changed />
  </ChangeCount.Provider>;
}

/** A node's onChange motion while it plays (after a change), else nothing. */
function useChangeMotion(node: RNode, still: boolean): Record<string, unknown> | undefined {
  const changes = useContext(ChangeCount);
  return node.onChange && changes > 0 ? animation(node.onChange.motion, {}, still, 0) : undefined;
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

function SkinNodeView({ node, ctx: given, route, after, hero, changed }: { node: RNode; ctx: Ctx; route?: boolean; after?: RNode; hero?: boolean; changed?: boolean }) {
  // Screens: this node reads records through its own reader, so a push redraws only its readers.
  const ctx = useScopedReads(given);
  useSearchRenderCommit(node.kind, !!(ctx.searchTitle || ctx.searchResult || ctx.searchSource));
  // Development: a probe (tools/perf/screen-record-push.ts) may count which nodes draw.
  if (__DEV__) (globalThis as { __velaRenderProbe?: (node: RNode, ctx: Ctx) => void }).__velaRenderProbe?.(node, ctx);
  // A row's arrows read its pager: they, and nothing else, redraw when the row reports its ends.
  usePager(readsPager(node) ? ctx.row?.id : undefined);
  const { env, nativeGridIntent } = useHost();
  const loadingLibraryNav = useContext(LoadingLibraryNav);
  const hiddenLibraryNav = useContext(HiddenLibraryNav);
  const surfaceSlots = useContext(SurfaceSlots);
  const horizontal = useContext(RowScroll) !== null;
  // With shelves out of the opening frame, its pagination sentinel must also stay unmounted.
  if ((node.kind === 'repeat' && node.over === 'home.rows' || node.kind === 'widget' && node.widget === 'sentinel')
    && !use(HomeSecondaryContent)) return null;
  if (node.kind === 'box' && !ownerAllowsPress(node.press, ctx, env)) return null;
  if (!loadingLibraryNav && node.id === 'vela-library-views' && env.route === 'library' && env.load !== 'ready') return null;
  if (hiddenLibraryNav && node.kind === 'box' && node.base.style.position === 'sticky'
    && node.children.some(child => child.id === 'vela-library-views')) {
    return <View style={{ opacity: 0, width: '100%' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Box node={node} ctx={ctx} route={route} after={after} hero={hero} />
    </View>;
  }
  if (hiddenLibraryNav && node.id === 'vela-library-views' && (node.kind === 'box' || node.kind === 'widget')) {
    return <View style={{ opacity: 0, width: '100%' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {node.kind === 'box' ? <Box node={node} ctx={ctx} /> : <Widget node={node} ctx={ctx} />}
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
    const rail = horizontal && nativeGridIntent && node.over === 'row.items';
    const positions: boolean[] = [];
    const SurfaceRow = node.over === 'home.rows' || node.over === 'library.rows' ? surfaceSlots?.row : undefined;
    const contexts = items(node, ctx, env).filter(c => holds(node.when, c, env) && (!c.row?.surface || !!SurfaceRow));
    const draw = (c: Ctx) => {
      const key = steadyHero ? `hero-shown-${shown++}` : itemKey(node, c, env);
      // Plugin rows supply their own surface in place of the skin's row template.
      if (c.row?.surface && SurfaceRow) return <SurfaceRow key={key} id={c.row.id} surface={c.row.surface} />;
      const context = c.row && c.row !== ctx.row ? { ...c, rowVisibleCount: visibleRowItems(node.item, c, env) } : c;
      return <SkinNode key={key} node={node.item} ctx={context} hero={node.over === 'home.hero'} />;
    };
    const lazy = !node.items && lazyRepeats() ? LAZY_REPEATS[node.over] : undefined;
    if (lazy && !rail && node.over !== 'detail.related') return <LazyRepeat {...lazy} items={contexts} draw={draw}
      laterShelf={node.over === 'row.items' && !!ctx.row && ctx.index > 0} />;
    const drawn = contexts.map(draw);
    if (rail) {
      for (const c of contexts) positions.push(railFocusable(node.item, c, env));
      return <HorizontalIntentRepeat lazy={lazy} items={drawn} positions={positions} />;
    }
    const TitlePanels = node.over === 'detail.related' ? surfaceSlots?.titlePanels : undefined;
    const title = TitlePanels ? env.detail?.title[0] : undefined;
    if (TitlePanels && title) drawn.push(<TitlePanels key="surface-title-panels" id={title.id} kind={title.kind} />);
    return lazy ? <LazyRepeat {...lazy} children={drawn} /> : <>{drawn}</>;
  }
  // A menu or drawer that opens with a motion also leaves with one (not on TV, whose focus motion
  // is the only one).
  if (node.kind === 'box' && node.press?.action !== 'openLink' && node.escape?.length && node.motion && !Platform.isTV) {
    return <MenuPresence shown={holds(node.when, ctx, env)} still={env.still}><Box node={node} ctx={ctx} route={route} after={after} hero={hero} /></MenuPresence>;
  }
  if (!holds(node.when, ctx, env)) return null;
  // Screens: a node whose bound value changes plays its onChange motion (a score pops).
  if (node.onChange && !changed) return <Changed node={node} ctx={ctx} route={route} after={after} hero={hero} />;
  switch (node.kind) {
    case 'box': return node.press?.action === 'openLink'
      ? <OpenLinkControl press={node.press} node={node} ctx={ctx}><Box node={node} ctx={ctx} route={route} after={after} hero={hero} /></OpenLinkControl>
      : node.group && node.press && env.route === 'home' && ctx.row?.previewOnFocus && !liteRender()
        ? <PreviewCardBox node={node} ctx={ctx} />
      : (plainBoxes || liteRender()) && !route && !after && !hero && plainBox(node)
      ? <PlainBox node={node} ctx={ctx} /> : <Box node={node} ctx={ctx} route={route} after={after} hero={hero} />;
    case 'text': return <TextNode node={node} ctx={ctx} />;
    case 'image': return <ImageNode node={node} ctx={ctx} />;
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
  && a.after === b.after && a.hero === b.hero
  && (a.ctx === b.ctx || Object.keys(a.ctx).length === Object.keys(b.ctx).length
    && (Object.keys(a.ctx) as (keyof Ctx)[]).every(key => a.ctx[key] === b.ctx[key] || key === 'screen' && sameScreenScope(a.ctx.screen, b.ctx.screen))));

/** A screen scope that differs only in its reader: every screen node reads through its own reader
 * (useScopedReads), so a parent's new reader (a record it read changed) does not redraw its children. */
function sameScreenScope(a: Ctx['screen'], b: Ctx['screen']): boolean {
  return !!a && !!b && a.page === b.page && a.state === b.state && a.items === b.items && a.source === b.source && !!a.source;
}

// ---- Style: layers, overlays, translation ----

/** Whether a node's motion depends on its screen being active: only an endless one does. */
function readsActivity(node: RNode): boolean {
  return node.motion?.iterations === 'infinite';
}

const MOVES = new Set(['scale', 'translate', 'rotate', 'transition', 'animation']);

function filled(css: CssT | undefined, c: Ctx, e: Env, still: boolean): Css {
  const out: Css = {};
  for (const [row, value] of Object.entries(css ?? {})) {
    if (still && MOVES.has(row)) continue;
    const text = fillRow(row, value, c, e);
    if (text !== undefined) out[row] = text;
  }
  return out;
}

interface Interaction { hover: boolean; focus: boolean; active: boolean }

/** The rows in force: the first holding state's layer (or the base), its overlays, then pressed and disabled. */
function rowsFor(node: RNode, c: Ctx, e: Env, ui: Interaction, group: GroupState | null, disabled: boolean): Css {
  // The holding state's overlays replace the node's; a state without one keeps the node's (docs/skin-schema.md).
  const state: Layer | undefined = node.states.find(s => holds(s.when, c, e))?.layer;
  const look = (kind: 'hover' | 'focus' | 'groupHover' | 'groupFocus') => state?.[kind] ?? node.base[kind];
  const rows: Css = filled((state ?? node.base).style, c, e, false);
  // `outline: auto` in a plain style is the platform's focus ring (CSS's :focus-visible outline):
  // it draws only while the node is focused. Written inside a focus look, it applies as written.
  const ring = rows.outline === 'auto';
  if (ring) delete rows.outline;
  const overlay = (css: CssT | undefined) => Object.assign(rows, filled(css, c, e, e.still));
  if (group?.hover) overlay(look('groupHover'));
  if (group?.focus) overlay(look('groupFocus'));
  if (ui.hover) overlay(look('hover'));
  // On TV, focus is the only pointer: a node with a hover look and no focus look shows its hover look.
  if (ui.focus) overlay(look('focus') ?? (Platform.isTV ? look('hover') : undefined));
  if (ui.focus && ring && rows.outline === undefined) rows.outline = 'auto';
  if (ui.active) overlay(node.active);
  if (disabled) overlay(node.disabledStyle);
  return rows;
}

function paintedGroup(node: RNode, ctx: Ctx, env: Env, viewport: Viewport, fontSize: number,
  ui: Interaction, group: GroupState | null, disabled: boolean, focus: SharedValue<boolean | null>): FocusPaint {
  const variant = (on: boolean): PaintStyle => {
    const { own } = split(rowsFor(node, ctx, env, ui, { hover: group?.hover ?? false, focus: on }, disabled));
    const { style } = translatedBox(own, viewport, fontSize, stableRadiusFor(node));
    return { boxShadow: style.boxShadow ?? [], opacity: style.opacity ?? 1, transform: style.transform ?? [] };
  };
  return { focus, idle: variant(false), selected: variant(true), reactFocused: group?.focus ?? false, childFocused: group?.childFocused, hideFocus: group?.hideFocus };
}

const cache = new Map<string, unknown>();
function cached<T>(key: string, make: () => T): T {
  key = `${liteRender()}:${key}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit as T;
  const value = make();
  if (cache.size > 6000) cache.clear();
  cache.set(key, value);
  return value;
}

function split(rows: Css): { own: Css; inherited: Css } {
  const own: Css = {}, inherited: Css = {};
  for (const [row, v] of Object.entries(rows)) (INHERITED.has(row) ? inherited : own)[row] = v;
  return { own, inherited };
}


/** CSS flex items shrink, but a column item never below its content (min-height: auto); Yoga has
 * no automatic minimum, so natively a column's items keep their size unless the document says
 * how they shrink. Row items shrink, as CSS's do, so long text can ellipsize. */
function shrinkFor<T extends object>(style: T, own: Css, parent: 'row' | 'column'): T {
  if (web || parent === 'row' || own['flex-shrink'] !== undefined || own.flex !== undefined) return style;
  return { ...style, flexShrink: 0 };
}

const nativeRadius = new WeakMap<RNode, boolean>();
function stableRadiusFor(node: RNode): boolean {
  if (Platform.OS !== 'android') return false;
  const known = nativeRadius.get(node);
  if (known !== undefined) return known;
  const hasRadius = (css?: CssT) => css?.['border-radius'] !== undefined;
  const found = hasRadius(node.active) || hasRadius(node.disabledStyle)
    || [node.base, ...node.states.map(state => state.layer)].some(layer =>
      [layer.style, layer.hover, layer.focus, layer.groupHover, layer.groupFocus].some(hasRadius));
  nativeRadius.set(node, found);
  return found;
}

const viewportWidth = (viewport: Viewport) => viewport.width;
const viewportHeight = (viewport: Viewport) => viewport.height;
const viewportHeaderTop = (viewport: Viewport) => viewport.headerTop;

function boxTranslation(rows: Css, fontSize: number, stableRadius = false) {
  return cached(`box|${fontSize}|${stableRadius}|${JSON.stringify(rows)}`,
    () => memoizeViewportStyle(viewport => boxStyle(rows, measure(viewport, fontSize), stableRadius)));
}

function translatedBox(rows: Css, viewport: Viewport, fontSize: number, stableRadius = false) {
  return boxTranslation(rows, fontSize, stableRadius)(viewport);
}

function textTranslation(rows: Css, fontSize: number) {
  return cached(`text|${fontSize}|${JSON.stringify(rows)}`,
    () => memoizeViewportStyle(viewport => textStyle(rows, measure(viewport, fontSize))));
}

/** The web ARIA a pressable box's own state carries, on the button that takes its focus. */
function pressAria(a11y: ReturnType<typeof a11yProps>, node: RNode, expanded: boolean | undefined): Record<string, unknown> {
  const own = a11y as Record<string, unknown>;
  return {
    ...(a11y.accessibilityState?.selected !== undefined ? { 'aria-selected': a11y.accessibilityState.selected } : {}),
    ...(expanded !== undefined ? { 'aria-expanded': expanded, 'aria-haspopup': node.a11y?.haspopup ?? 'true' } : {}),
    ...(own['aria-current'] !== undefined ? { 'aria-current': own['aria-current'] } : {}),
    ...(own['aria-pressed'] !== undefined ? { 'aria-pressed': own['aria-pressed'] } : {}),
  };
}

/** `group` is a web (ARIA) role only: React Native's Android accessibility delegate throws on it
 * (opening a title page closed the app) and iOS has no such role. Native draws a group as a plain
 * view, which TalkBack and VoiceOver already read as one. */
const GROUP_ROLE = Platform.OS === 'web' ? 'group' : undefined;

function a11yProps(node: RNode, c: Ctx, e: Env) {
  const role = node.role === 'heading' ? 'header' : node.role === 'button' ? 'button' : node.role === 'link' ? 'link' : node.role === 'tab' ? 'tab' : node.role === 'img' ? 'image' : node.role === 'group' ? GROUP_ROLE : node.role === 'region' ? 'summary' : undefined;
  // The first state that holds may rename the control (a pause button that becomes play).
  const named = node.states.find(state => holds(state.when, c, e))?.layer.label ?? node.label;
  const label = named ? fill(named, c, e) : undefined;
  const state = node.a11y && {
    selected: node.a11y.selected ? holds(node.a11y.selected, c, e) : undefined,
    expanded: node.a11y.expanded ? holds(node.a11y.expanded, c, e) : undefined,
    checked: node.a11y.checked ? holds(node.a11y.checked, c, e) : undefined,
  };
  const current = node.a11y?.current ? holds(node.a11y.current, c, e) : undefined;
  const pressed = node.a11y?.pressed ? holds(node.a11y.pressed, c, e) : undefined;
  return {
    accessibilityRole: role,
    role: web && node.role === 'status' ? ('status' as const) : web && node.role === 'navigation' ? ('navigation' as const) : undefined,
    accessibilityLiveRegion: node.role === 'status' && (web || Platform.OS === 'android')
      ? ('polite' as const) : undefined,
    accessibilityLabel: label || undefined,
    accessibilityState: state,
    ...(web && node.role === 'heading' && node.level ? { 'aria-level': node.level } : {}),
    ...(web && current !== undefined ? { 'aria-current': current ? 'page' : undefined } : {}),
    ...(web && pressed !== undefined ? { 'aria-pressed': pressed } : {}),
    ...(web && node.a11y?.haspopup ? { 'aria-haspopup': node.a11y.haspopup } : {}),
    ...(web && node.a11y?.title ? { title: fill(node.a11y.title, c, e) } : {}),
    accessibilityElementsHidden: node.hidden || undefined,
    importantForAccessibility: node.hidden ? ('no-hide-descendants' as const) : undefined,
    testID: node.testId ? fill(node.testId, c, e) : undefined,
    nativeID: node.id ? fill(node.id, c, e) : undefined,
  };
}

// ---- Box ----

interface StickyHeaderProps {
  children?: ReactNode;
  scrollAnimatedValue: RNAnimated.Value;
  nextHeaderLayoutY?: number;
  onLayout(event: LayoutChangeEvent): void;
}

/** Native ScrollView's default sticky wrapper forces zIndex 10. A backdrop must retain its
 * authored order below foreground content, just as position: sticky does on the web. */
const NativeStickyHeader = forwardRef<{ setNextHeaderY(y: number): void }, StickyHeaderProps>(function NativeStickyHeader(props, ref) {
  const { scrollAnimatedValue } = props;
  type ChildProps = { node?: RNode; ctx?: Ctx; children?: ReactNode; onLayout?: (event: LayoutChangeEvent) => void };
  const children = Children.only(props.children) as ReactElement<ChildProps>;
  const host = useHost();
  const [layout, setLayout] = useState<StickyLayout | null>(null);
  const [nextY, setNextY] = useState(props.nextHeaderLayoutY);
  const [explicitOffset, setExplicitOffset] = useState(0);
  useImperativeHandle(ref, () => ({ setNextHeaderY: setNextY }), []);
  // TV reading stops wrap the same child without changing its stacking or focus identity.
  const child = children.type === ReadingStop.Provider ? Children.only(children.props.children) as ReactElement<ChildProps> : children;
  const { node, ctx } = child.props;
  const group = useGroupLook(node);
  const rows = node ? rowsFor(node, ctx ?? ROOT_CONTEXT, host.env, { hover: false, focus: false, active: false }, group, false) : {};
  const zIndex = Number(rows['z-index'] ?? 0) || 0;
  const translateY = useMemo(() => {
    if (!layout) return scrollAnimatedValue.interpolate({ inputRange: [0, 1], outputRange: [0, 0] });
    const limit = stickyLimit(layout, nextY);
    return scrollAnimatedValue.interpolate({
      inputRange: [layout.y, layout.y + (Number.isFinite(limit) && limit > 0 ? limit : 1)],
      outputRange: [0, limit === 0 ? 0 : Number.isFinite(limit) ? limit : 1],
      extrapolateLeft: 'clamp', extrapolateRight: Number.isFinite(limit) ? 'clamp' : 'extend',
    });
  }, [layout, nextY, scrollAnimatedValue]);
  // Fabric's hit testing needs the settled transform in its shadow tree too. Drawing stays
  // native-driven during the gesture; only publish the explicit value once scrolling pauses. A TV
  // has no touch to hit-test (its focus moves by native view positions, which the native-driven
  // transform already moves), and each publish was a React commit after every D-pad scroll that
  // relaid out the page: in a long library it doubled the JS work of a press up or down (#60).
  useEffect(() => {
    if (!layout || Platform.isTV) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listener = scrollAnimatedValue.addListener(({ value }) => {
      clearTimeout(timer);
      timer = setTimeout(() => setExplicitOffset(stickyOffset(value, layout, nextY)), 32);
    });
    return () => { scrollAnimatedValue.removeListener(listener); clearTimeout(timer); };
  }, [scrollAnimatedValue, layout, nextY]);
  const onLayout = (event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    setLayout(previous => previous?.y === y && previous.height === height ? previous : { y, height });
    props.onLayout(event);
    children.props.onLayout?.(event);
  };
  return <RNAnimated.View collapsable={false} onLayout={onLayout} pointerEvents="box-none"
    style={{ zIndex, transform: [{ translateY }] }}
    passthroughAnimatedPropExplicitValues={{ style: { transform: [{ translateY: explicitOffset }] } }}>
    {children}
  </RNAnimated.View>;
});

const androidHeroButtons = new Map<number, TVHeroGroup>();
let androidHeroKeysSubscribed = false;

function bindAndroidHeroButton(target: Focusable, group: TVHeroGroup) {
  const tag = findNodeHandle(target as HostInstance);
  if (tag == null) return;
  androidHeroButtons.set(tag, group);
  if (!androidHeroKeysSubscribed) {
    androidHeroKeysSubscribed = true;
    DeviceEventEmitter.addListener('velaAndroidTVKey', (event: AndroidHeroKey) => {
      const direction = androidHeroKeyDirection(event);
      const owner = event.heroTag === undefined ? undefined : androidHeroButtons.get(event.heroTag);
      if (direction === undefined || !owner?.step) return;
      if (owner.pending) {
        owner.pending.inputs.push({ direction });
      } else if (androidHeroPageDirection(event)) {
        owner.pending = { direction, inputs: [] };
        owner.step(direction);
      }
    });
  }
  return () => { androidHeroButtons.delete(tag); };
}

/** Android TV grids drawn a batch at a time (GridTrack), and the remote's presses they keep: one
 * listener for all of them, each taking the presses made on its own cards. */
const androidGrids = new Set<GridFocus>();
let androidGridKeysSubscribed = false;

function listenGridKeys(grid: GridFocus) {
  androidGrids.add(grid);
  if (!androidGridKeysSubscribed) {
    androidGridKeysSubscribed = true;
    DeviceEventEmitter.addListener('velaAndroidTVKey', (event: GridKey) => {
      for (const each of [...androidGrids]) each.key(event);
    });
  }
  return () => { androidGrids.delete(grid); };
}

/** The grid card a button belongs to (GridTrack's cells on Android TV). */
interface GridCellValue { grid: GridFocus; index: number; immediate?: boolean }
const GridCell = createContext<GridCellValue | null>(null);

/** Use the paint-only path by default on hosts where it was previously enabled. Devices on
 * the lightweight tier also use it, with ordinary Box retained for focus guides. */
const plainBoxes = Platform.OS === 'android';
const lazyRepeats = () => plainBoxes || liteRender();

/** The artwork fits the card's width while its height stays tied to the original poster. */
function usePreviewArtworkStyle<T extends ViewStyle>(node: Extract<RNode, { kind: 'box' }>, style: T): T {
  const layout = node.children.some(child => child.kind === 'widget' && child.widget === 'cardPreview')
    ? use(CardPreviewLayout) : null;
  return layout?.artwork === node ? { ...style, height: layout.artworkHeight, aspectRatio: undefined } : style;
}

/** Box's drawing of a box that only draws: its style in its group's and state's look, its text
 * inheritance, pointer policy and accessibility, and its children, without the press, focus,
 * scroll, hero, motion and menu machinery (and their hooks and effects) Box keeps for the rest. */
function PlainBox({ node, ctx }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx }) {
  const host = useHost();
  const { env } = host;
  const measuring = useContext(Measuring);
  const readingStop = useContext(ReadingStop);
  const unfocusable = useContext(Unfocusable);
  const parentText = useContext(Inherited);
  const parentGroup = useGroupLook(node);
  const focusPaint = supportsGroupFocusPaint(node) ? use(GroupFocusPaint) : null;
  const parentDirection = useContext(Direction);
  const parentPointer = useContext(PointerInheritance);
  const band = useContext(Band);
  const resume = useContext(PressLabelContent) === 'resume';
  // A reading stop draws a stop button, and the measuring copy its layout-only rows: Box's (both
  // fixed by where the box sits, so the box never moves between the two).
  if (measuring || (readingStop && !unfocusable) || (!plainBoxes && tvGuide(node, env, band, ctx))) {
    return <Box node={node} ctx={ctx} />;
  }
  const disabled = node.disabled ? holds(node.disabled, ctx, env) : false;
  const rows = rowsFor(node, ctx, env, IDLE, parentGroup, disabled);
  wrapActionRow(node, rows);
  if (resume) fitHeroResumePart(node, rows);
  const { own, inherited } = split(rows);
  const text = selectViewport(host, 'inherited', v => inheritFrom(parentText, inherited, v));
  const pageBottom = usePageTopForRows(own, host);
  const translate = boxTranslation(own, text.fontSize, stableRadiusFor(node));
  const translated = selectViewport(host, 'box-style', pageBottom === undefined ? translate : v => translate(pageViewport(v, pageBottom)));
  if (translated.fx.hidden) return null;
  const style = usePreviewArtworkStyle(node, shrinkFor(translated.style, own, parentDirection) as typeof translated.style);
  const pointer = pointerPolicy(style.pointerEvents, parentPointer);
  const paint = focusPaint ? paintedGroup(node, ctx, env, host.viewport, text.fontSize, IDLE, parentGroup, disabled, focusPaint) : null;
  const Frame = (paint ? FocusPaintFrame : frameFor(node)) as typeof AView;
  const direction = String(style.flexDirection ?? 'column').startsWith('row') ? 'row' : 'column';
  let element: ReactNode = (
    <Frame style={{ ...style, pointerEvents: pointer.box } as ViewStyle} {...(paint ? { paint } : {})} {...a11yProps(node, ctx, env)}>
      {paintBackground(style.backgroundImage, style as ViewStyle)}
      {node.children.map((child, i) => <SkinNode key={i} node={child} ctx={ctx} />)}
    </Frame>
  );
  element = <Direction.Provider value={direction}>{element}</Direction.Provider>;
  // Inside a band the box is no band of its own (Box's Band provider).
  if (band) element = <Band.Provider value={false}>{element}</Band.Provider>;
  return (
    <Inherited.Provider value={text}>
      <PointerInheritance.Provider value={pointer.content}>{element}</PointerInheritance.Provider>
    </Inherited.Provider>
  );
}

interface CardExpansion {
  artwork: RNode;
  artHeightPerWidth: number;
  aspect: number;
  frame: React.RefObject<HostInstance | null>;
  expand(aspect: number): void;
}

function PreviewCardBox({ node, ctx }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx }) {
  const [aspect, expand] = useState(0);
  const frame = useRef<HostInstance>(null);
  useLayoutEffect(() => {
    if (!web || !aspect) return;
    const card = frame.current as unknown as HTMLElement | null;
    const shelf = card?.closest<HTMLElement>('[data-vela-row]');
    if (!card || !shelf) return;
    const reveal = () => {
      const viewport = shelf.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      const delta = bounds.left < viewport.left ? bounds.left - viewport.left : bounds.right - viewport.right;
      if (bounds.left < viewport.left - 0.5 || bounds.right > viewport.right + 0.5) shelf.scrollLeft += delta;
    };
    // Reanimated changes CSS width over time. Track the DOM box throughout the transition.
    const observer = new ResizeObserver(reveal);
    observer.observe(card);
    reveal();
    return () => observer.disconnect();
  }, [aspect]);
  for (const artwork of node.children) {
    if (artwork.kind !== 'box') continue;
    const preview = artwork.children.find(child => child.kind === 'widget' && child.widget === 'cardPreview');
    if (preview?.kind !== 'widget' || !preview.params.artHeightPerWidth) continue;
    const [width, height] = rowCardAspect(ctx.row?.card)?.split('/').map(Number) ?? [];
    const artHeightPerWidth = width && height ? height / width : Number(preview.params.artHeightPerWidth);
    if (artHeightPerWidth > 0) return <Box node={node} ctx={ctx} cardExpansion={{ artwork, artHeightPerWidth, aspect, frame, expand }} />;
  }
  return <Box node={node} ctx={ctx} />;
}

function Box({ node, ctx, route, after, hero, measure, cardExpansion }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx; route?: boolean; after?: RNode; hero?: boolean; measure?: FitMeasure; cardExpansion?: CardExpansion }) {
  const host = useHost();
  const measuring = useContext(Measuring);
  const reportNav = useContext(NavFit);
  const inResume = useContext(PressLabelContent) === 'resume';
  const lead = useContext(RouteLead);
  const { env } = host;
  const titleControl = node.testId === 'detail-close' || node.testId === 'detail-back' ? node.testId : undefined;
  const titleChrome = env.route === 'title' && titleControl ? use(TitleChromeLayout) : undefined;
  const [cardMenu, setCardMenu] = useState<{ anchor: CardMenuAnchor; mode: CardMenuOpenMode } | null>(null);
  // Only the hero reads the hero's count and index: every other box redraws without them.
  const swipe = useHeroSwipe(!!hero, hero ? env.home?.hero.length ?? 0 : 0, hero ? env.heroIndex : 0, host.dispatch);
  const heroParent = useContext(HeroInteraction);
  const ownTVHero = useMemo<TVHeroGroup | null>(() =>
    Platform.isTV && hero ? { focus: heroFocusCarry<Focusable>() } : null, [hero]);
  const tvHero = ownTVHero ?? (typeof heroParent === 'object' ? heroParent : null);
  const buttonCarry = tvHero?.focus;
  const heroCount = ownTVHero ? env.home?.hero.length ?? 0 : 0;
  const heroIndex = ownTVHero ? env.heroIndex : 0;
  useLayoutEffect(() => {
    if (!ownTVHero) return;
    ownTVHero.step = heroCount > 1 ? host.stepHero : undefined;
  }, [ownTVHero, heroCount, host.stepHero]);
  useLayoutEffect(() => {
    if (ownTVHero?.pending === undefined) return;
    const frame = requestAnimationFrame(() => {
      const pending = ownTVHero.pending;
      ownTVHero.pending = undefined;
      if (!pending) return;
      ownTVHero.focus.take();
      const buttons = ownTVHero.focus.visualTargets();
      if (!buttons.length) return;
      const result = heroAfterTurn(buttons.length, pending.direction, pending.inputs);
      buttons[result.focus]?.requestTVFocus?.();
      if ('turn' in result && ownTVHero.step) {
        ownTVHero.pending = { direction: result.turn, inputs: result.remaining };
        ownTVHero.step(result.turn);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [ownTVHero, heroIndex]);
  useFocusedTVKeys(systemTvFocus() && !!ownTVHero, event => {
    const input = appleHeroInput(event);
    if (!input || !ownTVHero) return;
    if (ownTVHero.pending) {
      ownTVHero.pending.inputs.push(input);
      return;
    }
    const current = ownTVHero.focus.current()?.target;
    if (!current) return;
    const buttons = ownTVHero.focus.visualTargets();
    const index = buttons.indexOf(current);
    const move = heroHorizontalMove(index, buttons.length, input);
    if (move.turn !== undefined && ownTVHero.step) {
      ownTVHero.pending = { direction: move.turn, inputs: [] };
      ownTVHero.step(move.turn);
    } else if (move.focus !== index) {
      buttons[move.focus]?.requestTVFocus?.();
    }
  });
  const parentText = useContext(Inherited);
  const parentGroup = useGroupLook(node);
  const [ui, setUi] = useState<Interaction>({ hover: false, focus: false, active: false });
  const reportsFocusPaint = !!(host.nativeFocusPaint && node.group && node.press);
  const ownFocusPaint = useMemo(() => reportsFocusPaint ? makeMutable<boolean | null>(null) : null, [reportsFocusPaint]);
  const parentFocusPaint = supportsGroupFocusPaint(node) ? use(GroupFocusPaint) : null;
  const reportParentGroup = useContext(GroupReporter);
  const [groupUi, setGroupUi] = useState({ hover: false, focus: false });
  const scrollRef = useRef<Scroller>(null);
  const revealPreview = cardExpansion && !web ? use(RevealPreview) : null;
  const rowScrollRef = useRef<ScrollListeners | null>(null);
  const rowScrolls = rowScrollRef.current ?? (rowScrollRef.current = scrollListeners());
  const pagerWidth = node.pager ? selectViewport(host, 'pager-width', viewportWidth) : 0;
  const pagerMetrics = useRef({ x: 0, width: pagerWidth, contentWidth: 0 });
  const buttonRef = useRef<Focusable | null>(null);
  const suppressPress = useRef(false);
  const guideRef = useRef<Focusable | null>(null);
  const releaseButton = useRef<(() => void) | undefined>(undefined);
  const band = useContext(Band);
  // A section the remote reaches though it presses nothing: below a scroll's last control, or one
  // the document marks (a menu's About line).
  const unfocusable = useContext(Unfocusable);
  const readingStop = useContext(ReadingStop);
  // A box marked a reading stop, or one only while its conditions hold (vela:panel with a bound `focusable`).
  const marked = node.kind === 'box' && (node.readingStop === true || (!!node.readingStopWhen?.length && holds(node.readingStopWhen, ctx, env)));
  const stop = !unfocusable && (readingStop || (Platform.isTV && marked));
  const routeFocus = useRouteFocusContext();
  const episodeNav = useContext(EpisodeNavigation);
  const reveal = useContext(RevealContext);
  const gridCell = useContext(GridCell);
  const offsetY = useRef(0);
  const inHeader = useContext(InHeader);
  const inHero = !!heroParent || !!hero;
  const canFocusHome = !!node.press && env.route === 'home' && (inHeader || inHero || !!ctx.row);
  const header = route || hero || node.role === 'navigation' || canFocusHome ? use(ShellHeader) : null;
  const mainHeader = header?.headers.includes(node) === true;
  const homeHeader = header && (route || hero) && env.route === 'home' ? header : null;
  const homeLayout = homeHeader ? use(RouteLayout) : null;
  const homeActive = homeLayout ? use(ScreenActive) : false;
  const heroLayoutKey = useRef({});
  const homeNativeFocusRoute = !!homeLayout && !!route && host.nativeFocusPaint;
  useEffect(() => {
    if (!homeNativeFocusRoute || !homeActive) return;
    return () => host.setFlag(HERO_RAIL_FOCUSED, false);
  }, [homeNativeFocusRoute, homeActive, host.setFlag]);
  const setHeroBehind = homeHeader?.paint.setHeroBehind;
  const headerBottom = homeHeader?.bottom ?? 0;
  const updateHeroBehind = useCallback(() => {
    if (!homeActive || !homeLayout || !route) return;
    const heroEnd = Math.max(0, ...homeLayout.heroEnds.values());
    setHeroBehind?.(heroBehindHeader(heroEnd, offsetY.current, headerBottom));
  }, [homeActive, homeLayout, route, setHeroBehind, headerBottom]);
  useLayoutEffect(() => {
    if (!route || !homeLayout) return;
    updateHeroBehind();
    return homeLayout.onScroll(updateHeroBehind);
  }, [route, homeLayout, updateHeroBehind]);
  useLayoutEffect(() => {
    if (!hero || !homeLayout) return;
    const key = heroLayoutKey.current;
    return () => {
      homeLayout.heroEnds.delete(key);
      homeLayout.scrolled();
    };
  }, [hero, homeLayout]);
  // A route scrolled off its top sets flag keep-page-scrolled (kept through flag resets), so a
  // shell can back its bar once the page moves under it (cleared as the route leaves).
  const scrolled = useRef(false);
  const opened = useRef(Date.now());
  const openingMoved = useRef(false);
  const noteScrolled = (y: number) => {
    const on = y > 24;
    if (on === scrolled.current) return;
    scrolled.current = on;
    host.setFlag('keep-page-scrolled', on);
  };
  useEffect(() => () => { if (route && scrolled.current) host.setFlag('keep-page-scrolled', false); }, []);
  const guidedTV = guidedTvFocus();
  const systemTV = systemTvFocus();
  const revealing = isRevealing();
  const revealHeight = route && revealing ? selectViewport(host, 'reveal-height', viewportHeight) : undefined;
  const routeReveal = useMemo(() => revealHeight === undefined ? null : revealer(scrollRef, offsetY, revealHeight), [revealHeight]);
  const parentHomeFocus = useContext(HomeScrollFocus);
  const homePage = guidedTV && !!route && env.route === 'home';
  const homeRows = homePage ? env.home?.rows : undefined;
  const routeHomeFocus = useMemo(() => homePage ? homeFocus(scrollRef, offsetY) : null, [homePage]);
  useLayoutEffect(() => {
    if (!routeHomeFocus || !homeRows) return;
    return routeHomeFocus.restore(homeRows.map(row => ({ key: drawnAs(row), cards: row.items.map(card => card.id) })));
  }, [routeHomeFocus, homeRows]);
  const disabled = node.disabled ? holds(node.disabled, ctx, env) : false;
  const menuCard = ctx.card
    ?? (ctx.ch ? channelCard(ctx.ch) : undefined)
    ?? (ctx.person ? contextCard(ctx.person.id || ctx.person.name, 'person', ctx.person.name, ctx.person.portrait) : undefined)
    ?? (ctx.extra ? contextCard(ctx.extra.id, 'extra', ctx.extra.name) : undefined);
  const cardArg = node.press ? fill(node.press.arg, ctx, env) : '';
  const heroAction = !!ctx.hero && !!node.press && !isHeroControl(node.press.action, cardArg);
  const cardHref = node.press ? host.href?.(node.press.action, cardArg) : undefined;
  const cardPrimary = menuCard && node.press && (node.press.action === 'play' || node.press.action === 'playExtra' || node.press.action === 'person' || node.press.action === 'openHit' || cardArg.split('|')[0] === menuCard.id)
    ? { action: node.press.action, arg: cardArg }
    : null;
  const searchCard = ctx.card && (ctx.searchResult || ctx.searchSource || ctx.searchTitle)
    && (node.press?.action === 'openSearchResult' || cardPrimary?.action === 'select');
  const searchLayout = useSearchCardLayout(searchTimingEnabled && searchCard && ctx.index === 0 ? env.search : undefined, ctx.card?.id);
  const openAnchoredMenu = useCallback((mode: CardMenuOpenMode) => {
    if (!cardPrimary) return;
    if (mode !== 'keyboard') {
      suppressPress.current = true;
      setTimeout(() => { suppressPress.current = false; }, 500);
    }
    const target = buttonRef.current as (Focusable & { measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void }) | null;
    target?.measureInWindow?.((x, y, width, height) => setCardMenu({ mode, anchor: { kind: 'card', rect: { left: x, top: y, right: x + width, bottom: y + height } } }));
  }, [cardPrimary?.action, cardPrimary?.arg]);
  const openPointerMenu = useCallback((e: { preventDefault(): void; stopPropagation(): void; clientX?: number; clientY?: number; nativeEvent?: { clientX?: number; clientY?: number; pageX?: number; pageY?: number } }) => {
    if (!cardPrimary) return;
    e.preventDefault(); e.stopPropagation();
    const x = e.clientX ?? e.nativeEvent?.clientX ?? e.nativeEvent?.pageX ?? 0;
    const y = e.clientY ?? e.nativeEvent?.clientY ?? e.nativeEvent?.pageY ?? 0;
    setCardMenu({ mode: 'pointer', anchor: { kind: 'point', point: { x, y } } });
  }, [cardPrimary?.action, cardPrimary?.arg]);
  const tvMenuOpen = Platform.isTV && cardMenu !== null && !!cardPrimary;
  // The TV modal can take focus in a separate window without blurring the opener.
  const cardUi = tvMenuOpen ? { hover: false, focus: false, active: false } : ui;
  useFocusedTVKeys(cardUi.focus && !!cardPrimary, event => {
    if (!cardPrimary) return;
    // Android TV's Menu key opens the card's menu; tvOS's Menu is Back (it reaches here while anything
    // holds Back, a section's root included), so there only a long select does.
    if (event.eventType === 'longSelect' || (event.eventType === 'menu' && !systemTV)) openAnchoredMenu('tv');
  });
  const rows = rowsFor(node, ctx, env, cardUi, parentGroup, disabled);
  const actionLabel = heroAction || (!!node.press && labelledActions.has(node.press.action));
  const resume = heroAction && node.press?.action === 'play' && !!ctx.heroAct?.actionDetail && hasHeroResumeDetail(node);
  if (actionLabel) rows['max-width'] ??= '100%';
  wrapActionRow(node, rows);
  if (resume) growHeroResume(rows);
  if (inResume) fitHeroResumePart(node, rows);
  // A fitted overflow menu opens out of the header's hit-test bounds. Keep its authored gap
  // below the trigger and give it a viewport-sized overlay rather than the tab row's box.
  const anchoredNavMenu = inHeader && node.role === 'navigation' && node.escape?.includes('more') && !!rows.top?.includes('100%');
  if (anchoredNavMenu) rows.top = rows.top!.replace('100%', '0px');
  const sharesHero = mainHeader && headerSharesHero(node, { position: rows.position, zIndex: rows['z-index'] });
  const paint = sharesHero && header.hero ? header.paint : null;
  const headerMode = useSyncExternalStore(paint?.subscribe ?? subscribeNothing, paint?.snapshot ?? skinHeaderMode, skinHeaderMode);
  const overHero = headerMode !== 'skin';
  const drawScrim = headerMode === 'scrim';
  const drawSolid = headerMode === 'solid';
  const page = overHero ? uiOf(host.doc).page : '';
  const colour = overHero ? processColor(page) : null;
  const rgb = typeof colour === 'number' ? colour & 0xffffff : 0x101216;
  const navColour = (opacity: number) => `rgba(${rgb >>> 16}, ${(rgb >>> 8) & 255}, ${rgb & 255}, ${opacity})`;
  if (overHero) clearHeaderPaint(rows);
  if (drawSolid) rows['background-color'] = navColour(1);
  if (drawScrim) rows['text-shadow'] ??= luminance(page) > 0.5
    ? '0px 1px 3px rgba(255, 255, 255, 0.85)' : '0px 1px 3px rgba(0, 0, 0, 0.85)';
  if (inHeader && node.press) {
    rows['min-width'] = `max(44, 44px, ${rows['min-width'] ?? '0px'})`;
    rows['min-height'] = `max(44, 44px, ${rows['min-height'] ?? '0px'})`;
  }
  const { own, inherited } = split(rows);
  const text = selectViewport(host, 'inherited', v => inheritFrom(parentText, inherited, v, node.role === 'navigation'));
  const parentDirection = useContext(Direction);
  const headerTop = mainHeader ? selectViewport(host, 'header-top', viewportHeaderTop) : undefined;
  const pageBottom = usePageTopForRows(own, host);
  const translate = boxTranslation(own, text.fontSize, stableRadiusFor(node));
  const translated = selectViewport(host, 'box-style', headerTop !== undefined
    ? v => translate({ ...v, insets: { ...v.insets, top: headerTop } })
    : pageBottom === undefined ? translate : v => translate(pageViewport(v, pageBottom)));
  const fx = translated.fx;
  let style = shrinkFor(translated.style, own, parentDirection) as typeof translated.style;
  if (resume) style = { ...style, ...heroResumePadding(style as ViewStyle) };
  if (headerTop !== undefined) {
    const padding = style.paddingTop ?? style.paddingVertical ?? style.padding;
    const clearance = headerTopClearance(headerTop, style.top, padding);
    if (clearance > 0) {
      style = { ...style, paddingTop: (typeof padding === 'number' ? padding : 0) + clearance,
        ...(typeof style.height === 'number' ? { height: style.height + clearance } : {}) };
    }
  }
  style = usePreviewArtworkStyle(node, style);
  const availableWidth = cardExpansion ? selectViewport(host, 'preview-width', viewportWidth) : 0;
  const previewLayout = cardExpansion && typeof style.width === 'number'
    ? { artwork: cardExpansion.artwork, artworkHeight: style.width * cardExpansion.artHeightPerWidth, maxWidth: availableWidth, expand: cardExpansion.expand } : null;
  if (previewLayout && cardExpansion && typeof style.width === 'number') {
    const target = Math.max(style.width, Math.min(availableWidth, previewLayout.artworkHeight * cardExpansion.aspect));
    style = { ...style, width: target,
      transitionProperty: ['width'], transitionDuration: [env.still ? 0 : CARD_RESIZE_MS],
      transitionTimingFunction: ['ease-in-out'] };
  }
  const pointer = pointerPolicy(style.pointerEvents, useContext(PointerInheritance));
  const instant = useContext(InstantContent);
  const leaving = useContext(Leaving) && !!node.escape?.length;
  // Only a node with endless motion reads the screen's activity (use() may be conditional): a
  // finite motion runs whatever the screen (keyframes.ts runs), so a section coming or going
  // redraws those few nodes, not every card that arrived with a motion.
  const opening = node.motion ? animation(node.motion, host.doc.keyframes, env.still, ctx.index, node.stagger, instant, readsActivity(node) ? use(ScreenActive) : true) : undefined;
  const change = useChangeMotion(node, env.still);
  const motion = leaving ? MENU_LEAVE : change ? { ...opening, ...change } : opening;
  const rowId = ctx.row?.id ?? '';

  const report = useCallback((kind: 'hover' | 'focus', on: boolean) => {
    setGroupUi(g => (g[kind] === on ? g : { ...g, [kind]: on }));
  }, []);
  const childFocused = groupUi.focus && !ui.focus;
  const groupValue = tvMenuOpen ? MENU_GROUP : childFocused && ownFocusPaint
    ? { ...groupUi, childFocused: true } : groupUi;
  const reportGroup = node.group ? report : reportParentGroup;
  const set = (kind: keyof Interaction, on: boolean) => {
    setUi(u => (u[kind] === on ? u : { ...u, [kind]: on }));
    if (kind !== 'active') reportGroup?.(kind, on);
    if (on && node.press && node.press.action !== 'select') host.prefetch?.(node.press.action, cardArg);
  };

  // The pinned Search can reopen an existing query from deep in the results.
  // Reset before the screen transfers focus, including when the query has not changed.
  const openingSearch = !!route && env.route === 'home' && env.flags.includes('focus-search-on-home');
  const searching = !!route && (env.query !== '' || (!!homeHeader && env.flags.includes('search-focused')));
  useLayoutEffect(() => {
    if (openingSearch || searching) scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [openingSearch, searching]);

  // Detail routes start at their artwork, even though native focus engines try to pull Play or
  // Resume toward the centre. Both the route and a skin's nested title scroller receive the reset.
  // A route can clip its own frame and delegate scrolling to an inner region.
  const modalRoot = route && detailRoute(host, node);
  const clipsModal = modalRoot && (own['overflow-y'] === 'hidden' || own['overflow-y'] === 'clip');
  const routeScroll = !!route && !clipsModal;
  const openingAtTop = opensAtTop(env.route) && (routeScroll || (!!fx.scrollY && !fx.scrollX));
  useLayoutEffect(() => {
    if (!openingAtTop || env.load !== 'ready') return;
    opened.current = Date.now();
    openingMoved.current = false;
    const top = () => {
      if (pinOpeningScroll(opened.current, Date.now(), openingMoved.current || viewerPressedSince(opened.current) || viewerScrolledSince(opened.current))) {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        if (web && scrollRef.current) (scrollRef.current as unknown as HTMLElement).scrollTop = 0;
      }
    };
    top();
    const frame = requestAnimationFrame(top);
    const settled = setTimeout(top, 760);
    const lateContent = setTimeout(top, 1200);
    return () => { cancelAnimationFrame(frame); clearTimeout(settled); clearTimeout(lateContent); };
  }, [openingAtTop, env.entry, env.load]);

  useEffect(() => {
    if (!node.pager || !fx.scrollX || !rowId) return;
    const view = scrollRef.current;
    if (view) pagers.set(rowId, { view, ...pagerMetrics.current });
    const frame = web && view ? requestAnimationFrame(() => {
      const element = view as unknown as HTMLElement;
      if (!element.clientWidth) return;
      pagerMetrics.current.width = element.clientWidth;
      pagerMetrics.current.contentWidth = element.scrollWidth;
      const pager = pagers.get(rowId);
      if (pager) { pager.width = element.clientWidth; pager.contentWidth = element.scrollWidth; }
      reportPager(rowId, pagerEnds(element.scrollLeft, element.clientWidth, element.scrollWidth));
    }) : 0;
    return () => { if (frame) cancelAnimationFrame(frame); pagers.delete(rowId); };
  }, [node.pager, fx.scrollX, rowId, pagerWidth]);

  if (fx.hidden) return null;

  // A focused control always shows it, but in its document's own focus look where it has one (a
  // card's lift, a button's fill): the shared ring is only for controls the document left without.
  // A stop the document marks (an About line) is a line of text: its ring goes around it.
  const focusRing = cardUi.focus && (!!node.press || stop) && !focusLook(node) ? focusStyle(style.transform, env.still, !node.press && marked) : undefined;
  const vertical = !!route || (!!fx.scrollY && !fx.scrollX);
  const stops = Platform.isTV && vertical ? readingStops(node) : undefined;
  const children = node.children.map((child, i) => {
    if (overHero && headerFill(child)) return null;
    if (mainHeader) return <InHeader.Provider key={i} value><SkinNode node={child} ctx={ctx} /></InHeader.Provider>;
    if (stops?.has(i)) return <ReadingStop.Provider key={i} value><SkinNode node={child} ctx={ctx} /></ReadingStop.Provider>;
    return <SkinNode key={i} node={child} ctx={ctx} />;
  });
  if (after) children.push(<SkinNode key="after" node={after} ctx={ctx} />);
  if (route && lead) children.unshift(<Fragment key="lead">{lead}</Fragment>);
  let content: ReactNode = children;
  if (fx.grid) {
    // A grid's cells are its drawn items: a repeat contributes one cell per item, as CSS grid
    // places each element a repeat draws.
    const repeat = node.children.length === 1 ? node.children[0] : undefined;
    if (web && typeof ResizeObserver !== 'undefined' && repeat?.kind === 'repeat' && repeat.over === 'library.items'
      && !repeat.when.length && (style.rowGap === undefined || typeof style.rowGap === 'number')) {
      const cards = env.library?.model?.items ?? [];
      const item = (i: number) => {
        const context = { ...ctx, card: cards[i]!, index: i };
        return <SkinNode key={vocabularyKey(context, repeat.over)} node={repeat.item} ctx={context} />;
      };
      content = <WindowedGrid grid={fx.grid} rowGap={style.rowGap ?? 0}
        length={Math.min(cards.length, repeat.implicitLimit ? Infinity : repeat.limit)} getItem={item} />;
    } else {
      const cells = node.children.flatMap((child, i) => child.kind === 'repeat'
        ? items(child, ctx, env).filter(c => holds(child.when, c, env)).map(c => <SkinNode key={`${i}:${itemKey(child, c, env)}`} node={child.item} ctx={c} />)
        : holds(child.when, ctx, env) ? [<SkinNode key={i} node={child} ctx={ctx} />] : []);
      const search = repeat?.kind === 'repeat' && (repeat.over === 'search.titles' || repeat.over === 'search.sectionResults');
      const libraryItems = repeat?.kind === 'repeat' && repeat.over === 'library.items'
        && repeat.implicitLimit && !repeat.when.length;
      const pagedLibrary = libraryItems && cells.length < repeat.limit
        && env.library?.model?.more && env.library.viewLoad !== 'failed';
      const model = env.library?.model;
      const intent = !!(host.nativeGridIntent && (search || libraryItems && model)
        && (style.rowGap === undefined || typeof style.rowGap === 'number'));
      const windowKey = intent && search ? JSON.stringify([repeat.over, env.query, cells[0]?.key])
        : intent && model ? JSON.stringify([model.id, cells[0]?.key, model.sort, model.direction,
        model!.query, model!.kindFilter, model!.genreFilter, model!.facetFilters, model!.playedFilter,
        model!.favoriteFilter, model!.yearFilter, model!.startOffset]) : undefined;
      content = <GridTrack key={windowKey} grid={fx.grid} rowGap={style.rowGap} items={cells} search={search} intent={intent}
        loadNext={pagedLibrary ? () => host.loadMore('library', '') : undefined} />;
    }
  }
  if (measuring) {
    // The measuring copy: layout only (no button, name, hover or motion). Its root draws each item,
    // a repeat's one by one, in a cell that reports the item's extent.
    const cell = (child: RNode, c: Ctx, id: string) => (
      <FitCell key={id} id={id} fit={fitKey(child, drawnPress(child, c, env), c.dest?.id)} measure={measure!}>
        <SkinNode node={child} ctx={c} />
      </FitCell>
    );
    const cells = measure ? node.children.flatMap((child, i) => child.kind === 'repeat'
      ? items(child, ctx, env).filter(c => holds(child.when, c, env) && holds(child.item.when, c, env))
        .map(c => cell(child.item, c, `${i}:${itemKey(child, c, env)}`))
      : holds(child.when, ctx, env) ? [cell(child, ctx, String(i))] : []) : children;
    return (
      <Inherited.Provider value={text}>
        <Direction.Provider value={String(style.flexDirection ?? 'column').startsWith('row') ? 'row' : 'column'}>
          <View style={style as ViewStyle} onLayout={measure ? event => measure.row(event.nativeEvent.layout.width) : undefined}>
            {cells}
          </View>
        </Direction.Provider>
      </Inherited.Provider>
    );
  }
  if (node.press) content = <PressLabelContent.Provider value={resume ? 'resume' : actionLabel ? 'action' : 'press'}>{content}</PressLabelContent.Provider>;
  if (hero) content = <HeroInteraction.Provider value={ownTVHero ?? true}>{content}</HeroInteraction.Provider>;
  const scrimTail = 32;
  const scrimBarHeight = header?.height || 80;
  const layers = (
    <>
      {drawScrim ? <LinearGradient pointerEvents="none" colors={[navColour(0.88), navColour(0.8), navColour(0)]}
        locations={[0, scrimBarHeight / (scrimBarHeight + scrimTail), 1]}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: -scrimTail }} /> : null}
      {fx.backdropBlur ? <Backdrop blur={fx.backdropBlur} glass={style.backgroundColor !== undefined} /> : null}
      {fx.backgroundUrl ? <BackgroundImage src={fx.backgroundUrl} /> : null}
    </>
  );
  const drawn: Record<string, unknown> = { ...style, ...(web && swipe ? { touchAction: 'pan-y pinch-zoom' } : {}), ...(fx.backdropBlur ? { overflow: 'hidden' } : {}), ...motion, ...focusRing };
  if (!web) drawn.pointerEvents = pointer.box;
  // Sticky keeps the document's stacking order: CSS on web, our ScrollView wrapper natively.
  if (web && fx.sticky) {
    drawn.position = 'sticky';
    drawn.top = 0;
  }
  // A masked box that only paints a colour draws the masked colour as a gradient fill.
  const filled = !!fx.maskedFill && node.children.length === 0;
  if (filled) {
    delete drawn.backgroundColor;
    drawn.backgroundImage = fx.maskedFill;
  }
  // A native mask wraps the box: the mask takes the box's geometry and the box fills it in flow,
  // so the mask is as large as the box's content. It renders the box offscreen at full size, which
  // a TV cannot afford across a home of masked rows (Basement was killed at 1.6 GB): on TV other
  // masks are left out and the box draws with hard edges.
  const masked = !filled && !Platform.isTV && !!(fx.mask || fx.radialMask);
  const [geometry, inner] = masked ? partition(drawn, GEOMETRY) : [{}, drawn];
  const boxStyleFinal = masked ? { ...inner, flexGrow: 1 } : drawn;
  const dialog = web && modalRoot
    ? { role: 'dialog' as const, 'aria-modal': true, 'aria-label': env.detail?.title[0]?.name ?? 'Details' }
    : {};
  const a11y = a11yProps(node, ctx, env);
  const hitEdge = (side: 'Top' | 'Right' | 'Bottom' | 'Left') => {
    const value = boxStyleFinal[`border${side}Width`] ?? boxStyleFinal.borderWidth;
    return typeof value === 'number' ? -value : 0;
  };
  // The transparent button sits inside the visible border. Include the border in the hit box
  // to preserve the control's authored size on web and the header's 44 pt minimum.
  const buttonHitBox = web || inHeader ? {
    top: hitEdge('Top'), right: hitEdge('Right'), bottom: hitEdge('Bottom'), left: hitEdge('Left'),
  } : undefined;
  const hoverProps = web && (node.base.hover || node.group || node.states.some(s => s.layer.hover))
    ? { onMouseEnter: () => set('hover', true), onMouseLeave: () => set('hover', false) } : {};

  let element: ReactNode;
  if (routeScroll || fx.scrollX || fx.scrollY) {
    const horizontal = !route && !!fx.scrollX && !fx.scrollY;
    const [contentStyle, scrollerStyle] = scrollStyles(boxStyleFinal, !!route, web);
    const guided = scrollGuide(Platform.isTV, !!route, horizontal, !!node.escape?.length);
    // A menu that scrolls is still its escape scope's guide on TV: the guide holds its place.
    const [scopeFrame, outerStyle] = guided === 'scope' ? guidedScrollStyles(scrollerStyle) : [undefined, scrollerStyle];
    const sticky = web || horizontal ? undefined : node.children.flatMap((child, i) => (child.base.style.position === 'sticky' && holds(child.when, ctx, env) ? [i] : []));
    const previewRow = horizontal && env.route === 'home' && !!ctx.row?.previewOnFocus && !liteRender();
    const onPagerScroll = (node.pager || previewRow) && rowId ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      pagerMetrics.current = { x: contentOffset.x, width: layoutMeasurement.width, contentWidth: contentSize.width };
      const pager = pagers.get(rowId);
      if (pager) { pager.x = contentOffset.x; pager.width = layoutMeasurement.width; pager.contentWidth = contentSize.width; }
      if (node.pager) reportPager(rowId, pagerEnds(contentOffset.x, layoutMeasurement.width, contentSize.width));
    } : undefined;
    const onPagerLayout = node.pager && rowId ? (e: LayoutChangeEvent) => {
      // A hidden scene (a retained section behind another) lays out at no width: its row has not
      // moved, and reporting it redrew the whole route when hidden and again when shown.
      if (!e.nativeEvent.layout.width) return;
      pagerMetrics.current.width = e.nativeEvent.layout.width;
      const pager = pagers.get(rowId);
      if (pager) pager.width = pagerMetrics.current.width;
      const metrics = pager ?? pagerMetrics.current;
      if (metrics.contentWidth) reportPager(rowId, pagerEnds(metrics.x, metrics.width, metrics.contentWidth));
    } : undefined;
    const onPagerContent = node.pager && rowId ? (width: number) => {
      if (!width) return;
      pagerMetrics.current.contentWidth = width;
      const pager = pagers.get(rowId);
      if (pager) pager.contentWidth = width;
      const metrics = pager ?? pagerMetrics.current;
      reportPager(rowId, pagerEnds(metrics.x, metrics.width, width));
    } : undefined;
    // The route hears its own scroll and that of a vertical box scrolling inside it (a title or
    // person modal's body), so its grids and lazily drawn rows draw ahead as either moves. On
    // Android TV the route's offset also keeps focused controls below the shell's bar.
    const audience = scrollAudience(!!route, horizontal, !!ctx.row);
    const routeLayout = audience === 'route' ? use(RouteLayout) : null;
    const rowScroll = audience === 'row' ? rowScrolls : null;
    const trackScroll = route ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (routeReveal || homeLayout) offsetY.current = e.nativeEvent.contentOffset.y;
      noteScrolled(e.nativeEvent.contentOffset.y);
      routeLayout?.scrolled();
    } : rowScroll ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      onPagerScroll?.(e);
      rowScroll.scrolled();
    } : routeLayout ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      onPagerScroll?.(e);
      routeLayout.scrolled();
    } : onPagerScroll;
    const onScroll = openingAtTop ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const pin = e.nativeEvent.contentOffset.y > 0
        && pinOpeningScroll(opened.current, Date.now(), openingMoved.current || viewerPressedSince(opened.current) || viewerScrolledSince(opened.current));
      if (pin) {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        // react-native-web may hand over a scroll event without its currentTarget; the element the
        // event came from is then its target.
        const element = (e.currentTarget ?? e.target) as unknown as HTMLElement | null | undefined;
        if (web && element) element.scrollTop = 0;
      } else trackScroll?.(e);
    } : trackScroll;
    if (previewRow && !web) content = <RevealPreview.Provider value={card => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const target = scroller.getNativeScrollRef?.();
      if (!target) return;
      target.measureInWindow?.((x, _y, width) => card.measureInWindow?.((left, _top, itemWidth) => {
        const right = left + itemWidth - x - width;
        if (width > 0 && right > 0.5) scroller.scrollTo({ x: pagerMetrics.current.x + right, animated: false });
      }));
    }}>{content}</RevealPreview.Provider>;
    if (rowScroll) content = <RowScroll.Provider value={rowScroll}>{content}</RowScroll.Provider>;
    const mediaViewport = env.route === 'title' && fill(node.id, ctx, env) === `title-scroll-${env.entry}`
      ? use(MediaFrameViewport) : undefined;
    const scroller = (
      <AScroll ref={scrollRef as never} horizontal={horizontal} style={[route ? ROUTE_SCROLL : BOX_SCROLL, outerStyle as ViewStyle]}
        contentContainerStyle={contentStyle as ViewStyle} stickyHeaderIndices={sticky?.length ? sticky : undefined}
        refreshControl={route && host.refresh && Platform.OS !== 'web' && !Platform.isTV ? <RefreshControl refreshing={!!host.refreshing} onRefresh={host.refresh} /> : undefined}
        StickyHeaderComponent={NativeStickyHeader}
        showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={!horizontal && !Platform.isTV} onScroll={onScroll} scrollEventThrottle={previewRow ? 16 : 64}
        {...(openingAtTop ? { onScrollBeginDrag: () => { openingMoved.current = true; } } : {})}
        onLayout={mediaViewport?.onLayout ?? onPagerLayout} onContentSizeChange={onPagerContent}
        {...(web && horizontal && rowId ? { dataSet: { velaRow: rowId } } : {})} {...a11y} {...dialog}>
        {content}
      </AScroll>
    );
    element = horizontal ? scroller : <KeyboardScrollRegion scroll={scrollRef}>{scroller}</KeyboardScrollRegion>;
    if (guided === 'row') element = <RowGuide>{element as ReactElement<{ style: unknown }>}</RowGuide>;
    else if (guided === 'scope') {
      const Guide = AGuide as typeof AView;
      element = (
        <Guide ref={guideRef as never} style={scopeFrame as ViewStyle} {...(tvGuide(node, env, band, ctx) as object)}>
          {element}
        </Guide>
      );
    }
  } else {
    // A press box is the schema's full-size transparent button over its content: the button takes
    // focus (keyboard, tvOS focus engine, D-pad) and carries the label; the box keeps its motion.
    // The button registers under the box's id, so Escape's returnFocus can land on it.
    const press = node.press;
    const focusable = node.directionalFocus !== false && selectable(node) && !unfocusable;
    const heroButton = !!tvHero && heroAction && focusable && !disabled;
    const openingHero = heroButton && env.route === 'home' && !use(HomeSecondaryContent) ? use(RouteLayout) : null;
    // A static Home hero is already in its final position at the first native layout.
    const primaryHomeLayout = guidedTV && usesStaticDocumentMotion() && heroButton && env.route === 'home'
      && press?.action === 'play' && node.testId === 'hero-primary' && !env.query
      && !env.flags.includes('focus-search-on-home') && !env.flags.includes('search-focused') && use(ScreenActive);
    const registerButton = focusTarget(a11y.nativeID, reveal ?? undefined);
    const bindButton = (target: Focusable | null) => {
      // React Native Web's merged refs discard callback return values and detach with null.
      // Native React can call the returned cleanup instead. Both paths must release registrations.
      releaseButton.current?.();
      if (!target) return;
      buttonRef.current = target;
      const heroRank = heroButton ? heroButtonRank(press!.action, fill(press!.arg, ctx, env)) : -1;
      if (heroRank >= 0) buttonCarry?.add(target, heroRank);
      const unbindAndroidHero = heroRank >= 0 && guidedTV && tvHero ? bindAndroidHeroButton(target, tvHero) : undefined;
      const unregister = registerButton(target);
      const untrack = press ? trackButton(target, `${press.action}:${fill(press.arg, ctx, env)}`) : undefined;
      const contextTarget = web && cardPrimary ? target as unknown as HTMLElement : undefined;
      const contextHandler = contextTarget ? (event: Event) => openPointerMenu(event as unknown as Parameters<typeof openPointerMenu>[0]) : undefined;
      if (contextTarget && contextHandler) contextTarget.addEventListener('contextmenu', contextHandler);
      const arg = press ? fill(press.arg, ctx, env) : '';
      const kind = (node.id && fill(node.id, ctx, env).startsWith('episode-')) ? 'episode' : press?.action === 'select' && arg.includes('|season|') ? 'season' : press?.action === 'playExtra' ? 'extra' : undefined;
      const unepisode = kind && !disabled ? episodeNav?.register(target, kind, ctx.index) : undefined;
      // A grid card: the grid moves focus to it once drawn (grid-focus.ts).
      const ungrid = gridCell && (cardPrimary || searchCard) && focusable && !disabled
        ? gridCell.grid.register(gridCell.index, target, findNodeHandle(target as HostInstance) ?? null) : undefined;
      if (press && !disabled && !unfocusable && node.directionalFocus !== false && selectable(node)) {
        routeFocus?.offer(target, press.action, env.route === 'title' && press.action === 'play' && node.testId === 'detail-play');
      }
      // A reading stop is the route's first focus when nothing else offers itself first (a final game's panels).
      else if (!press && stop && ctx.screen) routeFocus?.offer(target, 'stop');
      const release = () => {
        if (releaseButton.current !== release) return;
        releaseButton.current = undefined;
        buttonRef.current = null;
        // When the focused action disappears outside a directional turn, restore the primary action.
        unbindAndroidHero?.();
        if (heroRank >= 0 && buttonCarry?.remove(target) && tvHero?.pending === undefined) {
          requestAnimationFrame(() => buttonCarry.take()?.requestTVFocus?.());
        }
        unregister?.();
        untrack?.();
        leaveButton(target);
        if (contextTarget && contextHandler) contextTarget.removeEventListener('contextmenu', contextHandler);
        unepisode?.();
        ungrid?.();
      };
      releaseButton.current = release;
      return release;
    };
    const pressArg = press ? fill(press.arg, ctx, env) : '';
    // The hero pager: a segment per featured title (one tab stop on the web), and its controls,
    // which hold the rotation while keyboard focus is on them.
    const heroSegment = web && isHeroSegment(press?.action, pressArg, ctx.index, !!ctx.hero);
    const heroControl = isHeroControl(press?.action, pressArg);
    const href = cardHref;
    const onPress = press && ((event: GestureResponderEvent) => {
      if (web && href) {
        const click = event.nativeEvent as unknown as { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };
        if (click.button === 1 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return;
        event.preventDefault?.();
      }
      if (suppressPress.current) { suppressPress.current = false; return; }
      const arg = pressArg;
      const focus = press.focus ? fill(press.focus, ctx, env) : '';
      noteOpener(press.action, arg, buttonRef.current);
      notePress(buttonRef.current, `${press.action}:${arg}`);
      focusPressed(buttonRef.current);
      // Pausing or playing the slideshow clears the hold its keyboard focus placed, so play takes
      // effect while focus stays on the control.
      if (heroControl && press.action === 'toggle') host.setFlag('hero-interacting', false);
      if (ctx.screen && host.screenPress) host.screenPress(screenPress(press, arg, node, ctx, env));
      else host.dispatch(press.action, arg);
      // press.focus: the element the action draws (a drawer's first row) takes focus once drawn.
      if (focus) requestAnimationFrame(() => focusElement(focus));
    });
    // A toggle opens what its flag names (a menu, a drawer): it says whether that is open.
    const toggledFlag = press?.action === 'toggle' && press.arg ? fill(press.arg, ctx, env) : '';
    const toggled = toggledFlag ? selectEnv(env, 'flags', `flag:${toggledFlag}`, flags => flags.includes(toggledFlag)) : undefined;
    const expanded = a11y.accessibilityState?.expanded ?? toggled;
    const button = press ? (
      <FocusPressable paint={ownFocusPaint} ref={bindButton as never} style={[StyleSheet.absoluteFill, buttonHitBox, NO_RING]} disabled={disabled}
        {...(href ? { href } : {})}
        pointerEvents={web ? undefined : pointer.content === 'none' ? 'none' : 'auto'}
        focusable={focusable}
        {...(web ? { dataSet: { velaFocus: 'frame', ...(cardPrimary && rowId ? { velaRowItem: String(ctx.index) } : {}), ...(heroSegment ? { velaHeroSegment: String(ctx.index) } : {}) }, onKeyDown: (event) => {
          const key = (event as unknown as { key: string }).key ?? (event.nativeEvent as unknown as { key: string }).key;
          if (heroAction && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            event.preventDefault(); event.stopPropagation();
            const count = env.home?.hero.length ?? 0;
            const target = count > 1 ? (env.heroIndex + (key === 'ArrowLeft' ? -1 : 1) + count) % count : null;
            if (target !== null) host.dispatch('pickHero', String(target));
            return;
          }
          if (cardPrimary && (key === 'ContextMenu' || (key === 'F10' && (event as unknown as { shiftKey?: boolean }).shiftKey))) {
            event.preventDefault(); event.stopPropagation(); openAnchoredMenu('keyboard'); return;
          }
          if (cardPrimary && moveWebRowFocus(event.currentTarget as unknown as HTMLElement, key)) {
            event.preventDefault(); event.stopPropagation(); return;
          }
          if (buttonRef.current) episodeNav?.key(buttonRef.current, { key, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() });
        } } : {})}
        {...(web ? pressAria(a11y, node, expanded) : {})}
        {...(web && node.directionalFocus === false ? { tabIndex: -1 } : {})}
        {...(heroSegment ? { 'aria-current': ctx.index === env.heroIndex ? 'true' : undefined } : {})}
        onLongPress={cardPrimary ? () => openAnchoredMenu(Platform.isTV ? 'tv' : 'touch') : undefined}
        {...(web && cardPrimary ? { onContextMenu: openPointerMenu } : {})}
        onPress={onPress}
        onLayout={titleControl && titleChrome ? () => {
          const target = buttonRef.current as ComponentRef<typeof View> | null;
          target?.measureInWindow((_x, y, _width, height) => {
            if (height > 0 && y >= 0) titleChrome(titleControl, y + height);
          });
        } : primaryHomeLayout ? ({ nativeEvent }) => {
          if (nativeEvent.layout.height > 0 && buttonRef.current) routeFocus?.primaryLaidOut(buttonRef.current);
        } : searchLayout}
        onFocus={event => {
          const visible = isFocusVisible(event.currentTarget);
          set('focus', visible);
          if (searchCard && (ctx.index === 0 || env.search?.typeAhead) && cardPrimary?.action === 'select') host.prefetch?.('select', cardArg);
          if (header?.hero && canFocusHome) {
            const shelfFocused = visible && !inHeader && !inHero && !!ctx.row;
            header.paint.setRowFocused(shelfFocused);
            if (host.nativeFocusPaint) host.setFlag(HERO_RAIL_FOCUSED, shelfFocused);
          }
          if (guidedTV) {
            if (parentHomeFocus && ctx.card && ctx.row && buttonRef.current) {
              parentHomeFocus.focus(drawnAs(ctx.row), ctx.card.id, buttonRef.current);
            } else leaveHomeCard();
          }
          if (heroButton && buttonRef.current) {
            buttonCarry?.focused(buttonRef.current, true);
            openingHero?.revealHomeSecondary();
          }
          if ((Platform.isTV || web) && (inHero || (heroControl && visible))) holdHero(host.setFlag, true, Platform.isTV);
          routeFocus?.focused(buttonRef.current ?? undefined);
          if (buttonRef.current) episodeNav?.focused(buttonRef.current);
          if (gridCell && (cardPrimary || searchCard)) gridCell.grid.focused(gridCell.index);
          if (reveal && buttonRef.current) reveal(buttonRef.current, false, !gridCell?.immediate);
        }}
        onBlur={() => {
          set('focus', false);
          if (header?.hero && canFocusHome && ctx.row && !inHero && !inHeader) header.paint.setRowFocused(false);
          if (gridCell && (cardPrimary || searchCard)) gridCell.grid.blurred(gridCell.index);
          if (heroButton && buttonRef.current) buttonCarry?.focused(buttonRef.current, false);
          if ((Platform.isTV || web) && (inHero || heroControl)) holdHero(host.setFlag, false, Platform.isTV);
        }}
        onPointerDown={event => {
          set('focus', false);
          if (web && node.directionalFocus === false) (event as unknown as { preventDefault?(): void }).preventDefault?.();
        }}
        onHoverIn={() => set('hover', true)} onHoverOut={() => set('hover', false)}
        onPressIn={() => set('active', true)} onPressOut={() => set('active', false)}
        accessibilityRole={a11y.accessibilityRole ?? (href ? 'link' : 'button')} accessibilityLabel={a11y.accessibilityLabel} accessibilityState={expanded === undefined ? a11y.accessibilityState : { ...a11y.accessibilityState, expanded }}
        testID={a11y.testID} nativeID={guidedTV && heroButton ? 'vela-hero-action:' : undefined} />
    ) : null;
    // On a TV a reading stop is a real focusable responder (the tvOS focus engine passes over a
    // plain focusable view): a button that does nothing, over the section, wearing the focus look.
    const stopButton = !press && stop && !web ? (
      <Pressable ref={bindButton as never} style={[StyleSheet.absoluteFill, NO_RING]} focusable onPress={NOTHING}
        onFocus={() => { set('focus', true); routeFocus?.focused(); if (reveal && buttonRef.current) reveal(buttonRef.current); }}
        onBlur={() => set('focus', false)}
        accessible accessibilityRole="summary" accessibilityLabel={a11y.accessibilityLabel ?? sectionText(node, ctx, env)} testID={a11y.testID} />
    ) : null;
    const guide = node.press ? undefined : tvGuide(node, env, band, ctx);
    // A reading stop takes focus without doing anything, so the remote can scroll to it.
    const stopProps = stop && web ? {
      focusable: true,
      onFocus: () => set('focus', true),
      onBlur: () => set('focus', false),
      // Screen readers read the section as one passage, by its label or else its text.
      accessible: true,
      accessibilityRole: 'summary' as const,
      accessibilityLabel: a11y.accessibilityLabel ?? sectionText(node, ctx, env),
    } : {};
    const barLayout = mainHeader || (hero && homeLayout) || (revealing && node.role === 'navigation')
      ? { onLayout: (e: LayoutChangeEvent) => {
        const { y, height } = e.nativeEvent.layout;
        // A raised in-flow bar can cover the route. An unpositioned navigation
        // group belongs to its column and keeps the route below it.
        if (mainHeader) header.setLayout(y, height, sharesHero && style.position === 'relative', style.position === 'absolute');
        if (hero && homeLayout) {
          homeLayout.heroEnds.set(heroLayoutKey.current, y + height);
          homeLayout.scrolled();
        }
        if (revealing && node.role === 'navigation') noteTopBar(height, style.position === 'absolute');
      } }
      : {};
    // Keep UIKit from moving horizontally before the remote click reaches the hero handler.
    // Programmatic focus and vertical navigation still use the native focus engine.
    const trapHero = systemTV && heroButton;
    const Frame = (guide || trapHero ? AGuide : frameFor(node)) as typeof AView;
    // A box around a TV button always draws as a view of its own. Left to React Native's view
    // flattening, a box whose only paint is its focus look (a cast member's ring) became a view
    // when focused and went back to nothing when blurred, moving the button between native parents
    // each time: Android dropped focus as it moved, the row's focus guide gave it back, and focus
    // flickered on and off about 25 times a second for as long as it rested there (#60).
    const focusFrame = !web && Platform.isTV && !!(press || stop);
    element = (
      <Frame ref={guide ? (guideRef as never) : previewLayout ? (cardExpansion?.frame as never) : undefined} style={boxStyleFinal as ViewStyle} {...(paint ? { paint } : {})} {...(guide as object)}
        {...(trapHero ? { trapFocusLeft: true, trapFocusRight: true } : {})}
        {...barLayout} {...(previewLayout && cardExpansion?.aspect && revealPreview ? { onLayout: () => {
          if (cardExpansion.frame.current) revealPreview(cardExpansion.frame.current);
        } } : {})} {...swipe} {...hoverProps}
        {...(web && hero ? { onMouseEnter: () => host.setFlag('hero-interacting', true), onMouseLeave: () => host.setFlag('hero-interacting', false) } : {})}
        {...(press ? { nativeID: a11y.nativeID } : a11y)} {...dialog} {...stopProps}
        {...(focusFrame ? { collapsable: false } : {})}>
        {paintBackground(boxStyleFinal.backgroundImage, boxStyleFinal as ViewStyle)}
        {layers}
        {previewLayout ? <CardPreviewLayout.Provider value={previewLayout}>{content}</CardPreviewLayout.Provider> : content}
        {button}
        {stopButton}
      </Frame>
    );
  }
  if (node.press?.action === 'play') {
    const arg = fill(node.press.arg, ctx, env);
    const id = arg.split('|')[0];
    const resumable = (ctx.heroAct?.targetId === id && ctx.heroAct.progress > 0)
      || (ctx.card?.id === id && ctx.card.progressSeconds > 0)
      || (env.detail?.title[0]?.id === id && env.detail.resumeSeconds > 0);
    if (resumable && arg.split('|')[3] === undefined) {
      const [titleId, source = '', audio = ''] = arg.split('|');
      // On a phone the hero and an episode row have no room for the word: Resume fills the row
      // beside Restart's labelled mark. A title page whose play action spans the phone's width (the
      // Vela base's compact scale) does the same; one drawn at its own width stacks Resume and a
      // labelled Restart full width, as that document laid them out.
      const page = env.small && !ctx.heroAct && id === env.detail?.title[0]?.id;
      const pair = page && style.width === '100%';
      const restart = restartAction(node, secondaryPlayAction(host.doc.routes.title), `${titleId}|${source}|${audio}|0`, msg('ui.restart'), env.small && (!page || pair));
      const resumeLayout = env.small && (ctx.heroAct || pair) ? heroResumeLayout(pair ? 'column' : parentDirection) : undefined;
      const stack = page && !pair;
      element = resumeLayout
        ? <View style={resumeLayout.pair}><View style={resumeLayout.resume}>{element}</View><SkinNode node={restart} ctx={ctx} /></View>
        : <View style={stack ? stackedActions : { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, flexShrink: 1, maxWidth: '100%' }}>{element}<SkinNode node={restart} ctx={ctx} /></View>;
    }
  }
  if (cardMenu && cardPrimary && menuCard) element = <>{element}<CardContextMenu card={menuCard} primary={cardPrimary} href={cardHref} anchor={cardMenu.anchor} mode={cardMenu.mode} opener={buttonRef.current} continueWatching={ctx.row?.purpose === 'continue'} close={() => setCardMenu(null)} /></>;
  if (masked) element = <Mask linear={fx.mask} radial={fx.radialMask} style={geometry}>{element}</Mask>;
  if (node.escape?.length) {
    const returnFocus = node.returnFocus ? fill(node.returnFocus, ctx, env) : undefined;
    element = (
      <EscapeScope flags={node.escape} returnFocus={returnFocus || undefined} guide={Platform.isTV ? guideRef : undefined}
        navMenu={anchoredNavMenu ? { width: Number(style.width) || 240, headerBottom: header?.bottom ?? 0 } : undefined}
        guidedTVModal={guidedTV && node.profileMenu && style.position === 'absolute'}>
        {element}
      </EscapeScope>
    );
  }
  const direction = fx.grid || (fx.scrollX && !fx.scrollY) || String(style.flexDirection ?? 'column').startsWith('row') ? 'row' : 'column';
  // Providers that would only pass on what the box received are left out: a box that is no group
  // passes its parent's group, and a band or reading stop below an ancestor's resets it only where
  // one is set. Each is fixed by the node and where it sits, so the tree's shape never changes.
  const ownBand = Platform.isTV && (vertical || node.id === 'vela-library-alternative');
  if (routeHomeFocus) element = <HomeScrollFocus.Provider value={routeHomeFocus}>{element}</HomeScrollFocus.Provider>;
  let provided: ReactNode = routeReveal ? <RevealContext.Provider value={routeReveal}>{element}</RevealContext.Provider> : element;
  if (readingStop) provided = <ReadingStop.Provider value={false}>{provided}</ReadingStop.Provider>;
  if (ownBand !== band) provided = <Band.Provider value={ownBand}>{provided}</Band.Provider>;
  provided = <Direction.Provider value={direction}>{provided}</Direction.Provider>;
  if (node.group) provided = (
    <GroupReporter.Provider value={report}>
      <Group.Provider value={groupValue}><GroupFocusPaint.Provider value={ownFocusPaint}>{provided}</GroupFocusPaint.Provider></Group.Provider>
    </GroupReporter.Provider>
  );
  const drawnBox = (
    <Inherited.Provider value={text}>
      <PointerInheritance.Provider value={web ? 'auto' : pointer.content}>{provided}</PointerInheritance.Provider>
    </Inherited.Provider>
  );
  // A navigation row measures a hidden copy of itself in its parent's box (the room it has).
  return node.fit === 'nav' && reportNav ? <>
    {drawnBox}
    <NavFitMeasure key={host.doc.id} node={node} ctx={ctx} report={reportNav} />
  </> : drawnBox;
}

// Full width in a column of actions and in a wrapping row of them (a phone's title page) alike.
const stackedActions: ViewStyle = { flexDirection: 'column', alignItems: 'stretch', alignSelf: 'stretch', width: '100%', gap: 10 };

/** On TV, the boxes the focus engine must treat as one region. A navigation bar or rail is one
 * destination: focus moving onto it from anywhere in line with the bar (a centred search field
 * under a bar whose items sit at its edges) lands on the item last focused there, else the first.
 * So is each band of a route or of a vertical scroll box (a direct child with something focusable
 * in it: home's hero copy, its search field, its rows; a title page's sections), so up and down
 * move band by band whatever the horizontal offsets. Bands are tvOS's alone: its focus engine only moves to what lies in line,
 * while Android's focus search takes the nearest item in the direction anyway, and there a band
 * around the sign-in card kept the first D-pad press from reaching its fields. An escape scope
 * (a menu, a drawer) is one too, and while open it keeps focus inside: moving off its edges stays
 * on its items rather than reaching the page behind. */
function tvGuide(node: Extract<RNode, { kind: 'box' }>, env: Env, band: boolean, ctx: Ctx) {
  if (!Platform.isTV) return undefined;
  const scope = !!node.escape?.length;
  // Coming down from the centred scope should enter a search group at its first card on
  // Android TV, even when the group's sparse grid ends well to the left of the scope.
  const searchGrid = guidedTvFocus() && !!ctx.searchSection && fill(node.id, ctx, env).startsWith('vela-search-server-grid-');
  const region = searchGrid || node.role === 'navigation' || (band && systemTvFocus() && focusableWithin(node));
  if (!scope && !region) return undefined;
  // Flags are read only by a scope: a flag change redraws scopes, not every region.
  const trap = scope && selectEnv(env, 'flags', `scope:${node.escape!.join(',')}`, flags => scopeOpen(node.escape!, flags));
  return { autoFocus: true, trapFocusUp: trap, trapFocusDown: trap, trapFocusLeft: trap, trapFocusRight: trap };
}

/** Whether a subtree draws anything that takes focus. An empty guide must not exist: on Android
 * it would still be a destination, and focus moved onto it would go nowhere. */
const focusables = new WeakMap<RNode, boolean>();
/** Whether a press takes keyboard and TV focus. The logo is a pointer shortcut only (see
 * `brand`): Home sits in the navigation beside it, and a focusable logo is a stop that does
 * nothing new (on TV the engine's first pick on a page). It still answers a click or tap. */
function selectable(node: RNode): boolean {
  return !(node.kind === 'box' && node.brand);
}

function focusableWithin(node: RNode): boolean {
  const known = focusables.get(node);
  if (known !== undefined) return known;
  let found: boolean;
  switch (node.kind) {
    case 'box': found = (!!node.press && node.directionalFocus !== false && selectable(node)) || (Platform.isTV && (node.readingStop === true || !!node.readingStopWhen?.length)) || node.children.some(focusableWithin); break;
    case 'repeat': found = focusableWithin(node.item); break;
    case 'slot': found = node.slot === 'searchField'; break;
    case 'widget': found = FOCUSABLE_WIDGETS.has(node.widget)
      && (node.widget !== 'rowLink' || rowLinkTakesDirectionalFocus(node.params.end === 'true')); break;
    default: found = false;
  }
  focusables.set(node, found);
  return found;
}

/** The sections of a vertical scroll (by index) after its last focusable one: the remote moves
 * from control to control, so content below the last control (a cast list without actions, the
 * end of a synopsis) could never be scrolled to. On TV each such section in flow takes focus as a
 * reading stop and wears the focus ring; it does nothing when selected. */
function readingStops(node: Extract<RNode, { kind: 'box' }>): Set<number> {
  let last = -1;
  node.children.forEach((child, i) => {
    if (focusableWithin(child)) last = i;
  });
  const stops = new Set<number>();
  node.children.forEach((child, i) => {
    if (i > last && child.kind === 'box' && !child.hidden && child.base.style.position !== 'absolute') stops.add(i);
  });
  return stops;
}

/** The text a section draws, in order, for a reading stop's label (at most a few sentences). */
function sectionText(node: RNode, ctx: Ctx, env: Env): string {
  const parts: string[] = [];
  const visit = (n: RNode, c: Ctx) => {
    if (parts.join(' ').length > SECTION_TEXT_MAX) return;
    if (n.kind === 'repeat') {
      for (const item of items(n, c, env)) if (holds(n.when, item, env)) visit(n.item, item);
      return;
    }
    if (!holds(n.when, c, env) || n.hidden) return;
    if (n.kind === 'text') parts.push(fill(n.text, c, env));
    if (n.kind === 'box') n.children.forEach(child => visit(child, c));
  };
  visit(node, ctx);
  return parts.filter(Boolean).join(', ').slice(0, SECTION_TEXT_MAX);
}
const SECTION_TEXT_MAX = 600;

/** Whether the document gives a press box a look for focus: its focus look, else its hover look
 * (on TV focus shows the hover look), or a group whose members show its focus. */
function focusLook(node: RNode): boolean {
  if (node.group) return true;
  return [node.base, ...node.states.map(s => s.layer)].some(layer => layer.focus || layer.hover || layer.style.outline === 'auto');
}

/** The document's ui block, resolved once per document. */
const uis = new WeakMap<ResolvedDocument['document'], ReturnType<typeof resolveUi>>();
function uiOf(doc: ResolvedDocument) {
  let ui = uis.get(doc.document);
  if (!ui) {
    ui = resolveUi(doc.document.ui);
    uis.set(doc.document, ui);
  }
  return ui;
}

/** A horizontal row on TV is one focus destination: moving up or down onto it from any card in
 * the next row lands on the card last focused in it, else its first. The guide takes the row's
 * place in the layout, and the row fills it. */
function RowGuide({ children }: { children: ReactElement<{ style: unknown }> }) {
  const flat = StyleSheet.flatten(children.props.style as ViewStyle) as Record<string, unknown>;
  const [geometry, rest] = partition(flat, GEOMETRY);
  return (
    <TVFocusGuideView autoFocus style={geometry as ViewStyle}>
      {cloneElement(children, { style: { ...rest, flexGrow: 1 } })}
    </TVFocusGuideView>
  );
}

/** A backdrop blur. Android draws no blur without a blur target, so there a box without a colour
 * of its own (a bar's scrim) is veiled in the document's page colour instead, enough to keep what
 * scrolls beneath it from showing through; a glass box (a pill, a badge) keeps just its colour. */
function Backdrop({ blur, glass }: { blur: number; glass: boolean }) {
  const { doc } = useHost();
  const android = Platform.OS === 'android';
  if (android && glass) return null;
  const page = android ? uiOf(doc).page : undefined;
  if (page) return <View style={[StyleSheet.absoluteFill, { backgroundColor: page, opacity: ANDROID_VEIL }]} />;
  return <BlurView intensity={Math.min(100, Math.round(blur * 2.5))} tint="dark" style={StyleSheet.absoluteFill} />;
}
const ANDROID_VEIL = 0.7;

/** A route's scroll fills the route. A box that scrolls is sized as CSS sizes it: React Native's
 * ScrollView grows by default, which would stretch a 232 px sidebar across its row. */
const ROUTE_SCROLL: ViewStyle = { flex: 1 };
const BOX_SCROLL: ViewStyle = { flexGrow: 0 };

/** Shelves mount a small prefix, then draw more as the viewer approaches the remaining items. */
const LAZY_REPEATS: Record<string, { axis: 'x' | 'y'; first: number; batch: number } | undefined> = {
  'home.rows': { axis: 'y', first: 3, batch: 2 },
  'library.rows': { axis: 'y', first: 3, batch: 2 },
  'row.items': { axis: 'x', first: 8, batch: 6 },
};
/** Android TV: a press waiting for rows (or a row's cards) not drawn yet keeps the scroll still, and drawing
 * ahead follows the scroll; the activity asks the lazily drawn repeats of that axis to draw on
 * (`velaLazyHeld`, apps/vela/plugins/android-tv-keys.js). Each draws if within reach, as on a scroll. */
const lazyHeld = new Set<{ axis: 'x' | 'y'; ahead: () => void }>();
let lazyHeldSubscribed = false;
function onLazyHeld(entry: { axis: 'x' | 'y'; ahead: () => void }) {
  lazyHeld.add(entry);
  if (!lazyHeldSubscribed) {
    lazyHeldSubscribed = true;
    DeviceEventEmitter.addListener('velaLazyHeld', (event: { axis?: string }) => {
      for (const each of [...lazyHeld]) if (each.axis === event.axis) each.ahead();
    });
  }
  return () => { lazyHeld.delete(entry); };
}

/** When the route or a row last scrolled (lazily drawn items draw further ahead once it is still),
 * and when still-time drawing last added to the page: one piece at a time, across the page. */
let lazyScrolledAt = 0;
let lazyStillDrawnAt = 0;
const LAZY_STILL_PIECE_MS = 48;

/** Items drawn as they come within reach, the rest held by a spacer of their estimated extent (the
 * drawn items' average pitch), so a row's scroll extent and a page's height stay as they were.
 * Items never leave once drawn. Growth is checked after each draw, as the route scrolls and as the
 * row scrolls. */
function LazyRepeat<T>({ axis, first, batch, items, draw, children, wanted = 0, laterShelf = false }: {
  axis: 'x' | 'y'; first: number; batch: number; items?: T[]; draw?: (item: T) => ReactElement;
  children?: ReactElement[]; wanted?: number; laterShelf?: boolean;
}) {
  const [count, setCount] = useState(() => liteRender() ? lazyInitialCount(axis, true, laterShelf) : first);
  const length = items?.length ?? children?.length ?? 0;
  const guidedTV = guidedTvFocus();
  const [pitch, setPitch] = useState(0);
  const spacer = useRef<HostInstance>(null);
  const counted = useRef(count);
  const budget = Math.max(count, wanted);
  counted.current = budget;
  const total = useRef(length);
  total.current = length;
  // The spacer's offset at an earlier count: its movement per item is the items' pitch.
  const sample = useRef<LazySample | null>(null);
  const route = useContext(RouteLayout);
  const row = useContext(RowScroll);
  const shown = Math.min(budget, length);
  const complete = shown >= length;
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const measuring = useRef(false);
  const idle = useRef<number | undefined>(undefined);
  const cancelIdle = useCallback(() => {
    if (idle.current === undefined) return;
    cancelIdleCallback(idle.current);
    idle.current = undefined;
  }, []);
  // A press blocked on the spacer can request a batch beyond the visible area.
  const ahead = useCallback((waiting?: boolean) => {
    const view = spacer.current;
    const at = counted.current;
    if (!view || at >= total.current || (measuring.current && !waiting)) return;
    if (!waiting) measuring.current = true;
    view.measureInWindow((x, y, w, h) => {
      if (!waiting) measuring.current = false;
      if (view !== spacer.current) return;
      const moving = Date.now() - lazyScrolledAt < LAZY_STILL_MS;
      // A hidden scene (a retained section behind another) has no size: it draws nothing ahead.
      if ((!w && !h) || counted.current !== at || at >= total.current) return;
      const rect = { x, y, height: h };
      const screen = Dimensions.get('window');
      if (!lazyNear(axis, rect, screen, lazyReach(axis, moving, Platform.isTV, liteRender())) && !(waiting && lazyNear(axis, rect, screen, 1))) return;
      const lite = liteRender();
      const grow = () => {
        if (view !== spacer.current || counted.current !== at) return;
        // Across the page, space out idle mounts so the native renderer can upload artwork
        // between shelf updates.
        if (!waiting && !moving && (lite || !lazyNear(axis, rect, screen, lazyReach(axis, true, Platform.isTV, lite)))) {
          const now = Date.now();
          if (now - lazyStillDrawnAt < LAZY_STILL_PIECE_MS) {
            clearTimeout(later.current);
            later.current = setTimeout(() => aheadRef.current(), LAZY_STILL_PIECE_MS);
            return;
          }
          lazyStillDrawnAt = now;
        }
        startTransition(() => setCount(n => (Math.max(n, wanted) === at && at < total.current ? at + lazyBatch(axis, batch, moving, lite) : n)));
      };
      const warming = lite && !waiting && !moving && !lazyNear(axis, rect, screen, 0);
      if (warming && typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
        if (idle.current !== undefined) return;
        idle.current = requestIdleCallback(() => {
          idle.current = undefined;
          if (Date.now() - lazyScrolledAt >= LAZY_STILL_MS) grow();
        }, { timeout: 200 });
      } else {
        grow();
      }
    });
  }, [axis, batch, wanted]);
  const aheadRef = useRef(ahead);
  aheadRef.current = ahead;
  // A scroll checks at once (it may be about to reach the spacer) and again once it is still.
  const scrolled = useCallback((fillVisible: boolean) => {
    lazyScrolledAt = Date.now();
    cancelIdle();
    clearTimeout(later.current);
    later.current = setTimeout(() => aheadRef.current(), LAZY_STILL_MS + 16);
    if (fillVisible) ahead();
  }, [ahead, cancelIdle]);
  useEffect(() => () => { clearTimeout(later.current); cancelIdle(); }, [cancelIdle]);
  useEffect(() => {
    if (complete) return;
    const frame = requestAnimationFrame(() => ahead());
    return () => cancelAnimationFrame(frame);
  }, [budget, complete, ahead]);
  useEffect(() => (complete || !route ? undefined : route.onScroll(() => scrolled(axis === 'y' || !liteRender()))), [complete, route, scrolled, axis]);
  useEffect(() => (complete || !row || axis !== 'x' ? undefined : row.onScroll(() => scrolled(true))), [complete, row, scrolled, axis]);
  useEffect(() => (complete || !guidedTV ? undefined : onLazyHeld({ axis, ahead: () => aheadRef.current(true) })), [complete, axis, guidedTV]);
  // Until two counts have been laid out, a row's items are taken to start its content and a page's
  // rows to be a third of the screen apart.
  const guess = axis === 'x' ? 0 : Dimensions.get('window').height / 3;
  const extent = lazyExtent(length - shown, pitch, guess);
  // The same two slots whether or not anything is left to draw, so drawn items are never remounted.
  // On Android TV the spacer's native ID tells the activity that a press finding nothing past the
  // drawn items should wait for them (apps/vela/plugins/android-tv-keys.js).
  return (
    <>
      {items && draw ? items.slice(0, shown).map(draw) : children?.slice(0, shown)}
      {complete ? null : <View key="lazy-rest" ref={spacer} nativeID={guidedTV ? `vela-lazy-rest-${axis}` : undefined} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={axis === 'x' ? { width: extent, alignSelf: 'stretch' } : { height: extent }}
        onLayout={e => {
          const at = axis === 'x' ? e.nativeEvent.layout.x : e.nativeEvent.layout.y;
          const next = lazyPitch(sample.current, shown, at, axis);
          if (next !== undefined) setPitch(next);
          sample.current = { count: shown, at };
          // Shown again (a retained section coming back) or moved: draw ahead if now within reach.
          ahead();
        }} />}
    </>
  );
}

function HorizontalIntentRepeat({ lazy, items, positions }: {
  lazy?: { axis: 'x' | 'y'; first: number; batch: number }; items: ReactElement[]; positions: boolean[];
}) {
  const nativeIndices = positions.flatMap((eligible, index) => eligible ? [index] : []);
  const current = useRef(nativeIndices);
  current.current = nativeIndices;
  const [wanted, setWanted] = useState(0);
  const focus = useMemo(() => gridIntentFocus({
    axis: 'horizontal',
    window(value) {
      const child = value.destination === undefined ? undefined : current.current[value.destination];
      if (child !== undefined) setWanted(previous => Math.max(previous, child + 1));
    },
    later: requestAnimationFrame, afterMount: queueMicrotask,
    afterDelay: (run, ms) => setTimeout(run, ms), now: () => performance.now(),
    whenQuiet() {},
  }), []);
  useEffect(() => listenGridKeys(focus), [focus]);
  const total = nativeIndices.length;
  useLayoutEffect(() => { focus.shape({ columns: Math.max(1, total), shown: total, total }); }, [focus, total]);
  const values = useRef(new Map<number, GridCellValue>());
  let index = 0;
  const cells = items.map((item, slot) => {
    if (!positions[slot]) return item;
    const position = index++;
    let value = values.current.get(position);
    if (!value) values.current.set(position, value = { grid: focus, index: position });
    return <View key={item.key} nativeID={`vela-rail-position:${position}:${total}`} collapsable={false} style={{ flexShrink: 0 }}>
      <GridCell.Provider value={value}>{item}</GridCell.Provider>
    </View>;
  });
  return lazy ? <LazyRepeat {...lazy} wanted={wanted}>{cells}</LazyRepeat> : <>{cells}</>;
}

const GRID_FIRST = 24;
const GRID_BATCH = 24;
/** How far below the screen's bottom, in screen heights, a grid draws ahead of the viewer. */
const GRID_REACH = 1.5;

function WindowedGrid(props: Omit<React.ComponentProps<typeof WebLibraryGrid>, 'drawn'>) {
  const layout = useContext(RouteLayout);
  useLayoutEffect(() => { if (props.length) layout?.grid(); }, [layout, props.length]);
  return <WebLibraryGrid {...props} drawn={layout?.drawn} />;
}

/** A grid's cells, in a track that fills the box's content width. The track measures that width
 * itself (a box's padding may be a percentage of its parent's width), and the columns divide it:
 * auto-fill takes as many columns as fit at the minimum, then stretches them to fill the row. */
function GridTrack({ grid, rowGap, items, search, loadNext, intent }: {
  grid: NonNullable<Effects['grid']>; rowGap: unknown; items: ReactElement[]; search?: boolean; loadNext?: () => void;
  intent: boolean;
}) {
  const [width, setWidth] = useState(0);
  // A library page is a hundred cards: the first screenful draws at once and the rest a batch at a
  // time while they are within reach of the screen (GRID_REACH), so switching to a grid answers at
  // once and a long grid is drawn as the viewer moves down it rather than all before it. Cells
  // never leave once drawn; the rows not yet drawn are held by a spacer of their estimated height,
  // so the scroll extent and what follows the grid (its next-page sentinel) stay where they are.
  const [drawn, setDrawn] = useState(search ? 0 : GRID_FIRST);
  const gap = grid.gap;
  const count = grid.count ?? Math.max(1, Math.floor((width + gap) / ((grid.min ?? 160) + gap)));
  const budget = search ? Math.max(count, drawn) : drawn;
  const batch = search ? count : GRID_BATCH;
  const [rowHeight, setRowHeight] = useState(0);
  // On Android TV a Down press past the drawn rows waits on its card for the row (grid-focus.ts): the
  // grid draws at least `wanted` cards, wherever the spacer is.
  const [wanted, setWanted] = useState(0);
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const [window, setWindow] = useState<GridIntentWindow>({ center: 0 });
  const page = useRef(loadNext);
  page.current = loadNext;
  const hasNext = loadNext !== undefined;
  const focus = useMemo(() => {
    const nextPage = () => page.current?.();
    const later = (run: () => void) => requestAnimationFrame(run);
    if (intent) {
      let fillTimer: ReturnType<typeof setTimeout> | undefined;
      const whenQuiet = (run: () => void) => {
        if (fillTimer !== undefined) clearTimeout(fillTimer);
        fillTimer = setTimeout(run, 170);
      };
      const drawWindow = (value: GridIntentWindow, background: boolean) => {
        if (background) startTransition(() => setWindow(value));
        else setWindow(value);
      };
      const input = {
        window: drawWindow, page: nextPage, later, whenQuiet, afterMount: queueMicrotask,
        now: () => performance.now(), afterDelay: (run: () => void, ms: number) => setTimeout(run, ms),
      };
      if (process.env.EXPO_PUBLIC_VELA_GRID_TRACE !== '1') return gridIntentFocus(input);
      const samples: string[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const trace = (event: string, value: number) => {
        samples.push(`${Date.now()} ${event} ${value}`);
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          for (const sample of samples.splice(0)) console.info(`VelaGridTrace ${sample}`);
        }, 1000);
      };
      return gridIntentFocus({ ...input, trace });
    }
    return guidedTvFocus() ? gridFocus({ wanted: setWanted, page: nextPage, later }) : null;
  }, [intent]);
  useEffect(() => (focus ? listenGridKeys(focus) : undefined), [focus]);
  const cellValues = useRef(new Map<number, GridCellValue>());
  const spacer = useRef<HostInstance>(null);
  const total = useRef(items.length);
  total.current = items.length;
  const committedBudget = useRef(budget);
  const requestedFrom = useRef<number | null>(null);
  const measurementFrame = useRef<number | null>(null);
  const measurementEpoch = useRef(0);
  useLayoutEffect(() => {
    committedBudget.current = budget;
    requestedFrom.current = null;
  }, [budget]);
  const layout = useContext(RouteLayout);
  const ahead = useCallback(() => {
    if (measurementFrame.current !== null) return;
    measurementFrame.current = requestAnimationFrame(() => {
      measurementFrame.current = null;
      const target = spacer.current;
      const at = committedBudget.current;
      if (!target || requestedFrom.current === at || at >= total.current) return;
      const epoch = measurementEpoch.current;
      target.measureInWindow((_x, y, w, h) => {
        if (measurementEpoch.current !== epoch || requestedFrom.current === at) return;
        // A retained, hidden scene has no size. Wait for the next draw or scroll to check again.
        if (spacer.current !== target || committedBudget.current !== at || (!w && !h)) return;
        const next = gridDrawn(at, at, total.current, y, Dimensions.get('window').height,
          search ? 0 : GRID_REACH, batch, wantedRef.current);
        if (next === at) return;
        // Keep only one expansion pending for the last committed set of cards. Speculative
        // renders and repeated scroll events can otherwise stack batches ahead of the viewer.
        requestedFrom.current = at;
        startTransition(() => setDrawn(previous =>
          (search ? Math.max(count, previous) : previous) === at ? next : previous));
      });
    });
  }, [search, count, batch]);
  useLayoutEffect(() => () => {
    if (measurementFrame.current !== null) cancelAnimationFrame(measurementFrame.current);
    measurementFrame.current = null;
    measurementEpoch.current++;
  }, [ahead]);
  const complete = intent || budget >= items.length;
  // Check after draw and after the grid grows, as well as after a scroll.
  useEffect(() => {
    if (!complete && (!search || rowHeight)) ahead();
  }, [budget, complete, ahead, rowHeight, width, items.length, wanted, search]);
  useEffect(() => (complete || !layout || (search && !rowHeight) ? undefined : layout.onScroll(ahead)), [complete, layout, ahead, search, rowHeight]);
  useLayoutEffect(() => { if (items.length) layout?.grid(); }, [layout, items.length]);
  // A pixel of slack, then rounded down to the hundredth, so a row's cells and gaps never sum past
  // the track and wrap: layout reports a rounded width (1325 for a 1324.81 px track on the web).
  const cell = Math.floor(((width - 1 - gap * (count - 1)) / count) * 100) / 100;
  const shown = Math.min(budget, items.length);
  const rowsLeft = Math.ceil((items.length - shown) / count);
  const gapPoints = typeof rowGap === 'number' ? rowGap : 0;
  const pitch = rowHeight + gapPoints;
  const totalRows = Math.ceil(items.length / count);
  const positioned = intent && rowHeight > 0;
  const track = {
    alignSelf: 'stretch', flexDirection: 'row', flexWrap: 'wrap', rowGap, columnGap: gap,
    height: positioned ? Math.max(0, totalRows * pitch - gapPoints) : undefined,
  } as ViewStyle;
  const indices = positioned
    ? gridIntentIndices(window, count, items.length)
    : Array.from({ length: shown }, (_, index) => index);
  useLayoutEffect(() => { if (width > 0) focus?.shape({ columns: count, shown, total: items.length, more: hasNext }); }, [focus, width, count, shown, items.length, hasNext]);
  const cellValue = (grid: GridFocus, index: number) => {
    let value = cellValues.current.get(index);
    if (!value || value.grid !== grid) cellValues.current.set(index, value = { grid, index, immediate: intent });
    return value;
  };
  const firstLayout = useCallback((e: LayoutChangeEvent) => {
    layout?.drawn();
    const height = e.nativeEvent.layout.height;
    if (height > 0) setRowHeight(height);
    if (search && height > 0 && !rowHeight) markSearchRenderEvent('row-layout', { shown, columns: count, width: cell, height });
  }, [layout, search, rowHeight, shown, count, cell]);
  // While rows are left to draw, the activity keeps a Down press that would leave the track on its card.
  // It also brings a card focused before its layout (focus moved here as its row was drawn) on screen.
  return (
    <View style={track} nativeID={intent ? `${GRID_INTENT}:${count}:${items.length}:${hasNext ? 1 : 0}`
      : focus ? (width > 0 && (rowsLeft > 0 || hasNext) ? GRID_OPEN : GRID_DRAWN) : undefined}
      collapsable={focus ? false : undefined} onLayout={e => {
      // Hidden retained sections report zero width. Keep their cells and scroll
      // extent mounted until a visible layout supplies the new usable width.
      const next = e.nativeEvent.layout.width;
      if (next > 0) setWidth(next);
      if (search && next > 0 && !width) markSearchRenderEvent('grid-layout', { width: next });
      // An empty library has no first cell to release the skeleton. Its track's
      // committed layout is enough, including after a populated grid becomes empty.
      if (next > 0 && !items.length) layout?.drawn();
    }}>
      {width > 0 ? indices.map(index => {
        const item = items[index]!;
        return <GridSlot key={item.key} width={cell} item={item}
          value={focus ? cellValue(focus, index) : undefined}
          nativeID={intent ? `${GRID_POSITION}:${index}` : undefined}
          top={positioned ? rowOf(index, count) * pitch : undefined}
          start={positioned ? (index % count) * (cell + gap) : undefined}
          onLayout={index === 0 ? firstLayout : undefined} />;
      }) : null}
      {!positioned && width > 0 && rowsLeft > 0 ? <View ref={spacer} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: '100%', height: Math.max(1, rowsLeft * (rowHeight + gapPoints) - gapPoints) }} /> : null}
    </View>
  );
}

/** Stable slots let a one-row advance mount a row without re-binding the retained controls. */
const GridSlot = memo(function GridSlot({ item, value, width, nativeID, top, start, onLayout }: {
  item: ReactElement; value?: GridCellValue; width: number; nativeID?: string;
  top?: number; start?: number; onLayout?: (event: LayoutChangeEvent) => void;
}) {
  return <View style={{ position: top === undefined ? undefined : 'absolute', top, start, width }}
    nativeID={nativeID} collapsable={nativeID ? false : undefined} onLayout={onLayout}>
    {value ? <GridCell.Provider value={value}>{item}</GridCell.Provider> : item}
  </View>;
});

// The guaranteed ring is drawn inside the frame; web focus-visible overrides the button too.
const NO_RING = (web ? { outlineStyle: 'none', outlineWidth: 0 } : { outlineWidth: 0 }) as ViewStyle;

interface MaskProps {
  linear?: Effects['mask'];
  radial?: Effects['radialMask'];
  style: Record<string, unknown>;
  children: ReactNode;
}

/** A native gradient mask with the box's geometry, around the box. */
function Mask({ linear, radial, style, children }: MaskProps) {
  return (
    <Masked pointerEvents="box-none" style={style as ViewStyle} maskElement={linear ? <LinearMask mask={linear} /> : <RadialMask mask={radial!} />}>
      {children}
    </Masked>
  );
}

function LinearMask({ mask }: { mask: NonNullable<Effects['mask']> }) {
  return (
    <LinearGradient
      colors={mask.colors as [string, string, ...string[]]}
      locations={mask.locations as [number, number, ...number[]]}
      start={mask.start}
      end={mask.end}
      style={StyleSheet.absoluteFill}
    />
  );
}

/** An elliptical radial mask, drawn with an SVG gradient stretched over the box. */
function RadialMask({ mask }: { mask: NonNullable<Effects['radialMask']> }) {
  return (
    <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
      <Defs>
        <RadialGradient
          id="mask"
          cx={mask.centre.x * 100}
          cy={mask.centre.y * 100}
          rx={mask.radius.x * 100}
          ry={mask.radius.y * 100}
          gradientUnits="userSpaceOnUse"
        >
          {mask.colors.map((colour, i) => (
            <Stop key={i} offset={mask.locations[i]} stopColor={colour === 'transparent' ? '#000' : colour}
              stopOpacity={colour === 'transparent' ? 0 : 1} />
          ))}
        </RadialGradient>
      </Defs>
      <Rect x={0} y={0} width={100} height={100} fill="url(#mask)" />
    </Svg>
  );
}

const BackgroundImage = memo(function BackgroundImage({ src }: { src: string }) {
  const { image } = useHost();
  const source = useMemo(() => image(src), [image, src]);
  return source ? <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" pointerEvents="none" /> : null;
});

// ---- Leaves ----

const IDLE: Interaction = { hover: false, focus: false, active: false };
const MENU_GROUP: GroupState = { hover: false, focus: false, hideFocus: true };

function useLeafStyle(node: RNode, ctx: Ctx, ui: Interaction = IDLE) {
  const host = useHost();
  const { env } = host;
  const parentText = useContext(Inherited);
  const group = useGroupLook(node);
  const rows = rowsFor(node, ctx, env, ui, group, false);
  const { own, inherited } = split(rows);
  const text = selectViewport(host, 'inherited', v => inheritFrom(parentText, inherited, v));
  const parentDirection = useContext(Direction);
  const pageBottom = usePageTopForRows(own, host);
  const translate = boxTranslation(own, text.fontSize, stableRadiusFor(node));
  const { style, fx } = selectViewport(host, 'box-style', pageBottom === undefined ? translate : v => translate(pageViewport(v, pageBottom)));
  const instant = useContext(InstantContent);
  const motion = node.motion ? animation(node.motion, host.doc.keyframes, env.still, ctx.index, node.stagger, instant, readsActivity(node) ? use(ScreenActive) : true) : undefined;
  const change = useChangeMotion(node, env.still);
  const pointer = pointerPolicy(style.pointerEvents, useContext(PointerInheritance));
  return { own, text, style: { ...shrinkFor(style, own, parentDirection), ...motion, ...change,
    ...(!web && pointer.content === 'none' ? { pointerEvents: 'none' } : {}) } as Record<string, unknown>, fx };
}

function TextNode({ node, ctx }: { node: Extract<RNode, { kind: 'text' }>; ctx: Ctx }) {
  const host = useHost();
  const { env } = host;
  const { own, text, style, fx } = useLeafStyle(node, ctx);
  const labelContent = useContext(PressLabelContent);
  const resumeDetail = labelContent === 'resume' && heroResumeDetail(node);
  const actionLabel = (labelContent === 'action' || labelContent === 'resume') && !node.role && !resumeDetail;
  const drawn = selectViewport(host, 'text-style', textTranslation({
    ...text.rows, ...pick(own, ['text-overflow', 'line-clamp']),
    ...(actionLabel ? { 'line-clamp': '1', 'text-overflow': 'ellipsis' } : {}),
    ...(resumeDetail ? { 'white-space': 'normal', 'line-clamp': '0', 'text-overflow': 'clip', 'line-height': 'normal' } : {}),
  }, text.fontSize));
  const Frame = frameFor(node);
  const Line = web || needsAnimatedFrame(node) ? AText : Text;
  if (fx.hidden) return null;
  const value = fill(node.text, ctx, env);
  const presentation = labelContent && !node.role ? { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const, ...(web ? { 'aria-hidden': true } : {}) } : {};
  const lines = { maxFontSizeMultiplier: text.maxFontSizeMultiplier, numberOfLines: drawn.numberOfLines, ellipsizeMode: drawn.ellipsize ? ('tail' as const) : undefined };
  if (node.summary && (env.route === 'title' || env.route === 'person')) {
    return <ExpandableSummary key={env.entry} value={value} lines={drawn.numberOfLines ?? 3}
      style={style as ViewStyle} textStyle={drawn.style} />;
  }

  // Natively a text view does not paint a gradient or a shadow (Android's never does): a text that
  // paints its box (an initial in a gradient disc) draws as that box with the text centred inside.
  // A viewer badge with a picture draws the same way, the picture clipped to the badge over its initial.
  const avatar = viewerAvatarFor(node.avatar, own, node.avatar ? env.viewerAvatar : undefined);
  if (avatar || (!web && (style.backgroundImage || style.boxShadow))) {
    return (
      <Frame style={(avatar ? { ...style, overflow: 'hidden' } : style) as ViewStyle} {...a11yProps(node, ctx, env)} {...presentation}>
        {paintBackground(style.backgroundImage, style as ViewStyle)}
        <Text style={[drawn.style, centredLine(own, text.rows)]} {...lines}>{value}</Text>
        {avatar ? <ViewerAvatar src={avatar} /> : null}
      </Frame>
    );
  }
  // Renderer 20: inline runs, each a nested text with its own rows over the line's.
  const spans = node.spans?.filter(span => holds(span.when, ctx, env)).map((span, i) => {
    const rows = filled(span.style, ctx, env, false);
    return <Text key={i} style={selectViewport(host, `span:${i}`, textTranslation({ ...text.rows, ...rows }, text.fontSize)).style}>{fill(span.text, ctx, env)}</Text>;
  });
  return (
    <Line style={[drawn.style, style as TextStyle, centredBox(own, text.rows, style), tightLine(drawn.style, style, text.fontSize),
      (actionLabel || resumeDetail) && { flexShrink: 1, minWidth: 0 }]} {...lines} {...a11yProps(node, ctx, env)} {...presentation}>
      {value}{spans}
    </Line>
  );
}

/** A text drawn as a centring flex box (a badge, an initial in a circle) centres its line. */
function centredLine(own: Css, inherited: Css): TextStyle {
  return own['justify-content'] === 'center' && !inherited['text-align'] ? { textAlign: 'center' } : {};
}

/** As centredLine, and the line's height is the box's, so the text sits in the middle. */
function centredBox(own: Css, inherited: Css, style: Record<string, unknown>): TextStyle {
  const centred: TextStyle = { ...centredLine(own, inherited) };
  if (own['align-items'] === 'center' && typeof style.height === 'number' && !inherited['line-height']) {
    const top = Number(style.borderTopWidth ?? style.borderWidth) || 0;
    const bottom = Number(style.borderBottomWidth ?? style.borderWidth) || 0;
    return { ...centred, lineHeight: style.height - top - bottom };
  }
  return centred;
}

/**
 * CSS lets a line box shorter than its glyphs (a ranked shelf's numeral at 0.74, a display title
 * at 0.98) spill them evenly above and below. Natively the glyphs sit in the short line and lose their tops, and
 * the text rides high. Such a text gets a line its glyphs fit, and gives the difference back as
 * equal negative margins, so it takes the room CSS gives it and draws where CSS draws it.
 */
function tightLine(drawn: TextStyle, box: Record<string, unknown>, fontSize: number): TextStyle {
  const line = drawn.lineHeight;
  if (web || !line || line >= fontSize * 1.1) return {};
  const room = fontSize * 1.2;
  const give = (room - line) / 2;
  const margin = (side: 'Top' | 'Bottom') => Number(box[`margin${side}`] ?? box.marginVertical ?? box.margin ?? 0) || 0;
  return { lineHeight: room, marginTop: margin('Top') - give, marginBottom: margin('Bottom') - give };
}

function pick(rows: Css, keys: string[]): Css {
  return Object.fromEntries(keys.filter(k => rows[k] !== undefined).map(k => [k, rows[k]]));
}

function ImageNode({ node, ctx }: { node: Extract<RNode, { kind: 'image' }>; ctx: Ctx }) {
  const host = useHost();
  const { style, fx } = useLeafStyle(node, ctx);
  const Frame = frameFor(node);
  const labelContent = useContext(PressLabelContent);
  const [loadState, setLoadState] = useState<{ src: string; ok: boolean } | null>(null);
  const src = fx.hidden ? '' : fill(node.src, ctx, host.env);
  const path = ctx.screen ? screenImageSrc(src) : src;
  const { image: resolveImage } = host;
  const source = useMemo(() => src ? resolveImage(path) : undefined, [resolveImage, path, src]);
  if (fx.hidden) return null;
  // Keep the skin's image frame when swapping in text or alternative artwork. Screen fallbacks
  // own their geometry, and absolute screen fallbacks can also show during loading.
  const state = loadState?.src === src ? loadState.ok : undefined;
  const failed = !source || state === false;
  if (ctx.screen && node.fallback && failed) return <SkinNode node={node.fallback} ctx={ctx} />;
  const replacement = !ctx.screen && failed ? node.fallback : undefined;
  const fallback = ctx.screen && node.fallback && state === undefined && node.fallback.base.style.position === 'absolute' ? <SkinNode node={node.fallback} ctx={ctx} /> : null;
  const alt = node.alt ? fill(node.alt, ctx, host.env) : '';
  const hidden = labelContent || !alt;
  const probe = ctx.searchTitle && ctx.index === 0 && ctx.card && src === ctx.card.poster
    ? profileSearchImage(src) : undefined;
  const Picture = node.detailBackdrop ? BackdropImage : Image;
  // The box carries the node's style and motion; the image fills it.
  const image = (
    <Frame style={style as ViewStyle} pointerEvents="none" accessible={!replacement && !hidden} accessibilityLabel={replacement || hidden ? undefined : alt} accessibilityRole={!replacement && !hidden ? 'image' : undefined}
      accessibilityElementsHidden={hidden && !replacement || undefined} importantForAccessibility={hidden && !replacement ? 'no-hide-descendants' : undefined}
      {...(web && hidden && !replacement ? { 'aria-hidden': true } : {})}>
      {replacement ? <SkinNode node={replacement} ctx={ctx} /> : source ? (
        <Picture
          key={Picture === BackdropImage ? src : undefined}
          source={source}
          style={StyleSheet.absoluteFill}
          contentFit={fx.contentFit ?? 'fill'}
          blurRadius={fx.imageBlur}
          transition={node.fade && !liteRender() ? 420 : 0}
          accessible={!hidden}
          accessibilityLabel={hidden ? '' : alt}
          onLoadStart={probe?.onLoadStart}
          onProgress={probe?.onProgress}
          onDisplay={probe?.onDisplay}
          onLoad={probe || node.fallback ? event => {
            probe?.onLoad(event);
            if (node.fallback) setLoadState({ src, ok: true });
          } : undefined}
          onError={node.fallback ? () => setLoadState({ src, ok: false }) : undefined}
        />
      ) : null}
    </Frame>
  );
  return fallback ? <>{image}{fallback}</> : image;
}

function Icon({ node, ctx }: { node: Extract<RNode, { kind: 'icon' }>; ctx: Ctx }) {
  const { style, text, fx } = useLeafStyle(node, ctx);
  const Frame = frameFor(node);
  if (fx.hidden) return null;
  const symbol = node.symbol ? SYMBOLS[node.symbol] : undefined;
  const layers = !node.paths ? symbol?.layers : undefined;
  const paths = node.paths ?? symbol?.paths ?? [];
  const viewBox = node.viewBox ?? symbol?.viewBox ?? '0 0 24 24';
  const color = textStyle(text.rows, { viewport: { width: 0, height: 0, insets: { top: 0, right: 0, bottom: 0, left: 0 } }, fontSize: text.fontSize, axis: 'x' }).style.color as string | undefined ?? '#fff';
  const size = text.fontSize;
  const viewStyle = style as ViewStyle;
  const height = typeof viewStyle.height === 'number' ? viewStyle.height : size;
  const width = typeof viewStyle.width === 'number' ? viewStyle.width : Math.round(height * viewBoxAspect(viewBox) * 100) / 100;
  return (
    <Frame style={[{ width, height }, viewStyle]} pointerEvents="none" accessible={false}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants" {...(web ? { 'aria-hidden': true } : {})}>
      <Svg width="100%" height="100%" viewBox={viewBox}>
        {layers
          ? layers.map((layer, i) => (
            <Path
              key={i}
              d={layer.d}
              fill={layer.fill ?? (layer.stroke ? 'none' : color)}
              stroke={layer.stroke}
              strokeWidth={layer.stroke ? (layer.strokeWidth ?? 1.5) : undefined}
              strokeLinecap={layer.stroke ? 'round' : undefined}
              strokeLinejoin={layer.stroke ? 'round' : undefined}
              fillRule={layer.fillRule ?? 'nonzero'}
              opacity={layer.opacity}
            />
          ))
          : paths.map((d, i) => symbol?.stroke && !node.paths
            ? <Path key={i} d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            : <Path key={i} d={d} fill={color} fillRule={node.fillRule ?? 'nonzero'} />)}
      </Svg>
    </Frame>
  );
}

function Slot({ node, ctx }: { node: Extract<RNode, { kind: 'slot' }>; ctx: Ctx }) {
  const host = useHost();
  const { style, text, fx } = useLeafStyle(node, ctx);
  const header = node.slot === 'children' ? use(ShellHeader) : null;
  const active = header ? use(ScreenActive) : true;
  const inner = node.inner ? translatedBox(split(filled(node.inner, ctx, host.env, false)).own, host.viewport, text.fontSize).style : undefined;
  const Frame = frameFor(node);
  const surfaceSlots = useContext(SurfaceSlots);
  if (fx.hidden) return null;
  if (node.slot === 'mediaTitleActions') return <>{host.mediaTitleActions}</>;
  if (node.slot !== 'children' && node.slot !== 'searchField') {
    // A plugin slot draws the surfaces filling it (the app's view), or nothing.
    const Surfaces = surfaceSlots?.slot;
    if (!Surfaces) return null;
    const context = Object.fromEntries(Object.entries(node.context ?? {}).map(([name, value]) => [name, fill(value, ctx, host.env)]));
    return (
      <Inherited.Provider value={text}>
        <Frame style={style as ViewStyle}><View style={inner as ViewStyle}><Surfaces slot={node.slot.slice('plugin:'.length)} context={context} limit={node.limit} /></View></Frame>
      </Inherited.Provider>
    );
  }
  const content = node.slot === 'children' ? host.children : <SearchField params={{}} ctx={ctx} />;
  const box = <View style={inner as ViewStyle}>{content}</View>;
  const overlap = header?.hero ? header.flowHeight : 0;
  const coveredTop = header && !active ? Math.max(overlap, header.overlayBottom) : 0;
  const slotTop = [style.top, style.paddingTop ?? style.paddingVertical ?? style.padding,
    inner?.paddingTop ?? inner?.paddingVertical ?? inner?.padding].reduce<number>(
    (total, value) => total + (typeof value === 'number' ? value : 0), 0);
  const pageTop = header?.height
    ? Math.max(0, Math.max(header.overlayBottom, overlap) - slotTop)
    : declaredPageTop(host);
  // The search field is centred and narrower than the page; the TV focus engine only moves to
  // what lies in line with the focused item, so a guide across the slot's full width hands
  // focus to the field from anywhere above or below it.
  const reachable = Platform.isTV && node.slot === 'searchField'
    ? <TVFocusGuideView autoFocus style={styles.searchGuide}>{box}</TVFocusGuideView>
    : box;
  return (
    <Inherited.Provider value={text}>
      {/* Extend Home under an in-flow bar while keeping adjacent rails and the bar itself in place. */}
      <Frame style={[style as ViewStyle, overlap > 0 ? { marginTop: -overlap } : undefined]}>
        {header ? <PageHeaderBottom.Provider value={pageTop}>
          <PaintBoundary top={coveredTop}>{reachable}</PaintBoundary>
        </PageHeaderBottom.Provider> : reachable}
      </Frame>
    </Inherited.Provider>
  );
}

/** Widgets whose press target draws no focus itself: their box shows it. */
const RINGED_WIDGETS = new Set(['select']);

/** A widget draws inside its node's box. The widget reports its own hover and focus
 * (useWidgetInteraction), and the box shows the node's hover and focus looks for them. */
function Widget({ node, ctx }: { node: Extract<RNode, { kind: 'widget' }>; ctx: Ctx }) {
  const [ui, setUi] = useState<Interaction>({ hover: false, focus: false, active: false });
  const reportGroup = useContext(GroupReporter);
  const routeFocus = useRouteFocusContext();
  const episodeNav = useContext(EpisodeNavigation);
  const interaction = useMemo(() => ({
    report(kind: 'hover' | 'focus', on: boolean) {
      setUi(u => (u[kind] === on ? u : { ...u, [kind]: on }));
      reportGroup?.(kind, on);
      // A widget taking focus (a text field) settles the route's first focus.
      if (kind === 'focus' && on) routeFocus?.focused();
    },
  }), [reportGroup, routeFocus]);
  const { style, text, fx } = useLeafStyle(node, ctx, ui);
  const host = useHost();
  const { still } = host.env;
  const Part = WIDGETS[node.widget];
  const Frame = frameFor(node);
  if (fx.hidden || !Part) return null;
  // A row's end card with nothing to open draws nothing, not an empty styled frame.
  if (node.widget === 'rowLink' && node.params?.end === 'true' && !rowLinkAvailable(ctx.row, host.openRow, ctx.rowVisibleCount, node.params.limit)) return null;
  // A focused drop-down always shows it: in its document's focus look, else the shared ring (as a
  // press box without a look of its own), since the widget draws no focus of its own.
  const ring = ui.focus && RINGED_WIDGETS.has(node.widget) && !focusLook(node) ? focusStyle(style.transform, still) : undefined;
  return (
    <Inherited.Provider value={text}>
      <WidgetInteractionContext.Provider value={interaction}>
        <Frame style={{ ...style, ...ring } as ViewStyle}><Part params={node.params} ctx={ctx} /></Frame>
      </WidgetInteractionContext.Provider>
    </Inherited.Provider>
  );
}

/** Move a row's pager by a page: max(200, width - 2 x inset - peek). */
export function page(rowId: string, direction: 1 | -1, inset = 0, peek = 0): void {
  const pager = pagers.get(rowId);
  if (!pager) return;
  const step = pagerStep(pager.width, inset, peek);
  pager.view.scrollTo({ x: Math.max(0, pager.x + direction * step), animated: true });
}


const styles = StyleSheet.create({
  searchGuide: { alignSelf: 'stretch', alignItems: 'center' },
});

/** Any resolved node drawn in a context (a screen's blocks draw their items through this). */
export function SkinNodeFor({ node, ctx }: { node: RNode; ctx: Ctx }) {
  return <SkinNode node={node} ctx={ctx} />;
}

