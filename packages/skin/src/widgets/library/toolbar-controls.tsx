// The library toolbar's controls: pill buttons (tabs, filter chips, Filters and Sort), and the
// field frame its search and year inputs sit in. Skins own their dimensions, shape, font and colours.
import { intrinsicLabelPaintInset } from '../../intrinsic-label';
import { forwardRef, useCallback, useContext, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { FocusPressable } from '../../focus';
import { isTvFocus } from '../../tv-focus';
import { InheritedContext, useHost } from '../../host';
import { Glyph } from '../common/controls';
import { useFocusClaim } from '../common/focus-claim';
import { useLook } from '../common/look';
import { tabFocusRing } from '../../resolve/vela-base/look';
import { controlHeightRows } from '../../control-height';
import { PinnedLibraryStrip } from './back';
import { useChainLink } from './toolbar-chain';

export const control = { height: '$ui.controlHeight', padding: '0px 12px', 'border-radius': '$ui.radiusControl', 'background-color': '$ui.control', border: '1px solid $ui.glassEdge', 'justify-content': 'center', 'flex-shrink': '0' };
export const controlText = { color: '$ui.ink', 'font-size': '$ui.controlFontSize', 'font-weight': '500' };
/** A phone's chips (the compact scale, vela-base/look.ts `phone`): drawn 36pt tall inside the
 * control's 44pt touch target, which stays the pressable. */
export const COMPACT_CHIP = 36;
export function useCompactControls(): boolean {
  return !!useHost().env.small && !isTvFocus();
}

/** A control label centred on its line: Android otherwise pads the line for accents above it. */
export const CENTRED = { textAlign: 'center', includeFontPadding: false, textAlignVertical: 'center' } as const;

export interface ButtonProps {
  onLayout?(event: LayoutChangeEvent): void;
  onFocus?(): void;
  onBlur?(): void;
  id?: string;
  testID?: string;
  label: string;
  /** Read by assistive technology in place of the drawn label. */
  accessibilityLabel?: string;
  onPress(): void;
  selected?: boolean;
  disabled?: boolean;
  quiet?: boolean;
  preferred?: boolean;
  role?: 'button' | 'tab' | 'checkbox' | 'radio';
  /** A symbol before the label (icons.ts). */
  icon?: string;
  /** A symbol after the label: a chip's ×. */
  trailing?: string;
  /** Only the icon is drawn; the label is still spoken. */
  iconOnly?: boolean;
  /** A count in an accent badge after the label (active filters). */
  badge?: number;
  expanded?: boolean;
  wrapLabel?: boolean;
  /** A toolbar button with a fixed height and a label that can truncate. */
  singleLine?: boolean;
  /** False for a copy that only holds the button's space: no focus, no press. */
  focusable?: boolean;
  /** TV: the view Down goes to (a native view tag). */
  nextFocusDown?: number;
  nextFocusLeft?: number;
  nextFocusUp?: number;
  /** Match the exact frame of an adjacent field. */
  frame?: { height: number; borderRadius: number; paddingLeft?: number; paddingRight?: number };
  progress?: { label: string; testID: string };
  /** Its place along the toolbar's Left/Right chain (toolbar-chain.ts). */
  chain?: { key: string; rank: number };
}

export const Button = forwardRef<ComponentRef<typeof FocusPressable>, ButtonProps>(function Button({
  label, onPress, selected = false, disabled = false, role = 'button', id, testID, quiet = false, preferred = false, onLayout, onFocus, onBlur, icon, trailing, iconOnly = false, badge, accessibilityLabel, expanded, wrapLabel = false, singleLine = false, focusable, nextFocusDown, nextFocusLeft, nextFocusUp, chain, frame, progress,
}, ref) {
  const look = useLook();
  const link = useChainLink(chain?.key, chain?.rank);
  const linkRef = link.ref;
  const bind = useCallback((node: ComponentRef<typeof FocusPressable> | null) => {
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
    linkRef?.(node);
  }, [ref, linkRef]);
  const pinned = useContext(PinnedLibraryStrip);
  const compactControls = useCompactControls();
  const compact = compactControls && !frame;
  const [focused, focus] = useState(false);
  const claim = useFocusClaim(preferred);
  const tab = role === 'tab';
  const checked = role === 'checkbox' || role === 'radio';
  const ink = tab && selected ? look.ui.onAccent : quiet ? look.ui.inkSecondary : look.ui.ink;
  const text = look.text({ ...controlText, color: tab && selected ? '$ui.onAccent' : quiet ? '$ui.inkSecondary' : '$ui.ink', 'font-weight': tab && selected ? '700' : '500' });
  const glyphSize = Math.round((Number(text.fontSize) || 15) * 1.15);
  const pill = [look.box({ ...control, position: 'relative',
    ...(!iconOnly && !singleLine ? { height: 'auto', ...controlHeightRows(compact ? `${COMPACT_CHIP}px` : control.height) } : {}),
    'background-color': tab && selected ? '$ui.accent' : focused || selected ? '$ui.controlHover' : '$ui.control',
    'border-color': focused && tab && selected ? '$ui.ink' : focused ? '$ui.accent' : checked && selected ? '$ui.ink' : '$ui.glassEdge',
    ...(focused && tab ? { 'box-shadow': tabFocusRing(look.ui) } : {}) }),
  compact && (iconOnly || singleLine) ? { height: COMPACT_CHIP } : null,
  disabled ? { opacity: 0.5 } : null,
  iconOnly ? { paddingLeft: 0, paddingRight: 0, aspectRatio: 1, alignItems: 'center' as const } : null,
  frame ? { ...frame, minHeight: 0 } : null];
  const hidden = Platform.OS === 'web' ? { visibility: 'hidden' } as never : { opacity: 0 };
  const content = tab
    ? <View pointerEvents="none" style={{ position: 'relative' }}>
      {/* The bold copy reserves the selected size. A width-only copy accommodates faces such as
          Mochi where the regular advance can be wider. Both share the overlay's padded box. */}
      <Text accessible={false} numberOfLines={1} style={[look.text({ ...controlText, 'font-weight': '700' }), CENTRED, hidden]}>{label}</Text>
      <Text accessible={false} numberOfLines={1} style={[look.text(controlText), CENTRED, hidden, { height: 0 }]}>{label}</Text>
      {/* The overlay is centred by layout, which keeps the native TV line centred at its scale. */}
      <View style={[StyleSheet.absoluteFill, { left: intrinsicLabelPaintInset(0), right: intrinsicLabelPaintInset(0), justifyContent: 'center' }]}>
        <Text accessible={false} numberOfLines={1} style={[text, CENTRED]}>{label}</Text>
      </View>
    </View>
    : <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      {checked && selected && <Glyph symbol="checkmark" size={glyphSize} color={ink} />}
      {icon && (progress
        ? <View testID={progress.testID} style={{ width: glyphSize, height: glyphSize, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator size="small" color={ink} style={{ transform: [{ scale: glyphSize / 20 }] }} />
          </View>
        : <Glyph symbol={icon} size={glyphSize} color={ink} />)}
      {!iconOnly && <Text accessible={false} numberOfLines={wrapLabel ? undefined : 1} style={[text, CENTRED, (wrapLabel || singleLine) && { flexShrink: 1, minWidth: 0 }]}>{label}</Text>}
      {!!badge && !singleLine && !iconOnly && <View style={[look.box({ 'min-width': '20px', height: '20px', padding: '0px 6px', 'border-radius': '10px', 'background-color': '$ui.accent', 'align-items': 'center', 'justify-content': 'center' })]}>
        <Text accessible={false} style={[look.text({ color: '$ui.onAccent', 'font-size': '12px', 'font-weight': '700' }), CENTRED]}>{badge}</Text>
      </View>}
      {trailing && <Glyph symbol={trailing} size={Math.round(glyphSize * 0.8)} color={look.ui.inkSecondary} />}
    </View>;
  const badgeOverlay = !!badge && (iconOnly || singleLine) && <View pointerEvents="none" style={[
    look.box({ 'min-width': '18px', height: '18px', padding: '0px 3px', 'border-radius': '9px',
      'background-color': '$ui.accent', 'align-items': 'center', 'justify-content': 'center' }),
    { position: 'absolute', top: -look.px(4), right: -look.px(4) },
  ]}>
    <Text accessible={false} allowFontScaling={false} numberOfLines={1}
      style={[look.text({ color: '$ui.onAccent', 'font-size': '11px', 'font-weight': '700' }), CENTRED]}>{badge}</Text>
  </View>;
  return <FocusPressable ref={bind} onLayout={onLayout} nativeID={id} testID={testID} accessibilityRole={role === 'radio' ? 'radio' : role}
    accessibilityLabel={progress ? `${accessibilityLabel ?? label}, ${progress.label}` : accessibilityLabel ?? label}
    disabled={disabled} focusable={focusable} accessibilityState={{ disabled, selected, checked: checked ? selected : undefined, expanded, busy: !!progress || undefined }}
    {...(Platform.OS === 'web' ? { 'aria-selected': tab ? selected : undefined, 'aria-checked': checked ? selected : undefined, 'aria-expanded': expanded, ...(tab ? { dataSet: { velaFocus: 'frame' } } : {}) } : {})}
    hasTVPreferredFocus={claim} nextFocusDown={nextFocusDown} nextFocusUp={nextFocusUp} nextFocusLeft={nextFocusLeft ?? link.nextFocusLeft} nextFocusRight={link.nextFocusRight} onFocus={event => { focus(true); link.focused?.(); onFocus?.(); if (Platform.OS === 'web') revealOnWeb(event.target as unknown as HTMLElement, pinned && tab); }} onBlur={() => { focus(false); onBlur?.(); }} onPress={onPress}
    // A phone's pressable is the 44pt target, the pill drawn inside it (taller with larger text).
    style={[compact ? { minHeight: 44, justifyContent: 'center', flexShrink: 0 } : pill, (singleLine || wrapLabel) && { maxWidth: '100%' }]}>
    {compact ? <View style={pill}>{content}{badgeOverlay}</View> : <>{content}{badgeOverlay}</>}
  </FocusPressable>;
});

export function ToolbarField({ children, width, flex }: { children: ReactNode; width?: number; flex?: boolean }) {
  const look = useLook();
  return <InheritedContext.Provider value={{ rows: { color: look.ui.ink, 'font-family': look.ui.font, 'font-size': `${look.ui.controlFontSize}px`, 'font-weight': '500' }, fontSize: look.ui.controlFontSize }}>
    {/* On the web the edge is drawn inside, so the select or field itself fills the whole 44px target. */}
    <View style={[look.box({ ...control, height: 'auto', ...controlHeightRows(control.height) }), width ? { width } : {}, flex ? { flexGrow: 1, flexShrink: 1, minWidth: 0 } : {}, Platform.OS === 'web' && { borderWidth: 0, boxShadow: `inset 0px 0px 0px 1px ${look.ui.glassEdge}` } as never]}>{children}</View>
  </InheritedContext.Provider>;
}

/** Brings a focused control into view on the web. A tab in a strip pinned above the titles only
 * scrolls its strip sideways: nothing above it may scroll the page. */
function revealOnWeb(target: HTMLElement, sideways: boolean) {
  if (!sideways) {
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return;
  }
  let strip = target.parentElement;
  while (strip && !(strip.scrollWidth > strip.clientWidth && /auto|scroll/.test(getComputedStyle(strip).overflowX))) strip = strip.parentElement;
  if (!strip) return;
  const own = target.getBoundingClientRect(), frame = strip.getBoundingClientRect();
  if (own.left < frame.left) strip.scrollLeft -= frame.left - own.left;
  else if (own.right > frame.right) strip.scrollLeft += own.right - frame.right;
}
