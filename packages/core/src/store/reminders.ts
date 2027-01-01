import type * as V from '../wire';
import { hasLiveReminders } from '../adapter/capabilities';
import { notOffered, VelaError } from '../adapter/errors';
import type { VelaState } from './index';
import type { Session } from './session';
import type { StateBox } from './state';

export interface RemindersState {
  revision: number;
  connected: boolean;
  clock?: { server: number; local: number };
  preferences?: V.ReminderPreferences;
  programmeIds: ReadonlySet<string>;
  items: readonly V.ReminderNotice[];
}

export const initialReminders: RemindersState = { revision: -1, connected: false, programmeIds: new Set(), items: [] };

const time = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value) && Number.isFinite(Date.parse(value));
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

function notice(value: unknown): value is V.ReminderNotice {
  return object(value) && typeof value.id === 'string' && typeof value.programmeId === 'string' &&
    typeof value.channelId === 'string' && typeof value.channelName === 'string' && typeof value.channelNumber === 'string' &&
    typeof value.title === 'string' && !!value.title.trim() && revision(value.revision) &&
    (value.mode === 'ask' || value.mode === 'switch') && time(value.startsAt) && time(value.expiresAt) &&
    (value.channelLogo === undefined || typeof value.channelLogo === 'string') &&
    (value.uncertain === undefined || typeof value.uncertain === 'boolean');
}

export function reminderSnapshot(value: unknown): V.ReminderSnapshot | undefined {
  if (!object(value) || !revision(value.revision) || !time(value.now) || !Array.isArray(value.items)) return;
  const items = value.items.filter(notice);
  return { revision: value.revision, now: value.now, items };
}

export function reminderNow(state: RemindersState, local = performance.now()): number | undefined {
  return state.clock && state.clock.server + Math.max(0, local - state.clock.local);
}

/** Viewer-scoped data from the shared foreground event stream. Marks are read only within the visible guide window. */
export class Reminders {
  private window?: V.ReminderWindow;
  private reading?: AbortController;
  private listedRevision = -1;
  private preferencesRevision = -1;
  private readonly preferencesReaders = new Set<symbol>();

  constructor(private box: StateBox<VelaState>, private session: Session, private monotonic = () => performance.now()) {
    session.onReset(() => {
      this.reading?.abort();
      this.reading = undefined;
      this.window = undefined;
      this.preferencesReaders.clear();
      this.preferencesRevision = -1;
      this.listedRevision = -1;
      this.box.update('reminders', () => initialReminders);
    });
  }

  private api() {
    if (this.session.features?.liveReminders?.available !== true || !this.session.hasServer()) return;
    const { adapter } = this.session.selected();
    if (hasLiveReminders(adapter)) return adapter;
  }

  disconnected(): void {
    this.reading?.abort();
    this.reading = undefined;
    this.box.update('reminders', state => state.connected ? { ...state, connected: false, items: [] } : state);
  }

  receive(snapshot: V.ReminderSnapshot): void {
    const receivedAt = this.monotonic();
    this.box.update('reminders', state => {
      if (snapshot.revision < state.revision) return state;
      return { ...state, revision: snapshot.revision, connected: true,
        clock: { server: Date.parse(snapshot.now), local: receivedAt },
        items: snapshot.items.filter(item => Date.parse(item.expiresAt) > Date.parse(snapshot.now)) };
    });
    this.refresh();
  }

  watchWindow(window: V.ReminderWindow): () => void {
    this.window = window;
    this.listedRevision = -1;
    this.reading?.abort();
    this.reading = undefined;
    this.refresh();
    return () => {
      if (this.window !== window) return;
      this.window = undefined;
      this.listedRevision = -1;
      this.reading?.abort();
      this.reading = undefined;
      this.refresh();
    };
  }

  watchPreferences(): () => void {
    const reader = Symbol();
    this.preferencesReaders.add(reader);
    this.refresh();
    return () => {
      if (!this.preferencesReaders.delete(reader) || this.preferencesReaders.size || this.window) return;
      this.reading?.abort();
      this.reading = undefined;
    };
  }

  private refresh(): void {
    const state = this.box.get().reminders;
    const api = this.api();
    if (!api || !state.connected || this.reading) return;
    const now = reminderNow(state, this.monotonic());
    const visible = this.window;
    const wantsPreferences = this.preferencesReaders.size > 0 && this.preferencesRevision < state.revision;
    const window = visible ?? (wantsPreferences && now !== undefined
      ? { from: new Date(now).toISOString(), until: new Date(now + 60_000).toISOString() } : undefined);
    if (!window || visible && this.listedRevision >= state.revision && !wantsPreferences) return;
    const request = this.reading = new AbortController();
    const startedAt = this.monotonic();
    void api.listReminders(window, request.signal).then(answer => {
      if (request.signal.aborted) return;
      this.box.update('reminders', current => {
        if (answer.revision < current.revision) return current;
        this.preferencesRevision = answer.revision;
        if (visible) this.listedRevision = answer.revision;
        const clock = current.clock && current.clock.local > startedAt ? current.clock
          : { server: Date.parse(answer.now), local: this.monotonic() };
        return { ...current, revision: answer.revision, preferences: answer.preferences, clock,
          programmeIds: visible ? new Set(answer.programmeIds) : current.programmeIds };
      });
    }).catch(() => {}).finally(() => {
      if (this.reading !== request) return;
      this.reading = undefined;
      if (this.box.get().reminders.revision > state.revision) this.refresh();
    });
  }

  async preferences(preferences: Partial<V.ReminderPreferences>): Promise<void> {
    const api = this.api();
    if (!api) throw notOffered('Live TV reminders');
    const epoch = this.session.epoch;
    const result = await api.saveReminderPreferences(preferences);
    if (epoch !== this.session.epoch) return;
    this.box.update('reminders', state => {
      if (result.revision < state.revision) return state;
      this.preferencesRevision = result.revision;
      return { ...state, revision: result.revision, preferences: result.preferences };
    });
    this.refresh();
  }

  async set(programmeId: string, set: boolean, mode?: V.ReminderMode): Promise<void> {
    const api = this.api();
    if (!api) throw notOffered('Live TV reminders');
    const epoch = this.session.epoch;
    const result = set ? await api.markReminder(programmeId, mode) : await api.removeReminder(programmeId);
    if (epoch !== this.session.epoch) return;
    this.box.update('reminders', state => {
      if (result.revision < state.revision) return state;
      const programmeIds = new Set(state.programmeIds);
      const window = this.window;
      if ('mark' in result && window && result.mark.startsAt < window.until && result.mark.endsAt > window.from) programmeIds.add(programmeId);
      if (!set) programmeIds.delete(programmeId);
      return { ...state, revision: result.revision, programmeIds };
    });
    this.refresh();
  }

  async answer(item: V.ReminderNotice, answer: V.ReminderAnswer): Promise<V.ReminderAnswerResult | undefined> {
    const api = this.api();
    const state = this.box.get().reminders;
    const now = reminderNow(state, this.monotonic());
    if (!api || !state.connected || now === undefined || now >= Date.parse(item.expiresAt) ||
        !state.items.some(current => current.id === item.id && current.revision === item.revision)) return;
    const epoch = this.session.epoch;
    try {
      const result = await api.answerReminder(item.id, answer, item.revision);
      if (epoch !== this.session.epoch) return;
      this.box.update('reminders', current => {
        const programmeIds = new Set(current.programmeIds);
        programmeIds.delete(item.programmeId);
        return { ...current, revision: Math.max(result.revision, current.revision), programmeIds,
          items: current.items.filter(other => other.id !== item.id || other.revision !== item.revision) };
      });
      this.refresh();
      return result;
    } catch (error) {
      if (epoch !== this.session.epoch) return;
      if (!(error instanceof VelaError) || error.status !== 409 || error.detail.code !== 'reminder_stale') throw error;
      const snapshot = reminderSnapshot(error.detail.details);
      if (snapshot && this.box.get().reminders.connected) this.receive(snapshot);
      return;
    }
  }
}
