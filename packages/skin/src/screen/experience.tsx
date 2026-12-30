// The host of an experience (docs/experiences.md): a library whose experience Vela builds in (`listen`)
// draws as its built-in documents. The shell (`vela:<experience>/shell`, a document per form factor,
// stays mounted) draws the page in view at its `children` slot; the page (`vela:<experience>/<page>`)
// is the one the address names (`?m=`, screen/experience-route.ts). A page's `navigate` to another
// page of the same experience moves the address; the rest leaves as any screen's actions do. Each
// page keeps its scroll by its key. The active skin's overrides of the experience apply to both
// (resolveScreenDocument). The app shows this only where the experience has a shell.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { FocusBoundary } from '../focus-boundary';
import { ScreenActive } from '../screen-active';
import type { SkinHost } from '../host';
import { canScrollSelectedPage, requestNavigationTop } from '../navigation-top';
import { usePageTop } from '../page-header';
import { builtinDocument, builtinHref, builtinScreenId } from '../resolve/builtin';
import type { TvFocusGuideRef } from '../tv-focus';
import { ScreenView, type ScreenAppActions, type ScreenDestination, type ScreenStateHandle } from './host';
import { HOME_PLACE, placeKey, showExperiencePage, type ExperiencePlace, type MountedExperiencePage } from './experience-route';

export interface ExperienceViewProps {
  experience: string;
  /** The library shown (the `library` param of the shell and every page). */
  libraryId: string;
  /** The page in view (from the address: placeOfAddress). */
  place: ExperiencePlace;
  /** Move to another page of the experience (the app writes the address: addressOfPlace). */
  go(place: ExperiencePlace, options?: { replace?: boolean }): void;
  host: SkinHost;
  active: boolean;
  actions: ScreenAppActions;
  /** Inline experience over content whose hosting route already supplies the header and scroll. */
  content?: ReactNode;
  /** A bounded page supplies this at its children slot and owns its own scrolling. */
  pageHeader?: ReactNode;
  /** Drawn when the experience has no shell (or the page none and no home): the app's fallback. */
  missing?: ReactNode;
  /** Keep the last in-shell page mounted and wrap each page in its own experience context. */
  retainPage?(place: ExperiencePlace, page: ReactNode): ReactNode;
  /** The shell document's local state for app code: `shell.current?.toggle('queue', { clear: ['sound'] })`. */
  shell?: MutableRefObject<ScreenStateHandle | null>;
}

/** Whether Vela builds this experience in (it has a shell document). */
export const hasExperience = (experience: string): boolean => !!builtinDocument(builtinHref(experience, 'shell'));

/** The place drawn: the one asked for, or home when the experience has no such page. */
export function drawnPlace(experience: string, place: ExperiencePlace): ExperiencePlace {
  return builtinDocument(builtinHref(experience, place.page)) ? place : HOME_PLACE;
}

export function ExperienceView({ experience, libraryId, place: asked, go, host, active, actions, content, pageHeader, missing = null, retainPage, shell }: ExperienceViewProps) {
  const screen = builtinScreenId(experience);
  const place = drawnPlace(experience, asked);
  const key = placeKey(place);
  const [history, setHistory] = useState(() => {
    const current = { place, instance: 0, scrollAddress: key };
    return { current, pages: [current] as readonly MountedExperiencePage[] };
  });
  const replacements = useRef<string[]>([]);
  if (placeKey(history.current.place) !== key) {
    setHistory(showExperiencePage(history.pages, history.current, place, !!retainPage, replacements.current.includes(key)));
  }
  useLayoutEffect(() => {
    const at = replacements.current.lastIndexOf(key);
    replacements.current = at >= 0 ? replacements.current.slice(at + 1) : [];
  }, [key]);
  const replacePlace = useCallback((next: ExperiencePlace) => {
    if (placeKey(next) !== key) replacements.current.push(placeKey(next));
    go(next, { replace: true });
  }, [go, key]);
  // A navigate within the experience is a new address; setParams replaces the page's.
  const navigate = useCallback((to: ScreenDestination) => {
    if (to.kind === 'page' && (!to.screen || to.screen === screen)) {
      const next = { page: to.page || 'home', params: Object.fromEntries(Object.entries(to.params).filter(([name, v]) => name !== 'library' && typeof v === 'string')) };
      if (canScrollSelectedPage() && placeKey(next) === key) {
        requestNavigationTop();
        return;
      }
      replacements.current = [];
      go(next);
      return;
    }
    actions.navigate(to);
  }, [actions, go, key, screen]);
  const pageActions = useMemo<ScreenAppActions>(() => ({
    ...actions, navigate,
    setParams: params => replacePlace({ page: place.page, params: Object.fromEntries(Object.entries(params).filter(([name]) => name !== 'library')) }),
  }), [actions, navigate, replacePlace, place.page]);
  const shellParams = useMemo(() => ({ library: libraryId }), [libraryId]);
  const shellTarget = useMemo(() => ({ kind: 'screen' as const, id: screen, page: 'shell' }), [screen]);
  const inline = content !== undefined;
  const pageChildren = inline ? content : pageHeader;
  const pageHost = useMemo(() => pageChildren === undefined ? host : { ...host, children: pageChildren }, [pageChildren, host]);
  const pageFor = (entry: MountedExperiencePage) => (
    <ExperiencePage key={entry.instance} place={entry.place} experience={experience} libraryId={libraryId} host={pageHost}
      active={active} route={!inline && pageHeader === undefined} actions={actions} navigate={navigate} replacePlace={replacePlace}
      scrollAddress={entry.scrollAddress} rememberScroll={pageHeader === undefined} />
  );
  const page = retainPage ? (
    <View style={{ flex: 1 }}>
      {history.pages.map(entry => {
        const shown = entry === history.current;
        return (
          <RetainedPage key={entry.instance} shown={shown} active={active}>
            {retainPage(entry.place, pageFor(entry))}
          </RetainedPage>
        );
      })}
    </View>
  ) : pageFor(history.current);
  // The shell draws the page where its document puts the `children` slot.
  const shellHost = useMemo<SkinHost>(() => ({ ...host, children: page }), [host, page]);
  // The shell starts below the skin's navigation, wherever the skin draws it (overlay or in flow): the
  // inset is the host's, so every experience's shell gets it; the shell document adds its own space.
  const top = usePageTop(host);
  if (!hasExperience(experience)) return <>{missing}</>;
  const shellView = <ScreenView target={shellTarget} href={builtinHref(experience, 'shell')} params={shellParams} host={shellHost} active={active} actions={pageActions} route={false} handle={shell} />;
  if (inline) return shellView;
  return (
    <View pointerEvents="box-none" style={{ flex: 1, paddingTop: top }} testID="experience-shell">
      {shellView}
    </View>
  );
}

function ExperiencePage({ place, experience, libraryId, host, active, route, actions, navigate, replacePlace, scrollAddress, rememberScroll }: {
  place: ExperiencePlace; experience: string; libraryId: string; host: SkinHost;
  active: boolean; route: boolean; actions: ScreenAppActions; rememberScroll: boolean;
  navigate(to: ScreenDestination): void;
  replacePlace(next: ExperiencePlace): void;
  scrollAddress: string;
}) {
  const key = placeKey(place);
  const screen = builtinScreenId(experience);
  const target = useMemo(() => ({ kind: 'screen' as const, id: screen, page: place.page }), [screen, place.page]);
  // The route key compares params by value.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const params = useMemo(() => ({ ...place.params, library: libraryId }), [key, libraryId]);
  const pageActions = useMemo<ScreenAppActions>(() => ({
    ...actions, navigate,
    setParams: next => replacePlace({ page: place.page, params: Object.fromEntries(Object.entries(next).filter(([name]) => name !== 'library')) }),
  }), [actions, navigate, replacePlace, place.page]);
  return <ScreenView target={target} href={builtinHref(experience, place.page)} params={params} host={host}
    active={active} route={route} actions={pageActions} scrollKey={rememberScroll ? `${experience}:${libraryId}:${scrollAddress}` : undefined} />;
}

function RetainedPage({ shown, active, children }: { shown: boolean; active: boolean; children: ReactNode }) {
  const guide = useRef<TvFocusGuideRef>(null);
  const wasCovered = useRef(false);
  useEffect(() => {
    if (!shown) {
      wasCovered.current = true;
      return;
    }
    if (!active || !wasCovered.current) return;
    const frame = requestAnimationFrame(() => {
      wasCovered.current = false;
      guide.current?.requestTVFocus?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [shown, active]);
  // Preserve the covered page's layout and native focus memory while it is off screen.
  return (
    <FocusBoundary guideRef={guide} active={shown && active}
      accessibilityElementsHidden={!shown} importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[StyleSheet.absoluteFill, { opacity: shown ? 1 : 0 }]}>
      <ScreenActive.Provider value={shown && active}>{children}</ScreenActive.Provider>
    </FocusBoundary>
  );
}
