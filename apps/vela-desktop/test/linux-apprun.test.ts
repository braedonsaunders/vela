import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { x11Relaunch } = require('../linux/ozone');

test('AppRun chooses X11 before Electron and preserves the sandbox policy and user arguments', () => {
  const appDir = mkdtempSync(join(tmpdir(), 'vela-apprun-'));
  const payload = join(appDir, 'resources/native-linux');
  const launcher = fileURLToPath(new URL('../linux/AppRun', import.meta.url));
  const wayland = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
  function launch(args: string[], overrides: Record<string, string> = {}) {
    const run = Bun.spawnSync(['bash', launcher, ...args], {
      env: { PATH: '/usr/bin:/bin', APPDIR: appDir, ...wayland, ...overrides },
    });
    expect(run.exitCode).toBe(0);
    return run.stdout.toString().split('\0').slice(0, -1);
  }
  try {
    writeFileSync(join(appDir, 'vela'), '#!/bin/sh\nfor arg do printf "%s\\0" "$arg"; done\n', { mode: 0o755 });
    writeFileSync(join(appDir, 'unshare'), '#!/bin/sh\nexit "${UNSHARE_STATUS:-0}"\n', { mode: 0o755 });
    expect(launch(['vela://a b'])).toEqual(['vela://a b']);
    mkdirSync(payload, { recursive: true });
    writeFileSync(join(payload, 'vela-mpv'), '', { mode: 0o755 });
    const args = launch(['--no-sandbox', 'vela://a b'], { UNSHARE_STATUS: '1' });
    expect(args).toEqual(['--ozone-platform=x11', '--no-sandbox', 'vela://a b']);
    expect(x11Relaunch({ argv: ['vela', ...args], env: { ...wayland, APPIMAGE: '/Vela.AppImage' }, execPath: 'vela' })).toBeNull();
    expect(launch([], { UNSHARE_STATUS: '1' })).toEqual(['--ozone-platform=x11', '--no-sandbox']);
    expect(launch(['--ozone-platform=wayland'])).toEqual(['--ozone-platform=wayland']);
    expect(launch(['--ozone-platform', 'wayland'])).toEqual(['--ozone-platform', 'wayland']);
    expect(launch([], { VELA_LINUX_NATIVE: 'off' })).toEqual([]);
    expect(launch([], { DISPLAY: '' })).toEqual([]);
    expect(launch([], { WAYLAND_DISPLAY: '' })).toEqual([]);
  } finally { rmSync(appDir, { recursive: true, force: true }); }
});
