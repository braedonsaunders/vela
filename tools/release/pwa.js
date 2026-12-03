// App-owned Expo HTML loads this install/update bridge. No credentials or API access.
let deferred, registration;
const listeners = new Set();
const state = { installable: false, installed: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true, updateAvailable: false, offline: !navigator.onLine };
function offlineMessage(type) {
  const worker = navigator.serviceWorker?.controller || registration?.active;
  if (!worker) return false;
  worker.postMessage({ type });
  return true;
}
function notify() { const snapshot = Object.freeze({ ...state }); for (const listener of listeners) listener(snapshot); window.dispatchEvent(new CustomEvent('vela:pwa-state', { detail: snapshot })); }
window.velaPwa = {
  get state() { return Object.freeze({ ...state }); },
  subscribe(listener) { listeners.add(listener); listener(Object.freeze({ ...state })); return () => listeners.delete(listener); },
  async install() {
    if (!deferred) return false;
    const prompt = deferred; deferred = undefined; state.installable = false; notify();
    await prompt.prompt(); return (await prompt.userChoice).outcome === 'accepted';
  },
  applyUpdate() { if (!registration?.waiting) return false; registration.waiting.postMessage({ type: 'ACTIVATE_UPDATE' }); return true; },
  // Offline downloads: keep (or release) the verified app so Downloads and Watch open offline.
  prepareOffline() { return offlineMessage('PRECACHE_OFFLINE'); },
  releaseOffline() { return offlineMessage('RELEASE_OFFLINE'); },
};
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferred = event; state.installable = !state.installed; notify(); });
window.addEventListener('appinstalled', () => { deferred = undefined; state.installed = true; state.installable = false; notify(); });
window.addEventListener('online', () => { state.offline = false; notify(); });
window.addEventListener('offline', () => { state.offline = true; notify(); });
if ('serviceWorker' in navigator && window.isSecureContext) {
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (controlled) location.reload(); controlled = true; });
  navigator.serviceWorker.register('/vela/sw.js', { scope: '/vela', updateViaCache: 'none' }).then(value => {
    registration = value;
    const update = () => { state.updateAvailable = !!value.waiting; notify(); };
    update(); value.addEventListener('updatefound', () => { const worker = value.installing; worker?.addEventListener('statechange', update); });
  }).catch(() => { /* Browsing stays available if installation is blocked by host policy. */ });
}
notify();

// Lab tabs check for a new build while open, including on the lab's HTTP endpoint.
const labVersion = null;
if (labVersion) {
  async function checkLabVersion() {
    if (document.hidden) return;
    try {
      const response = await fetch('/vela/app.version.json', { cache: 'no-store' });
      if (!response.ok || (await response.json()).version === labVersion) return;
      registration?.update().catch(() => {});
      if (document.getElementById('vela-lab-reload') || !document.body) return;
      const button = document.createElement('button');
      button.id = 'vela-lab-reload';
      button.textContent = 'Updated, reload';
      button.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;padding:12px';
      button.addEventListener('click', () => location.reload());
      document.body.append(button);
    } catch { /* The lab may be temporarily unreachable. */ }
  }
  setInterval(checkLabVersion, 30_000);
  document.addEventListener('visibilitychange', checkLabVersion);
}
