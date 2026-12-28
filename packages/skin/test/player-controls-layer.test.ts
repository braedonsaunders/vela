import { expect, test } from 'bun:test';
import { join } from 'node:path';

test('native player controls keep their layout through hide and reveal', () => {
  const result = Bun.spawnSync([process.execPath, 'test', join(import.meta.dir, 'fixtures/player-controls-layer.ts')]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
});
