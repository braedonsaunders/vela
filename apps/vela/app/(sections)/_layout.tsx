import { rootBackLeavesApp, sectionBackNeedsHomeFallback } from '../../src/data/platform';
import { Navigator, useIsFocused, usePathname } from 'expo-router';
import { router } from '../../src/router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, findNodeHandle, Platform, View } from 'react-native';
import { useVelaState } from '@vela/core/react';
import { ScreenActive, SkinRoot, SkipToContent, type SkinHost } from '@vela/skin';
import { useVela } from '../../src/vela';
import { retainedHost } from '../../src/retained-host';
import Home from './index';
import Calendar from './calendar';
import { CALENDAR_DESTINATION } from '../../src/navigation';
import { LibrarySection } from './library/[id]';
import type { LibraryParams } from '../../src/browse/library-query';
import { FocusBoundary, SectionBodyFocus } from '@vela/skin/src/focus-boundary';
import { SectionFocusContext, SectionShellHostContext } from '../../src/section-focus';
import { SectionScene } from '../../src/section-scene';
import { SECTION_SLIDE_MS, sectionDirection, type SectionDirection } from '../../src/section-motion';
import { trimSectionCache } from '../../src/section-cache';
import { sectionBack, sectionReturnsHome, sectionRoute, sectionIsActive, switchSection, type SectionRoute as Section } from '../../src/section-route';
import { holdBack } from '@vela/skin/src/menu-key';
import { guidedTvFocus, isTvFocus, systemTvFocus, type TvFocusGuideRef } from '@vela/skin/src/tv-focus';
import { screenDestinationId } from '../../src/plugin-screens';
import { SurfaceToastLayer } from '../../src/surfaces';
import { PlaybackActivity } from '../../src/playback-activity';

export default function SectionsLayout() {
  // A skin change or host update must not replace the navigator that owns section history.
  return <Navigator><SectionsContent /></Navigator>;
}

function SectionsContent() {
  const { state, navigation } = Navigator.useContext();
  const activeRoute = state.routes[state.index];
  const pathname = usePathname();
  const navigationFocused = useIsFocused();
  const focused = sectionIsActive(pathname, navigationFocused, Platform.isTV);
  const section = useRef<Section>({ route: 'home', entry: 'home' });
  section.current = sectionRoute(activeRoute?.name, (activeRoute?.params as { id?: unknown } | undefined)?.id) ?? section.current;
  const vela = useVela();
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
  // A TV switches sections at once, as with Reduce Motion: the remote moves focus along the nav
  // and each press would otherwise start a slide over the last one.
  const [reducedMotionSetting, setReducedMotion] = useState(false);
  const reducedMotion = reducedMotionSetting || Platform.isTV;
  const libraries = host?.env.navigation ?? [];
  const key = `${section.current.route}:${section.current.entry}`;
  const order = section.current.route === 'home'
    ? 0
    : section.current.route === 'live'
      ? libraries.findIndex(library => library.kind === 'live') + 1 || libraries.length + 1
      : section.current.route === 'screen'
        ? libraries.findIndex(library => library.id === screenDestinationId(section.current.entry)) + 1 || libraries.length + 2
        // A library hidden from the navigation sorts after the listed ones, so Home is still back.
        : libraries.findIndex(library => library.id === (section.current.route === 'calendar' ? CALENDAR_DESTINATION : section.current.entry)) + 1 || libraries.length + 1;
  const previousOrder = useRef(order);
  const transition = useRef<{ key: string; direction: SectionDirection; animated: boolean }>({ key, direction: 1, animated: false });
  if (transition.current.key !== key) {
    transition.current = { key, direction: sectionDirection(order, previousOrder.current), animated: !reducedMotion && !Platform.isTV };
  }

  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReducedMotion);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    return () => subscription.remove();
  }, []);

  useLayoutEffect(() => {
    previousOrder.current = order;
  }, [key, order]);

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
  const [bodyFocus, setBodyFocus] = useState<number>();
  const bindBodyFocus = useCallback((guide: TvFocusGuideRef | null) => {
    setBodyFocus(guide ? findNodeHandle(guide) ?? undefined : undefined);
  }, []);
  // Keep alerts with page content so the shell's popovers and the navigator's dialogs draw above them.
  const content = useMemo(() => {
    const scenes = <SectionScenes key={session} focused={focused} sectionKey={key} reducedMotion={reducedMotion} transition={transition.current} />;
    const style = { flex: 1, overflow: 'hidden' as const };
    return <SurfaceToastLayer active={focused}>
      {isTvFocus()
        ? <FocusBoundary active={focused} guideRef={bindBodyFocus} style={style}>{scenes}</FocusBoundary>
        : <View style={style}>{scenes}</View>}
    </SurfaceToastLayer>;
  }, [session, focused, key, reducedMotion, transition.current, bindBodyFocus]);
  const framedHost = useMemo(() => shellHost ? { ...shellHost, children: content } : null, [shellHost, content]);
  // Skip to content comes before the shell's navigation, so it is the first tab stop.
  const drawn = framedHost && shell
    ? <SectionShellHostContext.Provider value={publishShellHost}>
        <ScreenActive.Provider value={focused}>
          <SkipToContent />
          <SectionBodyFocus.Provider value={bodyFocus}>
            <SkinRoot host={framedHost} node={shell} />
          </SectionBodyFocus.Provider>
        </ScreenActive.Provider>
      </SectionShellHostContext.Provider>
    : content;
  // Keep the navigator registered while the covered scene's effects are disconnected.
  return <PlaybackActivity route="(sections)">
    {framedHost && shell && guidedTvFocus()
      ? <FocusBoundary active={focused} style={{ flex: 1 }}>{drawn}</FocusBoundary>
      : drawn}
  </PlaybackActivity>;
}

/** Keep visited sections mounted; only the active and briefly outgoing scenes are visible. */
function SectionScenes({ focused, sectionKey, reducedMotion, transition }: {
  focused: boolean;
  sectionKey: string;
  reducedMotion: boolean;
  transition: { direction: SectionDirection; animated: boolean };
}) {
  const { state, descriptors } = Navigator.useContext();
  const route = state.routes[state.index];
  const libraryId = sectionKey.startsWith('library:') ? sectionKey.slice('library:'.length) : '';
  // Render data sections directly: Expo descriptors carry replaceable route identities
  // and navigation activity boundaries, which otherwise remount a revisited library.
  const current = libraryId
    ? <LibrarySection id={libraryId} params={(route?.params as { id?: string })?.id === libraryId ? route.params as LibraryParams : {}} />
    : sectionKey === 'home:home' ? <Home /> : sectionKey === 'calendar:calendar' ? <Calendar /> : route ? descriptors[route.key]?.render() : null;
  const retained = useRef(new Map<string, { key: string; content: ReactNode }>());
  const last = useRef<{ key: string; content: ReactNode } | null>(null);
  const outgoing = useRef<{ key: string; content: ReactNode } | null>(null);
  const [, refresh] = useState(0);
  if (route && last.current?.key !== sectionKey) {
    outgoing.current = reducedMotion || Platform.isTV ? null : last.current;
    last.current = { key: sectionKey, content: current };
  } else if (route) {
    last.current = { key: sectionKey, content: current };
  }
  useEffect(() => {
    if (!outgoing.current) return;
    const timer = setTimeout(() => {
      outgoing.current = null;
      refresh(value => value + 1);
    }, SECTION_SLIDE_MS);
    return () => clearTimeout(timer);
  }, [sectionKey, reducedMotion]);
  if (last.current) retained.current.set(sectionKey, last.current);
  if (Platform.OS === 'android' && !Platform.isTV) trimSectionCache(retained.current, sectionKey, outgoing.current?.key);
  const scenes = [...retained.current.values()];
  return (
    <View style={{ flex: 1 }}>
      {scenes.map(scene => {
        const isCurrent = scene.key === sectionKey;
        const visible = isCurrent || scene.key === outgoing.current?.key;
        return (
          <SectionScene
            key={scene.key}
            testID={`section-${scene.key}`}
            current={isCurrent}
            visible={visible}
            animated={transition.animated && !reducedMotion}
            direction={transition.direction}
            transitionKey={sectionKey}
          >
            <SectionFocusContext.Provider value={focused && isCurrent}>
              {scene.content}
            </SectionFocusContext.Provider>
          </SectionScene>
        );
      })}
    </View>
  );
}
