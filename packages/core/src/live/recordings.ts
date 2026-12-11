// Live TV recording from the guide (features.liveRecording): this viewer's recordings over the
// guide's visible window, and Record, Record series, Cancel and Cancel series. One read per window
// (snapped to three-hour blocks, so scrolling inside a block asks nothing), again after every change,
// when the guide opens and when a loaded recording starts or ends.
import type * as V from '../wire';
import { msg } from '../i18n';

/** What a recording client needs from the server; the store wraps the adapter's operations in it. */
export interface RecordingsApi {
  list(query: V.LiveRecordingsQuery, signal?: AbortSignal): Promise<V.LiveRecordingsResponse>;
  record(programmeId: string, series: boolean): Promise<V.LiveRecordResult>;
  cancel(recordingId: string): Promise<void>;
  cancelRule(ruleId: string): Promise<void>;
}

/** What the server offers this viewer: present only when features.liveRecording is available. */
export interface RecordingOffer { series: boolean }

/** How a guide cell marks a programme: a red dot while scheduled or recording, a muted one in conflict. */
export type RecordingMark = 'scheduled' | 'recording' | 'conflict' | '';

export type RecordingAction = 'record' | 'recordSeries' | 'cancel' | 'stop' | 'cancelSeries';

/** The programme facts the actions depend on (GuideProgramme has them). `episode` is non-empty for an
 * episode of a series: it carries the season and episode numbers or the episode title. */
export interface RecordableProgramme { id: string; ended: boolean; episode: string }

const ACTIVE: ReadonlySet<V.LiveRecordingStatus> = new Set(['scheduled', 'conflict', 'recording']);

/** A programme the guide can name to the server: archive ranges have no programme id. */
export function recordable(programme: Pick<RecordableProgramme, 'id'>): boolean {
  return !!programme.id && !programme.id.startsWith('archive-range:');
}

/** Which recording actions a programme offers, in display order. */
export function recordingActions(programme: RecordableProgramme | undefined, recording: V.LiveRecording | undefined,
  offer: RecordingOffer | undefined): RecordingAction[] {
  if (!offer || !programme || programme.ended || !recordable(programme)) return [];
  if (recording && ACTIVE.has(recording.status)) {
    const actions: RecordingAction[] = [recording.status === 'recording' ? 'stop' : 'cancel'];
    if (recording.ruleId) actions.push('cancelSeries');
    return actions;
  }
  return offer.series && programme.episode ? ['record', 'recordSeries'] : ['record'];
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
/** A new series rule's airings appear once the server's planner has expanded it. */
const RULE_PLAN_WAIT = 5000;

/** The window one read covers: whole three-hour blocks around what is shown, at most a week. */
export function recordingsWindow(from: number, until: number): { from: number; until: number } {
  const start = Math.floor(from / BLOCK) * BLOCK;
  const end = Math.max(start + BLOCK, Math.ceil(until / BLOCK) * BLOCK);
  return { from: start, until: Math.min(end, start + MAX_WINDOW) };
}

const EMPTY: RecordingsView = { byProgramme: new Map(), rules: [], busy: new Set(), failed: '' };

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
  private planTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly api: RecordingsApi, readonly offer: RecordingOffer, timing?: Timing) {
    this.timing = timing ?? REAL_TIME;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  view = (): RecordingsView => this.current;

  /** The recording for a programme, if this viewer has one. */
  recording(programmeId: string): V.LiveRecording | undefined {
    return this.current.byProgramme.get(programmeId);
  }

  mark(programmeId: string): RecordingMark {
    return recordingMark(this.recording(programmeId));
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
    return this.change(programmeId, async () => {
      const answer = await this.api.record(programmeId, series && this.offer.series);
      if (answer.recording) this.items = [...this.items.filter(item => item.id !== answer.recording!.id), answer.recording];
      if (answer.rule && !this.rules.some(rule => rule.id === answer.rule!.id)) this.rules = [...this.rules, answer.rule];
      if (answer.rule) this.awaitPlan();
    });
  }

  /** Cancel a scheduled airing, or stop one being recorded (what was recorded is kept). */
  cancel(programmeId: string): Promise<boolean> {
    const recording = this.recording(programmeId);
    if (!recording) return Promise.resolve(false);
    return this.change(programmeId, async () => {
      await this.api.cancel(recording.id);
      this.items = recording.status === 'recording'
        ? this.items.map((item): V.LiveRecording => item.id === recording.id ? { ...item, status: 'partial' } : item)
        : this.items.filter(item => item.id !== recording.id);
    });
  }

  /** Remove the series rule behind a programme's recording, and its future airings. */
  cancelSeries(programmeId: string): Promise<boolean> {
    const ruleId = this.recording(programmeId)?.ruleId;
    if (!ruleId) return Promise.resolve(false);
    return this.change(programmeId, async () => {
      await this.api.cancelRule(ruleId);
      const now = this.timing.now();
      this.rules = this.rules.filter(rule => rule.id !== ruleId);
      this.items = this.items.filter(item => item.ruleId !== ruleId || Date.parse(item.start) <= now);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.timing.clear(this.planTimer);
    this.listeners.clear();
  }

  private async change(programmeId: string, work: () => Promise<void>): Promise<boolean> {
    if (this.disposed || this.busy.has(programmeId)) return false;
    this.busy.add(programmeId);
    this.failed = '';
    this.emit();
    try {
      await work();
      return true;
    } catch (error) {
      console.warn('Vela could not change a Live TV recording', error);
      this.failed = programmeId;
      return false;
    } finally {
      this.busy.delete(programmeId);
      // The answer is shown at once; the read confirms it (and brings a rule's airings).
      this.emit();
      this.refresh();
    }
  }

  private awaitPlan(): void {
    this.timing.clear(this.planTimer);
    this.planTimer = this.timing.set(() => { this.planTimer = undefined; this.refresh(); }, RULE_PLAN_WAIT);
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
    this.current = { byProgramme, rules: this.rules, busy: new Set(this.busy), failed: this.failed };
    for (const listener of this.listeners) listener();
  }
}
