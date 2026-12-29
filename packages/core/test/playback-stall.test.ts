import { expect, test } from 'bun:test';
import { DiagnosticRing } from '../src/diagnostics';
import { engineCommandAnswered, engineCommandSent, eventsBack, eventsLost, heardEngine, heardServer, parkedBeforeGap, PATIENCE_SECONDS, QUIET_SECONDS, retryStalledSource, stallDeadline, stallVerdict, stallWatch, tailDeadline, type StallSample } from '../src/store/stall';
import { Playback, initialPlayback } from '../src/store/playback';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { PlaybackPlan, PlaybackRequest, PlayerObservation, SessionCommand } from '../src/wire';
import { VelaError } from '../src/adapter/errors';
import { STREAMING_LIMITS } from '../src/streaming';

const S = 1000;
const uhd = { width: 3840, height: 2160 };
const hdLimit = STREAMING_LIMITS['1080p'];
/** Feed samples one second apart from `from`, returning the watch and the clock after the last. */
function feed(samples: StallSample[], watch = stallWatch(0), from = 0) {
  let now = from;
  for (const sample of samples) { now += S; watch = heardEngine(watch, sample, now); }
  return { watch, now };
}
const loading = (ahead: number, extra: Partial<StallSample> = {}): StallSample =>
  ({ state: 'buffering', position: 2468, bufferAheadSeconds: ahead, playable: [{ start: 2468, end: 2468 + ahead }], ...extra });

for (const change of ['seek', 'source'] as const) {
  test(`the first confirmed buffer after a missing ${change} sample renews the wait once`, () => {
    const before = heardEngine(stallWatch(0), {
      state: 'playing', sourceGeneration: 1, seekGeneration: 1, position: 120,
      bufferAheadSeconds: 20, playable: [{ start: 120, end: 140 }],
    }, 0);
    const sample = (ahead: number | null): StallSample => ({
      state: 'buffering', position: 40, sourceGeneration: change === 'source' ? 2 : 1,
      seekGeneration: change === 'seek' ? 2 : 1, bufferAheadSeconds: ahead,
      playable: ahead !== null && ahead > 0 ? [{ start: 40, end: 40 + ahead }] : [],
    });
    const landed = heardEngine(before, sample(null), S);
    const due = S + QUIET_SECONDS[0] * S;
    expect(stallDeadline(landed)).toBe(due);
    const missing = heardEngine(landed, sample(null), 3 * S);
    expect(stallDeadline(missing)).toBe(due);
    expect(stallDeadline(heardEngine(missing, sample(0), 5.5 * S))).toBe(due);
    const loaded = heardEngine(missing, sample(1), 5.5 * S);
    expect(stallDeadline(loaded)).toBe(due + 4.5 * S);
    const gap = heardEngine(loaded, sample(null), 7 * S);
    expect(stallDeadline(heardEngine(gap, sample(1), 9 * S))).toBe(due + 4.5 * S);
    expect(stallDeadline(heardEngine(missing, { ...sample(1), playable: [{ start: 45, end: 46 }] }, 6 * S))).toBe(due);
  });
}

test('the first confirmed startup buffer renews the wait once', () => {
  const missing = heardEngine(stallWatch(0), loading(0, { bufferAheadSeconds: null, playable: [] }), 0);
  expect(stallDeadline(missing)).toBe(10 * S);
  const loaded = heardEngine(missing, loading(0.5), 6 * S);
  expect(stallDeadline(loaded)).toBe(16 * S);
  expect(stallDeadline(heardEngine(loaded, loading(0.5), 9 * S))).toBe(16 * S);
});

test('repeated engine switches cannot renew the wait with a static buffer', () => {
  const sample = (sourceGeneration: number, ahead: number | null) =>
    loading(ahead ?? 0, { sourceGeneration, seekGeneration: 0, bufferAheadSeconds: ahead,
      ...(ahead === null ? { playable: [] } : {}) });
  let watch = heardEngine(stallWatch(0), sample(1, null), S);
  const deadlines = [stallDeadline(watch)];
  for (const sourceGeneration of [2, 3, 4]) {
    const at = (sourceGeneration - 2) * 6 * S + 2 * S;
    watch = engineCommandAnswered(engineCommandSent(watch), { sourceGeneration, seekGeneration: 0 });
    watch = heardEngine(watch, sample(sourceGeneration, null), at);
    watch = heardEngine(watch, sample(sourceGeneration, 0.2), at + 5 * S);
    deadlines.push(stallDeadline(watch));
  }
  expect(deadlines).toEqual([11 * S, 11 * S, 11 * S, 11 * S]);
  expect(stallDeadline(heardEngine(watch, sample(4, 1), 20 * S))).toBe(30 * S);
});

test('a frozen title tail is due for completion before recovery, even if it is still buffering', () => {
  const { watch, now } = feed([
    { state: 'playing', position: 97 },
    { state: 'playing', position: 98 },
    { state: 'playing', position: 99.56 },
  ]);
  const due = now + 3 * S;
  expect(tailDeadline(watch, 100)).toBe(due);
  expect(tailDeadline(heardEngine(watch, { state: 'buffering', position: 99.56, loadProgress: 10 }, now + S), 100)).toBe(due);
  expect(due).toBeLessThan(stallDeadline(watch)!);
  expect(tailDeadline(heardEngine(watch, { state: 'playing', position: 99.9 }, now + S), 100)).toBe(due + S);
  expect(tailDeadline(heardEngine(watch, { state: 'playing', position: 99.57 }, now + S), 100)).toBe(due + S);
});

test('a tail pause, unfinished seek, startup buffer or unknown duration cannot complete playback', () => {
  const { watch, now } = feed([{ state: 'playing', position: 99 }]);
  for (const sample of [
    { state: 'paused', position: 99 },
    { state: 'buffering', position: 99, seekTarget: 99 },
    { state: 'buffering', position: 99, sourceGeneration: 2 },
    { state: 'playing', position: 97 },
  ]) {
    expect(tailDeadline(heardEngine(watch, sample, now + S), 100)).toBeNull();
  }
  expect(tailDeadline(feed([{ state: 'buffering', position: 99 }]).watch, 100)).toBeNull();
  expect(tailDeadline(watch, undefined)).toBeNull();
  expect(tailDeadline(watch, Infinity)).toBeNull();
});

test('only active playback with a presented frame can end immediately on a clock overrun', () => {
  const atBoundary = feed([{ state: 'playing', position: 101 }]);
  expect(tailDeadline(atBoundary.watch, 100)).toBe(atBoundary.now + 3 * S);
  for (const sample of [
    { state: 'playing', position: 101.01 },
    { state: 'buffering', position: 101.01, videoPresented: true },
  ]) {
    const { watch } = feed([sample]);
    expect(tailDeadline(watch, 100)).toBe(0);
    expect(tailDeadline(watch, undefined)).toBeNull();
  }
  for (const state of ['paused', 'loading', 'buffering', 'playing']) {
    expect(tailDeadline(feed([{ state, position: 101.01, videoPresented: false }]).watch, 100)).toBeNull();
  }
  expect(tailDeadline(feed([{ state: 'paused', position: 101.01, videoPresented: true }]).watch, 100)).toBeNull();
  expect(tailDeadline(feed([{ state: 'buffering', position: 101.01 }]).watch, 100)).toBeNull();
});

test('a pending seek cannot complete playback using its projected position', () => {
  const seeking = feed([{ state: 'buffering', position: 101.2, seekTarget: 101.2, seekGeneration: 1 }]);
  expect(tailDeadline(seeking.watch, 100)).toBeNull();
  const settled = heardEngine(seeking.watch, { state: 'playing', position: 99.9, seekGeneration: 2 }, seeking.now + S);
  expect(tailDeadline(settled, 100)).toBe(seeking.now + 4 * S);
  const noClock = heardEngine(seeking.watch, { state: 'buffering', seekGeneration: 2 }, seeking.now + S);
  expect(tailDeadline(noClock, 100)).toBeNull();
});

test('a session that shows nothing at all is stalled after the attempt\'s quiet budget, longer each restart', () => {
  expect(QUIET_SECONDS).toEqual([10, 20, 40]);
  for (const [attempt, seconds] of QUIET_SECONDS.entries()) {
    const watch = heardEngine(stallWatch(0, attempt), { state: 'loading', position: 0 }, 0);
    // The same report again and again is not progress.
    const { watch: quiet } = feed(Array(5).fill({ state: 'loading', position: 0, bufferAheadSeconds: 0 }), watch);
    expect(stallDeadline(quiet)).toBe(seconds * S);
  }
  // Two restarts, then the viewer is told.
  expect(stallVerdict({ attempt: 0 })).toBe('restart');
  expect(stallVerdict({ attempt: 1 })).toBe('restart');
  expect(stallVerdict({ attempt: 2 })).toBe('give-up');
});

test('the adaptive startup window belongs to a new source and ends on its first picture', () => {
  const original = heardEngine(stallWatch(0), { state: 'playing', sourceGeneration: 1, videoPresented: true }, 0);
  const opening = { state: 'buffering', sourceGeneration: 2, seekGeneration: 0, videoPresented: false, audioPresented: true };
  const switched = heardEngine(original, opening, 5 * S);
  expect(stallDeadline(switched, false, true)).toBe(35 * S);
  expect(stallDeadline(switched)).toBe(15 * S);

  const seek = heardEngine(switched, { ...opening, seekGeneration: 1, seekTarget: 30 }, 8 * S);
  expect(stallDeadline(seek, false, true)).toBe(35 * S);

  const playing = heardEngine(switched, { ...opening, state: 'playing', videoPresented: true }, 18 * S);
  const frozen = heardEngine(playing, opening, 19 * S);
  expect(stallDeadline(frozen, false, true)).toBe(29 * S);

  const recovered = engineCommandAnswered(switched, { sourceGeneration: 3, seekGeneration: 0 });
  const reopened = heardEngine(recovered, { ...opening, sourceGeneration: 3 }, 12 * S);
  expect(stallDeadline(reopened, false, true)).toBe(35 * S);
});

test('a slow start keeps waiting while its buffer grows, bytes arrive or the decoder moves through preparation', () => {
  // A seek on an overloaded device: half a second of media a second for 45 s, then it plays.
  const samples = Array.from({ length: 45 }, (_, i) => loading(i * 0.5));
  const { watch, now } = feed(samples);
  expect(stallDeadline(watch)).toBe(now + 10 * S);
  // Bytes arriving (a new throughput measure) with nothing buffered yet, and a preparation stage, count too.
  const bytes = feed([{ state: 'loading', position: 0, throughputBps: 1e5 }, { state: 'loading', position: 0, throughputBps: 2e5 }]);
  expect(stallDeadline(bytes.watch)).toBe(bytes.now + 10 * S);
  // Media3 buffers nothing it can count until it has parsed samples; its byte count still grows.
  const received = feed(Array.from({ length: 30 }, (_, i) => ({ state: 'loading', position: 0, bufferAheadSeconds: 0, loadProgress: i * 5000 })));
  expect(stallDeadline(received.watch)).toBe(received.now + 10 * S);
  // A counter that stops (or starts over at a new engine) says nothing more.
  const stopped = feed([{ state: 'loading', position: 0, loadProgress: 900 }, { state: 'loading', position: 0, loadProgress: 900 }, { state: 'loading', position: 0, loadProgress: 0 }]);
  expect(stallDeadline(stopped.watch)).toBe(1 * S + 10 * S);
  const preparing = feed([{ state: 'loading', position: 0, preparation: 'media-metadata' }, { state: 'loading', position: 0, preparation: 'initial-buffer' }]);
  expect(stallDeadline(preparing.watch)).toBe(preparing.now + 10 * S);
  // Growth too slow to show between two snapshots still counts over several.
  let slow = heardEngine(stallWatch(0), loading(0), 0);
  for (let t = 250; t <= 30_000; t += 250) slow = heardEngine(slow, loading(t / 1000 * 0.02), t);
  expect(stallDeadline(slow)).toBeGreaterThan(30_000);
  // A buffer that drains or a throughput figure that never changes is not progress.
  const stale = feed([loading(4, { throughputBps: 1e5 }), loading(3, { throughputBps: 1e5 }), loading(3, { throughputBps: 1e5 })]);
  expect(stallDeadline(stale.watch)).toBe(1 * S + 10 * S);
});

test('an engine that says it is playing must move its position: a growing buffer behind a frozen picture is a stall', () => {
  const { watch } = feed([
    { state: 'playing', position: 100, bufferAheadSeconds: 5 },
    { state: 'playing', position: 100, bufferAheadSeconds: 6 },
    { state: 'playing', position: 100, bufferAheadSeconds: 7 },
  ]);
  expect(stallDeadline(watch)).toBe(1 * S + 10 * S);
});

test('fresh media arriving during startup counts until playback advances, even if Play already resolved', () => {
  const loading = { state: 'loading', position: 0, loadProgress: 0 };
  const playing = { ...loading, state: 'playing' };
  const { watch, now } = feed([
    loading,
    ...Array.from({ length: 20 }, (_, index) => ({ ...playing, loadProgress: index + 1 })),
  ]);
  expect(stallDeadline(watch)).toBe(now + 10 * S);
  expect(stallDeadline(heardEngine(watch, { ...playing, loadProgress: 20 }, now + S))).toBe(now + 10 * S);

  const advanced = heardEngine(watch, { ...playing, position: 1, loadProgress: 21 }, now + S);
  const frozen = heardEngine(advanced, { ...playing, position: 1, loadProgress: 22 }, now + 2 * S);
  expect(stallDeadline(frozen)).toBe(now + 11 * S);
});

test('however much trickles in, an attempt that never plays is stalled after the patience bound', () => {
  const samples = Array.from({ length: PATIENCE_SECONDS + 30 }, (_, i) => loading(i * 0.01 + 0.06 * i));
  const { watch } = feed(samples);
  // The first sample started the clocks at 1 s.
  expect(stallDeadline(watch)).toBe(1 * S + PATIENCE_SECONDS * S);
});

test('while the server says the media is still being prepared, only the patience bound applies', () => {
  let watch = heardEngine(stallWatch(0), { state: 'loading', position: 0 }, 0);
  const plan = { state: 'playing', revision: 3, selectedPathId: 'hls', paths: [{ id: 'hls', readiness: 'preparing' }], fallback: { state: 'idle' } };
  watch = heardServer(watch, plan, 30 * S);
  expect(stallDeadline(watch)).toBe(PATIENCE_SECONDS * S);
  // Ready: the quiet budget is back, counted from the server's last word.
  watch = heardServer(watch, { ...plan, revision: 4, paths: [{ id: 'hls', readiness: 'ready' }] }, 40 * S);
  expect(stallDeadline(watch)).toBe(50 * S);
  // The same revision again says nothing new.
  watch = heardServer(watch, { ...plan, revision: 4, paths: [{ id: 'hls', readiness: 'ready' }] }, 45 * S);
  expect(stallDeadline(watch)).toBe(50 * S);
});

test('paused or ended is never stalled, and the clocks start afresh when the viewer plays again', () => {
  let watch = heardEngine(stallWatch(0), { state: 'paused', position: 50 }, 5 * S);
  expect(stallDeadline(watch)).toBeNull();
  watch = heardEngine(watch, { state: 'paused', position: 50 }, 500 * S);
  watch = heardEngine(watch, { state: 'loading', position: 50 }, 600 * S);
  expect(stallDeadline(watch)).toBe(610 * S);
  expect(stallDeadline(heardEngine(watch, { state: 'ended', position: 50 }, 601 * S))).toBeNull();
});

test('a seek starts its own wait; only sustained playback forgives earlier restarts', () => {
  // Attempt 1 (one restart behind it), playing briefly: still attempt 1.
  let { watch, now } = feed([
    { state: 'loading', position: 300 },
    { state: 'playing', position: 300.5 },
    { state: 'playing', position: 301.5 },
    { state: 'playing', position: 302.5 },
  ], stallWatch(0, 1));
  expect(watch.attempt).toBe(1);
  // The viewer seeks: the new position's wait starts now, the same attempt.
  ({ watch, now } = feed([{ state: 'loading', position: 900, seekGeneration: 2 }], watch, now));
  expect(watch.attempt).toBe(1);
  expect(watch.moved).toBe(now);
  expect(stallDeadline(watch)).toBe(now + 20 * S);
  // Sustained play restores the first attempt’s budget.
  ({ watch, now } = feed(Array.from({ length: 61 }, (_, i) => ({ state: 'playing', position: 900 + i, seekGeneration: 2 })), watch, now));
  expect(watch.attempt).toBe(0);
  expect(stallDeadline(watch)).toBe(now + 10 * S);
});

test('a clock jump or a long freeze does not earn a fresh restart allowance', () => {
  const playing = (position: number): StallSample => ({ state: 'playing', position });
  const { watch, now } = feed(Array.from({ length: 60 }, (_, i) => playing(i)), stallWatch(0, 2));
  expect(watch.attempt).toBe(2);
  expect(heardEngine(watch, playing(120), now + S).attempt).toBe(2);
  expect(heardEngine(watch, playing(60), now + 15 * S).attempt).toBe(2);
  expect(heardEngine(watch, playing(60), now + S).attempt).toBe(0);
});

test("an engine's own recovery is not progress: waiting-state flips, reloads that start over and its path switches", () => {
  // A dead stream on Apple: Aether reloads after each read failure, flipping between loading and
  // buffering at the position it failed at (its loadProgress counts only a new furthest startup step).
  const flips = feed(Array.from({ length: 12 }, (_, i) => ({ state: i % 2 ? 'buffering' : 'loading', position: 12.25, loadProgress: 7 })));
  expect(stallDeadline(flips.watch)).toBe(1 * S + 10 * S);
  // Playing to waiting is still news.
  const stopped = feed([{ state: 'playing', position: 12 }, { state: 'playing', position: 13 }, { state: 'buffering', position: 13 }]);
  expect(stallDeadline(stopped.watch)).toBe(stopped.now + 10 * S);

  // The engine switches path on its own: the server's answer and its event carry the new path and
  // new generations, and the new source starts a little off the old position. None of it moves the clocks.
  const before = { revision: 3, selectedPathId: 'direct', paths: [{ id: 'direct', readiness: 'ready' }, { id: 'transcode', readiness: 'ready' }] };
  const after = { ...before, revision: 4, selectedPathId: 'transcode', sourceGeneration: 2, seekGeneration: 0 };
  let watch = heardServer(heardEngine(stallWatch(0), { state: 'buffering', position: 12.25, sourceGeneration: 1, seekGeneration: 0 }, 0), before, 0);
  watch = engineCommandSent(watch);
  watch = heardServer(watch, after, 2 * S);
  watch = engineCommandAnswered(watch, after);
  watch = heardServer(watch, after, 3 * S);
  watch = heardEngine(watch, { state: 'loading', position: 12, sourceGeneration: 2, seekGeneration: 0 }, 5 * S);
  watch = heardEngine(watch, { state: 'buffering', position: 12, sourceGeneration: 2, seekGeneration: 0 }, 6 * S);
  // The player's own observations come back as new revisions, and "buffering" as "recovering": an echo.
  for (let t = 7; t <= 9; t++) watch = heardServer(watch, { ...after, revision: 4 + t, state: 'recovering' }, t * S);
  expect(watch.heard).toBe(0);
  expect(watch.moved).toBe(0);
  expect(watch.serverPreparing).toBe(false);
  expect(stallDeadline(watch)).toBe(10 * S);
  // What the server prepares changing is news: a path it makes ready.
  const ready = { ...after, revision: 20, paths: [...after.paths, { id: 'fallback', readiness: 'ready' }] };
  expect(heardServer(watch, ready, 9.5 * S).heard).toBe(9.5 * S);
  // A refused command leaves nothing pending: the server's next change is news again.
  watch = engineCommandAnswered(engineCommandSent(watch), null);
  expect(heardServer(watch, ready, 7 * S).heard).toBe(7 * S);
  // The viewer's own seek afterwards is a new position, with its own wait.
  watch = heardEngine(watch, { state: 'buffering', position: 600, sourceGeneration: 2, seekGeneration: 1 }, 8 * S);
  expect(watch.moved).toBe(8 * S);
});

/** A Playback on fake timers and a fake server; `run` gets it, `advance` and the requests and stops seen. */
async function withPlayback(options: {
  web?: boolean; diagnostics?: DiagnosticRing; devicePlatform?: string; measuresDirectDelivery?: boolean; historyBps?: number; echo?: boolean; remuxSource?: string; duration?: number; endFailures?: number; transcode?: boolean; adaptive?: boolean; maxBitrate?: number; seekConflict?: boolean;
  uhd?: 'supported' | 'refused' | 'ignored' | 'ended' | 'unavailable' | 'offline-once' }, run: (h: {
  playback: Playback; box: StateBox<VelaState>; advance: (ms: number, blocked?: boolean) => Promise<void>; now: () => number;
  requests: string[]; starts: PlaybackRequest[]; bitrateCaps: (number | undefined)[]; startPositions: number[]; stops: string[]; switches: string[]; switchTargets: number[]; observations: PlayerObservation[];
}) => Promise<void>) {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout, originalNow = Date.now;
  const timers = new Map<number, { at: number; fire: () => unknown }>();
  let sequence = 0, clock = 0;
  globalThis.setTimeout = ((fire: () => unknown, ms: number) => { const id = ++sequence; timers.set(id, { at: clock + ms, fire }); return id; }) as never;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as never;
  Date.now = () => clock;
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  /** Advance the clock by `ms`, firing every timer that comes due on the way. */
  const advance = async (ms: number, blocked = false) => {
    const end = clock + ms;
    if (blocked) clock = end;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); clock = Math.max(clock, due[1].at); await due[1].fire(); await settle();
    }
    clock = end;
  };
  try {
    const requests: string[] = [], stops: string[] = [], switches: string[] = [];
    const observations: PlayerObservation[] = [];
    const starts: PlaybackRequest[] = [];
    const bitrateCaps: (number | undefined)[] = [];
    const switchTargets: number[] = [], startPositions: number[] = [];
    const path = options.transcode || options.adaptive ? { id: 'transcode', kind: 'transcode', transport: 'hls', adaptive: options.adaptive }
      : { id: 'direct', kind: 'direct', original: true, transport: 'file', sourceId: 'source', readiness: 'ready',
        ...(options.uhd ? { originalVideo: uhd } : {}) };
    const capped = new Map<string, { width: number; height: number; bitrate: number }>();
    const unavailable = new Set<string>();
    const tracks = new Map<string, { audioTrackId?: string; subtitleTrackId?: string | null }>();
    const remuxed = new Set<string>();
    const ended = new Set<string>();
    let seekGeneration = 0;
    let sessions = 0;
    const revisions = new Map<string, number>();
    const plan = (id: string) => ({ sessionId: id, revision: revisions.get(id) ?? 1, state: ended.has(id) ? 'ended' : 'playing',
      titleId: 'allen', durationSeconds: options.duration, positionSeconds: 2468,
      audioTracks: options.uhd ? [{ id: 'french', kind: 'audio', language: 'fra', name: 'French', codec: 'aac' }] : [],
      subtitleTracks: options.uhd ? [{ id: 'english', kind: 'subtitle', language: 'eng', name: 'English', codec: 'srt' }] : [],
      selectedAudioTrackId: tracks.get(id)?.audioTrackId, selectedSubtitleTrackId: tracks.get(id)?.subtitleTrackId ?? null,
      sourceGeneration: (revisions.get(id) ?? 1) - 1, seekGeneration,
      selectedPathId: capped.has(id) ? 'smaller' : remuxed.has(id) ? 'remux' : path.id,
      paths: [capped.has(id) ? { id: 'smaller', kind: 'transcode', transport: 'hls', sourceId: 'source',
        readiness: unavailable.has(id) ? 'unavailable' : 'ready',
        originalVideo: uhd, quality: capped.get(id) } : path,
        ...(options.remuxSource ? [{ id: 'remux', kind: 'remux', transport: 'hls', readiness: 'on-demand', sourceId: options.remuxSource }] : [])] } as unknown as PlaybackPlan);
    const adapter = {
      startPlayback: async (request: PlaybackRequest) => {
        starts.push(request);
        bitrateCaps.push(request.client.maxBitrate);
        startPositions.push(request.positionSeconds ?? 0);
        const id = `s${++sessions}`;
        const { maxWidth, maxHeight, maxBitrate } = request.client;
        if (options.uhd && maxWidth && maxHeight && maxBitrate) {
          if (options.uhd === 'refused') throw new VelaError({ class: 'request', code: 'not_playable',
            message: 'Transcoding unavailable', retry: { allowed: false } }, 422);
          if (options.uhd === 'offline-once' && sessions === 2) throw new Error('offline');
          if (options.uhd === 'ended') ended.add(id);
          if (options.uhd === 'unavailable') unavailable.add(id);
          if (options.uhd === 'supported' || options.uhd === 'offline-once' || options.uhd === 'unavailable') {
            capped.set(id, { width: maxWidth, height: maxHeight, bitrate: maxBitrate });
          }
        }
        requests.push(id);
        return plan(id);
      },
      // A server echoing the player (as Ether and the mock do): each observation a new revision, and
      // its "buffering" the plan's "recovering".
      sessionSnapshot: async (id: string) => ({ plan: options.echo ? { ...plan(id), revision: 100 + clock, state: 'recovering' } : plan(id) }),
      command: async (id: string, command: SessionCommand) => {
        if (command.kind === 'stop') stops.push(id);
        if (command.kind === 'seek' && options.seekConflict) {
          seekGeneration++;
          if (seekGeneration === 1) throw new VelaError({ class: 'conflict', code: 'stale_generation',
            message: 'Generation changed', retry: { allowed: false },
            currentGenerations: { sourceGeneration: 0, seekGeneration } }, 409);
          return { ...plan(id), positionSeconds: command.positionSeconds };
        }
        return plan(id);
      },
      changeTracks: async (id: string, command: Extract<SessionCommand, { kind: 'tracks' }>) => {
        tracks.set(id, command);
        return plan(id);
      },
      switchPath: async (id: string, command: { pathId: string; atSeconds: number }) => {
        switches.push(id);
        switchTargets.push(command.atSeconds);
        if (command.pathId === 'remux') remuxed.add(id);
        revisions.set(id, (revisions.get(id) ?? 1) + 1);
        return plan(id);
      },
      detail: async () => ({ title: {} }),
      reportObservation: async (id: string, observation: PlayerObservation) => {
        observations.push(observation);
        if (observations.length <= (options.endFailures ?? 0) && observation.state === 'ended') throw new Error('offline');
        if (observation.state === 'ended') ended.add(id);
        return { accepted: true };
      },
    };
    const ether = options.web || options.historyBps !== undefined;
    const session = { epoch: 0, onReset() {},
      ready: async () => ({ adapter, record: { kind: ether ? 'ether' : undefined, origin: 'https://ether.test' }, plan: (p: PlaybackPlan) => p }),
      negotiate: async () => {}, key: () => 'key', measuresDirectDelivery: options.measuresDirectDelivery,
      client: { maxBitrate: options.maxBitrate, mse: options.web, hls: true, device: { platform: options.devicePlatform ?? 'web' } },
      playbackScreenSize: () => ({ width: 1440, height: 900 }), features: { adaptiveHLS: { available: ether } } };
    const box = new StateBox({ playback: initialPlayback, playerSettings: { metered: false }, auth: { phase: 'signed-in' } } as VelaState);
    const playback = new Playback(box, session as unknown as Session, () => {}, () => {}, undefined, undefined, undefined, true,
      options.historyBps === undefined ? undefined : { get: () => JSON.stringify({ bps: options.historyBps, at: 0 }), set() {} }, options.diagnostics);
    await run({ playback, box, advance, now: () => clock, requests, starts, bitrateCaps, startPositions, stops, switches, switchTargets, observations });
  } finally { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; Date.now = originalNow; }
}

test.each([
  { web: true, historyBps: 10_000_000 },
  { web: false, historyBps: 10_000_000 },
  { web: true, historyBps: undefined },
])('an adaptive stall restarts at the last continuously playing rung (%s)', async ({ web, historyBps }) => {
  const recoveryCap = web && historyBps ? 4_000_000 : 800_000;
  await withPlayback({ web, adaptive: true, maxBitrate: 4_000_000, historyBps }, async ({ playback, advance, starts, requests, bitrateCaps }) => {
    const target = { kind: 'title', id: 'allen' } as const;
    await playback.start(target);
    const sample = { sessionId: 's1', live: null, videoPresented: true, sourceGeneration: 0, seekGeneration: 0 };
    playback.snapshot({ ...sample, state: 'playing', position: 2468, currentBitrateBps: 800_000 });
    await advance(S);
    playback.snapshot({ ...sample, state: 'playing', position: 2469, currentBitrateBps: 800_000 });
    await advance(S);
    playback.snapshot({ ...sample, state: 'buffering', position: 2469, currentBitrateBps: 3_359_000 });
    await advance(11 * S);
    expect(requests).toEqual(['s1', 's2']);
    expect(bitrateCaps).toEqual([4_000_000, recoveryCap]);
    expect(starts[0]?.abr?.sustainableBitrateKbps).toBe(historyBps ? 6500 : undefined);
    expect(starts[1]?.abr?.sustainableBitrateKbps).toBe(historyBps ? 800 : undefined);
    playback.snapshot({ ...sample, sessionId: 's2', state: 'buffering', position: 2469 });
    await advance(21 * S);
    expect(requests).toEqual(['s1', 's2', 's3']);
    expect(bitrateCaps.at(-1)).toBe(recoveryCap);
    expect(starts[2]?.abr?.sustainableBitrateKbps).toBe(historyBps ? 800 : undefined);
    await playback.start(target);
    expect(bitrateCaps.at(-1)).toBe(4_000_000);
    await playback.stop();
  });
});

function bufferedPicture(playback: Playback, sessionId: string, position: number, ahead = 12) {
  playback.snapshot({ sessionId, position, state: 'playing', live: null, videoPresented: true,
    bufferAheadSeconds: ahead, audioTrackId: 'french', subtitleTrackId: 'english' });
}

test.each([0, 70])('a second buffered stall caps the picture, even after %s seconds of good playback', async played => {
  await withPlayback({ uhd: 'supported' }, async ({ playback, box, advance, starts, stops }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    bufferedPicture(playback, 's1', 53);
    await advance(11 * S);
    expect(starts.map(start => start.client.maxHeight)).toEqual([undefined, undefined]);
    for (let second = 0; second <= played; second++) {
      bufferedPicture(playback, 's2', 53 + second);
      if (second < played) await advance(S);
    }
    await advance((played ? 10 : 20) * S);
    expect(stops).toEqual(['s1', 's2']);
    expect(starts).toHaveLength(2);
    await advance(S);
    expect(starts[2]?.client).toMatchObject(hdLimit);
    expect(starts[2]?.positionSeconds).toBe(53 + played);
    expect(playback.hasAutomaticDisplayLimit('s3')).toBe(true);
    expect(box.get().playback.plan).toMatchObject({ selectedPathId: 'smaller',
      selectedAudioTrackId: 'french', selectedSubtitleTrackId: 'english' });

    // Even new drop evidence on this watch cannot schedule another step down.
    for (let second = 0; second <= 14; second++) {
      playback.snapshot({ sessionId: 's3', state: 'playing', live: null, videoPresented: true, position: 53 + played + second,
        video: { width: 1920, height: 1080 }, droppedFrames: second * 10, totalFrames: second * 24, bufferAheadSeconds: 12 },
      { width: 1280, height: 720 });
      if (second < 14) await advance(S);
    }
    expect(starts).toHaveLength(3);
    await playback.stop();
  });
});

test('a 1080p picture that played well gets the ordinary restart budget at the same limit', async () => {
  await withPlayback({ uhd: 'supported' }, async ({ playback, box, advance, starts }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    bufferedPicture(playback, 's1', 53);
    await advance(11 * S);
    bufferedPicture(playback, 's2', 54);
    await advance(21 * S);
    for (let second = 0; second <= 70; second++) {
      bufferedPicture(playback, 's3', 54 + second);
      if (second < 70) await advance(S);
    }
    await advance(11 * S);
    expect(starts).toHaveLength(4);
    expect(starts[3]?.client).toMatchObject(hdLimit);
    expect(starts[3]?.positionSeconds).toBe(124);
    expect(box.get().playback).toMatchObject({ phase: 'playing', plan: { selectedPathId: 'smaller' } });
    await playback.stop();
  });
});

test('a smaller picture that never presents runs out of ordinary restarts', async () => {
  await withPlayback({ uhd: 'supported' }, async ({ playback, box, advance, starts }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    bufferedPicture(playback, 's1', 53);
    await advance(11 * S);
    for (let second = 0; second <= 70; second++) {
      bufferedPicture(playback, 's2', 53 + second);
      if (second < 70) await advance(S);
    }
    await advance(11 * S);
    for (const [id, quiet] of [['s3', 20], ['s4', 40]] as const) {
      playback.snapshot({ sessionId: id, live: null, state: 'loading', position: 0, videoPresented: false,
        bufferAheadSeconds: 12, receivedMediaBytes: 1_000_000 });
      await advance((quiet + 1) * S);
    }
    expect(starts).toHaveLength(4);
    expect(starts.slice(2).map(start => start.client.maxHeight)).toEqual([1080, 1080]);
    expect(starts.slice(2).map(start => start.positionSeconds)).toEqual([123, 123]);
    expect(box.get().playback).toMatchObject({ phase: 'failed', errorCode: 'playback_stalled' });
  });
});

async function playWithDrops(playback: Playback, advance: (ms: number) => Promise<void>, sessionId: string, position: number,
  display: { width: number; height: number }) {
  for (let second = 0; second <= 13; second++) {
    playback.snapshot({ sessionId, live: null, state: 'playing', videoPresented: true, position: position + second,
      video: uhd, droppedFrames: second * 10, totalFrames: second * 24, audioTrackId: 'french', subtitleTrackId: 'english',
    }, display);
    if (second < 13) await advance(S);
  }
}

for (const display of [uhd, { width: 1280, height: 720 }]) {
  test.each(['refused', 'ignored', 'ended', 'unavailable'] as const)(
    `the original resumes once when the drop fallback is %s on a ${display.height}p display`, async failure => {
      await withPlayback({ uhd: failure }, async ({ playback, box, advance, starts, requests, stops }) => {
        await playback.start({ kind: 'title', id: 'allen' });
        await playWithDrops(playback, advance, 's1', 53, display);
        await advance(2 * S);
        expect(starts).toHaveLength(3);
        expect(starts[1]?.client).toMatchObject(display === uhd ? hdLimit : { maxWidth: display.width, maxHeight: display.height });
        expect(starts[2]?.client.maxHeight).toBeUndefined();
        expect(starts[2]?.positionSeconds).toBe(66);
        expect(starts[2]?.idempotencyKey).not.toBe(starts[1]?.idempotencyKey);
        const restored = requests.at(-1)!;
        expect(box.get().playback).toMatchObject({ phase: 'playing', sessionId: restored,
          plan: { selectedPathId: 'direct', selectedAudioTrackId: 'french', selectedSubtitleTrackId: 'english' } });
        expect(stops).toEqual(failure === 'ignored' || failure === 'unavailable' ? ['s1', 's2'] : ['s1']);
        await playWithDrops(playback, advance, restored, 66, display);
        await advance(2 * S);
        expect(starts).toHaveLength(3);
        await playback.stop();
      });
    },
  );
}

test('a drop fallback that cannot reach the server retries the same smaller request', async () => {
  await withPlayback({ uhd: 'offline-once' }, async ({ playback, box, advance, starts }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    await playWithDrops(playback, advance, 's1', 53, uhd);
    await advance(3 * S);
    expect(starts).toHaveLength(3);
    expect(starts[1]?.client).toMatchObject(hdLimit);
    expect(starts[2]).toEqual(starts[1]);
    expect(box.get().playback).toMatchObject({ phase: 'playing', plan: { selectedPathId: 'smaller' } });
    await playback.stop();
  });
});

test.each(['empty buffer after a buffered stall', 'explicit version', 'explicit source', 'explicit quality', 'streaming cap'] as const)(
  'two 4K stalls follow ordinary recovery with %s', async choice => {
    const maxBitrate = choice === 'streaming cap' ? 12_000_000 : undefined;
    await withPlayback({ uhd: 'supported', maxBitrate }, async ({ playback, box, advance, starts }) => {
      await playback.start({ kind: 'title', id: 'allen',
        ...(choice === 'explicit version' ? { versionId: 'chosen' } : {}),
        ...(choice === 'explicit source' ? { mediaSourceId: 'source' } : {}) });
      if (choice === 'explicit quality') playback.markQualityChoice('s1');
      for (const [index, seconds] of [11, 21, 41].entries()) {
        bufferedPicture(playback, `s${index + 1}`, 53, choice === 'empty buffer after a buffered stall' && index > 0 ? 0 : 12);
        await advance(seconds * S);
      }
      expect(starts.map(start => start.client.maxHeight)).toEqual([undefined, undefined, undefined]);
      expect(starts.map(start => start.client.maxBitrate)).toEqual([maxBitrate, maxBitrate, maxBitrate]);
      expect(box.get().playback.phase).toBe('failed');
    });
  },
);

test('a second buffered stall can step down after an intervening connection stall spent the usual budget', async () => {
  await withPlayback({ uhd: 'supported' }, async ({ playback, advance, starts }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    for (const [index, seconds] of [11, 21, 41].entries()) {
      bufferedPicture(playback, `s${index + 1}`, 53, index === 1 ? 0 : 12);
      await advance(seconds * S);
    }
    expect(starts.slice(0, 3).map(start => start.client.maxHeight)).toEqual([undefined, undefined, undefined]);
    expect(starts[3]?.client).toMatchObject(hdLimit);
    await playback.stop();
  });
});

test('a buffered restart that receives media but never presents also steps down', async () => {
  await withPlayback({ uhd: 'supported' }, async ({ playback, advance, starts }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    bufferedPicture(playback, 's1', 53);
    await advance(11 * S);
    playback.snapshot({ sessionId: 's2', live: null, state: 'loading', position: 0, videoPresented: false,
      bufferAheadSeconds: 0, receivedMediaBytes: 1_000_000 });
    await advance(21 * S);
    expect(starts[2]?.client).toMatchObject(hdLimit);
    expect(starts[2]?.positionSeconds).toBe(53);
    await playback.stop();
  });
});

test.each(['refused', 'ignored'] as const)('a smaller picture that is %s ends in the failed state', async uhd => {
  await withPlayback({ uhd }, async ({ playback, box, advance, starts, stops }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    bufferedPicture(playback, 's1', 53);
    await advance(11 * S);
    bufferedPicture(playback, 's2', 54);
    await advance(90 * S);
    expect(starts).toHaveLength(3);
    expect(starts[2]?.client).toMatchObject(hdLimit);
    expect(stops).toEqual(uhd === 'ignored' ? ['s1', 's2', 's3'] : ['s1', 's2']);
    expect(box.get().playback).toMatchObject({ phase: 'failed', plan: null, target: { positionSeconds: 54 } });
  });
});

test.each([
  { devicePlatform: 'web', measuresDirectDelivery: undefined },
  { devicePlatform: 'linux', measuresDirectDelivery: true },
])('direct stall recovery follows the host capability (%s)', async ({ devicePlatform, measuresDirectDelivery }) => {
  await withPlayback({ web: true, devicePlatform, measuresDirectDelivery }, async ({ playback, starts }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    expect(starts[0]?.directStallRecovery).toBe(measuresDirectDelivery);
    await playback.stop();
  });
});

test.each(['measured Auto', 'unmeasured Auto', 'fixed quality', 'explicit version'])(
  'a direct-file stall restarts according to delivery evidence and viewer choice (%s)', async mode => {
    await withPlayback({ web: true, measuresDirectDelivery: true }, async ({ playback, advance, starts }) => {
      await playback.start({ kind: 'title', id: 'allen', ...(mode === 'explicit version' ? { versionId: 'chosen' } : {}) });
      expect(starts[0]?.directStallRecovery).toBe(true);
      expect(starts[0]?.abr).toBeUndefined();
      if (mode === 'fixed quality') playback.rememberActiveQuality('s1', 'direct');
      const sample = { sessionId: 's1', live: null, videoPresented: true, sourceGeneration: 0, seekGeneration: 0, bufferAheadSeconds: 1 };
      for (let second = 0; second <= 5; second++) {
        playback.snapshot({ ...sample, state: 'playing', position: 2468 + second,
          ...(mode === 'unmeasured Auto' ? {} : { receivedMediaBytes: second * 1_000_000 }) });
        if (second < 5) await advance(S);
      }
      playback.snapshot({ ...sample, state: 'buffering', position: 2473, bufferAheadSeconds: 0 });
      await advance(11 * S);
      expect(starts).toHaveLength(2);
      if (mode === 'measured Auto') {
        expect(starts[1]?.client.maxBitrate).toBe(5_200_000);
        // What still came through of this release says nothing about another one the viewer picks.
        expect(playback.hasAutomaticLimit('s1')).toBe(false);
        expect(playback.hasAutomaticLimit('s2')).toBe(true);
        expect(starts[1]?.abr).toMatchObject({ estimateSource: 'history', sustainableBitrateKbps: 5200 });
        await playback.start({ kind: 'title', id: 'different-movie' });
        expect(starts[2]?.abr).toMatchObject({ estimateSource: 'history', sustainableBitrateKbps: 5200 });
        expect(starts[2]?.client.maxBitrate).toBeUndefined();
        expect(playback.hasAutomaticLimit('s3')).toBe(false);
      } else {
        expect(starts[1]?.client.maxBitrate).toBeUndefined();
        expect(playback.hasAutomaticLimit('s2')).toBe(false);
        expect(starts[1]?.abr).toBeUndefined();
      }
      await playback.stop();
    });
  },
);

test('a jump the server holds for 25 seconds stays loading and is never given up', async () => {
  // Ether waits out a source that refuses for a moment when a film has only one copy: no bytes arrive meanwhile.
  await withPlayback({ web: true }, async ({ playback, box, advance, stops }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    let id = 's1';
    const session = () => id = box.get().playback.plan?.sessionId ?? id;
    const sample = { live: null, videoPresented: true, sourceGeneration: 0, seekGeneration: 0 };
    playback.snapshot({ ...sample, sessionId: session(), state: 'playing', position: 2468 });
    await advance(S);
    playback.snapshot({ ...sample, sessionId: session(), state: 'playing', position: 2469 });
    await advance(S);
    for (let second = 0; second < 25; second++) {
      playback.snapshot({ ...sample, sessionId: session(), state: 'buffering', position: 3000, seekTarget: 3000 });
      await advance(S);
      expect(box.get().playback.phase).not.toBe('failed');
      expect(box.get().playback.error).toBeFalsy();
    }
    playback.snapshot({ ...sample, sessionId: session(), state: 'playing', position: 3000 });
    await advance(S);
    playback.snapshot({ ...sample, sessionId: session(), state: 'playing', position: 3001 });
    expect(box.get().playback.phase).toBe('playing');
    expect(stops.length).toBeLessThanOrEqual(1);
    await playback.stop();
  });
});

test('the problem report says where the sound goes and what carries the film, once until it changes', async () => {
  const diagnostics = new DiagnosticRing();
  await withPlayback({ web: true, diagnostics }, async ({ playback }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    const seen = (route: string | undefined, connection: 'wifi' | 'cable' | undefined) => playback.snapshot({
      sessionId: 's1', live: null, state: 'playing', position: 2468, format: { audioOut: { route } }, diagnostics: { connection } });
    seen(undefined, undefined); seen('speaker', 'wifi'); seen('speaker', 'wifi'); seen('bluetooth', 'wifi');
    const lines = diagnostics.report({ app: {}, device: {}, decoders: [], audio: {} } as never, 'skin', 'playback').log.map(line => line.message);
    expect(lines).toEqual(['Sound output: speaker, connection: wifi', 'Sound output: bluetooth, connection: wifi']);
    await playback.stop();
  });
});

test('a cold adaptive transcode can present after the ordinary quiet deadline', async () => {
  await withPlayback({ adaptive: true }, async ({ playback, advance, requests, stops }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    const sample = { sessionId: 's1', live: null, sourceGeneration: 0, seekGeneration: 0 };
    playback.snapshot({ ...sample, state: 'buffering', position: 2468, videoPresented: false });
    await advance(14 * S);
    expect(requests).toEqual(['s1']);
    expect(stops).toEqual([]);
    playback.snapshot({ ...sample, state: 'playing', position: 2468, videoPresented: true });
    await advance(S);
    playback.snapshot({ ...sample, state: 'playing', position: 2469, videoPresented: true });
    await advance(S);
    playback.snapshot({ ...sample, state: 'buffering', position: 2469, videoPresented: false });
    await advance(11 * S);
    expect(requests).toEqual(['s1', 's2']);
    await playback.stop();
  });
});

test('the watchdog reports a tail stall as ended once and leaves source recovery untouched', async () => {
  await withPlayback({ duration: 2470, remuxSource: 'source' }, async ({ playback, box, advance, requests, stops, switches, observations }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    const sample = { sessionId: 's1', live: null, videoPresented: true, sourceGeneration: 0, seekGeneration: 0 };
    let reopens = 0;
    playback.onSourceRetry('s1', () => { reopens++; });
    playback.snapshot({ ...sample, state: 'playing', position: 2468 });
    await advance(S);
    playback.snapshot({ ...sample, state: 'buffering', position: 2469.56 });
    await advance(3 * S - 1);
    expect(observations).toEqual([]);
    await advance(1);
    expect(observations).toEqual([expect.objectContaining({ state: 'ended', positionSeconds: 2469.56, selectedPathId: 'direct' })]);
    expect(box.get().playback.phase).toBe('ended');
    await advance(20 * S);
    expect(reopens).toBe(0);
    expect(switches).toEqual([]);
    expect(stops).toEqual([]);
    expect(requests).toEqual(['s1']);
  });
});

test.each(['engine', 'watchdog'])('a failed synthetic end can be completed by the %s', async finisher => {
  await withPlayback({ duration: 2470, endFailures: 1 }, async ({ playback, box, advance, observations }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', videoPresented: true, sourceGeneration: 0, seekGeneration: 0, position: 2471.2 });
    await advance(0);
    expect(observations).toHaveLength(1);
    expect(box.get().playback.phase).toBe('playing');
    if (finisher === 'engine') {
      await playback.observe('s1', { ...observations[0]!, idempotencyKey: 'engine-end', sequence: 2 });
    }
    await advance(1000);
    expect(observations).toHaveLength(2);
    if (finisher === 'watchdog') expect(observations[1]).toEqual(observations[0]);
    expect(box.get().playback.phase).toBe('ended');
  });
});

test('a persistent end report failure returns to ordinary stall recovery', async () => {
  await withPlayback({ duration: 2470, endFailures: 2 }, async ({ playback, advance, observations, requests }) => {
    await playback.start({ kind: 'title', id: 'allen' });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', videoPresented: true, sourceGeneration: 0, seekGeneration: 0, position: 2471.2 });
    await advance(11 * S);
    expect(observations.map(observation => observation.state)).toEqual(['ended', 'ended', 'buffering']);
    expect(requests).toEqual(['s1', 's2']);
    await playback.stop();
  });
});

test('an explicit start replaces a recovery in backoff', async () => {
  await withPlayback({}, async ({ playback, box, advance, requests }) => {
    const target = { kind: 'title', id: 'allen' } as const;
    await playback.start(target);
    playback.recover('s1');
    expect(box.get().playback.phase).toBe('preparing');
    await playback.start(target);
    expect(requests).toEqual(['s1', 's2']);
    await advance(S);
    expect(requests).toEqual(['s1', 's2']);
    await playback.stop();
  });
});

test('the watchdog ends a clock overrun only at the active source and seek generations', async () => {
  await withPlayback({ duration: 2470 }, async ({ playback, advance, observations }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', videoPresented: true, sourceGeneration: 1, seekGeneration: 0, position: 2471.2 });
    await advance(0);
    expect(observations).toEqual([]);
  });
  await withPlayback({ duration: 2470 }, async ({ playback, box, advance, requests, observations }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    const sample = { sessionId: 's1', live: null, videoPresented: true, sourceGeneration: 0, seekGeneration: 0, state: 'playing' };
    playback.snapshot({ ...sample, position: 2471.2, seekTarget: 2469.9 });
    await advance(0);
    expect(observations).toEqual([]);
    playback.snapshot({ ...sample, position: 2471.2 });
    await advance(0);
    expect(observations).toEqual([expect.objectContaining({ state: 'ended', sourceGeneration: 0, seekGeneration: 0 })]);
    expect(box.get().playback.phase).toBe('ended');
    expect(requests).toEqual(['s1']);
  });
});

test('a slow seek finishes on the session it started on, and a dead one ends in the failed state in bounded time', async () => {
  await withPlayback({}, async ({ playback, box, advance, now, requests, stops }) => {
    // Slow: 45 s of bytes trickling in with nothing buffered yet (Media3 before it has parsed
    // samples), 15 s of buffer growing, then it plays.
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    for (let i = 1; i <= 45; i++) {
      await advance(S);
      playback.snapshot({ sessionId: 's1', live: null, ...loading(0), loadProgress: i * 5000 });
    }
    for (let i = 1; i <= 15; i++) {
      await advance(S);
      playback.snapshot({ sessionId: 's1', live: null, ...loading(i * 0.05), loadProgress: 225000 });
    }
    for (let i = 1; i <= 5; i++) {
      await advance(S);
      playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 2468 + i, bufferAheadSeconds: 12 });
    }
    expect(requests).toEqual(['s1']);
    expect(box.get().playback.phase).toBe('playing');
    await playback.stop();

    // Dead: the engine reports the same nothing forever. Restarts after 10 s and 20 s of quiet
    // (plus the backoff before asking again), then the failed state after 40 s more.
    requests.length = 0; stops.length = 0;
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    const started = now();
    let failedAt = 0;
    while (now() - started < 300 * S && !failedAt) {
      await advance(S);
      const id = box.get().playback.sessionId;
      if (id) playback.snapshot({ sessionId: id, live: null, ...loading(0) });
      if (box.get().playback.phase === 'failed') failedAt = now() - started;
    }
    expect(requests).toEqual(['s2', 's3', 's4']);
    expect(failedAt).toBeGreaterThan(70 * S);
    expect(failedAt).toBeLessThanOrEqual(80 * S);
    expect(box.get().playback.plan).toBeNull();
    expect(stops).toEqual(['s2', 's3', 's4']);
    // Try again is a fresh start, with its full set of attempts.
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    expect(requests.at(-1)).toBe('s5');
    expect(box.get().playback.phase).toBe('playing');
    await playback.stop();
  });
});

test('a backward seek counts new bytes while its reported buffer still belongs to the prior cursor', () => {
  const initial = { state: 'playing', position: 100, loadProgress: 1000 };
  let watch = heardEngine(stallWatch(0), initial, 0);
  const seek = { ...initial, state: 'buffering', position: 90, seekTarget: 90, playable: [{ start: 100, end: 105 }] };
  watch = heardEngine(watch, seek, S);
  for (const time of [4, 7, 9]) watch = heardEngine(watch, { ...seek, loadProgress: 1000 * time }, time * S);
  expect(stallDeadline(watch)).toBe(19 * S);
  expect(watch.moved).toBe(S);

  // A fresh local seek can be reported before its clock moves or a server changes generations.
  watch = heardEngine(watch, { ...seek, seekTarget: 75, loadProgress: 9000 }, 12 * S);
  expect(watch.moved).toBe(12 * S);
  expect(retryStalledSource(watch, 21 * S)).toBeUndefined();
  const retry = retryStalledSource(watch, 22 * S)!;
  expect(stallDeadline(retry)).toBe(32 * S);
  expect(retryStalledSource(retry, 32 * S)).toBeUndefined();
});

test('an in-place resume retry is due only after the quiet deadline and stays in the same attempt', () => {
  const pause = heardEngine(stallWatch(0, 1), { state: 'paused', position: 100 }, S);
  const resume = heardEngine(pause, { state: 'buffering', position: 100, loadProgress: 800 }, 180 * S);
  const progress = heardEngine(resume, { state: 'buffering', position: 100, loadProgress: 801 }, 190 * S);
  expect(retryStalledSource(progress, 200 * S)).toBeUndefined();
  const retry = retryStalledSource(progress, 210 * S)!;
  expect(retry.attempt).toBe(1);
  expect(retry.moved).toBe(180 * S);
  expect(stallDeadline(retry)).toBe(230 * S);
  expect(retryStalledSource(retry, 230 * S)).toBeUndefined();
});

test.each(['playing', 'paused'] as const)('a seek from %s can reopen after it lands and briefly plays', state => {
  const { watch, now } = feed([
    { state, position: 100, loadProgress: 800 },
    { state: 'buffering', position: 90, seekTarget: 90, loadProgress: 800 },
    { state: 'playing', position: 90, loadProgress: 801 },
    { state: 'playing', position: 90.6, loadProgress: 801 },
    { state: 'buffering', position: 90.6, loadProgress: 801 },
  ]);
  const due = now + 10 * S;
  expect(retryStalledSource(watch, due - 1)).toBeUndefined();
  const retry = retryStalledSource(watch, due)!;
  expect(retry.attempt).toBe(0);
  expect(stallDeadline(retry)).toBe(due + 10 * S);
  expect(retryStalledSource(retry, due + 10 * S)).toBeUndefined();
});

test('steady playback after a seek ends its eligibility for an in-place reopen', () => {
  const { watch, now } = feed([
    { state: 'buffering', position: 90, seekTarget: 90 },
    ...Array.from({ length: 11 }, (_, i) => ({ state: 'playing', position: 90 + i })),
    { state: 'buffering', position: 100 },
  ]);
  expect(stallDeadline(watch)).toBe(now + 10 * S);
  expect(retryStalledSource(watch, now + 10 * S)).toBeUndefined();
});

test('a version switch releases a watchdog that expired while the outgoing stream was stuck', async () => {
  await withPlayback({}, async ({ playback, advance, requests }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    playback.snapshot({ sessionId: 's1', live: null, position: 2468, state: 'buffering' });
    const switchRequest = new AbortController();
    playback.holdVersionRecovery('s1', switchRequest.signal);
    await advance(11 * S);
    expect(requests).toEqual(['s1']);

    switchRequest.abort();
    await advance(S);
    expect(requests).toEqual(['s1', 's2']);
    await playback.stop();
  });
});

test.each([535, 555])('rendered progress after a local seek to %s prevents a source reopen', async target => {
  await withPlayback({}, async ({ playback, advance, requests }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 545 });
    const sample = { sessionId: 's1', live: null, state: 'playing' as const, videoPresented: true,
      sourceGeneration: 0, seekGeneration: 0, position: 545 };
    let reopens = 0;
    playback.onSourceRetry('s1', () => { reopens++; });
    playback.snapshot(sample);
    playback.snapshot({ ...sample, state: 'buffering', seekTarget: target });
    for (let seconds = 1; seconds <= 13; seconds++) {
      await advance(S);
      playback.snapshot({ ...sample, position: 370 + seconds });
    }
    expect(reopens).toBe(0);
    expect(requests).toEqual(['s1']);
    await playback.stop();
  });
});

test.each([true, false])('a late watchdog allows a fresh post-seek report (moving: %s)', async moving => {
  await withPlayback({}, async ({ playback, advance, requests }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    const sample = { sessionId: 's1', live: null, state: 'playing' as const, videoPresented: true,
      sourceGeneration: 0, seekGeneration: 1, position: 160 };
    let reopens = 0;
    playback.onSourceRetry('s1', () => { reopens++; });
    playback.snapshot({ ...sample, seekGeneration: 0, position: 2468 });
    playback.snapshot({ ...sample, state: 'buffering', seekTarget: 160 });
    playback.snapshot(sample);
    // Queued timer runs before the latest player observation on resuming JS.
    await advance(13 * S, true);
    expect(reopens).toBe(0);
    if (moving) playback.snapshot({ ...sample, position: 173 });
    await advance(2 * S);
    expect(reopens).toBe(moving ? 0 : 1);
    expect(requests).toEqual(['s1']);
    await playback.stop();
  });
});

test.each([false, true])('a late watchdog keeps a playing transcode from restarting at its pre-block position (seek retried: %s)', async seekConflict => {
  await withPlayback({ transcode: true, seekConflict }, async ({ playback, advance, startPositions }) => {
    const initialPosition = 2468;
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: initialPosition });
    const sample = { sessionId: 's1', live: null, state: 'playing' as const, videoPresented: true,
      sourceGeneration: 0, seekGeneration: 0 };
    playback.snapshot({ ...sample, position: initialPosition });
    if (seekConflict) expect(await playback.command('s1', {
      kind: 'seek', sourceGeneration: 0, seekGeneration: 0, positionSeconds: 160, idempotencyKey: 'seek',
    })).toBe(true);
    const seekGeneration = seekConflict ? 2 : 1;
    playback.snapshot({ ...sample, seekGeneration, position: 160 });
    // Playback continues while JS is blocked. Its newest clock arrives after the timer.
    await advance(13 * S, true);
    playback.snapshot({ ...sample, seekGeneration, position: 173 });
    await advance(2 * S);
    expect(startPositions).toEqual([initialPosition]);
    await playback.stop();
  });
});

test('a silent original resume reopens in place before Stop, then reports the reason if still stalled', async () => {
  await withPlayback({}, async ({ playback, advance, requests, stops, observations }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    const sample = { sessionId: 's1', live: null, videoPresented: true, position: 2468, loadProgress: 1024 };
    let reopens = 0;
    const detach = playback.onSourceRetry('s1', () => { reopens++; });
    playback.snapshot({ ...sample, state: 'paused' });
    await advance(180 * S);
    playback.snapshot({ ...sample, state: 'buffering' });
    await advance(10 * S);
    expect(reopens).toBe(1);
    expect(requests).toEqual(['s1']);
    expect(stops).toEqual([]);
    await advance(10 * S);
    expect(observations.at(-1)?.error?.message).toContain('loadProgress=1024');
    expect(observations.at(-1)?.error?.message).toContain('source retried=true');
    expect(observations.at(-1)?.error?.message).toContain('seekTarget=none');
    await advance(S);
    expect(stops).toEqual(['s1']);
    expect(requests).toEqual(['s1', 's2']);
    detach();
  });
});

test.each(['source', 'different-source'])('a stalled far seek retries once and only switches to a same-source remux (%s)', async remuxSource => {
  await withPlayback({ remuxSource }, async ({ playback, box, advance, requests, stops, switchTargets }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 10 });
    const sample = { sessionId: 's1', live: null, videoPresented: true, position: 10, sourceGeneration: 0, seekGeneration: 0 };
    let reopens = 0;
    playback.onSourceRetry('s1', () => { reopens++; });
    playback.snapshot({ ...sample, state: 'playing' });
    playback.snapshot({ ...sample, state: 'buffering', seekTarget: 2468 });
    await advance(10 * S);
    expect(reopens).toBe(1);
    expect(switchTargets).toEqual([]);
    await advance(10 * S);
    if (remuxSource === 'source') {
      expect(switchTargets).toEqual([2468]);
      expect(box.get().playback.plan?.selectedPathId).toBe('remux');
      expect(stops).toEqual([]);
      expect(requests).toEqual(['s1']);
      playback.snapshot({ ...sample, sourceGeneration: 1, state: 'buffering', position: 2468 });
      await advance(10 * S);
    } else {
      expect(switchTargets).toEqual([]);
    }
    await advance(S);
    expect(reopens).toBe(1);
    expect(stops).toEqual(['s1']);
    expect(requests).toEqual(['s1', 's2']);
  });
});

test('a dead stream with a repeated automatic path switch stops before the remaining stall restarts', async () => {
  await withPlayback({ echo: true }, async ({ playback, box, advance, now, requests, stops, switches }) => {
    await playback.start({ kind: 'title', id: 'allen', positionSeconds: 2468 });
    const started = now();
    let failedAt = 0, tick = 0;
    while (now() - started < 300 * S && !failedAt) {
      await advance(S);
      tick++;
      const { sessionId: id, plan } = box.get().playback;
      if (id && plan) {
        // Aether reloading after each failed read: loading and buffering by turns, at the position it
        // failed at, its startup steps passed again (so no new furthest), and every 7 s a path switch
        // of its own, whose new generation its next reports carry (its new source a moment off the old position).
        if (tick % 7 === 0) await playback.command(id, { kind: 'switch', pathId: 'transcode', atSeconds: 2468, sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration, idempotencyKey: `k${tick}` }, 'engine');
        const current = box.get().playback.plan ?? plan;
        playback.snapshot({ sessionId: id, live: null, state: tick % 2 ? 'loading' : 'buffering', position: current.sourceGeneration ? 2467.8 : 2468, loadProgress: 7,
          sourceGeneration: current.sourceGeneration, seekGeneration: current.seekGeneration });
      }
      if (box.get().playback.phase === 'failed') failedAt = now() - started;
    }
    // Each session gets one fallback (#247). The second session's repeated
    // switch is still refused before its stall watchdog can start a third.
    expect(switches).toEqual(['s1', 's2']);
    expect(requests).toEqual(['s1', 's2']);
    expect(failedAt).toBe(21 * S);
    expect(box.get().playback.errorCode).toBe('playback_switch_loop');
    expect(stops).toEqual(['s1', 's2']);
  });
});

test('a playhead parked in front of a gap is told apart from one inside its buffer', () => {
  // The lab, November 2026: the playhead at the playlist's 0 s, the media buffered from 5 s on.
  expect(parkedBeforeGap({ position: 0, playable: [{ start: 5, end: 29.976 }] })).toBe(true);
  // Inside, at the edge of, or just short of its buffer (a hole the engine steps over itself): not parked.
  expect(parkedBeforeGap({ position: 6, playable: [{ start: 5, end: 30 }] })).toBe(false);
  expect(parkedBeforeGap({ position: 4.98, playable: [{ start: 5, end: 30 }] })).toBe(false);
  expect(parkedBeforeGap({ position: 4.7, playable: [{ start: 5, end: 30 }] })).toBe(false);
  // Nothing buffered yet, or only behind it (a seek forward still loading): waiting, not parked.
  expect(parkedBeforeGap({ position: 900, playable: [] })).toBe(false);
  expect(parkedBeforeGap({ position: 900, playable: [{ start: 0, end: 50 }] })).toBe(false);
  expect(parkedBeforeGap({ playable: [{ start: 5, end: 30 }] })).toBe(false);
});

test('bytes arriving beyond a gap the playhead is parked in front of are not progress: the attempt stalls', () => {
  // The buffer beyond the gap grows by a segment every 5 s and bytes keep arriving, as on the lab.
  const parked = Array.from({ length: 30 }, (_, i) => ({
    state: 'buffering', position: 0, playable: [{ start: 5, end: 10 + i }], bufferAheadSeconds: 0, loadProgress: i * 1_500_000,
  }));
  const { watch } = feed(parked);
  // Heard at the first sample (1 s) and never again: stalled at the first attempt's quiet budget.
  expect(stallDeadline(watch)).toBe(1 * S + QUIET_SECONDS[0] * S);
  // The same growth with the playhead inside the buffer is a slow start, still loading.
  const loadingIn = feed(parked.map(sample => ({ ...sample, position: 5.01 })));
  expect(stallDeadline(loadingIn.watch)).toBe(loadingIn.now + QUIET_SECONDS[0] * S);
});

test('an event stream drop cannot expire a startup that is still receiving media', () => {
  let watch = heardEngine(stallWatch(0), { state: 'loading', position: 0, loadProgress: 0 }, 0);
  watch = eventsLost(watch, S);
  watch = heardEngine(watch, { state: 'playing', position: 0, loadProgress: 1 }, 2 * S);
  watch = heardEngine(watch, { state: 'playing', position: 0, loadProgress: 2 }, 9 * S);
  expect(stallDeadline(watch)).toBe(19 * S);
  watch = eventsBack(watch);
  expect(stallDeadline(watch)).toBe(19 * S);
  watch = heardEngine(watch, { state: 'buffering', position: 0, loadProgress: 3 }, 12 * S);
  watch = heardEngine(watch, { state: 'playing', position: 1, loadProgress: 3 }, 13 * S);
  expect(watch.eventsLost).toBeNull();
  expect(stallDeadline(watch)).toBe(23 * S);
  watch = eventsLost(watch, 14 * S);
  watch = heardEngine(watch, { state: 'buffering', position: 1, loadProgress: 4 }, 15 * S);
  expect(stallDeadline(watch)).toBe(23 * S);
});

test('losing events during startup still leaves a quiet deadline', () => {
  let watch = heardEngine(stallWatch(0), { state: 'loading', position: 0 }, 0);
  watch = eventsLost(watch, S);
  expect(stallDeadline(watch)).toBe(10 * S);
  watch = heardServer(watch, { fallback: { state: 'preparing' } }, 2 * S);
  expect(stallDeadline(watch)).toBe(PATIENCE_SECONDS * S);
});

test('once the events drop, only playing forward keeps the media alive: bytes behind a frozen picture do not', () => {
  const trickle = (i: number): StallSample => ({ state: 'loading', position: 600, loadProgress: i * 4000 });
  // Playing, then the events drop at 5 s; the picture plays on 3 s from its buffer and freezes.
  let { watch, now } = feed(Array.from({ length: 5 }, (_, i) => ({ state: 'playing', position: 590 + i })));
  watch = eventsLost(watch, now);
  ({ watch, now } = feed(Array.from({ length: 3 }, (_, i) => ({ state: 'playing', position: 595 + i })), watch, now));
  const played = now;
  ({ watch, now } = feed(Array.from({ length: 30 }, (_, i) => trickle(i + 1)), watch, now));
  // Without the drop, the arriving bytes would keep it waiting; since it, the quiet budget runs from the last play.
  expect(stallDeadline(watch)).toBe(played + 10 * S);
  // The events coming back is not enough while the picture stays frozen.
  watch = eventsBack(watch);
  expect(stallDeadline(watch)).toBe(played + 10 * S);
  // A restart's allowance is longer.
  expect(stallDeadline({ ...watch, attempt: 1 })).toBe(played + 20 * S);
  // Paused, the viewer is not waiting for anything.
  expect(stallDeadline(heardEngine(watch, { state: 'paused', position: 600 }, now + S))).toBeNull();
});

test('an events drop is over when the events are back and the media plays forward', () => {
  let { watch, now } = feed([{ state: 'playing', position: 10 }, { state: 'playing', position: 11 }]);
  watch = eventsLost(watch, now);
  // Playing on while the events are still down does not end the drop: the media may yet go with them.
  ({ watch, now } = feed([{ state: 'playing', position: 12 }, { state: 'playing', position: 13 }], watch, now));
  expect(watch.eventsLost).not.toBeNull();
  watch = eventsBack(watch);
  ({ watch, now } = feed([{ state: 'playing', position: 14 }], watch, now));
  expect(watch.eventsLost).toBeNull();
  // From then on a slow load is believed again while its bytes arrive.
  ({ watch, now } = feed(Array.from({ length: 30 }, (_, i) => ({ state: 'loading', position: 14, loadProgress: (i + 1) * 4000 })), watch, now));
  expect(stallDeadline(watch)).toBe(now + 10 * S);
});

test('an engine reconnect has one bounded grace period and a terminal failure stops the watchdog', () => {
  let watch = heardEngine(stallWatch(0), { state: 'loading' }, 0);
  watch = heardEngine(eventsLost(watch, 500), { state: 'recovering' }, S);
  expect(stallDeadline(watch)).toBe(71 * S);
  watch = heardEngine(watch, { state: 'loading' }, 30 * S);
  watch = heardEngine(watch, { state: 'recovering' }, 60 * S);
  expect(stallDeadline(watch)).toBe(71 * S);
  expect(stallDeadline(heardEngine(watch, { state: 'failed' }, 62 * S))).toBeNull();
});

test('live recovery can replace frozen media once the events stream is back', () => {
  let watch = heardEngine(stallWatch(0), { state: 'playing', position: 10 }, 0);
  watch = heardEngine(eventsLost(watch, 500), { state: 'recovering', position: 10 }, S);
  expect(stallDeadline(watch, true)).toBe(71 * S);
  watch = eventsBack(watch);
  expect(stallDeadline(watch, true)).toBe(10 * S);
  expect(stallDeadline(watch)).toBe(71 * S);
});

test('an advancing clock before a first frame cannot restore a replacement’s budget', () => {
  const samples = Array.from({ length: 15 }, (_, position) => ({
    state: 'playing', position, videoPresented: false,
  }));
  expect(feed(samples, stallWatch(0, 2)).watch.attempt).toBe(2);
});

test('audio presentation replenishes the restart budget without a video frame', () => {
  const { watch } = feed(Array.from({ length: 61 }, (_, position) =>
    ({ state: 'playing', position, videoPresented: false, audioPresented: true })), stallWatch(0, 1));
  expect(watch.attempt).toBe(0);
  expect(watch.presented).toBe(true);
});

test('presented live playback keeps the events watchdog fed through buffering and a clock jump', () => {
  const sample = (position: number, videoPresented = true): StallSample => ({
    state: 'buffering', position, videoPresented, sourceGeneration: 1, seekGeneration: 0,
  });
  let watch = heardEngine(stallWatch(0), sample(10, false), 0);
  watch = heardEngine(watch, sample(11), 1_000);
  expect(watch.starting).toBe(false);
  watch = eventsLost(watch, 2_000);
  watch = heardEngine(watch, sample(30), 5_000);
  expect(watch.played).toBe(5_000);
  watch = heardEngine(watch, sample(31), 12_000);
  expect(stallDeadline(watch, true)).toBe(22_000);
  watch = heardEngine(watch, sample(31), 15_000);
  expect(stallDeadline(watch, true)).toBe(22_000);
});
