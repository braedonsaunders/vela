import type { SectionAxis } from '@vela/skin/src/section-navigation';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import {
  SECTION_SLIDE_MS,
  sectionFrames,
  sectionTranslation,
  type SectionDirection,
  sceneMotion, type ScenePosition,
} from './section-motion';

const slide = (animationName: object) => ({ animationName, animationDuration: SECTION_SLIDE_MS,
  animationTimingFunction: 'ease-in-out' as const, animationFillMode: 'both' as const });
const WEB_SCENE = { flex: 1 } as const;
// Animated descendants can restore their own visibility. Opacity hides the whole scene without relayout.
const HIDDEN_WEB_SCENE = { flex: 1, opacity: 0, visibility: 'hidden' } as const;

/** One scene in the directional slide shared by top-level sections and in-page library tabs. */
export function SectionScene({ children, current, visible = true, animated, direction, axis = 'x', offset, testID, transitionKey, keepLayout }: {
  children: ReactNode;
  current: boolean;
  visible?: boolean;
  animated: boolean;
  direction: SectionDirection;
  axis?: SectionAxis;
  offset?: Animated.Value;
  testID?: string;
  transitionKey?: string;
  keepLayout?: boolean;
}) {
  if (Platform.OS !== 'web' && transitionKey !== undefined) return <RetainedNativeScene current={current}
    visible={visible} animated={animated} direction={direction} axis={axis} section={transitionKey} testID={testID} keepLayout={keepLayout}>{children}</RetainedNativeScene>;
  const wanted = useMemo(() => visible && animated && Platform.OS === 'web'
    ? slide(sectionFrames(axis, current, direction)) : undefined, [visible, animated, axis, current, direction]);
  // Reanimated's web view applies a CSS animation while it renders, not when React commits. A
  // section switch renders as a transition, in slices, so the leaving scene began its slide up to
  // 100 ms before the incoming scene was shown. The slide is handed over at commit instead.
  const [webAnimation, setWebAnimation] = useState(wanted);
  useLayoutEffect(() => setWebAnimation(wanted), [wanted]);
  const SceneView = Platform.OS === 'web' ? Reanimated.View : Animated.View;
  return (
    <SceneView
      testID={testID}
      pointerEvents={current ? 'auto' : 'none'}
      aria-hidden={!current}
      {...(Platform.OS === 'web' ? { inert: !current } : {})}
      accessibilityElementsHidden={!current}
      importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
      style={{
        ...(Platform.OS === 'web' ? null : { display: visible ? 'flex' : 'none' }),
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        ...(Platform.OS === 'web' ? webAnimation : { transform: [sectionTranslation(axis, offset ?? 0)] }),
      }}
    >
      {/* On the web a hidden retained scene keeps its layout (visibility, not display): hiding
          it with display: none fired every onLayout in the section, at no size, as it left and
          again as it came back, and showing it laid the whole section out again. */}
      {Platform.OS === 'web' ? <View style={visible ? WEB_SCENE : HIDDEN_WEB_SCENE}>{children}</View> : children}
    </SceneView>
  );
}

/** A retained view owns its native value for life. Swapping incoming/outgoing values left
 * Fabric's retained Home at the outgoing transform when search returned to it. */
function RetainedNativeScene({ children, current, visible, animated, direction, axis, section, testID, keepLayout }: {
  children: ReactNode; current: boolean; visible: boolean; animated: boolean;
  direction: SectionDirection; axis: SectionAxis; section: string; testID?: string; keepLayout?: boolean;
}) {
  const { width, height } = useWindowDimensions();
  const extent = axis === 'y' ? height : width;
  const offset = useRef(new Animated.Value(0)).current;
  const previous = useRef<ScenePosition | null>(null);
  const [settled, setSettled] = useState(true);
  useLayoutEffect(() => {
    const next = { section, current, visible, extent };
    const motion = sceneMotion(previous.current, next, animated, direction);
    previous.current = next;
    offset.setValue(motion.from);
    if (motion.from === motion.to) { setSettled(true); return; }
    setSettled(false);
    const slide = Animated.timing(offset, { toValue: motion.to, duration: SECTION_SLIDE_MS,
      easing: Easing.inOut(Easing.ease), useNativeDriver: true });
    slide.start(({ finished }) => { if (finished) setSettled(true); });
    return () => slide.stop();
  }, [section, current, visible, axis, extent, animated, direction, offset]);
  // Visibility belongs to the committed section. A newly selected page must be drawn and eligible
  // for focus on that commit, even if the native animation driver has yet to move the slide.
  return <View testID={testID} collapsable={false} pointerEvents={current ? 'auto' : 'none'}
    accessibilityElementsHidden={!current} importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
    style={[StyleSheet.absoluteFill, { display: visible || keepLayout ? 'flex' : 'none', opacity: visible ? 1 : 0 }]}>
    <Animated.View style={{ flex: 1, transform: [sectionTranslation(axis, offset)] }}
      passthroughAnimatedPropExplicitValues={settled && current ? { style: { transform: [sectionTranslation(axis, 0)] } } : undefined}>
      {children}
    </Animated.View>
  </View>;
}

/** Build the native half of the same slide. Callers own its lifetime and completion action. */
export function sectionSlide(incoming: Animated.Value, outgoing: Animated.Value, direction: SectionDirection, width: number) {
  incoming.setValue(direction * width);
  outgoing.setValue(0);
  const timing = { toValue: 0, duration: SECTION_SLIDE_MS, easing: Easing.inOut(Easing.ease), useNativeDriver: true };
  return Animated.parallel([
    Animated.timing(incoming, timing),
    Animated.timing(outgoing, { ...timing, toValue: -direction * width }),
  ]);
}
