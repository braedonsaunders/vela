import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('Apple text captions scale with the picture and the viewer\'s size, and AppKit offers the subtitle look in the menu', async () => {
  const scratch = await mkdtemp(join(homedir(), '.scratch/tmp/vela-subtitle-appearance-'));
  try {
    const ios = join(import.meta.dir, '../ios');
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      '-I', join(import.meta.dir, '../native/caption-lift'),
      join(ios, 'CaptionGeometry.swift'), join(ios, 'SubtitleAppearance.swift'),
      join(import.meta.dir, 'fixtures/subtitle-appearance.swift'), '-o', join(scratch, 'probe')], {
      env: { ...process.env, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' }, stdout: 'pipe', stderr: 'pipe',
    });
    const errors = await new Response(compile.stderr).text();
    expect(await compile.exited, errors).toBe(0);
    const run = Bun.spawn([join(scratch, 'probe')], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}, 60_000); // swiftc on a busy machine takes longer than the runner's five seconds.
