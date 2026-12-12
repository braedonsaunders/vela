// A chrome control: an icon, or an icon with a short word (Go live). Pointer platforms wash it on hover; keyboards and TV remotes
// show the document's accent ring on the button itself, and on TV the focused control fills
// with the ink and wears the ring too, so it reads from across the room and stands apart from
// the play toggle, which is always filled.
import { FocusPressable as Pressable } from '../../focus';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode, type RefObject } from 'react';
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

export function ChromeButton({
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
