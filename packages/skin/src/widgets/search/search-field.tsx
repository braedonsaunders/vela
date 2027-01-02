import { focusSearchOnOpen } from './focus-policy';
import { FOCUS_OVERLAY_SELECTOR, openingFocusHeld, routeOwnsFocus } from '../../route-focus-policy';
// The shared Search page field, drawn in the active document's control style.
import { FocusPressable as Pressable } from '../../focus';
import { Pressable as PlainPressable } from 'react-native';
import { msg } from '@vela/core';
import { BlurView } from 'expo-blur';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Platform, StyleSheet, Text, View, useWindowDimensions, type HostInstance, type TextInputChangeEvent, type TextInputKeyPressEvent, type TextStyle, type ViewStyle } from 'react-native';
import { TextField } from '../common/text-field';
import { SearchKeyboard } from './search-keyboard';
import { guidedTvFocus, isTvFocus, isTvFormFactor, useOwnTvKeyboard } from '../../tv-focus';
import Svg, { Path } from 'react-native-svg';
import { RecentSearches, VelaKeyboardButton, useSearchHistory } from './search-choices';
import { SearchFilters } from './search-filters';
import { useSearchRowNavigation } from './navigation';
import { useQueryText } from './query-text';
import { searchTextAfterClear } from './clear-edit';
import { resolveUi } from '../../resolve/ui';
import { focusElement, focusTarget, type Focusable } from '../../escape';
import { useSearchFocus } from './use-search-focus';
import { useSearchDoneFocus } from './done-focus';
import { RevealContext } from '../../tv-reveal';
import { viewTag } from '../../view-tag';
import { useSheetLength, useSheetStyles } from '../../sheet-styles';
import { measure, useHost } from '../../host';
import { SYMBOLS } from '../../icons';
import { faceRevision } from '../../fonts';
import { fontSizeOf, textStyle } from '../../translate';
import { placeholderRows } from './placeholder-text';
import { searchLineBox } from './line-box';
import { usePageTop } from '../../page-header';
import { ScreenActive } from '../../screen-active';
import { LaunchInteractive } from '../../launch-signal';
import { liteRender, liteShadow } from '../../device-tier';
import { luminance } from '../../screen/colour';

/** Apple TV supplies the editor in its system search screen. */
export function SystemSearchFilters() {
  const host = useHost();
  const px = useSheetLength();
  const { fontScale } = useWindowDimensions();
  const ui = resolveUi(host.doc.document.ui);
  const history = useSearchHistory();
  const query = useQueryText();
  const labelStyle: TextStyle = { fontFamily: ui.font, fontSize: px(REGULAR.font), color: ui.ink };
  return (
    <View style={{ paddingHorizontal: px(36), paddingBottom: px(12) }}>
      <SearchFilters frame={controlFrame(px, ui.radiusControl, REGULAR, px(REGULAR.font), fontScale)} standalone />
      {!query.text.trim() && <RecentSearches onPick={search => {
        if (history?.apply) history.apply(search);
        else {
          host.dispatch('searchKind', search.kind ?? '');
          host.dispatch('searchLibrary', search.library ?? '');
          query.change(search.query);
          host.submitSearch?.(search.query);
          history?.remember(search);
        }
      }} labelStyle={labelStyle} />}
    </View>
  );
}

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

export function SearchField() {
  const host = useHost();
  const styles = useSheetStyles(searchStyles);
  const px = useSheetLength();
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
  const faces = faceRevision();
  const { text, quiet } = useMemo(() => {
    const rows = { 'font-family': ui.font, 'font-size': `${baseSize.font}px`, color: ui.ink };
    const m = measure(host.viewport, baseSize.font);
    const hint = placeholderRows(rows, fontSizeOf(rows['font-size'], baseSize.font, m), fontSizeOf('100px', baseSize.font, m) / 100);
    return {
      text: textStyle(rows, measure(host.viewport, baseSize.font)).style,
      quiet: textStyle(hint.rows, measure(host.viewport, hint.fontSize)).style,
    };
  }, [ui, host.viewport, baseSize.font, faces]);

  const lineBox = searchLineBox(text.fontSize ?? baseSize.font, fontScale);
  const geometry = controlFrame(px, ui.radiusControl, baseSize, text.fontSize ?? baseSize.font, fontScale);
  const size = { ...baseSize, height: geometry.height, clear: px(baseSize.clear), glyph: px(baseSize.glyph) };

  // The document's control corners: a pill by default, square for square-control documents.
  const radius = geometry.borderRadius;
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
  // Keep the focused field in view when entering Search or returning from a result.
  const reveal = useContext(RevealContext);
  const frame = useRef<Focusable | null>(null);
  const fieldBounds = useRef<ComponentRef<typeof View>>(null);
  const { nextFocusDown, setField } = useSearchRowNavigation();
  const [fieldTag, setFieldTag] = useState<number>();
  const [clearTag, setClearTag] = useState<number>();
  const [filterTag, setFilterTag] = useState<number>();
  const [keyboardTag, setKeyboardTag] = useState<number>();
  const bindField = useCallback((node: HostInstance | null) => {
    frame.current = node;
    if (setField) {
      setField(node);
      setFieldTag(viewTag(node));
    }
  }, [setField]);
  const bindClear = useCallback((node: HostInstance | null) => setClearTag(viewTag(node)), []);
  const bindFilters = useCallback((node: HostInstance | null) => setFilterTag(viewTag(node)), []);
  const onTvFocus = () => {
    if (reveal && frame.current) reveal(frame.current);
  };
  const ownSearchKeyboard = useOwnTvKeyboard();
  const focus = (on: boolean, editing = !ownSearchKeyboard) => {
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
  const keyboardButton = useRef<Focusable | null>(null);
  const doneFocus = useSearchDoneFocus(ownSearchKeyboard ? keyboardButton : frame, query.text, host.env.search);
  const bindKeyboard = useCallback((node: Focusable | null) => {
    keyboardButton.current = node;
    setKeyboardTag(viewTag(node));
  }, []);
  const history = useSearchHistory();
  const submit = (text = query.text) => {
    host.submitSearch?.(text);
    if (!host.submitSearch) {
      history?.remember({ query: text, kind: host.env.search?.controls?.kind, library: host.env.search?.controls?.library });
    }
    doneFocus();
  };
  const doneKeyboard = (text: string) => {
    closeKeyboard();
    submit(text);
  };
  const { input, editorOwnsFocus } = useSearchFocus(ownSearchKeyboard ? openKeyboard : undefined);
  const clearing = useRef<{ native: string; controlled?: string; query: string; key?: TextInputKeyPressEvent['nativeEvent'] }>(undefined);

  useEffect(() => {
    if (!ownSearchKeyboard || !focused || typing) return;
    const shown = Keyboard.addListener('keyboardDidShow', () => host.setFlag('search-focused', true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => host.setFlag('search-focused', false));
    return () => { shown.remove(); hidden.remove(); };
  }, [focused, typing, host.setFlag]);

  const placeholder = host.env.home?.descriptiveAvailable
    ? msg('ui.searchPlaceholderDescriptive')
    : msg('ui.searchPlaceholder');
  const hintColor = lightGlass ? ui.inkSecondary : ui.inkQuiet;
  // An active TV IME can restart its editor when the font changes on the first character.
  const inputText = query.text === '' && !guidedTvFocus() ? { ...quiet, fontSize: Math.max(px(16), quiet.fontSize ?? px(16)) } : text;
  const clearQuery = () => {
    // A second clear may begin after the input applied the previous correction without emitting
    // a change event. Its backing text can match either the last native edit or the controlled value.
    clearing.current = { native: clearing.current?.native ?? query.text, controlled: query.text, query: '' };
    // Reset the focused input before the search rerender so immediate typing starts empty.
    input.current?.clear();
    query.change('');
  };
  const keyPressed = (event: TextInputKeyPressEvent) => {
    if (Platform.OS === 'web' && event.nativeEvent.key === 'Escape' && query.text !== '') {
      event.preventDefault();
      clearQuery();
    } else if (clearing.current) {
      clearing.current.key = event.nativeEvent;
    }
  };
  const editQuery = ({ nativeEvent: { text, eventCount } }: TextInputChangeEvent) => {
    const pending = clearing.current;
    const next = pending ? searchTextAfterClear(pending, text, pending.key, eventCount) : text;
    // Keep reconciling edits from the old buffer until the input starts reporting the new one.
    clearing.current = next === text ? undefined : { native: text, query: next };
    query.change(next);
  };

  // On a TV the field is a focus destination of its own (the focus engine skips a bare text input
  // here): the remote moves onto it, and selecting it opens the keyboard. The clear button sits
  // beside that destination, not inside it: the focus engine never focuses a focusable view's
  // subviews, so a clear button inside could not be reached.
  const [tvFocused, setTvFocused] = useState(false);
  const framed = isTvFocus();
  const hasText = query.text !== '';
  const active = useContext(ScreenActive);
  const interactive = useContext(LaunchInteractive);
  const pageTop = usePageTop(host);
  const setFlag = host.setFlag;
  useEffect(() => () => setFlag('search-focused', false), [setFlag]);
  const opened = useRef(false);
  useEffect(() => {
    if (!framed || !active) return;
    return focusTarget('vela-search', reveal ?? undefined)(frame.current);
  }, [active, framed, reveal]);
  useEffect(() => {
    if (!interactive || !active || opened.current) return;
    const task = requestAnimationFrame(() => {
      const bounds = fieldBounds.current as HTMLElement | null;
      const route = bounds?.closest?.('main');
      const focused = (route?.ownerDocument ?? globalThis.document)?.activeElement as HTMLElement | null | undefined;
      const controlFocused = openingFocusHeld(routeOwnsFocus(route, focused), !!focused?.closest?.(FOCUS_OVERLAY_SELECTOR));
      opened.current = focusSearchOnOpen(editorOwnsFocus(), controlFocused, () => focusElement('vela-search'));
    });
    return () => cancelAnimationFrame(task);
  }, [active, interactive, editorOwnsFocus]);
  const Frame = framed ? PlainPressable : View;
  const tvProps = framed
    ? {
        onPress: ownSearchKeyboard ? openKeyboard : () => input.current?.focus(),
        onFocus: () => {
          setTvFocused(true);
          onTvFocus();
        },
        onBlur: () => setTvFocused(false),
        accessibilityRole: 'search' as const,
        accessibilityLabel: msg('ui.searchYourLibrary'),
        nextFocusDown,
      }
    : {};
  const ring = tvFocused && !focused
    ? { borderColor: '#ffffff', boxShadow: '0px 0px 0px 2px #ffffff, 0px 0px 0px 6px #101216' }
    : null;
  const [rowWidth, setRowWidth] = useState<number>();
  const horizontal = px(compact ? 18 : 36);
  const usableWidth = rowWidth ?? Math.min(host.viewport.width, 840) - horizontal * 2;
  const iconOnly = usableWidth < px(380) * Math.max(1, Math.min(fontScale, 1.5));

  return (
    <View style={[styles.page, { paddingTop: pageTop + px(compact ? 14 : 22), paddingHorizontal: horizontal }]}>
      <Text accessibilityRole="header" aria-level={1} style={styles.heading}>{msg('ui.search')}</Text>
      <View style={[styles.row, { gap: px(10) }]} onLayout={event => setRowWidth(event.nativeEvent.layout.width)}
        {...(Platform.OS === 'web' ? { dataSet: { velaDirectionRow: '', velaSearchRow: '' } } : {})}>
        <View ref={fieldBounds} style={[styles.field, field, ring]}>
          {/* Android has no blur target here; its dark fallback tint hides light skins' glass. */}
          {Platform.OS !== 'android' && <BlurView intensity={65} tint={lightGlass ? 'light' : 'dark'} style={StyleSheet.absoluteFill} />}
          <Frame ref={bindField as never} style={styles.entry} {...tvProps}>
            <Glyph symbol="search" size={size.glyph} color={focused ? ui.ink : ui.inkSecondary} />
            <PlainPressable focusable={false} accessible={false} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}
              onPress={ownSearchKeyboard ? openKeyboard : () => input.current?.focus()} style={styles.edit}>
              <TextField keyboardManaged
                ref={input}
                focusBounds={fieldBounds}
                destination={framed ? frame : undefined}
                value={query.text}
                onChange={editQuery}
                placeholder={placeholder}
                placeholderTextColor={hintColor}
                accessibilityLabel={msg('ui.searchYourLibrary')}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                testID="search-0"
                nativeID="vela-search"
                nextFocusDown={nextFocusDown}
                focusable={!ownSearchKeyboard}
                showSoftInputOnFocus={!ownSearchKeyboard}
                onSubmitEditing={() => submit()}
                onKeyPress={keyPressed}
                onFocus={() => focus(true)}
                onBlur={() => {
                  clearing.current = undefined;
                  focus(false);
                }}
                style={[inputText, styles.input, lineBox]}
              />
            </PlainPressable>
          </Frame>
          {ownSearchKeyboard && <VelaKeyboardButton labelStyle={quiet} control={bindKeyboard} onPress={openKeyboard} />}
          {/* Keep the native editor's bounds stable when the first character reveals Clear. */}
          {hasText || guidedTvFocus() ? (
            <Pressable
              testID="search-clear"
              ref={framed ? bindClear : undefined}
              disabled={!hasText}
              focusable={hasText}
              accessibilityElementsHidden={!hasText}
              importantForAccessibility={hasText ? 'auto' : 'no-hide-descendants'}
              nextFocusRight={filterTag}
              nextFocusLeft={keyboardTag ?? fieldTag}
              nextFocusDown={nextFocusDown}
              // A browser click normally moves focus to the button before activating it.
              {...(Platform.OS === 'web' ? { onMouseDown: (event: { preventDefault(): void }) => {
                if (input.current?.isFocused()) event.preventDefault();
              } } : {})}
              onPress={() => {
                clearQuery();
                // On TV the button leaves with the text: focus goes back to the field, not nowhere.
                if (Platform.OS === 'web' && isTvFormFactor()) {
                  if (ownSearchKeyboard) keyboardButton.current?.focus?.();
                  else input.current?.focus();
                } else if (Platform.isTV) requestAnimationFrame(() => {
                  frame.current?.requestTVFocus?.();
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
                !hasText && { opacity: 0 },
                compact ? { width: size.clear, height: size.clear } : null,
                {
                  // Concentric with the field: its corner less the clear button's inset.
                  borderRadius: Math.max(0, radius - (size.height - size.clear) / 2),
                  backgroundColor: clearLit ? ui.ink : clearHover || clearFocus ? ui.controlHover : ui.control,
                },
              ]}
            >
              <Glyph symbol="close" size={px(compact ? 14 : 16)} color={clearLit ? ui.inkInverse : ui.ink} />
            </Pressable>
          ) : null}
          {typing ? (
            <SearchKeyboard
              label={msg('ui.searchYourLibrary')}
              value={query.text}
              placeholder={placeholder}
              doneLabel={msg('library.done')}
              onPublish={query.change}
              onDone={doneKeyboard}
              onClose={closeKeyboard}
              returnFocus={keyboardButton}
              testID="search-0-keyboard"
            />
          ) : null}
        </View>
        <SearchFilters frame={geometry} iconOnly={iconOnly} nextFocusLeft={(hasText ? clearTag : undefined) ?? fieldTag}
          onTag={framed ? bindFilters : undefined} />
      </View>
      {!query.text.trim() && <RecentSearches onPick={search => {
        if (history?.apply) history.apply(search);
        else {
          host.dispatch('searchKind', search.kind ?? '');
          host.dispatch('searchLibrary', search.library ?? '');
          query.change(search.query);
          host.submitSearch?.(search.query);
          history?.remember(search);
        }
      }} labelStyle={quiet} />}
    </View>
  );
}

const FIELD_HEIGHT = 60;
const CLEAR_SIZE = 44;
const REGULAR = { height: FIELD_HEIGHT, clear: CLEAR_SIZE, font: 17, glyph: 20 };
// The clear button is drawn at 36pt; the field's 44pt height is its touch target.
const COMPACT = { height: 44, clear: 36, font: 16, glyph: 18 };

function controlFrame(px: (n: number) => number, radius: number, size: { height: number }, fontSize: number, fontScale: number) {
  const height = Math.max(px(size.height), searchLineBox(fontSize, fontScale).height + px(16));
  return { height, borderRadius: Math.min(px(radius), height / 2) };
}

const searchStyles = StyleSheet.create({
  page: { width: '100%', maxWidth: 840, alignSelf: 'center' },
  heading: { position: 'absolute', width: 1, height: 1, color: 'transparent', overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center' },
  field: {
    flex: 1,
    minWidth: 0,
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
  input: {
    padding: 0,
    textAlignVertical: 'center',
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
