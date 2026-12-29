import type { ReminderNotice } from '@vela/core';

const MINIMUM_WARNING = 30_000;
const INPUT_GUARD = 1_000;
export const reminderKey = (item: ReminderNotice) => JSON.stringify([item.id, item.revision]);

/** A new occurrence revision must earn its own on-screen warning. */
export class ReminderWarning {
  private shown?: { key: string; at: number; auto: boolean };
  private readonly disqualified = new Set<string>();

  update(connected: boolean, items: readonly ReminderNotice[]): void {
    if (!connected && this.shown) this.disqualified.add(this.shown.key);
    if (items.length > 1) for (const item of items) this.disqualified.add(reminderKey(item));
  }

  show(item: ReminderNotice, local: number, server: number, count: number): void {
    const key = reminderKey(item);
    if (this.shown?.key === key) return;
    this.shown = { key, at: local, auto: count === 1 && !item.uncertain && item.mode === 'switch' &&
      Date.parse(item.startsAt) - server >= MINIMUM_WARNING && !this.disqualified.has(key) };
  }

  /** Opening another page takes the notice with it: its 30 seconds start again there, or it asks. */
  hide(key: string): void {
    if (this.shown?.key === key) this.shown = undefined;
  }

  action(item: ReminderNotice, local: number, server: number, count: number, connected: boolean) {
    const key = reminderKey(item);
    const seen = this.shown?.key === key ? this.shown : undefined;
    const elapsed = seen ? local - seen.at : 0;
    const until = Date.parse(item.startsAt) - server;
    const allowed = !!seen && connected && elapsed >= INPUT_GUARD && server < Date.parse(item.expiresAt);
    const automatic = !!seen?.auto && connected && count === 1 && item.mode === 'switch' &&
      !item.uncertain && !this.disqualified.has(key);
    return { allowed, automatic, watch: automatic && allowed && elapsed >= MINIMUM_WARNING && until <= 0,
      seconds: Math.max(0, Math.ceil(until / 1000)) };
  }
}
