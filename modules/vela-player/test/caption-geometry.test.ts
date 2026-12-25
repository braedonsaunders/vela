import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('Apple styled and image cues keep their size over the whole picture; only those under the controls move up', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-caption-geometry-'));
  try {
    const swift = ['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules')];
    const options = {
      env: { ...process.env, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' },
      stdout: 'ignore', stderr: 'pipe',
    } as const;
    const compile = Bun.spawn([...swift, '-emit-executable', '-emit-module', '-module-name', 'CaptionHost',
      '-emit-module-path', join(scratch, 'CaptionHost.swiftmodule'),
      '-I', join(import.meta.dir, '../native/caption-lift'), join(import.meta.dir, '../ios/CaptionGeometry.swift'), join(import.meta.dir, 'fixtures/caption-geometry.swift'),
      '-o', join(scratch, 'probe')], options);
    const errors = await new Response(compile.stderr).text();
    expect(await compile.exited, errors).toBe(0);
    const run = Bun.spawn([join(scratch, 'probe')], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);

    // Xcode scans VelaPlayer's dependencies from the app without the pod's private -I path.
    const client = join(scratch, 'Client.swift');
    await Bun.write(client, 'import CaptionHost\n');
    const scan = Bun.spawn([...swift, '-scan-dependencies', '-I', scratch, client], options);
    const diagnostics = await new Response(scan.stderr).text();
    expect(await scan.exited, diagnostics).toBe(0);
    expect(diagnostics).not.toContain('unable to resolve module dependency');
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

const cc = Bun.which('cc');
(cc ? test : test.skip)('libass top dialogue excludes positioned, clipped and drawn typesetting', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-caption-ass-'));
  try {
    const probe = join(scratch, 'probe');
    const compile = Bun.spawn([cc!, '-std=c11', '-Wall', '-Wextra', '-Werror', '-I',
      join(import.meta.dir, '../native/caption-lift'), join(import.meta.dir, 'fixtures/caption-ass.c'),
      '-o', probe], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const run = Bun.spawn([probe], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
