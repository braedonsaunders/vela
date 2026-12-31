import { expect, test } from 'bun:test';
import {
  androidAssetName, androidPackageKind, androidUpdateOrigin, parseAndroidManifest, selectAndroidUpdate,
  showUpdateNotice, UpdateError, updateCheckDue, updateCheckInterval, verifyUpdateBytes, verifyUpdatePackage,
  type AndroidInstall, type AndroidManifest,
} from '../src/android-update';
import { AndroidUpdater, aboutCheckInterval, androidInstallReturnTimeout, type AndroidUpdateHost } from '../src/android-update-controller';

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

test('Android updater restricts lab manifests to the configured HTTPS directory and versioned names', () => {
  const base = 'https://updates.example.test:8443/lab/vela/';
  const matching = {
    ...release,
    phone: { ...release.phone, url: release.phone.url.replace(androidUpdateOrigin, base) },
    tv: { ...release.tv, url: release.tv.url.replace(androidUpdateOrigin, base) },
  };
  const pick = (manifest: AndroidManifest, allowed = base) =>
    selectAndroidUpdate(JSON.stringify(manifest), true, installed, now, allowed);
  expect(pick(matching)?.url).toBe(matching.tv.url);
  expect(() => pick(matching, androidUpdateOrigin)).toThrow(new UpdateError('url'));
  for (const url of [
    matching.tv.url.replace('https:', 'http:'),
    matching.tv.url.replace('8443', '8444'),
    matching.tv.url.replace('/lab/vela/', '/lab/other/'),
    matching.tv.url.replace('/v0.3.31/', '/vela-stable/'),
    matching.tv.url.replace('Vela-0.3.31-', 'Vela-0.3.32-'),
  ]) {
    expect(() => pick({ ...matching, tv: { ...matching.tv, url } })).toThrow(new UpdateError('url'));
  }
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

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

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
  expect(updater.snapshot()).toMatchObject({ phase: 'ready', reason: 'cancelled' });
  expect(phases).toEqual(['available', 'downloading', 'downloading', 'paused', 'downloading', 'ready', 'permission', 'installing', 'ready']);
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

function fixture(overrides: Partial<AndroidUpdateHost> = {}, app = installed, time = () => now,
  isIdle = () => true, schedule?: (run: () => void, delay: number) => () => void) {
  const signed = { text: JSON.stringify(release), signatureValid: true };
  const apk = { ...app, version, versionCode: release.tv.versionCode };
  const prefs = new Map<string, string>();
  const host: AndroidUpdateHost = {
    manifest: async () => signed,
    download: async () => release.tv,
    progress: () => 100,
    inspect: async () => apk,
    discard: async () => {},
    canInstall: () => true,
    openInstallSettings: () => {},
    install: async () => 'deferred',
    ...overrides,
  };
  const preferences = { get: (key: string) => prefs.get(key), set: (key: string, value: string) => { prefs.set(key, value); } };
  const restart = () => new AndroidUpdater(app, host, preferences, time, isIdle, schedule);
  return { updater: restart(), restart, prefs, apk, signed, host };
}

test('Android updater waits for an explicit Install if playback starts during a download', async () => {
  let idle = true;
  const installs: boolean[] = [];
  let complete!: (value: typeof release.tv) => void;
  const transfer = new Promise<typeof release.tv>(resolve => { complete = resolve; });
  const { updater } = fixture({
    download: async () => transfer,
    install: async (_, automatic) => { installs.push(automatic); return 'deferred'; },
  }, installed, () => now, () => idle);

  updater.foreground(true);
  await settle();
  updater.act();
  idle = false;
  complete(release.tv);
  await settle();
  expect(updater.snapshot().phase).toBe('ready');
  expect(installs).toEqual([]);
  idle = true;
  updater.activityChanged();
  expect(installs).toEqual([]);
  updater.act();
  await settle();
  expect(installs).toEqual([false]);
});

test('Android updater waits for an explicit Install if playback starts during permission settings', async () => {
  let idle = true;
  let allowed = false;
  let opened = 0;
  const installs: boolean[] = [];
  const { updater } = fixture({
    canInstall: () => allowed,
    openInstallSettings: () => { opened++; },
    install: async (_, automatic) => { installs.push(automatic); return 'deferred'; },
  }, installed, () => now, () => idle);
  updater.foreground(true);
  await settle();
  updater.act();
  await settle();
  expect(updater.snapshot().phase).toBe('permission');
  updater.act();
  expect(opened).toBe(1);
  updater.foreground(false);
  idle = false;
  allowed = true;
  updater.foreground(true);
  expect(updater.snapshot().phase).toBe('ready');
  expect(installs).toEqual([]);
  updater.act();
  await settle();
  expect(installs).toEqual([false]);
});

test('Android updater retries an automatic Wi-Fi failure after an hour and allows an earlier pressed check', async () => {
  let time = now;
  let online = false;
  let calls = 0;
  const { updater, prefs, signed, restart } = fixture({
    manifest: async () => {
      calls++;
      if (!online) throw new UpdateError('network');
      return signed;
    },
  }, installed, () => time);
  updater.foreground(true);
  await settle();
  expect(prefs.has('android-update.checked')).toBe(false);
  online = true;
  time += 3_599_999;
  const relaunched = restart();
  relaunched.foreground(true);
  await relaunched.check(false);
  expect(calls).toBe(1);
  time++;
  await relaunched.check(false);
  expect(calls).toBe(2);
  expect(prefs.get('android-update.checked')).toBe(String(time));

  online = false;
  time += updateCheckInterval;
  await relaunched.check(false);
  expect(calls).toBe(3);
  expect(prefs.get('android-update.checked')).toBe(String(time - updateCheckInterval));
  online = true;
  await relaunched.check();
  expect(calls).toBe(4);
  expect(prefs.get('android-update.checked')).toBe(String(time));
});

test('Android updater keeps automatic failures silent and preserves an available update and cached manifest', async () => {
  let time = now;
  let answer: { text: string; signatureValid: boolean } | undefined;
  let remembered = 0;
  let discarded = 0;
  const { updater, signed } = fixture({
    manifest: async () => {
      if (!answer) throw new UpdateError('network');
      return answer;
    },
    rememberManifest: async () => { remembered++; },
    discard: async () => { discarded++; },
  }, installed, () => time);
  updater.foreground(true);
  await settle();
  expect(updater.snapshot().phase).toBe('idle');

  answer = signed;
  await updater.check();
  const available = updater.snapshot();
  expect(available.phase).toBe('available');
  expect(remembered).toBe(1);

  time = Date.parse(release.expiresAt);
  const changes: string[] = [];
  updater.subscribe(() => changes.push(updater.snapshot().phase));
  await updater.check(false);
  expect(updater.snapshot()).toBe(available);
  expect(changes).toEqual([]);
  expect(remembered).toBe(1);
  expect(discarded).toBe(0);

  await updater.check();
  expect(updater.snapshot()).toMatchObject({ phase: 'failed', reason: 'expired' });
  expect(remembered).toBe(1);
  expect(discarded).toBe(0);
});

for (const [result, reason] of [['cancelled', 'cancelled'], ['failed', 'install'], ['space', 'space']] as const) {
  test(`Android updater keeps the verified APK when Android returns ${result}`, async () => {
    let downloaded = 0;
    let discarded = 0;
    let installs = 0;
    const { updater } = fixture({
      download: async () => { downloaded++; return release.tv; },
      discard: async () => { discarded++; },
      install: async () => ++installs === 1 ? result : 'deferred',
    });
    updater.foreground(true);
    await settle();
    updater.act();
    await settle();
    expect(updater.snapshot()).toMatchObject({ phase: 'ready', reason });
    updater.act();
    await settle();
    expect(updater.snapshot()).toMatchObject({ phase: 'ready' });
    expect(installs).toBe(2);
    expect(downloaded).toBe(1);
    expect(discarded).toBe(0);
  });
}

test('Android updater abandons a silent install only after return and ignores its late result', async () => {
  const timer: { run?: () => void } = {};
  let delay = 0;
  let late!: (value: 'cancelled') => void;
  const first = new Promise<'cancelled'>(resolve => { late = resolve; });
  const attempts: number[] = [];
  const abandoned: number[] = [];
  const { updater } = fixture({
    install: id => {
      attempts.push(id);
      return attempts.length === 1 ? first : new Promise(() => {});
    },
    abandonInstall: async id => { abandoned.push(id); return 'ended'; },
  }, installed, () => now, () => true, (run, timeoutDelay) => {
    timer.run = run;
    delay = timeoutDelay;
    return () => { timer.run = undefined; };
  });
  updater.foreground(true);
  await settle();
  updater.act();
  await settle();
  expect(updater.snapshot().phase).toBe('installing');
  expect(timer.run).toBeUndefined();
  updater.foreground(false);
  expect(timer.run).toBeUndefined();
  updater.foreground(true);
  expect(delay).toBe(androidInstallReturnTimeout);
  expect(abandoned).toEqual([]);
  updater.foreground(false);
  expect(timer.run).toBeUndefined();
  updater.foreground(true);
  timer.run?.();
  await settle();
  expect(abandoned).toEqual([attempts[0]!]);
  expect(updater.snapshot().phase).toBe('ready');
  updater.act();
  await settle();
  expect(attempts[0]).not.toBe(attempts[1]);
  late('cancelled');
  await settle();
  expect(updater.snapshot().phase).toBe('installing');
});

test('Android updater keeps an accepted session installing across repeated return probes', async () => {
  const timer: { run?: () => void } = {};
  const attempts: number[] = [];
  const probes: number[] = [];
  let finish!: (result: 'failed') => void;
  const result = new Promise<'failed'>(resolve => { finish = resolve; });
  const { updater } = fixture({
    install: id => { attempts.push(id); return result; },
    abandonInstall: async id => { probes.push(id); return 'installing'; },
  }, installed, () => now, () => true, (run, delay) => {
    expect(delay).toBe(androidInstallReturnTimeout);
    timer.run = run;
    return () => { timer.run = undefined; };
  });

  updater.foreground(true);
  await settle();
  updater.act();
  await settle();
  updater.foreground(false);
  updater.foreground(true);
  for (let i = 0; i < 3; i++) {
    expect(timer.run).toBeDefined();
    timer.run?.();
    await settle();
    expect(updater.snapshot().phase).toBe('installing');
    updater.act();
  }
  expect(attempts).toHaveLength(1);
  expect(probes).toEqual([attempts[0]!, attempts[0]!, attempts[0]!]);
  finish('failed');
  await settle();
  expect(updater.snapshot()).toMatchObject({ phase: 'ready', reason: 'install' });
  expect(timer.run).toBeUndefined();
});

test('Android updater tries legacy archive certificates only when the modern API returns none', async () => {
  const modern = { ...installed, sdk: 28 };
  for (const [first, fallback, expected, calls] of [
    [[], installed.certificates, 'ready', [false, true]],
    [[], [], 'failed', [false, true]],
    [['different'], installed.certificates, 'failed', [false]],
  ] as const) {
    const inspected: boolean[] = [];
    const { updater, apk } = fixture({
      inspect: async legacy => {
        inspected.push(legacy);
        return { ...apk, certificates: [...(legacy ? fallback : first)] };
      },
    }, modern);
    updater.foreground(true);
    await settle();
    updater.act();
    await settle();
    expect(inspected).toEqual([...calls]);
    expect(updater.snapshot().phase).toBe(expected);
    if (expected === 'failed') expect(updater.snapshot()).toMatchObject({ reason: 'certificate' });
  }
});

test('Android updater verifies a complete cached APK only on opening About or pressing Update', async () => {
  for (const action of ['about', 'press'] as const) {
    let checks = 0;
    let probes = 0;
    let downloads = 0;
    let installs = 0;
    const { updater, prefs, signed } = fixture({
      manifest: async () => { checks++; return signed; },
      cachedManifest: async () => signed,
      cachedApk: async () => { probes++; return release.tv; },
      download: async () => { downloads++; return release.tv; },
      install: async () => { installs++; return 'deferred'; },
    });
    prefs.set('android-update.checked', String(now));
    updater.foreground(true);
    await settle();
    expect(updater.snapshot().phase).toBe('available');
    expect(probes).toBe(0);
    const phases: string[] = [];
    updater.subscribe(() => phases.push(updater.snapshot().phase));
    if (action === 'about') updater.setAboutOpen(true);
    else updater.act();
    await settle();
    expect(checks).toBe(0);
    expect(probes).toBe(1);
    expect(downloads).toBe(0);
    expect(installs).toBe(action === 'about' ? 0 : 1);
    expect(phases).not.toContain('downloading');
    expect(updater.snapshot().phase).toBe('ready');
  }
});

test('Opening About asks for an update at once, though today\'s check is done', async () => {
  let time = now;
  let checks = 0;
  const { updater, prefs, signed } = fixture({
    manifest: async () => { checks++; return signed; },
  }, installed, () => time);
  prefs.set('android-update.checked', String(now - aboutCheckInterval));
  updater.foreground(true);
  await settle();
  expect(checks).toBe(0);
  const phases: string[] = [];
  updater.subscribe(() => phases.push(updater.snapshot().phase));
  updater.setAboutOpen(true);
  await settle();
  expect(phases).toEqual(['checking', 'available']);
  expect(checks).toBe(1);

  // Opened again soon after: no second question. Later: asked again.
  updater.setAboutOpen(false);
  time += aboutCheckInterval - 1;
  updater.setAboutOpen(true);
  await settle();
  expect(checks).toBe(1);
  updater.setAboutOpen(false);
  time += 1;
  updater.setAboutOpen(true);
  await settle();
  expect(checks).toBe(2);
});

test('Opening About without a network shows no error and does not ask again on each opening', async () => {
  let checks = 0;
  let online = false;
  let time = now;
  const { updater, prefs, signed } = fixture({
    manifest: async () => { checks++; if (!online) throw new Error('offline'); return signed; },
  }, installed, () => time);
  prefs.set('android-update.checked', String(now - aboutCheckInterval));
  updater.foreground(true);
  await settle();
  for (let open = 0; open < 3; open++) {
    updater.setAboutOpen(true);
    await settle();
    expect(updater.snapshot()).toEqual({ phase: 'idle' });
    updater.setAboutOpen(false);
  }
  expect(checks).toBe(1);
  // The daily check does not wait longer because About found no network.
  expect(prefs.get('android-update.retry-after') ?? '').toBe('');
  // The button still says what went wrong.
  updater.setAboutOpen(true);
  await updater.check();
  expect(updater.snapshot()).toMatchObject({ phase: 'failed', retry: 'check' });
  updater.setAboutOpen(false);
  online = true;
  time += aboutCheckInterval;
  updater.setAboutOpen(true);
  await settle();
  expect(updater.snapshot().phase).toBe('available');
});

test('Opening About does not disturb an update that is already on its way', async () => {
  let checks = 0;
  let complete!: (value: typeof release.tv) => void;
  const transfer = new Promise<typeof release.tv>(resolve => { complete = resolve; });
  const { updater, prefs, signed } = fixture({
    manifest: async () => { checks++; return signed; },
    cachedManifest: async () => signed,
    download: () => transfer,
  });
  prefs.set('android-update.checked', String(now - aboutCheckInterval));
  updater.foreground(true);
  await settle();
  updater.act();
  updater.setAboutOpen(true);
  await settle();
  expect(updater.snapshot().phase).toBe('downloading');
  complete(release.tv);
  await settle();
  expect(updater.snapshot().phase).toBe('ready');
  expect(checks).toBe(0);
});

test('Android updater restores permission intent after restart without reading the APK on launch', async () => {
  let probes = 0;
  const installs: boolean[] = [];
  const { updater, prefs, signed } = fixture({
    cachedManifest: async () => signed,
    cachedApk: async () => { probes++; return release.tv; },
    install: async (_, automatic) => { installs.push(automatic); return 'deferred'; },
  }, installed, () => now, () => false);
  prefs.set('android-update.checked', String(now));
  prefs.set('android-update.pending-permission', release.tv.sha256);
  updater.foreground(true);
  await settle();
  expect(updater.snapshot().phase).toBe('available');
  expect(probes).toBe(0);
  updater.setAboutOpen(true);
  await settle();
  expect(updater.snapshot().phase).toBe('ready');
  expect(probes).toBe(1);
  expect(prefs.get('android-update.pending-permission')).toBe('');
  expect(installs).toEqual([]);
});

test('Android updater refuses a corrupt cached APK before asking Android to install', async () => {
  let dismissed = 0;
  let inspected = 0;
  let installs = 0;
  const { updater, signed, prefs, apk } = fixture({
    cachedManifest: async () => signed,
    cachedApk: async () => ({ ...release.tv, sha256: '0'.repeat(64) }),
    inspect: async () => { inspected++; return apk; },
    discard: async () => { dismissed++; },
    install: async () => { installs++; return 'deferred'; },
  });
  prefs.set('android-update.checked', String(now));
  updater.foreground(true);
  await settle();
  updater.setAboutOpen(true);
  await settle();
  expect(updater.snapshot()).toMatchObject({ phase: 'failed', reason: 'hash' });
  expect(dismissed).toBe(1);
  expect(inspected).toBe(0);
  expect(installs).toBe(0);
});

test('Android updater offers a new download if Android evicted the already verified APK', async () => {
  let downloads = 0;
  let discarded = 0;
  let installs = 0;
  const { updater } = fixture({
    download: async () => { downloads++; return release.tv; },
    discard: async () => { discarded++; },
    install: async () => ++installs === 1 ? 'missing' : 'deferred',
  });
  updater.foreground(true);
  await settle();
  updater.act();
  await settle();
  expect(updater.snapshot()).toMatchObject({ phase: 'failed', reason: 'storage' });
  updater.act();
  await settle();
  expect(updater.snapshot().phase).toBe('ready');
  expect(downloads).toBe(2);
  expect(installs).toBe(2);
  expect(discarded).toBe(0);
});

test('an unpublished Android channel is a completed check, while transport errors remain retryable', async () => {
  let failure: Error | undefined;
  let remembered = 0;
  const { updater, prefs } = fixture({
    manifest: async () => {
      if (failure) throw failure;
      return null;
    },
    rememberManifest: async () => { remembered++; },
  });
  updater.foreground(true);
  await settle();
  expect(updater.snapshot()).toEqual({ phase: 'current' });
  expect(prefs.get('android-update.checked')).toBe(String(now));
  expect(remembered).toBe(0);

  failure = new UpdateError('network');
  await updater.check();
  expect(updater.snapshot()).toEqual({ phase: 'failed', reason: 'network', retry: 'check' });
  failure = new Error('unexpected manifest response');
  await updater.check();
  expect(updater.snapshot()).toEqual({ phase: 'failed', reason: 'manifest', retry: 'check' });
});
