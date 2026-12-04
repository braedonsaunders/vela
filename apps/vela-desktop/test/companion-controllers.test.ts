import { expect, test } from 'bun:test';
import { createCompanionControllers } from '../companion-controllers';

test('serves a plugin-supplied companion and forwards assigned inputs without interpreting its labels', async () => {
  const received: unknown[] = [];
  const sent = Promise.withResolvers<void>();
  const configuration = { layout: 'counter' };
  const server = await createCompanionControllers({
    firstSlot: 4, lastSlot: 4, configuration,
    assets: { 'index.html': '<button>Count</button><script src="counter.js"></script>', 'counter.js': 'document.title="Counter"' },
  }, input => {
    received.push(input);
    if (input.type === 'axis') sent.resolve();
  }, '127.0.0.1');
  expect(server).not.toBeNull();
  const url = server!.reserve(4)!;
  let socket: WebSocket | undefined;
  try {
    expect(server!.reserve(2)).toBeNull();
    expect(await (await fetch(url)).text()).toContain('<button>Count</button>');
    expect(await (await fetch(new URL('counter.js', url))).text()).toBe('document.title="Counter"');
    expect((await fetch(new URL('missing.css', url))).status).toBe(404);
    const socketUrl = new URL('socket', url);
    socketUrl.protocol = 'ws:';
    const origin = new URL(url).origin;
    const client = new WebSocket(socketUrl, { headers: { Origin: origin } });
    socket = client;
    const greeting = await new Promise((resolve, reject) => {
      client.addEventListener('message', event => resolve(JSON.parse(String(event.data))), { once: true });
      client.addEventListener('error', reject, { once: true });
    });
    expect(greeting).toEqual({ type: 'joined', slot: 4, configuration });
    client.send(JSON.stringify({ type: 'button', seq: 1, slot: 8, button: 'Increment', down: true }));
    client.send(JSON.stringify({ type: 'button', seq: 1, button: 'Replay', down: true }));
    client.send(JSON.stringify({ type: 'axis', seq: 2, axis: 'lx', value: 0.6 }));
    await sent.promise;
    expect(received).toEqual([
      { type: 'joined', slot: 4 },
      { type: 'button', seq: 1, slot: 4, button: 'Increment', down: true },
      { type: 'axis', seq: 2, slot: 4, axis: 'lx', value: 0.6 },
    ]);
  } finally {
    socket?.close();
    server!.close();
  }
});
