import { headerTarget } from './header-target';
import { ShellPageOnly, shellPageFill } from './shell-page';
import { SectionChoice, type SectionChoiceBounds } from './blocks/section-choice';
import { heldChoiceControls } from './screen/transition';
import { planCollection } from './collection/plan';
import { CollectionView } from './collection/view';
import type { ArtworkAvailability } from './artwork-failure';
import { focusWithinTracker } from './focus-within';
import { ImpressionClips } from './widgets/common/impression-viewport';
import { groupLookStore } from './group-look';
import { posterBitmapRadius } from './home-poster-position';
import { PosterRadius, HomePosterGroup, HomePosterOutline, HomePosterRing, LitePosterSurface, homePosterOutline } from './home-poster';
import { useObservedFlag } from './observed-flag';
import { episodeSpoilerCard } from './episode-spoilers';
// Draw boxes, including interactive controls, scroll regions and their lightweight counterpart.
import { KeyboardScrollRegion } from './keyboard-viewport';
import { CARD_RESIZE_MS, CardPreviewLayout } from './widgets/common/preview';
import { rowCardAspect } from './resolve/row-presentation';
import { onTrailerCard, trailerCard } from './resolve/trailer-card';
import { paintBackground } from './background-paint';
import { isStillPaint } from './still-paint';
import { LargeProfileMenuText, ProfileMenuTextLayout } from './profile-menu/text-layout';
import { searchTimingEnabled } from '@vela/core';
import { ScreenActive } from './screen-active';
import { screenContentSize } from './screen/content-size';
import { ClippedFocusShelf } from './blocks/focus';
import { fitHomeHero, homeLiveMonitor, usesHeroViewport } from './home-lead';
import { HomeSecondaryContent } from './home-secondary-content';
import { pagerEnds, pagerStep, reportPager } from './pager-book';
import { scrollAudience } from './lazy-items';
import { drawnAs, msg } from '@vela/core';
import { fitHeroResumePart, growHeroResume, hasHeroResumeDetail, heroResumeLayout, heroResumePadding, reflowTitleActionStyle, restartAction, restartPlaybackArg, secondaryPlayAction, titleActionWrap } from './restart-action';
import { LibraryContextMenu } from './widgets/library-context-menu';
import { CardContextMenu, type CardMenuAnchor, type CardMenuOpenMode } from './widgets/card-context-menu';
import { BelowPinnedToolbar, PinnedLibraryStrip, useLibraryCard } from './widgets/library/back';
import { EpisodeNavigation } from './episode-navigation';
import { inheritText as inheritFrom } from './text-inheritance';
import { MediaFrameViewport, TitleChromeLayout } from './blocks/media/viewport';
import { PageHeaderBottom, pageViewport, usePageTopForRows } from './page-header';
import { clearFilledLabel, clearHeaderPaint, headerFill, hasHomeHero, headerSharesHero, headerTopClearance, heroBehindHeader } from './shell-header';
import { isHeroControl, isHeroSegment, isPointerRow } from './hero-pager';
import { holdHero } from './hero-hold';
import { HERO_OFFSCREEN, HERO_RAIL_FOCUSED } from './hero-rotation';
import { sameOpaqueFill } from './fill-policy';
import type { ComponentRef } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { Children, Fragment, cloneElement, createContext, forwardRef, use, useImperativeHandle, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { Animated as RNAnimated, findNodeHandle, PixelRatio, Platform, Pressable, processColor, RefreshControl, StyleSheet, TVFocusGuideView, View, type GestureResponderEvent, type HostInstance, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { documentScale, type Viewport } from './css';
import { useSearchCardLayout } from './widgets/search/paint';
import { TrackedHost, useHost, type SkinHost } from './host';
import { EscapeScope, focusAfterPress, focusPressed, focusTarget, leaveButton, noteOpener, notePress, PageFocusContext, PageFocusGroupContext, scopeOpen, SectionPressScope, trackButton, type Focusable } from './escape';
import { FocusPaintFrame, FocusPressable, GroupFocusPaint, focusPaintSignal, type FocusPaint, type GroupPaintState, type PaintStyle } from './focus-pressable';
import { focusStyle, seatExpandedCard, supportsGroupFocusPaint } from './focus-style';
import { InsetFocusRing } from './focus-ring';
import { isFocusVisible } from './focus-visible';
import { useRouteFocusContext, viewerMovedSince } from './route-focus';
import { canScrollSelectedPage, NavigationTop } from './navigation-top';
import { RevealContext, homeFocus, leaveHomeCard, noteTopBar, revealer, isRevealing, type Reveal } from './tv-reveal';
import { focusAwareClipping, guidedTvFocus, isTvFocus, isTvFormFactor, nativeFocusOutline, supportsOutsetFocusShadow, systemTvFocus, usesStaticDocumentMotion } from './tv-focus';
import { useTVKeyOwner } from './tv-keys';
import { SectionBodyEntry, SectionBodyFocus } from './focus-boundary';
import { entersSectionBody, sectionDownDestination } from './section-navigation';
import { directionTargetEligible } from './web-direction';
import { selectEnv, selectViewport } from './host-source';
import { FOCUSABLE_WIDGETS } from './widgets';
import { animation } from './motion';
import { HeroInteraction, HomeHeroUp, bindAndroidHeroButton, focusHeroAction, useBoxHero } from './render-hero';
import { heroButtonRank, requestHeroThroughGuide } from './hero-focus';
import { fill, holds, type RNode } from './resolve';
import type { Css } from './translate';
import { itemKey as vocabularyKey, type Card, type Ctx, type Env } from './vocabulary';
import { itemKey, items } from './screen/items';
import { luminance } from './screen/colour';
import { stickyLimit, stickyOffset, type StickyLayout } from './sticky-layout';
import { collectionHeaderStyle, GEOMETRY, guidedScrollStyles, partition, rowGuideStyles, scrollGuide, scrollStyles } from './scroll-styles';
import { boxPointerPolicy, pressPointerEvents } from './pointer-policy';
import { liteRender } from './device-tier';
import { viewTag } from './view-tag';
import { homeViewportClipping } from './viewport-clipping';
import { moveWebRowFocus } from './web-row-navigation';
import { fitKey, measureCopy, navFitMeasurements, navSelectionOffset, type NavFitCell } from './nav-fit';
import { librarySettled, libraryTop, opensAtTop, pinOpeningScroll, type LibraryTopState } from './opening-scroll';
import { rowLinkTakesDirectionalFocus } from './focus-stop-policy';
import { Backdrop, BackgroundImage, Mask } from './render-box-paint';
import { blurSurfaceBackground, supportsBackdropBlur } from './backdrop-blur';
import { HomeShelf, GridCell, GridTrack, WindowedGrid, endHomeShelfScroll, noteHomeShelfScroll } from './render-repeat';
import { SearchResultFirstRow, SearchResultNavigation, searchResultLane, useSearchResultUp } from './widgets/search/navigation';
import { AView, Band, Direction, PlayRowGap, FullWidthSection, Group, GroupReporter, HomeLeadLayout, HomeEntryControl, HomeEntryDestination, HomeFocusOwner, HomeHeaderControl, HomeHeaderDestination, HomeScrollFocus, IDLE, InHeader, Inherited, InstantContent, Leaving, LetterFacts, MENU_LEAVE, Measuring, NavFit, PointerInheritance, PressLabelContent, ROOT_CONTEXT, ReadingStop, ReflowTitleActions, RouteLayout, RouteLead, RowScroll, ShellBacking, ShellHeader, SurfaceSlots, Unfocusable, a11yProps, boxTranslation, detailRoute, frameFor, readsActivity, rowsFor, screenPress, scrollListeners, shrinkFor, split, stableRadiusFor, translatedBox, type Interaction, type RenderNode, type ScrollListeners, focusLook, uiOf, useChangeMotion, useGroupLook, viewportHeaderTop, viewportHeight, viewportWidth, web } from './render-shared';

const ScrollingNavigation = createContext<((view: Focusable) => () => void) | null>(null);
const NOTHING = () => {};
const NO_LIBRARY: LibraryTopState = { status: false };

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

const labelledActions = new Set(['play', 'playExtra', 'openDiscMenu', 'openVersions']);

function titleAction(node: RNode, ctx: Ctx, env: Env): boolean {
  if (node.kind !== 'box' || !node.press || !env.detail) return false;
  const { action, arg } = node.press;
  if (action === 'openDiscMenu' || action === 'openVersions') return true;
  if (action === 'play') return node.testId === 'detail-play' || fill(arg, ctx, env).split('|')[0] === env.detail.title[0]?.id;
  return action === 'playExtra' && !!env.detail.trailerId && fill(arg, ctx, env) === env.detail.trailerId;
}

function wrapActionRow(node: Extract<RNode, { kind: 'box' }>, rows: Css, reflow: boolean, ctx: Ctx, env: Env) {
  if (node.press || rows['flex-direction'] !== 'row' || !node.children.some(child => child.kind === 'box' && child.press && labelledActions.has(child.press.action))) return;
  rows['flex-wrap'] ??= 'wrap';
  if (env.route === 'title' && node.children.some(child => titleAction(child, ctx, env))) {
    // The viewer actions have a variable number of fixed-size controls.
    // Give that group its own row when it cannot fit beside playback.
    rows['flex-wrap'] = node.children.some(child => child.kind === 'widget' && child.widget === 'titleActions')
      ? 'wrap' : titleActionWrap(env.small, reflow);
  }
}

function fitTitleActionContent(rows: Css) {
  if (rows['flex-direction'] === 'row' && !rows.width) {
    rows['min-width'] = '0px';
    rows['flex-shrink'] = '1';
    rows['max-width'] = '100%';
  }
}

const RevealPreview = createContext<((card: HostInstance) => void) | null>(null);

/** Scroll views of row pagers, by row id, so pageNext/pagePrev can move them. */
interface Scroller {
  scrollTo(options: { x?: number; y?: number; animated: boolean }): void;
  getNativeScrollRef?(): HostInstance | null;
  getInnerViewRef?(): unknown;
}

type NavigationScrollEvents = {
  onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void;
  onLayout(): void;
};

function NavigationStrip({ scroll, render }: {
  scroll: { current: Scroller | null };
  render(events: NavigationScrollEvents): ReactNode;
}) {
  const offset = useRef(0);
  const current = useRef<Focusable | null>(null);
  const reveal = useCallback(() => {
    const view = current.current, scroller = scroll.current;
    if (!view || !scroller) return;
    scroller.getNativeScrollRef?.()?.measureInWindow?.((x, _y, width) => {
      view.measureInWindow?.((left, _top, itemWidth) => {
        if (current.current !== view) return;
        const old = offset.current;
        const next = navSelectionOffset(old, width, left - x, itemWidth);
        if (Math.abs(next - old) > 1) scroller.scrollTo({ x: next, animated: false });
      });
    });
  }, [scroll]);
  const register = useCallback((view: Focusable) => {
    current.current = view;
    const frame = requestAnimationFrame(reveal);
    return () => {
      cancelAnimationFrame(frame);
      if (current.current === view) current.current = null;
    };
  }, [reveal]);
  return <ScrollingNavigation.Provider value={register}>{render({
    onScroll: event => { offset.current = event.nativeEvent.contentOffset.x; },
    onLayout: reveal,
  })}</ScrollingNavigation.Provider>;
}

function CurrentNavigationTab({ register, button }: {
  register(view: Focusable): () => void;
  button: { current: Focusable | null };
}) {
  useLayoutEffect(() => button.current ? register(button.current) : undefined, [button, register]);
  return null;
}

const pagers = new Map<string, { view: Scroller; x: number; width: number; contentWidth: number }>();

const AScroll = Animated.ScrollView;

/** A box that is also a TV focus guide (react-native-web has no focus guide, so only on TV). */
const AGuide = Platform.isTV ? Animated.createAnimatedComponent(TVFocusGuideView) : AView;

/** The measuring copy's overflow: always none, and always the same list. */
const NAV_MEASURING_OUT: string[] = [];

/** The hidden copy of a navigation row (`fit: 'nav'`): a clipped layer across its parent's box
 * (the room), in which every item and the More control lie side by side at natural width; it reports
 * which destinations do not fit. Nothing in it takes focus or is read out. */
function NavFitMeasure({ node, ctx, report, renderNode: SkinNode }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx; report(out: string[] | undefined): void; renderNode: RenderNode }) {
  const host = useHost();
  const measuringHost = useMemo(() => ({ ...host, env: { ...host.env, navMeasuring: true, navOut: NAV_MEASURING_OUT } }), [host]);
  const copy = useMemo(() => measureCopy(node), [node]);
  const [layout] = useState(navFitMeasurements);
  const frame = useRef<number | null>(null);
  const reportFit = useRef(report);
  const update = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const out = layout.overflow();
      if (out !== undefined) reportFit.current(out);
    });
  }, [layout]);
  // A new resolved shell can reuse cells at the same size, which will not fire onLayout again.
  useLayoutEffect(() => {
    reportFit.current = report;
    update();
  }, [report, update]);
  useEffect(() => {
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, []);
  const measure = useMemo<FitMeasure>(() => ({
    row(width) { layout.row(width); update(); },
    expect(cells, columnGap) { layout.expect(cells, columnGap); update(); },
    item(id, width) { layout.item(id, width); update(); },
  }), [layout, update]);
  return (
    <View collapsable={false} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 1, overflow: 'hidden', opacity: 0 }}
      onLayout={event => { layout.room(event.nativeEvent.layout.width); update(); }}>
      <View style={{ position: 'absolute', left: 0, top: 0, width: 10000, flexDirection: 'row', alignItems: 'flex-start' }}>
        {/* A tracked host: the copy's nodes draw again only for what they read, not for every flag
            and turn of the hero (each change redrew the whole navigation's copy). */}
        <TrackedHost host={measuringHost}>
          <Measuring.Provider value>
            <Box renderNode={SkinNode} node={copy} ctx={ctx} measure={measure} />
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

interface FitMeasure {
  row(width: number): void;
  expect(cells: readonly NavFitCell[], gap: number): void;
  item(id: string, width: number): void;
}

type FitCellProps = { id: string; fit: string | null; measure: FitMeasure; children: ReactNode };

function FitRow({ style, cells, measure }: { style: ViewStyle; cells: ReactElement<FitCellProps>[]; measure: FitMeasure }) {
  useLayoutEffect(() => {
    // A non-numeric gap is already included in the natural row width. Keep that space reserved.
    const gap = typeof style.columnGap === 'number' ? style.columnGap : 0;
    measure.expect(cells.map(({ props }) => ({ id: props.id, key: props.fit })), gap);
  }, [measure, cells, style.columnGap]);
  return <View style={style} onLayout={event => measure.row(event.nativeEvent.layout.width)}>{cells}</View>;
}

/** One item of the measuring copy, reporting its extent. FitRow owns cell membership. */
function FitCell({ id, measure, children }: FitCellProps) {
  return (
    <View onLayout={event => measure.item(id, event.nativeEvent.layout.width)}>
      {children}
    </View>
  );
}

function paintedGroup(node: RNode, ctx: Ctx, env: Env, viewport: Viewport, fontSize: number,
  ui: Interaction, disabled: boolean, paint: GroupPaintState, seated: boolean): FocusPaint {
  const variant = (on: boolean): PaintStyle => {
    const rows = rowsFor(node, ctx, env, ui, { hover: paint.hover, focus: on }, disabled);
    const { own } = split(seated ? seatExpandedCard(rows) : rows);
    const { style } = translatedBox(own, viewport, fontSize, stableRadiusFor(node));
    return { boxShadow: style.boxShadow ?? [], opacity: style.opacity ?? 1,
      outlineColor: style.outlineColor, outlineOffset: style.outlineOffset,
      outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth ?? 0,
      transform: style.transform ?? [] };
  };
  return { focus: paint.focus, idle: variant(false), selected: variant(true), childFocused: paint.childFocused,
    hideFocus: paint.hideFocus, nativeOutline: paint.nativeOutline };
}

function detailLabel(env: Env): string {
  const title = env.detail?.title[0];
  return title ? episodeSpoilerCard(title, env.episodeSpoilers).name : '';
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

function useBoxLayout(node: Extract<RNode, { kind: 'box' }>, rows: Css, host: SkinHost, ctx: Ctx, headerTop?: number, hero?: boolean) {
  const parentText = useContext(Inherited);
  const { own, inherited } = split(rows);
  const text = selectViewport(host, 'inherited', v => inheritFrom(parentText, inherited, v, node.role === 'navigation'));
  const parentDirection = useContext(Direction);
  const pageBottom = usePageTopForRows(own, host);
  const tvHome = host.env.isTV && host.env.route === 'home' && node !== host.doc.routes.home && !ctx.row && !ctx.card;
  const heroFrame = tvHome && own.position !== 'absolute' && (own.height !== undefined || own['min-height'] !== undefined)
    && (hero || hasHomeHero(node) || (!!ctx.hero && usesHeroViewport(own)));
  const measuredHeader = heroFrame ? use(PageHeaderBottom) : undefined;
  const liveMonitor = tvHome && !!own['aspect-ratio'] && homeLiveMonitor(node);
  const lead = heroFrame || liveMonitor ? use(HomeLeadLayout) : undefined;
  // The lead already carries the page's header clearance.
  const heroPageTop = heroFrame && lead?.height && pageBottom !== undefined
    ? Math.max(0, pageBottom - lead.height) : pageBottom;
  // A shelf card's fluid size grows with its text and changes how many cards fit.
  const translate = boxTranslation(own, text.fontSize, stableRadiusFor(node), !!ctx.row && !!ctx.card);
  const translated = selectViewport(host, 'box-style', headerTop !== undefined
    ? v => translate({ ...v, insets: { ...v.insets, top: headerTop } })
    : heroPageTop === undefined ? translate : v => translate(pageViewport(v, heroPageTop)));
  const fx = translated.fx;
  let style = shrinkFor(translated.style, own, parentDirection) as typeof translated.style;
  if (ctx.screen) style = screenContentSize(style, own, parentDirection);
  const route = host.env.route;
  const reuseBacking = node === host.doc.shell && liteRender()
    && (route === 'home' || route === 'live' || route === 'library');
  const backing = reuseBacking ? use(ShellBacking) : undefined;
  if (backing && !fx.backdropBlur && !fx.mask && !fx.radialMask && sameOpaqueFill(style.backgroundColor, backing)) {
    style = { ...style, backgroundColor: undefined };
  }
  if (headerTop !== undefined) {
    const padding = style.paddingTop ?? style.paddingVertical ?? style.padding;
    const clearance = headerTopClearance(headerTop, style.top, padding);
    if (clearance > 0) {
      style = { ...style, paddingTop: (typeof padding === 'number' ? padding : 0) + clearance,
        ...(typeof style.height === 'number' ? { height: style.height + clearance } : {}) };
    }
  }
  if ((node.profileMenu || node.escape?.length || node.role === 'dialog' || node.role === 'menu') && typeof style.backgroundColor === 'string') {
    const backgroundColor = blurSurfaceBackground(style.backgroundColor, supportsBackdropBlur());
    if (backgroundColor !== style.backgroundColor) style = { ...style, backgroundColor };
  }
  style = usePreviewArtworkStyle(node, style);
  if (lead?.height) {
    if (heroFrame) {
      // An inner artwork frame only gives up the note itself. Its parent already
      // accounts for the shell clearance outside that frame.
      const nestedHeight = ctx.hero && !hero ? Math.max(0, lead.height - (measuredHeader ?? 0)) : lead.height;
      style = fitHomeHero(style, rows, nestedHeight, lead.viewportHeight) as typeof style;
      // A literal top inset can reserve the same clearance as the header token.
      if (!ctx.hero && pageBottom === undefined && typeof measuredHeader === 'number' && typeof style.paddingTop === 'number') {
        style = { ...style, paddingTop: Math.max(0, style.paddingTop - Math.min(measuredHeader, lead.height)) };
      }
    }
    if (liveMonitor) {
      // The live monitor's station heading and controls sit outside the picture.
      const chrome = 144 * documentScale(host.viewport);
      const picture = Math.max(0, lead.viewportHeight - lead.height - chrome);
      const limit = typeof style.maxHeight === 'number' ? Math.min(style.maxHeight, picture) : picture;
      style = { ...style, maxHeight: limit };
    }
  }
  let posterRadius: number | undefined;
  if (node.cardFrame && ctx.row && host.env.route === 'home' && host.env.lite) {
    posterRadius = posterBitmapRadius(style);
    // Keep the skin's corners for clipping and focus, but let the page show through the artwork.
    if (ctx.card?.poster || ctx.card?.backdrop) style = { ...style, backgroundColor: undefined };
  }
  return { own, text, fx, style, parentDirection, posterRadius };
}

// A still paint group already includes its descendants in the same texture.
const StillPaintLayer = createContext(false);

function useBoxPointer(node: Extract<RNode, { kind: 'box' }>, style: ViewStyle) {
  const inherited = useContext(PointerInheritance);
  const own = style.pointerEvents;
  const paintRoot = isStillPaint(node, inherited) && !use(StillPaintLayer);
  const cachePaint = paintRoot && style.opacity !== 0 && use(ScreenActive);
  // Keep native focus regions and their ancestors interactive for directional navigation.
  const preserveTvFocus = isTvFocus() && (own === 'none' || own === 'box-none' || inherited === 'none')
    && (node.role === 'navigation' || !!node.escape?.length || focusableWithin(node));
  const policy = boxPointerPolicy(own, inherited, web, preserveTvFocus, node);
  const limit = systemTvFocus() && own === 'none' && !preserveTvFocus
    ? use(ShellHeader)?.decorationLimits.get(node) : undefined;
  if (limit === undefined || typeof style.zIndex !== 'number' || style.zIndex <= limit) return { ...policy, paintRoot, cachePaint };
  return { ...policy, paintRoot, cachePaint, style: { ...policy.style, zIndex: limit } };
}

const colorAlpha = (color: string) => {
  const value = processColor(color);
  return typeof value === 'number' ? (value >>> 24) / 255 : 0;
};

/** The layout of the widening card this box is part of. */
const useTrailerLayout = (node: RNode) => onTrailerCard(node) ? use(CardPreviewLayout) : null;

/** Whether this box is part of a card that is wide now, so it keeps the card's place in the row. */
function useSeated(node: RNode): boolean {
  const layout = useTrailerLayout(node);
  return !!layout?.expanded && layout.path.includes(node);
}

function usePreviewArtworkStyle<T extends ViewStyle>(node: RNode, style: T): T {
  const layout = useTrailerLayout(node);
  return layout?.artwork === node ? { ...style, height: layout.artworkHeight, aspectRatio: undefined } : style;
}

/** A route that has no letter handle: nothing to subscribe to. */
const noListen = () => () => {};
const isOff = () => false;

/** Box's drawing of a box that only draws: its style in its group's and state's look, its text
 * inheritance, pointer policy and accessibility, and its children, without the press, focus,
 * scroll, hero, motion and menu machinery (and their hooks and effects) Box keeps for the rest. */
export function PlainBox({ node, ctx, parentArtwork: artwork, renderNode: SkinNode }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx; parentArtwork?: ArtworkAvailability; renderNode: RenderNode }) {
  const host = useHost();
  const { env } = host;
  const measuring = useContext(Measuring);
  const readingStop = useContext(ReadingStop);
  const unfocusable = useContext(Unfocusable);
  const paintsGroupFocus = supportsGroupFocusPaint(node);
  const posterOutline = node.cardFrame && ctx.card && paintsGroupFocus ? use(HomePosterOutline) : null;
  const posterGroup = posterOutline ? use(HomePosterGroup) : null;
  const posterRow = posterGroup ? use(RowScroll) : null;
  const focusPaint = paintsGroupFocus && !posterGroup ? use(GroupFocusPaint) : null;
  // The native worklet owns visual focus. Subscribe to React focus only when it changes layout or text.
  const group = useGroupLook(focusPaint || posterGroup ? undefined : node);
  const parentGroup = focusPaint ? { hover: focusPaint.hover, focus: false } : group;
  const band = useContext(Band);
  const labelContent = useContext(PressLabelContent);
  const reflowTitle = useContext(ReflowTitleActions);
  // A reading stop draws a stop button, and the measuring copy its layout-only rows: Box's (both
  // fixed by where the box sits, so the box never moves between the two).
  if (measuring || (readingStop && !unfocusable) || tvGuide(node, env, band, ctx)) {
    return <Box renderNode={SkinNode} node={node} ctx={ctx} parentArtwork={artwork} />;
  }
  const disabled = node.disabled ? holds(node.disabled, ctx, env) : false;
  const seated = useSeated(node);
  const groupRows = rowsFor(node, ctx, env, IDLE, parentGroup, disabled);
  const rows = seated ? seatExpandedCard(groupRows) : groupRows;
  if ((rows['background-color'] || rows['background-image']) && use(InHeader)) clearFilledLabel(rows, colorAlpha);
  wrapActionRow(node, rows, reflowTitle, ctx, env);
  if (labelContent === 'resume') fitHeroResumePart(node, rows);
  if (labelContent === 'title-action') fitTitleActionContent(rows);
  const { text, fx, style, posterRadius } = useBoxLayout(node, rows, host, ctx);
  const pageOnly = !!use(ShellPageOnly);
  const pointer = useBoxPointer(node, style);
  if (fx.hidden && !pageOnly) return null;
  // An absolute decoration with no content or hit target can wait until its paint becomes visible.
  if (liteRender() && !focusPaint && style.opacity === 0 && style.position === 'absolute'
    && pointer.style.pointerEvents === 'none' && !node.children.length && !node.testId && !node.id && !node.a11y && !node.role) return null;
  const paint = focusPaint ? paintedGroup(node, ctx, env, host.viewport, text.fontSize, IDLE, disabled, focusPaint, seated) : null;
  const Frame = frameFor(node) as typeof AView;
  const direction = String(style.flexDirection ?? 'column').startsWith('row') ? 'row' : 'column';
  // A lite tile wrapper only needs the final frame of its entrance motion.
  const settled = node.motion ? animation(node.motion, host.doc.keyframes, env.still, ctx.index) : undefined;
  const frame = { style: pageOnly ? shellPageFill : { ...style, ...pointer.style, ...settled }, ...a11yProps(node, ctx, env),
    ...(pointer.cachePaint ? { renderToHardwareTextureAndroid: true } : {}),
    ...(web && node.profileMenu ? { dataSet: { velaDirectionScope: '' } } : {}) };
  let children: ReactNode = <>
    {!pageOnly && paintBackground(style.backgroundImage, style)}
    {node.children.map((child, i) => <SkinNode key={i} node={child} ctx={ctx} artwork={artwork} />)}
  </>;
  if (node.profileMenu) children = <ProfileMenuTextLayout>{children}</ProfileMenuTextLayout>;
  let element: ReactNode;
  if (posterOutline && posterGroup) {
    const { own } = split(rowsFor(node, ctx, env, IDLE, { hover: false, focus: true }, disabled));
    const focused = translatedBox(own, host.viewport, text.fontSize, stableRadiusFor(node)).style;
    element = <LitePosterSurface {...frame} outline={posterOutline} group={posterGroup} row={posterRow}
      style={{ ...frame.style, outlineWidth: 0, boxShadow: undefined }}
      paint={{ outlineColor: focused.outlineColor ?? uiOf(host.doc).ink, outlineStyle: focused.outlineStyle ?? 'solid',
        outlineWidth: focused.outlineWidth || 2, outlineOffset: focused.outlineOffset ?? 0 }}>{children}</LitePosterSurface>;
  } else {
    element = paint
      ? <FocusPaintFrame {...frame} paint={paint}>{children}</FocusPaintFrame>
      : <Frame {...frame}>{children}</Frame>;
  }
  element = <Direction.Provider value={direction}>{element}</Direction.Provider>;
  if (posterRadius !== undefined) element = <PosterRadius.Provider value={posterRadius}>{element}</PosterRadius.Provider>;
  // Inside a band the box is no band of its own (Box's Band provider).
  if (band) element = <Band.Provider value={false}>{element}</Band.Provider>;
  if (pointer.paintRoot) element = <StillPaintLayer.Provider value={true}>{element}</StillPaintLayer.Provider>;
  return (
    <Inherited.Provider value={text}>
      <PointerInheritance.Provider value={pointer.content}>{element}</PointerInheritance.Provider>
    </Inherited.Provider>
  );
}

interface CardExpansion {
  artwork: RNode;
  path: readonly RNode[];
  artHeightPerWidth: number;
  aspect: number;
  frame: React.RefObject<HostInstance | null>;
  expand(aspect: number): void;
}

export function PreviewCardBox({ node, ctx, parentArtwork, renderNode }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx; parentArtwork?: ArtworkAvailability; renderNode: RenderNode }) {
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
  const card = trailerCard(node);
  if (card) {
    const [width, height] = (rowCardAspect(ctx.card?.cardShape) ?? rowCardAspect(ctx.row?.card))?.split('/').map(Number) ?? [];
    const artHeightPerWidth = width && height ? height / width : card.artHeightPerWidth;
    return <Box renderNode={renderNode} node={node} ctx={ctx} parentArtwork={parentArtwork}
      cardExpansion={{ artwork: card.artwork, path: card.path, artHeightPerWidth, aspect, frame, expand }} />;
  }
  return <Box renderNode={renderNode} node={node} ctx={ctx} parentArtwork={parentArtwork} />;
}

const FocusWithin = createContext<ReturnType<typeof focusWithinTracker> | undefined>(undefined);

/** What a box that is neither the page nor the hero has to report: nothing. */
const skip = () => {};

function FixedHeaderLayout({ height, report }: {
  height: number; report(y: number, height: number, overlapsHome: boolean, overlay: boolean): void;
}) {
  useLayoutEffect(() => { report(0, height, true, false); }, [height, report]);
  return null;
}

export function Box({ node, ctx, route, hero, measure, cardExpansion, parentArtwork: artwork, renderNode: SkinNode }: { node: Extract<RNode, { kind: 'box' }>; ctx: Ctx; route?: boolean; hero?: boolean; measure?: FitMeasure; cardExpansion?: CardExpansion; parentArtwork?: ArtworkAvailability; renderNode: RenderNode }) {
  const host = useHost();
  const measuring = useContext(Measuring);
  const reportNav = useContext(NavFit);
  const labelContent = useContext(PressLabelContent);
  const reflowTitle = useContext(ReflowTitleActions);
  const largeMenuText = useContext(LargeProfileMenuText);
  const lead = useContext(RouteLead);
  const { env } = host;
  const reflowAction = reflowTitle && titleAction(node, ctx, env);
  const titleControl = node.testId === 'detail-close' || node.testId === 'detail-back' ? node.testId : undefined;
  const titleChrome = env.route === 'title' && titleControl ? use(TitleChromeLayout) : undefined;
  const [cardMenu, setCardMenu] = useState<{ anchor: CardMenuAnchor; mode: CardMenuOpenMode } | null>(null);
  const { swipe, inHero, ownTVHero, tvHero, buttonCarry } = useBoxHero(host, hero);
  const inHeader = useContext(InHeader);
  const parentGroup = useGroupLook(node);
  const [ui, setUi] = useState<Interaction>({ hover: false, focus: false, active: false });
  // Both sides of the header-to-hero handoff use ordinary focus and blur events.
  const reportsFocusPaint = !!(host.nativeFocusPaint && node.group && node.press && !inHeader && !inHero);
  const ownFocusPaint = useMemo(() => reportsFocusPaint ? focusPaintSignal() : null, [reportsFocusPaint]);
  const parentWithin = useContext(FocusWithin);
  const reportParentGroup = useContext(GroupReporter);
  const [groupUi, setGroupUi] = useState({ hover: false, focus: false });
  const within = useMemo(() => node.focusWithin
    ? focusWithinTracker(focus => setUi(old => old.focus === focus ? old : { ...old, focus }), parentWithin)
    : undefined, [node.focusWithin, parentWithin]);
  const groupStoreRef = useRef<ReturnType<typeof groupLookStore>>(null);
  const groupStore = node.group ? (groupStoreRef.current ??= groupLookStore()) : null;
  const nativeFocused = useRef(false);
  const scrollRef = useRef<Scroller>(null);
  const parentImpressionClip = useContext(ImpressionClips);
  const impressionClip = useMemo(() => ({
    node: () => scrollRef.current?.getNativeScrollRef?.(),
    parent: parentImpressionClip,
  }), [parentImpressionClip]);
  const revealPreview = cardExpansion && !web ? use(RevealPreview) : null;
  const rowScrollRef = useRef<ScrollListeners | null>(null);
  const rowScrolls = rowScrollRef.current ?? (rowScrollRef.current = scrollListeners());
  const pagerWidth = node.pager ? selectViewport(host, 'pager-width', viewportWidth) : 0;
  const pagerMetrics = useRef({ x: 0, width: pagerWidth, contentWidth: 0 });
  const buttonRef = useRef<Focusable | null>(null);
  const suppressPress = useRef(false);
  const guideRef = useRef<Focusable | null>(null);
  const heroGuide = useRef<ComponentRef<typeof TVFocusGuideView> & Focusable>(null);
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
  const pageFocus = ctx.screen ? use(PageFocusContext) : null;
  const focusGroup = pageFocus ? use(PageFocusGroupContext) : undefined;
  const episodeNav = useContext(EpisodeNavigation);
  const parentReveal = useContext(RevealContext);
  const gridCell = useContext(GridCell);
  const searchLane = env.route === 'search' ? searchResultLane(node.press?.action, ctx) : undefined;
  const firstSearchRow = searchLane ? use(SearchResultFirstRow) : false;
  const searchUp = useSearchResultUp(firstSearchRow ? searchLane : undefined);
  const searchNavigation = firstSearchRow ? use(SearchResultNavigation) : null;
  const offsetY = useRef(0);
  const canFocusHome = !!node.press && env.route === 'home' && (inHeader || inHero || !!ctx.row);
  const header = route || hero || node.role === 'navigation' || canFocusHome ? use(ShellHeader) : null;
  const mainHeader = header?.headers.includes(node) === true;
  // The page's own box and the hero set up its scroll, reveal and header work. A box is one of the two or
  // not for its whole life, so the hundreds of others skip these hooks and what they would hold.
  const pageBox = !!route || !!hero;
  const homeHeader = header && (route || hero) && env.route === 'home' ? header : null;
  const homeLayout = homeHeader ? use(RouteLayout) : null;
  const libraryLayout = route && env.route === 'library' ? use(RouteLayout) : null;
  // Subscribed here, in the route's own Box, so a grip showing or fading re-renders only this Box.
  const handleOn = route
    ? useSyncExternalStore(libraryLayout?.handleMounted.listen ?? noListen, libraryLayout?.handleMounted.get ?? isOff) : false;
  const homeActive = homeLayout ? use(ScreenActive) : false;
  const heroLayoutKey = hero ? useRef({}) : null;
  const lastHeroEnd = hero ? useRef<number>(undefined) : null;
  const homeNativeFocusRoute = !!homeLayout && !!route && host.nativeFocusPaint;
  if (route) useEffect(() => {
    if (!homeNativeFocusRoute || !homeActive) return;
    return () => {
      homeHeader?.paint.railChanged(false);
      host.setFlag(HERO_RAIL_FOCUSED, false);
    };
  }, [homeNativeFocusRoute, homeActive, host.setFlag, homeHeader?.paint]);
  const setHeroBehind = homeHeader?.paint.setHeroBehind;
  const headerBottom = homeHeader?.bottom ?? 0;
  const updateHeroBehind = !pageBox ? skip : useCallback(() => {
    if (!homeActive || !homeLayout || !route) return;
    const heroEnd = Math.max(0, ...homeLayout.heroEnds.values());
    setHeroBehind?.(heroBehindHeader(heroEnd, offsetY.current, headerBottom));
  }, [homeActive, homeLayout, route, setHeroBehind, headerBottom]);
  if (route) useLayoutEffect(() => {
    if (!homeLayout) return;
    updateHeroBehind();
    return homeLayout.onScroll(updateHeroBehind);
  }, [homeLayout, updateHeroBehind]);
  if (heroLayoutKey && lastHeroEnd) useLayoutEffect(() => {
    if (!homeLayout) return;
    const key = heroLayoutKey.current;
    if (lastHeroEnd.current !== undefined) {
      homeLayout.heroEnds.set(key, lastHeroEnd.current);
      homeLayout.scrolled();
    }
    return () => {
      homeLayout.heroEnds.delete(key);
      homeLayout.scrolled();
    };
  }, [homeLayout]);
  // A route scrolled off its top sets flag keep-page-scrolled (kept through flag resets), so a
  // shell can back its bar once the page moves under it (cleared as the route leaves).
  const routeActive = route ? use(ScreenActive) : false;
  const noteScrolled = route ? useObservedFlag(host.setFlag, 'keep-page-scrolled', routeActive) : skip;
  const opened = useRef(-Infinity);
  const openingMoved = useRef(false);
  const guidedTV = guidedTvFocus();
  const systemTV = systemTvFocus();
  const revealing = isRevealing();
  const revealHeight = route && revealing ? selectViewport(host, 'reveal-height', viewportHeight) : undefined;
  const homeRoute = !!route && env.route === 'home';
  const tvHomeLead = homeRoute && env.isTV ? use(HomeLeadLayout) : undefined;
  const parentPosterOutline = useContext(HomePosterOutline);
  const usePosterOutline = homeRoute && liteRender() && env.tv;
  const posterOutline = !route ? null : useMemo(() => usePosterOutline
    ? homePosterOutline(() => (scrollRef.current?.getInnerViewRef?.() as HostInstance | null) ?? null)
    : null, [usePosterOutline]);
  if (route) useLayoutEffect(() => () => posterOutline?.dispose(), [posterOutline]);
  const routeReveal = !route ? null : useMemo(() => revealHeight === undefined ? null
    : revealer(scrollRef, offsetY, revealHeight, homeRoute ? () => noteHomeShelfScroll(scrollRef) : undefined), [revealHeight, homeRoute]);
  const parentHomeFocus = useContext(HomeScrollFocus);
  const shelf = useContext(HomeShelf);
  const homePage = guidedTV && homeRoute;
  const homeRows = homePage ? env.home?.rows : undefined;
  const routeHomeFocus = !route ? null : useMemo(() => homePage ? homeFocus(scrollRef, offsetY) : null, [homePage]);
  if (route) useLayoutEffect(() => {
    if (!routeHomeFocus || !homeRows) return;
    return routeHomeFocus.restore(homeRows.map(row => ({ key: drawnAs(row), cards: row.items.map(card => card.id) })));
  }, [routeHomeFocus, homeRows]);
  const disabled = node.disabled ? holds(node.disabled, ctx, env) : false;
  const menuCard = ctx.card
    ?? (ctx.ch ? channelCard(ctx.ch) : undefined)
    ?? (ctx.person ? contextCard(ctx.person.id || ctx.person.name, 'person', ctx.person.name, ctx.person.portrait) : undefined)
    ?? (ctx.extra ? contextCard(ctx.extra.id, 'extra', ctx.extra.name) : undefined);
  const cardArg = node.press ? fill(node.press.arg, ctx, env) : '';
  const heroControl = isHeroControl(node.press?.action, cardArg);
  const heroAction = !!ctx.hero && !!node.press && !heroControl;
  // The hero is Home's first section. Some skins render its carousel controls alongside it.
  const pageTop = env.route === 'home' && (hero || heroControl);
  const reveal = useMemo<Reveal | null>(() => pageTop && parentReveal
    ? (target, mode, animated = mode !== true, measuredTop) => parentReveal(target, 'page-top', animated, measuredTop)
    : parentReveal, [pageTop, parentReveal]);
  const cardHref = node.press ? host.href?.(node.press.action, cardArg) : undefined;
  const cardPrimary = menuCard && node.press && (node.press.action === 'play' || node.press.action === 'playExtra' || node.press.action === 'person' || node.press.action === 'openHit' || cardArg.split('|')[0] === menuCard.id)
    ? { action: node.press.action, arg: cardArg }
    : null;
  const libraryCard = useLibraryCard(!!cardPrimary);
  const library = ctx.dest && env.canManageLibraries && ctx.dest.kind !== 'screen' && ctx.dest.kind !== 'calendar' && ctx.dest.kind !== 'watchlist'
    && ((node.press?.action === 'library' && cardArg === ctx.dest.id)
      || (node.press?.action === 'live' && ctx.dest.kind === 'live')) ? ctx.dest : undefined;
  const hasContextMenu = !disabled && (!!cardPrimary || !!library);
  const searchCard = ctx.card && (ctx.searchResult || ctx.searchSource || ctx.searchTitle)
    && (node.press?.action === 'openSearchResult' || cardPrimary?.action === 'select');
  const searchLayout = useSearchCardLayout(searchTimingEnabled && searchCard && ctx.index === 0 ? env.search : undefined, ctx.card?.id);
  const openAnchoredMenu = useCallback((mode: CardMenuOpenMode) => {
    if (!hasContextMenu) return;
    if (mode !== 'keyboard') {
      suppressPress.current = true;
      setTimeout(() => { suppressPress.current = false; }, 500);
    }
    const target = buttonRef.current as (Focusable & { measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void }) | null;
    target?.measureInWindow?.((x, y, width, height) => setCardMenu({ mode, anchor: { kind: 'card', rect: { left: x, top: y, right: x + width, bottom: y + height } } }));
  }, [hasContextMenu]);
  const openPointerMenu = useCallback((e: { preventDefault(): void; stopPropagation(): void; clientX?: number; clientY?: number; nativeEvent?: { clientX?: number; clientY?: number; pageX?: number; pageY?: number } }) => {
    if (!hasContextMenu) return;
    e.preventDefault(); e.stopPropagation();
    const x = e.clientX ?? e.nativeEvent?.clientX ?? e.nativeEvent?.pageX ?? 0;
    const y = e.clientY ?? e.nativeEvent?.clientY ?? e.nativeEvent?.pageY ?? 0;
    setCardMenu({ mode: 'pointer', anchor: { kind: 'point', point: { x, y } } });
  }, [hasContextMenu]);
  const tvMenuOpen = Platform.isTV && cardMenu !== null && hasContextMenu;
  // The TV modal can take focus in a separate window without blurring the opener.
  const cardUi = tvMenuOpen ? { hover: false, focus: false, active: false } : ui;
  const setKeyOwner = useTVKeyOwner(hasContextMenu && !tvMenuOpen, event => {
    if (!hasContextMenu) return;
    // Android TV's Menu key opens the card's menu; tvOS's Menu is Back (it reaches here while anything
    // holds Back, a section's root included), so there only a long select does.
    if (event.eventType === 'longSelect' || (event.eventType === 'menu' && !systemTV)) openAnchoredMenu('tv');
  });
  // Cards with an artwork-owned ring and no independent button look already paint focus natively.
  const paintsOwnFocus = node.base.style.outline === 'none' && !node.controlStates
    && !node.base.focus && !node.base.hover && node.states.every(({ layer }) => !layer.focus && !layer.hover);
  const sharedPosterFocus = !!(parentPosterOutline && groupStore && ctx.card && ctx.row && canFocusHome && paintsOwnFocus);
  const nativeCardFocus = sharedPosterFocus || !!(ownFocusPaint && ctx.card && ctx.row && canFocusHome && liteRender() && paintsOwnFocus);
  const outlineHost = nativeCardFocus && !sharedPosterFocus ? nativeFocusOutline() : undefined;
  const cardRows = rowsFor(node, ctx, env, cardUi, parentGroup, disabled);
  const rows = cardExpansion?.aspect || useSeated(node) ? seatExpandedCard(cardRows) : cardRows;
  const actionLabel = heroAction || (!!node.press && labelledActions.has(node.press.action));
  const resume = heroAction && node.press?.action === 'play' && !!ctx.heroAct?.actionDetail && hasHeroResumeDetail(node);
  if (actionLabel) rows['max-width'] ??= '100%';
  wrapActionRow(node, rows, reflowTitle, ctx, env);
  if (resume) growHeroResume(rows);
  if (labelContent === 'resume') fitHeroResumePart(node, rows);
  if (labelContent === 'title-action') fitTitleActionContent(rows);
  const versions = node.press?.action === 'openVersions';
  const singleLineAction = env.route === 'title' && titleActionWrap(env.small, reflowTitle) === 'nowrap'
    && titleAction(node, ctx, env);
  if (singleLineAction) fitTitleActionContent(rows);
  if (versions && rows['flex-direction'] === 'row') {
    rows['flex-wrap'] = singleLineAction ? 'nowrap' : 'wrap';
    rows['align-content'] ??= 'center';
  }
  // A fitted overflow menu opens out of the header's hit-test bounds. Keep its authored gap
  // below the trigger and give it a viewport-sized overlay rather than the tab row's box.
  const overflowNavMenu = node.role === 'navigation' && node.escape?.includes('more');
  const anchoredNavMenu = inHeader && overflowNavMenu && !!rows.top?.includes('100%');
  if (anchoredNavMenu) rows.top = rows.top!.replace('100%', '0px');
  const sharesHero = mainHeader && headerSharesHero(node, { position: rows.position, zIndex: rows['z-index'] });
  const headerPaint = sharesHero && header.hero ? header.paint : null;
  const headerMode = useSyncExternalStore(headerPaint?.subscribe ?? subscribeNothing, headerPaint?.snapshot ?? skinHeaderMode, skinHeaderMode);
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
    // A focus fill needs a concrete idle color so the transition clears it on blur.
    rows['background-color'] ??= 'transparent';
    headerTarget(rows, !!env.isTV);
  }
  if (inHeader) clearFilledLabel(rows, colorAlpha);
  const headerTop = mainHeader ? selectViewport(host, 'header-top', viewportHeaderTop) : undefined;
  const { own, text, fx, style: baseStyle, parentDirection, posterRadius } = useBoxLayout(node, rows, host, ctx, headerTop, hero);
  let style = resume ? { ...baseStyle, ...heroResumePadding(baseStyle as ViewStyle) } : baseStyle;
  if (reflowAction) style = reflowTitleActionStyle(style as ViewStyle);
  // An in-flow, fixed-height bar already has its final height in the resolved style.
  // Publish the overlap in this commit so the opening lead does not wait for a native layout event.
  const fixedHeaderHeight = env.isTV && env.route === 'home' && mainHeader && sharesHero && style.position === 'relative'
    && style.flexShrink === 0 && typeof style.height === 'number' && style.minHeight === undefined
    && style.maxHeight === undefined ? style.height : undefined;
  if (largeMenuText && node.press) {
    style = { ...style, minHeight: Math.max(Number(style.height) || 0, Number(style.minHeight) || 0), height: undefined,
      paddingLeft: Math.max(8, Number(style.paddingLeft) || 0), paddingRight: Math.max(8, Number(style.paddingRight) || 0),
      paddingTop: Math.max(6, Number(style.paddingTop) || 0), paddingBottom: Math.max(6, Number(style.paddingBottom) || 0) };
  }
  const availableWidth = cardExpansion ? selectViewport(host, 'preview-width', viewportWidth) : 0;
  const cardWidth = cardExpansion && typeof style.width === 'number' ? style.width : 0;
  const artworkHeight = cardExpansion ? cardWidth * cardExpansion.artHeightPerWidth : 0;
  const target = cardExpansion ? Math.max(cardWidth, Math.min(availableWidth, artworkHeight * cardExpansion.aspect)) : 0;
  const previewLayout = cardExpansion && cardWidth
    ? { artwork: cardExpansion.artwork, path: cardExpansion.path, artworkHeight, width: target, maxWidth: availableWidth,
      expanded: cardExpansion.aspect > 0, expand: cardExpansion.expand } : null;
  if (!liteRender() && previewLayout) {
    style = { ...style, width: target,
      transitionProperty: ['width'], transitionDuration: [env.still ? 0 : CARD_RESIZE_MS],
      transitionTimingFunction: ['ease-in-out'] };
  }
  const pointer = useBoxPointer(node, style);
  const instant = useContext(InstantContent);
  const leaving = useContext(Leaving) && !!node.escape?.length;
  // Only a node with endless motion reads the screen's activity (use() may be conditional): a
  // finite motion runs whatever the screen (keyframes.ts runs), so a section coming or going
  // redraws those few nodes, not every card that arrived with a motion.
  const opening = node.motion ? animation(node.motion, host.doc.keyframes, env.still, ctx.index, node.stagger, instant, readsActivity(node) ? use(ScreenActive) : true) : undefined;
  const change = useChangeMotion(node, env.still);
  const motion = leaving && !liteRender() ? MENU_LEAVE : change ? { ...opening, ...change } : opening;
  const rowId = ctx.row?.id ?? '';

  const report = useCallback((kind: 'hover' | 'focus', on: boolean) => {
    setGroupUi(g => (g[kind] === on ? g : { ...g, [kind]: on }));
  }, []);
  useLayoutEffect(() => {
    if (parentWithin && !within && ui.focus) return parentWithin();
  }, [parentWithin, within, ui.focus]);
  const childFocused = groupUi.focus && !ui.focus;
  useLayoutEffect(() => {
    groupStore?.publish(!tvMenuOpen && groupUi.hover,
      !tvMenuOpen && (groupUi.focus || (nativeCardFocus && nativeFocused.current)));
  }, [groupStore, groupUi, tvMenuOpen, nativeCardFocus]);
  const groupPaint = useMemo(() => ownFocusPaint ? {
    focus: ownFocusPaint, hover: groupUi.hover && !tvMenuOpen, childFocused, hideFocus: tvMenuOpen,
    nativeOutline: outlineHost && groupStore ? { Outline: outlineHost.Outline, group: groupStore } : undefined,
  } : null, [ownFocusPaint, groupUi.hover, childFocused, tvMenuOpen, outlineHost, groupStore]);
  const reportGroup = node.group ? report : reportParentGroup;
  const set = (kind: keyof Interaction, on: boolean) => {
    if (kind === 'focus') setKeyOwner(on);
    if (kind === 'focus' && nativeCardFocus) {
      nativeFocused.current = on;
      groupStore?.publish(!tvMenuOpen && groupUi.hover, !tvMenuOpen && (on || groupUi.focus));
    } else {
      setUi(u => (u[kind] === on ? u : { ...u, [kind]: on }));
      if (kind !== 'active') reportGroup?.(kind, on);
    }
    if (on && node.press && node.press.action !== 'select') host.prefetch?.(node.press.action, cardArg);
  };

  // Detail routes start at their artwork, even though native focus engines try to pull Play or
  // Resume toward the centre. Both the route and a skin's nested title scroller receive the reset.
  // A route can clip its own frame and delegate scrolling to an inner region.
  const modalRoot = route && detailRoute(host, node);
  const clipsModal = modalRoot && (own['overflow-y'] === 'hidden' || own['overflow-y'] === 'clip');
  const homeSides = (route || hero || mainHeader) && env.route === 'home' && use(FullWidthSection)
    ? selectViewport(host, 'home-sides', viewport => viewport.sides) : undefined;
  // A plugin detail page has its own scroll outlet. An outer route scroller would carry its Back
  // header offscreen when native focus reveals the game's first action.
  const pluginFrame = !!route && env.route === 'screen' && node === host.doc.pluginPage;
  const routeScroll = !!route && !clipsModal && !pluginFrame;
  const collectionPage = env.route === 'home' || env.route === 'library' || env.route === 'title' || env.route === 'search';
  const wideBrowse = web && !env.small && !env.landscapePhone;
  const scrollHint = wideBrowse && collectionPage
    && (routeScroll || !pluginFrame && !!fx.scrollY && !fx.scrollX);
  useLayoutEffect(() => {
    if (!scrollHint) return;
    const element = scrollRef.current?.getNativeScrollRef?.();
    if (!(element instanceof HTMLElement) || getComputedStyle(element).willChange !== 'auto') return;
    // Keep native wheel easing and let the browser prepare this viewport for scrolling.
    const previous = element.style.willChange;
    element.style.willChange = 'scroll-position';
    return () => {
      if (element.style.willChange === 'scroll-position') element.style.willChange = previous;
    };
  }, [scrollHint]);
  const openingAtTop = opensAtTop(env.route) && (routeScroll || (!!fx.scrollY && !fx.scrollX));
  const openedEntry = useRef<string>(undefined);
  const pinAtTop = () => pinOpeningScroll(opened.current, Date.now(),
    openingMoved.current || viewerMovedSince(opened.current));
  const resetTop = () => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    if (web && scrollRef.current) (scrollRef.current as unknown as HTMLElement).scrollTop = 0;
  };
  useLayoutEffect(() => {
    if (!openingAtTop || env.load !== 'ready' || openedEntry.current === env.entry) return;
    // Activity reconnects layout effects when playback closes. The retained scroller
    // already opened at the top and now belongs at the viewer's scroll position.
    openedEntry.current = env.entry;
    opened.current = Date.now();
    openingMoved.current = false;
    const top = () => { if (pinAtTop()) resetTop(); };
    resetTop();
    const frame = requestAnimationFrame(top);
    const settled = setTimeout(top, 760);
    const lateContent = setTimeout(top, 1200);
    return () => { cancelAnimationFrame(frame); clearTimeout(settled); clearTimeout(lateContent); };
  }, [openingAtTop, env.entry, env.load]);

  // A library starts its results at the top once the answer to a changed query settles (filters, sort,
  // search, view, or a link changed in place), so the heading and the first titles show together; and
  // on the change into its empty or failed state. Under the pinned toolbar the route's scroll view is
  // shorter than the screen, but natively the page keeps a full screen's height, so when a grid
  // scrolled far down shrinks its offset is pulled back only to that end: the pinned area's height
  // down, with the heading above the view and a single remaining card under the toolbar (431 pt on
  // the Apple TV simulator). A sort chosen again, which leaves the query as it was, starts them at the
  // top too. Focus moves, Back to the tab, further pages, a letter jump and a refresh
  // of the same query keep the offset (opening-scroll.ts libraryTop).
  const librarySettledNow = routeScroll && env.route === 'library' ? librarySettled(env) : NO_LIBRARY;
  const libraryWas = route ? useRef(librarySettledNow) : null;
  if (libraryWas) useLayoutEffect(() => {
    const { next, top } = libraryTop(libraryWas.current, librarySettledNow);
    libraryWas.current = next;
    if (!top) return;
    if (scrollRef.current) scrollRef.current.scrollTo({ y: 0, animated: false });
    else libraryLayout?.scrollToTop?.();
    if (web && scrollRef.current) (scrollRef.current as unknown as HTMLElement).scrollTop = 0;
    // A fresh object each render: its fields are what can change.
  }, [librarySettledNow.key, librarySettledNow.status, librarySettledNow.ask]);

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
    return () => { if (frame) cancelAnimationFrame(frame); if (pagers.get(rowId)?.view === view) pagers.delete(rowId); };
  }, [node.pager, fx.scrollX, rowId, pagerWidth]);

  const connectNativePager = useCallback((view: Scroller) => {
    if (!rowId) return () => {};
    pagers.set(rowId, { view, ...pagerMetrics.current });
    return () => { if (pagers.get(rowId)?.view === view) pagers.delete(rowId); };
  }, [rowId]);
  const nativePagerScroll = useCallback(({ offset: x, width, contentWidth }: { offset: number; width?: number; contentWidth?: number }) => {
    if (!rowId || !width || contentWidth === undefined) return;
    const metrics = { x, width, contentWidth };
    pagerMetrics.current = metrics;
    const pager = pagers.get(rowId);
    if (pager) Object.assign(pager, metrics);
    reportPager(rowId, pagerEnds(x, width, contentWidth));
  }, [rowId]);

  const homeOwner = host.nativeFocusPaint && node.press ? use(HomeFocusOwner) : null;
  // The section the header shows as open, or More when it holds that section: Up from a page's top controls leads back to it.
  const sectionTab = isTvFocus() && inHeader && !!node.a11y?.current && env.route !== 'home'
    && (node.press?.action === 'library' || node.press?.action === 'live' || node.press?.action === 'only' && node.press.arg === 'more')
    && holds(node.a11y.current, ctx, env);
  const homeNav = (sectionTab || isTvFocus() && env.route === 'home' && node.press?.action === 'home')
    && selectable(node) && (inHeader || !routeFocus) && !unfocusable && !disabled;
  const reportHomeNav = homeNav ? use(HomeHeaderControl) : null;
  const homeNavPriority = node.testId === 'nav-home' ? 2 : 1;
  useLayoutEffect(() => {
    if (!reportHomeNav || fx.hidden || !buttonRef.current) return;
    return reportHomeNav(buttonRef.current, homeNavPriority);
  }, [reportHomeNav, fx.hidden, homeNavPriority]);

  const pageOnly = !!use(ShellPageOnly);
  if (fx.hidden && !pageOnly) return null;

  // A focused control always shows it, but in its document's own focus look where it has one (a
  // card's lift, a button's fill): the shared ring is only for controls the document left without.
  // A stop the document marks (an About line) is a line of text: its ring goes around it.
  const showFocus = cardUi.focus && (!!node.press || stop);
  const around = !node.press && marked;
  // A group can opt out on its target when its child paints the focus indicator.
  const groupDrawsRing = node.group && node.base.style.outline === 'none';
  const insetRing = showFocus && !around && !groupDrawsRing && !supportsOutsetFocusShadow();
  const defaultFocus = showFocus && !focusLook(node)
    ? focusStyle(style.transform, env.still || (around && use(ClippedFocusShelf)), around) : undefined;
  const focusRing = insetRing && defaultFocus
    ? { opacity: defaultFocus.opacity, transform: defaultFocus.transform ?? style.transform }
    : defaultFocus;
  const vertical = !!route || (!!fx.scrollY && !fx.scrollX);
  const stops = Platform.isTV && vertical ? readingStops(node) : undefined;
  // On TV a library's sticky toolbar is drawn above the route's scroll view, not in it: focus in the
  // toolbar can then never scroll the titles (Android scrolled a stuck header's laid-out place into
  // view, the route's top, and the grid drew nothing there).
  const pinIndex = routeScroll && isTvFormFactor() ? node.children.findIndex(child => pinnedToolbar(child, ctx, env)) : -1;
  const nativeRail = !route && !!fx.scrollX && !fx.scrollY;
  const nativeVertical = routeScroll || !route && !!fx.scrollY && !fx.scrollX && (env.route === 'live' || env.route === 'title');
  const nativePlan = host.nativeCollections && (nativeVertical || nativeRail) && !measuring && !unfocusable
    ? planCollection(node, ctx, host, text, host.viewport.width, PixelRatio.getFontScale(), nativeVertical, nativeRail,
      (env.route !== 'home' || !routeScroll || use(HomeSecondaryContent))
        && (env.route !== 'title' || !use(SurfaceSlots)?.titlePanels))
    : undefined;
  if (route) useLayoutEffect(() => {
    if (!libraryLayout || nativePlan) return;
    const scrollTop = () => scrollRef.current?.scrollTo({ y: 0, animated: false });
    libraryLayout.scrollToTop ??= scrollTop;
    return () => { if (libraryLayout.scrollToTop === scrollTop) libraryLayout.scrollToTop = undefined; };
  }, [libraryLayout, !!nativePlan]);
  const pinned = node.children[pinIndex];
  const children = (tvHomeLead?.height === null ? [] : nativePlan?.header ?? node.children).map((child, i) => {
    if (child === pinned) return null;
    if (overHero && headerFill(child)) return null;
    if (mainHeader) return <InHeader.Provider key={i} value><SkinNode node={child} ctx={ctx} artwork={artwork} /></InHeader.Provider>;
    if (stops?.has(i)) return <ReadingStop.Provider key={i} value><SkinNode node={child} ctx={ctx} artwork={artwork} /></ReadingStop.Provider>;
    return <SkinNode key={i} node={child} ctx={ctx} artwork={artwork} />;
  });
  if (route && lead) children.unshift(<Fragment key="lead">{lead}</Fragment>);
  let content: ReactNode = children;
  if (fx.grid) {
    // A grid's cells are its drawn items: a repeat contributes one cell per item, as CSS grid
    // places each element a repeat draws.
    const repeat = node.children.length === 1 ? node.children[0] : undefined;
    if (web && typeof ResizeObserver !== 'undefined' && repeat?.kind === 'repeat' && repeat.over === 'library.items'
      && !repeat.when.length && (style.rowGap === undefined || typeof style.rowGap === 'number')) {
      const cards = env.library?.model?.items ?? [];
      // TV focus walks to Show more at the end of each page.
      const loadNext = wideBrowse && !isTvFormFactor() && env.route === 'library' && repeat.implicitLimit
        && env.library?.model?.more && env.library.viewLoad === 'ready';
      const item = (i: number) => {
        const context = { ...ctx, card: cards[i]!, index: i };
        return <SkinNode key={vocabularyKey(context, repeat.over)} node={repeat.item} ctx={context} />;
      };
      content = <WindowedGrid grid={fx.grid} rowGap={style.rowGap ?? 0}
        length={Math.min(cards.length, repeat.implicitLimit ? Infinity : repeat.limit)} getItem={item}
        loadNext={loadNext ? () => host.loadMore('library', '') : undefined} pageKey={cards[0]?.id}
        letters={env.route === 'library' && !!env.library?.letterStrip && !!use(LetterFacts).mode} />;
    } else {
      const cells = node.children.flatMap((child, i) => child.kind === 'repeat'
        ? items(child, ctx, env).filter(c => holds(child.when, c, env)).map(c => <SkinNode key={`${i}:${itemKey(child, c, env)}`} node={child.item} ctx={c} />)
        : holds(child.when, ctx, env) || heldChoiceControls(child, ctx, env) ? [<SkinNode key={i} node={child} ctx={ctx} />] : []);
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
      content = <GridTrack key={windowKey} grid={fx.grid} rowGap={style.rowGap} items={cells} search={search} intent={intent} letters={libraryItems && env.route === 'library' && !!env.library?.letterStrip && !!use(LetterFacts).mode}
        loadNext={pagedLibrary ? () => host.loadMore('library', '') : undefined} />;
    }
  }
  if (measuring) {
    // The measuring copy: layout only (no button, name, hover or motion). Its root draws each item,
    // a repeat's one by one, in a cell that reports the item's extent.
    const cell = (child: RNode, c: Ctx, id: string): ReactElement<FitCellProps> => (
      <FitCell key={id} id={id} fit={fitKey(child, drawnPress(child, c, env), c.dest?.id)} measure={measure!}>
        <SkinNode node={child} ctx={c} />
      </FitCell>
    );
    const cells = measure ? node.children.flatMap((child, i) => child.kind === 'repeat'
      ? items(child, ctx, env).filter(c => holds(child.when, c, env) && holds(child.item.when, c, env))
        .map(c => cell(child.item, c, `${i}:${itemKey(child, c, env)}`))
      : holds(child.when, ctx, env) ? [cell(child, ctx, String(i))] : []) : [];
    return (
      <Inherited.Provider value={text}>
        <Direction.Provider value={String(style.flexDirection ?? 'column').startsWith('row') ? 'row' : 'column'}>
          {measure ? <FitRow style={style} cells={cells} measure={measure} /> : <View style={style}>{children}</View>}
        </Direction.Provider>
      </Inherited.Provider>
    );
  }
  if (node.press) content = <PressLabelContent.Provider value={reflowAction ? 'title-action' : resume ? 'resume' : versions && !singleLineAction ? 'versions' : actionLabel ? 'action' : 'press'}>{content}</PressLabelContent.Provider>;
  if (node.profileMenu) content = <ProfileMenuTextLayout>{content}</ProfileMenuTextLayout>;
  if (hero) content = (
    <HeroInteraction.Provider value={ownTVHero ?? true}>
      {content}
      {ownTVHero && env.route === 'home' && focusableWithin(node) ? <HomeHeroUp group={ownTVHero} /> : null}
    </HeroInteraction.Provider>
  );
  const scrimTail = 32;
  const scrimBarHeight = header?.height || 80;
  const layers = (
    <>
      {drawScrim ? <LinearGradient pointerEvents="none" colors={[navColour(0.88), navColour(0.8), navColour(0)]}
        locations={[0, scrimBarHeight / (scrimBarHeight + scrimTail), 1]}
        style={{ position: 'absolute', top: 0, left: -(homeSides?.left ?? 0), right: -(homeSides?.right ?? 0), bottom: -scrimTail }} /> : null}
      {fx.backdropBlur ? <Backdrop blur={fx.backdropBlur} glass={style.backgroundColor !== undefined} /> : null}
      {fx.backgroundUrl ? <BackgroundImage src={fx.backgroundUrl} /> : null}
    </>
  );
  const drawn: Record<string, unknown> = { ...style, ...(web && swipe ? { touchAction: 'pan-y pinch-zoom' } : {}), ...(fx.backdropBlur ? { overflow: 'hidden' } : {}), ...motion, ...focusRing };
  Object.assign(drawn, pointer.style);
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
  // Expand the decorative stage together with its mask and veils. The surrounding
  // scrolling content, including the hero copy, still lays out in the safe width.
  const heroStage = hero && drawn.position === 'absolute'
    && node.children.some(child => child.kind === 'widget' && child.widget === 'heroArtwork');
  if (homeSides && heroStage && drawn.left === 0 && drawn.right === 0) {
    drawn.left = -homeSides.left;
    drawn.right = -homeSides.right;
  }
  const [geometry, inner] = masked ? partition(drawn, GEOMETRY) : [{}, drawn];
  const boxStyleFinal = pageOnly ? shellPageFill as ViewStyle : masked ? { ...inner, flexGrow: 1 } : drawn;
  const dialog = web && modalRoot
    ? { role: 'dialog' as const, 'aria-modal': true, 'aria-label': detailLabel(env) || 'Details' }
    : {};
  const a11y = a11yProps(node, ctx, env);
  const directionScope = web && (node.profileMenu || overflowNavMenu) ? { velaDirectionScope: '' } : {};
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
  if (routeScroll || (!pluginFrame && (fx.scrollX || fx.scrollY))) {
    const horizontal = !route && !!fx.scrollX && !fx.scrollY;
    const navigationStrip = horizontal && node.role === 'navigation';
    const [contentStyle, scrollerStyle] = scrollStyles(boxStyleFinal, !!route, web);
    if (route && homeSides) {
      contentStyle.marginLeft = homeSides.left;
      contentStyle.marginRight = homeSides.right;
    }
    const pointerRow = Platform.isTV && horizontal && isPointerRow(node);
    const guided = pointerRow ? undefined : scrollGuide(Platform.isTV, !!route, horizontal, !!node.escape?.length);
    // A menu that scrolls is still its escape scope's guide on TV: the guide holds its place.
    const [scopeFrame, outerStyle] = guided === 'scope' ? guidedScrollStyles(scrollerStyle) : [undefined, scrollerStyle];
    const sticky = web || horizontal ? undefined : node.children.flatMap((child, i) => (i !== pinIndex && child.base.style.position === 'sticky' && holds(child.when, ctx, env) ? [(i > pinIndex && pinIndex >= 0 ? i - 1 : i) + (route && lead ? 1 : 0)] : []));
    // The lead (search field, Home's note) is the scroll's first child, so the document's sticky
    // children sit one place later.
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
    const homeScroll = homeRoute || (!!rowScroll && env.route === 'home');
    const trackScroll = route ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (homeRoute) noteHomeShelfScroll(scrollRef);
      if (routeReveal || homeLayout) offsetY.current = e.nativeEvent.contentOffset.y;
      noteScrolled(e.nativeEvent.contentOffset.y > 24);
      routeLayout?.scrollY.set(Math.max(0, e.nativeEvent.contentOffset.y));
      routeLayout?.scrolled();
    } : rowScroll ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (homeScroll) noteHomeShelfScroll(scrollRef, rowScroll);
      onPagerScroll?.(e);
      rowScroll.scrolled();
      parentPosterOutline?.refresh(rowScroll);
    } : routeLayout ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      onPagerScroll?.(e);
      routeLayout.scrolled();
    } : onPagerScroll;
    const onScroll = openingAtTop ? (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const pin = e.nativeEvent.contentOffset.y > 0
        && pinAtTop();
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
    // A phone's letter handle stands in for the vertical indicator, which measures only the loaded
    // window: only while its grip is on screen, so the indicator never goes with nothing in its place.
    const letterHandle = route && handleOn;
    const drawScroll = (navigation?: NavigationScrollEvents) => (
      <AScroll ref={scrollRef as never} horizontal={horizontal} scrollEnabled={!pointerRow} style={pinIndex >= 0 ? ROUTE_SCROLL : [route ? ROUTE_SCROLL : BOX_SCROLL, outerStyle as ViewStyle]}
        contentContainerStyle={contentStyle as ViewStyle} stickyHeaderIndices={sticky?.length ? sticky : undefined}
        // A result shelf must pass handled presses through, even while Search owns the input.
        keyboardShouldPersistTaps={env.route === 'search' ? 'handled' : undefined}
        refreshControl={route && host.refresh && Platform.OS !== 'web' && !Platform.isTV ? <RefreshControl refreshing={!!host.refreshing} onRefresh={host.refresh} /> : undefined}
        StickyHeaderComponent={NativeStickyHeader}
        showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={!horizontal && !Platform.isTV && !letterHandle} onScroll={navigation?.onScroll ?? onScroll} scrollEventThrottle={navigationStrip || previewRow ? 16 : 64}
        onMomentumScrollBegin={homeScroll ? () => noteHomeShelfScroll(scrollRef, rowScroll) : undefined}
        onMomentumScrollEnd={homeScroll ? () => endHomeShelfScroll(scrollRef) : undefined}
        {...(openingAtTop ? { onScrollBeginDrag: () => { openingMoved.current = true; } } : {})}
        onLayout={navigation?.onLayout ?? mediaViewport?.onLayout ?? onPagerLayout}
        onContentSizeChange={navigation?.onLayout ?? (openingAtTop ? () => { if (pinAtTop()) resetTop(); }
          : posterOutline ? () => posterOutline.refresh() : onPagerContent)}
        {...(web ? { dataSet: { ...directionScope, ...(horizontal && rowId ? { velaRow: rowId } : {}) } } : {})} {...a11y} {...dialog}
        {...homeViewportClipping(homeRoute, liteRender(), focusAwareClipping())}>
        {content}
        {posterOutline && <HomePosterRing outline={posterOutline} />}
      </AScroll>
    );
    const scroller = nativePlan ? (
      <CollectionView key={nativePlan.key} plan={nativePlan} allowPull={!!route}
        connectPager={connectNativePager} onPagerScroll={nativePagerScroll} style={horizontal
        ? [outerStyle as ViewStyle, { width: '100%', height: nativePlan.height }]
        : [ROUTE_SCROLL, outerStyle as ViewStyle]}>
        {horizontal ? undefined : <View style={collectionHeaderStyle(contentStyle) as ViewStyle}>{content}</View>}
      </CollectionView>
    ) : navigationStrip ? <NavigationStrip scroll={scrollRef} render={drawScroll} /> : drawScroll();
    element = horizontal || nativePlan ? scroller : <KeyboardScrollRegion scroll={scrollRef}>{scroller}</KeyboardScrollRegion>;
    const HomeScroll = homeRoute && !horizontal && !nativePlan ? host.nativeCollections?.HomeScroll : undefined;
    if (HomeScroll) element = <HomeScroll style={ROUTE_SCROLL} reduceMotion={env.still} headerBottom={headerBottom}>{element}</HomeScroll>;
    if (pinIndex >= 0) {
      element = (
        <View style={[ROUTE_SCROLL, outerStyle as ViewStyle]}>
          <View style={PINNED}>
            <PinnedLibraryStrip.Provider value><SkinNode node={node.children[pinIndex]!} ctx={ctx} /></PinnedLibraryStrip.Provider>
          </View>
          <BelowPinnedToolbar.Provider value>{element}</BelowPinnedToolbar.Provider>
        </View>
      );
    }
    if (guided === 'row' && !nativePlan) element = <RowGuide>{element as ReactElement<{ style: unknown }>}</RowGuide>;
    else if (guided === 'scope') {
      const Guide = AGuide as typeof AView;
      element = (
        <Guide ref={guideRef as never} style={scopeFrame as ViewStyle} {...(tvGuide(node, env, band, ctx) as object)}>
          {element}
        </Guide>
      );
    }
    // Preserve the scroller's sticky header children and the row guide's styled child.
    if (!web) element = <ImpressionClips.Provider value={impressionClip}>{element}</ImpressionClips.Provider>;
    if (posterOutline) element = <HomePosterOutline.Provider value={posterOutline}>{element}</HomePosterOutline.Provider>;
  } else {
    // A press box is the schema's full-size transparent button over its content: the button takes
    // focus (keyboard, tvOS focus engine, D-pad) and carries the label; the box keeps its motion.
    // The button registers under the box's id, so Escape's returnFocus can land on it.
    const press = node.press;
    const anchorChoice = node.role === 'tab' && press?.action === 'setParam' ? use(SectionChoice) : null;
    const focusable = node.directionalFocus !== false && selectable(node) && !unfocusable;
    const heroButton = !!tvHero && heroAction && focusable && !disabled;
    const registerHomeEntry = heroButton && env.route === 'home' && routeActive ? use(HomeEntryControl) : null;
    const openingHero = heroButton && env.route === 'home' && !use(HomeSecondaryContent) ? use(RouteLayout) : null;
    // A static Home hero is already in its final position at the first native layout.
    const primaryHomeLayout = guidedTV && usesStaticDocumentMotion() && heroButton && env.route === 'home'
      && press?.action === 'play' && node.testId === 'hero-primary' && use(ScreenActive);
    const clearFocus = () => {
      set('focus', false);
      if (ownFocusPaint) ownFocusPaint.fallback.value = false;
      if (header?.hero && canFocusHome && ctx.row && !inHero && !inHeader) header.paint.releaseRowFocus();
      if (gridCell && (cardPrimary || searchCard)) gridCell.grid.blurred(gridCell.index);
      if ((Platform.isTV || web) && (inHero || heroControl)) holdHero(host.setFlag, false, Platform.isTV);
    };
    const registerButton = focusTarget(a11y.nativeID, reveal ?? undefined);
    const detailTitle = env.route === 'title' && node.testId === 'detail-play' && press?.action === 'play' && !disabled
      ? env.detail?.title[0]?.id : undefined;
    const detailPlayFocusId = detailTitle ? `detail-play:${detailTitle}` : undefined;
    // A TV's logo carries Home but takes no focus: it is never where focus is handed to.
    const pressScope = Platform.isTV && !focusable ? () => false : inHeader ? use(SectionPressScope) : undefined;
    const bindButton = (target: Focusable | null) => {
      // React Native Web's merged refs discard callback return values and detach with null.
      // Native React can call the returned cleanup instead. Both paths must release registrations.
      releaseButton.current?.();
      if (!target) return;
      buttonRef.current = target;
      const heroRank = heroButton ? heroButtonRank(press!.action, fill(press!.arg, ctx, env)) : -1;
      const heroHandle = registerHomeEntry && heroRank < 2 ? findNodeHandle(target as HostInstance) : null;
      const unregisterHomeEntry = heroHandle == null ? undefined : registerHomeEntry?.(heroHandle, 2 - heroRank);
      const requestHero = heroRank >= 0 && tvHero ? () => {
        if (buttonRef.current !== target) return;
        if (!requestHeroThroughGuide(heroGuide.current, findNodeHandle(target as HostInstance))) target.requestTVFocus?.();
      } : undefined;
      if (requestHero && tvHero) {
        tvHero.focus.add(target, heroRank);
        tvHero.requests.set(target, requestHero);
      }
      const unbindAndroidHero = heroRank >= 0 && guidedTV && tvHero ? bindAndroidHeroButton(target, tvHero) : undefined;
      const unregister = registerButton(target);
      const unfocusPrimary = detailPlayFocusId ? focusTarget(detailPlayFocusId)(target) : undefined;
      const untrack = press ? trackButton(target, `${press.action}:${fill(press.arg, ctx, env)}`, pressScope) : undefined;
      const unsearch = searchNavigation && searchLane && press && focusable && !disabled
        ? searchNavigation.register(target, `${press.action}:${fill(press.arg, ctx, env)}`, searchLane) : undefined;
      const contextTarget = web && hasContextMenu ? target as unknown as HTMLElement : undefined;
      const contextHandler = contextTarget ? (event: Event) => openPointerMenu(event as unknown as Parameters<typeof openPointerMenu>[0]) : undefined;
      if (contextTarget && contextHandler) contextTarget.addEventListener('contextmenu', contextHandler);
      const arg = press ? fill(press.arg, ctx, env) : '';
      const focusId = a11y.testID || a11y.nativeID;
      const focusAction = pageFocus && !focusId && press && (arg || press.args)
        ? JSON.stringify([press.action, arg, screenPress(press, arg, node, ctx, env).args]) : undefined;
      const unpage = pageFocus && (focusable || stop) && !disabled && !unfocusable && !node.hidden
        ? pageFocus.register(target, { ...focusGroup, id: focusId, action: focusAction, index: ctx.index }) : undefined;
      const kind = (node.id && fill(node.id, ctx, env).startsWith('episode-')) ? 'episode' : press?.action === 'select' && arg.includes('|season|') ? 'season' : press?.action === 'playExtra' ? 'extra' : undefined;
      const unepisode = kind && !disabled ? episodeNav?.register(target, kind, ctx.index) : undefined;
      // A grid card: the grid moves focus to it once drawn (grid-focus.ts).
      const ungrid = gridCell && (cardPrimary || searchCard) && focusable && !disabled
        ? gridCell.grid.register(gridCell.index, target, findNodeHandle(target as HostInstance) ?? null) : undefined;
      if (press && !disabled && !unfocusable && node.directionalFocus !== false && selectable(node)) {
        routeFocus?.offer(target, press.action, !!detailPlayFocusId, requestHero,
          () => buttonRef.current === target);
      }
      // A reading stop is the route's first focus when nothing else offers itself first (a final game's panels).
      else if (!press && stop && ctx.screen) routeFocus?.offer(target, 'stop');
      const release = () => {
        if (releaseButton.current !== release) return;
        releaseButton.current = undefined;
        buttonRef.current = null;
        // When the focused action disappears outside a directional turn, restore the primary action.
        unbindAndroidHero?.();
        unregisterHomeEntry?.();
        if (requestHero && tvHero) {
          tvHero.requests.delete(target);
          if (tvHero.focus.remove(target) && tvHero.pending === undefined) {
            requestAnimationFrame(() => focusHeroAction(tvHero, tvHero.focus.take()));
          }
        }
        unregister?.();
        unfocusPrimary?.();
        untrack?.();
        unsearch?.();
        unpage?.();
        leaveButton(target);
        if (contextTarget && contextHandler) contextTarget.removeEventListener('contextmenu', contextHandler);
        unepisode?.();
        ungrid?.();
      };
      releaseButton.current = release;
      return release;
    };
    const pressArg = press ? fill(press.arg, ctx, env) : '';
    const navDestination = web && inHeader && press
      ? (press.action === 'only' && pressArg === 'more' ? 'more' : fitKey(node, { action: press.action, arg: pressArg }, ctx.dest?.id))
      : null;
    // The hero pager: a segment per featured title (one tab stop on the web), and its controls,
    // which hold the rotation while keyboard focus is on them.
    const heroSegment = web && isHeroSegment(press?.action, pressArg, ctx.index, !!ctx.hero);
    const href = cardHref;
    const onPress = press && ((event: GestureResponderEvent) => {
      if (web && href) {
        const click = event.nativeEvent as unknown as { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };
        if (click.button === 1 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return;
        event.preventDefault?.();
      }
      if (suppressPress.current) { suppressPress.current = false; return; }
      if (ctx.screen) {
        if (host.allowScreenActivation?.() === false) return;
        routeFocus?.claim();
      }
      // The pressed button goes with the failure it stood on.
      if (press.action === 'retry') routeFocus?.reopen();
      const arg = pressArg;
      const focus = press.focus ? fill(press.focus, ctx, env) : '';
      noteOpener(press.action, arg, buttonRef.current);
      notePress(buttonRef.current, `${press.action}:${arg}`, detailPlayFocusId);
      focusPressed(buttonRef.current);
      // Pausing or playing the slideshow clears the hold its keyboard focus placed, so play takes
      // effect while focus stays on the control.
      if (heroControl && press.action === 'toggle') host.setFlag('hero-interacting', false);
      if (ctx.screen && host.screenPress) {
        if (anchorChoice) {
          const bounds = buttonRef.current as (Focusable & Partial<SectionChoiceBounds>) | null;
          if (bounds?.measureLayout) anchorChoice(bounds as SectionChoiceBounds);
        }
        host.screenPress(screenPress(press, arg, node, ctx, env));
      } else host.dispatch(press.action, arg);
      // press.focus: the element the action draws (a drawer's first row) takes focus once drawn.
      if (focus) focusAfterPress(focus);
    });
    // A toggle opens what its flag names (a menu, a drawer): it says whether that is open.
    const toggledFlag = press?.action === 'toggle' && press.arg ? fill(press.arg, ctx, env) : '';
    const toggled = toggledFlag ? selectEnv(env, 'flags', `flag:${toggledFlag}`, flags => flags.includes(toggledFlag)) : undefined;
    const expanded = a11y.accessibilityState?.expanded ?? toggled;
    // A floating header can overlap the body, so geometry alone cannot find a way in.
    const entersBody = inHeader && focusable && !disabled && entersSectionBody(press?.action, pressArg, expanded === true);
    const sectionBody = entersBody ? use(SectionBodyFocus) : undefined;
    const sectionEntry = entersBody ? use(SectionBodyEntry) : null;
    const homeEntry = entersBody && env.route === 'home' ? use(HomeEntryDestination) : undefined;
    const homeScrolled = entersBody && env.route === 'home'
      && selectEnv(env, 'flags', 'flag:keep-page-scrolled', flags => flags.includes('keep-page-scrolled'));
    const nextFocusDown = sectionDownDestination(sectionBody, homeEntry, homeScrolled,
      sectionEntry && !web ? findNodeHandle(sectionEntry as HostInstance) ?? undefined : undefined);
    const homeHeader = heroButton && env.route === 'home' ? use(HomeHeaderDestination) : undefined;
    const nextFocusUp = viewTag(homeHeader);
    const button = press ? (
      <FocusPressable paint={ownFocusPaint} ref={bindButton as never} style={[StyleSheet.absoluteFill, buttonHitBox, NO_RING]} disabled={disabled}
        {...(href ? { href } : {})}
        pointerEvents={pressPointerEvents(pointer.content, web, isTvFocus() && focusable)}
        focusable={focusable}
        nextFocusDown={nextFocusDown} nextFocusUp={searchUp ?? nextFocusUp}
        {...(web ? { dataSet: {
          velaFocus: 'frame',
          ...(node.brand ? { velaPointerOnly: '' } : {}),
          ...(navDestination ? { velaNavDestination: navDestination } : {}),
          ...(cardPrimary && rowId ? { velaRowItem: String(ctx.index) } : {}),
          ...(libraryCard && env.route === 'library' && (env.library?.layout ?? 'grid') === 'grid' ? { velaLibraryGridCard: '' } : {}),
          ...(heroSegment ? { velaHeroSegment: String(ctx.index) } : {}),
          ...(searchLane ? { velaSearchResult: '' } : {}),
        }, onKeyDown: (event) => {
          const key = (event as unknown as { key: string }).key ?? (event.nativeEvent as unknown as { key: string }).key;
          const modifiers = event as unknown as KeyboardEvent;
          if (key === 'ArrowDown' && sectionEntry
            && !event.defaultPrevented && !modifiers.isComposing && !modifiers.shiftKey
            && !modifiers.altKey && !modifiers.metaKey && !modifiers.ctrlKey
            && directionTargetEligible(sectionEntry as HTMLElement)) {
            event.preventDefault();
            event.stopPropagation();
            (sectionEntry as HTMLElement).focus({ preventScroll: true });
            return;
          }
          if (key === 'ArrowDown' && entersBody && env.route === 'home' && isTvFormFactor() && !homeScrolled
            && !event.defaultPrevented && !modifiers.isComposing && !modifiers.shiftKey
            && !modifiers.altKey && !modifiers.metaKey && !modifiers.ctrlKey) {
            const primary = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="hero-primary"]')).find(control => {
              const { top, bottom } = control.getBoundingClientRect();
              return top >= 0 && bottom <= window.innerHeight && directionTargetEligible(control);
            });
            if (primary) {
              event.preventDefault();
              event.stopPropagation();
              primary.focus({ preventScroll: true });
              return;
            }
          }
          if (heroAction && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            event.preventDefault(); event.stopPropagation();
            const count = env.home?.hero.length ?? 0;
            const target = count > 1 ? (env.heroIndex + (key === 'ArrowLeft' ? -1 : 1) + count) % count : null;
            if (target !== null) host.dispatch('pickHero', String(target));
            return;
          }
          if (hasContextMenu && (key === 'ContextMenu' || (key === 'F10' && (event as unknown as { shiftKey?: boolean }).shiftKey))) {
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
        onLongPress={hasContextMenu ? () => openAnchoredMenu(Platform.isTV ? 'tv' : 'touch') : undefined}
        {...(web && hasContextMenu ? { onContextMenu: openPointerMenu } : {})}
        onPress={onPress}
        onLayout={titleControl && titleChrome ? () => {
          const target = buttonRef.current as ComponentRef<typeof View> | null;
          target?.measureInWindow((_x, y, _width, height) => {
            if (height > 0 && y >= 0) titleChrome(titleControl, y + height);
          });
        } : primaryHomeLayout || (detailPlayFocusId && focusable) ? ({ nativeEvent }) => {
          const target = buttonRef.current;
          if (nativeEvent.layout.height > 0 && target) {
            routeFocus?.primaryLaidOut(target, !!detailPlayFocusId, () => buttonRef.current === target);
          }
        } : searchLayout}
        onFocus={event => {
          const visible = isFocusVisible(event.currentTarget);
          const target = buttonRef.current;
          if (target && homeOwner) homeOwner.focus(target, clearFocus, tvHero ?? undefined, tvHero ? () => {
            tvHero.pending = undefined;
            tvHero.focus.leave();
          } : undefined);
          set('focus', visible);
          if (searchCard && (ctx.index === 0 || env.search?.typeAhead) && cardPrimary?.action === 'select') host.prefetch?.('select', cardArg);
          if (!searchCard && ctx.card?.kind === 'season' && cardPrimary?.action === 'select') host.prefetch?.('select', cardArg);
          if (header?.hero && canFocusHome) {
            const shelfFocused = visible && !inHeader && !inHero && !!ctx.row;
            header.paint.setRowFocused(shelfFocused);
            if (host.nativeFocusPaint && (!liteRender() || header.paint.railChanged(shelfFocused))) host.setFlag(HERO_RAIL_FOCUSED, shelfFocused);
          }
          const { card, row } = ctx;
          if (shelf) shelf.cursor.focus(shelf.slot);
          const homeCard = guidedTV && parentHomeFocus && card && row && target;
          if (homeCard) parentHomeFocus.focus(drawnAs(row), card.id, homeCard, reveal ?? undefined);
          else if (guidedTV) leaveHomeCard();
          if (heroButton && buttonRef.current) {
            buttonCarry?.focused(buttonRef.current, true);
            openingHero?.revealHomeSecondary();
          }
          if ((Platform.isTV || web) && (inHero || (heroControl && visible))) holdHero(host.setFlag, true, Platform.isTV);
          if (target) pageFocus?.focused(target);
          routeFocus?.focused(buttonRef.current ?? undefined);
          if (buttonRef.current) episodeNav?.focused(buttonRef.current);
          if (gridCell && (cardPrimary || searchCard)) gridCell.grid.focused(gridCell.index);
          libraryCard?.focus(buttonRef.current);
          if (!homeCard && reveal && target) reveal(target, false, !gridCell?.immediate);
        }}
        onBlur={() => {
          if (!buttonRef.current || !homeOwner?.blur(buttonRef.current)) clearFocus();
          libraryCard?.blur();
          if (heroButton && buttonRef.current) buttonCarry?.focused(buttonRef.current, false);
        }}
        onPointerDown={event => {
          set('focus', false);
          if (web && node.directionalFocus === false) (event as unknown as { preventDefault?(): void }).preventDefault?.();
        }}
        onHoverIn={() => set('hover', true)} onHoverOut={() => set('hover', false)}
        onPressIn={() => set('active', true)} onPressOut={() => set('active', false)}
        accessibilityRole={a11y.accessibilityRole ?? (href ? 'link' : 'button')} accessibilityLabel={a11y.accessibilityLabel} accessibilityState={expanded === undefined ? a11y.accessibilityState : { ...a11y.accessibilityState, expanded }}
        testID={a11y.testID} nativeID={guidedTV && heroButton ? 'vela-hero-action:' : undefined} {...outlineHost?.targetProps} />
    ) : null;
    // On a TV a reading stop is a real focusable responder (the tvOS focus engine passes over a
    // plain focusable view): a button that does nothing, over the section, wearing the focus look.
    const stopButton = !press && stop && !web ? (
      <Pressable ref={bindButton as never} style={[StyleSheet.absoluteFill, NO_RING]} focusable onPress={NOTHING}
        onFocus={() => {
          set('focus', true);
          routeFocus?.focused();
          if (buttonRef.current) {
            pageFocus?.focused(buttonRef.current);
            reveal?.(buttonRef.current);
          }
        }}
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
          lastHeroEnd!.current = y + height;
          homeLayout.heroEnds.set(heroLayoutKey!.current, y + height);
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
    // Cache the still artwork and scrims together. Let an offscreen stage release the texture.
    const cacheHero = liteRender() && heroStage
      && !selectEnv(env, 'preview', 'hero-cache-preview', preview => !!preview?.heroId)
      && !selectEnv(env, 'flags', HERO_OFFSCREEN, flags => flags.includes(HERO_OFFSCREEN));
    element = (
      <Frame ref={guide ? (guideRef as never) : trapHero ? (heroGuide as never) : previewLayout ? (cardExpansion?.frame as never) : undefined} style={boxStyleFinal as ViewStyle} {...(guide as object)}
        {...(heroStage && liteRender() ? { renderToHardwareTextureAndroid: cacheHero, shouldRasterizeIOS: cacheHero } : {})}
        {...(pointer.cachePaint ? { renderToHardwareTextureAndroid: true } : {})}
        {...(trapHero ? { trapFocusLeft: true, trapFocusRight: true } : {})}
        {...barLayout} {...(previewLayout && cardExpansion?.aspect && revealPreview ? { onLayout: () => {
          if (cardExpansion.frame.current) revealPreview(cardExpansion.frame.current);
        } } : {})} {...swipe} {...hoverProps}
        {...(web && hero ? { onMouseEnter: () => host.setFlag('hero-interacting', true), onMouseLeave: () => host.setFlag('hero-interacting', false) } : {})}
        {...(press ? { nativeID: a11y.nativeID } : a11y)} {...dialog} {...stopProps}
        {...(web && (node.profileMenu || overflowNavMenu) ? { dataSet: directionScope } : {})}
        {...(focusFrame ? { collapsable: false } : {})}>
        {paintBackground(boxStyleFinal.backgroundImage, boxStyleFinal as ViewStyle)}
        {!pageOnly && layers}
        {previewLayout ? <CardPreviewLayout.Provider value={previewLayout}>{content}</CardPreviewLayout.Provider> : content}
        {button}
        {stopButton}
        {insetRing && <InsetFocusRing corners={style} />}
      </Frame>
    );
  }
  if (node.press?.action === 'play') {
    const arg = fill(node.press.arg, ctx, env);
    const restartArg = restartPlaybackArg(arg, ctx, env.detail);
    const primaryTitle = env.route === 'title' && node.testId === 'detail-play';
    if (restartArg || primaryTitle) {
      // On a phone the hero and an episode row have no room for the word: Resume fills the row
      // beside Restart's labelled mark. A title page whose play action spans the phone's width (the
      // Vela base's compact scale) does the same; one drawn at its own width stacks Resume and a
      // labelled Restart full width, as that document laid them out.
      const page = env.small && !ctx.heroAct && !ctx.card && !!env.detail;
      const pair = !reflowAction && page && style.width === '100%';
      const playGap = use(PlayRowGap);
      const heroTemplate = ctx.heroAct ? host.doc.heroRestart : undefined;
      // Keep Play in the same wrapper when a refresh introduces or removes Restart.
      const restart = restartArg ? restartAction(node, heroTemplate ? undefined : secondaryPlayAction(host.doc.routes.title),
        restartArg, msg('ui.restart'), !reflowAction && env.small && (!page || pair), heroTemplate) : undefined;
      const restartControl = restart ? <SkinNode node={restart} ctx={ctx} /> : null;
      const resumeLayout = env.small && (ctx.heroAct || pair) ? heroResumeLayout(pair ? 'column' : parentDirection, playGap) : undefined;
      const stack = reflowAction || page && !pair;
      // Restart takes the next line where the row has no room for both: neither label is ever cut short.
      element = resumeLayout
        ? <View style={resumeLayout.pair}><View style={resumeLayout.resume}>{element}</View>{restartControl}</View>
        : <View style={stack ? stackedActions : { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: playGap ?? 8, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>{element}{restartControl}</View>;
    }
  }
  if (cardMenu && library) element = <>{element}<LibraryContextMenu library={library}
    anchor={cardMenu.anchor} mode={cardMenu.mode} opener={buttonRef.current} close={() => setCardMenu(null)} /></>;
  if (cardMenu && cardPrimary && menuCard) element = <>{element}<CardContextMenu card={menuCard} primary={cardPrimary} href={cardHref} anchor={cardMenu.anchor} mode={cardMenu.mode} opener={buttonRef.current} continueWatching={ctx.row?.purpose === 'continue'} close={() => setCardMenu(null)} /></>;
  if (masked) element = <Mask linear={fx.mask} radial={fx.radialMask} style={geometry}>{element}</Mask>;
  if (node.escape?.length) {
    const returnFocus = node.returnFocus ? fill(node.returnFocus, ctx, env) : undefined;
    // Floating navigation owns TV focus. The system-TV profile menu opens app-level
    // dialogs in the current presentation, so it keeps its in-tree focus guide.
    const tvModal = style.position === 'absolute'
      && (node.role === 'navigation' && isTvFocus() || node.profileMenu && guidedTV);
    // Shell menus with viewport coordinates must draw above the shared touch player.
    const floatingShell = host.primaryInput === 'touch' && style.position === 'absolute' &&
      (node.escape.includes('navigation') || !!node.profileMenu || overflowNavMenu && !inHeader);
    element = (
      <EscapeScope flags={node.escape} returnFocus={returnFocus || undefined} guide={Platform.isTV ? guideRef : undefined}
        navMenu={anchoredNavMenu ? { width: Number(style.width) || 240, headerBottom: header?.bottom ?? 0 } : undefined}
        webNavMenuId={web && overflowNavMenu ? a11y.nativeID : undefined}
        guidedTVModal={tvModal} floatingShell={floatingShell}>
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
  const ownReveal = routeReveal ?? (hero ? reveal : null);
  let provided: ReactNode = ownReveal ? <RevealContext.Provider value={ownReveal}>{element}</RevealContext.Provider> : element;
  if (fixedHeaderHeight !== undefined && header) {
    provided = <><FixedHeaderLayout height={fixedHeaderHeight} report={header.setLayout} />{provided}</>;
  }
  if (overflowNavMenu) provided = <SectionBodyFocus.Provider value={undefined}><SectionBodyEntry.Provider value={null}>{provided}</SectionBodyEntry.Provider></SectionBodyFocus.Provider>;
  if (readingStop) provided = <ReadingStop.Provider value={false}>{provided}</ReadingStop.Provider>;
  if (ownBand !== band) provided = <Band.Provider value={ownBand}>{provided}</Band.Provider>;
  provided = <Direction.Provider value={direction}>{provided}</Direction.Provider>;
  if (node.children.some(child => child.kind === 'box' && child.press?.action === 'play')) {
    const gap = direction === 'row' ? style.columnGap ?? style.gap : undefined;
    provided = <PlayRowGap.Provider value={typeof gap === 'number' ? gap : undefined}>{provided}</PlayRowGap.Provider>;
  }
  if (node.group) provided = (
    <GroupReporter.Provider value={report}>
      <Group.Provider value={groupStore}>
        <HomePosterGroup.Provider value={sharedPosterFocus ? groupStore : null}>
          <GroupFocusPaint.Provider value={groupPaint}>{provided}</GroupFocusPaint.Provider>
        </HomePosterGroup.Provider>
      </Group.Provider>
    </GroupReporter.Provider>
  );
  if (posterRadius !== undefined) provided = <PosterRadius.Provider value={posterRadius}>{provided}</PosterRadius.Provider>;
  if (within) provided = <FocusWithin.Provider value={within}>{provided}</FocusWithin.Provider>;
  if (pointer.paintRoot) provided = <StillPaintLayer.Provider value={true}>{provided}</StillPaintLayer.Provider>;
  const currentTab = node.press && node.a11y?.current ? use(ScrollingNavigation) : null;
  if (currentTab) provided = <>{provided}{holds(node.a11y!.current!, ctx, env)
    ? <CurrentNavigationTab register={currentTab} button={buttonRef} /> : null}</>;
  if (web && !inHeader && (routeScroll || (!!fx.scrollY && !fx.scrollX)) && canScrollSelectedPage()) {
    provided = <>{provided}<NavigationTop top={() => {
      if (scrollRef.current) resetTop();
      else if (route) libraryLayout?.scrollToTop?.();
    }} /></>;
  }
  const drawnBox = (
    <Inherited.Provider value={text}>
      <PointerInheritance.Provider value={pointer.content}>{provided}</PointerInheritance.Provider>
    </Inherited.Provider>
  );
  // A navigation row measures a hidden copy of itself in its parent's box (the room it has).
  return node.fit === 'nav' && reportNav ? <>
    {env.navOut === undefined ? null : drawnBox}
    <NavFitMeasure renderNode={SkinNode} key={host.doc.id} node={node} ctx={ctx} report={reportNav} />
  </> : drawnBox;
}

// Full width in a column of actions and in a wrapping row of them (a phone's title page) alike.
const stackedActions: ViewStyle = { flexDirection: 'column', alignItems: 'stretch', alignSelf: 'stretch', width: '100%', gap: 10 };

/** On TV, the boxes the focus engine must treat as one region. A navigation bar or rail is one
 * destination: focus moving onto it from anywhere in line with the bar lands on the item last
 * focused there, else the first. The direct children of a route or vertical scroller with focusable
 * targets form bands too (Home's hero and rows, or a title page's sections), so up and down
 * move band by band whatever the horizontal offsets. Bands are tvOS's alone: its focus engine only moves to what lies in line,
 * while Android's focus search takes the nearest item in the direction anyway, and there a band
 * around the sign-in card kept the first D-pad press from reaching its fields. An escape scope
 * (a menu, a drawer) is one too, and while open it keeps focus inside: moving off its edges stays
 * on its items rather than reaching the page behind. */
function tvGuide(node: Extract<RNode, { kind: 'box' }>, env: Env, band: boolean, ctx: Ctx) {
  if (!Platform.isTV) return undefined;
  const scope = !!node.escape?.length;
  // A grouped search can have sparse grids with very different widths. Each is a focus region.
  const searchGrid = guidedTvFocus() && !!ctx.searchSection && fill(node.id, ctx, env).startsWith('vela-search-server-grid-');
  // A wrapper around all shelves is taller than the viewport. Giving it a destination
  // lets its remembered child compete with the hero and the individual shelf guides.
  const homeShelves = env.route === 'home' && node.children.some(child => child.kind === 'repeat' && child.over === 'home.rows');
  const region = searchGrid || node.role === 'navigation' || (band && !homeShelves && systemTvFocus() && focusableWithin(node));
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
export function selectable(node: RNode): boolean {
  return !(node.kind === 'box' && node.brand);
}

export function focusableWithin(node: RNode): boolean {
  const known = focusables.get(node);
  if (known !== undefined) return known;
  let found: boolean;
  switch (node.kind) {
    case 'box': found = (!!node.press && node.directionalFocus !== false && selectable(node)) || (Platform.isTV && (node.readingStop === true || !!node.readingStopWhen?.length)) || node.children.some(focusableWithin); break;
    case 'repeat': found = focusableWithin(node.item); break;
    case 'widget': found = FOCUSABLE_WIDGETS.has(node.widget)
      && (node.widget !== 'rowLink' || rowLinkTakesDirectionalFocus(node.params.end === 'true')); break;
    default: found = false;
  }
  focusables.set(node, found);
  return found;
}

const readingStopIndices = new WeakMap<RNode, ReadonlySet<number>>();

/** The sections of a vertical scroll (by index) after its last focusable one: the remote moves
 * from control to control, so content below the last control (a cast list without actions, the
 * end of a synopsis) could never be scrolled to. On TV each such section in flow takes focus as a
 * reading stop and wears the focus ring; it does nothing when selected. */
function readingStops(node: Extract<RNode, { kind: 'box' }>): ReadonlySet<number> {
  const cached = readingStopIndices.get(node);
  if (cached) return cached;
  let last = -1;
  node.children.forEach((child, i) => {
    if (focusableWithin(child)) last = i;
  });
  const stops = new Set<number>();
  node.children.forEach((child, i) => {
    if (i > last && child.kind === 'box' && !child.hidden && child.base.style.position !== 'absolute') stops.add(i);
  });
  readingStopIndices.set(node, stops);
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

/** A horizontal row on TV is one focus destination: moving up or down onto it from any card in
 * the next row lands on the card last focused in it, else its first. The guide takes the row's
 * place in the layout, and the row fills it. */
function RowGuide({ children }: { children: ReactElement<{ style: unknown }> }) {
  const flat = StyleSheet.flatten(children.props.style as ViewStyle) as Record<string, unknown>;
  const [geometry, row] = rowGuideStyles(flat);
  return (
    <TVFocusGuideView autoFocus style={geometry as ViewStyle}>
      {cloneElement(children, { style: row })}
    </TVFocusGuideView>
  );
}

/** A route's scroll fills the route. A box that scrolls is sized as CSS sizes it: React Native's
 * ScrollView grows by default, which would stretch a 232 px sidebar across its row. */
const ROUTE_SCROLL: ViewStyle = { flex: 1 };

const BOX_SCROLL: ViewStyle = { flexGrow: 0 };

// Above the titles, so a focused tab's ring or lift is not drawn under them.
const PINNED: ViewStyle = { zIndex: 1 };

/** A route's sticky toolbar holding the library's views (tabs, search, filters, sort), as the
 * library page documents draw it. */
function pinnedToolbar(child: RNode, ctx: Ctx, env: Env): boolean {
  return child.kind === 'box' && child.base.style.position === 'sticky' && holds(child.when, ctx, env)
    && child.children.some(inner => inner.id === 'vela-library-views');
}

// The guaranteed ring is drawn inside the frame; web focus-visible overrides the button too.
const NO_RING = (web ? { outlineStyle: 'none', outlineWidth: 0 } : { outlineWidth: 0 }) as ViewStyle;


/** Move a row's pager by a page: max(200, width - 2 x inset - peek). */
export function page(rowId: string, direction: 1 | -1, inset = 0, peek = 0): void {
  const pager = pagers.get(rowId);
  if (!pager) return;
  const step = pagerStep(pager.width, inset, peek);
  pager.view.scrollTo({ x: Math.max(0, pager.x + direction * step), animated: true });
}
