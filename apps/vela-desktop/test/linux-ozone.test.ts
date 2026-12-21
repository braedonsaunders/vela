import { expect, test } from 'bun:test';
const { x11Relaunch } = require('../linux/ozone.js');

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

test('disabling native playback leaves the unpacked app on Wayland', () => {
  expect(x11Relaunch({ argv: ['/opt/Vela/vela'], env: { ...wayland, VELA_LINUX_NATIVE: 'off' }, execPath: '/opt/Vela/vela' })).toBeNull();
});
