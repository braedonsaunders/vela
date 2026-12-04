// The trailer embed (YouTube's privacy-enhanced player, framed by the page) asks for a Referer that names
// its embedder; a page on the app's own vela-app: scheme sends none, so YouTube refuses to play. Its frame
// request alone is given the app's identity, as YouTube asks web-view clients to do; nothing else is touched.
const EMBED_FRAMES = ['https://www.youtube-nocookie.com/embed/*'];
const APP_REFERRER = 'https://app.ether.vela/';
const LAUNCH_REQUESTS = ['http://*/vela/v0/titles/*/launch', 'https://*/vela/v0/titles/*/launch'];
const APP_ORIGIN = 'vela-app://app';

function withEmbedReferrer(details) {
  const headers = { ...details.requestHeaders };
  const named = Object.keys(headers).some(name => name.toLowerCase() === 'referer');
  if (details.resourceType === 'subFrame' && !named) headers.Referer = APP_REFERRER;
  return headers;
}

// Electron leaves Origin out of these fetches when webSecurity is disabled. Ether still
// needs the exact parent origin, so provide it for an authenticated fetch from our main frame.
function clientLaunchHeaders({ url, method, resourceType, frame, requestHeaders }) {
  if (method !== 'POST' || resourceType !== 'xhr' || !frame || frame.parent ||
      !frame.url.startsWith(APP_ORIGIN + '/vela/') ||
      !/^https?:\/\/[^/]+\/vela\/v0\/titles\/[^/]+\/launch$/.test(url)) return requestHeaders;
  const headers = Object.fromEntries(Object.entries(requestHeaders).map(([name, value]) => [name.toLowerCase(), value]));
  if ('origin' in headers || !headers.authorization) return requestHeaders;
  return { ...requestHeaders, Origin: APP_ORIGIN };
}

function attachRequestHeaders(session) {
  session.webRequest.onBeforeSendHeaders({ urls: [...EMBED_FRAMES, ...LAUNCH_REQUESTS] }, (details, callback) => {
    const requestHeaders = details.url.startsWith('https://www.youtube-nocookie.com/embed/')
      ? withEmbedReferrer(details) : clientLaunchHeaders(details);
    callback({ requestHeaders });
  });
}

module.exports = { APP_REFERRER, attachRequestHeaders, withEmbedReferrer };
