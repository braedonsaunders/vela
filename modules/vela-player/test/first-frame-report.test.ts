import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The Apple player tells the server buffering until a video load's first frame, and reports the frame's
// arrival at once, whatever the phase was when it last reported.
(process.platform === 'darwin' ? test : test.skip)('Apple playback reports buffering until the first frame and the frame at once', async () => {
  const scratch = await mkdtemp(join(homedir(), '.scratch/tmp/vela-first-frame-'));
  try {
    const ios = join(import.meta.dir, '../ios');
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(ios, 'PlayerState.swift'), join(import.meta.dir, 'fixtures/first-frame-report.swift'), '-o', join(scratch, 'probe')], {
      env: { ...process.env, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' }, stdout: 'pipe', stderr: 'pipe',
    });
    const errors = await new Response(compile.stderr).text();
    expect(await compile.exited, errors).toBe(0);
    const run = Bun.spawn([join(scratch, 'probe')], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}, 60_000);
