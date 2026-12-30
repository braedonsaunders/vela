import { expect, test } from 'bun:test';
import { publishLineup, serverEvents } from '../appearance';
import { launchMock } from './launch';

test('lineup stream mock only sends a cursorless snapshot on opt-in', async () => {
  const origin = 'https://mock.example/vela/v0/events';
  const controller = new AbortController();
  const open = (url: string) => serverEvents(new Request(url, { signal: controller.signal }), () => true).body!.getReader();
  const plain = open(origin), opted = open(origin + '?lineup=1');
  const read = async (reader: typeof plain) => new TextDecoder().decode((await reader.read()).value);
  const event = (frame: string) => JSON.parse(frame.split('\n').find(line => line.startsWith('data: '))!.slice(6));
  try {
    expect(event(await read(plain)).type).toBe('appearance');
    expect(event(await read(opted)).type).toBe('appearance');
    const snapshot = await read(opted);
    expect(snapshot.startsWith('event: lineup\n')).toBe(true);
    expect(snapshot).not.toContain('id:');
    const before = event(snapshot);
    expect(before).toEqual({ type: 'lineup', channelsRevision: expect.any(String) });
    publishLineup(true, false);
    const reconnected = open(origin + '?lineup=1');
    await read(reconnected);
    expect(event(await read(reconnected)).channelsRevision).not.toBe(before.channelsRevision);
  } finally {
    controller.abort();
  }
});

test.each([
  ['standard', 'channel-169', 171],
  ['scaled', 'scale-0', 1500],
] as const)('the %s fixture publishes lineup mutations alongside its changed channel pages', async (mode, id, size) => {
  const mock = await launchMock({ VELA_MOCK_GUIDE_SCALE: mode === 'scaled' ? String(size) : '0', VELA_MOCK_LINEUP_EVENTS: '1' });
  const controller = new AbortController();
  const post = (path: string, body: unknown) => fetch(mock.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const device = { id: 'lineup-fixture-test', name: 'Test', platform: 'web', appVersion: '0.3.30' };
    const signIn = await post('/vela/v0/auth/sign-in', { username: 'demo', password: 'vela', device, idempotencyKey: crypto.randomUUID() });
    expect(signIn.status).toBe(200);
    const { accessToken } = await signIn.json() as { accessToken: string };
    const headers = { Authorization: `Bearer ${accessToken}`, 'X-Vela-Device-Id': device.id };
    const revision = async () => {
      const response = await fetch(mock.url + '/vela/v0/events?lineup=1', { headers, signal: controller.signal });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error('Missing lineup frame');
          buffer += decoder.decode(value, { stream: true });
          const revision = buffer.match(/event: lineup\ndata: ([^\n]+)\n\n/)?.[1];
          if (revision) return (JSON.parse(revision) as { channelsRevision: string }).channelsRevision;
        }
      } finally { await reader.cancel(); }
    };
    const count = async () => {
      let seen = 0, cursor: string | undefined;
      do {
        const query = new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) });
        const response = await fetch(`${mock.url}/vela/v0/live/channels?${query}`, { headers });
        expect(response.status).toBe(200);
        const page = await response.json() as { items: unknown[]; nextCursor?: string };
        seen += page.items.length;
        cursor = page.nextCursor;
      } while (cursor);
      return seen;
    };
    const before = await revision();
    expect(before).toBeDefined();
    expect(await count()).toBe(size);
    expect(await (await post('/__admin/lineup', { remove: id })).json()).toMatchObject({ changedChannels: true });
    const removed = await revision();
    expect(removed).not.toBe(before);
    expect(await count()).toBe(size - 1);
    expect(await (await post('/__admin/lineup', { add: { id, name: 'QA Signal', number: '9301' } })).json()).toMatchObject({ changedChannels: true });
    expect(await revision()).not.toBe(removed);
    expect(await count()).toBe(size);
  } finally {
    controller.abort();
    await mock.stop();
  }
});
