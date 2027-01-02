import { controlHeight } from '../../control-height';
// The Sound block's own controls (switch, chip, slider, round icon button, focus group), so the block
// is self-contained: the music widgets today and the Listen documents later draw it unchanged. They
// take the active document's `ui` look.
import { createContext, useContext, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, TVFocusGuideView, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { FocusPressable as Pressable } from '../../focus';
import { FocusPaintFrame, FocusPressable as PaintPressable, focusPaintSignal } from '../../focus-pressable';
import { useHost } from '../../host';
import { NO_RING, useInteraction } from '../../widgets/common/controls';
import { useFocusClaim } from '../../widgets/common/focus-claim';
import { tvFocusOutline } from '../../tv-focus';
import { useLook, type Look } from '../../widgets/common/look';

const web = Platform.OS === 'web';

/** Drawn for a TV (a remote and a focus engine): a block sets it for every control inside. */
export const SoundTV = createContext(false);

export interface SoundLook extends Look { width: number }

export function useSoundLook(): SoundLook {
  const host = useHost();
  return { ...useLook(), width: host.viewport.width };
}

/** A colour with alpha, for hex colours; anything else is returned as it is. */
export function alpha(color: string, value: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (!hex) return color;
  const full = hex[1]!.length === 3 ? hex[1]!.split('').map(c => c + c).join('') : hex[1]!;
  return `#${full}${Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0')}`;
}

export const transition = (properties: string, ms = 200): ViewStyle => (web ? ({ transitionProperty: properties, transitionDuration: `${ms}ms`, transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)' } as ViewStyle) : {});

/** On a TV a focus guide that remembers the choice the remote was on; a plain view elsewhere. A guide takes the
 * remote even when nothing in it can, which stops the page there: `empty` takes such a group out of the way.
 * `row` ends Left and Right at the group's own edges instead of at whatever lies that way on the page. */
export function FocusGroup({ children, style, empty = false, row = false }: { children: ReactNode; style?: StyleProp<ViewStyle>; empty?: boolean; row?: boolean }) {
  if (!Platform.isTV) return <View style={style}>{children}</View>;
  return <TVFocusGuideView autoFocus focusable={!empty} trapFocusLeft={row} trapFocusRight={row} style={style}>{children}</TVFocusGuideView>;
}

const GLYPHS: Record<string, string[]> = {
  close: ['M6 6l12 12', 'M18 6L6 18'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
};

export function SoundGlyph({ name, size, color }: { name: keyof typeof GLYPHS; size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" pointerEvents="none">
      {GLYPHS[name]!.map(d => <Path key={d} d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" />)}
    </Svg>
  );
}

export function RoundIcon({ name, label, onPress, size = 36, iconSize = 16, tv: asked = false }: { name: keyof typeof GLYPHS; label: string; onPress(): void; size?: number; iconSize?: number; tv?: boolean }) {
  const m = useSoundLook();
  const tv = useContext(SoundTV) || asked;
  const { state, handlers } = useInteraction();
  const lit = state.hover || state.focus;
  return (
    <Pressable {...handlers} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={[NO_RING, { width: m.sheetPx(size), height: m.sheetPx(size), borderRadius: m.sheetPx(size / 2), alignItems: 'center', justifyContent: 'center', backgroundColor: lit ? m.ui.control : 'transparent',
        transform: [{ scale: state.pressed ? 0.92 : state.focus && tv ? 1.1 : 1 }] }, state.focus && tv ? { borderWidth: m.sheetPx(2), borderColor: m.ui.ink } : {}, transition('transform, background-color', 140)]}>
      <SoundGlyph name={name} size={m.sheetPx(iconSize)} color={lit ? m.ui.ink : m.ui.inkSecondary} />
    </Pressable>
  );
}

/** One choice of several (a radio). `height` is its least height (a phone's comfortable touch target);
 * `preferFocus` gives it a TV's focus once. */
export function Chip({ label, on, onPress, disabled = false, height = 32, scale: explicitScale, preferFocus }: {
  label: string; on: boolean; onPress(): void; disabled?: boolean; height?: number; scale?: number; preferFocus?: boolean;
}) {
  const m = useSoundLook();
  const scale = explicitScale ?? m.sheetScale;
  const { state, handlers } = useInteraction();
  const claim = useFocusClaim(preferFocus && !disabled);
  const host = useHost();
  const nativeFocusPaint = host.nativeFocusPaint && !disabled;
  const paint = useMemo(() => nativeFocusPaint ? focusPaintSignal() : null, [nativeFocusPaint]);
  const base = { ...controlHeight(height * scale, 5 * scale), paddingHorizontal: 14 * scale, borderRadius: height * scale / 2, justifyContent: 'center' as const,
    borderWidth: scale, borderColor: on ? m.ui.ink : m.ui.glassEdge, opacity: disabled ? 0.42 : 1 };
  const text = <Text style={m.text({ 'font-size': '13px', 'font-weight': '650', color: on ? m.ui.inkInverse : m.ui.ink })}>{label}</Text>;
  if (paint) {
    return (
      <PaintPressable paint={paint} onPress={onPress} focusable hasTVPreferredFocus={claim}
        accessibilityRole="radio" accessibilityState={{ checked: on }}
        style={[NO_RING, base, { backgroundColor: on ? m.ui.ink : m.ui.control }]}>
        <FocusPaintFrame pointerEvents="none" accessible={false}
          style={[StyleSheet.absoluteFill, {
            margin: -base.borderWidth, borderRadius: base.borderRadius,
            borderWidth: base.borderWidth, borderColor: base.borderColor,
            backgroundColor: on ? m.ui.ink : m.ui.controlHover,
          }, tvFocusOutline(true, m.ui.ink, host.viewport.tvInterfaceSize)]}
          paint={{ focus: paint, idle: { opacity: 0 }, selected: { opacity: 1 }, reactFocused: false }} />
        {text}
      </PaintPressable>
    );
  }
  const lit = !disabled && (state.hover || state.focus);
  return (
    <Pressable {...handlers} onPress={onPress} disabled={disabled} focusable={!disabled} hasTVPreferredFocus={claim}
      accessibilityRole="radio" accessibilityState={{ checked: on, disabled }} {...(web ? { 'aria-checked': on } : {})}
      style={[NO_RING, base, { backgroundColor: on ? m.ui.ink : lit ? m.ui.controlHover : m.ui.control },
        state.focus && !disabled ? m.box({ 'box-shadow': `0px 0px 0px 3px ${m.ui.focusHalo}` }) : {},
        tvFocusOutline(state.focus && !disabled, m.ui.ink, host.viewport.tvInterfaceSize), transition('background-color', 120)]}>
      {text}
    </Pressable>
  );
}

/** A switch. */
export function Toggle({ on, onToggle, label, testID }: { on: boolean; onToggle(on: boolean): void; label: string; testID?: string }) {
  const m = useSoundLook();
  const tv = useContext(SoundTV);
  const { state, handlers } = useInteraction();
  return (
    <Pressable {...handlers} onPress={() => onToggle(!on)} accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={label} testID={testID}
      {...(web ? { 'aria-checked': on } : {})}
      style={[NO_RING, { width: m.sheetPx(46), height: m.sheetPx(28), borderRadius: m.sheetPx(14), padding: m.sheetPx(3), justifyContent: 'center', backgroundColor: on ? m.ui.accent : alpha(m.ui.ink, 0.22) },
        state.focus ? (tv ? { borderWidth: m.sheetPx(2), borderColor: m.ui.ink } : m.box({ 'box-shadow': `0px 0px 0px 3px ${m.ui.focusHalo}` })) : {}, transition('background-color', 160)]}>
      <View style={[{ width: m.sheetPx(22), height: m.sheetPx(22), borderRadius: m.sheetPx(11), backgroundColor: on ? m.ui.onAccent : m.ui.ink, transform: [{ translateX: m.sheetPx(on ? 18 : 0) }] }, transition('transform', 180)]} />
    </Pressable>
  );
}

/** A horizontal slider (0..1): press or drag; arrow keys step 5%. The press point and the finger's
 * travel place it, so nothing waits on a measurement. */
export function Slider({ value, onChange, label, testID }: { value: number; onChange(fraction: number): void; label: string; testID?: string }) {
  const m = useSoundLook();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const press = useRef({ location: 0, page: 0 });
  const width = useRef(1);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState(false);
  const shown = Math.min(1, Math.max(0, drag ?? value));
  const at = (pageX: number) => Math.min(1, Math.max(0, (press.current.location + pageX - press.current.page) / Math.max(1, width.current)));
  const lit = hover || drag !== null;
  return (
    <View ref={ref} testID={testID} accessible focusable accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(shown * 100) }}
      onLayout={e => { width.current = e.nativeEvent.layout.width; }}
      onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true}
      onResponderGrant={e => { press.current = { location: e.nativeEvent.locationX, page: e.nativeEvent.pageX }; setDrag(at(e.nativeEvent.pageX)); }}
      onResponderMove={e => setDrag(at(e.nativeEvent.pageX))}
      onResponderRelease={e => { const to = at(e.nativeEvent.pageX); setDrag(null); onChange(to); }}
      onResponderTerminate={() => setDrag(null)}
      {...(web ? { onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false), onKeyDown: (e: { key: string; preventDefault(): void }) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); onChange(Math.min(1, Math.max(0, value + (e.key === 'ArrowLeft' ? -0.05 : 0.05)))); }
      } } as object : {})}
      style={[NO_RING, { flex: 1, height: m.sheetPx(16), justifyContent: 'center' }, web ? ({ cursor: 'pointer' } as ViewStyle) : {}]}>
      <View pointerEvents="none" style={{ height: m.sheetPx(4), borderRadius: m.sheetPx(2), backgroundColor: m.ui.track, overflow: 'hidden' }}>
        <View style={[{ width: `${shown * 100}%`, height: '100%', backgroundColor: lit ? m.ui.accent : m.ui.ink }, transition('background-color', 120)]} />
      </View>
      <View pointerEvents="none" style={[{ position: 'absolute', left: `${shown * 100}%`, marginLeft: m.sheetPx(-6), width: m.sheetPx(12), height: m.sheetPx(12), borderRadius: m.sheetPx(6), backgroundColor: m.ui.ink, opacity: lit ? 1 : 0 } as ViewStyle, transition('opacity', 120)]} />
    </View>
  );
}
