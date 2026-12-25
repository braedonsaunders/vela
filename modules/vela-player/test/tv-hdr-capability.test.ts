import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('tvOS declares HDR on an unproven output, classifies refusals as the engine does, and reads the intended delivery', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-tv-hdr-'));
  try {
    const probe = join(scratch, 'probe');
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(import.meta.dir, '../ios/tvOS/TVHDRCapability.swift'),
      join(import.meta.dir, 'fixtures/tv-hdr-capability.swift'), '-o', probe], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const run = Bun.spawn([probe], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
