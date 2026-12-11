import { expect, mock, test } from 'bun:test';
import type { VelaState } from '../src/store';
import { initialPlayback, Playback } from '../src/store/playback';
import type { Session } from '../src/store/session';
import { StateBox } from '../src/store/state';
import type { PlaybackRequest } from '../src/wire';

const target = { kind: 'title', id: 'movie', positionSeconds: 0, versionId: 'selected' } as const;

function setup(phase: 'signed-in' | 'offline' = 'signed-in') {
  const negotiating = Promise.withResolvers<void>();
  const viewerRead = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<never>();
  const startPlayback = mock((_request: PlaybackRequest) => { requested.resolve(); return response.promise; });
  const session = {
    epoch: 0, onReset() {}, client: {},
    ready: async () => ({ adapter: { startPlayback } }),
    negotiate: () => negotiating.promise,
    tokens: async () => { viewerRead.resolve(); return { viewer: { id: 'viewer' } }; },
  };
  const box = new StateBox({ playback: initialPlayback, auth: { phase } } as VelaState);
  const playback = new Playback(box, session as unknown as Session, () => {}, () => {});
  return { negotiating, viewerRead, requested, response, startPlayback, playback, box };
}

test('a signed-in Play press starts without the watch mount and the matching route takes it once', async () => {
  const { playback, negotiating, viewerRead, requested, startPlayback, response } = setup();
  playback.stageTitleStart(target, 'press');
  await viewerRead.promise;
  expect(startPlayback).not.toHaveBeenCalled();
  negotiating.resolve();
  await requested.promise;
  expect(playback.takeTitleStart({ ...target, versionId: 'other' }, 'press')).toBe(false);
  expect(playback.takeTitleStart(target, 'another-press')).toBe(false);
  expect(playback.takeTitleStart(target, 'press')).toBe(true);
  expect(playback.takeTitleStart(target, 'press')).toBe(false);
  expect(startPlayback).toHaveBeenCalledTimes(1);
  expect(startPlayback.mock.calls[0]?.[0]).toMatchObject({ titleId: 'movie', positionSeconds: 0, versionId: 'selected' });
  await playback.stop();
  response.reject(new Error('stopped'));
});

test('offline presses leave playback ownership with the watch route', () => {
  const { playback, startPlayback, box } = setup('offline');
  playback.stageTitleStart(target, 'offline');
  expect(box.get().playback.phase).toBe('idle');
  expect(playback.takeTitleStart(target, 'offline')).toBe(false);
  expect(startPlayback).not.toHaveBeenCalled();
});

test('a stopped press cannot be claimed and does not dispatch after negotiation', async () => {
  const { playback, negotiating, viewerRead, startPlayback } = setup();
  playback.stageTitleStart(target, 'press');
  await viewerRead.promise;
  await playback.stop();
  negotiating.resolve();
  expect(playback.takeTitleStart(target, 'press')).toBe(false);
  expect(startPlayback).not.toHaveBeenCalled();
});

test('a press without a watch mount expires and stops its late server session', async () => {
  const ready = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<{ sessionId: string }>();
  const stopped = Promise.withResolvers<string>();
  const adapter = {
    startPlayback: () => { ready.resolve(); return reply.promise; },
    command: async (sessionId: string) => { stopped.resolve(sessionId); },
  };
  const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter }), negotiate: async () => {}, client: {} };
  const box = new StateBox({ playback: initialPlayback, auth: { phase: 'signed-in' } } as VelaState);
  const playback = new Playback(box, session as unknown as Session, () => {}, () => {});
  const original = globalThis.setTimeout;
  let expire: (() => void) | undefined;
  globalThis.setTimeout = ((callback: () => void, delay: number) => {
    if (delay !== 10_000) return original(callback, delay);
    expire = callback;
    return original(() => {}, delay);
  }) as typeof setTimeout;
  try {
    playback.stageTitleStart(target, 'press');
  } finally {
    globalThis.setTimeout = original;
  }
  try {
    await ready.promise;
    expect(expire).toBeDefined();
    expire?.();
    expect(box.get().playback.phase).toBe('idle');
    reply.resolve({ sessionId: 'late-session' });
    expect(await stopped.promise).toBe('late-session');
  } finally {
    await playback.stop();
  }
});
