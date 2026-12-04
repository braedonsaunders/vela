'use strict';
const { createHash, randomBytes } = require('node:crypto');
const { createServer } = require('node:http');
const { networkInterfaces } = require('node:os');

const axes = ['lx', 'ly', 'rx', 'ry'];
const pathPattern = /^\/companion\/([a-zA-Z0-9_-]{24})(?:\/([a-zA-Z0-9][A-Za-z0-9_.-]{0,70})?)?$/;
const mime = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', json: 'application/json' };
const filename = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.(css|js|mjs|svg|json)$/;
const privateIPv4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/;

function inputOf(value, slot, last) {
  if (!value || !Number.isSafeInteger(value.seq) || value.seq <= last) return undefined;
  if (value.type === 'button' && typeof value.button === 'string' && value.button.length > 0 && value.button.length <= 64 && typeof value.down === 'boolean') {
    return { type: 'button', seq: value.seq, slot, button: value.button, down: value.down };
  }
  if (value.type === 'axis' && axes.includes(value.axis) && Number.isFinite(value.value) && Math.abs(value.value) <= 1) {
    return { type: 'axis', seq: value.seq, slot, axis: value.axis, value: value.value };
  }
}

function frame(op, payload = Buffer.alloc(0)) {
  const header = payload.length < 126
    ? Buffer.from([128 | op, payload.length])
    : Buffer.from([128 | op, 126, payload.length >>> 8, payload.length & 255]);
  return Buffer.concat([header, payload]);
}

function readSocket(socket, initial, receive) {
  const maxFrame = 1024;
  let pending = Buffer.alloc(0);
  let ping = false;
  function data(chunk) {
    // Reject more than a small batch rather than retain arbitrary input awaiting a complete frame.
    if (pending.length + chunk.length > 32 * 1024) { socket.destroy(); return; }
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      if ((pending[0] & 0xf0) !== 128 || !(pending[1] & 128)) { socket.destroy(); return; }
      const op = pending[0] & 15;
      let size = pending[1] & 127;
      let header = 2;
      if (size === 127) { socket.destroy(); return; }
      if (size === 126) {
        if (pending.length < 4) return;
        size = pending.readUInt16BE(2);
        header = 4;
      }
      if (size > maxFrame || (op >= 8 && size > 125)) { socket.destroy(); return; }
      const end = header + 4 + size;
      if (pending.length < end) return;
      const part = pending.subarray(header + 4, end);
      for (let i = 0; i < part.length; i++) part[i] ^= pending[header + (i % 4)];
      pending = pending.subarray(end);
      ping = false;
      if (op === 8) { socket.end(frame(8)); return; }
      if (op === 9) socket.write(frame(10, part));
      else if (op === 1) receive(part);
      else if (op !== 10) { socket.destroy(); return; }
    }
  }
  socket.on('data', data);
  socket.setTimeout(20_000, () => {
    if (ping) socket.destroy();
    else { ping = true; socket.write(frame(9)); }
  });
  if (initial.length) data(initial);
}

async function createCompanionControllers(options, emit, lanAddress) {
  if (!options || !Number.isInteger(options.firstSlot) || options.firstSlot < 2 ||
      !Number.isInteger(options.lastSlot) || options.lastSlot < options.firstSlot || options.lastSlot > 16 ||
      !options.assets || typeof options.assets['index.html'] !== 'string') return null;
  const items = Object.entries(options.assets);
  if (items.length > 17 || items.some(([name, text]) => (name !== 'index.html' && !filename.test(name)) ||
      typeof text !== 'string' || Buffer.byteLength(text) > 96 * 1024) ||
      items.reduce((total, [, text]) => total + Buffer.byteLength(text), 0) > 384 * 1024) return null;
  const bundle = Object.fromEntries(items.map(([name, text]) => [name, Buffer.from(text)]));
  const address = lanAddress ?? Object.entries(networkInterfaces())
    .filter(([name]) => !/^(?:lo|tun|tap|tailscale|wg|docker|br-|veth|utun)/i.test(name))
    .flatMap(([, entries]) => entries ?? [])
    .find(entry => !entry.internal && entry.family === 'IPv4' && privateIPv4.test(entry.address))?.address;
  if (!address) return null;
  const slots = new Map();
  const sockets = new Set();
  let authority = '';
  let origin = '';

  function pairing(req) {
    if (req.method !== 'GET' || req.headers.host !== authority) return undefined;
    const match = pathPattern.exec(req.url);
    if (!match) return undefined;
    const found = Array.from(slots).find(([, pair]) => pair.token === match[1] && pair.expires > Date.now());
    if (found) return { slot: found[0], pair: found[1], resource: match[2] || 'index.html' };
  }

  const server = createServer({ requestTimeout: 4000, headersTimeout: 4000, maxHeaderSize: 8192 }, (req, res) => {
    const found = pairing(req);
    if (!found || !Object.hasOwn(bundle, found.resource)) { res.writeHead(404).end(); return; }
    if (!req.url.startsWith(`/companion/${found.pair.token}/`)) {
      res.writeHead(307, { Location: `/companion/${found.pair.token}/`, 'Cache-Control': 'no-store' }).end();
      return;
    }
    const body = bundle[found.resource];
    res.writeHead(200, {
      'Content-Type': mime[found.resource.split('.').at(-1)],
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://${authority}; frame-ancestors 'none'`,
    }).end(body);
  });
  server.maxConnections = 12;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  });
  server.on('upgrade', (req, socket, head) => {
    const found = pairing(req);
    const key = req.headers['sec-websocket-key'];
    if (!found || found.resource !== 'socket' || found.pair.socket || req.headers.origin !== origin ||
        req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
        typeof key !== 'string' || !/^[a-zA-Z0-9+/]{22}==$/.test(key)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const { slot, pair } = found;
    pair.socket = socket;
    socket.setNoDelay(true);
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(frame(1, Buffer.from(JSON.stringify({ type: 'joined', slot, configuration: options.configuration }))));
    emit({ type: 'joined', slot });
    socket.on('close', () => {
      if (slots.get(slot) !== pair) return;
      slots.delete(slot);
      emit({ type: 'left', slot });
    });
    let last = 0;
    let start = Date.now();
    let count = 0;
    readSocket(socket, head, bytes => {
      if (slots.get(slot) !== pair) return;
      if (Date.now() - start >= 1000) { start = Date.now(); count = 0; }
      if (++count > 300) { socket.destroy(); return; }
      let message;
      try { message = JSON.parse(bytes.toString('utf8')); } catch { return; }
      const mapped = inputOf(message, slot, last);
      if (!mapped) return;
      last = mapped.seq;
      emit(mapped);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: address, port: 0 }, resolve);
  });
  authority = address + ':' + server.address().port;
  origin = 'http://' + authority;

  function revoke(slot) {
    const pair = slots.get(slot);
    slots.delete(slot);
    if (pair?.socket) {
      pair.socket.destroy();
      emit({ type: 'left', slot });
    }
  }

  return {
    reserve(slot) {
      if (!Number.isInteger(slot) || slot < options.firstSlot || slot > options.lastSlot || !server.listening) return null;
      revoke(slot);
      const token = randomBytes(18).toString('base64url');
      slots.set(slot, { token, expires: Date.now() + 120_000 });
      return `${origin}/companion/${token}/`;
    },
    revoke,
    close() {
      for (const slot of slots.keys()) revoke(slot);
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

module.exports = { createCompanionControllers };
