import { msg, type ReminderLeadMinutes, type ReminderPreferences } from '@vela/core';
import type { SettingRow } from './playback-settings';

const LEADS: readonly ReminderLeadMinutes[] = [1, 2, 5, 10];

export function reminderSettingRows(preferences: ReminderPreferences | undefined, enabled: boolean,
  save: (change: Partial<ReminderPreferences>) => void): SettingRow[] {
  return [{
    id: 'reminder-lead', name: msg('liveReminder.lead'), current: String(preferences?.leadMinutes ?? 5), enabled,
    choices: LEADS.map(value => ({ value: String(value), label: msg('liveReminder.minutes', { minutes: value }) })),
    pick: value => {
      const leadMinutes = LEADS.find(minutes => String(minutes) === value);
      if (enabled && leadMinutes !== undefined && leadMinutes !== preferences?.leadMinutes) save({ leadMinutes });
    },
  }, {
    id: 'reminder-mode', name: msg('liveReminder.whenStarts'), current: preferences?.mode ?? 'ask', enabled,
    choices: [{ value: 'ask', label: msg('liveReminder.ask') }, { value: 'switch', label: msg('liveReminder.switch') }],
    pick: mode => {
      if (enabled && (mode === 'ask' || mode === 'switch') && mode !== preferences?.mode) save({ mode });
    },
  }];
}
