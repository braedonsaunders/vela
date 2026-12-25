import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('Apple matches declared CEA channels and services without conflating named sidecars', async () => {
  const scratch = await mkdtemp(join(homedir(), '.scratch/tmp/vela-caption-declarations-'));
  try {
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(import.meta.dir, '../ios/HLSCaptionDeclaration.swift'),
      join(import.meta.dir, 'fixtures/hls-caption-declaration.swift'), '-o', join(scratch, 'probe')], { stderr: 'pipe' });
    const compileErrors = await new Response(compile.stderr).text();
    expect(await compile.exited, compileErrors).toBe(0);
    const run = Bun.spawn([join(scratch, 'probe')], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
