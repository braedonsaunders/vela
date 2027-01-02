import { RegisterSectionEntry } from '../../focus-boundary';
// Small pieces every Live TV surface draws with: a symbol, a line of text in the guide's type, a
// pressable that knows its hover and focus, the live badge, a progress bar and a channel logo
// fitted on its neutral tile.
import { isFocusVisible } from '../../focus-visible';
import { GuideNativeFocus, GuideRegion, useGuideNavigation } from './focus';
import { focusTarget, type Focusable } from '../../escape';
import { FocusPressable as Pressable } from '../../focus';
import { Image } from 'expo-image';
import Animated, { useAnimatedStyle, useSharedValue, useReducedMotion, withSpring, ReduceMotion, type SharedValue } from 'react-native-reanimated';
import { memo, useCallback, useState, useEffect, useRef, useId, useContext, type ReactNode } from 'react';
import { findNodeHandle, Platform, Text, View, type LayoutChangeEvent, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { msg } from '@vela/core';
import { SYMBOLS, viewBoxAspect } from '../../icons';
import { useLiveContext } from './live';
import { logoIdentity } from './logo';
import { programmeFocusFrame, monogram } from './geometry';
import { guideEscapeKey } from './navigation';
import { isTvFormFactor, remoteEventSource } from '../../tv-focus';
import { guideFailureSignSize, guidePillMetrics, type GuideChannelFailure } from './channel-failure';
import { guideChannelStar, guideChannelStarEdge, guideChannelStarPath } from './channel-star';
import type { GuideLook } from './look';

export function Glyph({ name, size, color }: { name: string; size: number; color: string }) {
  const symbol = SYMBOLS[name];
  if (!symbol) return null;
  const viewBox = symbol.viewBox ?? '0 0 24 24';
  const height = Platform.isTV ? size * 1.3 : size;
  const width = Math.round(height * viewBoxAspect(viewBox) * 100) / 100;
  return (
    <Svg width={width} height={height} viewBox={viewBox} pointerEvents="none">
      {symbol.layers
        ? symbol.layers.map((layer, i) => (
          <Path
            key={i}
            d={layer.d}
            fill={layer.fill ?? (layer.stroke ? 'none' : color)}
            stroke={layer.stroke}
            strokeWidth={layer.stroke ? (layer.strokeWidth ?? 1.5) : undefined}
            strokeLinecap={layer.stroke ? 'round' : undefined}
            strokeLinejoin={layer.stroke ? 'round' : undefined}
            fillRule={layer.fillRule ?? 'nonzero'}
            opacity={layer.opacity}
          />
        ))
        : symbol.paths.map((d, i) =>
          symbol.stroke ? (
            <Path key={i} d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <Path key={i} d={d} fill={color} />
          ),
        )}
    </Svg>
  );
}

interface LineProps {
  nativeID?: string;
  look: GuideLook;
  size: number;
  weight?: number;
  color?: string;
  /** Lines before the text ends in an ellipsis; 0 lets it wrap. */
  lines?: number;
  tabular?: boolean;
  /** A heading at this level (the programme on show), for screen readers. */
  heading?: number;
  style?: StyleProp<TextStyle>;
  children: ReactNode;
}

/** Text in the document's body face. */
export function Line({ nativeID, look, size, weight = 400, color, lines = 1, tabular, heading, style, children }: LineProps) {
  const face = look.font(weight);
  const variant: TextStyle = tabular ? { fontVariant: ['tabular-nums'] } : {};
  return (
    <Text
      nativeID={nativeID}
      maxFontSizeMultiplier={Platform.OS === 'android' && lines === 1 ? 1.5 : undefined}
      {...(heading ? { accessibilityRole: 'header' as const, ...(Platform.OS === 'web' ? { 'aria-level': heading } : {}) } : {})}
      numberOfLines={lines || undefined}
      style={[face, { fontSize: Platform.isTV ? size * 1.3 : size, color: color ?? look.ink }, variant, style]}
    >
      {children}
    </Text>
  );
}

/** The press layer draws its own focus look, so the browser's outline stays off. */
const WEB_PRESS = { outlineStyle: 'none', cursor: 'pointer' } as unknown as ViewStyle;

export interface Interaction {
  hovered: boolean;
  focused: boolean;
  pressed: boolean;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

interface PressProps {
  lift?: boolean;
  programmeFrame?: {
    left: number; width: number; viewportWidth: number; scrollX: SharedValue<number>;
    top: number; height: number; rowTop: number; viewportHeight: number; scrollY: SharedValue<number>;
  };
  onPress?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onLayout?(event: LayoutChangeEvent): void;
  label: string;
  style: (state: Interaction) => StyleProp<ViewStyle>;
  children: ReactNode | ((state: Interaction) => ReactNode);
  nativeID?: string;
  testID?: string;
  focusID?: string;
  selected?: boolean;
  role?: 'button' | 'tab';
  toggled?: boolean;
  expanded?: boolean;
  /** Drawn, but not taking presses yet. */
  disabled?: boolean;
  /** Web keyboard: a key pressed while this has focus. */
  onKey?: (key: string, prevent: () => void, sequence?: number, repeat?: boolean) => void;
  onDirectionQuiet?(sequence: number): void;
  /** Whether the TV focus engine may land here. */
  focusable?: boolean;
  hasTVPreferredFocus?: boolean;
  sectionEntry?: boolean;
  /** The surrounding TV focus guide already contains directional focus. */
  containedFocus?: boolean;
  /** The control Up leads to, where the page names one. */
  nextFocusUp?: number;
  nextFocusDown?: number;
  /** Touch reach past the drawn edge (a phone's 36pt control in its 44pt target). */
  hitSlop?: number | { top?: number; bottom?: number; left?: number; right?: number };
}

/** A pressable that tracks its own hover and focus, so focus looks work on web, TV and touch alike. */
export function Press(props: PressProps) {
  const { onPress, onFocus, onBlur, label, style, children, nativeID, testID, selected, toggled, role = 'button', onKey, onDirectionQuiet } = props;
  const navigation = useGuideNavigation();
  const nativeGuide = useLiveContext()?.GuideSurface !== undefined;
  const region = useContext(GuideRegion);
  const registerSectionEntry = useContext(RegisterSectionEntry);
  const sectionEntry = props.sectionEntry ? registerSectionEntry : null;
  const nativeGridTag = useContext(GuideNativeFocus)?.target;
  const generatedId = useId();
  const id = nativeID ?? generatedId;
  const [node, setNode] = useState<number | undefined>();
  const [focused, setFocused] = useState(false);
  // A tap keeps focus on a button without its focus frame. A programme keeps the frame: it marks the choice.
  const [framed, setFramed] = useState(true);
  const callbacks = useRef({ onKey, onDirectionQuiet, onFocus, onBlur });
  callbacks.current = { onKey, onDirectionQuiet, onFocus, onBlur };
  const focusChanged = useCallback((focused: boolean) => {
    setFocused(focused);
    if (focused) callbacks.current.onFocus?.();
    else callbacks.current.onBlur?.();
  }, []);
  const handlesKeys = Boolean(onKey);
  const handlesQuiet = Boolean(onDirectionQuiet);
  const { focusable } = props;
  const focusID = props.focusID;
  const registered = useRef<(() => void) | void>(undefined);
  const attachTarget = useCallback((target: Focusable | null) => {
    sectionEntry?.(target);
    registered.current?.();
    registered.current = focusTarget(focusID)(target);
    if (!navigation) return;
    navigation.register(id, target ? {
      target,
      key: handlesKeys ? (...args) => callbacks.current.onKey?.(...args) : undefined,
      quiet: handlesQuiet ? sequence => callbacks.current.onDirectionQuiet?.(sequence) : undefined,
      toolbar: region === 'toolbar',
      focusChanged,
    } : null);
    if (target && (Platform.isTV || remoteEventSource() === 'android' && handlesKeys) && focusable !== false)
      setNode(findNodeHandle(target) ?? undefined);
  }, [navigation, id, handlesKeys, handlesQuiet, region, focusable, focusChanged, sectionEntry, focusID]);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const state = { hovered, focused: focused && (framed || handlesKeys), pressed };
  const still = useReducedMotion();
  const lift = useSharedValue(1);
  useEffect(() => {
    if (props.lift) lift.value = withSpring(still ? 1 : pressed ? 0.98 : focused ? (isTvFormFactor() ? 1.08 : 1.045) : 1, { damping: 22, stiffness: 280, mass: 0.8, reduceMotion: ReduceMotion.System });
  }, [focused, pressed, props.lift, lift, still]);
  const { left, width, scrollX, viewportWidth, top, height, scrollY, rowTop, viewportHeight } = props.programmeFrame ?? {};
  // The web scroll container already clips idle cells vertically. Only a
  // raised cell needs its shadow and scale constrained to the viewport.
  const verticalScroll = Platform.OS !== 'web' || focused || pressed ? scrollY : undefined;
  const elevation = useAnimatedStyle(() => {
    if (!scrollX) return { transform: [{ scale: lift.value }] };
    const box = programmeFocusFrame(left!, width!, scrollX.value, viewportWidth!, lift.value);
    const vertical = verticalScroll
      ? programmeFocusFrame(top!, height!, verticalScroll.value - rowTop!, viewportHeight!, lift.value, 3)
      : { left: top, width: height, translateX: 0, scaleX: lift.value };
    return { left: box.left, width: box.width, top: vertical.left, height: vertical.width,
      transform: [{ translateX: box.translateX }, { translateY: vertical.translateX }, { scaleX: box.scaleX }, { scaleY: vertical.scaleX }] };
  });
  // react-native-web hands Pressable its DOM key events; native TV moves focus itself.
  const keys =
    Platform.OS === 'web' && (onKey || navigation)
      ? {
          onKeyDown: (e: { nativeEvent: object; preventDefault(): void }) =>
            {
            const key = (e.nativeEvent as { key?: string }).key ?? '';
            if (onKey) onKey(key, () => e.preventDefault());
            else if (region === 'toolbar' && key === 'ArrowDown') { e.preventDefault(); navigation?.enter(); }
            else if (navigation && guideEscapeKey(key)) { e.preventDefault(); navigation.escape(); }
          },
        }
      : {};
  const nextDown = nativeGuide ? nativeGridTag : node;
  const directsDown = region === 'toolbar' || (!nativeGuide && Boolean(onKey));
  return (
    <AnimatedPressable
      ref={attachTarget}
      nextFocusDown={!props.containedFocus && navigation && directsDown ? nextDown : props.nextFocusDown}
      nextFocusUp={!props.containedFocus && navigation && onKey ? node : props.nextFocusUp}
      nextFocusLeft={!props.containedFocus && navigation && onKey ? node : undefined}
      nextFocusRight={!props.containedFocus && navigation && onKey ? node : undefined}
      tvParallaxProperties={onKey ? { enabled: false } : undefined}
      onPress={onPress}
      onLayout={props.onLayout}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onFocus={event => {
        setFramed(isFocusVisible(event.currentTarget));
        navigation?.focused(id);
        focusChanged(true);
      }}
      onBlur={() => { navigation?.blurred(id); focusChanged(false); }}
      accessibilityRole={role === 'tab' ? 'tab' : 'button'}
      accessibilityLabel={label}
      accessibilityState={selected === undefined && toggled === undefined && props.expanded === undefined
        ? undefined : { selected, expanded: props.expanded }}
      disabled={props.disabled}
      {...(Platform.OS === 'web' && toggled !== undefined ? { 'aria-pressed': toggled } : {})}
      {...(Platform.OS === 'web' && selected !== undefined ? { 'aria-selected': selected } : {})}
      aria-expanded={props.expanded}
      nativeID={onDirectionQuiet ? 'vela-direction-quiet' : nativeID}
      testID={testID}
      focusable={props.focusable}
      hasTVPreferredFocus={props.hasTVPreferredFocus}
      hitSlop={props.hitSlop}
      style={[style(state), props.lift ? elevation : null, Platform.OS === 'web' ? WEB_PRESS : null]}
      {...(Platform.OS === 'web' && props.lift ? { dataSet: { velaFocus: 'frame' } } : {})}
      {...keys}
    >
      {typeof children === 'function' ? children(state) : children}
    </AnimatedPressable>
  );
}

/** The broadcast "LIVE" badge. */
export function LiveBadge({ look, size = 12 }: { look: GuideLook; size?: number }) {
  return <GuidePill look={look} size={size} fill={look.now} ink={look.liveInk} live>{msg('live.liveBadge')}</GuidePill>;
}

export function GuidePill({ look, size, fill, ink, live, label, children }: {
  look: GuideLook; size: number; fill: string; ink: string; live?: boolean; label?: string; children: string;
}) {
  const { weight, paddingY, paddingX, radius } = guidePillMetrics(size);
  return (
    <View
      accessible={label ? true : undefined}
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        gap: size * 0.5,
        alignItems: 'center',
        alignSelf: 'center',
        flexShrink: 0,
        paddingVertical: paddingY,
        paddingHorizontal: paddingX,
        borderRadius: radius,
        backgroundColor: fill,
      }}
    >
      {live ? <View style={{ width: size * 0.5, height: size * 0.5, borderRadius: size * 0.25, backgroundColor: ink }} /> : null}
      <Line look={look} size={size} weight={weight} color={ink} style={live ? { letterSpacing: size * 0.14 } : undefined}>
        {children}
      </Line>
    </View>
  );
}

export function ChannelFailureSign({ status, tileHeight }: { status: GuideChannelFailure; tileHeight: number }) {
  const { inset, fill, ink, sign } = status;
  const size = guideFailureSignSize(status, tileHeight);
  return <Text accessible={false} aria-hidden pointerEvents="none" allowFontScaling={false} style={{
    position: 'absolute', top: inset - 1, start: inset - 1, width: size, height: size,
    backgroundColor: fill, color: ink, borderColor: ink, borderWidth: 1, borderRadius: size / 2,
    textAlign: 'center', fontWeight: '800', fontSize: size * 0.75, lineHeight: size - 2, includeFontPadding: false,
  }}>{sign}</Text>;
}

/** A thin progress track, filled to `percent`. */
export function Progress({
  look,
  percent,
  height = 3,
  width,
  flex,
  color,
}: {
  look: GuideLook;
  percent: number;
  height?: number;
  width?: number;
  flex?: number;
  color?: string;
}) {
  const fill = `${Math.max(0, Math.min(100, percent))}%` as const;
  return (
    <View style={{ width, flex, height, borderRadius: height, backgroundColor: look.track, overflow: 'hidden' }}>
      <View style={{ height, width: fill, backgroundColor: color ?? look.accent }} />
    </View>
  );
}

/** A channel's logo contained on a neutral tile, or its monogram. */
export const LogoTile = memo(function LogoTile({
  look,
  logo,
  name,
  width,
  height,
  channelId,
  radius = 8,
  size = 13,
  padding = 6,
  favourite = false,
  failure,
}: {
  look: GuideLook;
  logo: string;
  name: string;
  width: number;
  height: number;
  channelId?: string;
  radius?: number;
  size?: number;
  padding?: number;
  favourite?: boolean;
  failure?: GuideChannelFailure;
}) {
  return (
    <View
      style={{
        width,
        height,
        flexShrink: 0,
        borderRadius: radius,
        overflow: 'hidden',
        direction: 'ltr',
        padding,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: look.logoTile,
        borderWidth: 1,
        borderColor: look.hairline,
      }}
    >
      {logo ? (
        <Image
          key={logoIdentity(channelId ?? name, logo)}
          recyclingKey={logoIdentity(channelId ?? name, logo)}
          source={{ uri: logo }}
          transition={0}
          contentFit="contain"
          style={{ width: '100%', height: '100%' }}
          accessible={false}
        />
      ) : (
        <Line look={look} size={size} weight={750} color={look.inkSecondary} style={{ letterSpacing: size * 0.04 }}>
          {monogram(name)}
        </Line>
      )}
      {failure ? <ChannelFailureSign status={failure} tileHeight={height} /> : null}
      {favourite ? (
        <Svg width={guideChannelStar.size} height={guideChannelStar.size} pointerEvents="none"
          style={{ position: 'absolute', top: guideChannelStar.inset - 1,
            end: guideChannelStar.inset - 1 }}>
          <Path d={guideChannelStarPath} fill="none" stroke={guideChannelStarEdge} strokeWidth={guideChannelStar.stroke} strokeLinejoin="round" />
          <Path d={guideChannelStarPath} fill={look.accent} />
        </Svg>
      ) : null}
    </View>
  );
});
