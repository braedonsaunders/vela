import { createContext, useCallback, useEffect, useRef, type ComponentRef, type Ref } from 'react';
import { findNodeHandle, Platform, TVFocusGuideView, View, type ViewProps } from 'react-native';
import type { Focusable } from './escape';
import { checkRouteFocusOnEntry } from './route-focus-recovery';
import { routeFocusRecovery, tvFocus, type TvFocusGuideRef } from './tv-focus';

/** Native destination for Down from the shell's navigation into the active section. */
export const SectionBodyFocus = createContext<number | undefined>(undefined);
/** A section with a stable entry control can give Down an explicit destination. */
export const SectionBodyEntry = createContext<Focusable | null>(null);
export const RegisterSectionEntry = createContext<((target: Focusable | null) => void) | null>(null);

/** A skin can supply the route's preferred control inside its focus boundary. */
export const PreferredRouteFocus = createContext<((target: number | undefined) => void) | null>(null);

type Props = Omit<ViewProps, 'safePadding'> & {
  active: boolean;
  /** Changes when a retained boundary switches to another route. */
  routeKey?: string;
  /** How long an outgoing native scene stays visible. */
  routeTransitionMs?: number;
  guideRef?: Ref<TvFocusGuideRef>;
  enterWhenReady?: boolean;
  /** Keep directional focus inside a modal while it is active. */
  trap?: boolean;
  /** Whether a guided focus host should enter this boundary as a group. */
  entered?: boolean;
};

/** Keeps a retained page's native focus environment stable as the page is covered and uncovered. */
export function FocusBoundary({ active, enterWhenReady = false, entered: guided = true, trap = false, guideRef, routeKey, routeTransitionMs = 0, ...props }: Props) {
  const guide = useRef<TvFocusGuideRef>(null);
  const bindGuide = useCallback((target: TvFocusGuideRef | null) => {
    guide.current = target;
    if (typeof guideRef === 'function') return guideRef(target);
    if (guideRef) guideRef.current = target;
  }, [guideRef]);
  const view = useRef<ComponentRef<typeof View>>(null);
  const preferred = useRef<number | undefined>(undefined);
  const setPreferred = useRef((target: number | undefined) => { preferred.current = target; }).current;
  const entered = useRef(false);
  const mode = tvFocus();
  const guidedTV = mode === 'guided';
  const usesGuide = mode === 'system' || (guidedTV && guided);
  useEffect(() => {
    if (!guidedTV || !usesGuide || !active || !enterWhenReady || entered.current) return;
    // A slow catalogue response can outlive the skin's opening-focus window. Blocking the
    // covered route does not clear its already focused child; explicitly enter the new guide.
    // Do this once: Back must restore the opener, rather than restarting at the first control.
    const frame = requestAnimationFrame(() => {
      entered.current = true;
      guide.current?.requestTVFocus?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [guidedTV, usesGuide, active, enterWhenReady]);
  const recover = routeFocusRecovery();
  useEffect(() => {
    if (!recover || routeKey === undefined) return;
    return checkRouteFocusOnEntry(active, routeTransitionMs, (delay, check) => {
      let frame: number | undefined;
      const nextFrame = () => { frame = requestAnimationFrame(check); };
      const timer = delay > 0 ? setTimeout(nextFrame, delay) : undefined;
      if (timer === undefined) nextFrame();
      return () => {
        clearTimeout(timer);
        if (frame !== undefined) cancelAnimationFrame(frame);
      };
    }, settled => {
      const scope = findNodeHandle(guide.current ?? view.current);
      if (scope != null) recover(scope, preferred.current ?? null, settled);
    });
  }, [active, recover, routeKey, routeTransitionMs]);
  const common = {
    ...props,
    collapsable: false,
    pointerEvents: active ? 'auto' as const : 'none' as const,
    ...(Platform.OS === 'web' ? {} : {
      accessibilityElementsHidden: !active || props.accessibilityElementsHidden,
      importantForAccessibility: active ? props.importantForAccessibility : 'no-hide-descendants' as const,
      'aria-hidden': !active || props['aria-hidden'],
    }),
  };
  const content = routeKey === undefined ? props.children
    : <PreferredRouteFocus.Provider value={setPreferred}>{props.children}</PreferredRouteFocus.Provider>;
  if (!usesGuide) return <View ref={view} {...common}>{content}</View>;
  // Keep autoFocus stable. The native guide is reconciled on layout, which can be unchanged
  // when a retained page returns. Switching only selectability preserves its attachment.
  const trapped = active && trap;
  return <TVFocusGuideView ref={bindGuide} {...common} autoFocus focusable={active}
    trapFocusUp={trapped} trapFocusDown={trapped} trapFocusLeft={trapped} trapFocusRight={trapped}>{content}</TVFocusGuideView>;
}
