import { expect, test } from 'bun:test';
import { VelaError } from '@vela/core';
import type { PlaybackPlan, Snapshot } from '@vela/player-api';
import type { LiveSource } from '../src/widgets/guide/source';
import { Tile } from '../src/widgets/guide/tile';

const watching = { open: true, canPreview: true, quiet: false, order: ['bbc'], remembered: '' };
const refused = () => new VelaError({ class: 'source', code: 'channel_unavailable', message: 'Unavailable', retry: { allowed: false } }, 409);

async function withServer(run: (h: {
  tile: Tile; tunes: () => number; stops: () => number; server: { answer: 'plays' | 'away' | 'refuses' };
  advance(ms: number): Promise<void>; breakOff(): void;
}) => Promise<void>) {
  const { setTimeout: originalSet, clearTimeout: originalClear } = globalThis;
  const timers = new Map<number, { time: number; fire: () => void }>();
  let time = 0, sequence = 0, tunes = 0, stops = 0;
  globalThis.setTimeout = ((fire: () => void, wait = 0) => { timers.set(++sequence, { time: time + wait, fire }); return sequence; }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as typeof clearTimeout;
  const server: { answer: 'plays' | 'away' | 'refuses' } = { answer: 'plays' };
  const reach = () => {
    if (server.answer === 'away') throw new TypeError('Network request failed');
    if (server.answer === 'refuses') throw refused();
  };
  const tile = new Tile({
    tune: async () => { tunes++; reach(); return { sessionId: `s${tunes}`, channelId: 'bbc' } as PlaybackPlan; },
    stop: async () => { stops++; reach(); },
  } as unknown as LiveSource, () => {}, () => {});
  const advance = async (ms: number) => {
    const until = time + ms;
    for (;;) {
      for (let i = 0; i < 10; i++) await Promise.resolve();
      const next = [...timers].sort((a, b) => a[1].time - b[1].time)[0];
      if (!next || next[1].time > until) break;
      timers.delete(next[0]);
      time = next[1].time;
      next[1].fire();
    }
    time = until;
  };
  const report = (state: Snapshot['state']) => tile.snapshot(
    { sessionId: tile.view().plan!.sessionId, state, videoPresented: true } as Snapshot, 'preview');
  try {
    tile.update(watching);
    await advance(0);
    report('playing');
    expect(tile.view().state).toBe('playing');
    await run({ tile, tunes: () => tunes, stops: () => stops, server, advance, breakOff: () => { report('failed'); } });
  } finally {
    tile.dispose();
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
}

test('the guide preview comes back by itself after its server was away for a minute', async () => {
  await withServer(async ({ tile, tunes, server, advance, breakOff }) => {
    server.answer = 'away';
    breakOff();
    await advance(60_000);
    expect(tile.view().plan).toBeNull();
    // The old session is ended first, then the channel is tuned once.
    server.answer = 'plays';
    await advance(25_000);
    expect(tile.view().plan?.channelId).toBe('bbc');
    const asked = tunes();
    await advance(120_000);
    expect(tunes()).toBe(asked);
  });
});

test('a preview the server refuses is not asked for again', async () => {
  await withServer(async ({ tile, tunes, server, advance, breakOff }) => {
    server.answer = 'away';
    breakOff();
    server.answer = 'plays';
    await advance(1_500);
    server.answer = 'refuses';
    await advance(30_000);
    expect(tile.view()).toMatchObject({ state: 'unavailable', failure: { code: 'channel_unavailable' } });
    const asked = tunes();
    await advance(120_000);
    expect(tunes()).toBe(asked);
  });
});

test('a picture that keeps breaking off is brought back three times, and leaving ends it', async () => {
  await withServer(async ({ tile, tunes, advance, breakOff }) => {
    breakOff();
    for (let i = 0; i < 3; i++) {
      await advance(12_000);
      tile.snapshot({ sessionId: tile.view().plan!.sessionId, state: 'playing', videoPresented: true } as Snapshot, 'preview');
      breakOff();
    }
    await advance(60_000);
    expect(tile.view().state).toBe('unavailable');
    expect(tunes()).toBe(4);
  });
  await withServer(async ({ tile, tunes, server, advance, breakOff }) => {
    server.answer = 'away';
    breakOff();
    await advance(20_000);
    tile.update({ ...watching, open: false });
    server.answer = 'plays';
    const asked = tunes();
    await advance(60_000);
    expect(tunes()).toBe(asked);
  });
});
