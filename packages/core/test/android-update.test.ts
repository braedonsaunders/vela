import { expect, test } from 'bun:test';
import {
  androidAssetName, androidPackageKind, androidUpdateOrigin, parseAndroidManifest, selectAndroidUpdate,
  showUpdateNotice, UpdateError, updateCheckDue, updateCheckInterval, verifyUpdateBytes, verifyUpdatePackage,
  type AndroidInstall, type AndroidManifest,
} from '../src/android-update';
import { AndroidUpdater, type AndroidUpdateHost } from '../src/android-update-controller';

const now = Date.parse('2026-12-28T12:00:00.000Z');
const version = '0.3.31';
const release: AndroidManifest = {
  version, minSdk: 25, publishedAt: '2026-12-28T00:00:00.000Z', expiresAt: '2027-01-27T00:00:00.000Z',
  tv: { versionCode: 1_003_031, url: androidUpdateOrigin + 'v' + version + '/' + androidAssetName(version, 'tv'), bytes: 500, sha256: 'a'.repeat(64) },
  phone: { versionCode: 3_031, url: androidUpdateOrigin + 'v' + version + '/' + androidAssetName(version, 'phone'), bytes: 600, sha256: 'b'.repeat(64) },
};
const installed: AndroidInstall = {
  version: '0.3.30', versionCode: 1_003_030, sdk: 25, packageName: 'app.ether.vela', certificates: ['cert-A'],
};
const select = (manifest = release, valid = true, app = installed, time = now) =>
  selectAndroidUpdate(JSON.stringify(manifest), valid, app, time);

test('Android updater parses both APKs and chooses by installed version code', () => {
  expect(parseAndroidManifest(JSON.stringify(release))).toEqual(release);
  expect(androidPackageKind(999_999)).toBe('phone');
  expect(androidPackageKind(1_000_000)).toBe('tv');
  expect(select()?.url).toBe(release.tv.url);
  expect(select(release, true, { ...installed, versionCode: 3_030 })?.url).toBe(release.phone.url);
  expect(() => parseAndroidManifest('{"version":false}')).toThrow(new UpdateError('manifest'));
  expect(() => select({ ...release, phone: { ...release.phone, versionCode: 1_000_000 } })).toThrow(new UpdateError('manifest'));
});

test('Android updater refuses bad signatures and expired manifests before using their URLs', () => {
  expect(() => selectAndroidUpdate('{', false, installed, now)).toThrow(new UpdateError('signature'));
  expect(() => select(release, true, installed, Date.parse(release.expiresAt))).toThrow(new UpdateError('expired'));
});

test('Android updater declines same and older version codes', () => {
  expect(select(release, true, { ...installed, versionCode: release.tv.versionCode })).toBeUndefined();
  expect(select(release, true, { ...installed, versionCode: release.tv.versionCode + 1 })).toBeUndefined();
});

test('Android updater refuses foreign URLs, aliases, and unsupported SDKs', () => {
  for (const url of [release.tv.url.replace('github.com', 'example.org'), release.tv.url.replace('/v0.3.31/', '/vela-stable/'),
    release.tv.url + '?download=yes', release.tv.url.replace('braedonsaunders/vela', 'elsewhere/vela')]) {
    expect(() => select({ ...release, tv: { ...release.tv, url } })).toThrow(new UpdateError('url'));
  }
  expect(() => select({ ...release, minSdk: 26 })).toThrow(new UpdateError('sdk'));
});

test('Android updater refuses wrong size, hash, package, certificate, or APK version', () => {
  const update = select()!;
  expect(() => verifyUpdateBytes(update, { ...update, bytes: 1 })).toThrow(new UpdateError('size'));
  expect(() => verifyUpdateBytes(update, { ...update, sha256: '0'.repeat(64) })).toThrow(new UpdateError('hash'));
  const apk = { ...installed, version, versionCode: update.versionCode };
  expect(() => verifyUpdatePackage(update, installed, null)).toThrow(new UpdateError('package'));
  expect(() => verifyUpdatePackage(update, installed, { ...apk, packageName: 'other.package' })).toThrow(new UpdateError('package'));
  expect(() => verifyUpdatePackage(update, installed, { ...apk, certificates: ['cert-B'] })).toThrow(new UpdateError('certificate'));
  expect(() => verifyUpdatePackage(update, installed, { ...apk, certificates: ['cert-A', 'cert-B'] })).toThrow(new UpdateError('certificate'));
  expect(() => verifyUpdatePackage(update, installed, { ...apk, versionCode: installed.versionCode })).toThrow(new UpdateError('version'));
  expect(() => verifyUpdatePackage(update, installed, apk)).not.toThrow();
});

test('Android updater checks once per day in the foreground and notices each version once', async () => {
  let time = now;
  let checks = 0;
  const prefs = new Map<string, string>();
  const preferences = { get: (key: string) => prefs.get(key), set: (key: string, value: string) => { prefs.set(key, value); } };
  const host = { manifest: async () => { checks++; return { text: JSON.stringify(release), signatureValid: true }; } } as AndroidUpdateHost;
  const updater = new AndroidUpdater(installed, host, preferences, () => time);
  await updater.check();
  expect(checks).toBe(0);
  updater.foreground(true);
  await Promise.resolve();
  expect(checks).toBe(1);
  expect(updater.snapshot().phase).toBe('available');
  time += updateCheckInterval - 1;
  expect(updateCheckDue(now, time)).toBe(false);
  await updater.check(false);
  expect(checks).toBe(1);
  time++;
  await updater.check(false);
  expect(checks).toBe(2);
  await updater.check();
  expect(checks).toBe(3);
  expect(showUpdateNotice(version, '', false)).toBe(false);
  expect(updater.markNotice(version, false)).toBe(false);
  expect(updater.markNotice(version, true)).toBe(true);
  expect(updater.markNotice(version, true)).toBe(false);
  const restarted = new AndroidUpdater(installed, host, preferences, () => time);
  restarted.foreground(true);
  expect(checks).toBe(3);
  expect(restarted.markNotice(version, true)).toBe(false);
  expect(restarted.markNotice('0.3.32', true)).toBe(true);
  expect(restarted.markNotice(version, true)).toBe(false);
});

const settle = () => new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));

test('Android updater resumes a paused download, opens permission settings, then requests installer confirmation', async () => {
  let allowed = false;
  let opened = 0;
  let installs = 0;
  let downloads = 0;
  let resume!: (value: 'paused') => void;
  const transfer = new Promise<'paused'>(resolve => { resume = resolve; });
  const updater = new AndroidUpdater(installed, {
    manifest: async () => ({ text: JSON.stringify(release), signatureValid: true }),
    download: async () => ++downloads === 1 ? transfer : release.tv,
    progress: () => 42,
    inspect: async () => ({ ...installed, version, versionCode: release.tv.versionCode }),
    discard: async () => {},
    canInstall: () => allowed,
    openInstallSettings: () => { opened++; },
    install: async () => { installs++; return 'cancelled'; },
  }, { get: () => null, set: () => {} }, () => now);
  const phases: string[] = [];
  updater.subscribe(() => phases.push(updater.snapshot().phase));
  updater.foreground(true);
  await settle();
  updater.act();
  updater.progress();
  expect(updater.snapshot()).toMatchObject({ phase: 'downloading', percent: 42 });
  updater.foreground(false);
  resume('paused');
  await settle();
  expect(updater.snapshot().phase).toBe('paused');
  updater.foreground(true);
  await settle();
  expect(updater.snapshot().phase).toBe('permission');
  expect(installs).toBe(0);
  updater.act();
  expect(opened).toBe(1);
  updater.foreground(false);
  allowed = true;
  updater.foreground(true);
  await settle();
  expect(installs).toBe(1);
  expect(updater.snapshot()).toMatchObject({ phase: 'failed', reason: 'cancelled' });
  expect(phases).toEqual(['checking', 'available', 'downloading', 'downloading', 'paused', 'downloading', 'ready', 'permission', 'installing', 'failed']);
});

test('Android updater discards a rejected APK before a retry and never invokes Android install', async () => {
  let discarded = 0;
  let installed = false;
  const updater = new AndroidUpdater(
    { version: '0.3.30', versionCode: 3_030, sdk: 25, packageName: 'app.ether.vela', certificates: ['cert-A'] },
    {
      manifest: async () => ({ text: JSON.stringify(release), signatureValid: true }),
      download: async () => ({ ...release.phone, sha256: '0'.repeat(64) }),
      progress: () => 100,
      inspect: async () => { throw new Error('must reject bytes before inspecting the APK'); },
      discard: async () => { discarded++; },
      canInstall: () => true,
      openInstallSettings: () => {},
      install: async () => { installed = true; return 'success'; },
    },
    { get: () => null, set: () => {} }, () => now,
  );
  updater.foreground(true);
  await settle();
  updater.act();
  await settle();
  expect(updater.snapshot()).toMatchObject({ phase: 'failed', reason: 'hash' });
  expect(discarded).toBe(1);
  expect(installed).toBe(false);
});

test('Android updater restores signed update information and permission intent after process restart', async () => {
  const prefs = new Map([
    ['android-update.checked', String(now)],
    ['android-update.pending-permission', release.tv.sha256],
  ]);
  const preferences = { get: (key: string) => prefs.get(key), set: (key: string, value: string) => { prefs.set(key, value); } };
  let checks = 0;
  let installs = 0;
  let downloads = 0;
  const signed = { text: JSON.stringify(release), signatureValid: true };
  const host: AndroidUpdateHost = {
    manifest: async () => { checks++; return signed; },
    cachedManifest: async () => signed,
    download: async () => { downloads++; return release.tv; },
    progress: () => 100,
    inspect: async () => ({ ...installed, version, versionCode: release.tv.versionCode }),
    discard: async () => {},
    canInstall: () => true,
    openInstallSettings: () => {},
    install: async () => { installs++; return 'deferred'; },
  };
  const updater = new AndroidUpdater(installed, host, preferences, () => now);
  updater.foreground(true);
  await settle();
  await settle();
  expect(checks).toBe(0);
  expect(downloads).toBe(1);
  expect(installs).toBe(1);
  expect(updater.snapshot().phase).toBe('ready');
  const restarted = new AndroidUpdater(installed, host, preferences, () => now);
  restarted.foreground(true);
  await settle();
  expect(restarted.snapshot().phase).toBe('available');
  expect(installs).toBe(1);
});
