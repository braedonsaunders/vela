// Published URL history is authoritative. The per-version lock also catches edits
// to unreleased skins and retains the original hashes of retired versions.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inventory } from '../../../tools/release/inventory';
import { checkImmutableAssets } from '../release/immutable-assets';
import published from '../release/immutable-assets.published.json';
import { writeDocuments } from '../../../tools/skin-documents';

const lockFile = join(import.meta.dir, 'skin-versions.lock.json');

describe('built-in skin versions', () => {
  test('a skin whose files changed has a version never published with other bytes', async () => {
    const out = await mkdtemp(join(tmpdir(), 'vela-skins-'));
    try {
      const refs = await writeDocuments(join(out, 'skins'));
      const files = await inventory(out);
      checkImmutableAssets(files, published);
      const current: Record<string, string> = {};
      for (const ref of refs) {
        const prefix = `skins/${ref.id}/${ref.version}/`;
        const paths = files.map(file => file.path).filter(path => path.startsWith(prefix)).sort();
        const hash = createHash('sha256');
        for (const path of paths) {
          hash.update(path.slice(prefix.length)).update('\0').update(await readFile(join(out, path))).update('\0');
        }
        current[`${ref.id}@${ref.version}`] = hash.digest('hex');
      }
      const lock = JSON.parse(await readFile(lockFile, 'utf8')) as Record<string, string>;
      const updating = process.env.VELA_UPDATE_SKIN_LOCK === '1';
      for (const [key, hash] of Object.entries(current)) {
        if (key in lock) expect({ skin: key, hash }).toEqual({ skin: key, hash: lock[key]! });
        else if (!updating) throw new Error(`${key} is not in skin-versions.lock.json; after a deliberate version bump run VELA_UPDATE_SKIN_LOCK=1 bun test skin-versions`);
      }
      if (updating) {
        const next = { ...lock, ...current };
        await writeFile(lockFile, JSON.stringify(next, Object.keys(next).sort(), 2) + '\n');
      }
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});
