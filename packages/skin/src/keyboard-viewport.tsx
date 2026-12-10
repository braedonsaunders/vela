import { cloneElement, createContext, useContext, useLayoutEffect, useRef, useState, type ComponentRef, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent, type TextInput, type ViewStyle } from 'react-native';
import { subscribeKeyboardFrame } from './keyboard-frame';
import { keyboardFormScrollDelta, keyboardInset, keyboardScrollDelta, type KeyboardRect } from './keyboard-inset';

const KeyboardFrame = createContext<KeyboardRect | undefined>(undefined);
const KeyboardInset = createContext(0);

type KeyboardField = ComponentRef<typeof TextInput>;
export type KeyboardFieldBounds = Pick<ComponentRef<typeof View>, 'measureInWindow' | 'measureLayout'>;
type FocusTarget = { input: KeyboardField; bounds: KeyboardFieldBounds };
type Reveal = (input: KeyboardField, bounds?: KeyboardFieldBounds | null) => void;
const RevealField = createContext<Reveal | undefined>(undefined);
export const useRevealKeyboardField = () => useContext(RevealField);

export function KeyboardFrameProvider({ children }: { children: ReactNode }) {
  const [frame, setFrame] = useState<KeyboardRect>();
  useLayoutEffect(() => subscribeKeyboardFrame(setFrame), []);
  return <KeyboardFrame.Provider value={frame}>{children}</KeyboardFrame.Provider>;
}

/** The additional inset applied to this viewport, in layout points. */
export function useKeyboardInset() {
  return useContext(KeyboardInset);
}

/** A navigator or a modal window owns one surface. Its measured bounds include host resizing. */
export function KeyboardViewport({ children, style }: {
  children: ReactNode; style?: ViewStyle;
}) {
  const keyboard = useContext(KeyboardFrame);
  const view = useRef<ComponentRef<typeof View>>(null);
  const [surface, setSurface] = useState<KeyboardRect>();
  const revision = useRef(0);
  const measure = () => {
    const attempt = ++revision.current;
    view.current?.measureInWindow((x, y, width, height) => {
      if (attempt !== revision.current || width <= 0 || height <= 0) return;
      setSurface(current => current && current.x === x && current.y === y && current.width === width && current.height === height
        ? current : { x, y, width, height });
    });
  };
  useLayoutEffect(measure, [keyboard]);
  const [pan, setPan] = useState(0);
  const field = useRef<FocusTarget | null>(null);
  const pending = useRef(0);
  const bottom = surface ? keyboardInset(surface, keyboard) : 0;
  const reveal = () => {
    const target = field.current;
    if (!keyboard || !surface || !target || !target.input.isFocused()) return;
    cancelAnimationFrame(pending.current);
    pending.current = requestAnimationFrame(() => {
      target.bounds.measureInWindow((_x, top, _width, height) => {
        if (!target.input.isFocused() || !height) return;
        setPan(keyboardScrollDelta(top + pan, height, surface.y, surface.y + surface.height - bottom));
      });
    });
  };
  useLayoutEffect(() => {
    if (!keyboard) setPan(0);
    else reveal();
    return () => cancelAnimationFrame(pending.current);
  }, [keyboard, surface]);
  return <View ref={view} collapsable={false} pointerEvents="box-none" style={[styles.fill, style]} onLayout={measure}>
    <View pointerEvents="box-none" style={[styles.fill, bottom > 0 && { marginBottom: bottom }, keyboard && pan !== 0 && { transform: [{ translateY: -pan }] }]}>
      <KeyboardInset.Provider value={bottom}>
        <RevealField.Provider value={(input, bounds) => { field.current = { input, bounds: bounds ?? input }; reveal(); }}>{children}</RevealField.Provider>
      </KeyboardInset.Provider>
    </View>
  </View>;
}

interface KeyboardScroller {
  getNativeScrollRef?(): { measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void } | null;
  getInnerViewRef?(): unknown;
  scrollTo(options: { y: number; animated: boolean }): void;
}

type ActionBounds = { current: KeyboardFieldBounds | null };
const RevealAction = createContext<((bounds: ActionBounds) => void) | undefined>(undefined);

/** Include a form's primary action in its scroll region's focus reveal. */
export function KeyboardScrollAction({ children }: { children: ReactNode }) {
  const reveal = useContext(RevealAction);
  const bounds = useRef<ComponentRef<typeof View>>(null);
  return <View ref={bounds} collapsable={false} onLayout={reveal ? () => reveal(bounds) : undefined}>{children}</View>;
}

/** Text fields in a scroll region can remain visible when the content is taller than the viewport. */
export function KeyboardScrollRegion({ scroll, children }: { scroll: { current: KeyboardScroller | null }; children: ReactElement<{ onLayout?: (event: LayoutChangeEvent) => void }> }) {
  const keyboard = useContext(KeyboardFrame);
  const pending = useRef(0);
  const previousHeight = useRef(0);
  const field = useRef<FocusTarget | null>(null);
  const action = useRef<ActionBounds | null>(null);
  const reveal = (layoutShrank = false) => {
    const target = field.current;
    if ((!keyboard && !layoutShrank) || !target?.input.isFocused()) return;
    cancelAnimationFrame(pending.current);
    const attempt = requestAnimationFrame(() => {
      const scroller = scroll.current;
      const content = scroller?.getInnerViewRef?.();
      if (!target || !scroller || !content) return;
      // measureLayout also ensures the focused input belongs to this scroll region.
      target.bounds.measureLayout(content as never, (_x, y) => {
        scroller.getNativeScrollRef?.()?.measureInWindow?.((left, top, width, height) => {
          target.bounds.measureInWindow((_x, fieldTop, _width, fieldHeight) => {
            if (!fieldHeight || !height) return;
            const surface = { x: left, y: top, width, height };
            const visibleBottom = top + height - keyboardInset(surface, keyboard);
            const show = (actionBounds?: { top: number; height: number }) => {
              if (pending.current !== attempt || field.current !== target || !target.input.isFocused()) return;
              const delta = keyboardFormScrollDelta({ top: fieldTop, height: fieldHeight }, actionBounds, top, visibleBottom);
              if (delta !== 0) scroller.scrollTo({ y: Math.max(0, y + top - fieldTop + delta), animated: false });
            };
            const button = action.current?.current;
            if (button) button.measureInWindow((_left, actionTop, _width, actionHeight) => show({ top: actionTop, height: actionHeight }));
            else show();
          });
        });
      }, () => {});
    });
    pending.current = attempt;
  };
  useLayoutEffect(() => {
    reveal();
    return () => {
      cancelAnimationFrame(pending.current);
      pending.current = 0;
    };
  }, [keyboard]);
  return <RevealField.Provider value={(input, bounds) => { field.current = { input, bounds: bounds ?? input }; reveal(); }}>
    <RevealAction.Provider value={bounds => { action.current = bounds; reveal(); }}>
      {cloneElement(children, {
        onLayout: event => {
          children.props.onLayout?.(event);
          const { height } = event.nativeEvent.layout;
          const shrank = height > 0 && height < previousHeight.current;
          previousHeight.current = height;
          reveal(shrank);
        },
      })}
    </RevealAction.Provider>
  </RevealField.Provider>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
