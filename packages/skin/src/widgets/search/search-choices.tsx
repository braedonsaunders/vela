import { useSheetLength } from '../../sheet-styles';
import { createContext, useContext, type Ref } from 'react';
import { Keyboard, Text, View, type TextStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { msg } from '@vela/core';
import { FocusPressable as Pressable } from '../../focus';
import { useHost } from '../../host';
import { SYMBOLS } from '../../icons';
import type { Focusable } from '../../escape';
import { resolveUi } from '../../resolve/ui';
import { isTvFocus } from '../../tv-focus';
import { recentSearchScopeLabel, type SearchHistoryItem, type SearchKindOption } from './recent-scope';

export { recentSearchScopeLabel, type SearchHistoryItem, type SearchKindOption };
export const SearchHistory = createContext<{
  recent: SearchHistoryItem[];
  kinds?: readonly SearchKindOption[];
  remember(search: SearchHistoryItem): void;
  apply?(search: SearchHistoryItem): void;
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
  const tv = isTvFocus();
  const choices = history?.recent.slice(0, tv ? 4 : 8);
  if (!choices?.length) return null;
  const kinds = history?.kinds ?? host.env.search?.controls?.searchKinds;
  const baseSize = typeof labelStyle.fontSize === 'number' ? labelStyle.fontSize : sheetPx(14);
  const scopeStyle: TextStyle = {
    ...labelStyle,
    color: ui.inkSecondary,
    fontSize: Math.max(sheetPx(11), Math.round(baseSize * 0.85)),
  };
  const closeSize = Math.max(sheetPx(12), Math.round(baseSize * 0.8));
  return (
    <View style={{ gap: sheetPx(6), marginTop: sheetPx(12) }} testID="recent-searches">
      <Text style={[labelStyle, { color: ui.inkSecondary }]}>{msg('listening.recentSearches')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: sheetPx(8) }}>
        {choices.map((search, index) => {
          const scopeLabel = recentSearchScopeLabel(search, kinds, host.env.libraries);
          const key = `${search.query}:${search.kind ?? ''}:${search.library ?? ''}`;
          const content = (
            <>
              <Text numberOfLines={1} style={[labelStyle, { color: ui.ink }]}>{search.query}</Text>
              {scopeLabel ? <Text numberOfLines={1} style={scopeStyle}>{scopeLabel}</Text> : null}
            </>
          );
          if (tv) {
            return (
              <Pressable key={key} accessibilityRole="button"
                accessibilityHint={msg('listening.forgetSearch', { query: search.query })}
                onPress={() => { Keyboard.dismiss(); onPick(search); }}
                onLongPress={() => history?.remove(search)}
                delayLongPress={450}
                testID={`recent-search-${index}`}
                style={{ borderRadius: ui.radiusControl, backgroundColor: ui.control, padding: sheetPx(10), maxWidth: '45%' }}>
                {content}
              </Pressable>
            );
          }
          return (
            <View key={key} style={{ flexDirection: 'row', alignItems: 'center', borderRadius: ui.radiusControl, backgroundColor: ui.control, maxWidth: '45%' }}>
              <Pressable accessibilityRole="button"
                onPress={() => { Keyboard.dismiss(); onPick(search); }}
                onLongPress={() => history?.remove(search)}
                delayLongPress={420}
                testID={`recent-search-${index}`}
                style={{ flexShrink: 1, minWidth: 0, paddingLeft: sheetPx(10), paddingRight: sheetPx(4), paddingVertical: sheetPx(8) }}>
                {content}
              </Pressable>
              <Pressable accessibilityRole="button"
                accessibilityLabel={msg('listening.forgetSearch', { query: search.query })}
                onPress={() => history?.remove(search)}
                testID={`recent-search-remove-${index}`}
                style={{ paddingHorizontal: sheetPx(8), paddingVertical: sheetPx(8), justifyContent: 'center', alignItems: 'center' }}>
                <View style={{ width: closeSize, height: closeSize }} pointerEvents="none">
                  <Svg width={closeSize} height={closeSize} viewBox="0 0 24 24">
                    {SYMBOLS.close.paths.map(d => (
                      <Path key={d} d={d} fill="none" stroke={ui.inkSecondary} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                    ))}
                  </Svg>
                </View>
              </Pressable>
            </View>
          );
        })}
        <Pressable accessibilityRole="button" accessibilityLabel={msg('ui.clear')}
          onPress={() => history?.clear()}
          testID="recent-searches-clear"
          style={{ borderRadius: ui.radiusControl, paddingHorizontal: sheetPx(10), paddingVertical: sheetPx(10) }}>
          <Text style={[labelStyle, { color: ui.inkSecondary }]}>{msg('ui.clear')}</Text>
        </Pressable>
      </View>
    </View>
  );
}
