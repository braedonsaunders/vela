/** The Android stable document is signed over its exact UTF-8 bytes. */
import { androidUpdateOrigin } from './android-update-base.js';
export { androidUpdateOrigin };
export const androidUpdateChannel = androidUpdateOrigin + 'vela-stable/android.json';
export const androidPackageKind = (code: number) => code >= 1_000_000 ? 'tv' : 'phone';
export const androidAssetName = (version: string, kind: 'tv' | 'phone') =>
  `Vela-${version}-${kind === 'tv' ? 'androidtv' : 'android'}.apk`;

export type AndroidArtifact = { versionCode: number; url: string; bytes: number; sha256: string };
export type AndroidManifest = {
  version: string; minSdk: number; publishedAt: string; expiresAt: string;
  tv: AndroidArtifact; phone: AndroidArtifact;
};
export type AndroidUpdate = AndroidArtifact & Pick<AndroidManifest, 'version' | 'expiresAt'>;
export type UpdateFailure = 'signature' | 'manifest' | 'expired' | 'sdk' | 'url' | 'network' | 'space'
  | 'size' | 'hash' | 'package' | 'certificate' | 'version' | 'install' | 'cancelled' | 'settings' | 'storage';
export class UpdateError extends Error {
  constructor(readonly reason: UpdateFailure) { super(reason); }
}

const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const releaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const date = (value: unknown) => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
};

export function parseAndroidManifest(text: string): AndroidManifest {
  let manifest: AndroidManifest;
  try { manifest = JSON.parse(text); } catch { throw new UpdateError('manifest'); }
  if (!manifest || typeof manifest.version !== 'string' || !releaseVersion.test(manifest.version)
    || !integer(manifest.minSdk) || manifest.minSdk < 25 || !(date(manifest.expiresAt) > date(manifest.publishedAt))) {
    throw new UpdateError('manifest');
  }
  for (const kind of ['tv', 'phone'] as const) {
    const asset = manifest[kind];
    if (!asset || !integer(asset.versionCode) || asset.versionCode > 2_100_000_000
      || androidPackageKind(asset.versionCode) !== kind || !integer(asset.bytes) || asset.bytes > 2_147_483_647
      || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256) || typeof asset.url !== 'string') {
      throw new UpdateError('manifest');
    }
  }
  return manifest;
}

export function verifyUpdateURLs(manifest: AndroidManifest, base = androidUpdateOrigin) {
  for (const kind of ['tv', 'phone'] as const) {
    if (manifest[kind].url !== base + `v${manifest.version}/` + androidAssetName(manifest.version, kind)) {
      throw new UpdateError('url');
    }
  }
}

export type AndroidInstall = { version: string; versionCode: number; sdk: number; packageName: string; certificates: string[] };
export function selectAndroidUpdate(text: string, signatureValid: boolean, installed: AndroidInstall, now: number, base = androidUpdateOrigin): AndroidUpdate | undefined {
  if (!signatureValid) throw new UpdateError('signature');
  const manifest = parseAndroidManifest(text);
  if (date(manifest.expiresAt) <= now) throw new UpdateError('expired');
  const asset = manifest[androidPackageKind(installed.versionCode)];
  if (asset.versionCode <= installed.versionCode) return;
  verifyUpdateURLs(manifest, base);
  if (manifest.minSdk > installed.sdk) throw new UpdateError('sdk');
  return { ...asset, version: manifest.version, expiresAt: manifest.expiresAt };
}

export function verifyUpdateBytes(update: AndroidUpdate, actual: { bytes: number; sha256: string }) {
  if (actual.bytes !== update.bytes) throw new UpdateError('size');
  if (actual.sha256 !== update.sha256) throw new UpdateError('hash');
}

export function verifyUpdatePackage(update: AndroidUpdate, installed: AndroidInstall,
  candidate: Pick<AndroidInstall, 'packageName' | 'certificates' | 'versionCode' | 'version'> | null) {
  if (candidate?.packageName !== installed.packageName) throw new UpdateError('package');
  const expected = [...new Set(installed.certificates)].sort();
  const actual = [...new Set(candidate.certificates)].sort();
  if (!expected.length || expected.length !== actual.length || expected.some((cert, index) => cert !== actual[index])) {
    throw new UpdateError('certificate');
  }
  if (candidate.versionCode !== update.versionCode || candidate.version !== update.version) throw new UpdateError('version');
}

export const updateCheckInterval = 86_400_000;
export const updateCheckDue = (last: number, now: number) => !Number.isFinite(last) || !last || now - last >= updateCheckInterval;
export const showUpdateNotice = (version: string, seen: string, homeIdle: boolean) =>
  homeIdle && !seen.split(',').includes(version);
