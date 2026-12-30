import { expect, test } from 'bun:test';
import type { Snapshot } from '@vela/player-api';
import type { PlaybackPlan } from '@vela/protocol/types';
import { manualRetryPosition, needsNewSession, presentedAfter, restartAt, seekPreviewOnSource, seekPreviewSource } from '../src/widgets/player/present';

test('a refused seek preview follows the original release through a reopen and drops on replacement', () => {
  const first = { sessionId: 's1', sourceGeneration: 1, selectedVersionId: 'auto', playingVersionId: 'original' } as PlaybackPlan;
  const preview = { source: seekPreviewSource(first), seconds: 144 };
  const reopened = { ...first, sourceGeneration: 2 };
  const replacement = { ...reopened, playingVersionId: 'fallback' };
  expect(seekPreviewOnSource(preview, seekPreviewSource(reopened))).toBe(preview);
  expect(seekPreviewOnSource(preview, seekPreviewSource(replacement))?.seconds ?? 65).toBe(65);
  expect(seekPreviewOnSource(preview, seekPreviewSource({ ...first, sessionId: 's2' }))).toBeNull();
});

test('Try again and a return to the foreground start again at a zero the player presented', () => {
  // A Start Over to 0 s, confirmed and reported paused, on a title opened with a 1800 s resume point.
  expect(restartAt(0, true)).toBe(0);
  // A zero reported while loading is a reset clock: the title's own start point stands.
  expect(restartAt(0, false)).toBeUndefined();
  expect(restartAt(1815, false)).toBe(1815);
});

const report = (state: string, position: number, generation = 2, videoPresented = true) =>
  ({ sessionId: 's1', sourceGeneration: generation, seekGeneration: generation, state, position, videoPresented }) as unknown as Snapshot;

test('Try again starts again at a presented zero after the player reports the failure there', () => {
  const paused = report('paused', 0);
  const failed = report('failed', 0);
  const presented = presentedAfter(presentedAfter(false, null, paused), paused, failed);
  expect(restartAt(0, presented)).toBe(0);
  expect(presentedAfter(presented, failed, report('ended', 0))).toBe(true);
});

test('a running player reporting zero without presenting it, or a new generation, forgets a presented zero', () => {
  const paused = report('paused', 0);
  expect(presentedAfter(true, paused, report('loading', 0))).toBe(false);
  expect(presentedAfter(true, paused, report('buffering', 0))).toBe(false);
  expect(presentedAfter(true, paused, report('failed', 0, 3))).toBe(false);
  expect(presentedAfter(true, paused, report('recovering', 0, 3))).toBe(false);
  expect(presentedAfter(true, paused, { ...report('recovering', 0), sessionId: 's2' })).toBe(false);
  // A failure reported somewhere else is not the place the player presented.
  expect(presentedAfter(true, paused, report('failed', 0.5))).toBe(false);
  expect(presentedAfter(false, null, report('failed', 0))).toBe(false);
  expect(presentedAfter(false, report('loading', 0), report('recovering', 0))).toBe(false);
  // Playing on from the zero: the place it presents now.
  const playing = report('playing', 4);
  expect(restartAt(0, presentedAfter(true, playing, report('recovering', 0)))).toBeUndefined();
});

test('Try again starts again at a presented zero after the player retries its read there and fails', () => {
  // Paused at 0 after Start Over; the session expires: the web player retries the read (recovering at 0,
  // the same session and generations), then reports the failure at 0.
  const sequence = [report('paused', 0), report('recovering', 0), report('recovering', 0), report('failed', 0)];
  let presented = false;
  let last: Snapshot | null = null;
  for (const next of sequence) {
    presented = presentedAfter(presented, last, next);
    last = next;
    expect(restartAt(0, presented)).toBe(0);
  }
});

test('Try again retains the attempted cursor through a second failure before presentation', () => {
  expect(restartAt(0, false, 125)).toBe(125);
  expect(restartAt(0, false, 0)).toBe(0);
});

test('playing and paused state leave the retry cursor unpresented without a frame', () => {
  expect(presentedAfter(false, null, report('playing', 0, 2, false))).toBe(false);
  const { videoPresented: _absent, ...paused } = report('paused', 0);
  expect(presentedAfter(false, null, paused)).toBe(false);
});

test('manual retry of an interrupted extra uses its held position, including zero', () => {
  const target = { kind: 'extra', id: 'trailer' } as const;
  const interrupted = { target: { ...target, positionSeconds: 75 }, errorCode: 'playback_interrupted', plan: null };
  expect(manualRetryPosition(interrupted, target, 12, true, true)).toBe(75);
  expect(manualRetryPosition({ ...interrupted, target: { ...target, positionSeconds: 0 } }, target, 12, true, true)).toBe(0);
  expect(manualRetryPosition(interrupted, { ...target, id: 'another' }, 12, true, true)).toBe(12);
});

test('a live channel whose reads failed for good gets a new session; a film keeps its error', () => {
  const live = { live: { mode: 'adaptive' } } as PlaybackPlan, film = {} as PlaybackPlan;
  expect(needsNewSession({ kind: 'network', recoverable: false }, live)).toBe(true);
  expect(needsNewSession({ kind: 'network', recoverable: false }, film)).toBe(false);
  expect(needsNewSession({ kind: 'network', recoverable: true }, film)).toBe(true);
  expect(needsNewSession({ kind: 'source', recoverable: false }, film)).toBe(true);
  for (const kind of ['decoder', 'unsupported'] as const) expect(needsNewSession({ kind, recoverable: false }, live)).toBe(false);
});
