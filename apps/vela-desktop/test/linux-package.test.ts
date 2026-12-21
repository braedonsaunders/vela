import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopPackageOptions } from '../linux-package.mjs';

let fixture: string | undefined;
afterEach(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

test('explicit and default Linux targets require an audited native payload', () => {
  expect(() => desktopPackageOptions(['--linux'], 'darwin')).toThrow('requires --native-linux=<dir>');
  expect(() => desktopPackageOptions([], 'linux')).toThrow('requires --native-linux=<dir>');
  expect(() => desktopPackageOptions(['--mac', '--linux'], 'darwin')).toThrow('requires --native-linux=<dir>');
  expect(() => desktopPackageOptions(['--native-linux='], 'linux')).toThrow('requires --native-linux=<dir>');
});

test('Linux browser-only packaging requires an explicit opt-out', () => {
  expect(desktopPackageOptions(['--browser-only'], 'linux')).toEqual({
    targets: ['--linux'],
    nativeLinux: undefined,
  });
  expect(() => desktopPackageOptions(['--browser-only', '--native-linux=payload'], 'linux'))
    .toThrow('Choose either --browser-only or --native-linux=<dir>');
});

test('explicit and default macOS targets do not require Linux resources', () => {
  expect(desktopPackageOptions(['--mac'], 'linux').targets).toEqual(['--mac']);
  expect(desktopPackageOptions([], 'darwin').targets).toEqual(['--mac']);
});

test('Linux validates the executable, versioned libmpv and build notices', () => {
  fixture = mkdtempSync(join(tmpdir(), 'vela-linux-package-'));
  const dir = fixture;
  const options = () => desktopPackageOptions([`--native-linux=${dir}`], 'linux');
  const helper = join(dir, 'vela-mpv');
  expect(options).toThrow('expected an executable vela-mpv file');
  writeFileSync(helper, '', { mode: 0o644 });
  expect(options).toThrow('expected an executable vela-mpv file');
  chmodSync(helper, 0o755);
  expect(options).toThrow('expected a lib/libmpv.so* file');
  mkdirSync(join(dir, 'lib'));
  symlinkSync('libmpv.so.2', join(dir, 'lib', 'libmpv.so'));
  expect(options).toThrow('expected a lib/libmpv.so* file');
  writeFileSync(join(dir, 'lib', 'libmpv.so.2'), '');
  expect(options).toThrow('expected notices/mpv-build-options.json');
  mkdirSync(join(dir, 'notices'));
  writeFileSync(join(dir, 'notices', 'mpv-build-options.json'), '{}');
  expect(options().nativeLinux).toBe(dir);
});
