import { createContext, useEffect, useRef, type Ref } from 'react';
import { TVFocusGuideView, View, type ViewProps } from 'react-native';
import { tvFocus, type TvFocusGuideRef } from './tv-focus';

/** Native destination for Down from the shell's overflow trigger. */
export const SectionBodyFocus = createContext<number | undefined>(undefined);

type Props = Omit<ViewProps, 'safePadding'> & {
  active: boolean;
  guideRef?: Ref<TvFocusGuideRef>;
  enterWhenReady?: boolean;
  /** Keep directional focus inside a modal while it is active. */
  trap?: boolean;
  /** Whether a guided focus host should enter this boundary as a group. */
  entered?: boolean;
};

/** Keeps a retained page's native focus environment stable as the page is covered and uncovered. */
export function FocusBoundary({ active, enterWhenReady = false, entered: guided = true, trap = false, guideRef, ...props }: Props) {
  const guide = useRef<TvFocusGuideRef>(null);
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
  const common = { ...props, collapsable: false, pointerEvents: active ? 'auto' as const : 'none' as const };
  if (!usesGuide) return <View {...common} />;
  // Keep autoFocus stable. The native guide is reconciled on layout, which can be unchanged
  // when a retained page returns. Switching only selectability preserves its attachment.
  const trapped = active && trap;
  return <TVFocusGuideView ref={guideRef ?? guide} {...common} autoFocus focusable={active}
    trapFocusUp={trapped} trapFocusDown={trapped} trapFocusLeft={trapped} trapFocusRight={trapped} />;
}
