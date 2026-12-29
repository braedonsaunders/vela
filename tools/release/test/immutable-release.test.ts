import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { publishedAssetsPath } from '../../../packages/skin/release/immutable-assets';
import { sha256 } from '../inventory';

const version = '9.8.7';
const revision = 'a'.repeat(40);
const manifestName = `vela-${version}.manifest.json`;
const archiveName = `vela-${version}.tar.gz`;
const path = 'skins/example/1.0.1/document.json';
const digest = 'b'.repeat(64);
const manifest = JSON.stringify({
  schemaVersion: 1, version, sourceDirty: false, sourceRevision: revision,
  files: [{ path, sha256: digest }],
});
const source = resolve(import.meta.dir, '../../..');

async function inCheckout(check: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'vela-release-guard-'));
  try {
    for (const file of [
      'tools/release/sign.ts', 'tools/release/signing.ts', 'tools/release/publish.ts',
      'tools/release/inventory.ts', 'tools/release/windows-assets.ts',
      'tools/release/android-artifacts.ts', 'tools/release/android-channel.ts', 'packages/core/src/android-update.ts',
      'packages/core/src/android-update-base.js',
      'packages/skin/release/immutable-assets.ts', 'packages/skin/release/record-immutable-assets.ts',
    ]) {
      const target = join(root, file);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(source, file), target);
    }
    await writeFile(join(root, publishedAssetsPath), '{}');
    await check(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('signing stops on a collision before copying assets or accessing a signing key', async () => {
  await inCheckout(async root => {
    const output = join(root, '.artifacts/release');
    await mkdir(output, { recursive: true });
    await writeFile(join(output, manifestName), manifest);
    await writeFile(join(root, publishedAssetsPath), JSON.stringify({ [path]: ['c'.repeat(64)] }));
    const result = Bun.spawnSync([process.execPath, 'tools/release/sign.ts', version], {
      cwd: root, env: { PATH: '' },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain('Immutable asset URL has different content');
    expect(result.stderr.toString()).toContain(path);
    expect(await Bun.file(join(output, `signed-${version}/vela-${version}.release.json`)).exists()).toBe(false);
  });
});

test('publication records the verified inventory only after the versioned release succeeds', async () => {
  await inCheckout(async root => {
    const archive = 'fictional archive';
    const release = join(root, 'signed');
    await mkdir(release);
    const asset = (name: string, bytes: string) => ({
      url: `https://github.com/braedonsaunders/vela/releases/download/v${version}/${name}`,
      bytes: Buffer.byteLength(bytes), sha256: sha256(bytes),
    });
    const descriptor = JSON.stringify({
      schemaVersion: 1, kind: 'vela-release', channel: 'stable', version, sourceDirty: false,
      sourceRevision: revision, playerAssetsDigest: digest, protocol: { minInclusive: 0, maxInclusive: 0 },
      minimumEtherVersion: '0.3.13', publishedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      archive: asset(archiveName, archive), manifest: asset(manifestName, manifest),
    });
    const { privateKey } = generateKeyPairSync('ed25519');
    const seed = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('base64');
    const signature = sign(null, Buffer.from(descriptor), privateKey).toString('base64');
    await writeFile(join(root, 'production-v1.key'), seed, { mode: 0o600 });
    for (const [name, bytes] of [
      [archiveName, archive], [manifestName, manifest],
      [`vela-${version}.release.json`, descriptor], [`vela-${version}.release.json.sig`, signature],
      ['channel.json', descriptor], ['channel.json.sig', signature],
    ]) await writeFile(join(release, name), bytes);

    await writeFile(join(root, 'gh'), `#!/bin/sh
case "$2:$3" in
  view:v${version}) exit 1 ;;
  create:v${version}) exit 0 ;;
  edit:v${version}) exit "$MOCK_PUBLISH_EXIT" ;;
  view:vela-stable) /usr/bin/grep -q '${digest}' '${publishedAssetsPath}' ;;
  upload:vela-stable) exit "$MOCK_CHANNEL_EXIT" ;;
  edit:vela-stable) exit 0 ;;
  *) exit 8 ;;
esac
`, { mode: 0o700 });
    const run = (argument: string, status = '0', channelStatus = '0') => Bun.spawnSync([
      process.execPath, 'tools/release/publish.ts', version, `--output-dir=${release}`, argument,
    ], { cwd: root, env: { PATH: root, VELA_SIGNING_KEY_DIR: root, MOCK_PUBLISH_EXIT: status, MOCK_CHANNEL_EXIT: channelStatus } });
    const readRecord = async () => JSON.parse(await readFile(join(root, publishedAssetsPath), 'utf8'));

    expect(run('--dry-run').exitCode).toBe(0);
    expect(await readRecord()).toEqual({});
    expect(run(`--approved=${version}`, '1').exitCode).not.toBe(0);
    expect(await readRecord()).toEqual({});
    await writeFile(join(release, manifestName), manifest + '\n');
    expect(run(`--approved=${version}`).stderr.toString()).toContain('Signed asset mismatch');
    expect(await readRecord()).toEqual({});
    await writeFile(join(release, manifestName), manifest);
    await writeFile(join(root, publishedAssetsPath), JSON.stringify({ [path]: ['c'.repeat(64)] }));
    expect(run(`--approved=${version}`).stderr.toString()).toContain(path);
    await writeFile(join(root, publishedAssetsPath), '{}');
    expect(run(`--approved=${version}`, '0', '1').exitCode).not.toBe(0);
    expect(await readRecord()).toEqual({ [path]: [digest] });
    const result = run(`--approved=${version}`);
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    expect(await readRecord()).toEqual({ [path]: [digest] });
  });
});
