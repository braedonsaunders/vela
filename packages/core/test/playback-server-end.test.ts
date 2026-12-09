import { expect, test } from 'bun:test';
import { Playback, initialPlayback, type PlaybackTarget } from '../src/store/playback';
import { serverEnd } from '../src/store/server-end';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { PlaybackPlan } from '../src/wire';

const channel: PlaybackTarget = { kind: 'channel', id: 'news' };
const title: PlaybackTarget = { kind: 'title', id: 'film' };

const programme: PlaybackTarget = { kind: 'programme', id: 'news-at-six', channelId: 'news', from: 'start' };
const extra: PlaybackTarget = { kind: 'extra', id: 'trailer' };
const radio: PlaybackTarget = { kind: 'channel', id: 'radio' };
const audio: PlaybackTarget = { kind: 'title', id: 'chapter', audio: true };
const plan = { durationSeconds: 600, endReason: 'stopped' } as PlaybackPlan;
const startOver = { ...plan, live: { mode: 'startOver' } } as PlaybackPlan;
const credits = { ...plan, durationSeconds: 1400, markers: [
  { kind: 'credits', startSeconds: 1260, endSeconds: 1350 },
  { kind: 'preview', startSeconds: 1350, endSeconds: 1400 },
] } satisfies PlaybackPlan;

type EndCase = [string, PlaybackTarget, PlaybackPlan, Partial<Parameters<typeof serverEnd>[2]>, ReturnType<typeof serverEnd>];
const cases: EndCase[] = [
  ['stopped before the first frame', title, plan, { presented: false, position: 0 }, 'start-failed'],
  ['server clock at the tail before the first frame', title, plan, { presented: false, position: 599 }, 'start-failed'],
  ['a terminal seek carrying a source failure still fails startup', title, { ...plan, endReason: 'source unavailable' }, { presented: false, viewerSeekToEnd: true }, 'start-failed'],
  ['a terminal seek does not finish live playback', channel, plan, { presented: false, viewerSeekToEnd: true }, 'start-failed'],
  ['explicit EOF before the first frame', title, { ...plan, endReason: 'eof' }, { presented: false }, 'start-failed'],
  ['live session ends before the first frame', channel, plan, { presented: false }, 'start-failed'],
  ['replacement without a frame stops mid-viewing', title, plan, { replacementPending: true }, 'stopped'],
  ['replacement at the tail cannot finish without a frame', title, plan, { replacementPending: true, position: 599 }, 'stopped'],
  ['replacement EOF before a frame keeps the recovery budget', title, { ...plan, endReason: 'eof' }, { replacementPending: true }, 'stopped'],
  ['replacement before any session presented is a start failure', title, plan, { presented: false, replacementPending: true }, 'start-failed'],
  ['ordinary mid-title stop', title, plan, {}, 'stopped'],
  ['just outside the tail', title, plan, { position: 581 }, 'stopped'],
  ['exactly at the 97% boundary', title, plan, { position: 582 }, 'finished'],
  ['paused in the last 3%', title, plan, { position: 599, paused: true }, 'stopped'],
  ['playing final credits', title, credits, { position: 1280 }, 'finished'],
  ['EOF in final credits', title, credits, { position: 1280, playerEnded: true }, 'finished'],
  ['paused in final credits', title, credits, { position: 1280, paused: true }, 'stopped'],
  ['playing a trailing preview before the 97% boundary', title, credits, { position: 1355 }, 'finished'],
  ['paused in a trailing preview', title, credits, { position: 1355, paused: true }, 'stopped'],
  ['paused scrub to actual EOF, more than two seconds short', title, plan, { position: 590, paused: true, playerEnded: true }, 'finished'],
  ['remux EOF with no plan runtime', title, { ...plan, durationSeconds: undefined }, { position: 560, engineDuration: 560, playerEnded: true }, 'finished'],
  ['truncated HLS EOF before known title duration', title, plan, { position: 560, engineDuration: 560, playerEnded: true }, 'stopped'],
  ['first part reaches EOF', title, plan, { position: 300, engineDuration: 300, playerEnded: true }, 'stopped'],
  ['server stops at the frontier of a growing transcode', title, plan, { position: 560, engineDuration: 560 }, 'stopped'],
  ['short extra with its own engine runtime', extra, { ...plan, extraId: extra.id }, { position: 57, engineDuration: 57.5 }, 'finished'],
  ['short extra EOF with stale metadata', extra, { ...plan, extraId: extra.id }, { position: 57.5, engineDuration: 57.5, playerEnded: true }, 'finished'],
  ['EOF with no valid duration', title, { ...plan, durationSeconds: 0 }, { playerEnded: true, engineDuration: Infinity }, 'finished'],
  ['live channel stop', channel, plan, { position: 599 }, 'stopped'],
  ['live channel EOF', channel, { ...plan, durationSeconds: undefined }, { playerEnded: true }, 'stopped'],
  ['live library EOF', { kind: 'library-live', id: 'item', libraryId: 'live' }, { ...plan, durationSeconds: undefined }, { playerEnded: true }, 'stopped'],
  ['plan.live EOF at the tail', programme, startOver, { playerEnded: true, position: 599 }, 'stopped'],
  ['explicitly finished live channel', channel, { ...plan, endReason: 'finished' }, {}, 'finished'],
  ['Start Over explicitly completes', programme, { ...startOver, endReason: 'completed' }, {}, 'finished'],
  ['Start Over stops after a seek', programme, startOver, { paused: true }, 'stopped'],
  ['audio hands off a buffered track', audio, plan, { audioHandover: true, position: 540 }, 'owner'],
  ['audio is stopped without a queued handoff', audio, plan, { position: 540 }, 'stopped'],
  ['truncated disc EOF needs the disc failure probe', title, plan, { discOwned: true, playerEnded: true, position: 41 }, 'stopped'],
  ['disc stops unexpectedly', title, plan, { discOwned: true }, 'stopped'],
  ['disc feature reaches actual EOF', title, plan, { discOwned: true, playerEnded: true, position: 600 }, 'finished'],
];

test.each(cases)('server end: %s', (_name, target, plan, sample, expected) => {
  expect(serverEnd(target, plan, { presented: true, playerEnded: false, paused: false, position: 120, ...sample })).toBe(expected);
});

/** A Playback over a fake polling server on a fake clock; `end` makes the server report a session ended. */
async function withServer(run: (h: { playback: Playback; box: StateBox<VelaState>; end: (id: string) => void; discPlan: PlaybackPlan; rejectGoLive: () => void; observed: number[]; started: string[]; stops: string[]; watched: boolean[]; reconciled: boolean[]; durations: (number | undefined)[]; scrobbled: string[]; advance: (ms: number) => Promise<void> }) => Promise<void>, markers?: PlaybackPlan['markers'], media?: PlaybackPlan['media']) {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout, originalNow = Date.now, warn = console.warn;
  const timers = new Map<number, { at: number; fire: () => unknown }>();
  let sequence = 0, clock = 0;
  globalThis.setTimeout = ((fire: () => unknown, ms: number) => { const id = ++sequence; timers.set(id, { at: clock + ms, fire }); return id; }) as never;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as never;
  Date.now = () => clock;
  console.warn = () => {};
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const advance = async (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); clock = due[1].at; await due[1].fire(); await settle();
    }
    clock = end;
    await settle();
  };
  try {
    const started: string[] = [], stops: string[] = [], ended = new Set<string>();
    let sessions = 0;
    const scrobbled: string[] = [];
    let target: PlaybackTarget = channel;
    let requestedPosition = 0;

    const plan = (id: string) => ({ sessionId: id, revision: ended.has(id) ? 2 : 1, state: ended.has(id) ? 'ended' : 'playing',
      ...(target.kind === 'channel' ? { channelId: target.id, live: {} } : target.kind === 'extra' ? { extraId: target.id, titleId: title.id, durationSeconds: 60 } : { titleId: target.id, durationSeconds: 600, markers }),
      media, positionSeconds: requestedPosition, audioTracks: [], subtitleTracks: [], paths: [], sourceGeneration: 1, seekGeneration: 1 } as unknown as PlaybackPlan);
    const discPlan = { ...plan('disc'), titleId: title.id, channelId: undefined, live: undefined, durationSeconds: 600 };
    const observed: number[] = [];
    let rejectGoLive = () => {};
    const goLive = new Promise<never>((_resolve, reject) => {
      rejectGoLive = () => reject(new Error('Go Live failed'));
    });
    const adapter = {
      startPlayback: async (request: { titleId?: string; extraId?: string; programmeId?: string; positionSeconds?: number }) => { requestedPosition = request.positionSeconds ?? 0; target = request.extraId ? { kind: 'extra', id: request.extraId } : request.programmeId ? programme : request.titleId ? title : channel; const id = `s${++sessions}`; started.push(id); return plan(id); },
      sessionSnapshot: async (id: string) => ({ plan: id === 'disc' ? { ...discPlan, state: plan(id).state, revision: plan(id).revision } : plan(id) }),
      goLive: async () => goLive,
      command: async (id: string, c: { kind: string }) => { if (c.kind === 'stop') stops.push(id); return plan(id); },
      reportObservation: async (_id: string, sample: { positionSeconds: number }) => {
        observed.push(sample.positionSeconds);
        return { accepted: true };
      },
      titleActions: async () => [],
      setTitleWatch: async (id: string, request: { played: boolean }) => { if (request.played) scrobbled.push(id); },
      detail: async () => ({ title: scrobbled.length ? { watch: { positionSeconds: 0, durationSeconds: 600 } } : {} }),
    };
    const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (p: PlaybackPlan) => p }), negotiate: async () => {}, key: () => 'key', client: {} };
    const box = new StateBox({ playback: initialPlayback, auth: { phase: 'signed-in' } } as VelaState);
    const watched: boolean[] = [];
    const durations: (number | undefined)[] = [];
    const reconciled: boolean[] = [];
    const playback = new Playback(box, session as unknown as Session, result => { watched.push(result.finished); durations.push(result.durationSeconds); }, result => reconciled.push(result.finished));
    await run({ playback, box, discPlan, rejectGoLive, observed, end: id => ended.add(id), started, stops, watched, reconciled, durations, scrobbled, advance });
  } finally {
    globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; Date.now = originalNow; console.warn = warn;
  }
}

test('a live channel the server stops shows the channel error, and Try again tunes afresh', async () => {
  await withServer(async ({ playback, box, end, started, stops, advance }) => {
    await playback.start(channel);
    await advance(1000);
    expect(box.get().playback.phase).toBe('playing');
    // Ether marked the session recovering, then stopped it.
    end('s1');
    await advance(6000);
    const state = box.get().playback;
    expect(state.phase).toBe('failed');
    expect(state.plan).toBeNull();
    expect(state.target).toEqual(channel);
    expect(state.retryAfterSeconds).toBe(0);
    // Nothing is restarted behind the error, and the stopped session is not stopped again.
    await advance(30000);
    expect(started).toEqual(['s1']);
    expect(stops).toEqual([]);
    // Try again: a fresh tune.
    await playback.start(channel);
    expect(started).toEqual(['s1', 's2']);
    expect(box.get().playback.phase).toBe('playing');
    await playback.stop();
  });
});

test('a live session found ended when the player re-reads it also shows the error', async () => {
  await withServer(async ({ playback, box, end, started }) => {
    await playback.start(channel);
    end('s1');
    expect(await playback.refresh('s1')).toBe(true);
    expect(box.get().playback.phase).toBe('failed');
    expect(started).toEqual(['s1']);
  });
});

test('an interrupted episode holds its cursor and publishes no watched update', async () => {
  await withServer(async ({ playback, box, end, advance, watched, stops }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 125, videoPresented: true });
    end('s1');
    await advance(6000);
    expect(box.get().playback).toMatchObject({ phase: 'failed', plan: null, target: { ...title, positionSeconds: 125 } });
    expect(watched).toEqual([]);
    expect(stops).toEqual([]);
  });
});

test('a server end in the tail finishes playback even before the engine reports EOF', async () => {
  await withServer(async ({ playback, box, end, advance, watched }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 590, videoPresented: true });
    end('s1');
    await advance(6000);
    expect(box.get().playback.phase).toBe('ended');
    expect(watched).toEqual([true]);
  });
});

test.each(['reply', 'snapshot', 'event', 'event-rejected', 'engine', 'mid-title'] as const)(
  'a terminal seek before the first frame only completes a confirmed viewer end seek (%s)',
  async mode => {
    const initial = {
      sessionId: 's', revision: 1, state: 'ready', titleId: title.id, sourceGeneration: 1, seekGeneration: 1,
      positionSeconds: 0, durationSeconds: 600, paths: [], selectedPathId: 'primary', audioTracks: [],
      subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [], fallback: { state: 'unsupported' },
    } satisfies PlaybackPlan;
    const seconds = mode === 'mid-title' ? 120 : 600;
    const terminal = { ...initial, revision: 2, state: 'ended', positionSeconds: seconds, seekGeneration: 2 } satisfies PlaybackPlan;
    const pending = Promise.withResolvers<PlaybackPlan>();
    const sent = Promise.withResolvers<void>();
    const stream = Promise.withResolvers<(event: { data: string }) => Promise<void>>();
    let published: PlaybackPlan = initial;
    const eventFirst = mode === 'event' || mode === 'event-rejected';
    const adapter = {
      startPlayback: async () => initial,
      sessionSnapshot: async () => ({ plan: published, revision: published.revision, cursor: String(published.revision) }),
      command: () => { sent.resolve(); return pending.promise; },
      ...(eventFirst ? {
        streamViewerEvents: () => {},
        streamSession: (_id: string, _cursor: string, callback: (event: { data: string }) => Promise<void>, signal?: AbortSignal) => {
          stream.resolve(callback);
          return new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
        },
      } : {}),
    };
    const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (plan: PlaybackPlan) => plan }), negotiate: async () => {}, client: {} };
    const box = new StateBox({ playback: initialPlayback } as VelaState);
    const watched: boolean[] = [];
    const playback = new Playback(box, session as unknown as Session, value => { watched.push(value.finished); }, () => {});
    await playback.start(title);
    const result = playback.command('s', {
      kind: 'seek', positionSeconds: seconds, sourceGeneration: 1, seekGeneration: 1, idempotencyKey: 'seek',
    }, mode === 'engine' ? 'engine' : 'viewer');
    await sent.promise;
    published = terminal;
    if (mode === 'snapshot') {
      await playback.refresh('s');
      expect(box.get().playback.phase).toBe('ended');
    }
    if (eventFirst) {
      const receive = await stream.promise;
      await receive({ data: JSON.stringify({ sessionId: 's', type: 'ended', revision: 2, cursor: '2', reason: 'stopped' }) });
      expect(box.get().playback.phase).toBe('playing');
    }
    if (mode === 'event-rejected') pending.reject(new Error('Seek failed'));
    else pending.resolve(terminal);
    const finished = mode === 'reply' || mode === 'snapshot' || mode === 'event';
    expect(await result).toBe(finished);
    expect(box.get().playback.phase).toBe(finished ? 'ended' : 'failed');
    expect(watched).toEqual(finished ? [true] : []);
    await playback.stop();
  },
);

test('a server close while paused near the end still interrupts playback', async () => {
  await withServer(async ({ playback, box, end, watched }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'paused', position: 590, videoPresented: true });
    end('s1');
    expect(await playback.refresh('s1')).toBe(true);
    expect(box.get().playback).toMatchObject({ phase: 'failed', target: { ...title, positionSeconds: 590 } });
    expect(watched).toEqual([]);
  });
});

test('a paused seek into final credits stays paused while the new position is settling', async () => {
  await withServer(async ({ playback, box, end, watched }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'paused', position: 120, videoPresented: true, sourceGeneration: 1, seekGeneration: 1 });
    playback.snapshot({ sessionId: 's1', live: null, state: 'buffering', position: 550, sourceGeneration: 1, seekGeneration: 2 });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback).toMatchObject({ phase: 'failed', target: { ...title, positionSeconds: 550 } });
    expect(watched).toEqual([]);
  }, [{ kind: 'credits', startSeconds: 530, endSeconds: 600 }]);
});

test.each([undefined, false, true])('a terminal snapshot uses actual first-frame evidence: %s', async videoPresented => {
  await withServer(async ({ playback, box, end, watched, stops }) => {
    const target = { ...title, positionSeconds: 41 };
    await playback.start(target);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 125, videoPresented });
    end('s1');
    expect(await playback.refresh('s1')).toBe(true);
    expect(box.get().playback).toMatchObject({
      phase: 'failed', plan: null,
      errorCode: videoPresented ? 'playback_interrupted' : 'session_ended',
      target: videoPresented ? { ...target, positionSeconds: 125 } : target,
    });
    expect(watched).toEqual([]);
    expect(stops).toEqual([]);
  });
});

test('an unconfirmed live EOF shows the interrupted error', async () => {
  await withServer(async ({ playback, box, end, advance }) => {
    await playback.start(channel);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 30, videoPresented: true });
    await playback.observe('s1', { idempotencyKey: 'o', sourceGeneration: 1, seekGeneration: 1, sequence: 1, observedAt: '', positionSeconds: 30,
      state: 'ended', playableRanges: [], selectedPathId: 'primary' });
    end('s1');
    await advance(6000);
    expect(box.get().playback).toMatchObject({ phase: 'failed', errorCode: 'playback_interrupted' });
  });
});

test('a truncated disc EOF keeps its session id for the disc failure probe', async () => {
  await withServer(async ({ playback, box, discPlan, observed, end, advance, started, stops, watched }) => {
    await playback.attach(title, discPlan, 'disc');
    playback.snapshot({ sessionId: 'disc', live: null, state: 'playing', position: 41, videoPresented: true });
    const sample = { idempotencyKey: 'o', sourceGeneration: 1, seekGeneration: 1, sequence: 1, observedAt: '',
      state: 'ended', playableRanges: [], selectedPathId: 'primary' } as const;
    await playback.observe('disc', { ...sample, playableRanges: [], positionSeconds: 41 });
    expect(observed).toEqual([]);
    end('disc');
    await advance(6000);
    expect(box.get().playback).toMatchObject({ phase: 'failed', sessionId: 'disc', plan: null, errorCode: 'playback_interrupted' });
    expect(watched).toEqual([]);
    expect(started).toEqual([]);
    expect(stops).toEqual([]);
  });
});

test('disc playback cannot overwrite a nonzero resume marker with a zero clock from the menu transition', async () => {
  await withServer(async ({ playback, discPlan, observed }) => {
    await playback.attach(title, { ...discPlan, positionSeconds: 152 }, 'disc');
    const sample = { sourceGeneration: 1, seekGeneration: 1, observedAt: '', selectedPathId: 'primary', playableRanges: [] };
    let resume = 561;
    const report = async (positionSeconds: number, state: 'buffering' | 'playing' | 'paused', sequence: number) => {
      expect(await playback.observe('disc', { ...sample, idempotencyKey: `o${sequence}`, sequence, state, positionSeconds }))
        .toEqual({ accepted: true });
      await playback.flushObservation();
      resume = observed.at(-1) ?? resume;
    };
    await report(0, 'buffering', 1);
    await report(0, 'playing', 2);
    expect(resume).toBe(561);
    await report(154, 'playing', 3);
    await report(0, 'paused', 4);
    expect(resume).toBe(154);
    expect(observed).toEqual([154]);
    playback.detach('disc');
  });
});

test('an interrupted catch-up programme holds its latest cursor for Try again', async () => {
  await withServer(async ({ playback, box, end }) => {
    await playback.start(programme);
    playback.snapshot({ sessionId: 's1', live: null, state: 'paused', position: 125, videoPresented: true });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback).toMatchObject({ phase: 'failed', target: { ...programme, positionSeconds: 125 } });
  });
});

test('a short extra uses the engine runtime for completion before the EOF observation arrives', async () => {
  await withServer(async ({ playback, box, end, durations, reconciled, watched }) => {
    await playback.start({ kind: 'extra', id: 'trailer' });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 57, videoPresented: true, duration: 57.5, sourceGeneration: 1, seekGeneration: 1 });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback.phase).toBe('ended');
    await playback.stop();
    expect(durations).toEqual([]);
    expect(watched).toEqual([]);
    expect(reconciled).toEqual([]);
  });
});

test('Up Next persists completion for an episode whose server session already ended', async () => {
  await withServer(async ({ playback, end, scrobbled, stops, box, watched, reconciled }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 540, videoPresented: true });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback.phase).toBe('ended');
    await playback.stop({ completeEpisode: title.id });
    expect(scrobbled).toEqual([title.id]);
    expect(watched).toEqual([true, true]);
    expect(reconciled).toEqual([true, true]);
    expect(stops).toEqual([]);
  }, [{ kind: 'credits', startSeconds: 530, endSeconds: 600 }]);
});

test.each([undefined, false, true])('exhausted recovery retains the server end when Go Live is pending: %s', async deferred => {
  await withServer(async ({ playback, box, advance, end, rejectGoLive, stops, watched }) => {
    const target = deferred ? channel : audio;
    await playback.start(target);
    playback.recover('s1');
    await advance(1000);
    playback.recover('s2');
    await advance(2000);
    const current = box.get().playback.plan!;
    expect(current.sessionId).toBe('s3');
    playback.snapshot({ sessionId: 's3', live: null, state: 'playing', position: 125, videoPresented: true });
    if (deferred) {
      const retune = playback.liveTransport('s3', { kind: 'goLive' });
      await advance(0);
      playback.recover('s3', 'session ended during reconnect', undefined, false, { ...current, state: 'ended' });
      expect(box.get().playback.phase).toBe('playing');
      rejectGoLive();
      expect(await retune).toBe(false);
    } else {
      end('s3');
      await playback.refresh('s3');
    }
    await advance(0);
    expect(box.get().playback).toMatchObject({
      phase: 'failed', errorCode: 'playback_interrupted', target: deferred ? target : { ...target, positionSeconds: 125 },
    });
    expect(stops).toEqual(['s1', 's2']);
    expect(watched).toEqual([]);
  });
});

test('replacement sessions that end before a frame exhaust the recovery budget at the held cursor', async () => {
  await withServer(async ({ playback, box, end, advance, started, watched }) => {
    await playback.start({ ...title, positionSeconds: 41 });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 125, videoPresented: true });
    playback.recover('s1');
    expect(box.get().playback.target).toMatchObject({ ...title, positionSeconds: 125 });
    await advance(1000);

    for (const id of ['s2', 's3']) {
      expect(box.get().playback.sessionId).toBe(id);
      playback.snapshot({ sessionId: id, live: null, state: 'playing', position: 3, videoPresented: false });
      end(id);
      await playback.refresh(id);
      if (id === 's2') {
        expect(box.get().playback.phase).toBe('preparing');
        await advance(1000);
      }
    }

    expect(started).toEqual(['s1', 's2', 's3']);
    expect(box.get().playback).toMatchObject({
      phase: 'failed', errorCode: 'playback_interrupted', target: { ...title, positionSeconds: 125 },
    });
    expect(watched).toEqual([]);
    await playback.start(box.get().playback.target!);
    expect(box.get().playback.sessionId).toBe('s4');
    expect(box.get().playback.target).toMatchObject({ ...title, positionSeconds: 125 });
    end('s4');
    await playback.refresh('s4');
    expect(box.get().playback.errorCode).toBe('session_ended');
    await playback.stop();
  });
});

test.each([false, true])('radio server end after advancing audio: %s', async advanced => {
  await withServer(async ({ playback, box, end }) => {
    await playback.start(radio);
    const sample = { sessionId: 's1', live: null, videoPresented: false, state: 'playing' };
    playback.snapshot({ ...sample, position: 42 });
    playback.snapshot({ ...sample, position: advanced ? 43 : 42 });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback.errorCode).toBe(advanced ? 'playback_interrupted' : 'session_ended');
  }, undefined, 'audio');
});

test.each([programme, extra, channel])('a stopped replacement retries at the held cursor for $kind', async target => {
  await withServer(async ({ playback, box, end, advance }) => {
    await playback.start(target);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 30, videoPresented: true });
    playback.recover('s1');
    await advance(1000);
    end('s2');
    await playback.refresh('s2');
    expect(box.get().playback.phase).toBe('preparing');
    await advance(target.kind === 'channel' ? 2000 : 1000);
    end('s3');
    await playback.refresh('s3');
    expect(box.get().playback).toMatchObject({ errorCode: 'playback_interrupted',
      target: target.kind === 'channel' ? target : { ...target, positionSeconds: 30 } });
  });
});

test('an initial resume survives a playing snapshot before the first frame', async () => {
  await withServer(async ({ playback, box }) => {
    await playback.start({ ...title, positionSeconds: 51 });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 0, videoPresented: false });
    playback.recover('s1');
    expect(box.get().playback.target).toMatchObject({ positionSeconds: 51 });
  });
});

test('a preview that presented keeps its evidence when the watch view attaches', async () => {
  await withServer(async ({ playback, box, end }) => {
    await playback.start(channel);
    await playback.attach(channel, box.get().playback.plan!, undefined, true);
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback.errorCode).toBe('playback_interrupted');
  });
});
