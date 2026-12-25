import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('Apple detects HEVC Dolby Vision from format atoms or the active HLS variant', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-hls-dolby-vision-'));
  try {
    const probe = join(scratch, 'probe');
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(import.meta.dir, '../ios/HLSCaptionDeclaration.swift'),
      join(import.meta.dir, 'fixtures/hls-dolby-vision.swift'), '-o', probe], { stderr: 'pipe' });
    const compileErrors = await new Response(compile.stderr).text();
    expect(await compile.exited, compileErrors).toBe(0);
    const run = Bun.spawn([probe], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
