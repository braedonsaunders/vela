import { createReadStream } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { androidAssetName, androidUpdateOrigin, parseAndroidManifest, verifyUpdateURLs,
  type AndroidManifest } from '../../packages/core/src/android-update';
import { apkManifest, apkReleaseInfo, assertAndroidApkBase } from './android-artifacts';
import { verifySignature } from './signing';

export const androidChannelName = 'android.json';
const kinds = ['tv', 'phone'] as const;

async function apkDigest(path: string) {
  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: digest.digest('hex'), bytes };
}

export async function checkAndroidApkBases(dir: string, version: string) {
  for (const kind of kinds) {
    const file = join(dir, androidAssetName(version, kind));
    if (await Bun.file(file).exists()) assertAndroidApkBase(await apkManifest(file));
  }
}

export async function prepareAndroidManifest(input: string, output: string, version: string, publishedAt: Date, expiresAt: Date,
  publicKey: string, base = androidUpdateOrigin) {
  async function asset(kind: typeof kinds[number]) {
    const name = androidAssetName(version, kind);
    const file = join(output, name);
    await copyFile(join(input, name), file);
    const info = apkReleaseInfo(await apkManifest(file), publicKey, base);
    if (info.version !== version) throw new Error(`APK does not match release version: ${name}`);
    return {
      minSdk: info.minSdk,
      ref: { versionCode: info.versionCode, url: base + `v${version}/` + name, ...await apkDigest(file) },
    };
  }
  const tv = await asset('tv');
  const phone = await asset('phone');
  if (tv.minSdk !== phone.minSdk) throw new Error('TV and phone APKs must have the same minimum SDK');
  return {
    version, minSdk: tv.minSdk, publishedAt: publishedAt.toISOString(), expiresAt: expiresAt.toISOString(),
    tv: tv.ref, phone: phone.ref,
  };
}

export async function writeSignedAndroidManifest(file: string, manifest: AndroidManifest, publicKey: string,
  signFile: (file: string) => Promise<string>, base = androidUpdateOrigin) {
  const text = JSON.stringify(manifest, null, 2) + '\n';
  verifyUpdateURLs(parseAndroidManifest(text), base);
  await writeFile(file, text, { flag: 'wx' });
  const signature = await signFile(file);
  verifySignature(await readFile(file), signature, publicKey);
  await writeFile(file + '.sig', signature.trim() + '\n', { flag: 'wx' });
}

export async function verifyAndroidChannel(dir: string, version: string, publicKey: string) {
  const descriptor = join(dir, androidChannelName);
  const bytes = await readFile(descriptor);
  verifySignature(bytes, await readFile(descriptor + '.sig', 'utf8'), publicKey);
  const manifest = parseAndroidManifest(bytes.toString('utf8'));
  if (manifest.version !== version || Date.parse(manifest.expiresAt) <= Date.now()) throw new Error('Invalid or expired Android release');
  verifyUpdateURLs(manifest);
  const versioned = [];
  const aliases = [];
  for (const kind of kinds) {
    const file = join(dir, androidAssetName(version, kind));
    const alias = join(dir, kind === 'tv' ? 'Vela-androidtv.apk' : 'Vela-android.apk');
    const expected = manifest[kind];
    const info = apkReleaseInfo(await apkManifest(file), publicKey);
    if (info.version !== version || info.versionCode !== expected.versionCode || info.minSdk !== manifest.minSdk) {
      throw new Error(`Android manifest differs from the packaged ${kind} APK`);
    }
    await copyFile(file, alias);
    for (const path of [file, alias]) {
      const actual = await apkDigest(path);
      if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
        throw new Error(`Android APK bytes differ from the signed ${kind} asset`);
      }
    }
    versioned.push({ path: file, sha256: expected.sha256 });
    aliases.push(alias);
  }
  return { versioned, aliases, metadata: [descriptor, descriptor + '.sig'] };
}

export function androidPublicationPlan(version: string, channel: Awaited<ReturnType<typeof verifyAndroidChannel>>) {
  return [
    { tag: `v${version}`, files: channel.versioned.map(asset => basename(asset.path)) },
    { tag: 'vela-stable', files: channel.aliases.map(path => basename(path)) },
    { tag: 'vela-stable', files: channel.metadata.map(path => basename(path)) },
  ];
}
