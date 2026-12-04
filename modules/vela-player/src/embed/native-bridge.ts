// Injected by the app into its dedicated top-level WebView. The player itself uses only postMessage.
export const nativeClientLaunchBridge = `(() => {
  const outgoing = new Set(['hello', 'ready', 'startRequired', 'startupProgress', 'notice', 'ack', 'error', 'quit', 'menu',
    'controllerReserved', 'controllerJoined', 'controllerLeft']);
  window.addEventListener('message', event => {
    if (event.source !== window || typeof event.data !== 'string') return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message?.protocol !== 'ether.clientLaunch' || message.version !== 1 || !outgoing.has(message.type)) return;
    if (window.VelaEmbed) window.VelaEmbed.postMessage(event.data);
    else window.webkit?.messageHandlers?.velaEmbed?.postMessage(event.data);
  });
})();`;
