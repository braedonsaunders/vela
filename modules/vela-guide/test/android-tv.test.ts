import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const compiler = process.env.VELA_KOTLINC || Bun.which('kotlinc');

(compiler ? test : test.skip)('Android TV guide motion and cached intervals run without Android', async () => {
  const scratch = await mkdtemp(join(process.env.VELA_TEST_TMPDIR ?? tmpdir(), 'vela-guide-tv-'));
  try {
    const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/guide');
    const probe = join(import.meta.dir, 'fixtures/GuideTvProbe.kt');
    const jar = join(scratch, 'tv.jar');
    const compile = Bun.spawn([compiler!, join(source, 'HeldPress.kt'), join(source, 'GuideNavigation.kt'), join(source, 'GuideRowDelivery.kt'),
      probe, '-include-runtime', '-d', jar], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const classpath = [jar, process.env.VELA_KOTLIN_STDLIB].filter(Boolean).join(':');
    const run = Bun.spawn(['java', '-cp', classpath, 'app.ether.vela.guide.GuideTvProbeKt'], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
