import { useSheetLength } from '../../sheet-styles';
import { createContext, useContext, type Ref } from 'react';
import { Keyboard, Text, View, type TextStyle } from 'react-native';
import { msg } from '@vela/core';
import { FocusPressable as Pressable } from '../../focus';
import { useHost } from '../../host';
import type { Focusable } from '../../escape';
import { resolveUi } from '../../resolve/ui';

export interface SearchHistoryItem { query: string; kind?: string; library?: string }
export const SearchHistory = createContext<{
  recent: SearchHistoryItem[];
  remember(search: SearchHistoryItem): void;
  remove(search: SearchHistoryItem): void;
  clear(): void;
} | null>(null);
export const useSearchHistory = () => useContext(SearchHistory);

export function VelaKeyboardButton({ control, onPress, labelStyle }: {
  control: Ref<Focusable>;
  onPress(): void;
  labelStyle: TextStyle;
}) {
  const sheetPx = useSheetLength();
  const ui = resolveUi(useHost().doc.document.ui);
  return (
    <Pressable ref={control as never} accessibilityRole="button" accessibilityLabel={msg('ui.velaSearchKeyboard')}
      testID="vela-search-keyboard-button" onPress={onPress} style={{ paddingHorizontal: sheetPx(12), paddingVertical: sheetPx(10) }}>
      <Text style={[labelStyle, { color: ui.ink }]}>{msg('ui.velaSearchKeyboard')}</Text>
    </Pressable>
  );
}

export function RecentSearches({ onPick, labelStyle }: {
  onPick(search: SearchHistoryItem): void;
  labelStyle: TextStyle;
}) {
  const sheetPx = useSheetLength();
  const host = useHost();
  const ui = resolveUi(host.doc.document.ui);
  const history = useSearchHistory();
  const choices = history?.recent.slice(0, 8);
  if (!choices?.length) return null;
  return (
    <View style={{ gap: sheetPx(6), marginTop: sheetPx(12) }} testID="recent-searches">
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={[labelStyle, { color: ui.inkSecondary }]}>{msg('listening.recentSearches')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={msg('ui.clear')} onPress={() => history?.clear()} testID="recent-searches-clear">
          <Text style={[labelStyle, { color: ui.inkSecondary }]}>{msg('ui.clear')}</Text>
        </Pressable>
      </View>
      <View style={{ gap: sheetPx(8) }}>
        {choices.map((search, index) => (
          <View key={`${search.query}:${search.kind ?? ''}:${search.library ?? ''}`} style={{ flexDirection: 'row', alignItems: 'center', gap: sheetPx(8) }}>
            <Pressable accessibilityRole="button" onPress={() => {
              Keyboard.dismiss();
              onPick(search);
            }} style={{ flex: 1, borderRadius: ui.radiusControl, backgroundColor: ui.control, padding: sheetPx(10), minWidth: 0 }}>
              <Text numberOfLines={1} style={[labelStyle, { color: ui.ink }]}>{search.query}</Text>
              {(search.kind || search.library) ? <Text numberOfLines={1} style={[labelStyle, { color: ui.inkSecondary, fontSize: 12 }]}>{[search.kind, search.library].filter(Boolean).join(' · ')}</Text> : null}
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`${msg('ui.remove')} ${search.query}`} onPress={() => history?.remove(search)} testID={`recent-search-remove-${index}`}>
              <Text style={[labelStyle, { color: ui.inkSecondary }]}>{msg('ui.remove')}</Text>
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}
