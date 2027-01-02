import { expect, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import type { VelaState } from '../src/store';
import { initialPlayback, Playback, type PlaybackTarget } from '../src/store/playback';
import type { ResetKind, Session } from '../src/store/session';
import { StateBox } from '../src/store/state';
import type { PlaybackPlan, PlaybackRequest, SessionCommand } from '../src/wire';

const channel = { kind: 'channel', id: 'news' } as const;
const title = { kind: 'title', id: 'film' } as const;
const hour = 3_600_000;

function plan(sessionId: string, target: PlaybackTarget = channel): PlaybackPlan {
  return {
    sessionId, state: 'ready', revision: 1, sourceGeneration: 1, seekGeneration: 1,
    ...(target.kind === 'channel' ? { channelId: target.id, live: { mode: 'adaptive' } } : { titleId: target.id }),
    positionSeconds: 0, selectedPathId: 'video', audioTracks: [], subtitleTracks: [],
    selectedSubtitleTrackId: null, chapters: [], fallback: { state: 'unsupported' },
    paths: [{ id: 'video', kind: 'remux', transport: 'hls', mimeType: 'application/vnd.apple.mpegurl',
      qualities: [], boundaries: [], readiness: 'ready', url: 'https://example.test/live.m3u8' }],
  };
}

function refusal(cause: unknown, retryAfterSeconds?: unknown): VelaError {
  return new VelaError({
    class: 'source', code: 'source_unavailable', message: 'Unavailable', retry: { allowed: true },
    cause: cause as string, retryAfterSeconds: retryAfterSeconds as number,
  }, 503);
}

function fixture() {
  const { setTimeout: originalSet, clearTimeout: originalClear } = globalThis;
  const originalNow = Date.now;
  const timers = new Map<number, { time: number; fire: () => void }>();
  let time = 0, sequence = 0;
  Date.now = () => time;
  globalThis.setTimeout = ((fire: () => void, wait: number) => {
    timers.set(++sequence, { time: time + wait, fire });
    return sequence;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as typeof clearTimeout;
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const advance = async (ms: number) => {
    const until = time + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].time - b[1].time)[0];
      if (!next || next[1].time > until) break;
      timers.delete(next[0]);
      time = next[1].time;
      next[1].fire();
      await settle();
    }
    time = until;
  };

  const asks: { time: number; request: PlaybackRequest }[] = [];
  const stops: string[] = [];
  let startPlan = plan('old');
  let reply = (): PlaybackPlan | Promise<PlaybackPlan> => { throw refusal('source_silent'); };
  let emit: (event: { data: string }) => Promise<void>;
  let reset: (kind: ResetKind) => void;
  const adapter = {
    async startPlayback(request: PlaybackRequest) {
      asks.push({ time, request });
      const answer = await reply();
      startPlan = answer;
      return answer;
    },
    async command(id: string, command: SessionCommand) {
      if (command.kind === 'stop') stops.push(id);
      return { ...plan(id), state: 'ended' };
    },
    async sessionSnapshot() {
      return { plan: startPlan, revision: startPlan.revision, cursor: '1', publishedRanges: [] };
    },
    async streamSession(_id: string, _cursor: string, receive: typeof emit, signal: AbortSignal) {
      emit = receive;
      return new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    },
    async streamViewerEvents() {},

    async reportObservation() { return { accepted: true }; },
  };
  const session = {
    epoch: 0, client: {}, onReset(listener: typeof reset) { reset = listener; },
    ready: async () => ({ adapter, plan: (value: PlaybackPlan) => value }),
    negotiate: async () => {},
  };
  const box = new StateBox({ playback: initialPlayback, auth: { phase: 'signed-in' } } as VelaState);
  const playback = new Playback(box, session as unknown as Session, () => {}, () => {});
  return {
    playback, asks, stops, advance, settle,
    state: () => box.get().playback,
    answer: (next: typeof reply) => { reply = next; },
    reset: (kind: ResetKind) => { session.epoch++; reset(kind); },
    async watch(target = channel as PlaybackTarget, options: { presented?: boolean; facts?: Partial<PlaybackPlan>; owned?: (p: PlaybackPlan) => void } = {}) {
      startPlan = { ...plan('old', target), ...options.facts };
      await playback.attach(target, startPlan, undefined, false, options.owned && { takeReplacement: options.owned });
      await settle();
      if (options.presented !== false) {
        playback.snapshot({ sessionId: 'old', live: null, position: 92, videoPresented: true, state: 'playing' });
      }
    },
    async end(cause: unknown, byPlan = false) {
      await emit({ data: JSON.stringify({
        cursor: '2', revision: 2, sessionId: 'old',
        ...(byPlan ? { type: 'plan', plan: { ...startPlan, revision: 2, state: 'ended', endReason: 'stopped', cause } }
          : { type: 'ended', reason: 'stopped', cause }),
      }) });
    },
    async restore() {
      try { await playback.stop(); }
      finally {
        Date.now = originalNow;
        globalThis.setTimeout = originalSet;
        globalThis.clearTimeout = originalClear;
      }
    },
  };
}

type Fixture = ReturnType<typeof fixture>;
async function withPlayback(run: (h: Fixture) => Promise<void>) {
  const h = fixture();
  try { await run(h); }
  finally { await h.restore(); }
}

async function interrupt(h: Fixture) {
  await h.watch();
  await h.end('source_silent');
  await h.advance(5000);
  expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'playback_interrupted', retryAfterSeconds: 0 });
}

test('three live-edge starts precede the unchanged error, then asks recur every 30 seconds for one hour', async () => {
  await withPlayback(async h => {
    await h.watch();
    await h.end('source_silent');
    await h.advance(4999);
    expect(h.asks.map(ask => ask.time)).toEqual([1000, 3000]);
    expect(h.state().phase).toBe('preparing');
    await h.advance(1);
    const screen = h.state();
    expect(screen).toMatchObject({ phase: 'failed', errorCode: 'playback_interrupted', error: '', retryAfterSeconds: 0, plan: null });
    expect(h.asks.map(ask => ask.time)).toEqual([1000, 3000, 5000]);
    for (let i = 0; i < 119; i++) {
      await h.advance(29_999);
      expect(h.asks).toHaveLength(3 + i);
      await h.advance(1);
      expect(h.asks).toHaveLength(4 + i);
      expect(h.state()).toBe(screen);
    }
    expect(h.asks.every(({ request }) => request.channelId === channel.id && request.positionSeconds === undefined)).toBe(true);
    expect(new Set(h.asks.map(({ request }) => request.idempotencyKey)).size).toBe(122);
    await h.advance(hour);
    expect(h.asks).toHaveLength(122);
    expect(h.state()).toBe(screen);
  });
});

test('a playable quick reply resumes full-screen channel playback and goes to its owner', async () => {
  await withPlayback(async h => {
    const transferred: PlaybackPlan[] = [];
    await h.watch(channel, { owned: p => transferred.push(p) });
    h.answer(() => plan('live'));
    await h.end('source_silent', true);
    await h.advance(1000);
    expect(h.state()).toMatchObject({ phase: 'playing', sessionId: 'live' });
    expect(transferred.map(p => p.sessionId)).toEqual(['live']);
    await h.advance(5000);
    expect(h.asks).toHaveLength(1);
  });
});

test('the error stays in place until a playable reply arrives, and waits are counted from the answer', async () => {
  await withPlayback(async h => {
    await interrupt(h);
    const screen = h.state();
    const pending = Promise.withResolvers<PlaybackPlan>();
    h.answer(() => pending.promise);
    await h.advance(100_000);
    expect(h.asks).toHaveLength(4);
    expect(h.state()).toBe(screen);
    pending.resolve({ ...plan('unplayable'), paths: [] });
    await h.settle();
    expect(h.stops).toEqual(['unplayable']);
    expect(h.state()).toBe(screen);
    h.answer(() => plan('back'));
    await h.advance(29_999);
    expect(h.asks).toHaveLength(4);
    await h.advance(1);
    expect(h.asks).toHaveLength(5);
    expect(h.state()).toMatchObject({ phase: 'playing', sessionId: 'back', errorCode: '', plan: { positionSeconds: 0 } });
  });
});

test('foregrounding asks once immediately, including after a quick attempt was paused', async () => {
  await withPlayback(async h => {
    await h.watch();
    await h.end('source_silent');
    h.playback.setViewerVisible(false);
    await h.advance(60_000);
    expect(h.asks).toHaveLength(0);
    h.playback.setViewerVisible(true);
    await h.advance(0);
    expect(h.asks.map(ask => ask.time)).toEqual([60_000]);
    await h.advance(4000);
    const screen = h.state();
    h.playback.setViewerVisible(false);
    await h.advance(60_000);
    expect(h.asks).toHaveLength(3);
    h.playback.setViewerVisible(true);
    h.playback.setViewerVisible(true);
    await h.advance(0);
    expect(h.asks).toHaveLength(4);
    expect(h.asks.at(-1)?.time).toBe(124_000);
    await h.advance(30_000);
    expect(h.asks).toHaveLength(5);
    expect(h.state()).toBe(screen);
    h.playback.setViewerVisible(false);
    await h.advance(hour);
    h.playback.setViewerVisible(true);
    await h.advance(30_000);
    expect(h.asks).toHaveLength(5);
  });
});

test('a refusal can name the next wait, and a transport failure or malformed wait uses 30 seconds', async () => {
  await withPlayback(async h => {
    await interrupt(h);
    h.answer(() => { throw refusal('source_silent', 12); });
    await h.advance(30_000);
    h.answer(() => { throw refusal('source_silent', '2'); });
    await h.advance(12_000);
    h.answer(() => { throw new TypeError('Network request failed'); });
    await h.advance(30_000);
    h.answer(() => { throw new VelaError({ class: 'transient', code: 'http_502', message: 'Bad gateway', retry: { allowed: true } }, 502); });
    await h.advance(30_000);
    h.answer(() => { throw refusal('source_silent', 7200); });
    await h.advance(hour * 2);
    expect(h.asks.map(ask => ask.time)).toEqual([1000, 3000, 5000, 35_000, 47_000, 77_000, 107_000, 137_000]);
  });
});

test.each([
  ['limit', 'limit'], ['permission', 'permission'], ['channel gone', 'channel_gone'],
  ['unknown', 'unknown'], ['missing', undefined], ['wrong type', 12],
])('a %s refusal cause ends the schedule', async (_name, cause) => {
  await withPlayback(async h => {
    await interrupt(h);
    const screen = h.state();
    h.answer(() => { throw refusal(cause); });
    await h.advance(hour);
    expect(h.asks).toHaveLength(4);
    expect(h.state()).toBe(screen);
  });
});

const ordinaryEnds: [string, PlaybackTarget, unknown, Parameters<Fixture['watch']>[1]][] = [
  ['missing cause', channel, undefined, {}],
  ['another cause', channel, 'limit', {}],
  ['wrong type', channel, { code: 'source_silent' }, {}],
  ['before a picture', channel, 'source_silent', { presented: false }],
  ['title', title, 'source_silent', {}],
  ['catch-up', { kind: 'programme', id: 'archive', channelId: 'news' }, 'source_silent', {}],
  ['start-over', channel, 'source_silent', { facts: { live: { mode: 'startOver' } } }],
  ['library live', { kind: 'library-live', id: 'item', libraryId: 'library' }, 'source_silent', {}],
  ['preview', channel, 'source_silent', { facts: { purpose: 'preview' } }],
  ['audio', channel, 'source_silent', { facts: { media: 'audio' } }],
];
test.each(ordinaryEnds)('%s follows the ordinary server-end path', async (_label, target, cause, options) => {
  await withPlayback(async h => {
    await h.watch(target, options);
    await h.end(cause);
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: options?.presented === false ? 'session_ended' : 'playback_interrupted' });
    await h.advance(hour);
    expect(h.asks).toHaveLength(0);
  });
});

test.each([
  ['failure-screen actions', h => h.playback.cancelSilentSource(channel.id), 0],
  ['lose player focus', h => h.playback.watchChannel(channel.id)(), 0],
  ['unload the page', h => h.playback.stopOnUnload(() => {}), 0],
  ['leave an owned player', h => h.playback.detach('old'), 0],
  ['stop or close', h => h.playback.stop(), 0],
  ['sign-out or viewer/profile change', h => h.reset('session'), 0],
  ['server change', h => h.reset('server'), 0],
  ['Try again', h => h.playback.start(channel), 1],
  ['start another title', h => h.playback.start(title), 1],
  ['start another owned channel', h => h.playback.server.startPlayback({ channelId: 'sports', client: {} as PlaybackRequest['client'], idempotencyKey: 'sports' }), 1],
] satisfies [string, (h: Fixture) => unknown, number][])('%s ends further asks', async (_label, cancel, manualStarts) => {
  await withPlayback(async h => {
    await interrupt(h);
    const pending = Promise.withResolvers<PlaybackPlan>();
    h.answer(() => pending.promise);
    await h.advance(30_000);
    h.answer(() => plan('manual'));
    await cancel(h);
    pending.resolve(plan('late'));
    await h.settle();
    expect(h.stops).toContain('late');
    expect(h.state().sessionId).not.toBe('late');
    for (let second = 1; second <= 60; second++) {
      if (h.state().sessionId === 'manual') {
        h.playback.snapshot({ sessionId: 'manual', live: null, position: second, videoPresented: true, state: 'playing' });
      }
      await h.advance(1000);
    }
    expect(h.asks).toHaveLength(4 + manualStarts);
  });
});

test('a reply received beyond the deadline is stopped and the interruption screen stays put', async () => {
  await withPlayback(async h => {
    await interrupt(h);
    const screen = h.state();
    const pending = Promise.withResolvers<PlaybackPlan>();
    h.answer(() => pending.promise);
    await h.advance(hour);
    expect(h.asks).toHaveLength(4);
    pending.resolve(plan('too-late'));
    await h.settle();
    expect(h.stops).toEqual(['too-late']);
    expect(h.state()).toBe(screen);
  });
});

test('a watch left before the silent end takes the ordinary server-end path', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.playback.watchChannel(channel.id)();
    await h.end('source_silent');
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'playback_interrupted' });
    await h.advance(hour);
    expect(h.asks).toHaveLength(0);
  });
});

test('a different refusal on the first quick attempt shows the interruption and ends recovery', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.answer(() => { throw refusal('permission'); });
    await h.end('source_silent');
    await h.advance(1000);
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'playback_interrupted' });
    await h.advance(hour);
    expect(h.asks).toHaveLength(1);
  });
});

test('the live picture ladder owns a buffered stall and carries its budget through an owned replacement', async () => {
  await withPlayback(async h => {
    const movements: string[] = [];
    const taken: PlaybackPlan[] = [];
    await h.watch(channel, { owned: next => taken.push(next) });
    h.answer(() => plan('replacement'));
    const disconnect = h.playback.onLivePictureRecovery('old', action => movements.push(action.step));
    for (let sec = 0; sec <= 18; sec++) {
      h.playback.snapshot({ sessionId: 'old', live: null, position: 92, state: sec % 2 ? 'buffering' : 'playing',
        bufferAheadSeconds: 10 + sec % 3, videoPresented: true });
      if (sec === 7) expect(h.playback.recover('old')).toBe(false);
      if (sec < 18) await h.advance(1000);
    }
    expect(movements).toEqual(['seek', 'reopen']);
    expect(h.state()).toMatchObject({ phase: 'playing', reconnectingPicture: true });
    await h.advance(1000);
    expect(h.asks.map(ask => ask.time)).toEqual([19000]);
    expect(h.stops).toEqual(['old']);
    expect(taken.map(next => next.sessionId)).toEqual(['replacement']);
    disconnect();
    h.playback.detach('old');
    await h.playback.attach(channel, taken[0]!);
    const disconnectReplacement = h.playback.onLivePictureRecovery('replacement', action => movements.push(action.step));
    for (let sec = 0; sec <= 12; sec++) {
      h.playback.snapshot({ sessionId: 'replacement', live: null, position: 0, state: 'loading', videoPresented: false });
      if (sec < 12) await h.advance(1000);
    }
    expect(h.state()).toMatchObject({ phase: 'playing', reconnectingPicture: true });
    expect(movements).toEqual(['seek', 'reopen']);
    await h.advance(14_999);
    expect(h.asks).toHaveLength(1);
    disconnectReplacement();
  });
});

test('a server-ended source_silent notice supersedes a seek already issued by the picture ladder', async () => {
  await withPlayback(async h => {
    await h.watch();
    const movements: string[] = [];
    const disconnect = h.playback.onLivePictureRecovery('old', action => movements.push(action.step));
    for (let sec = 0; sec <= 6; sec++) {
      h.playback.snapshot({ sessionId: 'old', live: null, position: 92, state: 'buffering',
        bufferAheadSeconds: 10, videoPresented: true });
      if (sec < 6) await h.advance(1000);
    }
    expect(movements).toEqual(['seek']);
    await h.end('source_silent');
    await h.advance(5000);
    expect(h.asks.map(ask => ask.time)).toEqual([7000, 9000, 11000]);
    expect(h.state().errorCode).toBe('playback_interrupted');
    expect(movements).toEqual(['seek']);
    disconnect();
  });
});

test('a queued live-picture replacement waits while the viewer is away', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.answer(() => plan('replacement'));
    const disconnect = h.playback.onLivePictureRecovery('old', () => {});
    for (let sec = 0; sec <= 18; sec++) {
      h.playback.snapshot({ sessionId: 'old', live: null, position: 92, state: 'playing', bufferAheadSeconds: 10 });
      if (sec < 18) await h.advance(1000);
    }
    h.playback.setViewerVisible(false);
    await h.advance(12000);
    expect(h.asks).toEqual([]);
    expect(h.stops).toEqual([]);
    h.playback.setViewerVisible(true);
    await h.advance(0);
    expect(h.asks.map(ask => ask.time)).toEqual([30000]);
    expect(h.stops).toEqual(['old']);
    disconnect();
  });
});

test.each(['seek', 'reopen'] as const)('a terminal failure during %s keeps a deadline without another host report', async step => {
  await withPlayback(async h => {
    await h.watch();
    const movements: string[] = [];
    const disconnect = h.playback.onLivePictureRecovery('old', action => movements.push(action.step));
    h.answer(() => plan('replacement'));
    const lastSecond = step === 'seek' ? 6 : 12;
    for (let sec = 0; sec <= lastSecond; sec++) {
      h.playback.snapshot({ sessionId: 'old', live: null, position: 92, state: 'playing', bufferAheadSeconds: 10 });
      if (sec < lastSecond) await h.advance(1000);
    }
    expect(movements.at(-1)).toBe(step);
    await h.advance(1000);
    h.playback.snapshot({ sessionId: 'old', live: null, state: 'failed' });
    expect(h.playback.recover('old')).toBe(false);
    await h.advance((19 - (lastSecond + 1)) * 1000);
    expect(movements).toEqual(['seek', 'reopen']);
    expect(h.asks.map(ask => ask.time)).toEqual([19000]);
    expect(h.stops).toEqual(['old']);
    expect(h.state().sessionId).toBe('replacement');
    disconnect();
  });
});

test.each([
  ['42-second blackout', 60, true],
  ['hour-long blackout', 3600, false],
  ['leaving during backoff', 250, false],
] as const)('%s uses the bounded live-picture policy', async (name, duration, returns) => {
  await withPlayback(async h => {
    const actions: string[] = [];
    const requests = new Set<string>();
    let tuned = 'old';
    let disconnect: (() => void) | undefined;
    await h.watch();
    const reportTo = (id: string) => {
      disconnect?.();
      tuned = id;
      disconnect = h.playback.onLivePictureRecovery(id, action => actions.push(action.step));
    };
    reportTo(tuned);
    h.answer(() => {
      const { request } = h.asks.at(-1)!;
      requests.add(request.idempotencyKey);
      const stopped = tuned;
      expect(h.stops.at(-1)).toBe(stopped);
      return plan('retry-' + h.asks.length);
    });
    for (let second = 0; second <= duration; second++) {
      const sessionId = h.state().plan?.sessionId;
      if (sessionId && sessionId !== tuned) reportTo(sessionId);
      const frames = second <= 5 ? second * 60 : returns && second >= 47 ? (second - 46) * 60 : 0;
      if (sessionId) h.playback.snapshot({ sessionId, live: null, position: second, state: 'playing',
        bufferAheadSeconds: 10, receivedMediaBytes: second * 4096, videoPresented: frames > 0, presentedFrames: frames });
      // Picture returns at 47 s: the message goes with the first movement, not after ten healthy seconds.
      if (returns && second === 45) expect(h.state().reconnectingPicture).toBe(true);
      if (returns && second >= 49) expect(h.state().reconnectingPicture).toBe(false);
      if (second === 44 && name === 'leaving during backoff') await h.playback.stop();
      await h.advance(1000);
    }
    expect(h.asks).toHaveLength(name === 'hour-long blackout' ? 5 : 1);
    expect(requests.size).toBe(h.asks.length);
    expect(actions.filter(step => step === 'reopen')).toHaveLength(1);
    expect(h.stops).toHaveLength(name === 'leaving during backoff' ? 2 : h.asks.length);
    if (returns) expect(h.state()).toMatchObject({ phase: 'playing', reconnectingPicture: false });
    if (name === 'hour-long blackout') {
      expect(h.state()).toMatchObject({ phase: 'playing', reconnectingPicture: true });
      expect(actions.filter(step => step === 'seek').length).toBeGreaterThan(100);
      expect(h.asks.map(ask => ask.time)).toEqual([28000, 55000, 112000, 244000, 556000]);
      expect(h.playback.retryFrozenPicture()).toBe(true);
      await h.advance(0);
      expect(h.asks).toHaveLength(6); // An explicit press after the hour still works.
      expect(h.state().sessionId).toBe('retry-6');
    }
    if (name === 'leaving during backoff') expect(h.state().phase).toBe('idle');
    disconnect?.();
  });
});

test('a pause while the picture returns shows the paused player, and playing again ends at a picture', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.answer(() => plan('replacement'));
    const disconnect = h.playback.onLivePictureRecovery('old', () => {});
    const report = (position: number, state: 'playing' | 'paused', frames: number) => h.playback.snapshot({
      sessionId: 'old', live: null, position, state, bufferAheadSeconds: 10, videoPresented: true, presentedFrames: frames });
    for (let sec = 0; sec < 18; sec++) {
      report(92, 'playing', 100);
      await h.advance(1000);
    }
    report(92, 'playing', 100);
    expect(h.state().reconnectingPicture).toBe(true);
    // The picture comes back in the moment the viewer presses OK.
    report(93, 'paused', 130);
    expect(h.state().reconnectingPicture).toBe(false);
    for (let sec = 0; sec < 60; sec++) {
      await h.advance(1000);
      report(93, 'paused', 130);
    }
    expect(h.state().reconnectingPicture).toBe(false);
    for (let sec = 1; sec <= 20; sec++) {
      report(93 + sec, 'playing', 130 + sec * 30);
      expect(h.state().reconnectingPicture).toBe(false);
      await h.advance(1000);
    }
    expect(h.state().sessionId).toBe('old');
    disconnect();
  });
});

test('the reconnecting message returns when playing again brings no picture', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.answer(() => plan('replacement'));
    const disconnect = h.playback.onLivePictureRecovery('old', () => {});
    const report = (state: 'playing' | 'paused') => h.playback.snapshot({
      sessionId: 'old', live: null, position: 92, state, bufferAheadSeconds: 10, videoPresented: true, presentedFrames: 100 });
    for (let sec = 0; sec <= 18; sec++) {
      report('playing');
      if (sec < 18) await h.advance(1000);
    }
    report('paused');
    expect(h.state().reconnectingPicture).toBe(false);
    await h.advance(10_000);
    expect(h.asks).toHaveLength(0);
    report('playing');
    expect(h.state().reconnectingPicture).toBe(false);
    await h.advance(2000);
    report('playing');
    expect(h.state().sessionId).toBe('old');
    await h.advance(1000);
    if (h.state().sessionId === 'old') report('playing');
    expect(h.state().reconnectingPicture || h.asks.length > 0).toBe(true);
    await h.advance(3000);
    expect(h.state().sessionId).toBe('replacement');
    await h.advance(0);
    disconnect();
  });
});

test('leaving a frozen watch during a replacement start stops its late session', async () => {
  await withPlayback(async h => {
    await h.watch();
    const reply = Promise.withResolvers<PlaybackPlan>();
    h.answer(() => reply.promise);
    const disconnect = h.playback.onLivePictureRecovery('old', () => {});
    for (let sec = 0; sec <= 18; sec++) {
      h.playback.snapshot({ sessionId: 'old', live: null, position: 92, state: 'playing', bufferAheadSeconds: 10 });
      await h.advance(1000);
    }
    expect(h.asks).toHaveLength(1);
    expect(h.stops).toEqual(['old']);
    await h.playback.stop();
    reply.resolve(plan('late'));
    await h.settle();
    await h.advance(hour);
    expect(h.stops).toEqual(['old', 'late']);
    expect(h.asks).toHaveLength(1);
    expect(h.state().phase).toBe('idle');
    disconnect();
  });
});

const unanswered = () => { throw new TypeError('Network request failed'); };
const starting = () => { throw new VelaError({ class: 'source', code: 'live_tv_worker_unavailable', message: 'Live TV is starting', retry: { allowed: false } }, 503); };

test('a channel plays again by itself when the server answers after an outage longer than the restarts', async () => {
  await withPlayback(async h => {
    const taken: string[] = [];
    await h.watch(channel, { owned: plan => taken.push(plan.sessionId) });
    h.answer(unanswered);
    h.playback.recover('old', 'connection lost');
    await h.advance(20_000);
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'playback_stalled', retryAfterSeconds: 0 });
    await h.advance(50_000);
    expect(h.state().phase).toBe('failed');
    // The server is back, but its Live TV needs a moment longer.
    h.answer(starting);
    await h.advance(12_000);
    expect(h.state().phase).toBe('failed');
    h.answer(() => plan('back'));
    await h.advance(10_000);
    expect(h.state()).toMatchObject({ phase: 'playing', sessionId: 'back', errorCode: '' });
    expect(taken).toEqual(['back']);
    const asked = h.asks.length;
    for (let second = 1; second <= 60; second++) {
      h.playback.snapshot({ sessionId: 'back', live: null, position: second, videoPresented: true, state: 'playing' });
      await h.advance(1_000);
    }
    expect(h.asks).toHaveLength(asked);
  });
});

test('Live TV still starting after a short outage does not end the channel', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.answer(unanswered);
    h.playback.recover('old', 'connection lost');
    await h.advance(3_500);
    h.answer(starting);
    await h.advance(4_000);
    expect(h.state().phase).toBe('preparing');
    h.answer(() => plan('back'));
    await h.advance(2_000);
    expect(h.state()).toMatchObject({ phase: 'playing', sessionId: 'back' });
  });
});

test('after an outage the channel is no longer asked for once it is left, or refused for good', async () => {
  for (const leave of [true, false]) await withPlayback(async h => {
    const left = h.playback.watchChannel('news');
    await h.watch();
    h.answer(unanswered);
    h.playback.recover('old', 'connection lost');
    await h.advance(30_000);
    if (leave) left();
    else h.answer(() => { throw new VelaError({ class: 'source', code: 'channel_unavailable', message: 'Unavailable', retry: { allowed: false } }, 409); });
    await h.advance(11_000);
    const asked = h.asks.length;
    await h.advance(120_000);
    expect(h.asks).toHaveLength(asked);
    expect(h.state().phase).toBe('failed');
  });
});

test('a channel that has played all its source published waits for a gap, and is opened again when it lasts', async () => {
  for (const gap of [25, 60]) await withPlayback(async h => {
    const actions: string[] = [];
    await h.watch();
    const disconnect = h.playback.onLivePictureRecovery('old', action => actions.push(action.step));
    h.answer(() => plan('again'));
    for (let second = 0; second < 66; second++) {
      const waiting = second >= 32 && second < 20 + gap;
      const edge = second < 20 ? second : second < 20 + gap ? 20 : second;
      const position = second < 32 ? second : waiting ? 32 : second - gap + 12;
      if (h.state().sessionId === 'old') h.playback.snapshot({ sessionId: 'old', position, state: waiting ? 'buffering' : 'playing',
        bufferAheadSeconds: Math.max(0, edge + 12 - position), videoPresented: true, presentedFrames: position * 60,
        live: { edgeSeconds: edge, windowStartSeconds: -100, edgeSource: 'seekable', canCatchUp: false, delivery: 'available' } } as never);
      await h.advance(1000);
    }
    expect(actions).toEqual([]);
    expect(h.asks.map(ask => ask.time)).toEqual(gap === 25 ? [] : [63_000]);
    disconnect();
  });
});

test('a channel whose player failed through every restart plays again by itself', async () => {
  await withPlayback(async h => {
    let session = 0;
    await h.watch();
    h.answer(() => plan(`try-${++session}`));
    h.playback.recover('old', 'failed');
    for (let second = 0; second < 30 && h.state().phase !== 'failed'; second++) {
      await h.advance(1_000);
      if (h.state().phase === 'playing') h.playback.recover(h.state().sessionId, 'failed');
    }
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'playback_stalled' });
    await h.advance(12_000);
    expect(h.state()).toMatchObject({ phase: 'playing', sessionId: `try-${session}`, errorCode: '' });
  });
});

test('a film keeps its error and Try again after a long outage', async () => {
  await withPlayback(async h => {
    await h.watch(title);
    h.answer(unanswered);
    h.playback.recover('old', 'connection lost');
    await h.advance(120_000);
    expect(h.state().phase).toBe('failed');
    const asked = h.asks.length;
    await h.advance(600_000);
    expect(h.asks).toHaveLength(asked);
  });
});

test('Live TV still starting as the first answer after an outage shows at once and the channel returns', async () => {
  for (const allowed of [false, true]) await withPlayback(async h => {
    await h.watch();
    h.answer(() => { throw new VelaError({ class: 'source', code: 'live_tv_worker_unavailable', message: 'Live TV is starting', retry: { allowed, maxAttempts: 2 } }, 503); });
    h.playback.recover('old', 'connection lost');
    await h.advance(2_000);
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'live_tv_worker_unavailable' });
    await h.advance(30_000);
    expect(h.state().phase).toBe('failed');
    h.answer(() => plan('back'));
    await h.advance(10_000);
    expect(h.state()).toMatchObject({ phase: 'playing', sessionId: 'back', errorCode: '' });
  });
});

test('a channel with no free line is not asked for again by itself', async () => {
  await withPlayback(async h => {
    await h.watch();
    h.answer(() => { throw new VelaError({ class: 'capacity', code: 'provider_busy', message: 'In use', retry: { allowed: false } }, 503); });
    h.playback.recover('old', 'connection lost');
    await h.advance(2_000);
    const asked = h.asks.length;
    await h.advance(120_000);
    expect(h.asks).toHaveLength(asked);
    expect(h.state()).toMatchObject({ phase: 'failed', errorCode: 'provider_busy' });
  });
});
