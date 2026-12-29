import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const compiler = process.env.VELA_KOTLINC || Bun.which('kotlinc');

(compiler ? test : test.skip)('card shadows share a silhouette key, retain their blur margins and bound raster allocations', async () => {
  const scratch = await mkdtemp(join(process.env.VELA_TEST_TMPDIR ?? tmpdir(), 'vela-card-shadow-'));
  try {
    const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/collection/CardShadow.kt');
    const probe = join(import.meta.dir, 'fixtures/CardShadowProbe.kt');
    const jar = join(scratch, 'shadow.jar');
    const compile = Bun.spawn([compiler!, source, probe, '-include-runtime', '-d', jar], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const classpath = [jar, process.env.VELA_KOTLIN_STDLIB].filter(Boolean).join(':');
    const run = Bun.spawn(['java', '-cp', classpath, 'app.ether.vela.collection.CardShadowProbeKt'], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}, 120_000);
