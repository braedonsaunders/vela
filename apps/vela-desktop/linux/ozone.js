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
  // Already X11, or a platform chosen on the command line: never override it, never loop.
  if (argv.slice(1).some(arg => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='))) return null;
  if ((!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'wayland') || !env.DISPLAY) return null; // no Wayland session (X11 is the default), or no X server
  // In an AppImage execPath lies inside a mount that goes away with this process: start the image itself.
  return { execPath: env.APPIMAGE || execPath, args: [...argv.slice(1), '--ozone-platform=x11'] };
}

function isWayland({ argv, env, ozonePlatform }) {
  const split = argv.lastIndexOf('--ozone-platform');
  const platform = (split > 0 ? argv[split + 1] : undefined) || ozonePlatform;
  if (platform && platform !== 'auto') return platform === 'wayland';
  return !!env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland' || (!!env.WAYLAND_SOCKET && !env.DISPLAY);
}

// X11 desktops whose window managers (KWin, Mutter and its forks, Metacity) keep override-redirect
// windows on top of everything. Xfwm, Marco and Openbox follow the X stacking order.
const RAISES_VIDEO = ['kde', 'plasma', 'gnome', 'cinnamon', 'pantheon', 'budgie', 'deepin', 'ukui'];

/**
 * Whether this desktop draws the native player's video above Vela's own window, which hides the
 * controls. The video is an override-redirect window kept below Vela in the X stacking order, and
 * Wayland compositors draw such a window on top whatever that order says.
 */
function coversControls(env) {
  if (env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland' || env.KDE_FULL_SESSION) return true;
  const desktop = String(env.XDG_CURRENT_DESKTOP || env.XDG_SESSION_DESKTOP || '').toLowerCase();
  return RAISES_VIDEO.some(name => desktop.includes(name));
}

module.exports = { x11Relaunch, isWayland, coversControls };
