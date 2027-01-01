import { expect, test } from 'bun:test';
import { MediaClock } from '../web/engine/core/clock';
import { isLateVideoFrame, VideoScheduler } from '../web/engine/core/scheduler';
import type { DecodedVideoFrame } from '../web/engine/core/types';

test('resync drops expired video and retains frames near the media clock', () => {
  const clockUs = 10_000_000;
  expect(isLateVideoFrame({ timestampUs: 0, durationUs: 41_667 }, clockUs)).toBe(true);
  expect(isLateVideoFrame({ timestampUs: 9_900_000, durationUs: 40_000 }, clockUs)).toBe(true);
  expect(isLateVideoFrame({ timestampUs: 9_910_000, durationUs: 40_000 }, clockUs)).toBe(false);
  expect(isLateVideoFrame({ timestampUs: 9_970_000, durationUs: 40_000 }, clockUs)).toBe(false);
  expect(isLateVideoFrame({ timestampUs: 10_010_000, durationUs: 40_000 }, clockUs)).toBe(false);
});

function withScheduler(run: (fixture: {
  clock: MediaClock;
  scheduler: VideoScheduler<DecodedVideoFrame>;
  advance(timeMs: number): void;
  tick(timeMs: number): void;
  push(timestampUs: number, durationUs?: number, epoch?: number): void;
  shown: { wallMs: number; timestampUs: number; positionUs: number }[];
  released: number[];
  ready(value: boolean): void;
}) => void) {
  let nowMs = 0;
  let ready = true;
  let pending: FrameRequestCallback | undefined;
  const request = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = callback => {
    pending = callback;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => { pending = undefined; };
  const clock = new MediaClock(() => nowMs);
  const shown: { wallMs: number; timestampUs: number; positionUs: number }[] = [];
  const released: number[] = [];
  const scheduler = new VideoScheduler(clock, (frame, positionUs) => {
    if (!ready) return false;
    shown.push({ wallMs: nowMs, timestampUs: frame.timestampUs, positionUs });
    return true;
  }, error => { throw error; }, () => {}, () => nowMs);
  scheduler.reset(1, 0);
  scheduler.start();
  clock.reset(0, 1, false);
  clock.setPlaying(true);
  try {
    run({
      clock, scheduler, shown, released,
      ready(value) { ready = value; },
      advance(timeMs) { nowMs = timeMs; },
      tick(timeMs) {
        nowMs = timeMs;
        const callback = pending;
        pending = undefined;
        callback?.(nowMs);
      },
      push(timestampUs, durationUs = 40_000, epoch = 1) {
        scheduler.push({ timestampUs, durationUs, epoch, release: () => released.push(timestampUs) });
      },
    });
  } finally {
    scheduler.dispose();
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
  }
}

test('a decoder at 0.8x keeps presenting and can only request a resync every three seconds', () => {
  withScheduler(({ scheduler, push, tick, shown }) => {
    const resyncs: number[] = [];
    let longestWaitMs = 0;
    for (let wallMs = 0; wallMs <= 20_000; wallMs += 10) {
      // The decoder delivers one 40 ms frame every 50 ms. Keep that pace
      // even when it receives a resync request to model a persistent bottleneck.
      if (wallMs % 50 === 0) push(wallMs * 800);
      tick(wallMs);
      if (scheduler.takeResyncRequest()) resyncs.push(wallMs);
      longestWaitMs = Math.max(longestWaitMs, wallMs - shown.at(-1)!.wallMs);
    }
    expect(longestWaitMs).toBeLessThanOrEqual(250);
    expect(shown.at(-1)!.timestampUs).toBeGreaterThan(15_000_000);
    expect(scheduler.metrics.latePresented).toBeGreaterThan(0);
    expect(resyncs.length).toBeGreaterThan(1);
    expect(resyncs[0]).toBeGreaterThanOrEqual(10_000);
    expect(Math.min(...resyncs.slice(1).map((time, i) => time - resyncs[i]))).toBeGreaterThanOrEqual(3_000);
  });
});

test('the resync cooldown starts when the decoder takes the request', () => {
  withScheduler(({ scheduler, push, tick, advance }) => {
    push(0);
    tick(0);
    push(40_000);
    tick(2_500);
    advance(9_000);
    expect(scheduler.takeResyncRequest()).toBe(true);
    tick(9_010);
    expect(scheduler.takeResyncRequest()).toBe(false);
  });
});

test('a first picture the renderer cannot take yet is shown as soon as it can', () => {
  withScheduler(({ clock, scheduler, push, tick, shown, released, ready }) => {
    const targetUs = 12_000_000;
    scheduler.reset(2, targetUs);
    clock.reset(targetUs, 2, false);
    // Playback starts the clock only once the first picture is on screen.
    clock.setPlaying(false);
    scheduler.start();
    ready(false);
    push(12_000_000, 42_000, 2);
    push(12_042_000, 42_000, 2);
    tick(0);
    tick(16);
    expect(shown).toEqual([]);
    expect(released).toEqual([]);
    ready(true);
    tick(32);
    expect(shown).toEqual([{ wallMs: 32, timestampUs: 12_000_000, positionUs: targetUs }]);
    expect(released).toEqual([12_000_000]);
    // A later picture the renderer refuses is over: the next one is already on its way.
    clock.setPlaying(true);
    ready(false);
    tick(80);
    expect(released).toEqual([12_000_000, 12_042_000]);
  });
});

test('seek drops expired preroll and keeps the first frame covering or following the target', () => {
  withScheduler(({ clock, scheduler, push, tick, shown, released }) => {
    const targetUs = 1_010_000;
    scheduler.reset(2, targetUs);
    clock.reset(targetUs, 2, false);
    clock.setPlaying(false);
    scheduler.start();
    push(970_000, 40_000, 2);
    push(1_000_000, 40_000, 2);
    push(1_040_000, 40_000, 2);
    tick(0);
    expect(shown).toEqual([{ wallMs: 0, timestampUs: 1_000_000, positionUs: targetUs }]);
    expect(released).toEqual([970_000, 1_000_000]);
    clock.setPlaying(true);
    tick(30);
    expect(shown.at(-1)?.timestampUs).toBe(1_040_000);
    expect(scheduler.takeResyncRequest()).toBe(false);
  });
});

test('a long pause does not count as a presentation gap on resume', () => {
  withScheduler(({ clock, scheduler, push, tick, shown }) => {
    push(0);
    tick(0);
    tick(40);
    scheduler.setPreview(true);
    clock.setPlaying(false);
    tick(30_040);
    scheduler.setPreview(false);
    clock.setPlaying(true);
    push(40_000);
    tick(30_040);
    expect(shown.at(-1)).toEqual({ wallMs: 30_040, timestampUs: 40_000, positionUs: 40_000 });
    expect(scheduler.takeResyncRequest()).toBe(false);
  });
});
