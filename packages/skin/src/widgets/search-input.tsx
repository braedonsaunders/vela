// The search field (widget `searchInput`, and the shell's `searchField` slot): the query the
// home and search routes read as env.query (held by the field, useQueryText). Its text takes the
// node's inherited text rows; while it is empty, its placeholder draws them as secondary text.
import { useContext, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable as PlainPressable, Text, View, useWindowDimensions, type TextStyle } from 'react-native';
import { msg } from '@vela/core';
import { FocusPressable as Pressable } from '../focus';
import { TextField } from './common/text-field';
import { TvKeyboard } from './common/tv-keyboard';
import { offersVelaSearchKeyboard } from './search/keyboard-capability';
import { withClientStrings } from '../resolve/client-strings';
import { SearchChoices, VelaKeyboardButton, useSearchHistory } from './search/search-choices';
import { useQueryText } from './search/query-text';
import { useSearchFocus } from './search/use-search-focus';
import { useSearchDoneFocus } from './search/done-focus';
import type { Focusable } from '../escape';
import { openSystemSearch, systemSearch } from './search/system-search';
import { placeholderRows } from './search/placeholder-text';
import { searchLineBox } from './search/line-box';
import { fontSizeOf, textStyle } from '../translate';
import { InheritedContext, measure, useHost, useInheritedText, useWidgetInteraction, type WidgetProps } from '../host';

export function SearchInput({ params, ctx }: WidgetProps) {
  const host = useHost();
  const query = useQueryText();
  const [typing, setTyping] = useState(false);
  const keyboard = (on: boolean) => {
    if (on) Keyboard.dismiss();
    setTyping(on);
    host.setFlag('search-focused', on);
  };
  const input = useSearchFocus();
  // Android TV: the field the keyboard opened from, and Done's move to the first result.
  const entry = useRef<Focusable | null>(null);
  const doneFocus = useSearchDoneFocus(entry, query.text, host.env.search);
  const history = useSearchHistory();
  const submit = () => {
    host.submitSearch?.(query.text);
    history?.remember(query.text);
    doneFocus();
  };
  const drawn = useInheritedText();
  const inherited = useContext(InheritedContext);
  const quiet = useMemo(() => {
    const m = measure(host.viewport, inherited.fontSize);
    const hint = placeholderRows(inherited.rows, inherited.fontSize, fontSizeOf('100px', inherited.fontSize, m) / 100);
    return textStyle(hint.rows, measure(host.viewport, hint.fontSize)).style;
  }, [inherited, host.viewport]);
  const lineBox = searchLineBox(drawn.style.fontSize ?? inherited.fontSize, useWindowDimensions().fontScale, inherited.maxFontSizeMultiplier);
  const interaction = useWidgetInteraction();
  const placeholder = params.placeholder ? withClientStrings(params.placeholder) : undefined;
  const label = params.label ? withClientStrings(params.label) : placeholder;
  const clearOnEscape = Platform.OS === 'web' ? { onKeyPress: (event: { nativeEvent: { key: string }; preventDefault?(): void }) => {
    if (event.nativeEvent.key !== 'Escape' || query.text === '') return;
    event.preventDefault?.();
    query.change('');
  } } : {};
  // System-focus TVs (tvOS) type on the system search screen: the field is its entry, as the shell's Search is.
  if (systemSearch()) {
    return (
      <Pressable
        focusable
        accessibilityRole="search"
        accessibilityLabel={label ?? msg('ui.searchYourLibrary')}
        testID={`search-${ctx.index}`}
        onPress={() => openSystemSearch(host)}
        onFocus={() => interaction.report('focus', true)}
        onBlur={() => interaction.report('focus', false)}
        style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'center' }}
      >
        <Text maxFontSizeMultiplier={inherited.maxFontSizeMultiplier} numberOfLines={1} style={[quiet, lineBox]}>{placeholder || ''}</Text>
      </Pressable>
    );
  }
  const field = (
    <PlainPressable focusable={false} accessible={false} onPress={() => input.current?.focus()}
      style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'center' }}>
      <TextField ref={input} value={query.text} onChangeText={query.change} placeholder={placeholder} accessibilityLabel={label}
        maxFontSizeMultiplier={inherited.maxFontSizeMultiplier}
        placeholderTextColor={params.placeholderColor ?? (drawn.style.color as string | undefined)} autoCorrect={false} autoCapitalize="none"
        onSubmitEditing={submit} returnKeyType="search" testID={`search-${ctx.index}`} nativeID="vela-search"
        {...clearOnEscape}
        onFocus={() => { host.setFlag('search-focused', true); interaction.report('focus', true); }}
        onBlur={() => { host.setFlag('search-focused', false); interaction.report('focus', false); }}
        style={[query.text === '' ? quiet : drawn.style, { padding: 0, minWidth: 0, ...(Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) } as TextStyle, lineBox]} />
    </PlainPressable>
  );
  if (!offersVelaSearchKeyboard()) return field;
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {field}
        <VelaKeyboardButton labelStyle={quiet} control={entry} onPress={() => keyboard(true)} />
      </View>
      <SearchChoices text={query.text} onPick={query.change} labelStyle={quiet} />
      {typing && (
        <TvKeyboard kind="search" label={label ?? msg('ui.searchYourLibrary')} value={query.text}
          onChangeText={query.change} placeholder={placeholder} doneLabel="Done"
          onDone={() => { keyboard(false); submit(); }} onClose={() => keyboard(false)}
          returnFocus={entry} testID={`search-${ctx.index}-keyboard`} />
      )}
    </View>
  );
}
