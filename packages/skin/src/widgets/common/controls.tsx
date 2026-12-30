// The foundation surfaces' controls, in the Vela base's look (packages/skin/src/resolve/vela-base): pills,
// fields, the waiting pulse, a code drawn one tile per character, headings and alerts. Each
// tracks its own hover, focus and pressed states, so the same look works by pointer, keyboard,
// the tvOS focus engine and a D-pad.
import { focusTarget } from '../../escape';
import { FocusPressable as Pressable } from '../../focus';
import { msg } from '@vela/core';
import { BlurView } from 'expo-blur';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import { useAuthLayout } from '../auth/layout-context';
import { DISPLAY_LINE_HEIGHT } from '../auth/layout';
import { TextField } from './text-field';
import { FieldEntry } from './field-entry';
import { fillFieldEditor } from './field-entry-layout';
import { FieldFrame } from './field-frame';
import { afterKeyboardReturn } from './keyboard-return';
import { TvKeyboard } from './tv-keyboard';
import { guidedTvFocus, isTvFocus, systemTvFocus, useOwnTvKeyboard } from '../../tv-focus';
import Animated from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { display, eyebrow, filledPillFocus, focusRing, pill } from '../../resolve/vela-base/look';
import { field as fieldRows } from '../../resolve/vela-base/auth';
import { SYMBOLS, viewBoxAspect } from '../../icons';
import type { Css } from '../../translate';
import { useLook } from './look';
import { useSheetScale } from '../../sheet-styles';
import { useFocusClaim } from './focus-claim';
import { isFocusVisible } from '../../focus-visible';

const web = Platform.OS === 'web';
/** A pressable that runs the look's CSS transitions (background, scale) as a document box does. */
export const APressable = Animated.createAnimatedComponent(Pressable);
/** The platform ring is replaced by the control's own focus look. */
export const NO_RING = (web ? { outlineStyle: 'none' } : {}) as unknown as ViewStyle;

export interface Interaction {
  hover: boolean;
  focus: boolean;
  pressed: boolean;
}

const canHover = () => !web || typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(hover: hover)').matches;

/** Hover, focus and pressed for one control, with the handlers that keep them. */
export function useInteraction() {
  const [state, setState] = useState<Interaction>({ hover: false, focus: false, pressed: false });
  const set = (key: keyof Interaction, on: boolean) => setState(s => (s[key] === on ? s : { ...s, [key]: on }));
  const handlers = {
    // A touch screen's browser reports a hover on the last tapped control and keeps it: only a
    // pointer that can hover shows the hover look, so a tapped text action never keeps a pill.
    onHoverIn: () => { if (canHover()) set('hover', true); },
    onHoverOut: () => set('hover', false),
    // A tap or click focuses the control on the web; only keyboard and remote focus shows the ring.
    onFocus: (event?: { target?: unknown }) => set('focus', isFocusVisible(event?.target)),
    onBlur: () => set('focus', false),
    onPressIn: () => set('pressed', true),
    onPressOut: () => set('pressed', false),
  };
  return { state, handlers };
}

/** Rows with the overlays in force: hover, then focus (on TV, focus also shows the hover look). */
export function overlaid(
  rows: Css,
  state: Interaction,
  looks: { hover?: Css; focus?: Css; disabled?: Css },
  disabled = false,
): Css {
  const out = { ...rows };
  if (disabled) return Object.assign(out, looks.disabled);
  if (state.hover || (isTvFocus() && state.focus)) Object.assign(out, looks.hover);
  if (state.focus) Object.assign(out, looks.focus);
  return out;
}

export function Words({
  rows,
  lines,
  children,
  style,
  maxScale,
  ...a11y
}: {
  rows: Css;
  lines?: number;
  children: ReactNode;
  style?: TextStyle;
  /** The most the viewer's text size may enlarge it (a display title keeps its composition). */
  maxScale?: number;
  accessibilityRole?: 'header' | 'alert' | 'text';
  accessibilityLabel?: string;
  testID?: string;
}) {
  const look = useLook();
  // The signed-out stage keeps its composition at the largest text sizes: words grow, within reason.
  const auth = !!useAuthLayout();
  return (
    <Text style={[look.text(rows), style]} numberOfLines={lines} ellipsizeMode={lines ? 'tail' : undefined} maxFontSizeMultiplier={maxScale ?? (auth ? 1.5 : undefined)} {...a11y}>
      {children}
    </Text>
  );
}

export function Glyph({ symbol, size, color, inPoints = false }: { symbol: string; size: number; color: string; inPoints?: boolean }) {
  const scale = useSheetScale();
  const height = inPoints ? size : size * scale;
  const glyph = SYMBOLS[symbol];
  if (!glyph) return null;
  const viewBox = glyph.viewBox ?? '0 0 24 24';
  const width = Math.round(height * viewBoxAspect(viewBox) * 100) / 100;
  return (
    <Svg width={width} height={height} viewBox={viewBox} pointerEvents="none">
      {glyph.layers
        ? glyph.layers.map((layer, i) => (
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
        : glyph.paths.map((d, i) =>
          glyph.stroke ? (
            <Path
              key={i}
              d={d}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <Path key={i} d={d} fill={color} />
          ),
        )}
    </Svg>
  );
}

/** An eyebrow over a display title, as the base's sign-in heads its card. */
export function Heading({ eyebrow: over, title, lines = 2, accessibilityLabel }: {
  eyebrow?: string; title: string; lines?: number; accessibilityLabel?: string;
}) {
  const layout = useAuthLayout();
  return (
    <View style={{ gap: layout?.tight ? 4 : 10 }}>
      {over && !layout?.tight ? <Words rows={{ ...eyebrow, 'font-size': '12px', color: '$ui.accent' }}>{over}</Words> : null}
      <Words rows={{ ...display, 'font-size': `${layout?.headingSize ?? 42}px`, 'line-height': String(DISPLAY_LINE_HEIGHT) }} lines={lines} maxScale={1.4}
        accessibilityRole="header" accessibilityLabel={accessibilityLabel} aria-level={1}>
        {title}
      </Words>
    </View>
  );
}

export function Label({ children }: { children: string }) {
  return <Words rows={{ ...eyebrow, 'font-size': '12px', color: '$ui.inkQuiet' }}>{children}</Words>;
}

/** A failure the viewer should read: announced, in the accent ink. On the signed-out stage it is
 * a card of its own, with the alert mark, so a refusal never reads as an ordinary line of text. */
export function Alert({ children }: { children: string }) {
  const centred = !!useAuthLayout();
  const look = useLook();
  if (!centred) {
    return (
      <Words rows={{ 'font-size': '14px', 'line-height': '1.5', color: '$ui.accent' }} accessibilityRole="alert">
        {children}
      </Words>
    );
  }
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="assertive" testID="auth-alert"
      style={[look.box({ 'flex-direction': 'row', gap: '12px', 'align-items': 'flex-start', padding: '14px 16px', 'border-radius': '16px',
        'background-color': '$ui.alert', border: '1px solid $ui.accent' }), { borderColor: `${look.ui.accent}66` }]}>
      <View style={{ paddingTop: look.sheetPx(1) }}><Glyph symbol="alert" size={20} color={look.ui.accent} /></View>
      <Words rows={{ 'font-size': '15px', 'line-height': '1.45', color: '$ui.ink' }} style={{ flex: 1 }}>{children}</Words>
    </View>
  );
}

/** The base's waiting mark: three breathing dots, still under reduced motion. */
export function Pulse() {
  const look = useLook();
  const dot = look.box({ width: '7px', height: '7px', 'border-radius': '4px', 'background-color': '$ui.accent' });
  return (
    <View
      style={{ flexDirection: 'row', gap: 8 }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {[0, 180, 360].map(delay => (
        <Animated.View key={delay} style={[dot, look.still ? { opacity: 0.8 } : look.motion(`velaPulse${delay}`)]} />
      ))}
    </View>
  );
}

/** A waiting line: the pulse beside what is being waited for. */
export function Waiting({ children }: { children: string }) {
  const centred = !!useAuthLayout();
  return (
    <View
      style={{ flexDirection: 'row', gap: 10, alignItems: 'center', alignSelf: centred ? 'center' : undefined }}
      accessibilityRole="text"
      accessibilityLiveRegion="polite"
    >
      <Pulse />
      <Words rows={{ 'font-size': centred ? '15px' : '14px', color: '$ui.inkSecondary' }}>{children}</Words>
    </View>
  );
}

/** A code drawn one tile per character, read aloud whole. `large`: the code is the page's
 * centrepiece, readable at arm's length. */
export function CodeTiles({ code, testID, large = false }: { code: string; testID?: string; large?: boolean }) {
  const look = useLook();
  const layout = useAuthLayout();
  const tile = look.box({
    flex: '1',
    'max-width': large ? '64px' : '44px',
    height: large ? '82px' : '54px',
    'align-items': 'center',
    'justify-content': 'center',
    'border-radius': large ? '18px' : '12px',
    'background-color': '#0c0e12e6',
    border: '1px solid $ui.glassEdgeStrong',
    'box-shadow': large ? '0px 18px 40px #00000066, inset 0px 1px 0px #ffffff33' : 'inset 0px 1px 0px #ffffff2e',
  });
  const ink = look.text({
    'font-family': 'ui-monospace, "SF Mono", Menlo, monospace',
    'font-size': large ? '40px' : '24px',
    'font-weight': '600',
    color: '$ui.accent',
  });
  return (
    <View
      style={{ flexDirection: 'row', width: '100%', gap: large ? 10 : 6, justifyContent: 'center' }}
      accessible
      accessibilityLabel={code}
      testID={testID}
    >
      {[...code].map((char, i) => (
        <Animated.View key={i} style={[tile, !layout?.compact && look.motion('velaCodeIn', i, { step: large ? 90 : 45, cap: 12 })]}>
          <Text style={ink} maxFontSizeMultiplier={1.2}>{char}</Text>
        </Animated.View>
      ))}
    </View>
  );
}

interface PillProps {
  label: string;
  labelContent?: ReactNode;
  labelSize?: number;
  /** The caller uses the skin document's units. */
  documentUnits?: boolean;
  onPress(): void;
  primary?: boolean;
  height?: number;
  disabled?: boolean;
  /** Draws the pulse in place of the label's start while something is in flight. */
  busy?: boolean;
  testID?: string;
  focusId?: string;
  /** Fill the column (sign-in buttons), or hug the label where the column places it (Cancel). */
  align?: 'stretch' | 'center' | 'flex-start';
  children?: ReactNode;
  /** On a TV, take focus when this turns on (once; see focus-claim.ts). */
  preferFocus?: boolean;
  /** Use the primary pill's filled face while focused. */
  fillOnFocus?: boolean;
}

/** The base's pill button: primary in ink, or ghost glass. */
export function Pill({
  label,
  labelContent,
  labelSize = 15,
  documentUnits = false,
  onPress,
  primary = false,
  height = 52,
  disabled = false,
  busy = false,
  testID,
  focusId,
  align = 'stretch',
  children,
  preferFocus,
  fillOnFocus = false,
}: PillProps) {
  // Auth lays out its buttons together with the rest of the document.
  const insideRing = !!useAuthLayout();
  const useDocumentUnits = insideRing || documentUnits;
  const look = useLook(useDocumentUnits ? 'document' : 'sheet');
  const { state, handlers } = useInteraction();
  const claim = useFocusClaim(preferFocus);
  const rows = overlaid(
    {
      ...pill(primary, height),
      'padding-left': '28px',
      'padding-right': '28px',
      'align-self': align,
    },
    state,
    {
      hover: primary
        ? { 'background-color': '$ui.inkHover' }
        : { 'background-color': '$ui.controlHover', 'border-color': '$ui.glassEdgeStrong' },
      focus: {
        ...(fillOnFocus ? filledPillFocus(look.still) : {}),
        'box-shadow': insideRing ? 'none' : focusRing,
      },
      disabled: primary ? { 'background-color': '$ui.controlHover', color: '$ui.inkQuiet' } : { opacity: '0.42' },
    },
    disabled,
  );
  const { style, blur } = look.layer(rows);
  const ink = look.text({ color: rows.color, 'font-size': `${labelSize}px`, 'font-weight': rows['font-weight'] });
  return (
    <APressable
      ref={focusId ? focusTarget(focusId) : undefined}
      onPress={onPress}
      disabled={disabled}
      focusable={!disabled}
      hasTVPreferredFocus={claim}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      testID={testID}
      {...handlers}
      style={[
        style,
        { flexDirection: 'row', gap: useDocumentUnits ? 10 : look.sheetPx(10), overflow: 'hidden', flexShrink: 0, ...(look.sheetScale !== 1 ? { maxWidth: '100%' } : {}) },
        state.pressed && !disabled ? { opacity: 0.65 } : null,
        NO_RING,
      ]}
    >
      {blur && !web ? (
        <BlurView intensity={Math.min(100, Math.round(blur * 2.5))} tint="dark" style={StyleSheet.absoluteFill} />
      ) : null}
      {busy ? <Pulse /> : null}
      {children}
      {labelContent ?? <Text style={ink} numberOfLines={1} maxFontSizeMultiplier={1.3}>{label}</Text>}
      {insideRing && state.focus && !disabled ? (
        <View pointerEvents="none" style={look.box({
          position: 'absolute', inset: '2px', 'border-radius': '$ui.radiusControl', border: '2px solid $ui.accent',
        })} />
      ) : null}
    </APressable>
  );
}

export interface FieldHandle {
  focus(): void;
  restoreFocus(): void;
}

interface FieldProps {
  label: string;
  value: string;
  onChangeText(value: string): void;
  onSubmit?(): void;
  inputRef?: Ref<FieldHandle>;
  secure?: boolean;
  kind?: 'url' | 'username' | 'password' | 'search';
  placeholder?: string;
  testID?: string;
  /** Android TV's own keyboard: the words on its done key (Done, Next by default for a username). */
  doneLabel?: string;
  /** On a TV, the field takes focus as its step appears (the address, then the username). */
  preferred?: boolean;
  /** No label drawn above it: the label is the placeholder (still its accessible name). */
  bare?: boolean;
}

const KINDS = {
  url: { autoComplete: 'url', content: 'URL', keyboard: 'url', submit: 'go' },
  username: { autoComplete: 'username', content: 'username', keyboard: 'default', submit: 'next' },
  password: { autoComplete: 'current-password', content: 'password', keyboard: 'default', submit: 'go' },
  search: { autoComplete: 'off', content: 'none', keyboard: 'default', submit: 'done' },
} as const;

/** The base's sign-in field: a label over a glass input that rings in the accent on focus. */
export function Field(props: FieldProps) {
  return useOwnTvKeyboard() ? <KeyboardField {...props} /> : <SystemField {...props} />;
}

/** Keep a real editor in the form while offering a D-pad keyboard beside it. */
function KeyboardField({ onSubmit, ...props }: FieldProps) {
  const [typing, setTyping] = useState(false);
  const entry = useRef<ComponentRef<typeof Pressable>>(null);
  const move = useRef<(() => void) | undefined>(undefined);
  const { label, kind = 'username', value, onChangeText, placeholder: hint, testID, doneLabel, bare } = props;
  const placeholder = hint ?? (bare ? label : undefined);
  useEffect(() => () => move.current?.(), []);

  return <>
    <SystemField {...props} entryRef={entry} onSubmit={onSubmit} openKeyboard={() => setTyping(true)} />
    {typing ? (
      <TvKeyboard
        kind={kind}
        label={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        doneLabel={doneLabel ?? (kind === 'username' ? 'Next' : 'Done')}
        onDone={() => {
          setTyping(false);
          // Let the dialog restore focus to the activity before Next moves to another editor.
          if (onSubmit) move.current = afterKeyboardReturn(onSubmit);
        }}
        onClose={() => setTyping(false)}
        returnFocus={entry}
        testID={testID ? `${testID}-keyboard` : undefined}
      />
    ) : null}
  </>;
}

function SystemField({ label, value, onChangeText, onSubmit, kind = 'username', placeholder: hint, testID, inputRef,
  preferred, bare, openKeyboard, entryRef }: FieldProps & {
  openKeyboard?: () => void;
  entryRef?: Ref<ComponentRef<typeof Pressable>>;
}) {
  const placeholder = hint ?? (bare ? label : undefined);
  const layout = useAuthLayout();
  const look = useLook(layout ? 'document' : 'sheet');
  const { state, handlers } = useInteraction();
  const rows = overlaid({ ...fieldRows, ...(layout?.tight ? { height: '44px' } : {}) } as Css, state, {
    hover: { 'border-color': '$ui.glassEdgeStrong' },
  });
  const box = look.box(rows);
  const ink = look.text({ 'font-size': rows['font-size'] ?? '16px', color: rows.color ?? '$ui.ink' });
  const traits = KINDS[kind];
  const editor = useRef<ComponentRef<typeof TextField>>(null);
  const around = useRef<ComponentRef<typeof Pressable>>(null);
  const bindAround = useCallback((node: ComponentRef<typeof Pressable> | null) => {
    around.current = node;
    if (typeof entryRef === 'function') entryRef(node);
    else if (entryRef) entryRef.current = node;
  }, [entryRef]);
  const [restore, setRestore] = useState(false);
  const claim = useFocusClaim(preferred || restore);
  const selectToEdit = guidedTvFocus();
  const edit = openKeyboard ?? (() => editor.current?.focus());
  useEffect(() => {
    if (restore) setRestore(false);
  }, [restore]);
  useImperativeHandle(inputRef, () => ({
    focus: edit,
    restoreFocus: () => {
      // Native TV editors enter text mode on imperative focus. Request D-pad focus instead.
      if (systemTvFocus() || selectToEdit) setRestore(true);
      else editor.current?.focus();
    },
  }), [edit, selectToEdit]);
  const field = (
    <TextField keyboardManaged
      ref={editor}
      destination={selectToEdit ? around : undefined}
      hasTVPreferredFocus={!selectToEdit && claim}
      focusable={openKeyboard ? false : undefined}
      showSoftInputOnFocus={openKeyboard ? false : undefined}
      value={value}
      onChangeText={onChangeText}
      onSubmitEditing={onSubmit}
      selectionColor={look.ui.accent}
      secureTextEntry={kind === 'password'}
      autoComplete={traits.autoComplete}
      textContentType={traits.content}
      keyboardType={traits.keyboard}
      returnKeyType={traits.submit}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      placeholder={placeholder}
      placeholderTextColor={look.ui.inkQuiet}
      accessibilityLabel={label}
      testID={testID}
      onFocus={handlers.onFocus}
      onBlur={handlers.onBlur}
      style={[ink, fillFieldEditor, NO_RING as TextStyle]}
    />
  );
  return (
    <View style={{ gap: layout?.tight ? 4 : layout ? 8 : look.sheetPx(8) }}>
      {!layout?.minimal && !bare ? <Label>{label}</Label> : null}
      <FieldFrame focused={state.focus} style={[box, openKeyboard && { flexDirection: 'row', alignItems: 'center' }, isTvFocus() && state.focus && { transform: [{ scale: 1.025 }] }]} onPointerEnter={handlers.onHoverIn} onPointerLeave={handlers.onHoverOut}>
        {selectToEdit ? (
          <FieldEntry fill ref={bindAround} hasTVPreferredFocus={claim} accessibilityLabel={label}
            onPress={edit} onFocus={handlers.onFocus} onBlur={handlers.onBlur}>
            {field}
          </FieldEntry>
        ) : field}
        {openKeyboard ? (
          <Pressable accessibilityRole="button" accessibilityLabel={msg('ui.velaSearchKeyboard')} accessibilityHint={label}
            onPress={openKeyboard} testID={testID ? `${testID}-open-keyboard` : undefined}
            style={{ paddingHorizontal: layout ? 10 : look.sheetPx(10), paddingVertical: layout ? 8 : look.sheetPx(8) }}>
            <Text style={look.text({ 'font-size': '13px', color: '$ui.inkSecondary' })}>{msg('ui.velaSearchKeyboard')}</Text>
          </Pressable>
        ) : null}
      </FieldFrame>
    </View>
  );
}
