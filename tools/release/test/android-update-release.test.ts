import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { androidUpdateBaseForBuild, androidUpdateBaseMetadata, androidUpdateOrigin } from '../../../packages/core/src/android-update-base.js';
import { androidAssetName } from '../../../packages/core/src/android-update';
import { assertInstallPermission, apkReleaseInfo, assertAndroidApkBase, assertPlayManifest } from '../android-artifacts';
import { androidChannelName, androidPublicationPlan, writeSignedAndroidManifest } from '../android-channel';
import { verifySignature } from '../signing';

const permission = 'android.permission.REQUEST_INSTALL_PACKAGES';
const labBase = 'https://updates.example.test:8443/lab/vela/';
const manifest = (entries = '', base = androidUpdateOrigin, versionCode = 1_003_030) =>
  `<manifest package="app.ether.vela" android:versionCode="${versionCode}" android:versionName="0.3.30">
    <uses-sdk android:minSdkVersion="25"/>
    <application><meta-data android:name="${androidUpdateBaseMetadata}" android:value="${base}"/></application>
    ${entries}
  </manifest>`;

test('Android release guard rejects an AAB with install permission and an APK without it', () => {
  const withPermission = manifest(`<uses-permission android:name="${permission}" />`);
  expect(() => assertInstallPermission(withPermission, 'aab')).toThrow('AAB contains REQUEST_INSTALL_PACKAGES');
  expect(() => assertInstallPermission(manifest(`<uses-permission-sdk-23 android:name='${permission}'/>`), 'aab')).toThrow('AAB contains REQUEST_INSTALL_PACKAGES');
  expect(() => assertInstallPermission(manifest(), 'apk')).toThrow('APK lacks REQUEST_INSTALL_PACKAGES');
  expect(() => assertInstallPermission(manifest(), 'aab')).not.toThrow();
  expect(() => apkReleaseInfo(withPermission, 'fixture-pin')).toThrow('APK does not trust the Android release signing identity');
  expect(apkReleaseInfo(withPermission)).toEqual({ version: '0.3.30', versionCode: 1_003_030, minSdk: 25 });
});

test('Play rejects updater metadata even when install permission is absent', () => {
  expect(() => assertPlayManifest('<manifest><application/></manifest>')).not.toThrow();
  for (const name of [androidUpdateBaseMetadata, 'app.ether.vela.UPDATE_PUBLIC_KEYS']) {
    expect(() => assertPlayManifest(`<manifest><application>
      <meta-data android:name="${name}" android:value="fixture"/>
    </application></manifest>`)).toThrow('AAB contains Android updater metadata');
  }
});

test('Android publication puts versioned APKs before stable aliases and the signed channel', () => {
  const plan = androidPublicationPlan('0.3.30', {
    versioned: ['androidtv', 'android'].map(kind => ({ path: `/stage/Vela-0.3.30-${kind}.apk`, sha256: 'fixture' })),
    aliases: ['/stage/Vela-androidtv.apk', '/stage/Vela-android.apk'],
    metadata: ['/stage/android.json', '/stage/android.json.sig'],
  });
  expect(plan).toEqual([
    { tag: 'v0.3.30', files: ['Vela-0.3.30-androidtv.apk', 'Vela-0.3.30-android.apk'] },
    { tag: 'vela-stable', files: ['Vela-androidtv.apk', 'Vela-android.apk'] },
    { tag: 'vela-stable', files: ['android.json', 'android.json.sig'] },
  ]);
});

test('Android release signs android.json over its exact bytes with Ed25519', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vela-android-release-test-'));
  try {
    const file = join(dir, androidChannelName);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pin = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
    const base = 'https://github.com/braedonsaunders/vela/releases/download/v0.3.30/';
    const version = '0.3.30';
    const expected = {
      version, minSdk: 25, publishedAt: '2026-12-28T00:00:00.000Z', expiresAt: '2027-01-27T00:00:00.000Z',
      tv: { versionCode: 1_003_030, url: base + 'Vela-0.3.30-androidtv.apk', bytes: 500, sha256: '1'.repeat(64) },
      phone: { versionCode: 3_030, url: base + 'Vela-0.3.30-android.apk', bytes: 600, sha256: '2'.repeat(64) },
    };
    await writeSignedAndroidManifest(file, expected, pin, async path =>
      sign(null, await readFile(path), privateKey).toString('base64'));
    const bytes = await readFile(file);
    const signature = await readFile(file + '.sig', 'utf8');
    expect(JSON.parse(bytes.toString())).toEqual(expected);
    expect(() => verifySignature(bytes, signature, pin)).not.toThrow();
    expect(() => verifySignature(Buffer.concat([bytes, Buffer.from(' ')]), signature, pin)).toThrow('Release signature verification failed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Android release build accepts a canonical lab URL only with the lab flag', () => {
  expect(androidUpdateBaseForBuild({})).toBe(androidUpdateOrigin);
  expect(() => androidUpdateBaseForBuild({ VELA_ANDROID_UPDATE_BASE: labBase })).toThrow('requires VELA_ANDROID_LAB_UPDATES=1');
  const buildBase = (base: string) => androidUpdateBaseForBuild({
    VELA_ANDROID_LAB_UPDATES: '1', VELA_ANDROID_UPDATE_BASE: base,
  });
  expect(buildBase(labBase)).toBe(labBase);
  for (const url of [
    'http://updates.example.test/lab/',
    'https://user@updates.example.test/lab/',
    'https://-updates.example.test/lab/',
    'https://updates.example.test/lab',
    'https://updates.example.test/lab/../other/',
    'https://updates.example.test/lab/%2e%2e/other/',
    'https://updates.example.test/lab/?',
    'https://updates.example.test/lab/#fragment',
  ]) {
    expect(() => buildBase(url)).toThrow('Expected a canonical HTTPS Android update base directory');
  }
  expect(() => assertAndroidApkBase(manifest('', labBase))).toThrow('APK must carry Android update base');
  expect(() => assertAndroidApkBase(manifest())).not.toThrow();
});

async function withLabApks(pin: string, run: (dir: string, env: NodeJS.ProcessEnv) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'vela-lab-apks-test-'));
  try {
    const analyzer = join(dir, 'apkanalyzer');
    await writeFile(analyzer, '#!/bin/sh\n/bin/cat "$3"\n', { mode: 0o700 });
    for (const kind of ['tv', 'phone'] as const) {
      await writeFile(join(dir, androidAssetName('0.3.30', kind)), manifest(
        `<uses-permission android:name="${permission}"/>
         <application><meta-data android:name="app.ether.vela.UPDATE_PUBLIC_KEYS" android:value="ed25519:${pin}"/></application>`,
        labBase, kind === 'tv' ? 1_003_030 : 3_030,
      ));
    }
    await run(dir, {
      ...process.env, APKANALYZER: analyzer, VELA_SIGNING_KEY_DIR: join(dir, 'absent'), VELA_SIGNING_HELPER: '/usr/bin/false',
      VELA_ANDROID_LAB_UPDATES: '1', VELA_ANDROID_UPDATE_BASE: labBase,
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const releasePath = (name: string) => join(import.meta.dir, '..', name);

test('Android release entry point runs isolated APK-only and Play prebuilds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vela-android-wrapper-'));
  try {
    await mkdir(join(dir, 'tools'));
    await mkdir(join(dir, 'bin'));
    await mkdir(join(dir, 'apps/vela/android'), { recursive: true });
    await writeFile(join(dir, 'apps/vela/android/gradlew'), '#!/bin/sh\ntest "$1" = --stop\n', { mode: 0o700 });
    await writeFile(join(dir, 'tools/android-release.sh'), await readFile(releasePath('../android-release.sh')));
    await writeFile(join(dir, 'tools/android-env.sh'), 'export GRADLE_USER_HOME="$FIXTURE/gradle-home"\n');
    await writeFile(join(dir, 'tools/android-tv.sh'), `#!/bin/bash
set -eu
printf '%s|%s|%s\\n' "$VELA_ANDROID_DISTRIBUTION" "\${VELA_ANDROID_UPDATE_PUBLIC_KEYS:-}" "$*" >>"$FIXTURE/calls"
outputs="$FIXTURE/gradle-build/android/Vela/app/outputs"
case "$VELA_ANDROID_DISTRIBUTION" in
  apk) artifact="$outputs/apk/release/app-release.apk" ;;
  aab) artifact="$outputs/bundle/release/app-release.aab" ;;
esac
[[ ! -e "$artifact" ]]
mkdir -p "$(dirname "$artifact")"
printf 'fixture' >"$artifact"
`, { mode: 0o700 });
    await writeFile(join(dir, 'bin/node'), '#!/bin/sh\necho 0.3.30\n', { mode: 0o700 });
    await writeFile(join(dir, 'bin/bun'), '#!/bin/sh\ntest -s "$2"\n', { mode: 0o700 });
    await writeFile(join(dir, 'bin/sha256sum'), '#!/bin/sh\ntest -s "$1"\n', { mode: 0o700 });
    const outputs = join(dir, 'gradle-build/android/Vela/app/outputs');
    for (const [format, folder] of [['apk', 'apk'], ['aab', 'bundle']] as const) {
      const release = join(outputs, folder, 'release');
      await mkdir(release, { recursive: true });
      await writeFile(join(release, `app-release.${format}`), 'stale fixture');
    }
    const env = {
      PATH: join(dir, 'bin') + ':/usr/bin:/bin', FIXTURE: dir,
      VELA_ANDROID_KEYSTORE: join(dir, 'tools/android-env.sh'),
      VELA_ANDROID_STORE_PASSWORD: 'fixture', VELA_ANDROID_KEY_PASSWORD: 'fixture',
      VELA_ANDROID_UPDATE_PUBLIC_KEYS: 'public-fixture',
    };
    for (const variant of ['--apk-only', '--play']) {
      const result = Bun.spawnSync(['/bin/bash', join(dir, 'tools/android-release.sh'), '--phone', variant, join(dir, 'out')], { env });
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
    }
    expect(await readFile(join(dir, 'calls'), 'utf8')).toBe(
      'apk|public-fixture|--prebuild --no-install --phone\naab||--prebuild --bundle --phone\n',
    );
    for (const format of ['apk', 'aab']) {
      expect(await readFile(join(dir, 'out', `Vela-0.3.30-android.${format}`), 'utf8')).toBe('fixture');
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Android release check, signing, and publication all reject a lab-built APK', async () => {
  await withLabApks('fixture-pin', async (dir, env) => {
    for (const args of [
      ['android-artifacts.ts', join(dir, androidAssetName('0.3.30', 'tv'))],
      ['sign.ts', '0.3.30', `--android-dir=${dir}`],
      ['publish.ts', '0.3.30', '--dry-run', `--output-dir=${dir}`],
    ]) {
      const [tool, ...argv] = args;
      const result = Bun.spawnSync([process.execPath, releasePath(tool!), ...argv], { env });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(`APK must carry Android update base ${androidUpdateOrigin}`);
    }
  });
});

test('Android release lab signer writes the exact signed static tree with its test identity', async () => {
  const { createHash, createPrivateKey, createPublicKey } = await import('node:crypto');
  // The helper derives an in-memory fixture identity independently in each subprocess.
  const seedLabel = 'Vela Android update signer fixture';
  const fixture = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), createHash('sha256').update(seedLabel).digest()]),
    format: 'der', type: 'pkcs8',
  });
  const pin = createPublicKey(fixture).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  await withLabApks(pin, async (dir, env) => {
    const helper = join(dir, 'sign-fixture');
    await writeFile(helper, `#!${process.execPath}
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
const [op, identity, file] = process.argv.slice(2);
if (identity !== 'lab-test-v1') process.exit(1);
const seed = createHash('sha256').update(${JSON.stringify(seedLabel)}).digest();
const fixture = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
if (op === 'public') console.log(createPublicKey(fixture).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64'));
else if (op === 'sign') console.log(sign(null, readFileSync(file), fixture).toString('base64'));
else process.exit(1);
`, { mode: 0o700 });
    const out = join(dir, 'static');
    const run = Bun.spawnSync([
      process.execPath, releasePath('sign.ts'), '0.3.30', '--test-key',
      `--android-dir=${dir}`, `--base-url=${labBase}`, `--output-dir=${out}`,
    ], { env: { ...env, VELA_SIGNING_HELPER: helper } });
    expect(run.stderr.toString()).toBe('');
    expect(run.exitCode).toBe(0);
    const file = join(out, 'vela-stable', androidChannelName);
    const bytes = await readFile(file);
    const signature = await readFile(file + '.sig', 'utf8');
    expect(() => verifySignature(bytes, signature, pin)).not.toThrow();
    const signed = JSON.parse(bytes.toString());
    for (const kind of ['tv', 'phone'] as const) {
      const name = androidAssetName('0.3.30', kind);
      const staged = await readFile(join(out, 'v0.3.30', name));
      expect(staged.equals(await readFile(join(dir, name)))).toBe(true);
      expect(signed[kind]).toEqual({
        versionCode: kind === 'tv' ? 1_003_030 : 3_030,
        url: labBase + 'v0.3.30/' + name,
        bytes: staged.length,
        sha256: createHash('sha256').update(staged).digest('hex'),
      });
    }
    const publish = Bun.spawnSync([process.execPath, releasePath('publish.ts'), '0.3.30', '--dry-run', `--output-dir=${out}`], { env });
    expect(publish.exitCode).not.toBe(0);
    expect(publish.stderr.toString()).toContain('Android lab channels cannot be published');
  });
});
