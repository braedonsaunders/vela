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

/** One reminder switch for the header buttons and the remote's options menu; undefined when none can be set. */
export function useReminderAction(programme: GuideProgramme | undefined) {
  const vela = useOptionalVela();
  const subscribe = vela?.subscribe ?? noSubscribe;
  const id = programme?.id ?? '';
  const available = useSyncExternalStore(subscribe,
    () => vela?.getState().ownerFeatures?.liveRemindersAvailable === true, () => false);
  const marked = useSyncExternalStore(subscribe, () => vela?.getState().reminders?.programmeIds.has(id) === true, () => false);
  const connected = useSyncExternalStore(subscribe, () => vela?.getState().reminders?.connected === true, () => false);
  const [pending, setPending] = useState('');
  const [error, setError] = useState<{ programme: string; label: string }>();
  if (!available || !vela || !programme || !canRemind(programme)) return;
  return {
    marked, label: msg(marked ? 'liveReminder.marked' : 'liveReminder.remind'), dimmed: !!pending || !connected,
    error: error?.programme === id ? error.label : undefined,
    run() {
      if (pending || !connected) return;
      setPending(id);
      setError(undefined);
      void vela.reminders.set(id, !marked).catch(reason => {
        const code = reason instanceof VelaError ? reason.detail.code : undefined;
        setError({ programme: id, label: msg(code === 'reminder_started' ? 'liveReminder.started'
          : code === 'reminder_limit' ? 'liveReminder.limit' : 'liveReminder.failed') });
      }).finally(() => setPending(''));
    },
  };
}

export function ReminderPill({ look, programme, phone = false }: { look: GuideLook; programme: GuideProgramme; phone?: boolean }) {
  const reminder = useReminderAction(programme);
  return reminder ? <ReminderControl look={look} reminder={reminder} phone={phone} /> : null;
}

export function ReminderControl({ look, reminder, phone = false }: {
  look: GuideLook; reminder: NonNullable<ReturnType<typeof useReminderAction>>; phone?: boolean;
}) {
  const { marked, label, dimmed, run: action } = reminder;
  const note = reminder.error ? <Line look={look} size={12} color={look.inkSecondary}
    style={{ flexShrink: 1, minWidth: 0 }}>{reminder.error}</Line> : null;
  return phone ? <>
    <IconButton phone look={look} glyph={marked ? "bell-fill" : "bell"} label={label} testID="guide-reminder" onPress={action}
      color={marked ? look.accent : look.ink} on={marked} dimmed={dimmed} />
    {note}
  </> : <>
    <Press label={label} testID="guide-reminder" onPress={action} selected={marked}
      style={({ focused, hovered }) => ({
        flexDirection: 'row', gap: 8, alignItems: 'center', ...controlHeight(30, 4), paddingHorizontal: 12, flexShrink: 0,
        borderRadius: look.radiusControl, borderWidth: 1.5, borderColor: marked || focused ? look.accent : hovered ? look.ink : look.edgeStrong,
        backgroundColor: focused || hovered ? look.cellHover : 'transparent', opacity: dimmed ? 0.6 : 1,
      })}>
      <Glyph name={marked ? "bell-fill" : "bell"} size={16} color={marked ? look.accent : look.ink} />
      <Line look={look} size={13} weight={650}>{label}</Line>
    </Press>
    {note}
  </>;
}
