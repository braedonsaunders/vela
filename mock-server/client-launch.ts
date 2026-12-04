import type { ClientLaunch, ClientLaunchRequest, Title } from '../packages/protocol/types';

export const counterTitle: Title = {
  id: 'mock-interactive-counter', name: 'Interactive Counter', kind: 'movie',
  summary: 'A tiny plugin app that counts signals from the client and its companion.',
  artwork: [], genres: [], clientLaunch: { version: 1 },
};

type Ticket = { parent: string; viewer: string; resume: boolean; playRequired: boolean; pending: number; companion: string; available: boolean };
const tickets = new Map<string, Ticket>();
const checkpoints = new Map<string, { count: number; resume: NonNullable<Title['clientLaunch']>['resume'] }>();

export function resetCounter(): void { tickets.clear(); checkpoints.clear(); }

export function counterTitleFor(viewer: string): Title {
  const resume = checkpoints.get(viewer)?.resume;
  return resume ? { ...counterTitle, clientLaunch: { version: 1, resume } } : counterTitle;
}

export function launchCounter(origin: string, request: ClientLaunchRequest, viewer: string,
  resume: boolean, source: 'local' | 'warmup' | 'raced'): ClientLaunch {
  const key = crypto.randomUUID();
  const root = origin + '/vela/v0/launch/' + key;
  const playRequired = request.intent === 'prefetch' && source !== 'local';
  tickets.set(key, { parent: request.parentOrigin ?? '', viewer, resume, playRequired, pending: 0, companion: crypto.randomUUID(), available: false });
  return {
    version: 1, titleId: counterTitle.id, expiresAt: new Date(Date.now() + 300_000).toISOString(),
    playerUrl: root + '/player/',
    ...(resume ? { supportsSuspend: true as const } : {}),
    ...(playRequired && source === 'warmup' ? { prefetchOnly: true as const } : {}),
    menuActions: [{ id: 'reset', label: 'Reset counter', successLabel: 'Counter reset.' }],
    companion: { firstSlot: 2, lastSlot: 2, pageUrl: root + '/companion/index.html', assets: ['counter.js'] },
    payload: { counter: true },
  };
}

const playerScript = `
const {parentOrigin, companionUrl, countUrl, resumeUrl, sourceUrl} = window.COUNTER;
let nonce;
let count = 0;
let paused = false;
let deviceName;
const number = document.getElementById('total');
const state = document.getElementById('mode');
const layout = document.getElementById('layout');
const initialLayout = document.getElementById('initial-layout');
let layoutCount = 0;
const protocol = 'ether.clientLaunch';
const send = (type, id, payload) => (parent === window ? window : parent).postMessage(
  JSON.stringify({protocol, version:1, nonce, type, id, payload}), parentOrigin || '*',
);
const draw = () => { number.textContent = count; state.textContent = paused ? 'Paused' : 'Active'; };
const hello = setInterval(() => send('hello'), 300);
setInterval(async () => {
  if (!nonce || paused) return;
  const pending = await fetch(countUrl, {credentials:'omit'}).then(res => res.json());
  count += pending;
  draw();
}, 150);
window.addEventListener('message', async event => {
  if (event.source !== parent || (parent !== window && event.origin !== parentOrigin) || typeof event.data !== 'string') return;
  let message;
  try { message = JSON.parse(event.data); } catch { return; }
  if (message.protocol !== protocol || message.version !== 1) return;
  const {type, id, payload} = message;
  if (!nonce && type === 'init' && /^[a-f0-9]{32}$/.test(message.nonce)) {
    nonce = message.nonce;
    clearInterval(hello);
    initialLayout.textContent = JSON.stringify(payload.reserved);
    if (sourceUrl && (await fetch(sourceUrl, {credentials:'omit'})).status === 409) {
      send('error', id, {code:'play_required',message:'Press Play to open this source.'});
      return;
    }
    if (resumeUrl) {
      deviceName = payload.deviceName;
      if (payload.resumeMode === 'resume') count = await fetch(resumeUrl, {credentials:'omit'}).then(res => res.json());
    }
    send('startupProgress', undefined, {phase:'starting'});
    send('controls', undefined, {keyboard:[{code:'Space',key:'Space',label:'Increment'}]});
    draw();
    send('ack', id);
    send('ready');
  } else if (nonce && message.nonce === nonce) {
    if (document.documentElement.dataset.stalled === 'true') return;
    if (type === 'layout' && id === undefined) {
      layout.textContent = JSON.stringify({count:++layoutCount,reserved:payload.reserved});
      return;
    }
    if (type === 'controllerInput' && id === undefined) {
      if (!paused && payload.slot === 1 && payload.down &&
          (payload.type === 'key' && payload.code === 'Space' || payload.type === 'standardButton')) count++;
      draw();
      return;
    }
    if (type === 'suspend' && resumeUrl && typeof id === 'string') {
      state.dataset.suspendReason = payload.reason;
      if (payload.reason !== 'pagehide') {
        await fetch(resumeUrl, {method:'POST', credentials:'omit', body:JSON.stringify({count, deviceName})});
        paused = true;
        draw();
      }
      send('ack', id);
      return;
    }
    if (typeof id !== 'string' || !['pause','resume','quit','renew','invoke','reserveController','revokeController'].includes(type)) return;
    if (type === 'pause') paused = true;
    if (type === 'resume') paused = false;
    if (type === 'invoke' && payload.actionId === 'reset') count = 0;
    if (type === 'reserveController') {
      await fetch(companionUrl + '/reserve', {method:'POST', credentials:'omit'});
      send('controllerReserved', undefined, {slot:payload.slot, url:companionUrl});
    }
    if (type === 'revokeController') await fetch(companionUrl + '/revoke', {method:'POST', credentials:'omit'});
    draw();
    send('ack', id);
    if (type === 'quit') send('quit');
  }
});
send('hello');
`;
const companionScript = `
document.getElementById('increment').onclick = async () => {
  const response = await fetch('increment', {method:'POST', credentials:'omit'});
  if (response.ok) document.getElementById('status').textContent = 'Sent';
};
`;
const companionPage = '<!doctype html><button id="increment">Increment</button><output id="status"></output><script src="counter.js" defer></script>';

export function mockCounterResource(req: Request, origin: string): Response | Promise<Response> | undefined {
  const path = new URL(req.url).pathname;
  const launch = /^\/vela\/v0\/launch\/([^/]+)\/(.*)$/.exec(path);
  const relay = /^\/vela\/v0\/companion\/([^/]+)\/?(.*)$/.exec(path);
  const ticket = launch ? tickets.get(launch[1]!) :
    relay ? [...tickets.values()].find(item => item.companion === relay[1]) : undefined;
  if (!ticket) return undefined;
  const headers = {
    'Access-Control-Allow-Origin': 'null', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  };
  const respond = (body: string | null, type: string, extra: Record<string, string> = {}) =>
    new Response(body, { headers: { ...headers, 'Content-Type': type, ...extra } });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (relay) {
    if (req.method === 'POST') {
      if (relay[2] === 'reserve') ticket.available = true;
      else if (relay[2] === 'revoke') ticket.available = false;
      else if (relay[2] === 'increment' && ticket.available) ticket.pending++;
      else return new Response(null, { status: 404, headers });
      return new Response(null, { status: 204, headers });
    }
    if (!ticket.available) return new Response(null, { status: 404, headers });
    if (path.endsWith(ticket.companion)) return new Response(null, { status: 307, headers: { ...headers, Location: path + '/' } });
    if (relay[2] === 'counter.js') return respond(companionScript, 'text/javascript');
    if (!relay[2]) return respond(companionPage, 'text/html');
  }
  if (launch?.[2] === 'player/') {
    const nonce = crypto.randomUUID();
    const scope = origin + '/vela/v0/';
    const resource = scope + 'launch/' + launch[1];
    const config = JSON.stringify({ parentOrigin: ticket.parent, countUrl: resource + '/count',
      ...(ticket.resume ? { resumeUrl: resource + '/counter-checkpoint' } : {}),
      ...(ticket.playRequired ? { sourceUrl: resource + '/counter-source' } : {}),
      companionUrl: scope + 'companion/' + ticket.companion }).replace(/</g, '\\u003c');
    return respond(`<!doctype html><main><output id="total">0</output><div id="mode">Starting</div>
      <output id="initial-layout" hidden></output><output id="layout" hidden></output></main>
      <script nonce="${nonce}">window.COUNTER=${config}</script><script type="module" src="counter.js"></script>`, 'text/html', {
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}' ${origin}; connect-src ${scope}; frame-ancestors ${ticket.parent || "'none'"}`,
    });
  }
  if (launch?.[2] === 'player/counter.js') return respond(playerScript, 'text/javascript');
  if (launch?.[2] === 'counter-source' && ticket.playRequired) {
    return Response.json({ code: 'play_required' }, { status: 409, headers });
  }
  if (launch?.[2] === 'counter-checkpoint' && ticket.resume) {
    if (req.method === 'GET') return respond(JSON.stringify(checkpoints.get(ticket.viewer)?.count ?? 0), 'application/json');
    if (req.method === 'POST') return req.json().then(({ count, deviceName }) => {
      checkpoints.set(ticket.viewer, { count, resume: { savedAt: new Date().toISOString(), deviceName } });
      return new Response(null, { status: 204, headers });
    });
  }
  if (launch?.[2] === 'companion/index.html') return respond(companionPage, 'text/html');
  if (launch?.[2] === 'companion/counter.js') return respond(companionScript, 'text/javascript');
  if (launch?.[2] === 'count') {
    const pending = ticket.pending;
    ticket.pending = 0;
    return respond(String(pending), 'application/json');
  }
  return new Response(null, { status: 404, headers });
}
