// The foundation's search field: what home's `searchField` slot holds (docs/skin-schema.md), as
// compiled Cinematic's SearchField drew it, on the document's ui look: a glass pill with the
// search glyph, the query (env.query) and a clear button while there is one. A document that
// draws its own field places the bare `searchInput` widget instead.
import { FocusPressable as Pressable } from '../../focus';
import { Pressable as PlainPressable } from 'react-native';
import { msg } from '@vela/core';
import { BlurView } from 'expo-blur';
import { useContext, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Platform, StyleSheet, Text, View, useWindowDimensions, type TextStyle, type ViewStyle } from 'react-native';
import { TextField } from '../common/text-field';
import { TvKeyboard } from '../common/tv-keyboard';
import { offersVelaSearchKeyboard } from './keyboard-capability';
import Svg, { Path } from 'react-native-svg';
import { SearchChoices, VelaKeyboardButton, useSearchHistory } from './search-choices';
import { useQueryText } from './query-text';
import { resolveUi } from '../../resolve/ui';
import { type Focusable } from '../../escape';
import { useSearchFocus } from './use-search-focus';
import { useSearchDoneFocus } from './done-focus';
import { useRouteFocusContext } from '../../route-focus';
import { RevealContext } from '../../tv-reveal';
import { measure, useHost, type WidgetProps } from '../../host';
import { SYMBOLS } from '../../icons';
import { fontSizeOf, textStyle } from '../../translate';
import { placeholderRows } from './placeholder-text';
import { searchLineBox } from './line-box';
import { openSystemSearch, systemSearch } from './system-search';
import { liteRender, liteShadow } from '../../device-tier';
import { luminance } from '../../screen/colour';

function Glyph({ symbol, size, color }: { symbol: 'search' | 'close'; size: number; color: string }) {
  return (
    <View style={{ width: size, height: size }} pointerEvents="none">
      <Svg width={size} height={size} viewBox="0 0 24 24">
        {SYMBOLS[symbol].paths.map(d => (
          <Path key={d} d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </Svg>
    </View>
  );
}

export function SearchField({ ctx }: WidgetProps) {
  const host = useHost();
  const query = useQueryText();
  const ui = useMemo(() => resolveUi(host.doc.document.ui), [host.doc.document]);
  const lightGlass = luminance(ui.ink) < 0.5;
  const [focused, setFocused] = useState(false);
  const [clearHover, setClearHover] = useState(false);
  // On TV the focused clear button fills with the ink, as the player's controls do.
  const [clearFocus, setClearFocus] = useState(false);
  const clearLit = Platform.isTV && clearFocus;
  // Typed text in the body size and ink; while empty the field draws its placeholder as the
  // document's secondary text (placeholder-text.ts).
  // A phone draws the field at the compact scale (look.ts `phone`): 44pt, with 16pt type (an
  // input any smaller makes iOS Safari zoom the page when it takes focus).
  const compact = !!host.env.small && !Platform.isTV;
  const fontScale = useWindowDimensions().fontScale;
  const baseSize = compact ? COMPACT : REGULAR;
  const { text, quiet } = useMemo(() => {
    const rows = { 'font-family': ui.font, 'font-size': `${baseSize.font}px`, color: ui.ink };
    const m = measure(host.viewport, baseSize.font);
    const hint = placeholderRows(rows, fontSizeOf(rows['font-size'], baseSize.font, m), fontSizeOf('100px', baseSize.font, m) / 100);
    return {
      text: textStyle(rows, measure(host.viewport, baseSize.font)).style,
      quiet: textStyle(hint.rows, measure(host.viewport, hint.fontSize)).style,
    };
  }, [ui, host.viewport, baseSize.font]);

  const lineBox = searchLineBox(text.fontSize ?? baseSize.font, fontScale);
  const size = { ...baseSize, height: Math.max(baseSize.height, lineBox.height + 16) };

  // The document's control corners: a pill by default, square for square-control documents.
  const radius = Math.min(ui.radiusControl, size.height / 2);
  const shadow = compact
    ? (focused ? `0px 0px 0px 3px ${ui.focusHalo}, inset 0px 1px 0px ${ui.glassEdge}` : `inset 0px 1px 0px ${ui.glassEdge}`)
    : focused
      ? `0px 26px 70px #00000040, 0px 0px 0px 3px ${ui.focusHalo}, inset 0px 1px 0px ${ui.glassEdge}`
      : `0px 18px 50px #00000040, inset 0px 1px 0px ${ui.glassEdge}`;
  const field: ViewStyle = {
    borderRadius: radius,
    backgroundColor: ui.glass,
    borderColor: focused ? ui.glassEdgeStrong : ui.glassEdge,
    boxShadow: liteRender() ? liteShadow(shadow) : shadow,
    height: size.height,
    ...(compact ? { paddingLeft: 14, paddingRight: 4, gap: 10 } : null),
  };
  // On TV, the field taking focus settles the route's first focus (results drawn as the viewer
  // types never take it from the field), and on Android TV it is kept below the shell's bar.
  const routeFocus = useRouteFocusContext();
  const reveal = useContext(RevealContext);
  const frame = useRef<Focusable | null>(null);
  const fieldBounds = useRef<ComponentRef<typeof View>>(null);
  const onTvFocus = () => {
    routeFocus?.focused();
    if (reveal && frame.current) reveal(frame.current);
  };
  const focus = (on: boolean, editing = !offersVelaSearchKeyboard()) => {
    setFocused(on);
    // Directional focus may pass through the text field on its way to a shelf.
    if (!on || editing) host.setFlag('search-focused', on);
    if (on) onTvFocus();
  };

  const [typing, setTyping] = useState(false);
  const openKeyboard = () => {
    Keyboard.dismiss();
    setTyping(true);
    focus(true, true);
  };
  const closeKeyboard = () => {
    setTyping(false);
    focus(false);
  };
  // Done: the first result once the answer has drawn (Back keeps focus on the field).
  const ownSearchKeyboard = offersVelaSearchKeyboard();
  const keyboardButton = useRef<Focusable | null>(null);
  const doneFocus = useSearchDoneFocus(ownSearchKeyboard ? keyboardButton : frame, query.text, host.env.search);
  const history = useSearchHistory();
  const submit = () => {
    host.submitSearch?.(query.text);
    if (ownSearchKeyboard) history?.remember(query.text);
    doneFocus();
  };
  const doneKeyboard = () => {
    closeKeyboard();
    submit();
  };
  const input = useSearchFocus();

  useEffect(() => {
    if (!ownSearchKeyboard || !focused || typing) return;
    const shown = Keyboard.addListener('keyboardDidShow', () => host.setFlag('search-focused', true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => host.setFlag('search-focused', false));
    return () => { shown.remove(); hidden.remove(); };
  }, [focused, typing, host.setFlag]);

  const placeholder = host.env.home?.descriptiveAvailable
    ? msg('ui.searchPlaceholderDescriptive')
    : msg('ui.searchPlaceholder');
  const clearOnEscape = Platform.OS === 'web' ? { onKeyPress: (event: { nativeEvent: { key: string }; preventDefault?(): void }) => {
    if (event.nativeEvent.key !== 'Escape' || query.text === '') return;
    event.preventDefault?.();
    query.change('');
  } } : {};

  // On a TV the field is a focus destination of its own (the focus engine skips a bare text input
  // here): the remote moves onto it, and selecting it opens the keyboard. The clear button sits
  // beside that destination, not inside it: the focus engine never focuses a focusable view's
  // subviews, so a clear button inside could not be reached.
  const [tvFocused, setTvFocused] = useState(false);
  // Opening search folds what stands above the field (the hero's copy) and moves it up under the
  // bar without a focus change: once the page has settled, a focused field is brought back below.
  const searching = host.env.query !== '';
  const held = focused || tvFocused;
  useEffect(() => {
    if (!reveal || !held) return;
    const timer = setTimeout(() => frame.current && reveal(frame.current), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [searching]);
  // The entry inside the field takes TV focus, but the field draws the ring (below) around its whole
  // box: the shared focus look on the entry itself would show only as a line cut by the field's edge.
  const system = systemSearch();
  const framed = system || (Platform.isTV && !ownSearchKeyboard);
  const Frame = framed ? PlainPressable : View;
  const tvProps = framed
    ? {
        onPress: system ? () => openSystemSearch(host) : () => input.current?.focus(),
        onFocus: () => {
          setTvFocused(true);
          onTvFocus();
        },
        onBlur: () => setTvFocused(false),
        accessibilityRole: 'search' as const,
        accessibilityLabel: msg('ui.searchYourLibrary'),
      }
    : {};
  const ring = tvFocused && !focused
    ? { borderColor: '#ffffff', boxShadow: '0px 0px 0px 2px #ffffff, 0px 0px 0px 6px #101216' }
    : null;

  return (
    <>
    <View ref={fieldBounds} style={[styles.field, field, ring]}>
      {/* Android has no blur target here; its dark fallback tint hides light skins' glass. */}
      {Platform.OS !== 'android' && <BlurView intensity={65} tint={lightGlass ? 'light' : 'dark'} style={StyleSheet.absoluteFill} />}
      <Frame ref={frame as never} style={styles.entry} {...(system ? { testID: `search-${ctx.index}` } : {})} {...tvProps}>
        <Glyph symbol="search" size={size.glyph} color={focused ? ui.ink : ui.inkSecondary} />
        {system ? <Text numberOfLines={1} style={[quiet, lineBox]}>{placeholder}</Text> : <PlainPressable focusable={false} accessible={false} onPress={() => input.current?.focus()} style={styles.edit}>
          <TextField
            ref={input}
            focusBounds={fieldBounds}
            value={query.text}
            onChangeText={query.change}
            placeholder={placeholder}
            placeholderTextColor={focused ? (lightGlass ? ui.inkSecondary : ui.inkQuiet) : 'transparent'}
            accessibilityLabel={msg('ui.searchYourLibrary')}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            testID={`search-${ctx.index}`}
            nativeID="vela-search"
            focusable
            onSubmitEditing={submit}
            {...clearOnEscape}
            onFocus={() => focus(true)}
            onBlur={() => focus(false)}
            style={[text, styles.input, lineBox]}
          />
          {!focused && query.text === '' && (
            <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              style={styles.placeholder}>
              <Text numberOfLines={1} style={[quiet, lineBox, { color: lightGlass ? ui.inkSecondary : ui.inkQuiet }]}>{placeholder}</Text>
            </View>
          )}
        </PlainPressable>}
      </Frame>
      {ownSearchKeyboard && <VelaKeyboardButton labelStyle={quiet} control={keyboardButton} onPress={openKeyboard} />}
      {!system && query.text !== '' ? (
        <Pressable
          onPress={() => {
            query.change('');
            // On TV the button leaves with the text: focus goes back to the field, not nowhere.
            if (Platform.isTV) requestAnimationFrame(() => {
              if (ownSearchKeyboard) input.current?.focus();
              else frame.current?.requestTVFocus?.();
            });
          }}
          accessibilityRole="button"
          accessibilityLabel={msg('ui.clearSearch')}
          // A 44pt target around the 36pt mark, inside the field's own bounds.
          hitSlop={compact ? 4 : undefined}
          onHoverIn={() => setClearHover(true)}
          onHoverOut={() => setClearHover(false)}
          onFocus={() => setClearFocus(true)}
          onBlur={() => setClearFocus(false)}
          style={[
            styles.clear,
            compact ? { width: size.clear, height: size.clear } : null,
            {
              // Concentric with the field: its corner less the clear button's inset.
              borderRadius: Math.max(0, radius - (size.height - size.clear) / 2),
              backgroundColor: clearLit ? ui.ink : clearHover || clearFocus ? ui.controlHover : ui.control,
            },
          ]}
        >
          <Glyph symbol="close" size={compact ? 14 : 16} color={clearLit ? ui.inkInverse : ui.ink} />
        </Pressable>
      ) : null}
      {typing ? (
        <TvKeyboard
          kind="search"
          label={msg('ui.searchYourLibrary')}
          value={query.text}
          onChangeText={query.change}
          placeholder={placeholder}
          doneLabel="Done"
          onDone={doneKeyboard}
          onClose={closeKeyboard}
          returnFocus={keyboardButton}
          testID={`search-${ctx.index}-keyboard`}
        />
      ) : null}
    </View>
    {ownSearchKeyboard && <SearchChoices text={query.text} onPick={query.change} labelStyle={quiet} />}
    </>
  );
}


/** How long opening search takes to lay out before the field is checked against the bar. */
const SETTLE_MS = 250;
const FIELD_HEIGHT = 60;
const CLEAR_SIZE = 44;
const REGULAR = { height: FIELD_HEIGHT, clear: CLEAR_SIZE, font: 17, glyph: 20 };
// The clear button is drawn at 36pt; the field's 44pt height is its touch target.
const COMPACT = { height: 44, clear: 36, font: 16, glyph: 18 };

const styles = StyleSheet.create({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingLeft: 22,
    paddingRight: 8,
    borderWidth: 1,
    overflow: 'hidden',
  },
  // The search destination: the glyph and the text, before the clear button.
  entry: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  edit: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    justifyContent: 'center',
  },
  // The pressable keeps the full hit area. Both lines sit in the centre of it.
  placeholder: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
  },
  input: {
    padding: 0,
    backgroundColor: 'transparent',
    // The field draws its own focus (the halo); the browser's ring would sit inside it.
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as unknown as TextStyle) : {}),
  },
  clear: {
    width: CLEAR_SIZE,
    height: CLEAR_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
