import { expect, test } from 'bun:test';
const { x11Relaunch, isWayland, coversControls } = require('../linux/ozone.js');

const wayland = { WAYLAND_DISPLAY: 'wayland-1', DISPLAY: ':0' };

test('a Wayland session starts again with X11 on the command line, keeping its arguments', () => {
  expect(x11Relaunch({ argv: ['/opt/Vela/vela', '--no-sandbox', 'vela://x'], env: wayland, execPath: '/opt/Vela/vela' }))
    .toEqual({ execPath: '/opt/Vela/vela', args: ['--no-sandbox', 'vela://x', '--ozone-platform=x11'] });
});

test('an AppImage starts the image, not the binary inside its mount', () => {
  const env = { ...wayland, APPIMAGE: '/home/u/Applications/Vela.AppImage' };
  expect(x11Relaunch({ argv: ['/tmp/.mount_Vela/vela'], env, execPath: '/tmp/.mount_Vela/vela' }))
    .toEqual({ execPath: '/home/u/Applications/Vela.AppImage', args: ['--ozone-platform=x11'] });
});

test('a run already on X11 or with a chosen platform is left alone, so it never loops', () => {
  expect(x11Relaunch({ argv: ['vela', '--ozone-platform=x11'], env: wayland, execPath: 'vela' })).toBeNull();
  expect(x11Relaunch({ argv: ['vela', '--ozone-platform', 'wayland'], env: wayland, execPath: 'vela' })).toBeNull();
  expect(x11Relaunch({ argv: ['vela', '--ozone-platform=wayland'], env: wayland, execPath: 'vela' })).toBeNull();
});

test('an X11 session, or one without an X server, needs no relaunch', () => {
  expect(x11Relaunch({ argv: ['vela'], env: { DISPLAY: ':0' }, execPath: 'vela' })).toBeNull();
  expect(x11Relaunch({ argv: ['vela'], env: { WAYLAND_DISPLAY: 'wayland-0' }, execPath: 'vela' })).toBeNull();
});

test('disabling native playback still relaunches under X11 with XWayland available', () => {
  expect(x11Relaunch({ argv: ['/opt/Vela/vela'], env: { ...wayland, VELA_LINUX_NATIVE: 'off' }, execPath: '/opt/Vela/vela' }))
    .toEqual({ execPath: '/opt/Vela/vela', args: ['--ozone-platform=x11'] });
});

test('detects explicit and automatic Wayland for GPU feature selection', () => {
  expect(isWayland({ argv: ['vela'], env: { WAYLAND_DISPLAY: 'wayland-0' }, ozonePlatform: '' })).toBe(true);
  expect(isWayland({ argv: ['vela'], env: wayland, ozonePlatform: 'x11' })).toBe(false);
  expect(isWayland({ argv: ['vela', '--ozone-platform=wayland'], env: { DISPLAY: ':0' }, ozonePlatform: 'wayland' })).toBe(true);
});

test('the native player is left out where the desktop draws its video above the controls', () => {
  // Wayland compositors do, whatever the desktop.
  for (const name of ['KDE', 'GNOME', 'ubuntu:GNOME', 'sway', 'COSMIC', 'niri', '']) {
    expect(coversControls({ ...wayland, XDG_CURRENT_DESKTOP: name })).toBe(true);
  }
  expect(coversControls({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' })).toBe(true);
  // So do KWin, Mutter and Metacity in an X11 session.
  const x11 = { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' };
  for (const name of ['KDE', 'GNOME', 'ubuntu:GNOME', 'X-Cinnamon', 'GNOME-Flashback:GNOME', 'Budgie:GNOME']) {
    expect(coversControls({ ...x11, XDG_CURRENT_DESKTOP: name })).toBe(true);
  }
  expect(coversControls({ ...x11, KDE_FULL_SESSION: 'true' })).toBe(true);
  expect(coversControls({ ...x11, XDG_SESSION_DESKTOP: 'plasma' })).toBe(true);
  // These follow the X stacking order.
  for (const name of ['XFCE', 'MATE', 'LXQt', 'i3', '']) expect(coversControls({ ...x11, XDG_CURRENT_DESKTOP: name })).toBe(false);
});
