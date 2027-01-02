// Settings, from the profile menu: the viewer's playback choices that the player menus also offer,
// one screen on every device. The host gives it its place (safe area, Back); everything drawn here
// takes the active document's look.
import { guideScaleOf, msg, viewerGuideView, type GuideScale, type LaunchSettings, type LiveTvEntry, type ReminderPreferences } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { Chip, FocusGroup } from '../blocks/sound/controls';
import { RoundButton } from '../blocks/media/parts';
import { useHost } from '../host';
import { isTvFocus, isTvFormFactor } from '../tv-focus';
import { tvCanvasScale } from '../tv-scale';
import { TV_INTERFACE_SCALES, tvInterfaceMultiplier, type TvInterfaceSize } from '../tv-pixel-scale';
import { rowFocusDestination, type RowDirection } from '../web-row-navigation';
import { Heading, Pill, Words } from './common/controls';
import { useLook } from './common/look';
import { AndroidUpdateRow, type UpdateControls } from './android-update';
import { reminderSettingRows } from './reminder-settings';
import { playbackSettingsGroups, type DisplayMatchingSettings, type SettingRow } from './playback-settings';

export function SettingsScreen({ active = true, atUpdate = false, onBack, keyboard, interfaceSize, displayMatching, upscaling, automaticPiP, launch, liveTv, startupRows, problemReport, update }: {
  active?: boolean;
  /** Opens the screen on the update row, which closes the page. */
  atUpdate?: boolean;
  interfaceSize?: { value: TvInterfaceSize; set(value: TvInterfaceSize): void };
  onBack(): void;
  launch: { value: LaunchSettings; set(value: LaunchSettings): void };
  /** What choosing Live TV opens; given only when the server offers Live TV. */
  liveTv?: { value: LiveTvEntry; set(value: LiveTvEntry): void };
  update?: UpdateControls;
  problemReport?: { version: string; open(): void };
  startupRows?: readonly SettingRow[];
  displayMatching?: DisplayMatchingSettings;
  upscaling?: SettingRow;
  automaticPiP?: SettingRow;
  keyboard?: { enabled: boolean; setEnabled(enabled: boolean): void };
}) {
  const vela = useVela();
  const settings = useVelaState(state => state.playerSettings);
  const guideScale = useVelaState(state => guideScaleOf(viewerGuideView(state)));
  const reminderAvailable = useVelaState(state => state.ownerFeatures.liveRemindersAvailable === true && state.auth.phase === 'signed-in');
  const reminderPreferences = useVelaState(state => state.reminders.preferences);
  const reminderConnected = useVelaState(state => state.reminders.connected);
  const viewerRevision = useVelaState(state => state.auth.revision);
  const [reminderError, setReminderError] = useState<number>();
  const pendingReminder = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (active && reminderAvailable) return vela.reminders.watchPreferences();
  }, [vela, active, reminderAvailable, viewerRevision]);
  const saveReminder = (change: Partial<ReminderPreferences>) => {
    if (pendingReminder.current === viewerRevision) return;
    pendingReminder.current = viewerRevision;
    setReminderError(undefined);
    void vela.reminders.preferences(change).catch(() => {
      if (vela.getState().auth.revision === viewerRevision) setReminderError(viewerRevision);
    }).finally(() => {
      if (pendingReminder.current === viewerRevision) pendingReminder.current = undefined;
    });
  };
  const { box } = useLook();
  const { viewport } = useHost();
  const scale = isTvFormFactor() ? tvCanvasScale(viewport.height) * tvInterfaceMultiplier(viewport.tvInterfaceSize) : 1;
  const size = (points: number) => points * scale;
  const groups = playbackSettingsGroups(settings, vela.playerSettings, isTvFocus(), displayMatching, upscaling, automaticPiP);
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
      ...(liveTv ? [{
        id: 'live-tv-entry', name: msg('ui.whenYouOpenLiveTv'), current: liveTv.value, enabled: true,
        choices: [{ value: 'guide', label: msg('live.guide') }, { value: 'last-channel', label: msg('ui.lastChannel') }],
        pick: (value: string) => liveTv.set(value === 'last-channel' ? 'last-channel' : 'guide'),
      }] : []),
      ...(startupRows ?? []),
    ],
  });
  if (liveTv) {
    const choices: GuideScale[] = ['automatic', 'wider', 'closer'];
    groups.splice(1, 0, {
      id: 'live-tv', title: msg('ui.live'),
      rows: [{ id: 'guide-scale', name: msg('live.guideScale'), current: guideScale, enabled: true,
        choices: choices.map(value => ({ value, label: msg(`live.guideScale.${value}`) })),
        pick: value => {
          const scale = choices.find(choice => choice === value);
          if (scale) vela.guideViews.remember({ scale, zoom: undefined });
        } }],
    });
  }
  if (interfaceSize) {
    const sizes = Object.keys(TV_INTERFACE_SCALES) as TvInterfaceSize[];
    groups.splice(1, 0, {
      id: 'appearance', title: msg('ui.appearance'),
      rows: [{
        id: 'interface-size', name: msg('ui.interfaceSize'), current: interfaceSize.value, enabled: true,
        choices: sizes.map(value => ({ value, label: msg(`ui.interfaceSize.${value}`) })),
        pick: value => { const size = sizes.find(size => size === value); if (size) interfaceSize.set(size); },
      }],
    });
  }
  if (reminderAvailable) groups.splice(1, 0, {
    id: 'live-reminders',
    title: msg('liveReminder.settings'),
    rows: reminderSettingRows(reminderPreferences, reminderConnected && !!reminderPreferences, saveReminder),
    note: msg(reminderError === viewerRevision ? 'liveReminder.settingsFailed' : 'liveReminder.settingsNote'),
  });
  const controls = useRef<ComponentRef<typeof View>>(null);
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const sizeRow = useRef<{ scale: number; bottom: number }>(null);
  // Choosing a size moves everything above the choice: scroll along, so the choice stays where it was.
  const holdSizeRow = ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    const before = sizeRow.current;
    const bottom = layout.y + layout.height;
    sizeRow.current = { scale, bottom };
    if (before && before.scale !== scale) page.current?.scrollTo({ y: Math.max(0, offset.current + bottom - before.bottom), animated: false });
  };
  const extent = useRef({ content: 0, view: 0 });
  // The update row closes the page: while its words and buttons grow, the end of the page stays in view.
  const holdEnd = (_width: number, content: number) => {
    const before = extent.current.content;
    extent.current.content = content;
    if (update && (before ? content > before && offset.current + extent.current.view >= before - size(33) : atUpdate)) {
      page.current?.scrollToEnd({ animated: false });
    }
  };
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
        Array.from(panel.querySelectorAll<HTMLElement>('[data-testid="report-a-problem"]')),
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
    <ScrollView ref={page} testID="settings-screen" style={{ flex: 1 }} scrollEventThrottle={16} onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }}
      onLayout={event => { extent.current.view = event.nativeEvent.layout.height; }} onContentSizeChange={holdEnd}>
      <View ref={controls} style={{ width: '100%', maxWidth: size(720), alignSelf: 'center', paddingHorizontal: size(20), paddingTop: size(16), paddingBottom: size(32), gap: size(24) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: size(14) }}>
          <RoundButton inPoints icon="back" size={size(44)} label={msg('ui.back')} onPress={onBack} testID="settings-back" />
          <View style={{ flex: 1 }}><Heading title={msg('ui.settings')} /></View>
        </View>
        {keyboard && <Choices scale={scale} preferFocus={false} row={{
          id: 'tv-keyboard',
          name: msg('ui.useVelaKeyboard'),
          enabled: true,
          current: keyboard.enabled ? 'on' : 'off',
          choices: [{ value: 'off', label: msg('ui.off') }, { value: 'on', label: msg('ui.on') }],
          pick: value => keyboard.setEnabled(value === 'on'),
        }} />}
        {groups.map((group, index) => (
          <View key={group.id} testID={`settings-${group.id}`} onLayout={group.id === 'appearance' ? holdSizeRow : undefined} style={{ gap: size(10) }}>
            <Words accessibilityRole="header" rows={{ 'font-size': '18px', 'font-weight': '700' }}>{group.title}</Words>
            <View style={[{ borderRadius: size(16), borderWidth: size(1), padding: size(16), gap: size(18) }, box({ 'border-color': '$ui.glassEdge', 'background-color': '$ui.control' })]}>
              {group.rows.map((row, at) => <Choices key={row.id} row={row} scale={scale} preferFocus={!(atUpdate && update) && index === 0 && at === 0} />)}
            </View>
            {group.note ? <Words rows={{ 'font-size': '13px', color: '$ui.inkSecondary' }}>{group.note}</Words> : null}
          </View>
        ))}
        {(update || problemReport) && <View style={{ gap: size(10) }}>
          <Words accessibilityRole="header" rows={{ 'font-size': '18px', 'font-weight': '700' }}>{msg('ui.about')}</Words>
          {update ? <AndroidUpdateRow update={update} preferFocus={atUpdate} /> : problemReport && <Words rows={{ color: '$ui.inkSecondary' }}>
            {msg('diagnostics.version', { version: problemReport.version })}
          </Words>}
          {problemReport && <Pill documentUnits focusId="report-a-problem" testID="report-a-problem"
            label={msg('diagnostics.title')} onPress={problemReport.open} align="flex-start" />}
        </View>}
      </View>
    </ScrollView>
  );
}

/** One setting: its name over its choices, a radio group that wraps on a narrow screen. A TV enters
 * the screen on the first setting's current choice. */
function Choices({ row, scale, preferFocus }: { row: SettingRow; scale: number; preferFocus: boolean }) {
  return (
    <View style={{ gap: 8 * scale }}>
      <Words rows={{ 'font-size': '15px', 'font-weight': '600' }}>{row.name}</Words>
      <View accessibilityRole="radiogroup" accessibilityLabel={row.name} accessibilityState={{ disabled: !row.enabled }}>
        <FocusGroup row empty={!row.enabled} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 * scale }}>
          {row.choices.map(choice => (
            <Chip key={choice.value} label={choice.label} on={choice.value === row.current} disabled={!row.enabled} height={44} scale={scale}
              preferFocus={preferFocus && choice.value === row.current} onPress={() => row.pick(choice.value)} />
          ))}
        </FocusGroup>
      </View>
      {row.note ? <Words rows={{ 'font-size': '13px', color: '$ui.inkSecondary' }}>{row.note}</Words> : null}
    </View>
  );
}
