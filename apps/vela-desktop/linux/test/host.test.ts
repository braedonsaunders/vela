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
  let tick: () => void;
  let position: number | null = null;
  let startFile: () => void;
  let entry = 0;
  const overrides = {
    'node:child_process': {
      spawn: () => { queueMicrotask(() => child.stdout.emit('data', 'ready test')); return child; },
      spawnSync: () => ({ status: 0, stdout: '' }),
    },
    'node:fs': { ...requireHost('node:fs'), existsSync: () => true },
    './mpv-ipc': { connect: (_socket: string, onEvent: (event: object) => void) => ({
      command: async (command: string, property: string) => {
        if (command === 'loadfile') startFile = () => onEvent({ event: 'start-file', playlist_entry_id: ++entry });
        if (command === 'stop') position = null;
        if (command === 'get_property' && property === 'time-pos') return position;
        return null;
      },
      close() {},
    }) },
    './media-proxy': { createProxy: async () => ({ register: (url: string) => url, close() {} }) },
    electron: { app: { getPath: () => '/unused' } },
  };

  runInNewContext(readFileSync(file, 'utf8'), {
    module, __dirname: fileURLToPath(new URL('../', file)),
    require: (name: keyof typeof overrides) => overrides[name] ?? requireHost(name),
    process: { platform: 'linux', env: { DISPLAY: ':test' } },
    setInterval: (callback: () => void) => { tick = callback; }, clearInterval() {},
    setTimeout,
  });
  const { create } = module.exports as typeof import('../host.js');
  const host = await create({ window, emit: (event: string, value: Record<string, unknown>) => {
    if (event === 'snapshot') snapshots.push(value);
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

    startFile!();
    position = 10;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 1, strategy: 'direct' });

    const pending = { id: 'transcode', kind: 'transcode', transport: 'hls', readiness: 'preparing' };
    await host.update({ plan: { ...plan, paths: [pending], selectedPathId: pending.id, revision: 2, sourceGeneration: 2 } });
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 2, state: 'loading', strategy: null });
    expect(snapshots.at(-1)?.mpv).toBeUndefined();

    const ready = { ...pending, readiness: 'ready', url: 'https://example.test/hls' };
    await host.update({ plan: { ...plan, paths: [ready], selectedPathId: ready.id, revision: 3, sourceGeneration: 2 } });
    startFile!();
    position = 10;
    tick!();
    await new Promise(setImmediate);
    expect(snapshots.at(-1)).toMatchObject({ sourceGeneration: 2, strategy: 'transcode' });
  } finally {
    await host.destroy();
  }
});
