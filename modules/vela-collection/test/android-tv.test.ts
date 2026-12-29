import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const compiler = process.env.VELA_KOTLINC || Bun.which('kotlinc');

(compiler ? test : test.skip)('Android grid artwork bounds preview size, prioritizes new rows, and drops canceled work', async () => {
  const scratch = await mkdtemp(join(process.env.VELA_TEST_TMPDIR ?? tmpdir(), 'vela-grid-tv-'));
  try {
    const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/collection');
    const probe = join(import.meta.dir, 'fixtures/GridArtworkProbe.kt');
    const jar = join(scratch, 'grid.jar');
    const compile = Bun.spawn([compiler!, join(source, 'GridArtwork.kt'), join(source, 'GridNavigation.kt'), join(source, 'GridPosterAhead.kt'), probe,
      '-include-runtime', '-d', jar], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const classpath = [jar, process.env.VELA_KOTLIN_STDLIB].filter(Boolean).join(':');
    const run = Bun.spawn(['java', '-cp', classpath, 'app.ether.vela.collection.GridArtworkProbeKt'], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
