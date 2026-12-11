// Live TV recording from the guide (features.liveRecording): GET/POST /live/recordings and the two
// deletes, over an in-memory schedule per viewer. Statuses follow the clock: scheduled before the
// airing, recording during it, completed after. VELA_MOCK_LIVE_RECORDING: `absent` (an older Ether),
// `off` (no DVR folder), `not_allowed`, `no_series`; otherwise available with series. VELA_MOCK_OLD=1
// is also an Ether without it.
import type { Feature, LiveRecording, LiveRecordingRule, LiveRecordingsResponse, LiveRecordResult, Programme, ProtocolError } from '@vela/protocol/types';

type Fail = (cls: ProtocolError['class'], code: string, message: string) => never;

const DAY = 86400000;
const MAX_WINDOW = 7 * DAY;

export function liveRecordingFeature(): (Feature & { series: boolean }) | undefined {
  const mode = process.env.VELA_MOCK_LIVE_RECORDING ?? '';
  if (mode === 'absent' || process.env.VELA_MOCK_OLD === '1') return undefined;
  if (mode === 'off') return { available: false, reason: 'dvr_off', series: false };
  if (mode === 'not_allowed') return { available: false, reason: 'not_allowed', series: false };
  return { available: true, series: mode !== 'no_series' };
}

interface Job { recording: LiveRecording; stopped?: boolean }
interface Schedule { jobs: Map<string, Job>; rules: Map<string, LiveRecordingRule> }
const schedules = new Map<string, Schedule>();
let serial = 0;

function schedule(viewerId: string): Schedule {
  let value = schedules.get(viewerId);
  if (!value) schedules.set(viewerId, value = { jobs: new Map(), rules: new Map() });
  return value;
}

/** The status the clock gives a job; a stopped one keeps what was recorded. */
function current(job: Job, now: number): LiveRecording {
  const start = Date.parse(job.recording.start), end = Date.parse(job.recording.end);
  const status = job.stopped ? 'partial' : now >= end ? 'completed' : now >= start ? 'recording' : 'scheduled';
  return { ...job.recording, status };
}

function jobFor(programme: Programme, ruleId?: string): Job {
  return { recording: { id: `rec-${++serial}`, programmeId: programme.id, channelId: programme.channelId, name: programme.name,
    start: programme.start, end: programme.end, status: 'scheduled', ...(ruleId ? { ruleId } : {}) } };
}

/**
 * Answers a recording route, or undefined for any other path. `programme` finds a guide programme by
 * id; `airings` lists a channel's programmes in a window (a series rule plans the coming week).
 */
export function liveRecordingRoute(method: string, path: string, url: URL, body: any, viewerId: string, fail: Fail,
  programme: (id: string) => Programme | undefined, airings: (channelId: string, from: number, until: number) => Programme[],
  now = Date.now()): LiveRecordingsResponse | LiveRecordResult | { accepted: true } | undefined {
  const recordingMatch = /^\/live\/recordings\/([^/]+)$/.exec(path);
  const ruleMatch = /^\/live\/recording-rules\/([^/]+)$/.exec(path);
  if (path !== '/live/recordings' && !recordingMatch && !ruleMatch) return undefined;
  const feature = liveRecordingFeature();
  if (!feature?.available) fail('policy', 'feature_unavailable', 'Live TV recording is unavailable');
  const mine = schedule(viewerId);

  if (method === 'GET' && path === '/live/recordings') {
    const from = Date.parse(url.searchParams.get('from') ?? ''), until = Date.parse(url.searchParams.get('until') ?? '');
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > MAX_WINDOW) fail('request', 'invalid_window', 'Window must be positive and at most 7 days');
    const items = [...mine.jobs.values()].filter(job => Date.parse(job.recording.start) < until && Date.parse(job.recording.end) > from)
      .map(job => current(job, now)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    return { items, rules: [...mine.rules.values()] };
  }

  if (method === 'POST' && path === '/live/recordings') {
    if (typeof body?.programmeId !== 'string' || !body.programmeId || (body.series !== undefined && typeof body.series !== 'boolean')) fail('request', 'invalid_request', 'programmeId required');
    const found = programme(body.programmeId);
    if (!found) fail('not-found', 'not_found', 'Programme not found');
    if (Date.parse(found.end) <= now) fail('request', 'programme_ended', 'The programme has ended');
    if (body.series) {
      if (!feature.series) fail('policy', 'feature_unavailable', 'Series recording is unavailable');
      let rule = [...mine.rules.values()].find(r => r.name === found.name && r.channelId === found.channelId);
      if (!rule) {
        rule = { id: `rule-${++serial}`, name: found.name, channelId: found.channelId, programmeId: found.id };
        mine.rules.set(rule.id, rule);
      }
      // The mock plans the rule at once: every airing of the same name on the channel in the coming week.
      const planned = new Set([...mine.jobs.values()].map(job => job.recording.programmeId));
      for (const airing of airings(found.channelId, now, now + MAX_WINDOW)) {
        if (airing.name === found.name && Date.parse(airing.end) > now && !planned.has(airing.id)) {
          const job = jobFor(airing, rule.id);
          mine.jobs.set(job.recording.id, job);
        }
      }
      return { rule };
    }
    const existing = [...mine.jobs.values()].find(job => job.recording.programmeId === found.id && !job.stopped);
    const job = existing ?? jobFor(found);
    mine.jobs.set(job.recording.id, job);
    return { recording: current(job, now) };
  }

  if (method === 'DELETE' && recordingMatch) {
    const id = decodeURIComponent(recordingMatch[1]!);
    const job = mine.jobs.get(id);
    if (!job) fail('not-found', 'not_found', 'Recording not found');
    const status = current(job, now).status;
    if (status === 'recording') job.stopped = true;
    else if (status === 'scheduled' || status === 'conflict') mine.jobs.delete(id);
    return { accepted: true };
  }

  if (method === 'DELETE' && ruleMatch) {
    const id = decodeURIComponent(ruleMatch[1]!);
    if (!mine.rules.delete(id)) fail('not-found', 'not_found', 'Rule not found');
    for (const [jobId, job] of mine.jobs) if (job.recording.ruleId === id && Date.parse(job.recording.start) > now) mine.jobs.delete(jobId);
    return { accepted: true };
  }
  fail('request', 'method_not_allowed', 'Unsupported method');
}
