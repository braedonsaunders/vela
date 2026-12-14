// Settings, from the profile menu: the viewer's playback choices that the player menus also offer,
// one screen on every device. The host gives it its place (safe area, Back); everything drawn here
// takes the active document's look.
import { msg, type LaunchSettings } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { useEffect, useRef, type ComponentRef } from 'react';
import { ScrollView, View } from 'react-native';
import { Chip, FocusGroup } from '../blocks/sound/controls';
import { RoundButton } from '../blocks/media/parts';
import { isTvFocus } from '../tv-focus';
import { rowFocusDestination, type RowDirection } from '../web-row-navigation';
import { Heading, Words } from './common/controls';
import { useLook } from './common/look';
import { playbackSettingsGroups, type DisplayMatchingSettings, type SettingRow } from './playback-settings';

export function SettingsScreen({ active = true, onBack, keyboard, displayMatching, upscaling, launch }: {
  active?: boolean;
  onBack(): void;
  launch: { value: LaunchSettings; set(value: LaunchSettings): void };
  displayMatching?: DisplayMatchingSettings;
  upscaling?: SettingRow;
  keyboard?: { enabled: boolean; setEnabled(enabled: boolean): void };
}) {
  const vela = useVela();
  const settings = useVelaState(state => state.playerSettings);
  const { box } = useLook();
  const groups = playbackSettingsGroups(settings, vela.playerSettings, isTvFocus(), displayMatching, upscaling);
  groups.unshift({
    id: 'startup',
    title: msg('ui.startup'),
    rows: [
      { id: 'destination', name: msg('ui.onLaunch'), current: launch.value.destination, enabled: true,
        choices: [{ value: 'home', label: msg('ui.home') }, { value: 'live', label: msg('ui.live') }],
        pick: value => launch.set({ ...launch.value, destination: value === 'live' ? 'live' : 'home' }) },
      ...(launch.value.destination === 'live' ? [{
        id: 'resume-last-channel', name: msg('ui.resumeLastChannel'), current: launch.value.resumeLastChannel ? 'on' : 'off', enabled: true,
        choices: [{ value: 'off', label: msg('ui.off') }, { value: 'on', label: msg('ui.on') }],
        pick: (value: string) => launch.set({ ...launch.value, resumeLastChannel: value === 'on' }),
      }] : []),
    ],
  });
  const controls = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    const panel = controls.current;
    // React Native also exposes HTMLElement, but its native views have no CSS selector API.
    if (!active || typeof HTMLElement === 'undefined' || !(panel instanceof HTMLElement) || typeof panel.querySelector !== 'function') return;
    const back = panel.querySelector<HTMLElement>('[data-testid="settings-back"]');
    const document = panel.ownerDocument;
    if (!panel.contains(document.activeElement)) back?.focus();
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onBack();
        return;
      }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      if (!panel.contains(document.activeElement) && back) {
        event.preventDefault();
        back.focus();
        return;
      }
      const rows = [
        back ? [back] : [],
        ...Array.from(panel.querySelectorAll('[role="radiogroup"]'), group =>
          Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])'))),
      ].filter(row => row.length > 0);
      const row = rows.findIndex(items => items.some(item => item === event.target));
      if (row < 0) return;
      const item = rows[row]!.findIndex(control => control === event.target);
      const next = rowFocusDestination(row, item, rows.map(items => items.length), event.key as RowDirection);
      if (!next) return;
      event.preventDefault();
      rows[next.row]?.[next.item]?.focus();
    };
    document.addEventListener('keydown', keyDown);
    return () => document.removeEventListener('keydown', keyDown);
  }, [active, onBack]);
  return (
    <ScrollView testID="settings-screen" style={{ flex: 1 }}>
      <View ref={controls} style={{ width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32, gap: 24 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <RoundButton icon="back" label={msg('ui.back')} onPress={onBack} testID="settings-back" />
          <View style={{ flex: 1 }}><Heading title={msg('ui.settings')} /></View>
        </View>
        {keyboard && <Choices preferFocus={false} row={{
          id: 'tv-keyboard',
          name: msg('ui.useVelaKeyboard'),
          enabled: true,
          current: keyboard.enabled ? 'on' : 'off',
          choices: [{ value: 'off', label: msg('ui.off') }, { value: 'on', label: msg('ui.on') }],
          pick: value => keyboard.setEnabled(value === 'on'),
        }} />}
        {groups.map((group, index) => (
          <View key={group.id} testID={`settings-${group.id}`} style={{ gap: 10 }}>
            <Words accessibilityRole="header" rows={{ 'font-size': '18px', 'font-weight': '700' }}>{group.title}</Words>
            <View style={[{ borderRadius: 16, borderWidth: 1, padding: 16, gap: 18 }, box({ 'border-color': '$ui.glassEdge', 'background-color': '$ui.control' })]}>
              {group.rows.map((row, at) => <Choices key={row.id} row={row} preferFocus={index === 0 && at === 0} />)}
            </View>
            {group.note ? <Words rows={{ 'font-size': '13px', color: '$ui.inkSecondary' }}>{group.note}</Words> : null}
          </View>
        ))}
      </View>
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
