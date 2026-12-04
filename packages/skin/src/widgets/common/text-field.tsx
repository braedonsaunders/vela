// The skin's TextInput. On Apple TV (react-native-tvos #1180, new architecture) a controlled field
// that was edited in the full-screen keyboard keeps its value in state but draws its placeholder
// once the keyboard closes (and would reopen the keyboard empty). A newly made field draws its
// value, so on tvOS the field is made again whenever editing ends, and takes the focus back unless
// editing moved it on (Next on a username focuses the password).
import { forwardRef, useCallback, useEffect, useRef, useState, type ComponentRef, type Ref, type RefObject } from 'react';
import { Platform, TextInput, type TextInputProps } from 'react-native';

import { useRevealKeyboardField, type KeyboardFieldBounds } from '../../keyboard-viewport';
import { useFocusStyles } from '../../focus';
import { systemTvFocus } from '../../tv-focus';

type Input = ComponentRef<typeof TextInput>;

const RemadeTextField = forwardRef(RemadeField);
// The field's own box shows its focus (the skin's field look); on the web the shared ring backs it up.
type FieldProps = TextInputProps & {
  /** The full field surface when the editable line occupies only part of it. */
  focusBounds?: RefObject<KeyboardFieldBounds | null>;
};

export const TextField = forwardRef<Input, FieldProps>(function FocusField({ focusBounds, ...props }, ref) {
  useFocusStyles();
  const reveal = useRevealKeyboardField();
  const input = useRef<Input | null>(null);
  const attach = useCallback((node: Input | null) => {
    input.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  }, [ref]);
  const NativeField = systemTvFocus() ? RemadeTextField : TextInput;
  return <NativeField {...props}
    onFocus={event => { props.onFocus?.(event); if (input.current) reveal?.(input.current, focusBounds?.current); }}
    onLayout={reveal ? event => { props.onLayout?.(event); if (input.current?.isFocused()) reveal(input.current, focusBounds?.current); } : props.onLayout}
    disableFullscreenUI={props.disableFullscreenUI ?? true}
    submitBehavior={props.submitBehavior ?? (props.returnKeyType === 'next' ? 'submit' : undefined)}
    underlineColorAndroid={props.underlineColorAndroid ?? 'transparent'}
    style={[props.style, Platform.isTV && { backgroundColor: 'transparent', borderWidth: 0, borderRadius: 0 }]} ref={attach} />;
}) as unknown as typeof TextInput & React.ForwardRefExoticComponent<FieldProps & React.RefAttributes<Input>>;

function RemadeField(props: TextInputProps, forwarded: Ref<Input>) {
  const [made, setMade] = useState({ generation: 0, focus: false });
  const own = useRef<Input | null>(null);
  const ref = useCallback(
    (node: Input | null) => {
      own.current = node;
      if (typeof forwarded === 'function') forwarded(node);
      else if (forwarded) (forwarded as { current: Input | null }).current = node;
    },
    [forwarded],
  );
  // Keep the one-shot request through the native mount and first layout. Clearing it in the
  // mount effect can cancel focus restoration; holding it would pull focus back from other controls.
  useEffect(() => {
    if (!made.focus) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setMade(current => ({ ...current, focus: false })));
    });
    return () => cancelAnimationFrame(frame);
  }, [made.focus, made.generation]);
  const { onEndEditing, hasTVPreferredFocus } = props;
  return (
    <TextInput
      {...props}
      key={made.generation}
      ref={ref}
      hasTVPreferredFocus={made.focus || hasTVPreferredFocus}
      onEndEditing={event => {
        onEndEditing?.(event);
        const focused = TextInput.State.currentlyFocusedInput();
        const movedOn = focused != null && focused !== own.current;
        setMade(current => ({ generation: current.generation + 1, focus: !movedOn }));
      }}
    />
  );
}
