'use strict';
// The Linux native player embeds mpv by X11 window id, so the window has to be an X11 one. Chromium
// picks its Ozone platform before main.js runs: on a Wayland session Electron starts the browser
// process on Wayland, and app.commandLine.appendSwitch('ozone-platform', 'x11') then reaches only the
// child processes. The GPU process presents into an X11 window that does not exist and the window is
// never shown. The switch has to be on the real command line, so the app starts itself again with it.

/**
 * How to start again under X11, or null when this run can keep going. It reads argv, not
 * app.commandLine: Electron fills in --ozone-platform=wayland itself on a Wayland session.
 */
function x11Relaunch({ argv, env, execPath }) {
  if (env.VELA_LINUX_NATIVE === 'off') return null;
  // Already X11, or a platform chosen on the command line: never override it, never loop.
  if (argv.slice(1).some(arg => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='))) return null;
  if (!env.WAYLAND_DISPLAY || !env.DISPLAY) return null; // no Wayland session (X11 is the default), or no X server
  // In an AppImage execPath lies inside a mount that goes away with this process: start the image itself.
  return { execPath: env.APPIMAGE || execPath, args: [...argv.slice(1), '--ozone-platform=x11'] };
}

module.exports = { x11Relaunch };
