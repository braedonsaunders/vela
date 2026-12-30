import { afterEach, expect, jest, test } from 'bun:test';
import { plexServerTokens } from '../src/adapter/plex/home';
import { ServerCredentials, ServerRegistry } from '../src/session/servers';
import { ViewerRoster } from '../src/session/viewers';
import { createVela, type VelaOptions } from '../src/store';
import type { DownloadRecord, DownloadsPort } from '../src/store/downloads';
import { etherAliasMerges } from '../src/store/ether-aliases';
import type { Session } from '../src/store/session';
import { device, MemoryStore, restoreFetch, routeFetch, tokens, type Seen } from './helpers';

afterEach(restoreFetch);

function storeFor(secrets: MemoryStore, options: Partial<VelaOptions> = {}) {
  return createVela({ secrets, device, appVersion: '0.2.78', rendererVersion: 1, artWidth: 390, media: {
    containers: [], videoCodecs: [], audioCodecs: [], subtitleFormats: [], hdr: [],
    maxWidth: 1920, maxHeight: 1080, hls: false, mse: false,
  }, ...options });
}

function fixture() {
  const secrets = new MemoryStore();
  const registry = new ServerRegistry(secrets);
  const old = registry.add('ether', 'Same name', 'https://old.example');
  const recent = registry.add('ether', 'Same name', 'https://recent.example');
  const other = registry.add('ether', 'Same name', 'https://other.example');
  const credentials = (id: string) => new ServerCredentials(secrets, device, () => 'key', id);
  return { secrets, registry, old, recent, other, credentials };
}

test('only matching Ether identities merge and the newest working address wins by default', () => {
  const { old, recent, other } = fixture();
  const entries = [
    { record: old, serverId: 'ether-one', signedIn: true, working: true },
    { record: other, serverId: 'ether-two', signedIn: true, working: true },
    { record: recent, serverId: 'ether-one', signedIn: false, working: true },
  ];
  expect(etherAliasMerges(entries, other.id)).toEqual([{ address: recent, keep: old, aliases: [recent] }]);
  expect(etherAliasMerges(entries, other.id, old.id)).toEqual([{ address: old, keep: old, aliases: [recent] }]);
  expect(etherAliasMerges(entries.map(entry => ({ ...entry, serverId: '' })), old.id)).toEqual([]);
});

test('adding a working alias keeps the selected sign-in and returns the surviving record', async () => {
  const { secrets, registry, old, recent, other, credentials } = fixture();
  registry.select(old.id);
  const original = tokens();
  await credentials(old.id).set(original);
  const seen = routeFetch({
    'GET /vela/v0/capabilities': ({ url }: Seen) => ({
      protocolVersion: 0,
      server: { id: url.host === 'other.example' ? 'unrelated' : 'shared', name: 'Same name' },
      features: {},
    }),
  });
  const vela = storeFor(secrets);
  const removed: string[] = [];
  vela.libraryViews.serverRemoved = id => { removed.push(id); };
  expect(await vela.servers.add('ether', recent.name, recent.origin)).toEqual({ id: old.id, error: '' });
  // The merged alias ends as removed.
  expect(removed).toEqual([recent.id]);
  expect(registry.read()).toMatchObject({
    selectedId: old.id,
    servers: [{ ...old, origin: recent.origin }, other],
  });
  expect(await credentials(old.id).get()).toEqual(original);
  expect(await credentials(recent.id).get()).toBeNull();
  expect(seen.filter(call => call.url.pathname === '/vela/v0/capabilities').every(call => !call.headers.has('Authorization'))).toBe(true);
});


test('a merged alias ends as removed even when its library views cannot be reset, with every other cleanup done', async () => {
  const { secrets, registry, old, recent, other } = fixture();
  registry.select(old.id);
  routeFetch({
    'GET /vela/v0/capabilities': ({ url }: Seen) => ({
      protocolVersion: 0,
      server: { id: url.host === 'other.example' ? 'unrelated' : 'shared', name: 'Same name' },
      features: {},
    }),
  });
  const vela = storeFor(secrets);
  const heard: string[] = [];
  vela.libraryViews.serverRemoved = () => { throw new Error('Library views could not be reset for this server'); };
  vela.seriesTracks.removeServer = id => { heard.push(`series ${id}`); };
  vela.libraryOrders.removeServer = id => { heard.push(`orders ${id}`); };
  (vela.servers as unknown as { session: Session }).session.onServerSessionChange(id => { heard.push(`changed ${id}`); });
  expect(await vela.servers.add('ether', recent.name, recent.origin)).toEqual({ id: old.id, error: '' });
  expect(registry.read()).toMatchObject({ selectedId: old.id, servers: [{ ...old, origin: recent.origin }, other] });
  expect(heard).toEqual(expect.arrayContaining([`series ${recent.id}`, `orders ${recent.id}`, `changed ${recent.id}`]));
  expect(heard.indexOf(`series ${recent.id}`)).toBeLessThan(heard.indexOf(`orders ${recent.id}`));
});
test('legacy duplicates move selection to the signed-in record and leave unproved addresses alone', async () => {
  const { secrets, registry, old, recent, other, credentials } = fixture();
  registry.select(recent.id);
  await credentials(old.id).set(tokens());
  routeFetch({
    'GET /vela/v0/capabilities': ({ url }: Seen) => url.host === 'other.example' ? new Response('', { status: 503 }) : ({
      protocolVersion: 0, server: { id: 'shared', name: 'Same name' }, features: {},
    }),
  });
  const vela = storeFor(secrets);
  await vela.servers.refresh();
  expect(registry.read()).toMatchObject({
    selectedId: old.id,
    servers: [{ ...old, origin: recent.origin }, other],
  });
  expect(await credentials(old.id).get()).toEqual(tokens());
});

test('a new working address keeps the sign-in of a previously identified offline address', async () => {
  const secrets = new MemoryStore();
  const registry = new ServerRegistry(secrets);
  const old = registry.add('ether', 'Ether', 'https://offline.example');
  registry.select(old.id);
  const credential = new ServerCredentials(secrets, device, () => 'key', old.id);
  await credential.set(tokens());
  let offline = false;
  routeFetch({
    'GET /vela/v0/capabilities': ({ url }: Seen) => offline && url.origin === old.origin ? new Response('', { status: 503 }) : ({
      protocolVersion: 0, server: { id: 'ether-identity', name: 'Ether' }, features: {},
    }),
  });
  const vela = storeFor(secrets);
  await vela.servers.refresh();
  expect(registry.read().etherIds).toEqual({ [old.id]: 'ether-identity' });
  offline = true;
  expect(await vela.servers.add('ether', 'Ether', 'https://working.example')).toEqual({ id: old.id, error: '' });
  expect(registry.read()).toMatchObject({
    selectedId: old.id,
    servers: [{ ...old, origin: 'https://working.example' }],
    etherIds: { [old.id]: 'ether-identity' },
  });
  expect(await credential.get()).toEqual(tokens());
});

test('migrates a selected compatibility record to a fresh Ether credential scope', async () => {
  const secrets = new MemoryStore();
  const registry = new ServerRegistry(secrets);
  const old = registry.add('jellyfin', 'Old', 'https://media.example:8096/jellyfin');
  registry.select(old.id);
  const credentials = new ServerCredentials(secrets, device, () => 'key', old.id);
  credentials.setLegacyTokens(tokens('legacy-jellyfin-token'));
  const roster = new ViewerRoster(secrets, old.id);
  const viewer = roster.add({ tokens: tokens('jellyfin-viewer-token') });
  roster.select(viewer);
  const seen = routeFetch({
    'GET /vela/v0/capabilities': {
      protocolVersion: 0, server: { id: 'shared', name: 'Ether' }, features: { passwordSignIn: { available: true } },
    },
  });
  const vela = storeFor(secrets);
  await vela.servers.migrateCompatibility();
  const { selectedId, servers, etherIds } = registry.read();
  expect(selectedId).not.toBe(old.id);
  expect(servers).toEqual([{ id: selectedId, kind: 'ether', origin: old.origin, basePath: '/', name: 'Ether' }]);
  expect(etherIds).toEqual({ [selectedId]: 'shared' });
  expect(credentials.legacyTokens()).toBeNull();
  expect(roster.session(viewer)).toBeNull();
  expect(await new ServerCredentials(secrets, device, () => 'key', selectedId).get()).toBeNull();
  const etherCalls = seen.filter(call => call.url.pathname.startsWith('/vela/'));
  expect(etherCalls.length).toBeGreaterThan(0);
  expect(etherCalls.every(call => !call.headers.has('Authorization') && !call.headers.has('X-Emby-Token'))).toBe(true);
});

test('merges a selected Emby compatibility record into the matching signed-in Ether server', async () => {
  const { secrets, registry, old, recent, other, credentials } = fixture();
  const compat = registry.add('emby', 'Compat', 'https://compat.example:8096');
  registry.select(compat.id);
  await credentials(old.id).set(tokens('ether-token'));
  await credentials(compat.id).set(tokens('emby-token'));
  routeFetch({
    'GET /vela/v0/capabilities': ({ url }: Seen) => ({
      protocolVersion: 0, server: { id: url.origin === compat.origin || url.origin === old.origin ? 'shared' : url.origin, name: 'Ether' },
      features: {},
    }),
  });
  await storeFor(secrets).servers.migrateCompatibility();
  expect(registry.read()).toMatchObject({ selectedId: old.id, servers: [old, recent, other] });
  expect(await credentials(old.id).get()).toEqual(tokens('ether-token'));
  expect(await credentials(compat.id).get()).toBeNull();
});

test('launch completes while the compatibility probe is pending and switches when Ether answers', async () => {
  const secrets = new MemoryStore();
  const registry = new ServerRegistry(secrets);
  const compat = registry.add('jellyfin', 'Jellyfin', 'https://compat.example');
  registry.select(compat.id);
  const pending = Promise.withResolvers<Response>();
  const seen = routeFetch({
    'GET /vela/v0/capabilities': () => pending.promise,
    'GET /System/Info/Public': { Id: 'jellyfin', Version: '10.10', ServerName: 'Jellyfin' },
  });
  const vela = storeFor(secrets);
  const switched = Promise.withResolvers<void>();
  const unsubscribe = vela.subscribe(() => {
    if (vela.getState().auth.serverKind === 'ether') switched.resolve();
  });
  try {
    await vela.start();
    expect(seen.some(call => call.url.pathname === '/vela/v0/capabilities')).toBe(true);
    expect(vela.getState().auth).toMatchObject({ phase: 'signed-out', serverId: compat.id, serverKind: 'jellyfin' });
    pending.resolve(Response.json({ protocolVersion: 0, server: { id: 'shared', name: 'Ether' }, features: {} }));
    await switched.promise;
    expect(vela.getState().auth).toMatchObject({ phase: 'signed-out', serverId: registry.read().selectedId, serverKind: 'ether' });
  } finally {
    pending.resolve(new Response('', { status: 404 }));
    unsubscribe();
  }
});

test('keeps saved compatibility records when their origin lacks supported Ether capabilities', async () => {
  const { secrets, registry } = fixture();
  const missing = registry.add('jellyfin', 'Jellyfin', 'https://missing.example');
  const unsupported = registry.add('emby', 'Emby', 'https://unsupported.example/emby');
  registry.select(unsupported.id);
  const before = registry.read();
  const seen = routeFetch({
    'GET /vela/v0/capabilities': ({ url }: Seen) => url.origin === unsupported.origin
      ? { protocolVersion: 1, server: { id: 'future', name: 'Ether' }, features: {} }
      : new Response('', { status: 404 }),
  });
  await storeFor(secrets).servers.migrateCompatibility();
  expect(seen.map(call => call.url.origin)).toEqual([missing.origin, unsupported.origin]);
  expect(registry.read()).toEqual(before);
});

const plexMachine = 'saved-plex-machine';
const plexTokens = plexServerTokens('saved-server-access', { id: 'plex-viewer', name: 'Viewer', policyRevision: 'plex' });
const etherTokens = tokens('new-ether-access', 'ether-viewer');
const etherCapabilities = { protocolVersion: 0, server: { id: 'shared', name: 'Ether' }, features: {}, plexAccountSignIn: true };
const plexIdentity = { MediaContainer: { machineIdentifier: plexMachine } };

async function savedPlex({ origin = 'https://plex.example', machine = plexMachine, roster = false } = {}) {
  const secrets = new MemoryStore();
  const registry = new ServerRegistry(secrets);
  const old = registry.add('plex', 'Plex', origin, machine || undefined);
  registry.select(old.id);
  const credentials = new ServerCredentials(secrets, device, () => 'key', old.id);
  const viewers = new ViewerRoster(secrets, old.id);
  const plexAccount = 'separate-home-account-token';
  const viewer = roster ? viewers.add({ tokens: plexTokens, plexAccount }) : undefined;
  if (viewer) viewers.select(viewer);
  else {
    credentials.setLegacyTokens(plexTokens);
    await credentials.setPlexAccount(plexAccount);
  }
  return { secrets, registry, old, credentials, viewers, viewer, plexAccount };
}

function plexRoutes(overrides: Parameters<typeof routeFetch>[0] = {}) {
  return routeFetch({
    'GET /vela/v0/capabilities': etherCapabilities,
    'GET /identity': plexIdentity,
    'GET /library/sections': { MediaContainer: { Directory: [] } },
    'GET /': { MediaContainer: { friendlyName: 'Plex' } },
    'GET /api/v2/home/users': [],
    'POST /vela/v0/auth/plex': etherTokens,
    'POST /vela/v0/auth/refresh': etherTokens,
    ...overrides,
  });
}

test('launch restores Plex while Ether discovery waits, then switches signed in using only the saved server access token', async () => {
  const { secrets, registry, old, viewers, viewer } = await savedPlex({ roster: true });
  const probe = Promise.withResolvers<Response>();
  const exchange = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  const seen = plexRoutes({
    'GET /vela/v0/capabilities': () => probe.promise.then(response => response.clone()),
    'POST /vela/v0/auth/plex': () => { requested.resolve(); return exchange.promise; },
  });
  const download: DownloadRecord = {
    serverId: old.id, viewerId: plexTokens.viewer.id, titleId: 'movie',
    title: { id: 'movie', kind: 'movie', name: 'Movie', summary: '', genres: [], artwork: [] },
    mimeType: 'video/mp4', container: 'mp4', bytesWritten: 10, byteLength: 10,
    status: 'completed', createdAt: '2026-01-01T00:00:00Z', mediaPath: `${old.id}/plex-viewer/movie/media.mp4`,
    audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [], sidecars: [],
  };
  const downloads: DownloadsPort = {
    baseDirectoryUrl: () => 'file:///downloads/', freeBytes: async () => null,
    readSnapshot: async () => ({ items: [download], outbox: [] }), writeSnapshot: jest.fn(async () => {}),
    startTransfer: async () => {}, pauseTransfer: async () => {}, resumeTransfer: async () => {},
    removeTitle: async () => {}, removeViewer: async () => {}, removeServer: jest.fn(async () => {}),
  };
  const vela = storeFor(secrets, { downloads });
  const switched = Promise.withResolvers<void>();
  const phases = new Set<string>();
  const unsubscribe = vela.subscribe(() => {
    const { auth } = vela.getState();
    phases.add(auth.phase);
    if (auth.serverKind === 'ether' && auth.phase === 'signed-in') switched.resolve();
  });
  try {
    await vela.start();
    expect(vela.getState().auth).toMatchObject({ serverId: old.id, serverKind: 'plex', phase: 'signed-in' });
    expect(vela.downloads.item('movie')).toEqual(download);
    vela.libraryViews.remember('movies', { sort: 'title', direction: 'desc' }, {});
    expect(Object.keys(vela.getState().libraryViews)).toHaveLength(1);
    expect(seen.some(call => call.url.pathname === '/library/sections' && call.headers.get('X-Plex-Token') === plexTokens.accessToken)).toBe(true);
    probe.resolve(Response.json(etherCapabilities));
    await requested.promise;
    expect(registry.read().selectedId).toBe(old.id);
    const exchangeCalls = seen.filter(call => call.url.pathname === '/vela/v0/auth/plex');
    expect(exchangeCalls).toHaveLength(1);
    expect(exchangeCalls[0]!.url.href).toBe(`${old.origin}/vela/v0/auth/plex`);
    expect(exchangeCalls[0]!.body).toEqual({ plexToken: plexTokens.accessToken, device: expect.any(Object), idempotencyKey: expect.any(String) });
    expect(exchangeCalls[0]!.headers.has('X-Plex-Token')).toBe(false);
    expect(seen.filter(call => call.url.pathname === '/identity').every(call => !call.headers.has('X-Plex-Token'))).toBe(true);
    expect(seen.filter(call => call.method !== 'GET')).toEqual(exchangeCalls);
    exchange.resolve(Response.json(etherTokens));
    await switched.promise;
    const { selectedId, servers } = registry.read();
    expect(servers).toEqual([{ id: selectedId, kind: 'ether', origin: old.origin, basePath: '/', name: 'Ether' }]);
    expect(selectedId).not.toBe(old.id);
    expect(vela.getState().auth.viewerId).toBe(etherTokens.viewer.id);
    expect(phases).toEqual(new Set(['starting', 'signed-in']));
    expect(viewers.session(viewer!)).toBeNull();
    expect(vela.getState().libraryViews).toEqual({});
    expect(vela.getState().downloads.allItems).toEqual([download]);
    expect(vela.getState().downloads.items).toEqual([]);
    expect(downloads.removeServer).not.toHaveBeenCalled();
    expect(downloads.writeSnapshot).not.toHaveBeenCalled();
    expect(seen.filter(call => call.method !== 'GET' && call.url.origin !== old.origin)).toEqual([]);
    expect(seen.some(call => call.url.pathname.endsWith('/revoke'))).toBe(false);
  } finally {
    probe.resolve(new Response('', { status: 404 }));
    exchange.resolve(new Response('', { status: 401 }));
    unsubscribe();
  }
});

test('a Plex record without a saved machine can upgrade when its origin identifies itself', async () => {
  const { secrets, registry, old, credentials } = await savedPlex({ machine: '' });
  plexRoutes();
  await storeFor(secrets).servers.migrateCompatibility();
  expect(registry.read().servers).toEqual([{ id: registry.read().selectedId, kind: 'ether', origin: old.origin, basePath: '/', name: 'Ether' }]);
  expect(credentials.savedPlexSession()).toBeNull();
  expect(await credentials.plexAccount()).toBeNull();
});

test.each([
  ['a different machine', { 'GET /identity': { MediaContainer: { machineIdentifier: 'other-machine' } } }],
  ['an unreadable identity', { 'GET /identity': {} }],
  ['no Plex account sign-in', { 'GET /vela/v0/capabilities': { ...etherCapabilities, plexAccountSignIn: undefined } }],
])('keeps Plex without sending a token when the origin shows %s', async (_reason, overrides) => {
  const { secrets, registry, credentials, plexAccount } = await savedPlex();
  const before = registry.read();
  const seen = plexRoutes(overrides);
  await storeFor(secrets).servers.migrateCompatibility();
  expect(seen.every(call => call.method === 'GET' && !call.headers.has('X-Plex-Token'))).toBe(true);
  expect(registry.read()).toEqual(before);
  expect(credentials.savedPlexSession()).toEqual({ tokens: plexTokens, plexAccount });
});

test.each([
  ['a server-token refusal', () => new Response(null, { status: 401 })],
  ['a profile challenge', () => Response.json({ selectionToken: 'challenge', expiresAt: etherTokens.expiresAt, profiles: [
    { id: 'ether-viewer', name: plexTokens.viewer.name, protected: false }, { id: 'another-viewer', name: 'Other', protected: false },
  ] })],
])('keeps Plex after %s with no follow-up request', async (_reason, reply) => {
  const { secrets, registry, credentials, plexAccount } = await savedPlex();
  const before = registry.read();
  const seen = plexRoutes({ 'POST /vela/v0/auth/plex': reply });
  await storeFor(secrets).servers.migrateCompatibility();
  expect(seen.filter(call => call.method === 'POST').map(call => call.url.pathname)).toEqual(['/vela/v0/auth/plex']);
  expect(registry.read()).toEqual(before);
  expect(credentials.savedPlexSession()).toEqual({ tokens: plexTokens, plexAccount });
});

test('shows the Ether offer after a refused Plex upgrade without delaying server status', async () => {
  const { old, secrets } = await savedPlex();
  const probe = Promise.withResolvers<Response>();
  const seen = plexRoutes({
    'GET /vela/v0/capabilities': () => probe.promise,
    'POST /vela/v0/auth/plex': () => new Response(null, { status: 401 }),
  });
  const vela = storeFor(secrets);
  const migration = vela.servers.migrateCompatibility();
  try {
    await vela.auth.start();
    await vela.servers.refresh();
    expect(vela.getState().servers.list).toMatchObject([{ id: old.id, kind: 'plex', status: 'ready', etherOrigin: '' }]);
    probe.resolve(Response.json(etherCapabilities));
    await migration;
    const offered = [{ id: old.id, kind: 'plex', status: 'ready', selected: true, etherOrigin: old.origin }];
    expect(vela.getState().servers.list).toMatchObject(offered);
    await vela.servers.refresh();
    expect(vela.getState().servers.list).toMatchObject(offered);
    expect(seen.filter(call => call.url.pathname === '/vela/v0/capabilities')).toHaveLength(1);
    expect(seen.filter(call => call.url.pathname === '/vela/v0/auth/plex')).toHaveLength(1);
  } finally {
    probe.resolve(new Response(null, { status: 404 }));
    await migration;
  }
});

test('keeps Plex when the Ether exchange body stops responding', async () => {
  const { secrets, registry, credentials } = await savedPlex();
  const before = registry.read();
  const reading = Promise.withResolvers<void>();
  const cancel = jest.fn();
  jest.useFakeTimers();
  try {
    plexRoutes({ 'POST /vela/v0/auth/plex': () => new Response(new ReadableStream({ pull: () => { reading.resolve(); }, cancel })) });
    const migration = storeFor(secrets).servers.migrateCompatibility();
    await reading.promise;
    jest.advanceTimersByTime(15_000);
    await migration;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(registry.read()).toEqual(before);
    expect(credentials.legacyTokens()).toEqual(plexTokens);
  } finally {
    jest.useRealTimers();
  }
});

test.each(['remove', 'sign out', 'sign in again', 'change address', 'start and stop playback'] as const)(
  'leaves the saved state alone if the viewer chooses to %s during the exchange', async action => {
    const { old, registry, secrets, credentials } = await savedPlex();
    const pending = Promise.withResolvers<Response>();
    const requested = Promise.withResolvers<void>();
    plexRoutes({ 'POST /vela/v0/auth/plex': () => { requested.resolve(); return pending.promise; } });
    const vela = storeFor(secrets);
    const migration = vela.servers.migrateCompatibility();
    await requested.promise;
    switch (action) {
      case 'remove': expect(await vela.servers.remove(old.id)).toEqual({ id: old.id, error: '' }); break;
      case 'sign out': expect(await vela.servers.signOut(old.id)).toEqual({ id: old.id, error: '' }); break;
      case 'sign in again': credentials.setLegacyTokens({ ...plexTokens, accessToken: 'renewed-plex-access' }); break;
      case 'change address': registry.relocate(old.id, old.name, 'https://moved.example'); break;
      case 'start and stop playback': {
        const play = vela.playback.start({ kind: 'title', id: 'movie' });
        expect(vela.getState().playback.phase).toBe('starting');
        await vela.playback.stop();
        await play;
        break;
      }
    }
    const before = registry.read();
    const session = credentials.savedPlexSession();
    pending.resolve(Response.json(etherTokens));
    await migration;
    expect(registry.read()).toEqual(before);
    expect(credentials.savedPlexSession()).toEqual(session);
  },
);

test('defers the upgrade while sign-out is still waiting to clear the saved Plex session', async () => {
  const { old, registry, secrets, credentials } = await savedPlex();
  const before = registry.read();
  const pending = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  const ending = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  plexRoutes({ 'POST /vela/v0/auth/plex': () => { requested.resolve(); return pending.promise; } });
  const vela = storeFor(secrets);
  const { session } = vela.servers as unknown as { session: Session };
  session.beforeEndSession = () => { ending.resolve(); return finish.promise; };
  const migration = vela.servers.migrateCompatibility();
  await requested.promise;
  const signOut = vela.servers.signOut(old.id);
  try {
    await ending.promise;
    pending.resolve(Response.json(etherTokens));
    await migration;
    expect(registry.read()).toEqual(before);
    expect(credentials.legacyTokens()).toEqual(plexTokens);
  } finally {
    finish.resolve();
    await signOut;
  }
  expect(credentials.legacyTokens()).toBeNull();
});

test('merges the selected Plex record into the signed-in Ether entry and keeps its session', async () => {
  const { old, registry, secrets, credentials } = await savedPlex();
  const ether = registry.add('ether', 'Saved Ether', 'https://saved-ether.example');
  const existing = tokens('existing-ether-access', etherTokens.viewer.id);
  const etherCredentials = new ServerCredentials(secrets, device, () => 'key', ether.id);
  etherCredentials.setLegacyTokens(existing);
  plexRoutes({ 'POST /vela/v0/auth/refresh': existing });
  await storeFor(secrets).servers.migrateCompatibility();
  expect(registry.read()).toMatchObject({ selectedId: ether.id, servers: [ether], etherIds: { [ether.id]: 'shared' } });
  expect(etherCredentials.legacyTokens()).toEqual(existing);
  expect(credentials.savedPlexSession()).toBeNull();
  expect(registry.read().servers.some(record => record.id === old.id)).toBe(false);
});

test('keeps Plex when the existing Ether entry is signed in as someone else', async () => {
  const { registry, secrets, credentials } = await savedPlex();
  const ether = registry.add('ether', 'Saved Ether', 'https://saved-ether.example');
  const existing = tokens('existing-ether-access', 'another-viewer');
  const etherCredentials = new ServerCredentials(secrets, device, () => 'key', ether.id);
  etherCredentials.setLegacyTokens(existing);
  registry.rememberEtherIdentity(ether, etherCapabilities.server.id);
  const before = registry.read();
  plexRoutes();
  await storeFor(secrets).servers.migrateCompatibility();
  expect(registry.read()).toEqual(before);
  expect(etherCredentials.legacyTokens()).toEqual(existing);
  expect(credentials.legacyTokens()).toEqual(plexTokens);
});

test('keeps the Plex record and removes the staged grant if the registry fails to save', async () => {
  const { registry, secrets, credentials } = await savedPlex();
  const before = registry.read();
  const save = secrets.set.bind(secrets);
  secrets.set = (key, value) => {
    if (key === 'vela.servers') throw new Error('Could not save the registry');
    save(key, value);
  };
  plexRoutes();
  await storeFor(secrets).servers.migrateCompatibility();
  expect(registry.read()).toEqual(before);
  expect(credentials.legacyTokens()).toEqual(plexTokens);
  expect([...secrets.values.values()].some(value => value.includes(etherTokens.accessToken))).toBe(false);
});

test('does not probe or exchange a plain-HTTP Plex entry from a secure page', async () => {
  const { secrets, registry, credentials } = await savedPlex({ origin: 'http://plex.example' });
  const before = registry.read();
  const seen = plexRoutes();
  await storeFor(secrets, { page: { origin: 'https://vela.example' } }).servers.migrateCompatibility();
  expect(seen).toEqual([]);
  expect(registry.read()).toEqual(before);
  expect(credentials.legacyTokens()).toEqual(plexTokens);
});
