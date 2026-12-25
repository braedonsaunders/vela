// The stage every signed-out page stands on (sign-in, Connect a server), on every platform: the
// full-screen horizon scene, and the current step in a centred column on the water below it. The
// step reports how tall it is; the stage puts the horizon as low as that allows (horizonPlan) and
// glides it there. The shared viewport limits the space available when typing. Back floats in
// the top corner, outside the step, so it never moves as steps change.
// Styled from the active document's `ui`.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, TVFocusGuideView, View, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { useAndroidMouse } from '../../android-pointer';
import { useHost } from '../../host';
import { KeyboardScrollRegion, useKeyboardInset } from '../../keyboard-viewport';
import { useLaunchSettled } from '../../launch-signal';
import { easing } from '../../motion';
import { isTvFocus } from '../../tv-focus';
import { APressable, Glyph, NO_RING, overlaid, useInteraction } from '../common/controls';
import { useFocusClaim } from '../common/focus-claim';
import { alpha } from '../../blocks/media/parts';
import { useLook } from '../common/look';
import { Horizon, type SceneBranding } from './horizon';
import { HORIZON_EASE, HORIZON_MS, type Move } from './horizon-motion';
import { authLayout, horizonPlan, type AuthLayout, type HorizonPlan } from './layout';
import { AuthLayoutContext } from './layout-context';

export interface StageApi {
  layout: AuthLayout;
  immersive: boolean;
  setProfileMode(on: boolean): void;
  plan: HorizonPlan;
  /** The mark is still drawing: the first step's blocks wait for it. */
  first: boolean;
  /** The scene is showing (measured, and no launch ident over it): entrances may play. */
  ready: boolean;
  /** The step's natural height (its blocks without the space between them). */
  reportContent(height: number): void;
  /** Something is being waited for: the horizon's light travels. */
  setWaiting(on: boolean): void;
  /** The corner Back (or Cancel) control, or none. */
  setBack(back: { label: string; onPress(): void } | null): void;
  /** The flow is past its first step: the horizon rises to give the step room. */
  setDeep(deep: boolean): void;
}

const StageContext = createContext<StageApi | null>(null);
export const useStage = () => useContext(StageContext);

export function Stage({ children, branding }: { children: ReactNode; branding?: SceneBranding }) {
  const look = useLook();
  const host = useHost();
  const viewport = host.viewport;
  const tv = isTvFocus();
  const mouse = useAndroidMouse();
  const touch = Platform.OS === 'web' ? typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches : !mouse;
  const [measuredHeight, setHeight] = useState(viewport.height);
  const [width, setWidth] = useState(viewport.width);
  const inset = useKeyboardInset();
  const height = inset > 0 ? Math.min(measuredHeight, viewport.height) : measuredHeight;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [content, setContent] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [back, setBack] = useState<{ label: string; onPress(): void } | null>(null);
  const [profileMode, setProfileMode] = useState(false);
  const immersive = tv && profileMode;
  const [deep, setDeep] = useState(false);
  // The mark draws once, the first time the stage has somewhere to put it.
  const [first, setFirst] = useState(true);
  const launched = useLaunchSettled();
  const measured = content > 0;
  const ready = launched && (measured || horizonPlan({ viewport, height, keyboard: 0, content: 1, tv, touch }).split);
  useEffect(() => {
    if (!ready || !first) return;
    const timer = setTimeout(() => setFirst(false), 1600);
    return () => clearTimeout(timer);
  }, [ready, first]);
  const layout = authLayout(viewport, height, tv, touch);
  const plan = horizonPlan({ viewport, height: height + inset, keyboard: inset, content, tv, touch, deep, immersive });
  // The shared viewport already reserves the keyboard inset outside the stage.
  const columnBottom = plan.contentBottom - inset;
  const maxSail = horizonPlan({ viewport, height, keyboard: 0, content: 1, tv, touch }).split ? 132 : tv ? 240 : layout.compact ? 172 : 220;
  // Step changes can glide when the keyboard leaves the whole stage available.
  const previousInset = useRef(inset);
  const placed = useRef(false);
  const move: Move = { ms: placed.current && inset === 0 && previousInset.current === 0 ? HORIZON_MS : 0, ease: HORIZON_EASE };
  previousInset.current = inset;
  if (ready) placed.current = true;
  const reportContent = useCallback((h: number) => setContent(previous => (Math.abs(previous - h) < 1 ? previous : h)), []);
  const api = useMemo<StageApi>(() => ({ layout, plan, first, ready, immersive, setProfileMode, reportContent, setWaiting, setBack, setDeep }),
    [layout.contentWidth, layout.headingSize, layout.gap, layout.compact, layout.compressed, layout.minimal, layout.inlineCredentials, layout.tight, layout.controlHeight, plan.horizon, plan.sail, plan.contentTop, plan.contentBottom, plan.split, plan.pane, first, ready, immersive, reportContent]);
  // The backdrop fills the window. Keep interactive controls within its safe areas.
  const sideLeft = viewport.insets.left;
  const sideRight = viewport.insets.right;
  const glide = move.ms > 0 && !look.still && !layout.compact && !plan.split ? {
    transitionProperty: ['top', 'bottom'],
    transitionDuration: move.ms,
    transitionTimingFunction: easing(move.ease),
  } as unknown as ViewStyle : null;
  const minimalSplit = plan.split && layout.minimal;
  const splitPadding = plan.split && !minimalSplit ? 6 : 0;
  const column: ViewStyle = plan.split
    ? { position: 'absolute', left: plan.pane, right: sideRight, top: viewport.insets.top + (minimalSplit ? 4 : 12),
      bottom: minimalSplit && inset === 0 ? viewport.insets.bottom + 4 : Math.max(columnBottom, viewport.insets.bottom + 12) }
    : { position: 'absolute', left: sideLeft, right: sideRight, top: plan.contentTop, bottom: columnBottom };
  const Frame = tv ? (TVFocusGuideView ?? View) : View;
  const stage = (
    <View style={StyleSheet.absoluteFill} onLayout={event => { setHeight(event.nativeEvent.layout.height); setWidth(event.nativeEvent.layout.width); }}>
      {ready ? <Horizon plan={plan} width={width} height={height} maxSail={maxSail} waiting={waiting} branding={branding} draw={first && !plan.split} move={layout.compact ? { ms: 0, ease: HORIZON_EASE } : move} /> : <View style={[StyleSheet.absoluteFill, { backgroundColor: look.ui.page }]} />}
      {/* Beside the mark, the step stands over the horizon itself: the page's own colour under it keeps quiet
          text readable across the glow. */}
      {ready && plan.split && !immersive ? <View testID="auth-pane-shade" pointerEvents="none" style={[look.box({
        'background-image': `linear-gradient(90deg, ${alpha(look.ui.page, 0)} 0%, ${alpha(look.ui.page, 0.72)} 18%, ${alpha(look.ui.page, 0.72)} 100%)`,
      }), { position: 'absolute', top: 0, bottom: 0, right: 0, left: Math.max(0, plan.pane - 48) }]} /> : null}
      <Frame
        {...(immersive ? { trapFocusUp: true, trapFocusDown: true, trapFocusLeft: true, trapFocusRight: true } : {})}
        style={StyleSheet.absoluteFill} pointerEvents="box-none"
      >
      <Animated.View style={immersive ? [StyleSheet.absoluteFill, { paddingTop: viewport.insets.top, paddingBottom: viewport.insets.bottom }] : [column, glide]}>
        <KeyboardScrollRegion scroll={scroll}>
          <ScrollView
            ref={scroll}
            testID="auth-stage-scroll"
            style={{ flex: 1 }}
            scrollEnabled={!immersive}
            contentContainerStyle={immersive ? { flex: 1 } : { flexGrow: 1, alignItems: 'center', paddingVertical: splitPadding, paddingBottom: plan.split ? splitPadding : 4 }}
            automaticallyAdjustContentInsets={false}
            keyboardDismissMode="none"
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Auto margins center a short card and give all of a tall card to the scroll content. */}
            <View testID="auth-card" style={immersive ? { flex: 1 } : { width: layout.contentWidth, flexShrink: 0, ...(plan.split ? { marginVertical: 'auto' } : { flexGrow: 1 }) }}>
              <StageContext.Provider value={api}>
                <AuthLayoutContext.Provider value={layout}>{children}</AuthLayoutContext.Provider>
              </StageContext.Provider>
            </View>
          </ScrollView>
        </KeyboardScrollRegion>
      </Animated.View>
      {/* Align Back with the control column so the remote can move between them vertically. */}
      {back && !immersive ? <BackButton label={back.label} onPress={back.onPress} preferred={waiting}
        top={viewport.insets.top + (layout.compact ? 6 : 16)}
        left={tv ? (width + sideLeft - sideRight - layout.contentWidth) / 2 : sideLeft + (layout.compact ? 12 : 24)} /> : null}
      </Frame>
    </View>
  );
  return <View style={[StyleSheet.absoluteFill, { backgroundColor: look.ui.page }]}>{stage}</View>;
}

/** The corner control: a round glass chevron, labelled for assistive technology. */
function BackButton({ label, onPress, top, left, preferred }: { label: string; onPress(): void; top: number; left: number; preferred: boolean }) {
  const look = useLook();
  const claim = useFocusClaim(preferred);
  const { state, handlers } = useInteraction();
  const rows = overlaid({
    width: '44px', height: '44px', 'border-radius': '22px', 'align-items': 'center', 'justify-content': 'center',
    'background-color': '$ui.control', border: '1px solid $ui.glassEdge', 'backdrop-filter': 'blur(20px) saturate(1.3)',
  }, state, { hover: { 'background-color': '$ui.controlHover' }, focus: { 'box-shadow': '0px 0px 0px 2px $ui.page, 0px 0px 0px 4px $ui.accent' } });
  return (
    <APressable focusable hasTVPreferredFocus={claim} accessibilityRole="button" accessibilityLabel={label} testID="auth-back" onPress={onPress} {...handlers}
      hitSlop={8} style={[look.box(rows), { position: 'absolute', top, left }, state.pressed && { opacity: 0.6 }, NO_RING]}>
      <Glyph symbol={label === 'Cancel' ? 'close' : 'back'} size={20} color={look.ui.ink} />
    </APressable>
  );
}
