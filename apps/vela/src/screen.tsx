import { sheetScale } from '@vela/skin/src/tv-scale';
import { useSearchReturn } from './search-return';
import { retainedHost } from './retained-host';
// One route drawn by the active document: the shell's tree around the route's tree. A document
// that fails to resolve says so; nothing half-draws. A route with a page model of its own (a
// library, a collection) adds it to the host with `page`.
import { useIsFocused, usePathname } from 'expo-router';
import { useCallback, useContext, useDeferredValue, useEffect, useMemo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Platform, ScrollView, Text, View } from 'react-native';
import { ScreenActive, SkinRoot, SkinRoute, SkinLibraryViews, SkipToContent, focusElement, useReturnFocus, type RouteName, type SkinHost } from '@vela/skin';
import type { RNode } from '@vela/skin/src/resolve';
import { viewerPressedSince } from '@vela/skin/src/route-focus';
import { guidedTvFocus } from '@vela/skin/src/tv-focus';
import { LibraryBackRegion } from '@vela/skin/src/widgets/library/back';
import { useVela } from './vela';
import { FocusBoundary } from './focus-boundary';
import { documentIsVisible } from './visible-route';
import { SectionShellHostContext, useSectionFocus } from './section-focus';
import { SectionScene, sectionSlide } from './section-scene';
import { SECTION_SLIDE_MS, sectionDirection, type SectionDirection } from './section-motion';
import { msg } from '@vela/core';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { holdForDrawing } from '@vela/skin/src/launch-signal';
import { ModalRouteFrame } from './modal-route';

export { DetailSystemBars } from './modal-route';

interface Props {
  route: RouteName;
  entry: string;
  openingTitleReadPending?: boolean;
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
  /** The title route already knows this entry belongs to the series layout. */
  seriesTitle?: boolean;
  /** A tree drawn in place of the document's own for the route. */
  node?: RNode;
  /** Drawn first in the route's own scroll, before the document's nodes. */
  lead?: ReactNode;
}

export function DocumentScreen({ route, entry, library, page, sharedShell = false, node, wrap, libraryScene, libraryOpeningFocus, initialTVFocus, seriesTitle, openingTitleReadPending, lead }: Props) {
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
  useSearchReturn(vela.store, route === 'search' && isCurrent, host?.env.query);
  // A section coming back shows what it held at once, and catches up with the live host in a
  // deferred (interruptible) render: redrawing its whole tree before the switch could paint held
  // the click for most of a second. A section's first draw is deferred the same way, so the shell
  // and the slide start at once and the page draws without a long task.
  const settled = useDeferredValue(isCurrent);
  const drawn = useDeferredValue(true, !sharedShell);
  const held = useRef(host);
  const contentHost = retainedHost(held.current, host, isCurrent && settled);
  useLayoutEffect(() => { held.current = contentHost; }, [contentHost]);
  const publishShellHost = useContext(SectionShellHostContext);
  // LibraryState's wrapper/actions are recreated on render. Publish only when the base host or
  // memoized page model changes, so publishing into the shell cannot trigger itself again.
  const shellHost = useMemo(() => host, [app, host?.env.library]);
  useLayoutEffect(() => {
    if (!sharedShell || !isCurrent || !shellHost || !publishShellHost) return;
    publishShellHost(shellHost, true);
    return () => publishShellHost(shellHost, false);
  }, [sharedShell, isCurrent, shellHost, publishShellHost]);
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
  const detail = contentHost?.env.detail;
  const kind = detail?.title[0]?.kind;
  const prepareTitle = route === 'title' && openingTitleReadPending !== undefined;
  const sharedTitle = route === 'title' && (seriesTitle || detail?.pluginContainer || kind === 'show' || kind === 'season');
  const doc = contentHost?.doc;
  const tree = node ?? (sharedTitle ? doc?.seriesTitle : doc?.routes[route]);
  if (vela.docError) {
    const scale = sheetScale(vela.viewport.height, vela.viewport.tvInterfaceSize);
    const copy = <Text accessibilityRole="alert" style={{ color: '#f5f1e9', fontSize: 18 * scale }}>{vela.docError}</Text>;
    if (vela.viewport.tvInterfaceSize !== undefined) return <ScrollView
      contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 32 * scale }}>
      {copy}
    </ScrollView>;
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>{copy}</View>;
  }
  if (sharedShell && (!drawn || !contentHost)) {
    return <SectionSkeleton host={host} />;
  }
  if (!host || !contentHost || !tree) return <View style={{ flex: 1 }} />;
  const content = route === 'library' ? <LibraryScenes host={contentHost} node={tree} openingFocus={libraryOpeningFocus}
    draw={libraryScene} active={isCurrent} /> : <SkinRoute host={contentHost} node={tree} searchEntry={route === 'search'} lead={lead} prepareTitle={prepareTitle}
      openingTitleReadPending={openingTitleReadPending} />;
  const shell = route === 'title' || route === 'person' || sharedShell ? undefined : doc?.shell;
  const mainId = `vela-main-${route}-${library ?? 'all'}`.replace(/[^a-z0-9_-]/gi, '-');
  const main = <View nativeID={mainId} accessibilityRole={Platform.OS === 'web' ? 'main' as never : undefined} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})} style={{ flex: 1 }}>{wrap ? wrap(content, contentHost, isCurrent) : content}</View>;
  // The transparent navigator modal fills the viewport, including the section shell's header.
  // Keep the scrim outside the skin's scrolling/frame geometry on web and native hosts alike.
  if (modal) return (
    <ModalRouteFrame active={isCurrent} still={host.env.still} entry={entry} ready={host.env.load === 'ready'}
      enterWhenReady={!prepareTitle && !initialTVFocus?.length}>
      {content}
    </ModalRouteFrame>
  );
  // Activity reaches the page's moving parts (motion, in-view checks, Escape scopes) in the same
  // deferred render: telling a whole retained section at once held the switch's first frame.
  return (
    <ScreenActive.Provider value={settled}>
      {/* On TV a covered screen (home under a title page, a section behind another) takes no focus. */}
      <FocusBoundary active={isCurrent} routeKey={sharedShell ? undefined : `${route}:${entry}`} entered={false} style={{ flex: 1 }}>
        {/* A shared section shell draws its own first, before its navigation. */}
        {!sharedShell && <SkipToContent target={mainId} />}
        {shell ? <SkinRoot host={{ ...host, children: main }} node={shell} /> : main}
      </FocusBoundary>
    </ScreenActive.Provider>
  );
}

/** First frame of a section that has no retained view yet. */
function SectionSkeleton({ host }: { host: SkinHost | null }) {
  // Under the launch ident this stand-in is never the first thing seen.
  useLayoutEffect(() => holdForDrawing(), []);
  const ui = resolveUi(host?.doc.document.ui);
  const bone = { backgroundColor: ui.skeleton, borderRadius: 8 };
  return <View testID="section-skeleton" pointerEvents="none" accessible accessibilityRole="progressbar"
    accessibilityLabel={msg('ui.findingTitles')}
    style={{ flex: 1, justifyContent: 'center', paddingHorizontal: '7%', gap: 18, backgroundColor: ui.page }}>
    <View style={[bone, { width: '40%', height: 34 }]} />
    <View style={[bone, { width: '60%', height: 16 }]} />
    <View style={{ flexDirection: 'row', gap: 16, marginTop: 20 }}>
      {[0, 1, 2, 3].map(index => <View key={index} style={[bone, { flex: 1, aspectRatio: 16 / 9 }]} />)}
    </View>
  </View>;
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
  const restoreTab = useRef<{ id: string; opener: Element; request: string } | null>(null);
  const [, refresh] = useState(0);
  if (current.current.request !== request) {
    const previous = current.current;
    const active = !still && previous.view !== view;
    const pinned = fixedNav.current;
    fixedNav.current = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const selected = document.activeElement;
      restoreTab.current = selected?.getAttribute('role') === 'tab'
        ? { id: host.env.library?.tabId ?? view, opener: selected, request }
        : null;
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
    restoreTab.current = null;
    if (tab) requestAnimationFrame(() => {
      if (current.current.request !== tab.request) return;
      const doc = tab.opener.ownerDocument;
      const focused = doc.activeElement;
      // Reclaim focus from the old tab, or from the body if that tab was removed.
      // A viewer who already reached another control keeps their focus there.
      if (focused === tab.opener || (focused === doc.body && !tab.opener.isConnected)) {
        focusElement(`vela-library-view-${tab.id}`);
      }
    });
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
  const pinNav = !!fixedNav.current && host.env.load !== 'failed' && transition.current.active && !still;
  const scene = (sceneHost: SkinHost, isCurrent: boolean) => {
    const active = transition.current.active && !still;
    // Keep the outgoing view mounted through its slide. A TV Series drill-in also resets focus.
    return <SectionScene key={JSON.stringify([isCurrent ? request : outgoing.current?.request, series])} current={isCurrent}
      animated={active} direction={transition.current.direction} offset={isCurrent ? incomingOffset : outgoingOffset}>
      {draw ? draw(sceneHost, routeActive && isCurrent)
        : <SkinRoute host={sceneHost} node={node} openingFocus={series && sceneHost.env.library?.viewLoad !== 'ready' ? false : openingFocus} hideLibraryViews={pinNav} />}
    </SectionScene>;
  };
  return <View ref={frame as never} style={{ flex: 1, overflow: 'hidden' }}>
    <LibraryBackRegion active={routeActive}>
      {outgoing.current && !still ? scene(outgoing.current.host, false) : null}
      {scene(host, true)}
      {fixedNav.current && pinNav ? <View style={[{ position: 'absolute', top: fixedNav.current.top, left: fixedNav.current.left,
        width: fixedNav.current.width, zIndex: 20 }, fixedNav.current.surface as never]}><SkinLibraryViews host={host} /></View> : null}
    </LibraryBackRegion>
  </View>;
}
