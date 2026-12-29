import { useEffect, useState, useSyncExternalStore } from 'react';
import { msg, VelaError, type GuideProgramme } from '@vela/core';
import { useOptionalVela } from '@vela/core/react';
import { controlHeight } from '../../control-height';
import { IconButton } from './controls-bar';
import type { GuideLook } from './look';
import { Glyph, Line, Press } from './parts';
import { canRemind, reminderGuideWindow } from './reminder-marks';

const empty: ReadonlySet<string> = new Set();
const noSubscribe = () => () => {};
const noMarks = () => empty;

export function useGuideReminderMarks() {
  const vela = useOptionalVela();
  const read = () => vela?.getState().reminders?.programmeIds ?? empty;
  return useSyncExternalStore(vela?.subscribe ?? noSubscribe, read, noMarks);
}

export function useGuideReminderWindow(active: boolean, origin: number | undefined, minutes: number,
  range: { from: number; to: number }) {
  const vela = useOptionalVela();
  const enabled = useSyncExternalStore(vela?.subscribe ?? noSubscribe,
    () => vela?.getState().ownerFeatures?.liveRemindersAvailable === true, () => false);
  const window = enabled && active ? reminderGuideWindow(origin, minutes, range.from, range.to) : undefined;
  const from = window?.from, until = window?.until;
  useEffect(() => {
    if (from && until) return vela?.reminders.watchWindow({ from, until });
  }, [vela, from, until]);
  return enabled;
}

export function ReminderPill({ look, programme, phone = false }: { look: GuideLook; programme: GuideProgramme; phone?: boolean }) {
  const vela = useOptionalVela();
  const subscribe = vela?.subscribe ?? noSubscribe;
  const available = useSyncExternalStore(subscribe,
    () => vela?.getState().ownerFeatures?.liveRemindersAvailable === true, () => false);
  const marked = useSyncExternalStore(subscribe, () => vela?.getState().reminders?.programmeIds.has(programme.id) === true, () => false);
  const connected = useSyncExternalStore(subscribe, () => vela?.getState().reminders?.connected === true, () => false);
  const [pending, setPending] = useState('');
  const [error, setError] = useState<{ programme: string; label: string }>();
  if (!available || !vela || !canRemind(programme)) return null;
  const label = msg(marked ? 'liveReminder.marked' : 'liveReminder.remind');
  const action = () => {
    if (pending || !connected) return;
    const id = programme.id;
    setPending(id);
    setError(undefined);
    void vela.reminders.set(id, !marked).catch(reason => {
      const code = reason instanceof VelaError ? reason.detail.code : undefined;
      setError({ programme: id, label: msg(code === 'reminder_started' ? 'liveReminder.started'
        : code === 'reminder_limit' ? 'liveReminder.limit' : 'liveReminder.failed') });
    }).finally(() => setPending(''));
  };
  const note = error?.programme === programme.id ? <Line look={look} size={12} color={look.inkSecondary}
    style={{ flexShrink: 1, minWidth: 0 }}>{error.label}</Line> : null;
  const dimmed = !!pending || !connected;
  return phone ? <>
    <IconButton phone look={look} glyph="bell" label={label} testID="guide-reminder" onPress={action}
      color={marked ? look.accent : look.ink} on={marked} dimmed={dimmed} />
    {note}
  </> : <>
    <Press label={label} testID="guide-reminder" onPress={action} selected={marked}
      style={({ focused, hovered }) => ({
        flexDirection: 'row', gap: 8, alignItems: 'center', ...controlHeight(30, 4), paddingHorizontal: 12, flexShrink: 0,
        borderRadius: look.radiusControl, borderWidth: 1.5, borderColor: marked || focused ? look.accent : hovered ? look.ink : look.edgeStrong,
        backgroundColor: focused || hovered ? look.cellHover : 'transparent', opacity: dimmed ? 0.6 : 1,
      })}>
      <Glyph name="bell" size={16} color={marked ? look.accent : look.ink} />
      <Line look={look} size={13} weight={650}>{label}</Line>
    </Press>
    {note}
  </>;
}
