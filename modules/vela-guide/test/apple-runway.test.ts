import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('Apple guide verifies delivered rows, advances their clock and reserves loaded runway', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-runway-'));
  const program = join(scratch, 'probe');
  try {
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(import.meta.dir, '../ios/GuideRunway.swift'), join(import.meta.dir, '../ios/GuideRowDelivery.swift'),
      join(import.meta.dir, '../ios/GuideListingClock.swift'), join(import.meta.dir, '../ios/GuideTVTravel.swift'),
      join(import.meta.dir, '../ios/GuideTVSelection.swift'), join(import.meta.dir, '../ios/GuidePlace.swift'), join(import.meta.dir, 'fixtures/guide-runway.swift'),
      '-o', program], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const run = Bun.spawn([program], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
