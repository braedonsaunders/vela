// The skin's TextInput. On Apple TV (react-native-tvos #1180, new architecture) a controlled field
// that was edited in the full-screen keyboard keeps its value in state but draws its placeholder
// once the keyboard closes (and would reopen the keyboard empty). A newly made field draws its
// value, so on tvOS the field is made again whenever editing ends, and takes the focus back unless
// editing moved it on (Next on a username focuses the password).
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type Ref, type RefObject } from 'react';
import { msg } from '@vela/core';
import { Platform, Pressable, StyleSheet, TextInput, View, type StyleProp, type TextInputProps, type TextInputSubmitEditingEvent, type ViewStyle } from 'react-native';

import { useRevealKeyboardField, type KeyboardFieldBounds } from '../../keyboard-viewport';
import type { Focusable } from '../../escape';
import { useFocusStyles } from '../../focus';
import { guidedTvFocus, systemTvFocus, useOwnTvKeyboard } from '../../tv-focus';
import { FieldFrame } from './field-frame';
import { fieldKeyboardKind } from './field-keyboard';
import { askedEditor } from './asked-editor';
import { afterKeyboardReturn } from './keyboard-return';
import { TvKeyboard } from './tv-keyboard';
import { FieldEntry } from './field-entry';
import { fillFieldEditor, splitFieldStyle } from './field-entry-layout';
import { useSheetEntryFocus } from './sheet-modal';

type Input = ComponentRef<typeof TextInput>;

const RemadeTextField = forwardRef(RemadeField);
// The field's own box shows its focus (the skin's field look); on the web the shared ring backs it up.
type FieldProps = TextInputProps & {
  /** The full field surface when the editable line occupies only part of it. */
  focusBounds?: RefObject<KeyboardFieldBounds | null>;
  /** The field's box style. On TV it is painted around the native editor. */
  frameStyle?: StyleProp<ViewStyle>;
  /** This screen supplies its own keyboard opener or is itself a keyboard editor. */
  keyboardManaged?: boolean;
  /** The caller's own D-pad destination around this editor (TV). */
  destination?: RefObject<unknown>;
  /** This editor is the sheet's designated initial focus target. */
  initialSheetFocus?: boolean;
  /** Receives the view D-pad focus lands on: the entry around the editor where there is one, else
   * the editor. Its nextFocus links (TV) are the field's. */
  entryRef?(node: unknown): void;
};

export const TextField = forwardRef<Input, FieldProps>(function FocusField({ focusBounds, frameStyle, keyboardManaged, initialSheetFocus = false, entryRef, destination, ...props }, ref) {
  useFocusStyles();
  const reveal = useRevealKeyboardField();
  const input = useRef<Input | null>(null);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [editorFocused, setEditorFocused] = useState(false);
  const [entryFocused, setEntryFocused] = useState(false);
  const ownKeyboard = useOwnTvKeyboard();
  const entry = useSheetEntryFocus(initialSheetFocus, true);
  const focusable = entry.focusable ?? props.focusable;
  const entryBlocked = entry.focusable === false;
  const fallback = ownKeyboard && !keyboardManaged && props.editable !== false && !!props.onChangeText;
  // A native editor by itself may be skipped by the D-pad focus engine.
  const selectToEdit = !keyboardManaged && guidedTvFocus() && props.editable !== false && props.focusable !== false;
  const wrapped = fallback || selectToEdit;
  // The remote stops on the destination around the editor, never on the bare line inside it. Android
  // offers a native editor to the focus search even where `focusable` is off.
  const guarded = guidedTvFocus() && (wrapped || !!destination);
  const [asked] = useState(askedEditor);
  const [typing, setTyping] = useState(false);
  const opener = useRef<ComponentRef<typeof Pressable>>(null);
  const framed = Platform.isTV && !!frameStyle;
  const focused = editorFocused || entryFocused;
  const submitMove = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => submitMove.current?.(), []);
  const attach = useCallback((node: Input | null) => {
    input.current = node;
    if (!wrapped) entryRef?.(node);
    if (fallback) return;
    // Every request to type goes through the caller's ref; the platform's own moves do not.
    const editor = node && guarded ? asking(node, asked.ask) : node;
    if (typeof ref === 'function') ref(editor);
    else if (ref) ref.current = editor;
  }, [fallback, wrapped, guarded, asked, entryRef, ref]);
  const attachEntry = useCallback((node: ComponentRef<typeof Pressable> | null) => {
    opener.current = node;
    entryRef?.(node);
  }, [entryRef]);
  useImperativeHandle(fallback ? ref : null, () => {
    const editor = input.current!;
    return new Proxy(editor, {
      get(target, property, receiver) {
        if (property === 'focus') return () => setTyping(true);
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }, [fallback, ref]);
  const latestText = useRef(props.value ?? props.defaultValue ?? '');
  latestText.current = props.value ?? latestText.current;
  const closeKeyboard = () => setTyping(false);
  const submitKeyboard = () => {
    closeKeyboard();
    const submit = props.onSubmitEditing;
    if (!submit) return;
    const text = latestText.current;
    submitMove.current?.();
    submitMove.current = afterKeyboardReturn(() => {
      submit({ nativeEvent: { text, eventCount: 0, target: 0 } } as TextInputSubmitEditingEvent);
    });
  };
  const paint = wrapped ? splitFieldStyle(StyleSheet.flatten(props.style)) : undefined;
  const NativeField = systemTvFocus() ? RemadeTextField : TextInput;
  const bounds = focusBounds ?? frame;
  const field = <NativeField {...props}
    hasTVPreferredFocus={!entryBlocked && !wrapped && props.hasTVPreferredFocus}
    focusable={fallback ? false : focusable}
    editable={entryBlocked ? false : props.editable}
    showSoftInputOnFocus={fallback || entryBlocked ? false : props.showSoftInputOnFocus}
    accessible={fallback ? false : props.accessible}
    testID={fallback ? undefined : props.testID}
    onPressIn={guarded && !ownKeyboard ? event => { asked.ask(); props.onPressIn?.(event); } : props.onPressIn}
    onFocus={event => {
      if (guarded && !asked.landed()) {
        ((destination ?? opener).current as Focusable | null)?.requestTVFocus?.();
        return;
      }
      entry.onEntryFocus?.();
      if (framed || wrapped) setEditorFocused(true);
      props.onFocus?.(event);
      if (input.current) reveal?.(input.current, bounds.current);
    }}
    onBlur={framed || wrapped ? event => { setEditorFocused(false); props.onBlur?.(event); } : props.onBlur}
    onLayout={reveal ? event => { props.onLayout?.(event); if (input.current?.isFocused()) reveal(input.current, bounds.current); } : props.onLayout}
    disableFullscreenUI={props.disableFullscreenUI ?? true}
    submitBehavior={props.submitBehavior ?? (props.returnKeyType === 'next' ? 'submit' : undefined)}
    underlineColorAndroid={props.underlineColorAndroid ?? 'transparent'}
    style={[frameStyle && !framed && frameStyle, paint ? paint.text : props.style,
      Platform.isTV && { backgroundColor: 'transparent', borderWidth: 0, borderRadius: 0 },
      (framed || wrapped) && fillFieldEditor]} ref={attach} />;
  if (wrapped) {
    const label = props.accessibilityLabel ?? props.placeholder ?? msg('ui.velaSearchKeyboard');
    const painted = <FieldEntry ref={attachEntry} fill={framed} nextFocusLeft={props.nextFocusLeft} nextFocusRight={props.nextFocusRight} accessibilityRole="button" accessibilityLabel={label}
      testID={fallback ? props.testID : undefined} focusable={entryBlocked ? false : undefined} hasTVPreferredFocus={!entryBlocked && props.hasTVPreferredFocus}
      onPress={fallback ? () => setTyping(true) : () => { asked.ask(); input.current?.focus(); }}
      onFocus={event => { setEntryFocused(true); props.onFocus?.(event as never); }}
      onBlur={event => { setEntryFocused(false); props.onBlur?.(event as never); }}
      style={[paint?.box, !framed && focused && { outlineWidth: 2, outlineColor: '#fff', outlineStyle: 'solid' }]}>
      {fallback ? <View pointerEvents="none" style={fillFieldEditor}>{field}</View> : field}
    </FieldEntry>;
    return <>
      {framed ? <FieldFrame ref={frame} focused={focused} style={frameStyle}>{painted}</FieldFrame> : painted}
      {fallback && typing && <TvKeyboard kind={fieldKeyboardKind(props)} label={label} value={latestText.current}
        onChangeText={value => {
          const text = props.maxLength == null ? value : value.slice(0, props.maxLength);
          latestText.current = text;
          props.onChangeText?.(text);
        }}
        placeholder={props.placeholder} doneLabel={props.returnKeyType === 'next' ? 'Next' : msg('ui.keyboardDone')}
        onDone={submitKeyboard} onClose={closeKeyboard}
        returnFocus={opener} testID={props.testID ? `${props.testID}-keyboard` : undefined} />}
    </>;
  }
  return framed ? <FieldFrame ref={frame} focused={focused} style={frameStyle}>{field}</FieldFrame> : field;
}) as unknown as typeof TextInput & React.ForwardRefExoticComponent<FieldProps & React.RefAttributes<Input>>;

/** The editor as its callers hold it: focusing it is a request to type. */
function asking(editor: Input, ask: () => void): Input {
  return new Proxy(editor, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      return property === 'focus' ? () => { ask(); target.focus(); } : value.bind(target);
    },
  });
}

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
