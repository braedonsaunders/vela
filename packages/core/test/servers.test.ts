import { describe, expect, test } from 'bun:test';
import { ServerCredentials, ServerRegistry, serverAddress } from '../src/session/servers';
import { createVela } from '../src/store';
import { MemoryStore, device, restoreFetch, routeFetch, tokens } from './helpers';

const ETHER = 'https://ether.example';

describe('serverAddress', () => {
  test('keeps the origin and a base path without trailing slashes', () => {
    expect(serverAddress('https://media.example:8920/jellyfin///', 'jellyfin')).toEqual({ origin: 'https://media.example:8920', basePath: '/jellyfin' });
    expect(serverAddress('http://10.0.0.2:8096', 'emby')).toEqual({ origin: 'http://10.0.0.2:8096', basePath: '/' });
  });

  test.each([
    ['ftp://media.example', 'not http(s)'],
    ['https://user:secret@media.example', 'user-info'],
    ['https://media.example/?api_key=1', 'a query'],
    ['https://media.example/#top', 'a fragment'],
    ['https://media.example/a%2e%2e/b', 'an encoded dot'],
    ['https://media.example/a%2Fb', 'an encoded slash'],
    ['https://media.example/a%5cb', 'an encoded backslash'],
    ['https://media.example/a%25', 'an encoded percent'],
  ])('refuses %s (%s)', value => {
    expect(() => serverAddress(value, 'jellyfin')).toThrow('Invalid server address');
  });

  test('refuses text that is not a URL', () => {
    expect(() => serverAddress('media.example', 'jellyfin')).toThrow();
  });

  test('Plex takes an origin only', () => {
    expect(serverAddress('https://plex.example:32400/', 'plex')).toEqual({ origin: 'https://plex.example:32400', basePath: '/' });
    expect(() => serverAddress('https://plex.example:32400/web', 'plex')).toThrow('Plex requires a server origin');
  });
});

describe('ServerRegistry', () => {
  const registry = (store = new MemoryStore()) => ({ store, servers: new ServerRegistry(store, ETHER) });

  test('an empty store holds only the implicit Ether server, selected', () => {
    const { servers, store } = registry();
    expect(servers.read()).toEqual({ selectedId: 'ether', servers: [{ id: 'ether', name: 'Vela', kind: 'ether', origin: ETHER, basePath: '/' }] });
    expect(store.writes).toBe(0);
  });

  test('add stores a trimmed record with a v4 id and normalised address', () => {
    const { servers } = registry();
    const record = servers.add('jellyfin', '  Living room  ', 'https://media.example/jf/');
    expect(record.id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(record).toMatchObject({ name: 'Living room', kind: 'jellyfin', origin: 'https://media.example', basePath: '/jf' });
    expect(servers.read().servers.map(s => s.id)).toEqual(['ether', record.id]);
    expect(servers.get(record.id)).toEqual(record);
    // Adding does not select.
    expect(servers.read().selectedId).toBe('ether');
  });

  test('adding the same server again returns the first record', () => {
    const { servers, store } = registry();
    const first = servers.add('emby', 'Emby', 'https://media.example/emby');
    const writes = store.writes;
    expect(servers.add('emby', 'Another name', 'https://media.example/emby/')).toEqual(first);
    expect(store.writes).toBe(writes);
    // The same address under another kind is a different server.
    expect(servers.add('jellyfin', 'Jellyfin', 'https://media.example/emby').id).not.toBe(first.id);
  });

  test('add refuses blank or overlong names and the Ether kind', () => {
    const { servers } = registry();
    expect(() => servers.add('jellyfin', '   ', 'https://media.example')).toThrow('Invalid server');
    expect(() => servers.add('jellyfin', 'x'.repeat(101), 'https://media.example')).toThrow('Invalid server');
    expect(() => servers.add('ether' as 'jellyfin', 'Ether', 'https://media.example')).toThrow('Invalid server');
  });

  test('select persists, and refuses unknown ids', () => {
    const { servers, store } = registry();
    const record = servers.add('plex', 'Plex', 'https://plex.example:32400');
    servers.select(record.id);
    expect(new ServerRegistry(store, ETHER).read().selectedId).toBe(record.id);
    expect(() => servers.select('00000000-0000-4000-8000-000000000000')).toThrow('Server not found');
    expect(() => servers.get('missing')).toThrow('Server not found');
  });

  test('relocate keeps the id and replaces name and address', () => {
    const { servers } = registry();
    const record = servers.add('jellyfin', 'Old', 'http://192.168.1.4:8096');
    const moved = servers.relocate(record.id, ' New ', 'https://media.example/jf');
    expect(moved).toEqual({ ...record, name: 'New', origin: 'https://media.example', basePath: '/jf' });
    expect(servers.get(record.id)).toEqual(moved);
  });

  test('relocate refuses the Ether server and an address another record holds', () => {
    const { servers } = registry();
    const a = servers.add('jellyfin', 'A', 'https://a.example');
    servers.add('jellyfin', 'B', 'https://b.example');
    expect(() => servers.relocate(a.id, 'A', 'https://b.example')).toThrow('Server already added');
    expect(() => servers.relocate('ether', 'Vela', 'https://c.example')).toThrow('Server not found');
    expect(() => servers.relocate(a.id, '', 'https://c.example')).toThrow('Server not found');
  });

  test('removing the selected server selects Ether and keeps the selected host available', () => {
    const { servers } = registry();
    const keep = servers.add('jellyfin', 'Keep', 'https://keep.example');
    const drop = servers.add('emby', 'Drop', 'https://drop.example');
    servers.select(drop.id);
    servers.remove(drop.id);
    expect(servers.read()).toMatchObject({ selectedId: 'ether' });
    expect(servers.read().servers.map(s => s.id)).toEqual(['ether', keep.id]);
    expect(() => servers.remove('ether')).toThrow('Cannot remove the selected host server');
    expect(() => servers.remove(drop.id)).toThrow('Server not found');
  });

  test('removing a non-selected hosted Ether hides it until it is added again', () => {
    const { servers, store } = registry();
    const other = servers.add('plex', 'Plex', 'https://plex.example');
    servers.select(other.id);
    servers.remove('ether');

    const restored = new ServerRegistry(store, ETHER);
    expect(restored.read().servers).toEqual([other]);
    expect(restored.read().selectedId).toBe(other.id);
    expect(new ServerRegistry(store, 'https://another-host.example').read().servers[0]?.id).toBe('ether');

    restored.add('ether', 'Ether', ETHER);
    expect(restored.read().servers.map(record => record.id)).toEqual(['ether', other.id]);
    expect(restored.read().selectedId).toBe(other.id);
  });

  test('the hosted Ether becomes the sign-in destination again when no servers remain', () => {
    const { servers } = registry();
    const other = servers.add('plex', 'Plex', 'https://plex.example');
    servers.select(other.id);
    servers.remove('ether');
    servers.remove(other.id);
    expect(servers.read().selectedId).toBe('ether');
    servers.add('plex', 'Different Plex', 'https://different.example');
    expect(servers.read().selectedId).toBe('ether');
  });

  test('a stored selection that no longer exists falls back to Ether', () => {
    const store = new MemoryStore();
    store.set('vela.servers', JSON.stringify({ selectedId: 'gone', servers: [] }));
    expect(new ServerRegistry(store, ETHER).read().selectedId).toBe('ether');
  });

  test('a stored Ether record is ignored in favour of the configured origin', () => {
    const store = new MemoryStore();
    store.set('vela.servers', JSON.stringify({ selectedId: 'ether', servers: [{ id: 'ether', name: 'Old', kind: 'ether', origin: 'https://old.example', basePath: '/' }] }));
    expect(new ServerRegistry(store, ETHER).read().servers).toEqual([{ id: 'ether', name: 'Vela', kind: 'ether', origin: ETHER, basePath: '/' }]);
  });

  const valid = { id: '0b8f5a52-3c1e-4d6a-9f00-1234567890ab', name: 'Media', kind: 'jellyfin', origin: 'https://media.example', basePath: '/jf' };
  test.each([
    ['a malformed registry', { servers: 'nope' }],
    ['a malformed id', { selectedId: 'ether', servers: [{ ...valid, id: 'short' }] }],
    ['an unknown kind', { selectedId: 'ether', servers: [{ ...valid, kind: 'kodi' }] }],
    ['a blank name', { selectedId: 'ether', servers: [{ ...valid, name: ' ' }] }],
    ['a non-canonical base path', { selectedId: 'ether', servers: [{ ...valid, basePath: '/jf/' }] }],
    ['an origin with a path', { selectedId: 'ether', servers: [{ ...valid, origin: 'https://media.example/x', basePath: '/' }] }],
    ['a duplicate id', { selectedId: 'ether', servers: [valid, valid] }],
  ])('refuses a stored registry with %s', (_label, stored) => {
    const store = new MemoryStore();
    store.set('vela.servers', JSON.stringify(stored));
    expect(() => new ServerRegistry(store, ETHER).read()).toThrow();
  });
});

describe('ServerRegistry, standalone (no implicit Ether)', () => {
  const standalone = (store = new MemoryStore()) => ({ store, servers: new ServerRegistry(store) });

  test('starts with no server and nothing selected', () => {
    const { servers } = standalone();
    expect(servers.standalone).toBe(true);
    expect(servers.read()).toEqual({ selectedId: '', servers: [] });
  });

  test('an Ether server is added by address like any other, and the first one is selected', () => {
    const { servers, store } = standalone();
    const ether = servers.add('ether', 'Home Ether', 'http://10.0.0.5:32550');
    expect(ether).toMatchObject({ kind: 'ether', origin: 'http://10.0.0.5:32550', basePath: '/' });
    expect(ether.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(servers.read().selectedId).toBe(ether.id);
    // A fresh registry over the same store reads it back.
    expect(new ServerRegistry(store).read().servers).toEqual([ether]);
  });

  test('removing the selected server selects the next, then none', () => {
    const { servers } = standalone();
    const ether = servers.add('ether', 'Ether', 'https://ether.example');
    const jelly = servers.add('jellyfin', 'Jelly', 'https://jelly.example');
    servers.select(ether.id);
    servers.remove(ether.id);
    expect(servers.read().selectedId).toBe(jelly.id);
    servers.remove(jelly.id);
    expect(servers.read()).toEqual({ selectedId: '', servers: [] });
  });

  test('an added Ether server can be relocated; a hosted registry still refuses adding Ether', () => {
    const { servers } = standalone();
    const ether = servers.add('ether', 'Ether', 'http://10.0.0.5:32550');
    expect(servers.relocate(ether.id, 'Ether', 'https://ether.example').origin).toBe('https://ether.example');
    expect(() => new ServerRegistry(new MemoryStore(), ETHER).add('ether', 'Other', 'https://other.example')).toThrow('Invalid server');
  });

  test('a hosted registry ignores stored Ether records it did not configure', () => {
    const store = new MemoryStore();
    const added = new ServerRegistry(store).add('ether', 'Ether', 'https://other.example');
    // The same store read by an Ether-hosted page: the added Ether record is not one it can use.
    const hosted = new ServerRegistry(store, ETHER);
    expect(hosted.read()).toEqual({ selectedId: 'ether', servers: [
      { id: 'ether', name: 'Vela', kind: 'ether', origin: ETHER, basePath: '/' },
    ] });
    expect(new ServerRegistry(store).read().servers).toEqual([added]);
    const plex = hosted.add('plex', 'Plex', 'https://plex.example');
    hosted.select(plex.id);
    expect(hosted.read().selectedId).toBe(plex.id);
    expect(new ServerRegistry(store).read().servers).toEqual(expect.arrayContaining([added, plex]));
    expect(added.kind).toBe('ether');
  });
});

describe('ServerCredentials', () => {
  test('each server keeps its own session in one shared secret', async () => {
    const store = new MemoryStore();
    const a = new ServerCredentials(store, device, () => 'key', 'server-a');
    const b = new ServerCredentials(store, device, () => 'key', 'server-b');
    expect(await a.get()).toBeNull();
    await a.set(tokens('a-token'));
    await b.set(tokens('b-token'));
    expect((await a.get())?.accessToken).toBe('a-token');
    expect((await b.get())?.accessToken).toBe('b-token');
    expect(Object.keys(JSON.parse(store.get('vela.server-sessions')!))).toEqual(['server-a', 'server-b']);
    await a.set(null);
    expect(await a.get()).toBeNull();
    expect((await b.get())?.accessToken).toBe('b-token');
  });

  test('an unchanged session is not rewritten', async () => {
    const store = new MemoryStore();
    const credentials = new ServerCredentials(store, device, () => 'key', 'server-a');
    await credentials.set(tokens('same'));
    const writes = store.writes;
    await credentials.set(tokens('same'));
    await new ServerCredentials(store, device, () => 'key', 'other').set(null);
    expect(store.writes).toBe(writes);
  });

  test('a corrupt sessions secret is refused', async () => {
    const store = new MemoryStore();
    store.set('vela.server-sessions', '[]');
    await expect(new ServerCredentials(store, device, () => 'key', 'a').get()).rejects.toThrow('Invalid server sessions');
  });
});

test('adding a Jellyfin account completes the add-viewer flow and retains the first account', async () => {
  const secrets = new MemoryStore();
  const registry = new ServerRegistry(secrets);
  const server = registry.add('jellyfin', 'Jellyfin', 'https://jellyfin.example');
  registry.select(server.id);
  const vela = createVela({ secrets, device, appVersion: 'test', rendererVersion: 1, artWidth: 390, media: {
    containers: [], videoCodecs: [], audioCodecs: [], subtitleFormats: [], hdr: [],
    maxWidth: 1920, maxHeight: 1080, hls: false, mse: false,
  } });
  let user = { Id: 'first', Name: 'First' };
  routeFetch({
    'GET /System/Info/Public': { Id: 'jellyfin-mock', ServerName: 'Jellyfin', Version: 'mock' },
    'GET /Users/Me': () => user,
    'POST /Users/AuthenticateByName': () => ({ User: user, AccessToken: `token-${user.Id}` }),
  });
  try {
    expect(await vela.servers.jellyfinSignIn(server.id, 'first', 'mock')).toEqual({ id: server.id, error: '' });
    await vela.auth.beginAddViewer(server.id);
    expect(vela.getState().auth.addingViewer).toBe(true);
    user = { Id: 'second', Name: 'Second' };
    expect(await vela.servers.jellyfinSignIn(server.id, 'second', 'mock')).toEqual({ id: server.id, error: '' });
    expect(vela.getState().auth).toMatchObject({ addingViewer: false, viewer: 'Second' });
    expect(vela.auth.savedViewers()[0]!.accounts.map(account => account.name)).toEqual(['First', 'Second']);
  } finally {
    restoreFetch();
  }
});

test('removing the final standalone server clears the selected session and publishes an empty list', async () => {
  const store = new MemoryStore();
  const registry = new ServerRegistry(store);
  const server = registry.add('ether', 'Old server', 'https://old.example');
  registry.select(server.id);
  const vela = createVela({ secrets: store, device, appVersion: 'test', rendererVersion: 1, artWidth: 390, media: {
    containers: [], videoCodecs: [], audioCodecs: [], subtitleFormats: [], hdr: [],
    maxWidth: 1920, maxHeight: 1080, hls: false, mse: false,
  } });
  routeFetch({});
  try {
    await vela.start();
    expect(vela.getState().auth.serverId).toBe(server.id);

    expect(await vela.servers.remove(server.id)).toEqual({ id: server.id, error: '' });
    expect(vela.getState().auth).toMatchObject({ serverId: '', phase: 'signed-out' });
    expect(vela.getState().servers).toMatchObject({ list: [], selectedId: '' });
  } finally {
    restoreFetch();
  }
});
