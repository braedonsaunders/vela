// The document's bare searchInput widget reads and changes the shared query. Its text takes the
// node's inherited text rows; while it is empty, its placeholder draws them as secondary text.
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable as PlainPressable, Text, View, useWindowDimensions, type TextStyle } from 'react-native';
import { msg } from '@vela/core';
import { FocusPressable as Pressable } from '../focus';
import { FieldEntry } from './common/field-entry';
import { TextField } from './common/text-field';
import { SearchKeyboard } from './search/search-keyboard';
import { guidedTvFocus, useOwnTvKeyboard } from '../tv-focus';
import { withClientStrings } from '../resolve/client-strings';
import { RecentSearches, VelaKeyboardButton, useSearchHistory } from './search/search-choices';
import { useQueryText } from './search/query-text';
import { useSearchFocus } from './search/use-search-focus';
import { useSearchDoneFocus } from './search/done-focus';
import type { Focusable } from '../escape';
import { openSystemSearch, systemSearch } from './search/system-search';
import { placeholderRows } from './search/placeholder-text';
import { searchLineBox } from './search/line-box';
import { faceRevision } from '../fonts';
import { fontSizeOf, textStyle } from '../translate';
import { InheritedContext, measure, useHost, useInheritedText, useWidgetInteraction, type WidgetProps } from '../host';

export function SearchInput({ params, ctx }: WidgetProps) {
  const host = useHost();
  const ownKeyboard = useOwnTvKeyboard();
  const query = useQueryText();
  const [typing, setTyping] = useState(false);
  const keyboard = (on: boolean) => {
    if (on) Keyboard.dismiss();
    setTyping(on);
    host.setFlag('search-focused', on);
  };
  const openKeyboard = () => keyboard(true);
  const { input } = useSearchFocus(ownKeyboard ? openKeyboard : undefined);
  // Android TV: the field the keyboard opened from, and Done's move to the first result.
  const entry = useRef<Focusable | null>(null);
  const doneFocus = useSearchDoneFocus(entry, query.text, host.env.search);
  const history = useSearchHistory();
  const submit = (text: string) => {
    host.submitSearch?.(text);
    history?.remember({ query: text, kind: host.env.search?.controls?.kind, library: host.env.search?.controls?.library });
    doneFocus();
  };
  const closeKeyboard = () => keyboard(false);
  const drawn = useInheritedText();
  const inherited = useContext(InheritedContext);
  const faces = faceRevision();
  const quiet = useMemo(() => {
    const m = measure(host.viewport, inherited.fontSize);
    const hint = placeholderRows(inherited.rows, inherited.fontSize, fontSizeOf('100px', inherited.fontSize, m) / 100);
    return textStyle(hint.rows, measure(host.viewport, hint.fontSize)).style;
  }, [inherited, host.viewport, faces]);
  const lineBox = searchLineBox(drawn.style.fontSize ?? inherited.fontSize, useWindowDimensions().fontScale, inherited.maxFontSizeMultiplier);
  const interaction = useWidgetInteraction();
  const [entryFocused, setEntryFocused] = useState(false);
  const [editorFocused, setEditorFocused] = useState(false);
  const focused = entryFocused || editorFocused;
  useEffect(() => interaction.report('focus', focused), [interaction, focused]);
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
        onFocus={() => setEntryFocused(true)}
        onBlur={() => setEntryFocused(false)}
        style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'center' }}
      >
        <Text maxFontSizeMultiplier={inherited.maxFontSizeMultiplier} numberOfLines={1} style={[quiet, lineBox]}>{placeholder || ''}</Text>
      </Pressable>
    );
  }
  const guided = guidedTvFocus() && !ownKeyboard;
  const Entry = guided ? FieldEntry : PlainPressable;
  const field = (
    <Entry ref={guided ? entry as never : undefined} focusable={guided} accessible={guided}
      accessibilityLabel={label ?? msg('ui.searchYourLibrary')}
      onFocus={guided ? () => setEntryFocused(true) : undefined}
      onBlur={guided ? () => setEntryFocused(false) : undefined}
      onPress={ownKeyboard ? openKeyboard : () => input.current?.focus()}
      style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'center' }}>
      <TextField keyboardManaged ref={input} destination={guidedTvFocus() ? entry : undefined} focusable={!ownKeyboard} showSoftInputOnFocus={!ownKeyboard} value={query.text} onChangeText={query.change} placeholder={placeholder} accessibilityLabel={label}
        maxFontSizeMultiplier={inherited.maxFontSizeMultiplier}
        placeholderTextColor={params.placeholderColor ?? (drawn.style.color as string | undefined)} autoCorrect={false} autoCapitalize="none"
        onSubmitEditing={() => submit(query.text)} returnKeyType="search" testID={`search-${ctx.index}`} nativeID="vela-search"
        {...clearOnEscape}
        onFocus={() => { host.setFlag('search-focused', true); setEditorFocused(true); }}
        onBlur={() => { host.setFlag('search-focused', false); setEditorFocused(false); }}
        style={[query.text === '' && !guidedTvFocus() ? quiet : drawn.style, { padding: 0, minWidth: 0, ...(Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) } as TextStyle, lineBox]} />
    </Entry>
  );
  if (!ownKeyboard) return (
    <View style={{ flex: 1, minWidth: 0 }}>
      {field}
      {Platform.OS === 'web' && !query.text.trim() && <RecentSearches onPick={search => {
        if (search.kind !== host.env.search?.controls?.kind) host.dispatch('searchKind', search.kind ?? '');
        if (search.library !== host.env.search?.controls?.library) host.dispatch('searchLibrary', search.library ?? '');
        host.setQuery(search.query);
        host.submitSearch?.(search.query);
      }} labelStyle={quiet} />}
    </View>
  );
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {field}
        <VelaKeyboardButton labelStyle={quiet} control={entry} onPress={openKeyboard} />
      </View>
      {!query.text.trim() && <RecentSearches onPick={search => {
        if (search.kind !== host.env.search?.controls?.kind) host.dispatch('searchKind', search.kind ?? '');
        if (search.library !== host.env.search?.controls?.library) host.dispatch('searchLibrary', search.library ?? '');
        host.setQuery(search.query);
        host.submitSearch?.(search.query);
      }} labelStyle={quiet} />}
      {typing && (
        <SearchKeyboard label={label ?? msg('ui.searchYourLibrary')} value={query.text}
          placeholder={placeholder} doneLabel="Done"
          onPublish={query.change} onDone={text => { closeKeyboard(); submit(text); }} onClose={closeKeyboard}
          returnFocus={entry} testID={`search-${ctx.index}-keyboard`} />
      )}
    </View>
  );
}
