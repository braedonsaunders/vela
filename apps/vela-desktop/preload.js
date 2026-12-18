// Tells the bundled page it is the standalone desktop app (no server implied by its origin).
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Check in first, synchronously, so the shell knows this document has its preload (see load-guard.js).
let shell;
try { shell = ipcRenderer.sendSync('vela:shell-ready') || {}; } catch { shell = {}; }
if (!shell.drop) start(shell);

function start(shell) {
  const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux';
  contextBridge.exposeInMainWorld('__VELA_DESKTOP__', { version: 1, platform });

  if (shell.secrets) {
    const call = (method, key, value) => {
      const reply = ipcRenderer.sendSync('vela:secrets', method, key, value);
      if (!reply?.ok) throw new Error('Vela protected storage is unavailable');
      return reply.value;
    };
    contextBridge.exposeInMainWorld('__VELA_SECRETS__', {
      version: 1,
      get: key => call('get', key),
      set: (key, value) => call('set', key, value),
    });
  }

  let fullscreen = shell.fullscreen === true;
  contextBridge.exposeInMainWorld('__VELA_WINDOW_FULLSCREEN__', {
    getActive: () => fullscreen,
    toggle: () => ipcRenderer.send('vela:toggle-window-fullscreen'),
  });
  const updateFullscreen = () => document.body?.classList.toggle('vela-fullscreen', fullscreen);
  window.addEventListener('DOMContentLoaded', updateFullscreen);
  ipcRenderer.on('vela:fullscreen', (_event, full) => {
    fullscreen = full;
    updateFullscreen();
    window.dispatchEvent(new Event('vela:fullscreen'));
  });

  contextBridge.exposeInMainWorld('__VELA_COMPANION_CONTROLLERS__', {
    canListen: true,
    call: (method, slot, hints) => ipcRenderer.invoke('vela:companion-controllers', method, slot, hints),
    subscribe: listener => {
      const receive = (_event, input) => listener(input);
      ipcRenderer.on('vela:companion-controllers-input', receive);
      return () => ipcRenderer.removeListener('vela:companion-controllers-input', receive);
    },
  });

  // Put drag on a leaf so Chromium doesn't inherit it into the bar's layout and
  // decorative layers, whose drag rectangles can cover a control's no-drag rectangle.
  // The body strip comes before page controls in layout order so their no-drag regions cut it out.
  if (platform === 'mac') {
    window.addEventListener('DOMContentLoaded', () => {
      const visiblePlayerHeader = '[data-vela-player-header="visible"]';
      const playerDrag = `:root:not(:has(:fullscreen)) body.vela-drag-player-header:not(.vela-fullscreen) ${visiblePlayerHeader}`;
      const style = document.createElement('style');
      style.textContent = `
        [data-vela-mac-topbar]::before, ${playerDrag}::before { content: ''; position: absolute; inset: 0;
          z-index: -1; -webkit-app-region: drag; }
        body:not(.vela-fullscreen) [data-vela-mac-topbar] { padding-left: 80px !important; }
        :is([data-vela-mac-topbar], ${playerDrag}) :is(button, input, select, a, [role], [tabindex]) {
          -webkit-app-region: no-drag;
        }
        body:not(.vela-fullscreen):not(.vela-nodrag)::before { content: ''; position: fixed; top: 0; left: 0;
          width: 80px; height: 32px; z-index: 2147483647; -webkit-app-region: drag; }
        body.vela-drag-strip:not(.vela-fullscreen):not(.vela-nodrag)::before {
          width: 100%; pointer-events: none;
        }
        body.vela-drag-strip :is(button, input, select, textarea, label, summary, a[href],
          [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"]),
          [role="button"], [role="link"], [role="tab"], [role^="menuitem"], [role="checkbox"],
          [role="radio"], [role="switch"], [role="slider"], [role="combobox"], [role="option"],
          [role="textbox"]) { -webkit-app-region: no-drag; }
      `;
      document.head.appendChild(style);
      let scheduled = false;
      // macOS takes every mouse event inside a drag region. Keep the player picture free to
      // receive movement that reveals the controls, including the header area while hidden.
      const update = () => {
        scheduled = false;
        const fullscreen = document.body.classList.contains('vela-fullscreen') || !!document.fullscreenElement;
        const watch = /\/watch(\/|$)/.test(location.pathname);
        const off = fullscreen || watch;
        document.body.classList.toggle('vela-nodrag', off);
        document.body.classList.toggle('vela-drag-player-header', watch && !fullscreen && !!document.querySelector(visiblePlayerHeader));
        const bars = [...document.querySelectorAll('[role="navigation"]')];
        const top = off ? undefined : bars.find(el => { const r = el.getBoundingClientRect(); return r.top < 32 && r.bottom > 0 && r.width > 0; });
        for (const bar of bars) bar.toggleAttribute('data-vela-mac-topbar', bar === top);
        document.body.classList.toggle('vela-drag-strip', !off && !top);
      };
      const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(update); } };
      new MutationObserver(schedule).observe(document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['data-vela-player-header'],
      });
      window.addEventListener('resize', schedule);
      document.addEventListener('fullscreenchange', schedule);
      window.addEventListener('vela:fullscreen', schedule);
      window.addEventListener('popstate', schedule);
      schedule();
    });
  }

  // Offline downloads (docs/downloads.md, "Desktop bridge (version 1)"): a fixed call and subscribe
  // over IPC to main's downloads.js, never ipcRenderer itself. Main answers only the trusted main frame.
  if (shell.downloads) {
    const listeners = new Set();
    let subscribed = false;
    ipcRenderer.on('vela:downloads-event', (_event, data) => {
      for (const listener of listeners) { try { listener(data); } catch {} }
    });
    contextBridge.exposeInMainWorld('__VELA_DOWNLOADS__', {
      version: 1,
      base: 'vela-app://app/vela-downloads/',
      call: (method, ...args) => ipcRenderer.invoke('vela:downloads-call', String(method), args).catch(error => {
        // Electron prefixes the main process's message with the channel; the page sees the message alone.
        throw new Error(String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ''));
      }),
      subscribe: listener => {
        if (typeof listener !== 'function') return () => {};
        listeners.add(listener);
        if (!subscribed) { subscribed = true; ipcRenderer.send('vela:downloads-subscribe'); }
        return () => { listeners.delete(listener); };
      },
    });
  }

  // Expose only the fixed playback transport, never ipcRenderer itself.
  if (shell.native) {
    const listeners = new Set();
    ipcRenderer.on('vela:native-event', (_event, data) => {
      for (const listener of listeners) listener({ data });
    });
    contextBridge.exposeInMainWorld('__VELA_NATIVE_PLAYER__', {
      version: 1,
      postMessage: message => ipcRenderer.send('vela:native-message', message),
      addEventListener: (type, listener) => { if (type === 'message') listeners.add(listener); },
      removeEventListener: (type, listener) => { if (type === 'message') listeners.delete(listener); },
    });
  }
}
