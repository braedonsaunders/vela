import { afterEach, expect, test } from 'bun:test';
import { PlexApproval } from '../src/adapter/plex/approval';

const fetchOriginal = globalThis.fetch;
const device = { id: 'device', name: 'Test', platform: 'ios', appVersion: '0' };
const startTime = Date.UTC(2026, 0, 1);
let active: PlexApproval | undefined;

function fixture(
  reply: (id: number, count: number) => Response | Promise<Response>,
  { shortLife = 20_000, strongLife = 20_000, refuseStrong = false } = {},
) {
  let now = startTime;
  let foreground: (() => void) | undefined;
  const calls: { id: number; signal?: AbortSignal | null }[] = [];
  const created: boolean[] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (init?.method === 'POST') {
      const strong = url.searchParams.get('strong') === 'true';
      created.push(strong);
      if (strong && refuseStrong) return new Response(null, { status: 403 });
      return Response.json({
        id: strong ? 2 : 1, code: strong ? 'strong-code-fixture' : 'ABCD',
        expiresAt: new Date(startTime + (strong ? strongLife : shortLife)).toISOString(),
      });
    }
    const id = Number(url.pathname.split('/').at(-1));
    calls.push({ id, signal: init?.signal });
    return reply(id, calls.filter(call => call.id === id).length);
  }) as typeof fetch;
  const approval = new PlexApproval(device, poll => {
    foreground = poll;
    return () => { foreground = undefined; };
  }, () => now);
  active = approval;
  return {
    approval, calls, created, listening: () => !!foreground,
    async resume(ms: number) {
      now = startTime + ms;
      foreground?.();
      await Bun.sleep(0);
    },
  };
}
afterEach(() => {
  active?.cancel();
  active = undefined;
  globalThis.fetch = fetchOriginal;
});

for (const winner of [1, 2]) {
  test(`PIN ${winner} can win while the other request is still pending`, async () => {
    const f = fixture(id => id === winner ? Response.json({ authToken: 'approved' }) : new Promise(() => {}));
    const info = await f.approval.start();
    expect(f.created.sort()).toEqual([false, true]);
    expect(info.code).toBe('ABCD');
    const url = new URL(info.approvalUrl!);
    expect(url.origin).toBe('https://app.plex.tv');
    expect(new URLSearchParams(url.hash.split('?')[1]).get('code')).toBe('strong-code-fixture');
    const waiting = f.approval.wait();
    await f.resume(1999);
    expect(f.calls).toHaveLength(0);
    await f.resume(2000);
    expect(await waiting).toEqual({ state: 'approved', token: 'approved' });
    expect(f.calls.map(call => call.id)).toEqual([1, 2]);
    expect(f.calls.find(call => call.id !== winner)?.signal?.aborted).toBe(true);
    expect(f.listening()).toBe(false);
  });
}

test('a refused strong PIN leaves the short-code flow available', async () => {
  const f = fixture(() => Response.json({ authToken: 'approved' }), { refuseStrong: true });
  const info = await f.approval.start();
  expect(info.code).toBe('ABCD');
  expect(info.approvalUrl).toBeUndefined();
  const waiting = f.approval.wait();
  await f.resume(2000);
  expect(await waiting).toEqual({ state: 'approved', token: 'approved' });
  expect(f.calls.map(call => call.id)).toEqual([1]);
});

test('a locally expired short PIN leaves the strong PIN available', async () => {
  const f = fixture(() => Response.json({ authToken: 'approved' }), { shortLife: 1000 });
  await f.approval.start();
  const waiting = f.approval.wait();
  await f.resume(2000);
  expect(await waiting).toEqual({ state: 'approved', token: 'approved' });
  expect(f.calls.map(call => call.id)).toEqual([2]);
});

test('a strong PIN Plex forgot leaves the short PIN available until its own deadline', async () => {
  const f = fixture(id => id === 2 ? new Response(null, { status: 404 }) : Response.json({}), { shortLife: 3000 });
  await f.approval.start();
  const waiting = f.approval.wait();
  await f.resume(2000);
  expect(f.listening()).toBe(true);
  await f.resume(3000);
  expect(await waiting).toEqual({ state: 'expired' });
  expect(f.calls.map(call => call.id)).toEqual([1, 2]);
});

test('cancelling aborts both outstanding requests and stops foreground polling', async () => {
  const f = fixture(() => new Promise(() => {}));
  await f.approval.start();
  const waiting = f.approval.wait();
  await f.resume(2000);
  f.approval.cancel();
  expect(await waiting).toEqual({ state: 'cancelled' });
  await f.resume(4000);
  expect(f.calls.map(call => call.id)).toEqual([1, 2]);
  expect(f.calls.every(call => call.signal?.aborted)).toBe(true);
  expect(f.listening()).toBe(false);
});

for (const header of ['5', new Date(startTime + 7000).toUTCString()]) {
  test(`429 holds both polls until Retry-After (${header}) even when foregrounded`, async () => {
    const f = fixture((id, count) => count > 1 ? Response.json({ authToken: 'approved' })
      : id === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': header } }) : Response.json({}));
    await f.approval.start();
    const waiting = f.approval.wait();
    await f.resume(2000);
    await f.resume(4000);
    await f.resume(6999);
    expect(f.calls).toHaveLength(2);
    await f.resume(7000);
    expect(await waiting).toEqual({ state: 'approved', token: 'approved' });
    expect(f.calls.map(call => call.id)).toEqual([1, 2, 1, 2]);
  });
}
