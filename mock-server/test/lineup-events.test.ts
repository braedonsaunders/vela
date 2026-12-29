import { expect, test } from 'bun:test';
import { publishLineup, serverEvents } from '../appearance';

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
