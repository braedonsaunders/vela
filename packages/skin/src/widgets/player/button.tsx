// A chrome control: an icon, or an icon with a short word (Go live). Pointer platforms wash it on hover; keyboards and TV remotes
// show the document's accent ring on the button itself, and on TV the focused control fills
// with the ink and wears the ring too, so it reads from across the room and stands apart from
// the play toggle, which is always filled.
import { FocusPressable as Pressable } from '../../focus';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Text, View, type GestureResponderEvent, type ViewStyle } from 'react-native';
import { focusElement, focusTarget, type Focusable } from '../../escape';
import { isFocusVisible } from '../../focus-visible';
import { PlayerIcon, type PlayerIconName } from './icons';
import type { PlayerLook } from './look';
import { COMPACT_FACE, focusOutline, PLAYER_BUTTON_WIDTH } from './phone-layout';
import { useFocusClaim } from '../common/focus-claim';

export type RowFocusEvent = 'attach' | 'focus' | 'blur' | 'detach';
export const RowFocus = createContext<((id: string, event: RowFocusEvent) => void) | null>(null);
/** Inside a phone's button row: a face as large as its target keeps its focus outline inside it. */
export const OutlineInside = createContext(false);

export function focusPlayerButton(id: string): boolean {
  if (!focusElement(id)) return false;
  const active = globalThis.document?.activeElement;
  return active === undefined || (active?.getAttribute('data-testid') === id &&
    !active.matches(':disabled, [aria-disabled="true"]'));
}

interface Props {
  look: PlayerLook;
  icon: PlayerIconName;
  stepSeconds?: number;
  leading?(ink: string): ReactNode;
  roomy?: boolean;
  label: string;
  /** A word drawn beside the icon: the button widens to fit it, with the same face and focus. */
  text?: string;
  onPress?(): void;
  nativeToggle?: { session: string; source: number };
  onNativeToggle?(paused: boolean): void;
  onActivate?(event: GestureResponderEvent): void;
  /** The play toggle: filled with the ink. */
  primary?: boolean;
  disabled?: boolean;
  /** A menu button whose menu is open, or a toggle that is on. */
  selected?: boolean;
  /** A smaller visible highlight inside the unchanged pointer/touch target. */
  compact?: boolean;
  size?: number;
  /** The visible face inside the touch target, when it is smaller than `size`. */
  face?: number;
  preferred?: boolean;
  testID?: string;
  onFocusChange?(focused: boolean): void;
  nextFocusForward?: number;
  /** The button's view, so the chrome can move TV focus onto it. */
  buttonRef?: RefObject<Focusable | null>;
}

export const NativeButtons = createContext<import('./native-controls-contract').ControlsButtonView | undefined>(undefined);

export function ChromeButton(props: Props) {
  const Surface = useContext(NativeButtons);
  return Surface && props.testID ? <NativeChromeButton {...props} Surface={Surface} /> : <ReactChromeButton {...props} />;
}

/** The view of a native control, known to the player's focus by its name. */
function useNativeControl(testID: string | undefined, disabled?: boolean,
  rowFocus?: ((id: string, event: RowFocusEvent) => void) | null, buttonRef?: RefObject<Focusable | null>) {
  const release = useRef<() => void>(undefined);
  return useCallback((target: React.ComponentRef<typeof View> & { focusControl(): void } | null) => {
    release.current?.();
    if (testID && !disabled) rowFocus?.(testID, target ? 'attach' : 'detach');
    const handle = target && Object.assign(target, { requestTVFocus: () => target.focusControl() });
    if (buttonRef) buttonRef.current = disabled ? null : handle;
    release.current = !handle || disabled ? undefined : focusTarget(testID)(handle);
  }, [buttonRef, disabled, rowFocus, testID]);
}

/** A card over the picture that the host draws: its highlight moves with the remote, not with the app's next render. */
export function NativePlayerCard({ Surface, look, id, label, fill, focusFill, nextDown, style, onFocusChange, onPress, children }: {
  Surface: NonNullable<React.ContextType<typeof NativeButtons>>; look: PlayerLook; id: string; label: string;
  fill: string; focusFill: string; nextDown?: number; style: ViewStyle;
  onFocusChange(focused: boolean): void; onPress(): void; children: ReactNode;
}) {
  const ref = useNativeControl(id);
  const model = useMemo(() => ({
    ink: look.ink, accent: look.accent, hover: look.controlHover, popover: look.popover,
    tooltip: false, tooltipSize: look.size(12), label, id, radius: look.radiusControl, face: 0,
    outlineWidth: PLAYER_CARD_OUTLINE, outlineOffset: 0, filled: false, selected: false, disabled: false,
    tv: look.tv, still: look.still, card: { fill, focus: focusFill },
  }), [look, label, id, fill, focusFill]);
  return (
    <Surface ref={ref} testID={id} preferred={false} nextDown={nextDown} model={model} style={{ flex: 1, minWidth: 0 }}
      diagnostics={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'}
      onControlFocus={({ nativeEvent: { focused } }) => onFocusChange(focused)}
      onControlPress={event => { if (event.nativeEvent.id === id) onPress(); }}>
      {/* The host lays out one child, over the whole card. */}
      <View collapsable={false} pointerEvents="none" aria-hidden style={[{ flex: 1, alignSelf: 'stretch' }, style]}>{children}</View>
    </Surface>
  );
}

/** The width of a card's outline, which its contents leave room for. */
export const PLAYER_CARD_OUTLINE = 2;

function NativeChromeButton({
  Surface, look, icon, leading, stepSeconds, roomy, label, text, onPress, onActivate, primary, disabled,
  selected, compact, size, face: faceSize, preferred, testID, onFocusChange, nextFocusForward, buttonRef,
  nativeToggle, onNativeToggle,
}: Props & { Surface: NonNullable<React.ContextType<typeof NativeButtons>> }) {
  const rowFocus = useContext(RowFocus);
  const inside = useContext(OutlineInside);
  const box = look.size(size ?? (primary ? 52 : PLAYER_BUTTON_WIDTH));
  const face = faceSize !== undefined ? look.size(faceSize) : compact && !look.tv ? look.size(COMPACT_FACE) : box;
  const outline = focusOutline(look.tv, look.size, face, box, inside);
  const ref = useNativeControl(testID, disabled, rowFocus, buttonRef);
  const contents = (ink: string) => (
    <>
      {leading ? leading(ink) : <PlayerIcon name={icon} stepSeconds={stepSeconds} size={look.size(text ? 18 : 22)} color={ink} />}
      {text ? <Text numberOfLines={1} style={look.text(roomy ? 16 : 13, 600, ink)}>{text}</Text> : null}
    </>
  );
  const model = useMemo(() => ({
    ink: look.ink, accent: look.accent, hover: look.controlHover, popover: look.popover,
    tooltip: !text, tooltipFont: look.text(12).fontFamily, tooltipSize: look.size(12),
    label, id: testID ?? '', toggle: nativeToggle, radius: look.radiusControl,
    face, outlineWidth: outline.width, outlineOffset: outline.offset, filled: !!primary,
    selected: !!selected, disabled: !!disabled, tv: look.tv, still: look.still,
  }), [look, label, text, testID, nativeToggle, face, outline.width, outline.offset, primary, selected, disabled]);
  return (
    <Surface ref={ref} testID={testID} preferred={!!preferred} nextForward={nextFocusForward}
      diagnostics={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'} model={model}
      style={{ width: text ? undefined : box, height: box, alignItems: 'center', justifyContent: 'center' }}
      onControlFocus={({ nativeEvent: { focused } }) => {
        if (testID) rowFocus?.(testID, focused ? 'focus' : 'blur');
        onFocusChange?.(focused);
      }}
      onControlPress={event => {
        if (event.nativeEvent.id !== testID) return;
        if (event.nativeEvent.paused !== undefined && onNativeToggle) onNativeToggle(event.nativeEvent.paused);
        else if (onActivate) onActivate(event as unknown as GestureResponderEvent);
        else onPress?.();
      }}>
      <View collapsable={false} pointerEvents="none" aria-hidden style={{ alignSelf: 'stretch', height: box, justifyContent: 'center' }}>
        <View collapsable={false} style={{
          flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: look.size(roomy ? 10 : 6),
          paddingHorizontal: text ? look.size(roomy ? 20 : 12) : 0, opacity: primary ? 0 : 1,
        }}>{contents(look.ink)}</View>
        <View collapsable={false} style={{
          position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center',
          alignItems: 'center', flexDirection: 'row', gap: look.size(roomy ? 10 : 6), opacity: primary ? 1 : 0,
        }}>{contents(look.inkInverse)}</View>
      </View>
    </Surface>
  );
}

function ReactChromeButton({
  look,
  icon,
  leading,
  stepSeconds,
  roomy,
  label,
  text,
  onPress,
  onActivate,
  primary,
  disabled,
  selected,
  compact,
  size,
  face: faceSize,
  preferred,
  testID,
  onFocusChange,
  nextFocusForward,
  buttonRef,
}: Props) {
  const rowFocus = useContext(RowFocus);
  const release = useRef<() => void>(undefined);
  const ref = useCallback((target: Focusable | null) => {
    if (testID && !disabled) rowFocus?.(testID, target ? 'attach' : 'detach');
    release.current?.();
    release.current = disabled ? undefined : focusTarget(testID)(target);
    if (buttonRef) buttonRef.current = disabled ? null : target;
  }, [testID, buttonRef, disabled, rowFocus]);
  const claim = useFocusClaim(preferred);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const box = look.size(size ?? (primary ? 52 : PLAYER_BUTTON_WIDTH));
  const face = faceSize !== undefined ? look.size(faceSize) : compact && !look.tv ? look.size(COMPACT_FACE) : box;
  const outline = focusOutline(look.tv, look.size, face, box, useContext(OutlineInside));
  const filled = primary || (look.tv && focus);
  const wash = selected || hover ? look.controlHover : 'transparent';
  const ink = filled ? look.inkInverse : look.ink;
  const style: ViewStyle = {
    width: text ? undefined : box,
    height: box,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: disabled ? 0.35 : 1,
    outlineWidth: 0,
    transform: [{ scale: look.tv && focus && !look.still ? 1.1 : 1 }],
  };
  const faceStyle: ViewStyle = {
    width: text ? undefined : face,
    height: face,
    borderRadius: Math.min(look.radiusControl, face / 2),
    flexDirection: 'row',
    gap: look.size(roomy ? 10 : 6),
    paddingHorizontal: text ? look.size(roomy ? 20 : 12) : 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: filled ? look.ink : wash,
    outlineColor: look.accent,
    outlineStyle: 'solid',
    outlineWidth: focus ? outline.width : 0,
    outlineOffset: outline.offset,
  };
  return (
    <Pressable
      ref={ref as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      focusable={!disabled}
      nextFocusForward={nextFocusForward}
      hasTVPreferredFocus={claim}
      testID={testID}
      {...(roomy ? { dataSet: { velaFocus: 'frame', velaPlayerAction: 'true' } } : {})}
      onPress={onActivate ?? onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      onFocus={event => {
        if (testID && !disabled) rowFocus?.(testID, 'focus');
        setFocus(isFocusVisible(event.currentTarget));
        onFocusChange?.(true);
      }}
      onPointerDown={event => {
        if (onActivate && typeof document !== 'undefined') event.preventDefault();
        setFocus(false);
      }}
      onBlur={() => {
        if (testID) rowFocus?.(testID, 'blur');
        setFocus(false);
        onFocusChange?.(false);
      }}
      style={style}
    >
      <View pointerEvents="none" style={faceStyle}>
        {leading ? leading(ink) : <PlayerIcon name={icon} stepSeconds={stepSeconds} size={look.size(text ? 18 : 22)} color={ink} />}
        {text ? <Text numberOfLines={1} style={look.text(roomy ? 16 : 13, 600, ink)}>{text}</Text> : null}
      </View>
    </Pressable>
  );
}
