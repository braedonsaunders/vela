import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

test('the Linux host reports delivery from the loaded file and clears it for a pending replacement', async () => {
  const file = new URL('../host.js', import.meta.url);
  const requireHost = createRequire(file);
  const module = { exports: {} };
  const child = Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null,
    stdin: Object.assign(new EventEmitter(), { destroy() {} }), stdout: new EventEmitter() });
  const window = Object.assign(new EventEmitter(), { getNativeWindowHandle: () => Buffer.alloc(8) });
  const snapshots: Record<string, unknown>[] = [];
  const seekTargets: (string | number)[] = [];
  let tick: () => void;
  let position: number | null = null;
  let videoParams: { dw: number; dh: number; rotate?: number } | null = null;
  let hasFrame = false;
  let seeking = false;
  let sampledAt = 0;
  let sid = 0;
  const subtitleCommands: unknown[][] = [];
  const subtitleWindows: number[] = [];
  let sendMpvEvent: (event: object) => void;
  let entry = 0;
  let returnsEntry = true;
  const fallbacks: unknown[] = [];
  const overrides = {
    'node:child_process': {
      spawn: () => { queueMicrotask(() => child.stdout.emit('data', 'ready test')); return child; },
      spawnSync: () => ({ status: 0, stdout: '' }),
    },
    'node:fs': { ...requireHost('node:fs'), existsSync: () => true },
    './mpv-ipc': { connect: (_socket: string, onEvent: (event: object) => void) => ({
      command: async (command: string, property: string | number, value?: unknown) => {
        if (property === 'sub-visibility' || property === 'sub-delay') subtitleCommands.push([property, value]);
        if (command === 'sub-add') { subtitleCommands.push([command, property]); sid++; }
        if (command === 'sub-remove') subtitleCommands.push([command, property]);
        if (command === 'get_property' && property === 'sid') return sid;
        if (command === 'get_property' && property === 'seeking') return seeking;
        sendMpvEvent = onEvent;
        if (command === 'loadfile') {
          entry++;
          return returnsEntry ? { playlist_entry_id: entry } : undefined;
        }
        if (command === 'stop') position = null;
        if (command === 'seek') seekTargets.push(property);
        if (command === 'get_property' && property === 'time-pos') return position;
        if (command === 'get_property' && property === 'video-out-params') return videoParams;
        if (command === 'get_property' && property === 'video-frame-info/interlaced') return hasFrame ? false : null;
        if (command === 'get_property' && property === 'video-format') return 'h264';
        if (command === 'get_property' && property === 'demuxer-cache-duration') return position == null ? null : 30;
        return null;
      },
      close() {},
    }) },
    './media-proxy': { createProxy: async () => ({ register: (url: string) => url,
      registerSubtitleWindow: (url: string, from: number) => { subtitleWindows.push(from); return url + '?from_ms=' + from; },
      close() {} }) },
    electron: { app: { getPath: () => '/unused' } },
  };

  runInNewContext(readFileSync(file, 'utf8'), {
    module, __dirname: fileURLToPath(new URL('../', file)),
    require: (name: keyof typeof overrides) => overrides[name] ?? requireHost(name),
    process: { platform: 'linux', env: { DISPLAY: ':test' } },
    setInterval: (callback: () => void) => { tick = callback; }, clearInterval() {},
    setTimeout, performance: { now: () => sampledAt },
  });
  const { create } = module.exports as typeof import('../host.js');
  const observations: Record<string, unknown>[] = [];
  const ranges: unknown[] = [];
  const host = await create({ window, emit: (event: string, value: Record<string, unknown>) => {
    if (event === 'observation') {
      observations.push(value.observation as Record<string, unknown>);
      ranges.push(observations.at(-1)?.playableRanges);
    }
    if (event === 'snapshot') snapshots.push(value);
    if (event === 'fallback') fallbacks.push(value);
  } });
  try {
    await host.setAccess({ origin: 'https://example.test', pathPrefix: '/', headers: {} });
    const path = { id: 'direct', kind: 'direct', transport: 'file', original: true, readiness: 'ready', url: 'https://example.test/file' };
    const plan = { sessionId: 's1', selectedPathId: path.id, paths: [path], revision: 1, sourceGeneration: 1,
      seekGeneration: 0, positionSeconds: 10, state: 'paused' };
    await host.update({ plan });
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)?.strategy ?? null).toBeNull();

    sendMpvEvent!({ event: 'start-file', playlist_entry_id: 1 });
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ state: 'loading', strategy: null });
    expect(observations).toHaveLength(0);

    sendMpvEvent!({ event: 'file-loaded' });
    position = 10;
    videoParams = { dw: 3840, dh: 2160 };
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)?.video ?? null).toBeNull();
    // That tick seeked to the resume position: its buffer was read before the seek, so it is not reported.
    expect(snapshots.at(-1)?.bufferAheadSeconds).toBeNull();
    expect(ranges.at(-1)).toEqual([]);
    hasFrame = true;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)?.bufferAheadSeconds).toBe(30);
    expect(ranges.at(-1)).toEqual([{ startSeconds: 10, endSeconds: 40 }]);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 1, strategy: 'direct',
      video: { width: 3840, height: 2160, codec: 'h264', dynamicRange: null } });
    expect(seekTargets).toEqual([10]);

    const pending = { id: 'transcode', kind: 'transcode', transport: 'hls', readiness: 'preparing' };
    await host.update({ plan: { ...plan, paths: [pending], selectedPathId: pending.id, revision: 2, sourceGeneration: 2 } });
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 2, state: 'loading', strategy: null });
    expect(snapshots.at(-1)?.mpv).toBeUndefined();

    const ready = { ...pending, readiness: 'ready', url: 'https://example.test/hls' };
    await host.update({ plan: { ...plan, paths: [ready], selectedPathId: ready.id, revision: 3, sourceGeneration: 2 } });
    sendMpvEvent!({ event: 'start-file', playlist_entry_id: 1 });
    sendMpvEvent!({ event: 'file-loaded' });
    position = 10;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)?.mpv).toBeNull();
    expect(snapshots.at(-1)?.video ?? null).toBeNull();
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 2, state: 'loading', strategy: null });
    expect(seekTargets).toEqual([10]);
    sendMpvEvent!({ event: 'end-file', playlist_entry_id: 1, reason: 'error' });
    await new Promise(setImmediate);
    expect(fallbacks).toHaveLength(0);

    sendMpvEvent!({ event: 'start-file', playlist_entry_id: 2 });
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 2, strategy: null, video: null });
    expect(seekTargets).toEqual([10, 10]);
    sendMpvEvent!({ event: 'file-loaded' });
    videoParams = { dw: 852, dh: 362 };
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 2, strategy: 'transcode', video: { width: 852, height: 362 } });

    videoParams = { dw: 1024, dh: 576, rotate: 90 };
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)?.video).toMatchObject({ width: 576, height: 1024 });

    // Replace a subtitle window on the same mpv entry. The old seek clock must
    // never report as playing, even after mpv accepts the seek command.
    const subtitle = { id: 'cc', delivery: { kind: 'external', format: 'webvtt-window', url: 'https://example.test/sub' } };
    const rebased = { ...plan, paths: [{ ...ready, timelineOriginSeconds: 90 }], selectedPathId: ready.id,
      revision: 4, sourceGeneration: 2, seekGeneration: 1, positionSeconds: 100,
      subtitleTracks: [subtitle], selectedSubtitleTrackId: subtitle.id };
    await host.update({ plan: rebased, subtitleAppearance: { offsetSeconds: 0.5 } });
    tick!();
    await new Promise(setImmediate);
    expect(subtitleWindows).toEqual([99_500]);
    expect(subtitleCommands).toContainEqual(['sub-delay', -89.5]);
    tick!();
    await new Promise(setImmediate);
    expect(subtitleCommands.at(-1)).toEqual(['sub-visibility', true]);

    await host.update({ plan: { ...rebased, seekGeneration: 2, positionSeconds: 195 }, subtitleAppearance: { offsetSeconds: 0.5 } });
    tick!();
    await new Promise(setImmediate);
    expect(seekTargets.at(-1)).toBe(105);
    expect(subtitleWindows).toEqual([99_500, 194_500]);
    expect(subtitleCommands.slice(-3)).toEqual([
      ['sub-visibility', false], ['sub-remove', 1], ['sub-add', 'https://example.test/sub?from_ms=194500'],
    ]);
    expect(observations.at(-1)).toMatchObject({ positionSeconds: 195, state: 'buffering', playableRanges: [] });

    position = 105;
    seeking = true;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ position: 195, seekTarget: 195, state: 'buffering' });
    seeking = false;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ position: 195, seekTarget: null });
    expect(subtitleCommands.at(-1)).toEqual(['sub-visibility', true]);

    await host.update({ plan: { ...rebased, seekGeneration: 3, positionSeconds: 90 } });
    tick!();
    await new Promise(setImmediate);
    expect(seekTargets.at(-1)).toBe(0);
    expect(observations.at(-1)).toMatchObject({ positionSeconds: 90, state: 'buffering' });

    await host.update({ plan: { ...rebased, seekGeneration: 4, positionSeconds: 100 } });
    tick!();
    await new Promise(setImmediate);
    position = 6;
    tick!();
    await new Promise(setImmediate);
    sampledAt = 749;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ position: 100, seekTarget: 100, state: 'buffering' });
    sampledAt = 750;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ position: 96, seekTarget: null });
    expect(subtitleWindows.slice(-2)).toEqual([100_000, 96_000]);
    expect(observations.at(-1)).toMatchObject({ positionSeconds: 96 });

    position = 10;
    returnsEntry = false;
    await host.update({ plan: { ...plan, revision: 5, sourceGeneration: 3, seekGeneration: 4 } });
    sendMpvEvent!({ event: 'start-file', playlist_entry_id: 3 });
    sendMpvEvent!({ event: 'file-loaded' });
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 3, strategy: null, video: null });

    // A failed open at a resume position has no file-loaded and never confirms delivery.
    returnsEntry = true;
    await host.update({ plan: { ...plan, revision: 6, sourceGeneration: 4, seekGeneration: 4 } });
    position = null;
    const beforeFailedOpen = observations.length;
    sendMpvEvent!({ event: 'start-file', playlist_entry_id: 4 });
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 4, strategy: null, video: null });
    expect(observations).toHaveLength(beforeFailedOpen);
    sendMpvEvent!({ event: 'end-file', playlist_entry_id: 4, reason: 'error' });
    await new Promise(setImmediate);
    expect(fallbacks).toHaveLength(1);
  } finally {
    await host.destroy();
  }
});

test('the Linux host disables native playback for an incompatible compositor unless forced', () => {
  const file = new URL('../host.js', import.meta.url);
  const requireHost = createRequire(file);
  const module = { exports: {} };
  const env: Record<string, string> = { DISPLAY: ':test', VELA_LINUX_NATIVE: '' };
  let status: number | null = 0, probeCount = 0, payload = true;
  const overrides = {
    'node:fs': { existsSync: () => payload },
    'node:child_process': { spawnSync: (_file: string, args: string[]) => {
      expect(args).toEqual(['--probe']);
      probeCount++;
      return { status };
    } },
  };
  runInNewContext(readFileSync(file, 'utf8'), {
    module, __dirname: fileURLToPath(new URL('../', file)),
    require: (name: keyof typeof overrides) => overrides[name] ?? requireHost(name),
    process: { platform: 'linux', env },
  });
  const { available } = module.exports as typeof import('../host.js');
  expect(available()).toBe(true);
  status = 12;
  expect(available()).toBe(false);
  env.VELA_LINUX_NATIVE = 'force';
  expect(available()).toBe(true);
  status = 10;
  expect(available()).toBe(false);
  status = null;
  expect(available()).toBe(false);
  status = 0;
  payload = false;
  expect(available()).toBe(false);
  payload = true;
  env.VELA_LINUX_NATIVE = 'off';
  expect(available()).toBe(false);
  expect(probeCount).toBe(5);
  // KDE draws the video above Vela although the probe finds nothing wrong.
  env.VELA_LINUX_NATIVE = '';
  env.XDG_CURRENT_DESKTOP = 'KDE';
  expect(available()).toBe(false);
  env.VELA_LINUX_NATIVE = 'force';
  expect(available()).toBe(true);
});
