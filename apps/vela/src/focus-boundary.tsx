import { useEffect, useRef } from 'react';
import { TVFocusGuideView, View, type ViewProps } from 'react-native';
import { tvFocus, type TvFocusGuideRef } from '@vela/skin/src/tv-focus';

type Props = Omit<ViewProps, 'safePadding'> & {
  active: boolean;
  enterWhenReady?: boolean;
  /** Keep directional focus inside a modal while it is active. */
  trap?: boolean;
  /** Non-tvOS TV hosts: the boundary is a guide that is entered (a page or modal). Off, keeps a plain view. */
  entered?: boolean;
};

/** pointerEvents only gates touch: a covered route must also leave the TV focus engine. On tvOS a
 * plain view stays focusable whatever its pointerEvents (react-native-tvos answers YES to
 * isUserInteractionEnabled for any view but a focus guide), so a covered home or title page kept
 * the remote's presses under the page or player above it. A focus guide that is not focusable takes
 * its whole subtree out; an active route is a plain view again (see below), so its own focus
 * requests stand. */
export function FocusBoundary({ active, enterWhenReady = false, entered: guided = true, trap = false, ...props }: Props) {
  const guide = useRef<TvFocusGuideRef>(null);
  const entered = useRef(false);
  const mode = tvFocus();
  const appleTV = mode === 'system';
  const guidedTV = mode === 'guided';
  useEffect(() => {
    if (!guidedTV || !active || !enterWhenReady || entered.current) return;
    // A slow catalogue response can outlive the skin's opening-focus window. Blocking the
    // covered route does not clear its already focused child; explicitly enter the new guide.
    // Do this once: Back must restore the opener, rather than restarting at the first control.
    const frame = requestAnimationFrame(() => {
      entered.current = true;
      guide.current?.requestTVFocus?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [guidedTV, active, enterWhenReady]);
  // tvOS: a covered route's guide is a UIFocusGuide that is not selectable, which takes its whole
  // subtree out of the focus engine. Uncovered, react-native-tvos drops the guide only when the view
  // is laid out again (handleFocusGuide runs from updateLayoutMetrics, not from a prop change), so
  // a page that came back the same size kept refusing focus: after See all or search, Back put
  // focus on the opener and no press could leave it. Clearing the destinations removes the guide.
  useEffect(() => {
    if (!appleTV || !active) return;
    guide.current?.setDestinations?.([]);
  }, [appleTV, active]);
  // Fabric can flatten a plain View with pointerEvents="auto", but keeps one with
  // pointerEvents="none". Keep the route's native parent stable as screens cover and uncover it.
  const common = { ...props, collapsable: false, pointerEvents: active ? 'auto' as const : 'none' as const };
  if (mode === 'none') return <View {...common} />;
  const trapped = active && trap;
  const directions = { trapFocusUp: trapped, trapFocusDown: trapped, trapFocusLeft: trapped, trapFocusRight: trapped };
  if (guidedTV) {
    return guided ? <TVFocusGuideView ref={guide} autoFocus {...common} {...directions} focusable={active} /> : <View {...common} />;
  }
  return <TVFocusGuideView ref={guide} {...common} {...directions} focusable={active ? undefined : false} />;
}
