import { expect, test } from 'bun:test';
import { SubtitleSession } from '../web/engine/universal/subtitles/session';

test('a complete subtitle track survives a seek and renders its cues with the new delay', async () => {
  let clock = 90;
  let frame: FrameRequestCallback | undefined;
  let drawn = '';
  let installed: unknown;
  const reads: number[] = [];
  const noop = () => {};
  const context = {
    save: noop, restore: noop, beginPath: noop, rect: noop, clip: noop, strokeText: noop,
    clearRect: () => { drawn = ''; },
    measureText: () => ({ width: 12 }),
    fillText: (text: string) => { drawn += text; },
  };
  const document = {
    createElement: () => ({
      dataset: {}, style: {}, setAttribute: noop, getContext: () => context,
      remove: () => { installed = undefined; },
    }),
  };
  const surface = {
    getBoundingClientRect: () => ({ width: 640, height: 360 }),
    append: (canvas: unknown) => { installed = canvas; },
  } as unknown as HTMLDivElement;
  const url = 'https://media.example/track.vtt';
  const globals = {
    document, location: new URL(url), devicePixelRatio: 1,
    requestAnimationFrame: (next: FrameRequestCallback) => { frame = next; return 1; },
    cancelAnimationFrame: () => { frame = undefined; },
    fetch: async (target: URL) => {
      reads.push(Number(target.searchParams.get('from_ms')));
      return new Response('WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nEarlier\n\n00:01:29.000 --> 00:01:31.000\nLater\n', {
        headers: { 'X-Ether-Subtitle-Complete': '1' },
      });
    },
  };
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const session = new SubtitleSession({
    surface, source: { url, container: 'hls', sessionId: 's', sourceGeneration: 1, seekGeneration: 1 },
    epoch: 1, clock: () => clock, signal: new AbortController().signal,
    describedTracks: ['first', 'second'].map(id => ({
      id, delivery: { kind: 'external', format: 'webvtt-window', url },
    })),
  });
  try {
    await session.select('first');
    await Bun.sleep(0);
    frame?.(0);
    expect(drawn).toBe('Later');
    const canvas = installed;

    clock = 5;
    await session.seek(clock, 2);
    frame?.(0);
    expect(drawn).toBe('');

    session.setPreferences('subtitleOffset=2');
    frame?.(0);
    expect(drawn).toBe('Earlier');
    expect(installed).toBe(canvas);
    expect(session.selected).toBe('first');
    await session.select('first');
    expect(installed).toBe(canvas);
    expect(reads).toEqual([90_000]);

    await session.select('second');
    await Bun.sleep(0);
    expect(installed).not.toBe(canvas);
    expect(reads).toEqual([90_000, 3000]);
  } finally {
    session.dispose();
    for (const key of Object.keys(globals)) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
