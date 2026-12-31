import { rootBackLeavesApp, sectionBackNeedsHomeFallback } from '../../src/data/platform';
import { Navigator, useIsFocused, usePathname } from 'expo-router';
import { router } from '../../src/router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Dimensions, findNodeHandle, Platform, View } from 'react-native';
import { useVelaState } from '@vela/core/react';
import { ScreenActive, SkinRoot, SkipToContent, useLiveContext, type SkinHost } from '@vela/skin';
import { useSideInsets, useVela } from '../../src/vela';
import { retainedHost } from '../../src/retained-host';
import Home from './index';
import Calendar from './calendar';
import { LiveSection, type LiveParams } from './live';
import { CALENDAR_DESTINATION } from '../../src/navigation';
import { LibrarySection } from './library/[id]';
import type { LibraryParams } from '../../src/browse/library-query';
import { FocusBoundary, RegisterSectionEntry, SectionBodyEntry, SectionBodyFocus } from '@vela/skin/src/focus-boundary';
import { DismissScope, SectionPressScope, type Focusable } from '@vela/skin/src/escape';
import { sectionBodyGuide, sectionGuideAcceptsFocus } from '@vela/skin/src/section-focus-guides';
import { SectionCurrentContext, SectionFocusContext, SectionShellHostContext } from '../../src/section-focus';
import { SectionEntries } from '../../src/section-entries';
import { sectionNavigation, type SectionAxis } from '@vela/skin/src/section-navigation';
import { liteRender } from '@vela/skin/src/device-tier';
import { SectionScene } from '../../src/section-scene';
import { SECTION_SLIDE_MS, sectionDirection, slideSection, type SectionDirection } from '../../src/section-motion';
import { appDeviceFacts } from '../../src/render-tier';
import { LIVE_GUIDE_SECTION, recentSectionLimit, trimSectionCache } from '../../src/section-cache';
import { sectionBack, sectionReturnsHome, sectionRoute, sectionIsActive, switchSection, type SectionRoute as Section } from '../../src/section-route';
import { holdBack } from '@vela/skin/src/menu-key';
import { guidedTvFocus, isTvFocus, systemTvFocus, type TvFocusGuideRef } from '@vela/skin/src/tv-focus';
import { screenDestinationId } from '../../src/plugin-screens';
import { SurfaceToastLayer } from '../../src/surfaces';
import { SidewaysGuideMenu, useSidewaysGuideMenu } from '@vela/skin/src/widgets/guide/shell-menu';
import { PlaybackActivity } from '../../src/playback-activity';

interface SectionTransition {
  key: string;
  direction: SectionDirection;
  axis: SectionAxis;
  animated: boolean;
}

export default function SectionsLayout() {
  // A skin change or host update must not replace the navigator that owns section history.
  return <Navigator><SectionsContent /></Navigator>;
}

function SectionsContent() {
  const retainGuide = useLiveContext()?.GuideSurface?.retainWhileCovered === true;
  const { state, navigation } = Navigator.useContext();
  const activeRoute = state.routes[state.index];
  const pathname = usePathname();
  const navigationFocused = useIsFocused();
  const focused = sectionIsActive(pathname, navigationFocused, Platform.isTV);
  const section = useRef<Section>({ route: 'home', entry: 'home' });
  section.current = sectionRoute(activeRoute?.name, (activeRoute?.params as { id?: unknown } | undefined)?.id) ?? section.current;
  const vela = useVela();
  const { backgroundColor: backingColor } = useSideInsets();
  const routeHost = vela.host(section.current.route, section.current.entry);
  const [pageHost, setPageHost] = useState<SkinHost | null>(null);
  const publishShellHost = useCallback((page: SkinHost, active: boolean) => {
    setPageHost(current => active ? page : current === page ? null : current);
  }, []);
  const host = routeHost?.env.small && pageHost?.env.route === section.current.route
    && pageHost.env.section === section.current.entry ? pageHost : routeHost;
  const held = useRef(host);
  held.current = retainedHost(held.current, host, focused);
  const shellHost = held.current;
  const shell = shellHost?.doc.shell;
  const guideMenu = useSidewaysGuideMenu(focused && section.current.route === 'live', shellHost?.env, Dimensions.get('screen'));
  const reducedMotion = !shellHost || shellHost.env.still || liteRender();
  const nav = shellHost && sectionNavigation(shell, shellHost.env);
  const libraries = host?.env.navigation ?? [];
  const key = `${section.current.route}:${section.current.entry}`;
  // Library positions start at one. Reserve zero for Live on rails that place it right after Home.
  const order = section.current.route === 'home'
    ? -1
    : section.current.route === 'live'
      ? nav?.liveFirst ? 0 : libraries.findIndex(library => library.kind === 'live') + 1 || libraries.length + 1
      : section.current.route === 'screen'
        ? libraries.findIndex(library => library.id === screenDestinationId(section.current.entry)) + 1 || libraries.length + 2
        // A library hidden from the navigation sorts after the listed ones, so Home is still back.
        : libraries.findIndex(library => library.id === (section.current.route === 'calendar' ? CALENDAR_DESTINATION : section.current.entry)) + 1 || libraries.length + 1;
  const previousOrder = useRef(order);
  // Capture the axis on a section change so crossing a breakpoint alone never starts a slide.
  const axis = nav?.axis ?? 'x';
  const transition = useRef<SectionTransition>({ key, direction: 1, axis, animated: false });
  if (transition.current.key !== key) {
    transition.current = { key, direction: sectionDirection(order, previousOrder.current), axis, animated: slideSection(transition.current.key, key, reducedMotion) };
  }

  useLayoutEffect(() => {
    previousOrder.current = order;
  }, [key, order]);

  const shownSection = useRef(key);
  useEffect(() => {
    if (!focused) return;
    const previous = shownSection.current;
    shownSection.current = key;
    if (key === 'home:home' && previous !== key) void vela.store.home.refresh('ambient');
  }, [focused, key, vela.store]);

  // Retained section pages can be drawn without a mounted route descriptor. Pop the
  // section stack directly so Back can reach the previous page from any focused control.
  const back = focused ? sectionBack(state.routes, state.index) : null;
  const popPage = isTvFocus() && back === 'back';
  const goHome = back === 'home' && sectionReturnsHome(section.current.route, {
    systemTv: systemTvFocus(),
    guidedTvNeedsFallback: guidedTvFocus() && sectionBackNeedsHomeFallback,
    backLeavesApp: rootBackLeavesApp,
  });
  useEffect(() => {
    if (popPage) return holdBack(() => {
      navigation.dispatchSync({ type: 'POP', target: state.key, payload: { count: 1 } });
      return true;
    }, { route: true });
    if (goHome) return holdBack(() => {
      switchSection(options => router.dismissTo('/', options));
      return true;
    }, { fallback: true });
  }, [popPage, goHome, navigation, state.key]);

  const session = useVelaState(state => state.auth.revision);
  // Each retained scene registers its own guide; only the active scene's guide is the
  // SectionBodyFocus destination, so Down can never recall a target in a hidden scene.
  const guides = useRef(new Map<string, TvFocusGuideRef>());
  const retainFocusTarget = retainGuide && section.current.route === 'live';
  const sceneFacts = useRef({ focused, key, retainFocusTarget });
  sceneFacts.current = { focused, key, retainFocusTarget };
  const sectionPressScope = useCallback(() => sceneFacts.current.focused, []);
  const [bodyFocus, setBodyFocus] = useState<number>();
  const [entries] = useState(() => new SectionEntries<Focusable>());
  const publishBodyFocus = useCallback(() => {
    const guide = sectionBodyGuide(guides.current, {
      focused: sceneFacts.current.focused || sceneFacts.current.retainFocusTarget,
      activeKey: sceneFacts.current.key,
    });
    setBodyFocus(guide ? findNodeHandle(guide) ?? undefined : undefined);
  }, []);
  const bindSceneGuide = useCallback((sceneKey: string, guide: TvFocusGuideRef | null) => {
    if (guide) guides.current.set(sceneKey, guide);
    else guides.current.delete(sceneKey);
    publishBodyFocus();
  }, [publishBodyFocus]);
  useEffect(publishBodyFocus, [focused, key, session, retainFocusTarget, publishBodyFocus]);
  // Keep alerts with page content so the shell's popovers and the navigator's dialogs draw above them.
  const content = useMemo(() => {
    const scenes = <SectionScenes key={session} focused={focused} sectionKey={key} fullWidth={!!shell} reducedMotion={reducedMotion} transition={transition.current} guideBinder={bindSceneGuide} entryBinder={entries.set} />;
    const style = { flex: 1, overflow: 'hidden' as const };
    return <SurfaceToastLayer active={focused}>
      <View style={style}>{scenes}</View>
    </SurfaceToastLayer>;
  }, [session, focused, key, reducedMotion, transition.current, bindSceneGuide, entries, shell]);
  const framedHost = useMemo(() => shellHost ? { ...shellHost, children: content } : null, [shellHost, content]);
  // Skip to content comes before the shell's navigation, so it is the first tab stop.
  const drawn = framedHost && shell
    ? <SectionShellHostContext.Provider value={publishShellHost}>
        <ScreenActive.Provider value={focused}>
          {!guideMenu.pageOnly && <SkipToContent />}
          <SectionBodyFocus.Provider value={retainFocusTarget && !focused ? undefined : bodyFocus}>
            <SectionEntry entries={entries} sceneKey={focused ? key : null}>
              <SectionPressScope.Provider value={retainGuide ? sectionPressScope : undefined}>
                <SidewaysGuideMenu.Provider value={guideMenu}>
                  <DismissScope open={guideMenu.open} dismiss={guideMenu.dismiss}>
                    <SkinRoot host={framedHost} node={shell} backingColor={backingColor} fullWidthSection pageOnly={guideMenu.pageOnly} />
                  </DismissScope>
                </SidewaysGuideMenu.Provider>
              </SectionPressScope.Provider>
            </SectionEntry>
          </SectionBodyFocus.Provider>
        </ScreenActive.Provider>
      </SectionShellHostContext.Provider>
    : content;
  // Keep the navigator registered while the covered scene's effects are disconnected.
  return <PlaybackActivity route="(sections)" retain={retainGuide && section.current.route === 'live'}>
    {guidedTvFocus()
      ? <FocusBoundary active={focused} routeKey={key} routeTransitionMs={transition.current.animated ? SECTION_SLIDE_MS : 0}
          style={{ flex: 1 }}>{drawn}</FocusBoundary>
      : Platform.OS === 'web' ? drawn : <View style={{ flex: 1 }} accessibilityElementsHidden={!focused}
          importantForAccessibility={focused ? 'auto' : 'no-hide-descendants'} aria-hidden={!focused}>{drawn}</View>}
  </PlaybackActivity>;
}

/** Only the header reads a scene's entry control, so a scene that registers one does not redraw the section. */
function SectionEntry({ entries, sceneKey, children }: { entries: SectionEntries<Focusable>; sceneKey: string | null; children: ReactNode }) {
  const read = () => sceneKey === null ? null : entries.get(sceneKey);
  return <SectionBodyEntry.Provider value={useSyncExternalStore(entries.subscribe, read, read)}>{children}</SectionBodyEntry.Provider>;
}

/** Retain a bounded set of scenes. Only the active and briefly outgoing scenes are visible. */
function SectionScenes({ focused, sectionKey, fullWidth, reducedMotion, transition, guideBinder, entryBinder }: {
  focused: boolean;
  sectionKey: string;
  fullWidth: boolean;
  reducedMotion: boolean;
  transition: SectionTransition;
  guideBinder: (sceneKey: string, guide: TvFocusGuideRef | null) => void;
  entryBinder: (sceneKey: string, target: Focusable | null) => void;
}) {
  const { state, descriptors } = Navigator.useContext();
  const route = state.routes[state.index];
  const libraryId = sectionKey.startsWith('library:') ? sectionKey.slice('library:'.length) : '';
  // Render data sections directly: Expo descriptors carry replaceable route identities
  // and navigation activity boundaries, which otherwise remount a revisited library.
  const current = libraryId
    ? <LibrarySection id={libraryId} params={(route?.params as { id?: string })?.id === libraryId ? route.params as LibraryParams : {}} />
    : sectionKey === LIVE_GUIDE_SECTION ? <LiveSection params={route?.params as LiveParams | undefined} />
    : sectionKey === 'home:home' ? <Home /> : sectionKey === 'calendar:calendar' ? <Calendar /> : route ? descriptors[route.key]?.render() : null;
  const retained = useRef(new Map<string, { key: string; content: ReactNode }>());
  const last = useRef<{ key: string; content: ReactNode } | null>(null);
  const outgoing = useRef<{ key: string; content: ReactNode } | null>(null);
  const animated = transition.animated && !reducedMotion;
  const [, refresh] = useState(0);
  if (route && last.current?.key !== sectionKey) {
    outgoing.current = last.current;
    last.current = { key: sectionKey, content: current };
  } else if (route) {
    last.current = { key: sectionKey, content: current };
  }
  useLayoutEffect(() => {
    const leaving = outgoing.current;
    if (!leaving) return;
    const retire = () => {
      if (outgoing.current !== leaving) return;
      outgoing.current = null;
      refresh(value => value + 1);
    };
    if (animated) {
      const timer = setTimeout(retire, SECTION_SLIDE_MS);
      return () => clearTimeout(timer);
    }
    // With reduced motion the outgoing scene is hidden immediately. Keep it mounted through
    // the first painted frame so the visibility and focus handoff commits before eviction.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(retire); });
    return () => cancelAnimationFrame(frame);
  }, [sectionKey, animated]);
  if (last.current) retained.current.set(last.current.key, last.current);
  trimSectionCache(retained.current, sectionKey, outgoing.current?.key, recentSectionLimit(appDeviceFacts()));
  // Keep native child order independent of LRU order so revisits do not move mounted guides.
  const scenes = [...retained.current.keys()].sort().map(key => retained.current.get(key)!);
  const { left, right } = useVela().safeArea;
  return (
    <View style={{ flex: 1 }}>
      {scenes.map(scene => {
        const isCurrent = scene.key === sectionKey;
        const visible = isCurrent || (animated && scene.key === outgoing.current?.key);
        return (
          <SectionScene
            key={scene.key}
            testID={`section-${scene.key}`}
            current={isCurrent}
            visible={visible}
            keepLayout={scene.key === LIVE_GUIDE_SECTION}
            animated={animated}
            direction={transition.direction}
            axis={transition.axis}
            transitionKey={sectionKey}
          >
            <SectionFocusBoundary sceneKey={scene.key} bind={guideBinder} bindEntry={entryBinder}
              active={sectionGuideAcceptsFocus(scene.key, { focused, activeKey: sectionKey, outgoingKey: outgoing.current?.key })}>
              <SectionCurrentContext.Provider value={isCurrent}>
                <SectionFocusContext.Provider value={focused && isCurrent}>
                  <ScreenActive.Provider value={focused && isCurrent}>
                  {!fullWidth || scene.key === 'home:home' ? scene.content
                    : <View style={{ flex: 1, paddingLeft: left, paddingRight: right }}>{scene.content}</View>}
                  </ScreenActive.Provider>
                </SectionFocusContext.Provider>
              </SectionCurrentContext.Provider>
            </SectionFocusBoundary>
          </SectionScene>
        );
      })}
    </View>
  );
}

function SectionFocusBoundary({ sceneKey, bind, bindEntry, active, children }: {
  sceneKey: string;
  bind: (sceneKey: string, guide: TvFocusGuideRef | null) => void;
  bindEntry: (sceneKey: string, target: Focusable | null) => void;
  active: boolean;
  children: ReactNode;
}) {
  const register = useCallback((target: Focusable | null) => bindEntry(sceneKey, target), [bindEntry, sceneKey]);
  const guideRef = useCallback((guide: TvFocusGuideRef | null) => bind(sceneKey, guide), [bind, sceneKey]);
  return <RegisterSectionEntry.Provider value={register}>
    <FocusBoundary active={active} guideRef={guideRef} style={{ flex: 1 }}>{children}</FocusBoundary>
  </RegisterSectionEntry.Provider>;
}
