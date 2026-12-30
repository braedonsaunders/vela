import { useSheetLength } from '../../sheet-styles';
import { createContext, useContext, type RefObject } from 'react';
import { Keyboard, Text, View, type TextStyle } from 'react-native';
import { msg } from '@vela/core';
import { FocusPressable as Pressable } from '../../focus';
import { useHost } from '../../host';
import type { Focusable } from '../../escape';
import { resolveUi } from '../../resolve/ui';

export const SearchHistory = createContext<{ recent: string[]; remember(query: string): void } | null>(null);
export const useSearchHistory = () => useContext(SearchHistory);

export function VelaKeyboardButton({ control, onPress, labelStyle }: {
  control: RefObject<Focusable | null>;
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
  onPick(text: string): void;
  labelStyle: TextStyle;
}) {
  const sheetPx = useSheetLength();
  const host = useHost();
  const ui = resolveUi(host.doc.document.ui);
  const history = useSearchHistory();
  const choices = history?.recent.slice(0, 4);
  if (!choices?.length) return null;
  return (
    <View style={{ gap: sheetPx(6), marginTop: sheetPx(12) }} testID="recent-searches">
      <Text style={[labelStyle, { color: ui.inkSecondary }]}>{msg('listening.recentSearches')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: sheetPx(8) }}>
        {choices.map(title => (
          <Pressable key={title} accessibilityRole="button" onPress={() => {
            Keyboard.dismiss();
            history?.remember(title);
            onPick(title);
          }} style={{ borderRadius: ui.radiusControl, backgroundColor: ui.control, padding: sheetPx(10), maxWidth: '45%' }}>
            <Text numberOfLines={1} style={[labelStyle, { color: ui.ink }]}>{title}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
