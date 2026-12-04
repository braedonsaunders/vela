import { useSearchReturn } from './search-return';
import { retainedHost } from './retained-host';
// One route drawn by the active document: the shell's tree around the route's tree. A document
// that fails to resolve says so; nothing half-draws. A route with a page model of its own (a
// library, a collection) adds it to the host with `page`.
import { useIsFocused, usePathname } from 'expo-router';
import { useCallback, useContext, useDeferredValue, useEffect, useMemo, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Animated, Platform, Text, View } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { ScreenActive, SkinRoot, SkinRoute, SkinLibraryViews, SkipToContent, focusElement, useReturnFocus, type RouteName, type SkinHost } from '@vela/skin';
import type { RNode } from '@vela/skin/src/resolve';
import { viewerPressedSince } from '@vela/skin/src/route-focus';
import { viewerScrolledSince } from '@vela/skin/src/opening-scroll';
import { guidedTvFocus, usesOwnTvKeyboard } from '@vela/skin/src/tv-focus';
import { useVela } from './vela';
import { FocusBoundary } from './focus-boundary';
import { documentIsVisible } from './visible-route';
import { SectionShellHostContext, useSectionFocus } from './section-focus';
import { SectionScene, sectionSlide } from './section-scene';
import Reanimated from 'react-native-reanimated';
import { MODAL_ENTER_KEYFRAMES, MODAL_ENTER_MS, MODAL_TEST_ID } from './modal-motion';
import { SECTION_SLIDE_MS, sectionDirection, type SectionDirection } from './section-motion';
import { navigatorPadsSystemBars } from './screen-insets';

const modalSideEdges: Edge[] = Platform.isTV ? [] : ['left', 'right'];
const modalSystemBarEdges: Edge[] = ['top', 'bottom'];

/** Title and person screens consume the existing navigator clearance on the native layout pass. */
export function DetailSystemBars({ children }: { children: ReactNode }) {
  return navigatorPadsSystemBars
    ? <SafeAreaView edges={modalSystemBarEdges} style={{ flex: 1 }}>{children}</SafeAreaView>
    : children;
}

interface Props {
  route: RouteName;
  entry: string;
  library?: string;
  page?: (host: SkinHost) => SkinHost;
  sharedShell?: boolean;
  /** An experience can host the shared library content inside its document. */
  wrap?: (content: ReactNode, host: SkinHost, active: boolean) => ReactNode;
  /** A library experience whose document owns the scene content. */
  libraryScene?: (host: SkinHost, active: boolean) => ReactNode;
  libraryOpeningFocus?: boolean;
  /** Frame controls a TV route prefers when opened. The first visible control wins. */
  initialTVFocus?: readonly string[];
  /** A tree drawn in place of the document's own for the route (a media title's page). */
  node?: RNode;
}

export function DocumentScreen({ route, entry, library, page, sharedShell = false, node, wrap, libraryScene, libraryOpeningFocus, initialTVFocus }: Props) {
  const vela = useVela();
  const modal = route === 'title' || route === 'person';
  const app = vela.host(route, entry, library);
  const host = useMemo(() => app && page ? page(app) : app, [app, page]);
  const season = route === 'title' ? host?.env.season : '';
  useEffect(() => {
    if (!season) return;
    const controller = new AbortController();
    void vela.store.catalogue.title(season, false, controller.signal);
    return () => controller.abort();
  }, [season, vela.store]);
  // On TV, focus returns to the card or button that opened the route above when it closes.
  const navigationFocused = useIsFocused();
  const pathname = usePathname();
  const sectionFocused = useSectionFocus();
  const visibleRoute = !guidedTvFocus() || documentIsVisible(route, entry, pathname);
  const isCurrent = (sectionFocused ?? navigationFocused) && visibleRoute;
  useReturnFocus(isCurrent);
  const hasSeasonShelf = route === 'title' && host?.env.detail?.title[0]?.kind === 'show'
    && host.env.detail.seasons.length > 1;
  useEffect(() => {
    if (!isCurrent || !hasSeasonShelf) return;
    const controller = new AbortController();
    void vela.store.catalogue.countSeasonEpisodes(entry, controller.signal);
    return () => controller.abort();
  }, [entry, hasSeasonShelf, isCurrent, vela.store]);
  useSearchReturn(vela.store, route === 'home' && isCurrent, host?.env.query);
  // A section coming back shows what it held at once, and catches up with the live host in a
  // deferred (interruptible) render: redrawing its whole tree before the switch could paint held
  // the click for most of a second. A section's first draw is deferred the same way, so the shell
  // and the slide start at once and the page draws without a long task.
  const settled = useDeferredValue(isCurrent);
  const drawn = useDeferredValue(true, !sharedShell);
  const held = useRef(host);
  held.current = retainedHost(held.current, host, isCurrent && settled);
  const contentHost = held.current;
  const publishShellHost = useContext(SectionShellHostContext);
  // LibraryState's wrapper/actions are recreated on render. Publish only when the base host or
  // memoized page model changes, so publishing into the shell cannot trigger itself again.
  const shellHost = useMemo(() => host, [app, host?.env.library]);
  useLayoutEffect(() => {
    if (!sharedShell || !isCurrent || !shellHost || !publishShellHost) return;
    publishShellHost(shellHost, true);
    return () => publishShellHost(shellHost, false);
  }, [sharedShell, isCurrent, shellHost, publishShellHost]);
  const focusSearch = !!host?.env.flags.includes('focus-search-on-home');
  const setFlag = host?.setFlag;
  useEffect(() => {
    if (route !== 'home' || !isCurrent || !focusSearch || !setFlag) return;
    let frame = 0, attempts = 0;
    const focus = () => {
      if (focusElement('vela-search')) {
        // Keep Home folded between requesting native focus and receiving the input's focus event.
        if (!usesOwnTvKeyboard()) setFlag('search-focused', true);
        setFlag('focus-search-on-home', false);
      } else if (++attempts < 120) frame = requestAnimationFrame(focus);
    };
    // Android can focus an input during a native slide without opening its keyboard.
    const timer = Platform.OS === 'android' && !Platform.isTV
      ? setTimeout(() => { frame = requestAnimationFrame(focus); }, SECTION_SLIDE_MS + 50)
      : undefined;
    if (timer === undefined) frame = requestAnimationFrame(focus);
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [route, isCurrent, focusSearch, setFlag]);
  const modalRef = useRef<ComponentRef<typeof View>>(null);
  const webFocusedEntry = useRef('');
  useEffect(() => {
    if (webFocusedEntry.current === entry) return;
    if (Platform.OS !== 'web' || !isCurrent || (route !== 'title' && route !== 'person') || host?.env.load !== 'ready') return;
    const opened = Date.now();
    viewerScrolledSince(opened);
    let frame = 0, attempts = 0;
    const focus = () => {
      // Close supplies initial focus only while this modal has no selected control.
      const modal = modalRef.current as unknown as HTMLElement | null;
      if (modal?.contains(document.activeElement) || viewerScrolledSince(opened)) {
        webFocusedEntry.current = entry;
        return;
      }
      if (focusElement('detail-close')) webFocusedEntry.current = entry;
      else if (++attempts < 120) frame = requestAnimationFrame(focus);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [route, isCurrent, host?.env.load, entry]);
  const focusedEntry = useRef('');
  useEffect(() => {
    if (!Platform.isTV || !initialTVFocus?.length || !isCurrent || host?.env.load !== 'ready' || focusedEntry.current === entry) return;
    const opened = Date.now();
    let attempts = 0;
    const timer = setInterval(() => {
      if (!viewerPressedSince(opened) && !initialTVFocus.some(id => focusElement(id)) && ++attempts < 20) return;
      focusedEntry.current = entry;
      clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, [entry, host?.env.load, initialTVFocus, isCurrent]);
  const kind = contentHost?.env.detail?.title[0]?.kind;
  const series = route === 'title' && (kind === 'show' || kind === 'season');
  const doc = contentHost?.doc;
  const tree = node ?? (series ? doc?.seriesTitle : doc?.routes[route]);
  if (vela.docError) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <Text style={{ color: '#f5f1e9', fontSize: 18 }}>{vela.docError}</Text>
      </View>
    );
  }
  if (!host || !contentHost || !tree || !drawn) return <View style={{ flex: 1 }} />;
  // Search draws in home's view, after home's nodes, while a query is open (docs/skin-schema.md).
  const search = route === 'home' && contentHost.env.query !== '' ? doc?.routes.search : undefined;
  const content = route === 'library' ? <LibraryScenes host={contentHost} node={tree} openingFocus={libraryOpeningFocus}
    draw={libraryScene} active={isCurrent} /> : <SkinRoute host={contentHost} node={tree} after={search} />;
  const shell = route === 'title' || route === 'person' || sharedShell ? undefined : doc?.shell;
  const mainId = `vela-main-${route}-${library ?? 'all'}`.replace(/[^a-z0-9_-]/gi, '-');
  const main = <View nativeID={mainId} accessibilityRole={Platform.OS === 'web' ? 'main' as never : undefined} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})} style={{ flex: 1 }}>{wrap ? wrap(content, contentHost, isCurrent) : content}</View>;
  // The transparent navigator modal fills the viewport, including the section shell's header.
  // Keep the scrim outside the skin's scrolling/frame geometry on web and native hosts alike.
  if (modal) return (
    <ScreenActive.Provider value={isCurrent}>
      {/* The web's scrim dissolves in as the frame rises (modal-motion.ts); native hosts fade
          the whole modal in with the navigator. */}
      <ModalView still={host.env.still} modalRef={modalRef}>
        {/* On TV the title page is presented in the app's root view, so it stays in the tree under
            the player: while covered it must take no focus (no interaction, which the focus engine
            honours), or the remote's arrows move focus into it and never reach the player. */}
        <FocusBoundary active={isCurrent} enterWhenReady={host.env.load === 'ready' && !initialTVFocus?.length} style={{ flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.75)' }} accessibilityViewIsModal>
          {/* Draw against the native side insets while the window is resizing, before JS receives them. */}
          <SafeAreaView edges={modalSideEdges} style={{ flex: 1 }}>{content}</SafeAreaView>
        </FocusBoundary>
      </ModalView>
    </ScreenActive.Provider>
  );
  // Activity reaches the page's moving parts (motion, in-view checks, Escape scopes) in the same
  // deferred render: telling a whole retained section at once held the switch's first frame.
  return (
    <ScreenActive.Provider value={settled}>
      {/* On TV a covered screen (home under a title page, a section behind another) takes no focus. */}
      <FocusBoundary active={isCurrent} entered={false} style={{ flex: 1 }}>
        {/* A shared section shell draws its own first, before its navigation. */}
        {!sharedShell && <SkipToContent target={mainId} />}
        {shell ? <SkinRoot host={{ ...host, children: main }} node={shell} /> : main}
      </FocusBoundary>
    </ScreenActive.Provider>
  );
}

/** The title or person modal's own view: on the web, the scrim's dissolve in and the element
 * closeModal fades out. */
function ModalView({ still, children, modalRef }: { still: boolean; children: ReactNode; modalRef: RefObject<ComponentRef<typeof View> | null> }) {
  if (Platform.OS !== 'web') return <>{children}</>;
  return (
    <Reanimated.View ref={modalRef} testID={MODAL_TEST_ID} style={{ flex: 1, ...(still ? {} : {
      animationName: MODAL_ENTER_KEYFRAMES, animationDuration: MODAL_ENTER_MS, animationTimingFunction: 'ease-out', animationFillMode: 'both',
    }) }}>
      {children}
    </Reanimated.View>
  );
}

/** A library view slides like a section: the previous answer leaves as the new one enters. */
function LibraryScenes({ host, node, openingFocus, draw, active: routeActive }: {
  host: SkinHost; node: RNode; openingFocus?: boolean; draw?: Props['libraryScene']; active: boolean;
}) {
  const request = host.env.library?.viewRequest ?? '';
  // A Series drill-in keeps the same tab but opens a fresh grid on TV.
  const series = Platform.isTV && host.env.library?.tabId === 'series' ? host.env.library.facetTitle : undefined;
  const view = host.env.library?.view ?? 'library';
  const order: string[] = host.env.library?.model?.tabs?.map(tab => tab.kind) ?? ['recommended', 'library', 'collections', 'genres'];
  const still = host.env.still || Platform.isTV;
  const current = useRef({ request, view, host });
  const outgoing = useRef<{ request: string; view: string; host: SkinHost } | null>(null);
  const transition = useRef<{ request: string; direction: SectionDirection; active: boolean }>({ request, direction: 1, active: false });
  const incomingOffset = useRef(new Animated.Value(0)).current;
  const outgoingOffset = useRef(new Animated.Value(0)).current;
  const frame = useRef<HTMLElement | null>(null);
  const fixedNav = useRef<{ top: number; left: number; width: number; surface: Record<string, string | number> } | null>(null);
  const restoreTab = useRef('');
  const [, refresh] = useState(0);
  if (current.current.request !== request) {
    const previous = current.current;
    const active = !still && previous.view !== view;
    const pinned = fixedNav.current;
    fixedNav.current = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const selected = document.activeElement;
      restoreTab.current = selected?.getAttribute('role') === 'tab' ? host.env.library?.tabId ?? view : '';
      const nav = document.querySelector<HTMLElement>('[data-testid="library-toolbar"]');
      const parent = frame.current;
      if (active && pinned) fixedNav.current = pinned;
      else if (active && nav && parent?.getBoundingClientRect) {
        const bounds = nav.getBoundingClientRect(), root = parent.getBoundingClientRect();
        let surface = nav.parentElement;
        while (surface && surface !== parent && getComputedStyle(surface).position !== 'sticky') surface = surface.parentElement;
        if (!surface || surface === parent) {
          surface = nav.parentElement;
          while (surface && surface !== parent && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
        }
        const drawn = surface && surface !== parent ? getComputedStyle(surface) : null;
        // libraryViews owns the document's horizontal gutter. Pin its full-width frame at the
        // toolbar's vertical position; using the measured inner left/width applies that gutter twice.
        fixedNav.current = { top: bounds.top - root.top, left: 0, width: root.width, surface: drawn ? {
          backgroundColor: drawn.backgroundColor,
          backdropFilter: drawn.backdropFilter,
          borderBottomColor: drawn.borderBottomColor,
          borderBottomWidth: drawn.borderBottomWidth,
          borderBottomStyle: drawn.borderBottomStyle,
          boxShadow: drawn.boxShadow,
        } : {} };
      }
    }
    outgoing.current = active ? previous : null;
    transition.current = { request, direction: sectionDirection(order.indexOf(view), order.indexOf(previous.view)), active };
  }
  current.current = { request, view, host };
  const complete = useCallback(() => {
    outgoing.current = null; fixedNav.current = null; transition.current.active = false; refresh(value => value + 1);
    const tab = restoreTab.current;
    restoreTab.current = '';
    if (tab) requestAnimationFrame(() => focusElement(`vela-library-view-${tab}`));
  }, []);
  // Natively the slide ends the transition when it finishes: a timer ran out first whenever the
  // JS thread was busy drawing the new view, and the scene was left where the slide had got to.
  useLayoutEffect(() => {
    if (!transition.current.active || still || Platform.OS === 'web') return;
    const direction = transition.current.direction;
    const slide = sectionSlide(incomingOffset, outgoingOffset, direction, host.viewport.width);
    slide.start(({ finished }) => { if (finished) complete(); });
    return () => { slide.stop(); incomingOffset.setValue(0); };
  }, [request, still, host.viewport.width, incomingOffset, outgoingOffset, complete]);
  useEffect(() => {
    if (Platform.OS !== 'web' && !still) {
      if (!outgoing.current && restoreTab.current) requestAnimationFrame(complete);
      return;
    }
    if (!outgoing.current) { if (restoreTab.current) requestAnimationFrame(complete); return; }
    const timer = setTimeout(complete, SECTION_SLIDE_MS);
    return () => clearTimeout(timer);
  }, [request, still, complete]);
  const scene = (sceneHost: SkinHost, isCurrent: boolean) => {
    const active = transition.current.active && !still;
    // Keep the outgoing view mounted through its slide. A TV Series drill-in also resets focus.
    return <SectionScene key={JSON.stringify([isCurrent ? request : outgoing.current?.request, series])} current={isCurrent}
      animated={active} direction={transition.current.direction} offset={isCurrent ? incomingOffset : outgoingOffset}>
      {draw ? draw(sceneHost, routeActive && isCurrent)
        : <SkinRoute host={sceneHost} node={node} openingFocus={series && sceneHost.env.library?.viewLoad !== 'ready' ? false : openingFocus} hideLibraryViews={!!fixedNav.current && active} />}
    </SectionScene>;
  };
  return <View ref={frame as never} style={{ flex: 1, overflow: 'hidden' }}>
    {outgoing.current && !still ? scene(outgoing.current.host, false) : null}
    {scene(host, true)}
    {fixedNav.current && transition.current.active && !still ? <View style={[{ position: 'absolute', top: fixedNav.current.top, left: fixedNav.current.left,
      width: fixedNav.current.width, zIndex: 20 }, fixedNav.current.surface as never]}><SkinLibraryViews host={host} /></View> : null}
  </View>;
}
