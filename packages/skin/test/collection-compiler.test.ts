import { expect, test } from 'bun:test';
import { join } from 'node:path';

test('skin cards compile to native drawing lists', () => {
  // Keep the React Native stand-in out of other skin tests.
  const result = Bun.spawnSync([process.execPath, 'test', join(import.meta.dir, 'fixtures/collection-compiler.ts')]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}, 60_000);
