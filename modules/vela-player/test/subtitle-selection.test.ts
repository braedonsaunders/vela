import { describe, expect, test } from 'bun:test';
import type { Source, Track } from '../web/engine/model';
import { SubtitleHTTPError, SubtitleWindowPoll } from '../web/engine/universal/subtitles/external';
import type { HostContext } from '../web/engine/host/state';
import { requiresServerSubtitleSelection, selectSubtitleFromCommand } from '../web/engine/host/command-tracks';

const source = (strategy: Source['strategy']) => ({ strategy });
const track = (delivery: Track['delivery'], url?: string): Track => ({
  id: delivery?.kind ?? 'legacy',
  label: 'Subtitle',
  delivery,
  ...(url ? { url } : {}),
});

describe('server subtitle selection', () => {
  test('routes embedded text and image subtitles through an active transcode', () => {
    for (const delivery of [{ kind: 'embedded' }, { kind: 'burn-in' }] as const) {
      expect(requiresServerSubtitleSelection(true, source('transcode'), track(delivery))).toBe(true);
    }
  });

  test('recognizes the current transcoded subtitle when turning it off or replacing it', () => {
    const current = track({ kind: 'embedded' });
    expect(requiresServerSubtitleSelection(true, source('transcode'), current)).toBe(true);
  });

  test('keeps external WebVTT and ASS documents local on a transcode', () => {
    for (const format of ['webvtt', 'ass'] as const) {
      expect(
        requiresServerSubtitleSelection(
          true,
          source('transcode'),
          track({ kind: 'external', format, url: `https://media.example/sub.${format}` }),
        ),
      ).toBe(false);
    }
    expect(requiresServerSubtitleSelection(true, source('transcode'), track(undefined, 'https://media.example/sub.vtt'))).toBe(false);
  });

  test('leaves embedded tracks local on an original file and never commands an unmanaged session', () => {
    const embedded = track({ kind: 'embedded' });
    expect(requiresServerSubtitleSelection(true, source('direct'), embedded)).toBe(false);
    expect(requiresServerSubtitleSelection(false, source('transcode'), embedded)).toBe(false);
  });
});

test.each(['recovery cadence', 'window boundary'])('four subtitle refusals recover on the %s', async (trigger) => {
  let now = 0;
  let recovered = false;
  const attempts: number[] = [], failures: unknown[] = [];
  const poll = new SubtitleWindowPoll(0, new AbortController().signal, async (from) => {
    attempts.push(from);
    if (!recovered) throw new SubtitleHTTPError(503);
    return false;
  }, (error) => failures.push(error), () => now);

  await poll.poll(99_000);
  for (const [index, delay] of [1000, 2000, 4000].entries()) {
    now += delay - 1;
    await poll.poll(99_000);
    expect(attempts).toHaveLength(index + 1);
    now++;
    await poll.poll(99_000);
  }
  expect(attempts).toEqual([0, 0, 0, 0]);
  expect(failures).toEqual([new SubtitleHTTPError(503)]);

  recovered = true;
  const nextWindow = trigger === 'window boundary';
  now += nextWindow ? 10_000 : 29_999;
  await poll.poll(119_999);
  expect(attempts).toHaveLength(4);
  if (!nextWindow) now++;
  const stamp = nextWindow ? 120_000 : 99_000;
  await poll.poll(stamp);
  expect(attempts).toEqual([0, 0, 0, 0, nextWindow ? 120_000 : 0]);

  recovered = false;
  now += 1000;
  await poll.poll(stamp);
  expect(failures).toHaveLength(1);
  now += 1000;
  await poll.poll(stamp);
  expect(attempts).toHaveLength(7);
  expect(failures).toHaveLength(1);
});

test('a terminal subtitle error enters the 30 second cadence even if the next error is a 503', async () => {
  let now = 0, attempts = 0;
  const failures: unknown[] = [];
  const poll = new SubtitleWindowPoll(0, new AbortController().signal, async () => {
    throw new SubtitleHTTPError(++attempts === 1 ? 404 : 503);
  }, (error) => failures.push(error), () => now);

  for (now of [0, 1000, 29_999, 30_000, 31_000, 59_999]) await poll.poll(0);
  expect(attempts).toBe(2);
  expect(failures).toEqual([new SubtitleHTTPError(404), new SubtitleHTTPError(503)]);
});

test('look-ahead refusals leave the current-window retry budget intact', async () => {
  let now = 0, currentAttempts = 0, lookAheadAttempts = 0;
  const failures: unknown[] = [];
  const poll = new SubtitleWindowPoll(0, new AbortController().signal, async (from) => {
    if (from === 0) {
      if (++currentAttempts !== 3) throw new SubtitleHTTPError(503);
      return false;
    }
    lookAheadAttempts++;
    throw new SubtitleHTTPError(503);
  }, (error) => failures.push(error), () => now);

  for (now of [0, 1000, 3000, 4000, 5000]) await poll.poll(119_000);
  expect(currentAttempts).toBe(5);
  expect(lookAheadAttempts).toBe(1);
  expect(failures).toEqual([]);
});

test('a complete look-ahead aborts the current read and ignores its late 503', async () => {
  let now = 0;
  const ahead = Promise.withResolvers<boolean>(), current = Promise.withResolvers<boolean>();
  const attempts: number[] = [], failures: unknown[] = [];
  let currentSignal: AbortSignal | undefined;
  const poll = new SubtitleWindowPoll(0, new AbortController().signal, (from, _base, signal) => {
    attempts.push(from);
    if (from === 120_000) return ahead.promise;
    if (attempts.length === 1) return Promise.resolve(false);
    currentSignal = signal;
    return current.promise;
  }, (error) => failures.push(error), () => now);

  await poll.poll(119_000);
  now += 1000;
  const pending = poll.poll(119_000);
  expect(currentSignal?.aborted).toBe(false);
  ahead.resolve(true);
  await ahead.promise;
  expect(currentSignal?.aborted).toBe(true);
  current.reject(new SubtitleHTTPError(503));
  await pending;
  for (let i = 0; i < 5; i++) {
    now += 5000;
    await poll.poll(121_000);
  }
  expect(attempts).toEqual([0, 120_000, 0]);
  expect(failures).toEqual([]);
});

test('rollover starts the required window while look-ahead is still pending', async () => {
  const ahead = Promise.withResolvers<boolean>();
  const attempts: number[] = [], failures: unknown[] = [];
  let now = 0;
  let speculativeSignal: AbortSignal | undefined;
  const poll = new SubtitleWindowPoll(0, new AbortController().signal, (from, _base, signal) => {
    attempts.push(from);
    if (from !== 120_000) return Promise.resolve(false);
    speculativeSignal = signal;
    return ahead.promise;
  }, (error) => failures.push(error), () => now);

  await poll.poll(119_000);
  expect(speculativeSignal?.aborted).toBe(false);
  await poll.poll(121_000);
  expect(attempts).toEqual([0, 120_000, 121_000]);
  expect(speculativeSignal?.aborted).toBe(true);
  ahead.resolve(true);
  await ahead.promise;
  now += 1000;
  await poll.poll(121_000);
  expect(attempts).toEqual([0, 120_000, 121_000, 121_000]);
  expect(failures).toEqual([]);
});

test('re-picking a healthy overlay or burned track leaves the current renderer in place', async () => {
  const command = { id: 1, type: 'subtitle', trackId: 'sub' } as const;
  const passes = [
    { track: { ...track({ kind: 'external', format: 'webvtt', url: 'https://media.example/text.vtt' }), id: 'sub' },
      overlay: { selected: 'sub', select: () => { throw new Error('Selection would reload the overlay'); } } },
    { track: { ...track({ kind: 'burn-in' }), id: 'sub' }, overlay: undefined },
  ];
  for (const { track, overlay } of passes) {
    const context = {
      media: { source: source('transcode') },
      session: { current: { serverControlled: true, subtitleTracks: [track] } },
      tracks: { subtitle: 'sub', overlay },
    } as unknown as HostContext;
    expect(await selectSubtitleFromCommand(context, command)).toBe(true);
  }
});

test('a clamped landing replaces the target read after positioning ends', async () => {
  const target = Promise.withResolvers<boolean>();
  const reads: { from: number; signal: AbortSignal }[] = [];
  const poll = new SubtitleWindowPoll(90_000, new AbortController().signal, (from, _base, signal) => {
    reads.push({ from, signal });
    return from === 90_000 ? target.promise : Promise.resolve(false);
  }, () => { throw new Error('Unexpected subtitle read failure'); });

  const pending = poll.poll(63_000, true);
  await poll.poll(87_000, true);
  expect(reads.map(({ from }) => from)).toEqual([90_000]);
  expect(reads[0].signal.aborted).toBe(false);

  await poll.poll(88_000);
  expect(reads[0].signal.aborted).toBe(true);
  expect(reads.map(({ from }) => from)).toEqual([90_000, 88_000]);
  target.resolve(true);
  await pending;
  expect(poll.isComplete).toBe(false);
});

test('rolling into the prefetched window keeps loaded cues; a jump drops them', async () => {
  let replaced = 0;
  const poll = new SubtitleWindowPoll(0, new AbortController().signal, async () => false,
    () => { throw new Error('Unexpected subtitle read failure'); }, () => 0, () => { replaced++; });
  await poll.poll(10_000);
  await poll.poll(120_100);
  expect(replaced).toBe(0);
  await poll.poll(500_000);
  expect(replaced).toBe(1);
  await poll.poll(400_000);
  expect(replaced).toBe(2);
});
