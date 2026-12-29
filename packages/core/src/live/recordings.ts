// Live TV recording from the guide (features.liveRecording): this viewer's recordings over the
// guide's visible window, and Record, Record series, Cancel and Cancel series. One read per window
// (snapped to three-hour blocks, so scrolling inside a block asks nothing), again after every change,
// when the guide opens and when a loaded recording starts or ends.
import type * as V from '../wire';
import { VelaError } from '../adapter/errors';
import { randomId } from '../protocol/id';
import { msg } from '../i18n';

export type LiveRecordOutcome =
  | { kind: 'recording'; recording: V.LiveRecording }
  | ({ kind: 'rule' } & (V.LiveRecordRuleResult | { rule: V.LiveRecordingRule; recording?: never; outcome?: never }));

/** What a recording client needs from the server; the store wraps the adapter's operations in it. */
export interface RecordingsApi {
  list(query: V.LiveRecordingsQuery, signal?: AbortSignal): Promise<V.LiveRecordingsResponse>;
  record(programmeId: string, series: boolean, key: string): Promise<LiveRecordOutcome>;
  cancel(recordingId: string, key: string): Promise<void>;
  cancelRule(ruleId: string, key: string): Promise<void>;
}

/** What the server offers this viewer: present only when features.liveRecording is available. */
export interface RecordingOffer { series: boolean }

/** How a guide cell marks a programme: a red dot while scheduled or recording, a muted one in conflict. */
export type RecordingMark = 'scheduled' | 'recording' | 'conflict' | '';

export type RecordingAction = 'record' | 'recordSeries' | 'cancel' | 'stop' | 'cancelSeries';

export interface RecordableProgramme { id: string; ended: boolean; seriesEligible?: boolean; guideGap?: boolean }

const ACTIVE: ReadonlySet<V.LiveRecordingStatus> = new Set(['scheduled', 'conflict', 'recording']);

/** A programme the guide can name to the server: archive ranges have no programme id, filled time is no programme. */
export function recordable(programme: Pick<RecordableProgramme, 'id' | 'guideGap'>): boolean {
  return !!programme.id && !programme.guideGap && !programme.id.startsWith('archive-range:');
}

/** Which recording actions a programme offers, in display order. */
export function recordingActions(programme: RecordableProgramme | undefined, recording: V.LiveRecording | undefined,
  offer: RecordingOffer | undefined, ruleId?: string, omission?: V.LiveRecordOmission): RecordingAction[] {
  if (!offer || !programme || programme.ended || !recordable(programme)) return [];
  if (recording && ACTIVE.has(recording.status)) {
    const actions: RecordingAction[] = [recording.status === 'recording' ? 'stop' : 'cancel'];
    if (ruleId) actions.push('cancelSeries');
    return actions;
  }
  if (ruleId) return omission === 'cancelled' || omission === 'not_selected' ? ['record', 'cancelSeries'] : ['cancelSeries'];
  return offer.series && programme.seriesEligible !== false ? ['record', 'recordSeries'] : ['record'];
}

/** The mark a recording gives its programme in the guide. */
export function recordingMark(recording: V.LiveRecording | undefined): RecordingMark {
  const status = recording?.status;
  return status === 'scheduled' || status === 'recording' || status === 'conflict' ? status : '';
}

/** Words for a mark: accessibility labels and the guide header's note. */
export function recordingMarkLabel(mark: RecordingMark): string {
  return mark === 'scheduled' ? msg('liveRecording.scheduled') : mark === 'recording' ? msg('liveRecording.recording')
    : mark === 'conflict' ? msg('liveRecording.conflict') : '';
}

export interface RecordingsView {
  /** The recording for each programme id; an active one wins over a finished one. */
  byProgramme: ReadonlyMap<string, V.LiveRecording>;
  rules: readonly V.LiveRecordingRule[];
  /** A confirmed rule whose selected airing is absent from the schedule. */
  pendingRules: ReadonlyMap<string, { id: string; outcome?: V.LiveRecordOmission }>;
  /** Programmes with a change in flight. */
  busy: ReadonlySet<string>;
  /** The programme whose last change failed, until the next change. */
  failed: string;
}

interface Timing {
  now(): number;
  set(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
  clear(timer: ReturnType<typeof setTimeout> | undefined): void;
}
const REAL_TIME: Timing = { now: () => Date.now(), set: (callback, delay) => setTimeout(callback, delay), clear: timer => clearTimeout(timer) };

const HOUR = 3600000;
const BLOCK = 3 * HOUR;
/** The server's limit on one read. */
const MAX_WINDOW = 7 * 24 * HOUR;
/** A status flips on the server at the airing's edge; read a little after it. */
const EDGE_SLACK = 5000;

/** The window one read covers: whole three-hour blocks around what is shown, at most a week. */
export function recordingsWindow(from: number, until: number): { from: number; until: number } {
  const start = Math.floor(from / BLOCK) * BLOCK;
  const end = Math.max(start + BLOCK, Math.ceil(until / BLOCK) * BLOCK);
  return { from: start, until: Math.min(end, start + MAX_WINDOW) };
}

const EMPTY_MARKS: ReadonlyMap<string, RecordingMark> = new Map();
const EMPTY: RecordingsView = { byProgramme: new Map(), rules: [], pendingRules: new Map(), busy: new Set(), failed: '' };

export class LiveRecordings {
  private readonly timing: Timing;
  private readonly listeners = new Set<() => void>();
  private current: RecordingsView = EMPTY;
  private items: V.LiveRecording[] = [];
  private rules: V.LiveRecordingRule[] = [];
  private readonly busy = new Set<string>();
  private failed = '';
  private window: { from: number; until: number } | undefined;
  private active = false;
  private disposed = false;
  private generation = 0;
  private reading: AbortController | undefined;
  private edgeTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingRules = new Map<string, { id: string; outcome?: V.LiveRecordOmission }>();
  private marks = EMPTY_MARKS;
  private readonly markListeners = new Set<() => void>();
  private readonly retries = new Map<string, string>();

  constructor(private readonly api: RecordingsApi, readonly offer: RecordingOffer, timing?: Timing) {
    this.timing = timing ?? REAL_TIME;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  view = (): RecordingsView => this.current;

  subscribeMarks = (listener: () => void): (() => void) => {
    this.markListeners.add(listener);
    return () => this.markListeners.delete(listener);
  };

  readMarks = (): ReadonlyMap<string, RecordingMark> => this.marks;

  ruleFor(programmeId: string): string | undefined {
    const id = this.current.pendingRules.get(programmeId)?.id ?? this.recording(programmeId)?.ruleId;
    return this.current.rules.some(rule => rule.id === id) ? id : undefined;
  }

  /** The recording for a programme, if this viewer has one. */
  recording(programmeId: string): V.LiveRecording | undefined {
    return this.current.byProgramme.get(programmeId);
  }

  mark(programmeId: string): RecordingMark {
    return this.marks.get(programmeId) ?? '';
  }

  /** The guide is on screen: reads happen only while it is. Opening reads the window again. */
  setActive(active: boolean): void {
    if (this.disposed || active === this.active) return;
    this.active = active;
    if (active) this.refresh();
    else this.stop();
  }

  /** The absolute times the guide shows (epoch milliseconds). Reads only when the snapped window moves. */
  setWindow(from: number, until: number): void {
    if (this.disposed || !Number.isFinite(from) || !Number.isFinite(until) || until <= from) return;
    const next = recordingsWindow(from, until);
    if (this.window?.from === next.from && this.window.until === next.until) return;
    this.window = next;
    this.refresh();
  }

  /** Read the current window again. */
  refresh(): void {
    if (this.disposed || !this.active || !this.window) return;
    const window = this.window;
    const generation = ++this.generation;
    this.reading?.abort();
    const reading = new AbortController();
    this.reading = reading;
    this.api.list({ from: new Date(window.from).toISOString(), until: new Date(window.until).toISOString() }, reading.signal).then(
      answer => {
        if (generation !== this.generation || this.disposed) return;
        this.reading = undefined;
        this.items = answer.items ?? [];
        this.rules = answer.rules ?? [];
        for (const [programmeId, { id: ruleId }] of this.pendingRules) {
          if (this.items.some(item => item.programmeId === programmeId && item.ruleId === ruleId) ||
              !this.rules.some(rule => rule.id === ruleId)) this.pendingRules.delete(programmeId);
        }
        this.armEdge();
        this.emit();
      },
      error => {
        if (generation !== this.generation || this.disposed) return;
        this.reading = undefined;
        // A failed read keeps what is shown; the next window move, change or open reads again.
        if (!reading.signal.aborted) console.warn('Vela could not read Live TV recordings', error);
      },
    );
  }

  /** Record one airing, or (series) every airing of its series. Resolves false when the server refused. */
  record(programmeId: string, series = false): Promise<boolean> {
    const recordSeries = series && this.offer.series;
    return this.change(programmeId, recordSeries ? 'record-series' : 'record', async key => {
      const answer = await this.api.record(programmeId, recordSeries, key);
      const { recording } = answer;
      if (recording) this.items = [...this.items.filter(item => item.id !== recording.id), recording];
      if (answer.kind === 'rule') {
        const { rule, outcome } = answer;
        if (!this.rules.some(existing => existing.id === rule.id)) this.rules = [...this.rules, rule];
        if (!recording) this.pendingRules.set(programmeId, { id: rule.id, outcome });
      }
    });
  }

  /** Cancel a scheduled airing, or stop one being recorded (what was recorded is kept). */
  cancel(programmeId: string): Promise<boolean> {
    const recording = this.recording(programmeId);
    if (!recording) return Promise.resolve(false);
    return this.change(programmeId, `cancel:${recording.id}`, async key => {
      await this.api.cancel(recording.id, key);
      this.items = recording.status === 'recording'
        ? this.items.map((item): V.LiveRecording => item.id === recording.id ? { ...item, status: 'partial' } : item)
        : this.items.filter(item => item.id !== recording.id);
    });
  }

  /** Remove the series rule behind a programme's recording, and its future airings. */
  cancelSeries(programmeId: string): Promise<boolean> {
    const ruleId = this.ruleFor(programmeId);
    if (!ruleId) return Promise.resolve(false);
    return this.change(programmeId, `cancel-rule:${ruleId}`, async key => {
      await this.api.cancelRule(ruleId, key);
      for (const [id, pendingRule] of this.pendingRules) if (pendingRule.id === ruleId) this.pendingRules.delete(id);
      const now = this.timing.now();
      this.rules = this.rules.filter(rule => rule.id !== ruleId);
      this.items = this.items.filter(item => item.ruleId !== ruleId || Date.parse(item.start) <= now);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.markListeners.clear();
    this.listeners.clear();
  }

  private async change(programmeId: string, action: string, work: (key: string) => Promise<void>): Promise<boolean> {
    if (this.disposed || this.busy.has(programmeId)) return false;
    const identity = JSON.stringify([programmeId, action]);
    const key = this.retries.get(identity) ?? randomId();
    this.busy.add(programmeId);
    this.failed = '';
    this.emit();
    try {
      await work(key);
      this.retries.delete(identity);
      this.armEdge();
      this.refresh();
      return true;
    } catch (error) {
      // A transport failure may have lost a successful reply. The same action reuses its key.
      if (!(error instanceof VelaError) || error.detail.retry?.allowed === true || error.status >= 500) {
        this.retries.set(identity, key);
      } else {
        this.retries.delete(identity);
      }
      console.warn('Vela could not change a Live TV recording', error);
      this.failed = programmeId;
      return false;
    } finally {
      this.busy.delete(programmeId);
      this.emit();
    }
  }

  /** One timer to the next start or end among the loaded recordings, where the server changes a status. */
  private armEdge(): void {
    this.timing.clear(this.edgeTimer);
    this.edgeTimer = undefined;
    if (!this.active) return;
    const now = this.timing.now();
    let next = Infinity;
    for (const item of this.items) {
      if (!ACTIVE.has(item.status)) continue;
      for (const edge of [Date.parse(item.start), Date.parse(item.end)]) if (edge > now && edge < next) next = edge;
    }
    if (!Number.isFinite(next)) return;
    this.edgeTimer = this.timing.set(() => { this.edgeTimer = undefined; this.refresh(); }, next - now + EDGE_SLACK);
  }

  private stop(): void {
    ++this.generation;
    this.reading?.abort();
    this.reading = undefined;
    this.timing.clear(this.edgeTimer);
    this.edgeTimer = undefined;
  }

  private emit(): void {
    const byProgramme = new Map<string, V.LiveRecording>();
    for (const item of this.items) {
      const held = byProgramme.get(item.programmeId);
      if (!held || (!ACTIVE.has(held.status) && ACTIVE.has(item.status))) byProgramme.set(item.programmeId, item);
    }
    const previous = this.current;
    const recordingsChanged = !sameMap(previous.byProgramme, byProgramme, sameRecording);
    if (recordingsChanged) {
      const marks = new Map<string, RecordingMark>();
      for (const [id, item] of byProgramme) {
        const mark = recordingMark(item);
        if (mark) marks.set(id, mark);
      }
      if (!sameMap(this.marks, marks, Object.is)) {
        this.marks = marks;
        for (const listener of this.markListeners) listener();
      }
    }
    const rulesChanged = previous.rules.length !== this.rules.length || this.rules.some((rule, index) => {
      const old = previous.rules[index];
      return rule.id !== old?.id || rule.name !== old.name || rule.channelId !== old.channelId || rule.programmeId !== old.programmeId;
    });
    const pendingChanged = !sameMap(previous.pendingRules, this.pendingRules, Object.is);
    const busyChanged = previous.busy.size !== this.busy.size || [...this.busy].some(id => !previous.busy.has(id));
    if (!recordingsChanged && !rulesChanged && !pendingChanged && !busyChanged && previous.failed === this.failed) return;
    this.current = {
      byProgramme: recordingsChanged ? byProgramme : previous.byProgramme,
      rules: rulesChanged ? this.rules : previous.rules,
      pendingRules: pendingChanged ? new Map(this.pendingRules) : previous.pendingRules,
      busy: busyChanged ? new Set(this.busy) : previous.busy,
      failed: this.failed,
    };
    for (const listener of this.listeners) listener();
  }
}

function sameMap<T>(previous: ReadonlyMap<string, T>, next: ReadonlyMap<string, T>, equal: (a: T, b: T) => boolean): boolean {
  if (previous.size !== next.size) return false;
  for (const [id, item] of next) {
    const old = previous.get(id);
    if (old === undefined || !equal(old, item)) return false;
  }
  return true;
}

function sameRecording(a: V.LiveRecording, b: V.LiveRecording): boolean {
  return a.id === b.id && a.channelId === b.channelId && a.name === b.name &&
    a.start === b.start && a.end === b.end && a.status === b.status && a.ruleId === b.ruleId;
}
