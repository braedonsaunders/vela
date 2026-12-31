import { test, expect } from 'bun:test';
import { Auth, initialAuth } from '../src/store/auth';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { VelaPlatform } from '../src/store/platform';
import type { Session } from '../src/store/session';
import { tokens } from './helpers';
import { authFlow, initialAuthFlow } from '../src/store/auth-flow';

test('server Plex navigation retains the selected server and returns to its sign-in', () => {
  const signin = authFlow(initialAuthFlow(1), {type: 'server', serverId: 'target'});
  const plex = authFlow(signin, {type: 'server-plex'});
  expect(plex.step).toEqual({page: 'server-plex', serverId: 'target'});
  expect(authFlow(plex, {type: 'back'})).toEqual(signin);
});

test('approved Plex PIN exchanges only with the selected Ether and saves Vela tokens', async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  let saved: unknown;
  let reset = false;
  const issued = tokens('vela-only');
  const connection = {record: {id: 'target', kind: 'ether', origin: 'https://selected.test'}, adapter: {describe: async () => ({server: {}, plexAccountSignIn: true, features: {}})}, credentials: {set: async (value: unknown) => {saved = value;}}};
  const session = {onReset() {}, selected: () => connection, epoch: 0, device: {id: 'device'}, names: new Map(), key: () => 'once', servers: {standalone: true}, resetSession() {reset = true;}};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    // Another test's late request can still pass through here: only those of this sign-in count.
    if (url.includes('/auth/plex') || JSON.stringify([url, init?.body, Object.fromEntries(new Headers(init?.headers))]).includes('account-secret')) requests.push(url);
    if (url.includes('/auth/plex')) {expect(JSON.parse(String(init?.body)).plexToken).toBe('account-secret'); return Response.json(issued);}
    return Response.json({id: 1, code: 'ABCD', expiresAt: new Date(Date.now()+60000).toISOString(), ...(init?.method === 'POST' ? {} : {authToken: 'account-secret'})});
  }) as typeof fetch;
  const box = new StateBox({auth: initialAuth} as VelaState);
  const auth = new Auth(box, session as unknown as Session, {} as VelaPlatform);
  try {
    await auth.startPlex();
    expect(box.get().auth.plex?.code).toBe('ABCD');
    // The PIN is polled on a timer: wait for the exchange, not for a count of polls a slow runner can exceed.
    for (const deadline = Date.now() + 60_000; saved === undefined && Date.now() < deadline;) await Bun.sleep(25);
    // The approved account token goes to the selected Ether, once, and nowhere else.
    expect(requests).toEqual(['https://selected.test/vela/v0/auth/plex']);
    expect(saved).toEqual(issued);
    expect(reset).toBe(true);
  } finally {auth.cancelPlex(); globalThis.fetch = original;}
});

test('browser Plex sign-in opens strong PIN authorization and hides the device code', async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  let opened = '', closed = false;
  const connection = {record: {id: 'target', kind: 'ether', origin: 'https://selected.test'}, adapter: {describe: async () => ({server: {}, plexAccountSignIn: true, features: {}})}, credentials: {set: async () => {}}};
  const session = {onReset() {}, selected: () => connection, epoch: 0, device: {id: 'browser-id'}, names: new Map(), key: () => 'once', servers: {standalone: true}, resetSession() {}};
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return Response.json({id: 1, code: 'STRONG-CODE', expiresAt: new Date(Date.now()+60000).toISOString()});
  }) as typeof fetch;
  const box = new StateBox({auth: initialAuth} as VelaState);
  const platform = { beginExternalAuth: () => ({ navigate: (url: string) => { opened = url; }, close: () => { closed = true; } }) } as VelaPlatform;
  const auth = new Auth(box, session as unknown as Session, platform);
  try {
    await auth.startPlex();
    expect(requests[0]).toContain('/api/v2/pins?strong=true');
    expect(opened).toStartWith('https://app.plex.tv/auth/#!?');
    expect(opened).toContain('clientID=browser-id');
    expect(opened).toContain('code=STRONG-CODE');
    expect(box.get().auth.plex).toMatchObject({code: '', linkUrl: '', state: 'waiting'});
  } finally {
    auth.cancelPlex();
    globalThis.fetch = original;
  }
  expect(closed).toBe(true);
});

for (const approved of [false, true]) {
  test(approved ? 'accepts approval when the Plex window closes' : 'a closed Plex window stops polling and allows retry', async () => {
    const original = globalThis.fetch;
    const issued = tokens('vela-only');
    let popupClosed = false;
    let polls = 0;
    let saved: unknown;
    const connection = {
      record: { id: 'target', kind: 'ether', origin: 'https://selected.test' },
      adapter: { describe: async () => ({ server: {}, plexAccountSignIn: true, features: {} }) },
      credentials: { set: async (value: unknown) => { saved = value; } },
    };
    const session = {
      onReset() {}, selected: () => connection, epoch: 0, device: { id: 'browser' },
      names: new Map(), key: () => 'once', servers: { standalone: true }, resetSession() {},
    };
    const platform: Pick<VelaPlatform, 'beginExternalAuth'> = {
      beginExternalAuth: () => {
        popupClosed = false;
        return { navigate() {}, close() {}, isClosed: () => popupClosed };
      },
    };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/auth/plex')) return Response.json(issued);
      const pin = { id: 1, code: 'STRONG-CODE', expiresAt: new Date(Date.now() + 60_000).toISOString() };
      if (init?.method === 'POST') return Response.json(pin);
      // Count only this sign-in's PIN reads; a request left over from an earlier case is not a poll.
      if (String(input).includes('/api/v2/pins/1?')) polls++;
      return Response.json({ ...pin, ...(approved ? { authToken: 'plex-approved' } : {}) });
    }) as typeof fetch;
    const box = new StateBox({ auth: initialAuth } as VelaState);
    const auth = new Auth(box, session as unknown as Session, platform as VelaPlatform);
    try {
      await auth.startPlex();
      expect(box.get().auth.plex?.state).toBe('waiting');
      popupClosed = true;
      await Bun.sleep(2100);
      expect(polls).toBe(1);
      expect(box.get().auth.plex).toBeNull();
      if (approved) {
        expect(saved).toEqual(issued);
        expect(box.get().auth.error).toBe('');
      } else {
        expect(saved).toBeUndefined();
        expect(box.get().auth.error).toBe('The Plex window was closed.');
        await Bun.sleep(2000);
        expect(polls).toBe(1);
        await auth.startPlex();
        expect(box.get().auth.plex?.state).toBe('waiting');
        expect(box.get().auth.error).toBe('');
      }
    } finally {
      auth.cancelPlex();
      globalThis.fetch = original;
    }
  });
}
