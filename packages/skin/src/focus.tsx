import { forwardRef, useEffect, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { InsetFocusRing } from './focus-ring';
import { drawsOwnFocus, FOCUS_CSS } from './focus-style';
import { isTvFocus } from './tv-focus';

/** Install once per document; keyboard focus is independent of any skin's authored look. */
export function useFocusStyles() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || document.getElementById('vela-focus')) return;
    const style = document.createElement('style');
    style.id = 'vela-focus';
    style.textContent = FOCUS_CSS;
    document.head.appendChild(style);
  }, []);
}

interface FocusPressableProps extends PressableProps {
  /** The whole screen is this target (an open photo), so a ring around it would say nothing. */
  bare?: boolean;
}

/** A widget's press target. Widgets draw their own focus looks (a filled button, a lit row). One that
 * brings none gets the shared ring: the web's :focus-visible rule, and an inset ring on a native TV. */
export const FocusPressable = forwardRef<ComponentRef<typeof Pressable>, FocusPressableProps>(function FocusPressable({ bare, ...props }, ref) {
  useFocusStyles();
  if (Platform.OS === 'web' || bare || !isTvFocus() || drawsOwnFocus(props)) return <Pressable {...props} ref={ref} />;
  return <RingPressable {...props} ref={ref} />;
});

const RingPressable = forwardRef<ComponentRef<typeof Pressable>, PressableProps>(function RingPressable({ children, onBlur, ...props }, ref) {
  const [focused, setFocused] = useState(false);
  return <Pressable {...props} ref={ref} onFocus={() => setFocused(true)} onBlur={event => { setFocused(false); onBlur?.(event); }}>
    {children as ReactNode}
    {focused && <InsetFocusRing corners={StyleSheet.flatten(props.style as StyleProp<ViewStyle>) ?? {}} />}
  </Pressable>;
});
