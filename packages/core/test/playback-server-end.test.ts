import { expect, test } from 'bun:test';
import { Playback, initialPlayback, type PlaybackTarget } from '../src/store/playback';
import { serverEnd } from '../src/store/server-end';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { PlaybackPlan } from '../src/wire';

const channel: PlaybackTarget = { kind: 'channel', id: 'news' };
const title: PlaybackTarget = { kind: 'title', id: 'film' };

test('a video server end needs EOF, final credits or a position in the last 3%', () => {
  const plan = { durationSeconds: 600, endReason: 'stopped' } as PlaybackPlan;
  const sample = { playerEnded: false, paused: false, position: 120, duration: 600 };
  expect(serverEnd(title, plan, sample)).toBe('stopped');
  expect(serverEnd(title, plan, { ...sample, position: 581 })).toBe('stopped');
  expect(serverEnd(title, plan, { ...sample, position: 582 })).toBe('finished');
  expect(serverEnd(title, plan, { ...sample, position: 599, paused: true })).toBe('stopped');
  expect(serverEnd(title, plan, { ...sample, playerEnded: true, position: 599 })).toBe('finished');
  expect(serverEnd(title, plan, { ...sample, duration: undefined })).toBe('stopped');
  expect(serverEnd(title, { ...plan, endReason: 'finished' }, sample)).toBe('finished');
  expect(serverEnd(channel, plan, { ...sample, position: 599 })).toBe('stopped');
  expect(serverEnd(channel, plan, { ...sample, playerEnded: true, duration: undefined })).toBe('finished');
  const credits = { kind: 'credits' as const, startSeconds: 540, endSeconds: 570, final: true };
  const preview = { kind: 'preview' as const, startSeconds: 575, endSeconds: 600 };
  const marked = { ...plan, markers: [credits, preview] };
  expect(serverEnd(title, marked, { ...sample, position: 545 })).toBe('finished');
  expect(serverEnd(title, marked, { ...sample, position: 578 })).toBe('finished');
});

test.each([false, true])('the engine reached EOF short of metadata (paused: %s)', paused => {
  const plan = { durationSeconds: 600, endReason: 'stopped' } as PlaybackPlan;
  expect(serverEnd(title, plan, { playerEnded: true, paused, position: 560, duration: 600 })).toBe('finished');
});

const programme: PlaybackTarget = { kind: 'programme', id: 'news-at-six', channelId: 'news', from: 'start' };

test('an explicit completion finishes a Start Over archive', () => {
  const plan = { live: { mode: 'startOver' }, endReason: 'completed' } as PlaybackPlan;
  expect(serverEnd(programme, plan, { playerEnded: false, paused: false, position: 120 })).toBe('finished');
});

/** A Playback over a fake polling server on a fake clock; `end` makes the server report a session ended. */
async function withServer(run: (h: { playback: Playback; box: StateBox<VelaState>; end: (id: string) => void; discPlan: PlaybackPlan; observed: number[]; started: string[]; stops: string[]; watched: boolean[]; durations: (number | undefined)[]; scrobbled: string[]; advance: (ms: number) => Promise<void> }) => Promise<void>, markers?: PlaybackPlan['markers']) {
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
    const plan = (id: string) => ({ sessionId: id, revision: ended.has(id) ? 2 : 1, state: ended.has(id) ? 'ended' : 'playing',
      ...(target.kind === 'channel' ? { channelId: target.id, live: {} } : target.kind === 'extra' ? { extraId: target.id, titleId: title.id, durationSeconds: 60 } : { titleId: target.id, durationSeconds: 600, markers }),
      positionSeconds: 0, audioTracks: [], subtitleTracks: [], paths: [], sourceGeneration: 1, seekGeneration: 1 } as unknown as PlaybackPlan);
    const discPlan = { ...plan('disc'), titleId: title.id, channelId: undefined, live: undefined, durationSeconds: 600 };
    const observed: number[] = [];
    const adapter = {
      startPlayback: async (request: { titleId?: string; extraId?: string; programmeId?: string }) => { target = request.extraId ? { kind: 'extra', id: request.extraId } : request.programmeId ? programme : request.titleId ? title : channel; const id = `s${++sessions}`; started.push(id); return plan(id); },
      sessionSnapshot: async (id: string) => ({ plan: id === 'disc' ? { ...discPlan, state: plan(id).state, revision: plan(id).revision } : plan(id) }),
      command: async (id: string, c: { kind: string }) => { if (c.kind === 'stop') stops.push(id); return plan(id); },
      reportObservation: async (_id: string, sample: { positionSeconds: number }) => {
        observed.push(sample.positionSeconds);
        return { accepted: true };
      },
      titleActions: async () => [],
      setTitleWatch: async (id: string, request: { played: boolean }) => { if (request.played) scrobbled.push(id); },
      detail: async () => ({ title: {} }),
    };
    const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (p: PlaybackPlan) => p }), negotiate: async () => {}, key: () => 'key', client: {} };
    const box = new StateBox({ playback: initialPlayback, auth: { phase: 'signed-in' } } as VelaState);
    const watched: boolean[] = [];
    const durations: (number | undefined)[] = [];
    const playback = new Playback(box, session as unknown as Session, result => { watched.push(result.finished); durations.push(result.durationSeconds); }, () => {});
    await run({ playback, box, discPlan, observed, end: id => ended.add(id), started, stops, watched, durations, scrobbled, advance });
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
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 125 });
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
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 590 });
    end('s1');
    await advance(6000);
    expect(box.get().playback.phase).toBe('ended');
    expect(watched).toEqual([true]);
  });
});

test('a server close while paused near the end still interrupts playback', async () => {
  await withServer(async ({ playback, box, end, watched }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'paused', position: 590 });
    end('s1');
    expect(await playback.refresh('s1')).toBe(true);
    expect(box.get().playback).toMatchObject({ phase: 'failed', target: { ...title, positionSeconds: 590 } });
    expect(watched).toEqual([]);
  });
});

test('a live stream the player played to its end finishes', async () => {
  await withServer(async ({ playback, box, end, advance }) => {
    await playback.start(channel);
    await playback.observe('s1', { idempotencyKey: 'o', sourceGeneration: 1, seekGeneration: 1, sequence: 1, observedAt: '', positionSeconds: 30,
      state: 'ended', playableRanges: [], selectedPathId: 'primary' });
    end('s1');
    await advance(6000);
    expect(box.get().playback.phase).toBe('ended');
  });
});

test('a disc-owned rendition EOF waits for the VM and its server end leaves the disc in charge', async () => {
  await withServer(async ({ playback, box, discPlan, observed, end, advance, started, stops, watched }) => {
    await playback.attach(title, discPlan, 'disc');
    const sample = { idempotencyKey: 'o', sourceGeneration: 1, seekGeneration: 1, sequence: 1, observedAt: '',
      state: 'ended', playableRanges: [], selectedPathId: 'primary' } as const;
    await playback.observe('disc', { ...sample, playableRanges: [], positionSeconds: 41 });
    expect(observed).toEqual([]);
    end('disc');
    await advance(6000);
    expect(box.get().playback).toMatchObject({ phase: 'ended', sessionId: 'disc', plan: { state: 'ended' } });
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
    playback.snapshot({ sessionId: 's1', live: null, state: 'paused', position: 125 });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback).toMatchObject({ phase: 'failed', target: { ...programme, positionSeconds: 125 } });
  });
});

test('a short extra uses the engine runtime for completion before the EOF observation arrives', async () => {
  await withServer(async ({ playback, box, end, durations }) => {
    await playback.start({ kind: 'extra', id: 'trailer' });
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 57, duration: 57.5, sourceGeneration: 1, seekGeneration: 1 });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback.phase).toBe('ended');
    expect(durations).toEqual([57.5]);
  });
});

test('Up Next persists completion for an episode whose server session already ended', async () => {
  await withServer(async ({ playback, end, scrobbled, stops, box }) => {
    await playback.start(title);
    playback.snapshot({ sessionId: 's1', live: null, state: 'playing', position: 540 });
    end('s1');
    await playback.refresh('s1');
    expect(box.get().playback.phase).toBe('ended');
    await playback.stop({ completeEpisode: title.id });
    expect(scrobbled).toEqual([title.id]);
    expect(stops).toEqual([]);
  }, [{ kind: 'credits', startSeconds: 530, endSeconds: 600 }]);
});
