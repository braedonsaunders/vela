import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(import.meta.dir, '../../apple-tv-project.sh');
const core = 'PODS:\n  - React-Core (0.89.0-0rc5)\n';
const prebuilt = core + '  - React-Core-prebuilt (0.89.0-0rc5)\n';

function withFixture(check: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'vela-apple-tv-project-'));
  try { check(directory); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

function writePods(ios: string, lockfile: string, installed = lockfile) {
  mkdirSync(join(ios, 'Pods'), { recursive: true });
  writeFileSync(join(ios, 'Podfile.lock'), lockfile);
  writeFileSync(join(ios, 'Pods/Manifest.lock'), installed);
}

function writeProject(ios: string, coreOverride: boolean) {
  mkdirSync(join(ios, 'Vela.xcodeproj'), { recursive: true });
  writeFileSync(join(ios, 'Vela.xcodeproj/project.pbxproj'), 'SDKROOT = appletvos; VelaTopShelfExtension.appex');
  writeFileSync(join(ios, 'Podfile.properties.json'), `{
  "EXPO_USE_PRECOMPILED_MODULES": "false",
  "ios.buildReactNativeFromSource": "true"
}
`);
  writeFileSync(join(ios, 'Podfile'), coreOverride
    ? "ENV['RCT_USE_PREBUILT_RNCORE'] = '0' # @vela/apple-player: patched tvOS remote events\n"
    : "ENV['RCT_USE_PREBUILT_RNCORE'] ||= '1'\n");
}

test('the shared current-project check rejects older Podfiles and prebuilt Core', () => withFixture(ios => {
  const current = () => Bun.spawnSync(['sh', script, 'current', ios], { stderr: 'pipe' }).exitCode;
  writeProject(ios, false);
  writePods(ios, core);
  expect(current()).toBe(1);
  writeProject(ios, true);
  expect(current()).toBe(0);
  writePods(ios, prebuilt);
  expect(current()).toBe(1);
}));

test('the archive check requires synchronized source Core Pods', () => withFixture(ios => {
  const check = () => Bun.spawnSync(['sh', script, 'require-source-pods', ios], { stderr: 'pipe' });
  expect(check().exitCode).toBe(1);
  writePods(ios, core, prebuilt);
  expect(check().exitCode).toBe(1);
  writePods(ios, prebuilt);
  const rejected = check();
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr.toString()).toContain('synchronized source React Core Pods');
  writePods(ios, 'PODS:\n  - Expo (58.0.0)\n');
  expect(check().exitCode).toBe(1);
  writePods(ios, core);
  expect(check().exitCode).toBe(0);
}));

test('direct Expo run regenerates a stale project before launching and accepts an already repaired one', () => withFixture(root => {
  const tools = join(root, 'tools');
  const app = join(root, 'apps/vela');
  const ios = join(app, 'ios');
  const fixed = join(root, 'fixed');
  mkdirSync(tools);
  copyFileSync(script, join(tools, 'apple-tv-project.sh'));
  writeProject(ios, false);
  writePods(ios, prebuilt);
  writeProject(fixed, true);
  writePods(fixed, core);

  const fakeBun = join(tools, 'bun');
  writeFileSync(fakeBun, `#!/bin/sh
set -eu
printf '%s %s\\n' "$EXPO_TV" "$*"
if [ "$3" = prebuild ]; then cp -R "$FIXED/." ios; fi
`);
  chmodSync(fakeBun, 0o755);
  const run = (...options: string[]) => Bun.spawnSync(['/bin/sh', join(tools, 'apple-tv-project.sh'), 'run', ...options], {
    cwd: app,
    env: { PATH: `${tools}:${process.env.PATH}`, FIXED: fixed },
    stderr: 'pipe',
  });

  const repaired = run('--device', 'Test TV');
  expect(repaired.exitCode).toBe(0);
  expect(repaired.stdout.toString()).toBe('1 x expo prebuild --platform ios --clean\n1 x expo run:ios --device Test TV\n');
  const current = run();
  expect(current.exitCode).toBe(0);
  expect(current.stdout.toString()).toBe('1 x expo run:ios\n');
}));
