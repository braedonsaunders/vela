import { expect, test } from 'bun:test';
import { appSettingsChanges, appSettingsFrom, appSettingsParts, AppSettingsSync, mergeAppSettings, remainingAppSettings, serverAppSettings, type AppSettings, type AppSettingsPatch, type AppSettingsSyncHost, type AppSettingsSyncState, type ServerAppSettings } from '../src/app-settings';
import { DEFAULT_SIDE_CLIP } from '../src/side-clip';
import { storedPlayerSettings } from '../src/store/player-settings';

const defaults = (): AppSettings => {
  const { player, clip } = appSettingsParts({});
  return appSettingsFrom(player, { ...clip, link: '' });
};

type Remote = { settings: AppSettings; stored: boolean; kid?: boolean };

/** One server, shared by the devices a test makes. */
function server(initial: Remote | null) {
  let remote = initial ? structuredClone(initial) : null;
  let reachable = true;
  const saves: AppSettingsPatch[] = [];
  const reply = (): ServerAppSettings | null => remote ? { settings: structuredClone(remote.settings), stored: remote.stored, kid: remote.kid === true } : null;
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
      if (remote.kid) next.brainRot.show = 'off';
      remote = { ...remote, stored: true, settings: next };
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
  const player = storedPlayerSettings({ streaming: { wifi: '1080p', mobile: '360p' }, autoplayNext: false, stillWatchingAfter: 5, skipIntro: 'automatic', skipCredits: 'off', episodeSpoilers: { hideEpisodeNames: true } });
  const clip = { ...DEFAULT_SIDE_CLIP, mode: 'split' as const, side: 'top' as const, link: 'https://youtu.be/i0M4ARe9v0Y' };
  const doc = appSettingsFrom(player, clip);
  expect(doc).toMatchObject({ streamingQualityWifi: '1080p', streamingQualityMobile: '360p', autoplayNext: false, stillWatching: 5, skipIntro: 'automatic', skipCredits: 'off', skipRecap: 'button' });
  expect(doc.hideSpoilers).toEqual({ stills: false, summaries: false, names: true });
  expect(doc.brainRot).toEqual({ show: 'split', corner: 'bottom-right', side: 'top', size: 'medium', quality: 'auto', delay: 0, url: 'https://youtu.be/i0M4ARe9v0Y' });
  const back = appSettingsParts(JSON.parse(JSON.stringify(doc)));
  expect(appSettingsFrom(back.player, back.clip)).toEqual(doc);
});

test('a server reply is read defensively', () => {
  expect(serverAppSettings(null)).toBeNull();
  expect(serverAppSettings({ stored: true })).toBeNull();
  const reply = serverAppSettings({ settings: { skipIntro: 'sometimes', stillWatching: 4, streamingQualityWifi: '720p', brainRot: { show: 'pip' } }, stored: true, kid: 'yes' });
  expect(reply?.stored).toBe(true);
  expect(reply?.kid).toBe(false);
  expect(reply?.settings).toMatchObject({ skipIntro: 'button', stillWatching: 3, streamingQualityWifi: '720p' });
  expect(reply?.settings.brainRot.show).toBe('off');
});

test('the server copy wins over the device', async () => {
  const srv = server({ settings: { ...defaults(), skipIntro: 'automatic', streamingQualityMobile: '480p' }, stored: true });
  const d = device(srv, { ...defaults(), autoplayNext: false });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  expect(sync.mode).toBe('server');
  expect(d.local).toEqual(srv.remote!.settings);
  expect(srv.saves).toHaveLength(0);
  expect(d.state).toEqual({ uploaded: true });
});

test('the first sign-in uploads the device choices once', async () => {
  const mine = { ...defaults(), skipCredits: 'off' as const, brainRot: { ...defaults().brainRot, show: 'corner' as const } };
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
  d.local = { ...d.local, brainRot: { ...d.local.brainRot, url: 'https://youtu.be/i0M4' } };
  sync.changed();
  d.local = { ...d.local, brainRot: { ...d.local.brainRot, url: 'https://youtu.be/i0M4ARe9v0Y' } };
  sync.changed();
  expect(d.state.pending).toEqual({ brainRot: { url: 'https://youtu.be/i0M4ARe9v0Y' } });
  expect(d.timers.size).toBe(1);
  await d.fire();
  expect(srv.saves).toEqual([{ brainRot: { url: 'https://youtu.be/i0M4ARe9v0Y' } }]);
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

test('typing while the server cannot be reached asks it once, after the last letter', async () => {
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
  const type = (url: string) => {
    d.local = { ...d.local, brainRot: { ...d.local.brainRot, url } };
    sync.changed();
  };
  for (const url of ['h', 'ht', 'htt', 'http']) type(url);
  await d.settle();
  expect(asked).toBe(1);
  await d.fire();
  expect(asked).toBe(2);
  // More letters while that request is still out join it instead of sending another.
  type('https');
  await d.fire();
  expect(asked).toBe(2);
  srv.reachable(true);
  answer!();
  await d.settle();
  expect(sync.mode).toBe('server');
  expect(srv.saves).toEqual([{ brainRot: { url: 'https' } }]);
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

test('a Kids account gets brain rot mode turned off', async () => {
  const srv = server({ settings: defaults(), stored: true, kid: true });
  const d = device(srv, defaults(), { uploaded: true });
  const sync = new AppSettingsSync(d.host);
  await sync.start();
  d.local = { ...d.local, brainRot: { ...d.local.brainRot, show: 'corner' } };
  sync.changed();
  await d.fire();
  expect(srv.remote!.settings.brainRot.show).toBe('off');
  expect(d.local.brainRot.show).toBe('off');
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
  d.local = { ...d.local, brainRot: { ...d.local.brainRot, show: 'split' } };
  sync.changed();
  // Within the second, the device switches to another profile, whose choices it loads.
  d.switchViewer();
  d.local = { ...defaults(), autoplayNext: false };
  sync.stop();
  await d.settle();
  expect(srv.saves).toHaveLength(0);
  expect(d.state.pending).toEqual({ brainRot: { show: 'split' } });

  // Back on the first profile, its change goes up, and only it.
  const back = device(srv, defaults(), d.state);
  await new AppSettingsSync(back.host).start();
  expect(srv.saves).toEqual([{ brainRot: { show: 'split' } }]);
  expect(srv.remote!.settings).toEqual({ ...defaults(), brainRot: { ...defaults().brainRot, show: 'split' } });
});

test('changes, merges and what is left are measured field by field', () => {
  const a = defaults();
  const b = { ...a, autoplayNext: !a.autoplayNext, hideSpoilers: { ...a.hideSpoilers, names: !a.hideSpoilers.names } };
  expect(appSettingsChanges(a, b)).toEqual({ autoplayNext: b.autoplayNext, hideSpoilers: { names: b.hideSpoilers.names } });
  expect(appSettingsChanges(a, a)).toEqual({});
  expect(mergeAppSettings(a, appSettingsChanges(a, b))).toEqual(b);
  const sent: AppSettingsPatch = { autoplayNext: false, brainRot: { url: 'a' } };
  expect(remainingAppSettings({ autoplayNext: false, brainRot: { url: 'ab', show: 'corner' } }, sent)).toEqual({ brainRot: { url: 'ab', show: 'corner' } });
});
