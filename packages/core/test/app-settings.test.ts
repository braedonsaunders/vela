import { afterEach, expect, test } from 'bun:test';
import { EtherAdapter } from '../src/adapter/ether';
import { appSettingsChanges, appSettingsFrom, appSettingsParts, appSettingsScope, AppSettingsSync, mergeAppSettings, remainingAppSettings, serverAppSettings, type AppSettings, type AppSettingsPatch, type AppSettingsSyncHost, type AppSettingsSyncState, type ServerAppSettings } from '../src/app-settings';
import { storedPlayerSettings } from '../src/store/player-settings';
import { FakeCredentials, restoreFetch, routeFetch, tokens } from './helpers';

afterEach(restoreFetch);

const defaults = (): AppSettings => appSettingsFrom(appSettingsParts({}));

type Remote = { settings: AppSettings; stored: boolean };

/** One server, shared by the devices a test makes. */
function server(initial: Remote | null) {
  let remote = initial ? structuredClone(initial) : null;
  let reachable = true;
  const saves: AppSettingsPatch[] = [];
  const reply = (): ServerAppSettings | null => remote ? { settings: structuredClone(remote.settings), stored: remote.stored } : null;
  return {
    get remote() { return remote; },
    saves,
    reachable: (on: boolean) => { reachable = on; },
    fetch: async () => {
      if (!reachable) throw new Error('offline');
      return reply();
    },
    // As Ether's appprefs.Patch: the change is laid over what the server has.
    save: async (change: AppSettingsPatch) => {
      if (!reachable) throw new Error('offline');
      if (!remote) return null;
      saves.push(structuredClone(change));
      const next = mergeAppSettings(remote.settings, change);
      remote = { stored: true, settings: next };
      return reply();
    },
  };
}

/** A device signed in to `srv`, with timers the test fires by hand. */
function device(srv: ReturnType<typeof server>, start: AppSettings, state: AppSettingsSyncState = { uploaded: false }) {
  let local = structuredClone(start);
  let saved = state;
  let signedIn = true;
  let next = 0;
  const timers = new Map<number, { run: () => void; ms: number }>();
  const host: AppSettingsSyncHost = {
    fetch: () => srv.fetch(),
    save: async change => {
      if (!signedIn) throw new Error('Another viewer is signed in.');
      return srv.save(change);
    },
    local: () => structuredClone(local),
    apply: settings => { local = structuredClone(settings); },
    readState: () => saved,
    writeState: value => { saved = value; },
    setTimer: (run, ms) => { next += 1; timers.set(next, { run, ms }); return next; },
    clearTimer: id => { timers.delete(id as number); },
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return {
    host,
    get local() { return local; },
    set local(value: AppSettings) { local = value; },
    get state() { return saved; },
    timers,
    switchViewer: () => { signedIn = false; },
    settle,
    /** Fires the timer that is due first. */
    async fire() {
      const [id, timer] = [...timers].sort((a, b) => a[1].ms - b[1].ms)[0] ?? [];
      if (id === undefined) return;
      timers.delete(id);
      timer!.run();
      await settle();
    },
  };
}

test('the device and server documents map both ways', () => {
  const player = storedPlayerSettings({ autoplayNext: false, stillWatchingAfter: 5, skipIntro: 'automatic', skipCredits: 'off', episodeSpoilers: { hideEpisodeNames: true } });
  const doc = appSettingsFrom(player);
  expect(doc).toEqual({ autoplayNext: false, stillWatching: 5, skipIntro: 'automatic', skipCredits: 'off', skipRecap: 'button', hideSpoilers: { stills: false, summaries: false, names: true } });
  expect(appSettingsFrom(appSettingsParts(JSON.parse(JSON.stringify(doc))))).toEqual(doc);
});

test('streaming quality stays on this device, whatever a server sends', () => {
  const player = storedPlayerSettings({ streaming: { wifi: '1080p', mobile: '480p' } });
  expect(Object.keys(appSettingsFrom(player)).filter(key => /streaming/i.test(key))).toEqual([]);
  const reply = serverAppSettings({ settings: { ...defaults(), skipIntro: 'off', streamingQualityWifi: '720p', streamingQualityMobile: '720p' }, stored: true });
  expect(reply?.settings).toEqual({ ...defaults(), skipIntro: 'off' });
  // As the app applies a server copy: over the device's own settings.
  expect({ ...player, ...appSettingsParts(reply!.settings) }.streaming).toEqual({ wifi: '1080p', mobile: '480p' });
});

test('a server reply is read defensively', () => {
  expect(serverAppSettings(null)).toBeNull();
  expect(serverAppSettings({ stored: true })).toBeNull();
  const reply = serverAppSettings({ settings: { skipIntro: 'sometimes', stillWatching: 4, skipRecap: 'off' }, stored: true });
  expect(reply?.stored).toBe(true);
  expect(reply?.settings).toMatchObject({ skipIntro: 'button', stillWatching: 3, skipRecap: 'off' });
});

test('the server copy wins over the device', async () => {
  const srv = server({ settings: { ...defaults(), skipIntro: 'automatic', stillWatching: 5 }, stored: true });
  const d = device(srv, { ...defaults(), autoplayNext: false });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  expect(sync.mode).toBe('server');
  expect(d.local).toEqual(srv.remote!.settings);
  expect(srv.saves).toHaveLength(0);
  expect(d.state).toEqual({ uploaded: true });
});

test('the first sign-in uploads the device choices once', async () => {
  const mine = { ...defaults(), skipCredits: 'off' as const, hideSpoilers: { ...defaults().hideSpoilers, names: true } };
  const srv = server({ settings: defaults(), stored: false });
  const d = device(srv, mine);
  await new AppSettingsSync(d.host).start();
  expect(srv.saves).toEqual([mine]);
  expect(d.local).toEqual(mine);
  expect(d.state).toEqual({ uploaded: true });

  // The owner clears the server's copy later: this device has uploaded once already, so it takes
  // the server's defaults rather than sending its own again.
  const cleared = server({ settings: defaults(), stored: false });
  const again = device(cleared, mine, d.state);
  await new AppSettingsSync(again.host).start();
  expect(cleared.saves).toHaveLength(0);
  expect(again.local).toEqual(defaults());
});

test('a server without app settings leaves the choices on this device', async () => {
  const mine = { ...defaults(), autoplayNext: false };
  const d = device(server(null), mine);
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  expect(sync.mode).toBe('device');
  d.local = { ...mine, skipRecap: 'off' };
  sync.changed();
  expect(d.timers.size).toBe(0);
  expect(d.state).toEqual({ uploaded: false });
});

test('a change is saved after a pause, once, and only the fields it changed', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  d.local = { ...d.local, skipIntro: 'automatic' };
  sync.changed();
  d.local = { ...d.local, skipIntro: 'off', hideSpoilers: { ...d.local.hideSpoilers, stills: true } };
  sync.changed();
  expect(d.state.pending).toEqual({ skipIntro: 'off', hideSpoilers: { stills: true } });
  expect(d.timers.size).toBe(1);
  await d.fire();
  expect(srv.saves).toEqual([{ skipIntro: 'off', hideSpoilers: { stills: true } }]);
  expect(d.state).toEqual({ uploaded: true });
  // Nothing changed: nothing to send.
  sync.changed();
  expect(d.timers.size).toBe(0);
});

test('a device open since yesterday keeps the change another device made since', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const tv = device(srv, defaults(), { uploaded: true });
  const tvSync = new AppSettingsSync(tv.host);
  await tvSync.start();
  // The phone turns autoplay off.
  const phone = device(srv, defaults(), { uploaded: true });
  const phoneSync = new AppSettingsSync(phone.host);
  await phoneSync.start();
  phone.local = { ...phone.local, autoplayNext: false };
  phoneSync.changed();
  await phone.fire();
  // Then Skip intro changes on the TV, which still shows autoplay on.
  tv.local = { ...tv.local, skipIntro: 'automatic' };
  tvSync.changed();
  await tv.fire();
  expect(srv.saves.at(-1)).toEqual({ skipIntro: 'automatic' });
  expect(srv.remote!.settings.autoplayNext).toBe(false);
  expect(srv.remote!.settings.skipIntro).toBe('automatic');
  // The TV takes the phone's change from the server's answer.
  expect(tv.local.autoplayNext).toBe(false);
});

test('a change made offline is sent at the next start, over what the server has now', async () => {
  const srv = server({ settings: defaults(), stored: true });
  srv.reachable(false);
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  expect(sync.mode).toBe('offline');
  d.local = { ...d.local, autoplayNext: false };
  sync.changed();
  await d.settle();
  sync.stop();
  // Measured against what this device showed: the change alone is kept.
  expect(d.state.pending).toEqual({ autoplayNext: false });

  // Meanwhile another device changed Skip intro.
  srv.reachable(true);
  await srv.save({ skipIntro: 'off' });
  const later = device(srv, d.local, d.state);
  await new AppSettingsSync(later.host).start();
  expect(srv.saves.at(-1)).toEqual({ autoplayNext: false });
  expect(srv.remote!.settings).toEqual({ ...defaults(), skipIntro: 'off', autoplayNext: false });
  expect(later.local).toEqual(srv.remote!.settings);
  expect(later.state).toEqual({ uploaded: true });
});

test('after a failed start it asks again, and soon after the viewer changes something', async () => {
  const srv = server({ settings: { ...defaults(), skipRecap: 'off' }, stored: true });
  srv.reachable(false);
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  expect(sync.mode).toBe('offline');
  expect(d.timers.size).toBe(1);
  // Still unreachable at the first retry: it waits again.
  await d.fire();
  expect(sync.mode).toBe('offline');
  expect(d.timers.size).toBe(1);
  // Back a minute later: the next retry finds it.
  srv.reachable(true);
  await d.fire();
  expect(sync.mode).toBe('server');
  expect(d.local.skipRecap).toBe('off');

  // A change while offline asks again after the usual pause, not at the next long wait.
  const srv2 = server({ settings: defaults(), stored: true });
  srv2.reachable(false);
  const d2 = device(srv2, defaults(), { uploaded: true });
  const sync2 = new AppSettingsSync(d2.host);
  await sync2.start();
  srv2.reachable(true);
  d2.local = { ...d2.local, stillWatching: 5 };
  sync2.changed();
  await d2.fire();
  expect(sync2.mode).toBe('server');
  expect(srv2.saves).toEqual([{ stillWatching: 5 }]);
  expect(d2.timers.size).toBe(0);
});

test('several changes while the server cannot be reached ask it once, after the last one', async () => {
  const srv = server({ settings: defaults(), stored: true });
  srv.reachable(false);
  const d = device(srv, defaults(), { uploaded: true });
  let asked = 0;
  let answer: (() => void) | undefined;
  const fetch = d.host.fetch;
  d.host.fetch = async () => {
    asked += 1;
    if (asked > 1) await new Promise<void>(resolve => { answer = resolve; });
    return fetch();
  };
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  expect(asked).toBe(1);
  const pick = (skipIntro: AppSettings['skipIntro']) => {
    d.local = { ...d.local, skipIntro };
    sync.changed();
  };
  for (const mode of ['automatic', 'off', 'automatic'] as const) pick(mode);
  await d.settle();
  expect(asked).toBe(1);
  await d.fire();
  expect(asked).toBe(2);
  // Another change while that request is still out join it instead of sending another.
  pick('off');
  await d.fire();
  expect(asked).toBe(2);
  srv.reachable(true);
  answer!();
  await d.settle();
  expect(sync.mode).toBe('server');
  expect(srv.saves).toEqual([{ skipIntro: 'off' }]);
  expect(d.timers.size).toBe(0);
});

test('a failed save stays pending and is tried again', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  srv.reachable(false);
  d.local = { ...d.local, stillWatching: 0 };
  sync.changed();
  await d.fire();
  expect(d.state.pending).toEqual({ stillWatching: 0 });
  expect(d.timers.size).toBe(1);
  srv.reachable(true);
  await d.fire();
  expect(srv.saves).toEqual([{ stillWatching: 0 }]);
  expect(d.state).toEqual({ uploaded: true });
});

test('stopping sends a waiting change for the same viewer and applies nothing after', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  d.local = { ...d.local, skipCredits: 'automatic' };
  sync.changed();
  sync.stop();
  await d.settle();
  expect(srv.saves).toEqual([{ skipCredits: 'automatic' }]);
  expect(d.state).toEqual({ uploaded: true });
});

test('a change made just before a profile switch stays with the viewer who made it', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  d.local = { ...d.local, hideSpoilers: { ...d.local.hideSpoilers, names: true } };
  sync.changed();
  // Within the second, the device switches to another profile, whose choices it loads.
  d.switchViewer();
  d.local = { ...defaults(), autoplayNext: false };
  sync.stop();
  await d.settle();
  expect(srv.saves).toHaveLength(0);
  expect(d.state.pending).toEqual({ hideSpoilers: { names: true } });

  // Back on the first profile, its change goes up, and only it.
  const back = device(srv, defaults(), d.state);
  await new AppSettingsSync(back.host).start();
  expect(srv.saves).toEqual([{ hideSpoilers: { names: true } }]);
  expect(srv.remote!.settings).toEqual({ ...defaults(), hideSpoilers: { ...defaults().hideSpoilers, names: true } });
});

test('changes, merges and what is left are measured field by field', () => {
  const a = defaults();
  const b = { ...a, autoplayNext: !a.autoplayNext, hideSpoilers: { ...a.hideSpoilers, names: !a.hideSpoilers.names } };
  expect(appSettingsChanges(a, b)).toEqual({ autoplayNext: b.autoplayNext, hideSpoilers: { names: b.hideSpoilers.names } });
  expect(appSettingsChanges(a, a)).toEqual({});
  expect(mergeAppSettings(a, appSettingsChanges(a, b))).toEqual(b);
  const sent: AppSettingsPatch = { autoplayNext: false, hideSpoilers: { stills: true } };
  expect(remainingAppSettings({ autoplayNext: false, hideSpoilers: { stills: false, names: true } }, sent)).toEqual({ hideSpoilers: { stills: false, names: true } });
});

test('someone offline is the same viewer, someone signed out is not', () => {
  const viewer = { serverId: 'home', viewerId: 'anna' };
  const signedIn = appSettingsScope({ phase: 'signed-in', ...viewer });
  expect(signedIn).not.toBe('');
  expect(appSettingsScope({ phase: 'offline', ...viewer })).toBe(signedIn);
  expect(appSettingsScope({ phase: 'signed-in', ...viewer, viewerId: 'ben' })).not.toBe(signedIn);
  for (const phase of ['starting', 'redeeming', 'signed-out']) expect(appSettingsScope({ phase, ...viewer })).toBe('');
  expect(appSettingsScope({ phase: 'offline', serverId: 'home', viewerId: '' })).toBe('');
});

test('Skip intro changed after an offline start is sent on reconnect, not replaced', async () => {
  const srv = server({ settings: { ...defaults(), skipIntro: 'off', autoplayNext: false }, stored: true });
  srv.reachable(false);
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  d.local = { ...d.local, skipIntro: 'automatic' };
  sync.changed();
  srv.reachable(true);
  sync.resume();
  await d.settle();
  expect(srv.saves).toEqual([{ skipIntro: 'automatic' }]);
  expect(srv.remote!.settings).toEqual({ ...defaults(), skipIntro: 'automatic', autoplayNext: false });
  expect(d.local).toEqual(srv.remote!.settings);
  expect(d.state).toEqual({ uploaded: true });
  expect(d.timers.size).toBe(0);
});

test('back in the foreground it takes what changed elsewhere, its own waiting change first', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  await srv.save({ autoplayNext: false });
  sync.resume();
  await d.settle();
  expect(d.local.autoplayNext).toBe(false);

  await srv.save({ skipRecap: 'off' });
  d.local = { ...d.local, skipIntro: 'automatic' };
  sync.changed();
  let asked = 0;
  const { fetch } = d.host;
  d.host.fetch = () => { asked += 1; return fetch(); };
  sync.resume();
  await d.settle();
  expect(asked).toBe(0);
  expect(srv.saves.at(-1)).toEqual({ skipIntro: 'automatic' });
  expect(d.local).toEqual({ ...defaults(), autoplayNext: false, skipRecap: 'off', skipIntro: 'automatic' });
  expect(d.timers.size).toBe(0);
  sync.stop();
  sync.resume();
  await d.settle();
  expect(asked).toBe(0);
});

test('a read that was out while a change was saved does not bring the old value back', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  let answer!: () => void;
  const { fetch } = d.host;
  d.host.fetch = async () => {
    const old = await fetch();
    await new Promise<void>(resolve => { answer = resolve; });
    return old;
  };
  sync.resume();
  await d.settle();
  d.local = { ...d.local, skipIntro: 'off' };
  sync.changed();
  await d.fire();
  answer();
  await d.settle();
  expect(d.local.skipIntro).toBe('off');
  expect(srv.saves).toEqual([{ skipIntro: 'off' }]);
});

test('a first upload says so, and the device follows an answer that differs', async () => {
  const srv = server({ settings: defaults(), stored: false });
  const d = device(srv, { ...defaults(), skipCredits: 'off' });
  const owners = { ...defaults(), stillWatching: 5 as const, hideSpoilers: { stills: true, summaries: true, names: true } };
  const uploads: [AppSettingsPatch, boolean][] = [];
  // The owner saves something between this device's read and its upload.
  d.host.save = async (change, firstUpload) => {
    uploads.push([change, firstUpload]);
    return { settings: owners, stored: true };
  };
  await new AppSettingsSync(d.host).start();
  expect(uploads).toEqual([[{ ...defaults(), skipCredits: 'off' }, true]]);
  expect(d.local).toEqual(owners);
  expect(d.state).toEqual({ uploaded: true });
  expect(d.timers.size).toBe(0);
});

test('a first upload that failed never overwrites what was saved meanwhile', async () => {
  const srv = server({ settings: defaults(), stored: false });
  const d = device(srv, { ...defaults(), skipCredits: 'off' });
  const { save } = d.host;
  d.host.save = async () => { throw new Error('offline'); };
  await new AppSettingsSync(d.host).start();
  d.host.save = save;
  await srv.save({ stillWatching: 5 });
  await d.fire();
  expect(srv.saves).toEqual([{ stillWatching: 5 }]);
  expect(d.local).toEqual({ ...defaults(), stillWatching: 5 });
});

test('a save whose answer got lost is not sent again', async () => {
  const srv = server({ settings: defaults(), stored: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  const { save } = d.host;
  d.host.save = async (change, firstUpload) => { await save(change, firstUpload); throw new Error('no answer'); };
  d.local = { ...d.local, skipIntro: 'off' };
  sync.changed();
  await d.fire();
  expect(d.state.pending).toEqual({ skipIntro: 'off' });
  d.host.save = save;
  // Another device changes something else before the retry.
  await srv.save({ autoplayNext: false });
  await d.fire();
  expect(srv.saves).toEqual([{ skipIntro: 'off' }, { autoplayNext: false }]);
  expect(d.local).toEqual({ ...defaults(), skipIntro: 'off', autoplayNext: false });
  expect(d.state).toEqual({ uploaded: true });
  expect(d.timers.size).toBe(0);
});

const appSettingsRoutes = {
  'GET /vela/v0/capabilities': { features: { appSettings: { available: true } } },
  'GET /vela/v0/app-settings': { settings: {}, stored: false },
  'PUT /vela/v0/app-settings': { settings: {}, stored: true },
};

test('a profile switch while a save waits: the change does not go out with the other login', async () => {
  const seen = routeFetch(appSettingsRoutes);
  const credentials = new FakeCredentials(tokens('annas-login', 'anna'));
  const ether = new EtherAdapter('https://ether.example', credentials, 'app-settings-test');
  await ether.saveAppSettings('anna', { skipIntro: 'off' }, true);
  expect(seen.at(-1)?.headers.get('Authorization')).toBe('Bearer annas-login');
  expect(seen.at(-1)?.body).toMatchObject({ settings: { skipIntro: 'off' }, firstUpload: true });
  await ether.saveAppSettings('anna', { skipIntro: 'off' });
  expect(seen.at(-1)?.body).not.toHaveProperty('firstUpload');

  // The next viewer's login is in place; the app still shows Anna.
  credentials.current = tokens('bens-login', 'ben');
  const before = seen.length;
  await expect(ether.saveAppSettings('anna', { skipIntro: 'automatic' })).rejects.toThrow('Another viewer');
  await expect(ether.appSettings('anna')).rejects.toThrow('Another viewer');
  expect(seen).toHaveLength(before);
});

test('an answer that arrives after a profile switch is not used', async () => {
  const credentials = new FakeCredentials(tokens('annas-login', 'anna'));
  routeFetch({ ...appSettingsRoutes, 'GET /vela/v0/app-settings': () => {
    credentials.current = tokens('bens-login', 'ben');
    return { settings: {}, stored: true };
  } });
  const ether = new EtherAdapter('https://ether.example', credentials, 'app-settings-test');
  await expect(ether.appSettings('anna')).rejects.toThrow('Another viewer');
});

test('an expired login is refreshed, unless the refresh finds another viewer', async () => {
  const credentials = new FakeCredentials(tokens('old', 'anna'));
  let next = tokens('new', 'anna');
  const seen = routeFetch({ ...appSettingsRoutes,
    'PUT /vela/v0/app-settings': ({ headers }: { headers: Headers }) => headers.get('Authorization') === 'Bearer old'
      ? Response.json({ error: { class: 'auth', code: 'unauthorized', message: 'Expired', retry: { allowed: false } } }, { status: 401 })
      : { settings: {}, stored: true },
    'POST /vela/v0/auth/refresh': () => next,
  });
  const ether = new EtherAdapter('https://ether.example', credentials, 'app-settings-test');
  await ether.saveAppSettings('anna', { skipIntro: 'off' });
  expect(seen.at(-1)?.headers.get('Authorization')).toBe('Bearer new');

  credentials.current = tokens('old', 'anna');
  next = tokens('bens-login', 'ben');
  await expect(ether.saveAppSettings('anna', { skipIntro: 'off' })).rejects.toThrow('Another viewer');
  expect(seen.filter(request => request.method === 'PUT' && request.headers.get('Authorization') === 'Bearer bens-login')).toHaveLength(0);
});
