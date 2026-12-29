import { afterAll, beforeAll, expect, test } from 'bun:test';
import type * as V from '@vela/protocol/types';
import { launchMock, type RunningMock } from './launch';

let mock: RunningMock;
let left: Client, right: Client;
type Client = Awaited<ReturnType<typeof signIn>>;
const api = (path: string) => `${mock.url}/vela/v0${path}`;
const json = (method: string, body?: object): RequestInit => ({ method,
  ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
const admin = (change: object) => fetch(`${mock.url}/__admin/reminders`, json('POST', change));

async function signIn(id: string) {
  const device: V.Device = { id, name: id, platform: 'web', appVersion: '0.1.0' };
  const response = await fetch(api('/auth/sign-in'), json('POST', { username: 'demo', password: 'vela', device, idempotencyKey: id }));
  const tokens = await response.json() as V.Tokens;
  return (path: string, init?: RequestInit) => fetch(api(path), { ...init, headers: {
    Authorization: `Bearer ${tokens.accessToken}`, 'X-Vela-Device-Id': id, ...init?.headers,
  } });
}

beforeAll(async () => {
  mock = await launchMock({ VELA_MOCK_LIVE_REMINDERS: '1', VELA_MOCK_CHANNELS: '8' });
  [left, right] = await Promise.all([signIn('reminders-left'), signIn('reminders-right')]);
});
afterAll(() => mock.stop());

async function events(client: Client, query = '?reminders=1&lineup=1') {
  const abort = new AbortController();
  const response = await client('/events' + query, { signal: abort.signal });
  const stream = response.body!.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  return {
    async next() {
      for (;;) {
        const boundary = rest.indexOf('\n\n');
        if (boundary >= 0) {
          const frame = rest.slice(0, boundary);
          rest = rest.slice(boundary + 2);
          return frame;
        }
        const chunk = await stream.read();
        if (chunk.done) return undefined;
        rest += decoder.decode(chunk.value, { stream: true });
      }
    },
    close() { abort.abort(); },
  };
}
function event(frame: string | undefined): V.ReminderEvent {
  expect(frame).toStartWith('event: reminder\ndata: ');
  expect(frame).not.toContain('\nid:');
  return JSON.parse(frame!.split('\ndata: ')[1]!) as V.ReminderEvent;
}
const iso = (at: number) => new Date(at).toISOString();

test('the mock binds switch to the marking device and atomically resolves the two-device answer race', async () => {
  const at = Date.now();
  const q = `from=${iso(at)}&until=${iso(at + 6 * 3600_000)}`;
  const guide = await (await left(`/live/guide?${q}&channelIds=channel-1`)).json() as V.GuideResponse;
  const programme = guide.items.find(item => Date.parse(item.start) > at + 60_000)!;
  const route = `/live/reminders/${encodeURIComponent(programme.id)}`;
  const first = await events(left), second = await events(right);
  try {
    for (const stream of [first, second]) {
      expect(await stream.next()).toContain('"type":"appearance"');
      expect(await stream.next()).toStartWith('event: lineup');
      expect(event(await stream.next()).items).toEqual([]);
    }
    const prior = await (await left(`/live/reminders?${q}`)).json() as V.ReminderList;
    expect(prior.preferences).toEqual({ leadMinutes: 5, mode: 'ask' });
    const prefs = await (await left('/live/reminders', json('PATCH', { mode: 'switch', leadMinutes: 2 }))).json() as V.ReminderPreferenceResult;
    expect(prefs.preferences).toEqual({ leadMinutes: 2, mode: 'switch' });
    await first.next(); await second.next();
    const startsAt = Date.parse(programme.start);
    await admin({ now: iso(startsAt - 5 * 60_000) });
    await first.next(); await second.next();
    const marked = await (await left(route, json('PUT'))).json() as V.ReminderMarked;
    expect(marked.mark.mode).toBe('switch');
    expect(event(await first.next()).items).toEqual([]);
    expect(event(await second.next()).items).toEqual([]);
    const listed = await (await right(`/live/reminders?${q}`)).json() as V.ReminderList;
    expect(listed.programmeIds).toContain(programme.id);

    await admin({ now: iso(startsAt - 60_000) });
    const onLeft = event(await first.next());
    const onRight = event(await second.next());
    expect(onLeft.items[0]).toMatchObject({ id: marked.mark.id, mode: 'switch', revision: marked.revision });
    expect(onRight.items[0]).toMatchObject({ id: marked.mark.id, mode: 'ask', revision: marked.revision });
    const path = `/live/reminders/${marked.mark.id}/answer`;
    const responses = await Promise.all([
      left(path, json('POST', { revision: onLeft.items[0]!.revision, answer: 'watch' })),
      right(path, json('POST', { revision: onRight.items[0]!.revision, answer: 'dismiss' })),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    const stale = await responses.find(response => response.status === 409)!.json() as V.ErrorResponse & { detail: V.ReminderSnapshot };
    expect(stale.error.code).toBe('reminder_stale');
    expect(stale.detail.items).toEqual([]);
    expect(event(await first.next()).items).toEqual([]);
    expect(event(await second.next()).items).toEqual([]);
    const removed = await (await left(route, json('DELETE'))).json() as V.ReminderRemoved;
    expect(removed.programmeId).toBe(programme.id);
    expect((await left('/live/reminders/no-such-item', json('PUT'))).status).toBe(404);
    await admin({ drop: true, full: 'recording', now: iso(startsAt + 100) });
    await first.next(); // The server closes this stream; no second connection or cursor is used.
    const reconnect = await events(left, '?reminders=1');
    try {
      await reconnect.next();
      expect(event(await reconnect.next()).items).toEqual([]);
      const refused = await (await left(route, json('PUT'))).json() as V.ErrorResponse;
      expect(refused.error.code).toBe('reminder_started');
      const full = await left('/playback', json('POST', { idempotencyKey: 'full-reminder', client: { device: { id: 'reminders-left' }, protocolVersions: [0] }, channelId: 'channel-1' }));
      expect(full.status).toBe(409);
      expect((await full.json() as V.ErrorResponse).error.details).toMatchObject({ recording: true });
    } finally { reconnect.close(); }
  } finally {
    first.close(); second.close();
    await admin({ now: null, full: false });
  }
}, 12_000);

test('an uncertain move hides the old title and a confirmed move withdraws the old notice', async () => {
  const at = Date.now();
  const q = `from=${iso(at)}&until=${iso(at + 6 * 3600_000)}`;
  const guide = await (await left(`/live/guide?${q}&channelIds=channel-2`)).json() as V.GuideResponse;
  const programme = guide.items.find(item => Date.parse(item.start) > at + 60_000)!;
  const start = Date.parse(programme.start);
  const stream = await events(left, '?reminders=1');
  try {
    await stream.next(); await stream.next();
    await admin({ now: iso(start - 30_000) });
    await stream.next();
    const mark = await (await left(`/live/reminders/${encodeURIComponent(programme.id)}`, json('PUT', { mode: 'switch' }))).json() as V.ReminderMarked;
    expect(event(await stream.next()).items[0]?.mode).toBe('switch');
    await admin({ occurrence: { programmeId: programme.id, status: 'uncertain' } });
    const uncertain = event(await stream.next()).items[0]!;
    expect(uncertain).toMatchObject({ title: 'Your programme', mode: 'ask', uncertain: true, startsAt: programme.start });
    expect(uncertain.revision).toBeGreaterThan(mark.revision);
    await admin({ occurrence: { programmeId: programme.id, status: 'moved', startsAt: iso(start + 60 * 60_000), endsAt: iso(start + 90 * 60_000) } });
    expect(event(await stream.next()).items).toEqual([]);
    await admin({ now: iso(start + 60 * 60_000 - 30_000) });
    const moved = event(await stream.next()).items[0]!;
    expect(moved.startsAt).toBe(iso(start + 60 * 60_000));
    expect(moved.revision).toBeGreaterThan(uncertain.revision);
    expect(moved.uncertain).toBeUndefined();
    await admin({ occurrence: { programmeId: programme.id, status: 'cancelled' } });
    expect(event(await stream.next()).items).toEqual([]);
  } finally {
    stream.close();
    await admin({ now: null });
  }
}, 12_000);
