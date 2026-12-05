// Settings, from the profile menu: the viewer's playback choices that the player menus also offer,
// one screen on every device. The host gives it its place (safe area, Back); everything drawn here
// takes the active document's look.
import { msg } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { ScrollView, View } from 'react-native';
import { Chip, FocusGroup } from '../blocks/sound/controls';
import { RoundButton } from '../blocks/media/parts';
import { isTvFocus } from '../tv-focus';
import { Heading, Words } from './common/controls';
import { useLook } from './common/look';
import { playbackSettingsGroups, type SettingRow } from './playback-settings';

export function SettingsScreen({ onBack }: { onBack(): void }) {
  const vela = useVela();
  const settings = useVelaState(state => state.playerSettings);
  const { box } = useLook();
  const groups = playbackSettingsGroups(settings, vela.playerSettings, isTvFocus());
  return (
    <ScrollView testID="settings-screen" style={{ flex: 1 }}
      contentContainerStyle={{ width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32, gap: 24 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <RoundButton icon="back" label={msg('ui.back')} onPress={onBack} testID="settings-back" />
        <View style={{ flex: 1 }}><Heading title={msg('ui.settings')} /></View>
      </View>
      {groups.map((group, index) => (
        <View key={group.id} testID={`settings-${group.id}`} style={{ gap: 10 }}>
          <Words accessibilityRole="header" rows={{ 'font-size': '18px', 'font-weight': '700' }}>{group.title}</Words>
          <View style={[{ borderRadius: 16, borderWidth: 1, padding: 16, gap: 18 }, box({ 'border-color': '$ui.glassEdge', 'background-color': '$ui.control' })]}>
            {group.rows.map((row, at) => <Choices key={row.id} row={row} preferFocus={index === 0 && at === 0} />)}
          </View>
          {group.note ? <Words rows={{ 'font-size': '13px', color: '$ui.inkSecondary' }}>{group.note}</Words> : null}
        </View>
      ))}
    </ScrollView>
  );
}

/** One setting: its name over its choices, a radio group that wraps on a narrow screen. A TV enters
 * the screen on the first setting's current choice. */
function Choices({ row, preferFocus }: { row: SettingRow; preferFocus: boolean }) {
  return (
    <View style={{ gap: 8 }}>
      <Words rows={{ 'font-size': '15px', 'font-weight': '600' }}>{row.name}</Words>
      <View accessibilityRole="radiogroup" accessibilityLabel={row.name} accessibilityState={{ disabled: !row.enabled }}>
        <FocusGroup style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {row.choices.map(choice => (
            <Chip key={choice.value} label={choice.label} on={choice.value === row.current} disabled={!row.enabled} height={44}
              preferFocus={preferFocus && choice.value === row.current} onPress={() => row.pick(choice.value)} />
          ))}
        </FocusGroup>
      </View>
    </View>
  );
}
