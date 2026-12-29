import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertInstallPermission, apkReleaseInfo } from '../android-artifacts';
import { androidChannelName, writeSignedAndroidManifest } from '../android-channel';
import { verifySignature } from '../signing';

const permission = 'android.permission.REQUEST_INSTALL_PACKAGES';
const manifest = (permissions = '') =>
  `<manifest package="app.ether.vela" android:versionCode="1003030" android:versionName="0.3.30"><uses-sdk android:minSdkVersion="25"/>${permissions}</manifest>`;

test('Android release guard rejects an AAB with install permission and an APK without it', () => {
  const withPermission = manifest(`<uses-permission android:name="${permission}" />`);
  expect(() => assertInstallPermission(withPermission, 'aab')).toThrow('AAB contains REQUEST_INSTALL_PACKAGES');
  expect(() => assertInstallPermission(manifest(`<uses-permission-sdk-23 android:name='${permission}'/>`), 'aab')).toThrow('AAB contains REQUEST_INSTALL_PACKAGES');
  expect(() => assertInstallPermission(manifest(), 'apk')).toThrow('APK lacks REQUEST_INSTALL_PACKAGES');
  expect(() => assertInstallPermission(manifest(), 'aab')).not.toThrow();
  expect(() => apkReleaseInfo(withPermission, 'fixture-pin')).toThrow('APK does not trust the Android release signing identity');
  expect(apkReleaseInfo(withPermission)).toEqual({ version: '0.3.30', versionCode: 1_003_030, minSdk: 25 });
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
