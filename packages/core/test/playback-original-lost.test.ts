import { expect, jest, mock, test } from 'bun:test';
import { Playback, initialPlayback } from '../src/store/playback';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { PlaybackPlan } from '../src/wire';

const plan = (generation: number, extra: Partial<PlaybackPlan> = {}) => ({
  sessionId: 'watch', revision: generation, sourceGeneration: generation, seekGeneration: 1,
  state: 'playing', positionSeconds: generation === 1 ? 42 : 47, durationSeconds: 180,
  titleId: 'film', selectedPathId: 'original',
  paths: [{ id: 'original', kind: 'direct', transport: 'file', readiness: 'ready', url: `/media/g${generation}` }],
  audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [],
  fallback: { state: 'unsupported' },
  ...extra,
} as unknown as PlaybackPlan);

function harness(next: PlaybackPlan, readPlan = async (_id: string) => next) {
  let current = plan(1);
  const adapter = {
    startPlayback: mock(async () => current),
    sessionSnapshot: async (id: string) => ({ plan: await readPlan(id) }),
    reportObservation: async () => ({ accepted: true }),
    command: async () => current,
  };
  const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (value: PlaybackPlan) => value }),
    negotiate: async () => {}, key: () => 'key', client: {} };
  const box = new StateBox({ playback: initialPlayback } as VelaState);
  const playback = new Playback(box, session as unknown as Session, () => {}, () => {});
  return { box, playback, adapter, start: async () => { await playback.start({ kind: 'title', id: 'film' }); current = next; } };
}

test('original loss reopens the newer source generation at the plan position', async () => {
  const replacement = plan(2, { playingVersionId: 'web', playingLabel: '1080p WEB-DL' });
  const h = harness(replacement);
  await h.start();
  expect(await h.playback.originalLost('watch', 46.5, 1)).toBe('reopened');
  expect(h.box.get().playback.plan).toMatchObject({ sourceGeneration: 2, positionSeconds: 47,
    playingVersionId: 'web', playingLabel: '1080p WEB-DL' });
  expect(h.box.get().playback.phase).toBe('playing');
  await h.playback.stop();
});

test('a pinned lost original holds position and offers versions without ending', async () => {
  const unavailable = plan(1, { revision: 2, positionSeconds: 42, sourceFailure: 'version_unavailable' });
  const h = harness(unavailable);
  await h.start();
  expect(await h.playback.originalLost('watch', 46.5)).toBe('version_unavailable');
  expect(h.box.get().playback.plan).toMatchObject({ sourceFailure: 'version_unavailable', positionSeconds: 46.5 });
  expect(h.box.get().playback.phase).toBe('playing');
  await h.playback.stop();
});

test('a late original-loss snapshot cannot restore the origin cleared by a newer plan', async () => {
  const opening = plan(1, { sourceOrigin: 'Usenet' });
  const latest = plan(1, { revision: 3, state: 'paused' });
  const reading = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<PlaybackPlan>();
  let reads = 0;
  const h = harness(latest, async () => {
    if (++reads === 1) return opening;
    reading.resolve();
    return stale.promise;
  });
  h.adapter.startPlayback.mockImplementation(async () => opening);
  await h.start();
  const lost = h.playback.originalLost('watch', 46.5);
  const oldPlan = plan(1, { revision: 2, sourceOrigin: 'Usenet', sourceFailure: 'version_unavailable' });
  try {
    await reading.promise;
    expect(await h.playback.command('watch', { kind: 'pause', sourceGeneration: 1,
      seekGeneration: 1, idempotencyKey: 'pause' })).toBe(true);
    expect(h.box.get().playback.plan?.revision).toBe(3);
    stale.resolve(oldPlan);
    expect(await lost).toBe('superseded');
    expect(h.box.get().playback.plan).toMatchObject({ revision: 3, state: 'paused' });
    expect(h.box.get().playback.plan?.sourceOrigin).toBeUndefined();
  } finally {
    stale.resolve(oldPlan);
    await lost;
    await h.playback.stop();
  }
});

test('an original-loss read cannot reopen a session while its replacement is preparing', async () => {
  const reading = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<PlaybackPlan>();
  const replacement = plan(1, { sessionId: 'replacement' });
  let reads = 0;
  const h = harness(replacement, async id => {
    if (id === 'replacement') return replacement;
    if (++reads === 1) return plan(1);
    reading.resolve();
    return stale.promise;
  });
  jest.useFakeTimers();
  try {
    await h.start();
    const lost = h.playback.originalLost('watch', 46.5, 1);
    await reading.promise;
    h.playback.recover('watch');
    expect(h.box.get().playback.phase).toBe('preparing');

    stale.resolve(plan(2));
    const result = await lost;
    expect(h.box.get().playback).toMatchObject({ phase: 'preparing', sessionId: 'watch', plan: null });
    expect(result).toBe('superseded');

    h.playback.recover('watch');
    const playing = Promise.withResolvers<void>();
    const unsubscribe = h.box.subscribe(() => {
      if (h.box.get().playback.sessionId === 'replacement') playing.resolve();
    });
    jest.advanceTimersByTime(10_000);
    await playing.promise;
    unsubscribe();
    expect(h.box.get().playback).toMatchObject({ phase: 'playing', sessionId: 'replacement' });
    expect(h.adapter.startPlayback).toHaveBeenCalledTimes(2);
  } finally {
    await h.playback.stop();
    jest.useRealTimers();
  }
});

test('a viewer track reopen leaves room for an automatic reopen of the same path', async () => {
  const reopened = plan(3, { selectedAudioTrackId: '2' });
  let initial = true;
  const h = harness(reopened, async () => {
    if (!initial) return reopened;
    initial = false;
    return plan(1);
  });
  Object.assign(h.adapter, { changeTracks: async () => plan(2, { selectedAudioTrackId: '2' }) });
  await h.start();
  try {
    expect(await h.playback.command('watch', { kind: 'tracks', audioTrackId: '2', sourceGeneration: 1,
      seekGeneration: 1, idempotencyKey: 'pick' }, 'viewer')).toBe(true);
    expect(h.box.get().playback.plan?.sourceGeneration).toBe(2);
    expect(await h.playback.originalLost('watch', 47, 2)).toBe('reopened');
    expect(h.box.get().playback.phase).toBe('playing');
    expect(h.box.get().playback.plan?.sourceGeneration).toBe(3);
  } finally { await h.playback.stop(); }
});

test('a published track reopen leaves the automatic reopen budget intact before its command reply', async () => {
  const opening = plan(1, { selectedAudioTrackId: '1' });
  const selected = plan(2, { selectedAudioTrackId: '2' });
  const replacement = plan(3, { selectedAudioTrackId: '2' });
  // All three generations are the same file; the viewer only changed its audio track.
  for (const value of [opening, selected, replacement]) value.paths[0]!.sourceId = 'same-file';
  let snapshot = opening;
  const h = harness(opening, async () => snapshot);
  const stream = Promise.withResolvers<(event: { event: string; id: string; data: string }) => Promise<void>>();
  const sent = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<PlaybackPlan>();
  Object.assign(h.adapter, {
    streamViewerEvents: async () => {},
    streamSession: async (_id: string, _cursor: string, emit: Parameters<typeof stream.resolve>[0], signal: AbortSignal) => {
      stream.resolve(emit);
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    },
    changeTracks: async () => { sent.resolve(); return reply.promise; },
  });
  // The fixture's initial start has no audio change yet.
  h.adapter.startPlayback.mockImplementation(async () => opening);
  await h.start();
  const publish = await stream.promise;
  const changing = h.playback.command('watch', { kind: 'tracks', audioTrackId: '2', sourceGeneration: 1,
    seekGeneration: 1, idempotencyKey: 'pick' }, 'viewer');
  try {
    await sent.promise;
    await publish({ event: 'plan', id: '2', data: JSON.stringify({
      type: 'plan', cursor: '2', revision: 2, sessionId: 'watch', plan: selected,
    }) });
    expect(h.box.get().playback.plan?.sourceGeneration).toBe(2);
    snapshot = replacement;
    await h.playback.originalLost('watch', 47, 2);
    expect(h.box.get().playback.phase).toBe('playing');
    expect(h.box.get().playback.plan?.sourceGeneration).toBe(3);
  } finally {
    reply.resolve(selected);
    await changing;
    await h.playback.stop();
  }
});
