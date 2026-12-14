import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

(test.skipIf(process.platform !== 'darwin'))('Apple upscaling requires confirmed SDR at the current dimensions and a runtime scale', async () => {
  const scratch = await mkdtemp(join(homedir(), '.scratch/tmp/vela-upscaling-input-'));
  try {
    const binary = join(scratch, 'probe');
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(import.meta.dir, '../ios/Upscaling/VideoUpscaling.swift'),
      join(import.meta.dir, 'fixtures/upscaling-input.swift'), '-o', binary], { stderr: 'pipe' });
    const errors = await new Response(compile.stderr).text();
    expect(await compile.exited, errors).toBe(0);
    const run = Bun.spawn([binary], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 60_000);
