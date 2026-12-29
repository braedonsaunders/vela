import type * as V from '@vela/protocol/types';

const MINUTE = 60_000;
const defaults: V.ReminderPreferences = { leadMinutes: 5, mode: 'ask' };
const programmeLimit = 200;
type Fail = (cls: V.ProtocolError['class'], code: string, message: string) => never;
type Viewer = { id: string; deviceId: string };
type Mark = { wire: V.ReminderMark; revision: number; deviceId: string; name: string; channel: V.Channel; visible: () => boolean; uncertain?: boolean };
type ViewerState = { revision: number; preferences: V.ReminderPreferences; marks: Map<string, Mark>; listeners: Set<Listener>; timer?: ReturnType<typeof setTimeout> };
type Listener = { viewer: Viewer; send: (snapshot: V.ReminderEvent) => void; close: () => void };

const viewers = new Map<string, ViewerState>();
let nowOverride: number | undefined;
let full: false | true | 'recording' = false;
let hidden = new Set<string>();
const now = () => nowOverride ?? Date.now();
const stamp = (ms: number) => new Date(ms).toISOString();
const expires = (mark: Mark) => Math.min(Date.parse(mark.wire.endsAt), Date.parse(mark.wire.startsAt) + MINUTE);
const due = (mark: Mark, lead: number) => Date.parse(mark.wire.startsAt) - lead * MINUTE;
const mode = (value: unknown): value is V.ReminderMode => value === 'ask' || value === 'switch';
const lead = (value: unknown): value is V.ReminderLeadMinutes => value === 1 || value === 2 || value === 5 || value === 10;

export function liveReminderFeature(): V.Feature | undefined {
  return process.env.VELA_MOCK_LIVE_REMINDERS === '1' && process.env.VELA_MOCK_OLD !== '1' ? { available: true } : undefined;
}

function viewer(id: string): ViewerState {
  let state = viewers.get(id);
  if (!state) {
    state = { revision: 0, preferences: defaults, marks: new Map(), listeners: new Set() };
    viewers.set(id, state);
  }
  return state;
}

function purge(state: ViewerState, at: number) {
  for (const [key, mark] of state.marks) {
    if (expires(mark) <= at) { state.marks.delete(key); state.revision++; }
  }
}

function snapshot(state: ViewerState, deviceId: string, at: number): V.ReminderEvent {
  const items: V.ReminderNotice[] = [];
  for (const mark of state.marks.values()) {
    const { id, programmeId, channelId, startsAt } = mark.wire;
    if (hidden.has(programmeId) || !mark.visible() || at < due(mark, state.preferences.leadMinutes) || at >= expires(mark)) continue;
    const channelLogo = mark.channel.artwork.find(art => art.kind === 'logo')?.sizes[0]?.url;
    items.push({ id, revision: mark.revision, programmeId, channelId, channelName: mark.channel.name, channelNumber: mark.channel.number,
      ...(channelLogo ? { channelLogo } : {}), title: mark.uncertain ? 'Your programme' : mark.name, startsAt, expiresAt: stamp(expires(mark)),
      mode: !mark.uncertain && mark.wire.mode === 'switch' && mark.deviceId === deviceId ? 'switch' : 'ask',
      ...(mark.uncertain ? { uncertain: true } : {}) });
  }
  items.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  return { type: 'reminder', revision: state.revision, now: stamp(at), items };
}

function schedule(state: ViewerState) {
  clearTimeout(state.timer);
  if (!state.listeners.size || nowOverride !== undefined) return;
  const at = now();
  let next = Infinity;
  for (const mark of state.marks.values()) {
    const starts = due(mark, state.preferences.leadMinutes);
    const ends = expires(mark);
    if (starts > at) next = Math.min(next, starts);
    if (ends > at) next = Math.min(next, ends);
  }
  if (Number.isFinite(next)) state.timer = setTimeout(() => publish(state), Math.min(next - at, 2 ** 31 - 1));
}

function publish(state: ViewerState, at = now()) {
  purge(state, at);
  for (const listener of state.listeners) listener.send(snapshot(state, listener.viewer.deviceId, at));
  schedule(state);
}

export function followReminders(v: Viewer, send: Listener['send'], close: Listener['close']): () => void {
  const state = viewer(v.id);
  const listener: Listener = { viewer: v, send, close };
  state.listeners.add(listener);
  const at = now();
  purge(state, at);
  send(snapshot(state, v.deviceId, at));
  schedule(state);
  return () => { state.listeners.delete(listener); schedule(state); };
}

const list = (state: ViewerState, url: URL, at: number, fail: Fail): V.ReminderList => {
  const from = Date.parse(url.searchParams.get('from') ?? ''), until = Date.parse(url.searchParams.get('until') ?? '');
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until) fail('request', 'invalid_window', 'A valid guide window is required.');
  const programmeIds = [...state.marks.values()].flatMap(({ wire, visible }) => visible() && !hidden.has(wire.programmeId) &&
    Date.parse(wire.startsAt) < until && Date.parse(wire.endsAt) > from ? [wire.programmeId] : []);
  return { revision: state.revision, now: stamp(at), preferences: state.preferences, programmeIds };
};

export function liveReminderRoute(method: string, path: string, url: URL, body: Record<string, unknown>, v: Viewer,
  programme: (id: string) => V.Programme | undefined, channel: (id: string) => V.Channel | undefined, fail: Fail): Response | undefined {
  const match = /^\/live\/reminders\/([^/]+)(\/answer)?$/.exec(path);
  if (path !== '/live/reminders' && !match) return;
  if (!liveReminderFeature()?.available) fail('policy', 'feature_unavailable', 'Live TV reminders are unavailable.');
  const state = viewer(v.id);
  const at = now();
  purge(state, at);
  const answer = (value: unknown) => Response.json(value, { headers: { 'Cache-Control': 'private, no-store' } });
  if (method === 'GET' && !match) return answer(list(state, url, at, fail));
  if (method === 'PATCH' && !match) {
    const { leadMinutes = state.preferences.leadMinutes, mode: nextMode = state.preferences.mode } = body;
    if (!lead(leadMinutes) || !mode(nextMode)) fail('request', 'invalid_request', 'The reminder preference is invalid.');
    state.preferences = { leadMinutes, mode: nextMode };
    state.revision++;
    publish(state, at);
    return answer({ revision: state.revision, preferences: state.preferences } satisfies V.ReminderPreferenceResult);
  }
  const id = match && decodeURIComponent(match[1]!);
  if (method === 'POST' && id && match?.[2]) {
    const action = body.answer;
    if (action !== 'watch' && action !== 'dismiss' || typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision))
      fail('request', 'invalid_request', 'Watch or dismiss and an item revision are required.');
    const current = snapshot(state, v.deviceId, at);
    const item = current.items.find(item => item.id === id && item.revision === body.revision && channel(item.channelId));
    if (!item) {
      const { type: _, ...detail } = current;
      return Response.json({ error: { class: 'conflict', code: 'reminder_stale', message: 'The reminder has changed.', retry: { allowed: false } }, detail },
        { status: 409, headers: { 'Cache-Control': 'no-store' } });
    }
    state.marks.delete(item.programmeId);
    state.revision++;
    publish(state, at);
    return answer({ revision: state.revision, id, answer: action, channelId: item.channelId } satisfies V.ReminderAnswerResult);
  }
  if (method === 'DELETE' && id && !match?.[2]) {
    state.marks.delete(id);
    state.revision++;
    publish(state, at);
    return answer({ revision: state.revision, programmeId: id } satisfies V.ReminderRemoved);
  }
  if (method === 'PUT' && id && !match?.[2]) {
    const entry = programme(id);
    const station = entry && channel(entry.channelId);
    if (!entry || !station || hidden.has(id) || !entry.name.trim()) fail('not-found', 'reminder_unavailable', 'This programme cannot be marked.');
    if (Date.parse(entry.start) <= at) fail('conflict', 'reminder_started', 'This programme has already started.');
    const previous = state.marks.get(id);
    if (!previous && state.marks.size >= programmeLimit) fail('conflict', 'reminder_limit', 'The viewer has 200 reminders.');
    const nextMode = body.mode ?? state.preferences.mode;
    if (!mode(nextMode)) fail('request', 'invalid_request', 'The reminder mode is invalid.');
    const mark: V.ReminderMark = { id: previous?.wire.id ?? crypto.randomUUID(), programmeId: id,
      channelId: entry.channelId, startsAt: entry.start, endsAt: entry.end, mode: nextMode };
    state.marks.set(id, { wire: mark, revision: ++state.revision, deviceId: v.deviceId, name: entry.name, channel: station, visible: () => !!channel(entry.channelId) });
    publish(state, at);
    return answer({ revision: state.revision, mark } satisfies V.ReminderMarked);
  }
  fail('request', 'method_not_allowed', 'Unsupported method.');
}

export function reminderFull() { return full; }

/** Controlled clock and failure cases for the lab and release tests. No client route reads this. */
export function reminderAdmin(change: Record<string, unknown>) {
  if (change.now === null) nowOverride = undefined;
  else if (typeof change.now === 'string' && Number.isFinite(Date.parse(change.now))) nowOverride = Date.parse(change.now);
  if (change.full === true || change.full === false || change.full === 'recording') full = change.full;
  if (Array.isArray(change.hidden)) {
    hidden = new Set(change.hidden.filter(id => typeof id === 'string'));
    for (const state of viewers.values()) state.revision++;
  }
  const occurrence = change.occurrence;
  for (const state of viewers.values()) {
    if (occurrence && typeof occurrence === 'object' && 'programmeId' in occurrence && typeof occurrence.programmeId === 'string') {
      const mark = state.marks.get(occurrence.programmeId);
      if (mark && 'status' in occurrence) {
        if (occurrence.status === 'cancelled') {
          state.marks.delete(occurrence.programmeId);
          state.revision++;
        } else if (occurrence.status === 'uncertain') {
          mark.uncertain = true;
          mark.revision = ++state.revision;
        } else if (occurrence.status === 'moved' && 'startsAt' in occurrence && 'endsAt' in occurrence &&
            typeof occurrence.startsAt === 'string' && typeof occurrence.endsAt === 'string') {
          const starts = Date.parse(occurrence.startsAt), ends = Date.parse(occurrence.endsAt);
          if (Number.isFinite(starts) && Number.isFinite(ends) && starts < ends) {
            mark.wire = { ...mark.wire, startsAt: stamp(starts), endsAt: stamp(ends) };
            mark.uncertain = false;
            mark.revision = ++state.revision;
          }
        }
      }
    }
    if (change.drop === true) for (const listener of [...state.listeners]) listener.close();
    publish(state);
  }
  return { now: stamp(now()), full };
}
