import { describe, expect, test } from 'bun:test';
import {
  LibraryViews,
  libraryViewChoice,
  libraryViewKey,
  removeServerLibraryViews,
  storedLibraryViews,
  viewerLibraryView,
} from '../src/store/library-views';
import { StateBox } from '../src/store/state';
import { createVela, type VelaState } from '../src';
import { ServerRegistry } from '../src/session/servers';
import type { DownloadsPort } from '../src/store/downloads';
import type { Session } from '../src/store/session';
import { libraryOrderKey } from '../src/library-order';
import { seriesTrackKey } from '../src/series-tracks';
import { MemoryStore, restoreFetch, routeFetch, tokens } from './helpers';

const defaults = { view: 'recommended', sort: 'server', direction: 'asc' } as const;

describe('library view choice', () => {
  test('only what differs from the library opening is kept, and the opening itself keeps nothing', () => {
    expect(libraryViewChoice({ view: 'library', sort: 'year', direction: 'desc' }, defaults)).toEqual({ view: 'library', sort: 'year', direction: 'desc' });
    expect(libraryViewChoice({ view: 'recommended', sort: 'year', direction: 'desc' }, defaults)).toEqual({ sort: 'year', direction: 'desc' });
    expect(libraryViewChoice({ view: 'library', sort: 'server', direction: 'asc' }, defaults)).toEqual({ view: 'library' });
    // The default sort the other way round is a choice of its own.
    expect(libraryViewChoice({ view: 'recommended', sort: 'server', direction: 'desc' }, defaults)).toEqual({ sort: 'server', direction: 'desc' });
    expect(libraryViewChoice({ view: 'recommended', sort: 'server', direction: 'asc' }, defaults)).toBeUndefined();
    expect(libraryViewChoice({ view: 'recommended' }, defaults)).toBeUndefined();
    // Without a known default sort, a sort the viewer picked is kept.
    expect(libraryViewChoice({ view: 'recommended', sort: 'server', direction: 'asc' }, { view: 'recommended' })).toEqual({ sort: 'server', direction: 'asc' });
  });

  test('stored data is read defensively', () => {
    const key = libraryViewKey('srv-1', 'viewer-a', 'movies');
    expect(storedLibraryViews(null)).toEqual({});
    expect(storedLibraryViews([key])).toEqual({});
    expect(storedLibraryViews({
      'not-a-key': { view: 'library' },
      [JSON.stringify(['srv-1', 'viewer-a'])]: { view: 'library' },
      [libraryViewKey('srv-1', '', 'movies')]: { view: 'library' },
      [libraryViewKey('srv-1', 'viewer-a', 'shows')]: { view: 7, sort: null, direction: 'sideways' },
      [key]: { view: 'library', sort: 'year', direction: 'desc', extra: true },
      [libraryViewKey('srv-1', 'viewer-a', 'empty')]: { extra: true },
    })).toEqual({ [key]: { view: 'library', sort: 'year', direction: 'desc' } });
  });

  test('removing a server drops only its entries', () => {
    const map = {
      [libraryViewKey('srv-1', 'viewer-a', 'movies')]: { view: 'library' },
      [libraryViewKey('srv-2', 'viewer-a', 'movies')]: { view: 'collections' },
    };
    expect(Object.keys(removeServerLibraryViews(map, 'srv-1'))).toEqual([libraryViewKey('srv-2', 'viewer-a', 'movies')]);
    expect(removeServerLibraryViews(map, 'srv-3')).toBe(map);
  });
});

describe('library views store', () => {
  const setup = (serverId: string, viewerId: string, libraryViews = {}) => {
    const box = new StateBox({ auth: { serverId, viewerId }, libraryViews } as unknown as VelaState);
    let forget: (id: string) => void = () => {};
    const store = new LibraryViews(box, { onForget: (listener: (id: string) => void) => { forget = listener; } } as never);
    return { box, store, forget: (id: string) => forget(id) };
  };

  test('two viewers and two servers with the same library ids keep their own choice', () => {
    const a = setup('srv-1', 'viewer-a');
    a.store.remember('movies', { view: 'library', sort: 'year', direction: 'desc' }, defaults);
    expect(viewerLibraryView(a.box.get(), 'movies')).toEqual({ view: 'library', sort: 'year', direction: 'desc' });
    expect(viewerLibraryView(a.box.get(), 'shows')).toBeUndefined();

    const b = setup('srv-1', 'viewer-b', a.box.get().libraryViews);
    expect(viewerLibraryView(b.box.get(), 'movies')).toBeUndefined();
    b.store.remember('movies', { view: 'collections' }, defaults);
    const other = setup('srv-2', 'viewer-a', b.box.get().libraryViews);
    expect(viewerLibraryView(other.box.get(), 'movies')).toBeUndefined();

    const all = other.box.get().libraryViews;
    expect(all[libraryViewKey('srv-1', 'viewer-a', 'movies')]).toEqual({ view: 'library', sort: 'year', direction: 'desc' });
    expect(all[libraryViewKey('srv-1', 'viewer-b', 'movies')]).toEqual({ view: 'collections' });
  });

  test('picking the library opening again clears its entry, for that viewer and library only', () => {
    const a = setup('srv-1', 'viewer-a');
    a.store.remember('movies', { view: 'library', sort: 'year', direction: 'desc' }, defaults);
    a.store.remember('shows', { view: 'library' }, defaults);
    const b = setup('srv-1', 'viewer-b', a.box.get().libraryViews);
    b.store.remember('movies', { view: 'collections' }, defaults);

    const back = setup('srv-1', 'viewer-a', b.box.get().libraryViews);
    // The default tab alone keeps the sort.
    back.store.remember('movies', { view: 'recommended', sort: 'year', direction: 'desc' }, defaults);
    expect(viewerLibraryView(back.box.get(), 'movies')).toEqual({ sort: 'year', direction: 'desc' });
    back.store.remember('movies', { view: 'recommended', sort: 'server', direction: 'asc' }, defaults);
    expect(viewerLibraryView(back.box.get(), 'movies')).toBeUndefined();
    expect(Object.keys(back.box.get().libraryViews)).toEqual([libraryViewKey('srv-1', 'viewer-a', 'shows'), libraryViewKey('srv-1', 'viewer-b', 'movies')]);
  });

  test('a press that changes nothing stores nothing; no viewer, nothing is kept', () => {
    const { box, store } = setup('srv-1', 'viewer-a');
    const before = box.get().libraryViews;
    store.remember('movies', { view: 'recommended', sort: 'server', direction: 'asc' }, defaults);
    expect(box.get().libraryViews).toBe(before);
    store.remember('movies', { view: 'library' }, defaults);
    const held = box.get().libraryViews;
    store.remember('movies', { view: 'library' }, defaults);
    expect(box.get().libraryViews).toBe(held);
    const anonymous = setup('srv-1', '');
    anonymous.store.remember('movies', { view: 'library' }, defaults);
    expect(anonymous.box.get().libraryViews).toEqual({});
  });

  test('loads stored entries under changes made first, and forgets a removed server', () => {
    const { box, store, forget } = setup('srv-1', 'viewer-a');
    store.remember('movies', { view: 'collections' }, defaults);
    store.load({
      [libraryViewKey('srv-1', 'viewer-a', 'movies')]: { view: 'library' },
      [libraryViewKey('srv-1', 'viewer-a', 'shows')]: { sort: 'title', direction: 'desc' },
      [libraryViewKey('srv-2', 'viewer-a', 'movies')]: { view: 'library' },
    });
    expect(viewerLibraryView(box.get(), 'movies')).toEqual({ view: 'collections' });
    expect(viewerLibraryView(box.get(), 'shows')).toEqual({ sort: 'title', direction: 'desc' });
    forget('srv-2');
    expect(Object.keys(box.get().libraryViews).sort()).toEqual([libraryViewKey('srv-1', 'viewer-a', 'movies'), libraryViewKey('srv-1', 'viewer-a', 'shows')].sort());
  });

  test('a change keeps the fields it does not name as stored, even one that has since become the default', () => {
    const { box, store } = setup('srv-1', 'viewer-a');
    store.remember('movies', { view: 'library', sort: 'year', direction: 'desc' }, defaults);
    // The server's default sort is now Year, descending; only the tab is pressed.
    const now = { view: 'recommended', sort: 'year', direction: 'desc' } as const;
    store.remember('movies', { view: 'collections' }, now);
    expect(viewerLibraryView(box.get(), 'movies')).toEqual({ view: 'collections', sort: 'year', direction: 'desc' });
    // Picking that default explicitly clears it.
    store.remember('movies', { sort: 'year', direction: 'desc' }, now);
    expect(viewerLibraryView(box.get(), 'movies')).toEqual({ view: 'collections' });
  });
});

describe('forgetting a server', () => {
  const ONE = '00000000-0000-4000-8000-000000000001';
  const TWO = '00000000-0000-4000-8000-000000000002';
  /** A store with two listed servers whose writes to `failing` keys throw; `events` has each
   * removed server with the servers listed when its library views heard of it. */
  const removal = (extra: Record<string, string> = {}, downloads?: DownloadsPort) => {
    const failing = new Set<string>();
    const secrets = new class extends MemoryStore {
      override set(key: string, value: string) {
        if (failing.has(key)) throw new Error('storage full');
        super.set(key, value);
      }
    }();
    secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
      { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/' },
      { id: TWO, kind: 'plex', name: 'Two', origin: 'http://two.test', basePath: '/' },
    ] }));
    for (const [key, value] of Object.entries(extra)) secrets.set(key, value);
    const vela = createVela({ secrets, device: { name: 'Web', platform: 'web' }, appVersion: '0.1.0', artWidth: 640, rendererVersion: 1, media: {} as never, downloads });
    const listed = () => (JSON.parse(secrets.get('vela.servers') ?? '{"servers":[]}') as { servers: { id: string }[] }).servers.map(record => record.id);
    const events: string[] = [];
    vela.libraryViews.serverRemoved = id => { events.push(`removed ${id} ${listed().join(',')}`); };
    return { secrets, vela, listed, events, failing };
  };

  test('its library views hear of it only once its registry row is gone', async () => {
    routeFetch({});
    try {
      const { vela, listed, events } = removal();
      expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
      expect(listed()).toEqual([ONE]);
      expect(events).toEqual([`removed ${TWO} ${ONE}`]);
    } finally {
      restoreFetch();
    }
  });

  for (const [what, key] of [['registry write', 'vela.servers'], ['credentials clear', 'vela.server-sessions']] as const) {
    test(`a removal whose ${what} fails leaves the server listed and its library views untouched, and a retry removes it`, async () => {
      routeFetch({});
      try {
        const { vela, listed, events, failing } = removal({ 'vela.server-sessions': JSON.stringify({ [TWO]: tokens() }) });
        failing.add(key);
        expect((await vela.servers.remove(TWO)).error).toBe('storage full');
        expect(listed()).toEqual([ONE, TWO]);
        expect(events).toEqual([]);
        failing.clear();
        expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
        expect(events).toEqual([`removed ${TWO} ${ONE}`]);
      } finally {
        restoreFetch();
      }
    });
  }

  test('a removal whose registry write finds the row already gone tells its library views nothing', async () => {
    routeFetch({});
    try {
      const { secrets, vela, listed, events } = removal({ 'vela.server-sessions': JSON.stringify({ [TWO]: tokens() }) });
      // Another window removes the row while this one clears the credentials.
      const set = secrets.set.bind(secrets);
      secrets.set = (key: string, value: string) => {
        set(key, value);
        if (key === 'vela.server-sessions') new ServerRegistry(secrets).remove(TWO);
      };
      expect((await vela.servers.remove(TWO)).error).toBe('Server not found');
      expect(listed()).toEqual([ONE]);
      expect(events).toEqual([]);
    } finally {
      restoreFetch();
    }
  });

  /** The first removal of TWO waits in its credentials clear, before anything else, until `release()`. */
  const paused = (vela: ReturnType<typeof removal>['vela']) => {
    let release = () => {};
    let reach = () => {};
    const reached = new Promise<void>(resolve => { reach = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const credentials = (vela.servers as unknown as { session: Session }).session.connection(TWO).credentials;
    const clear = credentials.set.bind(credentials);
    let once = true;
    credentials.set = async tokens => {
      if (!tokens && once) { once = false; reach(); await gate; }
      return clear(tokens);
    };
    return { reached, release: () => release() };
  };

  /** Saved downloads and queued offline progress for both servers; `failWrites` makes saving them fail. */
  const offline = () => {
    const item = (serverId: string) => ({ serverId, viewerId: 'viewer-1', titleId: 'title-1', status: 'completed', bytesWritten: 10 });
    const entry = (serverId: string) => ({ serverId, viewerId: 'viewer-1', titleId: 'title-1', positionSeconds: 60, observedAt: '2026-01-01T00:00:00Z' });
    const state = { failWrites: false, written: [] as unknown[], removed: [] as string[] };
    const snapshot = { items: [item(ONE), item(TWO)], outbox: [entry(ONE), entry(TWO)] };
    const port = {
      baseDirectoryUrl: () => 'file:///downloads/',
      readSnapshot: async () => snapshot,
      writeSnapshot: async (next: unknown) => {
        if (state.failWrites) throw new Error('disk full');
        state.written.push(next);
      },
      freeBytes: async () => null,
      startTransfer: async () => {},
      pauseTransfer: async () => {},
      resumeTransfer: async () => {},
      removeTitle: async () => {},
      removeViewer: async () => {},
      removeServer: async (id: string) => { state.removed.push(id); },
    } as unknown as DownloadsPort;
    const held = (vela: ReturnType<typeof removal>['vela']) => {
      const { allItems, outbox } = vela.getState().downloads;
      return [...new Set([...allItems, ...outbox].map(saved => saved.serverId))].sort();
    };
    return { port, state, held };
  };

  /** A library order and a series track choice saved for each server. */
  const choices = (vela: ReturnType<typeof removal>['vela']) => {
    const stored = (make: (id: string) => string, value: unknown) => Object.fromEntries([ONE, TWO].map(id => [make(id), value]));
    vela.libraryOrders.load(stored(id => libraryOrderKey(id, 'viewer-1'), { order: ['movies', 'shows'], hidden: [] }));
    vela.seriesTracks.load(stored(id => seriesTrackKey(id, 'viewer-1', 'show-1'), { audio: { language: 'en' }, updatedAt: 1 }));
    return () => {
      const state = vela.getState();
      return { orders: Object.keys(state.libraryOrders).length, tracks: Object.keys(state.seriesTracks).length };
    };
  };

  /** Records, in order, each forget listener that heard of a removed server; library views throw
   * the reset error while `resetFails` holds. */
  const listeners = (vela: ReturnType<typeof removal>['vela'], events: string[], resetFails: () => boolean) => {
    vela.libraryViews.serverRemoved = id => {
      if (resetFails()) throw new Error('Library views could not be reset for this server');
      events.push(`views ${id}`);
    };
    vela.seriesTracks.removeServer = id => { events.push(`series ${id}`); };
    vela.libraryOrders.removeServer = id => { events.push(`orders ${id}`); };
  };

  test('library views hear of a removal first, then every other forget listener in turn', async () => {
    routeFetch({});
    try {
      const { vela } = removal();
      const events: string[] = [];
      listeners(vela, events, () => false);
      expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
      expect(events).toEqual([`views ${TWO}`, `series ${TWO}`, `orders ${TWO}`]);
    } finally {
      restoreFetch();
    }
  });

  test('a removal whose library views cannot be reset stops with that error before any other forget listener, with the server listed as it was, and a retry removes it', async () => {
    routeFetch({});
    try {
      const { secrets, vela, listed } = removal({ 'vela.server-sessions': JSON.stringify({ [TWO]: tokens() }) });
      await vela.servers.refresh();
      const registry = new ServerRegistry(secrets).read();
      const events: string[] = [];
      let fails = true;
      listeners(vela, events, () => fails);
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: 'Library views could not be reset for this server' });
      expect(new ServerRegistry(secrets).read()).toEqual(registry);
      expect(listed()).toEqual([ONE, TWO]);
      expect(events).toEqual([]);
      // Listed for a retry, signed out, as after a failed registry write.
      expect(vela.getState().servers.list.map(row => row.id)).toEqual([ONE, TWO]);
      await vela.servers.refresh();
      expect(vela.getState().servers.list.map(row => row.id)).toEqual([ONE, TWO]);
      expect(JSON.parse(secrets.get('vela.server-sessions') ?? '{}')[TWO]).toBeUndefined();
      fails = false;
      expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
      expect(listed()).toEqual([ONE]);
      expect(events).toEqual([`views ${TWO}`, `series ${TWO}`, `orders ${TWO}`]);
    } finally {
      restoreFetch();
    }
  });

  test('a removal whose library views cannot be reset and whose registry cannot be put back still returns the error, with the row gone', async () => {
    routeFetch({});
    try {
      const { vela, listed, failing } = removal();
      const events: string[] = [];
      listeners(vela, events, () => { failing.add('vela.servers'); return true; });
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: 'Library views could not be reset for this server' });
      // The stated limit: the row is gone and the old generation stays.
      expect(listed()).toEqual([ONE]);
      expect(events).toEqual([]);
    } finally {
      restoreFetch();
    }
  });

  test('a registry put back after a failed removal keeps what another window changed meanwhile', async () => {
    routeFetch({});
    try {
      const { secrets, vela, listed } = removal();
      let three = '';
      vela.libraryViews.serverRemoved = () => {
        // Another window renames a server and adds one between this removal and its restore.
        const other = new ServerRegistry(secrets);
        other.relocate(ONE, 'One renamed', 'http://one.test');
        three = other.add('jellyfin', 'Three', 'http://three.test').id;
        throw new Error('Library views could not be reset for this server');
      };
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: 'Library views could not be reset for this server' });
      expect(listed()).toEqual([ONE, TWO, three]);
      const registry = new ServerRegistry(secrets).read();
      expect(registry.servers.map(record => record.name)).toEqual(['One renamed', 'Two', 'Three']);
      expect(registry.selectedId).toBe(ONE);
    } finally {
      restoreFetch();
    }
  });

  test('the registry put back restores only the removed row, its Ether identity and a selection the removal changed', () => {
    const secrets = new MemoryStore();
    const registry = new ServerRegistry(secrets);
    const a = registry.add('ether', 'A', 'https://a.example');
    const b = registry.add('ether', 'B', 'https://b.example');
    const c = registry.add('jellyfin', 'C', 'https://c.example');
    registry.rememberEtherIdentity(a, 'ether-a');
    registry.rememberEtherIdentity(b, 'ether-b');
    registry.select(a.id);
    const other = new ServerRegistry(secrets);
    const ids = () => registry.read().servers.map(record => record.id);
    // The selected row: its selection comes back while the fallback is still selected.
    let restore = registry.remove(a.id);
    expect(registry.read().selectedId).toBe(b.id);
    other.relocate(c.id, 'C renamed', 'https://c.example');
    restore();
    expect(registry.read()).toMatchObject({ selectedId: a.id, etherIds: { [a.id]: 'ether-a', [b.id]: 'ether-b' } });
    expect(ids()).toEqual([a.id, b.id, c.id]);
    expect(registry.read().servers[2]!.name).toBe('C renamed');
    // Another window selected another server meanwhile: that selection stays.
    restore = registry.remove(a.id);
    other.select(c.id);
    restore();
    expect(registry.read().selectedId).toBe(c.id);
    expect(ids()).toEqual([a.id, b.id, c.id]);
    // A row removed from a shorter list goes back at the end; one there again is left as it is.
    other.select(a.id);
    restore = registry.remove(c.id);
    other.remove(b.id);
    restore();
    expect(ids()).toEqual([a.id, c.id]);
    restore = registry.remove(c.id);
    const again = JSON.parse(secrets.get('vela.servers')!);
    secrets.set('vela.servers', JSON.stringify({ ...again, servers: [...again.servers, { ...c, name: 'C again' }] }));
    const before = secrets.get('vela.servers');
    restore();
    expect(secrets.get('vela.servers')).toBe(before);
  });

  test('Forget joining a Plex duplicate drop still pending stops with the reset error, keeps the row listed, and a retry removes it', async () => {
    routeFetch({});
    try {
      const { secrets, vela, listed } = removal();
      secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
        { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/', machineIdentifier: 'machine-1' },
        { id: TWO, kind: 'plex', name: 'One', origin: 'http://two.test', basePath: '/', machineIdentifier: 'machine-1' },
      ] }));
      let fails = true;
      vela.libraryViews.serverRemoved = () => { if (fails) throw new Error('Library views could not be reset for this server'); };
      // The duplicate drop pauses while its credentials are cleared.
      const { reached, release } = paused(vela);
      const refreshing = vela.servers.refresh();
      await reached;
      const forgetting = vela.servers.remove(TWO);
      release();
      expect(await forgetting).toEqual({ id: '', error: 'Library views could not be reset for this server' });
      await refreshing;
      expect(listed()).toEqual([ONE, TWO]);
      fails = false;
      expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
      expect(listed()).toEqual([ONE]);
    } finally {
      restoreFetch();
    }
  });

  /** The two Plex rows of one server, ONE selected, so TWO is dropped as a duplicate; the first
   * removal of TWO waits in its credentials clear until `release()`. */
  const duplicates = (setup: ReturnType<typeof removal>) => {
    setup.secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
      { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/', machineIdentifier: 'machine-1' },
      { id: TWO, kind: 'plex', name: 'One', origin: 'http://two.test', basePath: '/', machineIdentifier: 'machine-1' },
    ] }));
    return paused(setup.vela);
  };
  const RESET = 'Library views could not be reset for this server';

  test('a Plex duplicate drop joining a Forget whose library views cannot be reset ends without an error, and Forget returns it', async () => {
    routeFetch({});
    try {
      const setup = removal();
      const { reached, release } = duplicates(setup);
      setup.vela.libraryViews.serverRemoved = () => { throw new Error(RESET); };
      const forgetting = setup.vela.servers.remove(TWO);
      await reached;
      const refreshing = setup.vela.servers.refresh();
      // Let the drop reach the Forget still pending before it goes on.
      await new Promise(resolve => setTimeout(resolve, 0));
      release();
      expect(await forgetting).toEqual({ id: '', error: RESET });
      await expect(refreshing).resolves.toBeUndefined();
      expect(setup.listed()).toContain(TWO);
    } finally {
      restoreFetch();
    }
  });

  test('two Forgets joining one failed duplicate drop both return the error, and the row is put back once', async () => {
    routeFetch({});
    try {
      const setup = removal();
      const { secrets, vela, listed } = setup;
      const { reached, release } = duplicates(setup);
      vela.libraryViews.serverRemoved = () => { throw new Error(RESET); };
      const refreshing = vela.servers.refresh();
      await reached;
      const first = vela.servers.remove(TWO);
      const second = vela.servers.remove(TWO);
      // Once the row is put back, another window removes it on purpose.
      let removedAgain = false;
      const set = secrets.set.bind(secrets);
      secrets.set = (key: string, value: string) => {
        set(key, value);
        if (key === 'vela.servers' && value.includes(TWO) && !removedAgain && listed().includes(TWO)) {
          removedAgain = true;
          new ServerRegistry(secrets).remove(TWO);
        }
      };
      release();
      expect(await first).toEqual({ id: '', error: RESET });
      expect(await second).toEqual({ id: '', error: RESET });
      await refreshing;
      expect(removedAgain).toBe(true);
      expect(listed()).toEqual([ONE]);
    } finally {
      restoreFetch();
    }
  });

  test('a registry put back after a failed removal adds no second row for an address added again meanwhile', async () => {
    routeFetch({});
    try {
      const { secrets, vela, listed } = removal();
      let again = '';
      vela.libraryViews.serverRemoved = () => {
        again = new ServerRegistry(secrets).add('plex', 'Two', 'http://two.test').id;
        throw new Error(RESET);
      };
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: RESET });
      expect(listed()).toEqual([ONE, again]);
    } finally {
      restoreFetch();
    }
  });

  test('a registry put back with nothing chosen since, where the host\'s own server is hidden or listed, has the removed row selected again and saved so, and the host hidden as it was', () => {
    const host = 'https://host.example';
    for (const hidden of [true, false]) {
      const secrets = new MemoryStore();
      const registry = new ServerRegistry(secrets, host);
      const added = registry.add('plex', 'Added', 'https://added.example');
      registry.select(added.id);
      if (hidden) registry.remove('ether');
      const before = registry.read();
      const restore = registry.remove(added.id);
      // Meanwhile another window reads the host's own server as selected, as the fallback.
      expect(new ServerRegistry(secrets, host).read().selectedId).toBe('ether');
      restore();
      expect(registry.read()).toEqual(before);
      expect(JSON.parse(secrets.get('vela.servers')!).selectedId).toBe(added.id);
      expect(registry.read().servers.map(record => record.id)).toEqual(hidden ? [added.id] : ['ether', added.id]);
    }
  });

  test('a registry put back after its key was cleared lists the removed row, selected', () => {
    const host = 'https://host.example';
    const secrets = new MemoryStore();
    const registry = new ServerRegistry(secrets, host);
    const added = registry.add('jellyfin', 'Added', 'https://added.example');
    registry.select(added.id);
    registry.remove('ether');
    const restore = registry.remove(added.id);
    secrets.values.delete('vela.servers');
    restore();
    expect(registry.read()).toEqual({ selectedId: added.id, servers: [added], hiddenEtherOrigin: host });
  });

  test('a registry put back where the host\'s own server is listed keeps it selected after another window saved it selected, chosen or as the fallback of an add, and selects the removed row again after another removal fell back to it', () => {
    const host = 'https://host.example';
    const ether = { id: 'ether', name: 'Vela', kind: 'ether' as const, origin: host, basePath: '/' };
    for (const meanwhile of ['chosen', 'added', 'removed'] as const) {
      const secrets = new MemoryStore();
      const registry = new ServerRegistry(secrets, host);
      const added = registry.add('jellyfin', 'Added', 'https://added.example');
      registry.select(added.id);
      const restore = registry.remove(added.id);
      const other = new ServerRegistry(secrets, host);
      let third: ReturnType<ServerRegistry['add']> | undefined;
      if (meanwhile === 'chosen') other.select('ether');
      else third = other.add('plex', 'Third', 'https://third.example');
      if (meanwhile === 'removed') {
        other.select(third!.id);
        other.remove(third!.id);
      }
      restore();
      expect(registry.read()).toEqual(meanwhile === 'chosen' ? { selectedId: 'ether', servers: [ether, added] }
        : meanwhile === 'added' ? { selectedId: 'ether', servers: [ether, added, third!] }
          : { selectedId: added.id, servers: [ether, added] });
    }
  });

  test('Forget of the selected Plex server whose library views cannot be reset, with the host\'s own server listed and signed in, keeps the Plex server listed, selected and active, and a retry removes it', async () => {
    // Selecting the signed-in fallback reads capabilities. An unrouted 404 puts Auth offline
    // and leaves a reconnect timer running after the test.
    routeFetch({
      'GET /vela/v0/capabilities': { server: { name: 'Vela' }, features: {} },
    });
    try {
      const host = 'http://host.test';
      const ether = { id: 'ether', name: 'Vela', kind: 'ether' as const, origin: host, basePath: '/' };
      const plex = { id: TWO, kind: 'plex' as const, name: 'Two', origin: 'http://two.test', basePath: '/' };
      const secrets = new MemoryStore();
      secrets.set('vela.session', JSON.stringify(tokens()));
      secrets.set('vela.servers', JSON.stringify({ selectedId: TWO, servers: [plex] }));
      const vela = createVela({ etherOrigin: host, secrets, device: { name: 'Web', platform: 'web' }, appVersion: '0.1.0', artWidth: 640, rendererVersion: 1, media: {} as never });
      const session = (vela.servers as unknown as { session: Session }).session;
      const active = () => (session as unknown as { activeId?: string }).activeId;
      session.selected();
      await vela.servers.refresh();
      expect(vela.getState().servers.selectedId).toBe(TWO);
      let fails = true;
      const meanwhile: unknown[] = [];
      vela.libraryViews.serverRemoved = () => {
        if (!fails) return;
        // Another window reading the registry while this Forget runs sees the host's own server selected.
        meanwhile.push(new ServerRegistry(secrets, host).read().selectedId);
        throw new Error(RESET);
      };
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: RESET });
      expect(meanwhile).toEqual(['ether']);
      expect(JSON.parse(secrets.get('vela.servers')!).selectedId).toBe(TWO);
      expect(new ServerRegistry(secrets, host).read()).toEqual({ selectedId: TWO, servers: [ether, plex] });
      expect(vela.getState().servers.selectedId).toBe(TWO);
      expect(active()).toBe(TWO);
      fails = false;
      expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
      expect(new ServerRegistry(secrets, host).read()).toEqual({ selectedId: 'ether', servers: [ether] });
      expect(vela.getState().servers.selectedId).toBe('ether');
      expect(vela.getState().auth).toMatchObject({ phase: 'signed-in', retryAt: 0 });
    } finally {
      restoreFetch();
    }
  });

  test('a registry put back where the removal fell back to another server than the host\'s own selects the removed row again while that fallback is still selected', () => {
    const host = 'https://host.example';
    for (const chosen of [false, true]) {
      const secrets = new MemoryStore();
      const registry = new ServerRegistry(secrets, host);
      const first = registry.add('plex', 'First', 'https://first.example');
      const second = registry.add('plex', 'Second', 'https://second.example');
      registry.select(second.id);
      registry.remove('ether');
      const restore = registry.remove(second.id);
      expect(JSON.parse(secrets.get('vela.servers')!).selectedId).toBe(first.id);
      if (chosen) new ServerRegistry(secrets, host).select(first.id);
      restore();
      // A fallback saved again as chosen reads the same: the removed row is selected again either way.
      expect(registry.read()).toEqual({ selectedId: second.id, servers: [first, second], hiddenEtherOrigin: host });
    }
  });

  test('a dropped Plex duplicate that no Forget joins ends as removed even when its library views cannot be reset, with every other cleanup done', async () => {
    routeFetch({});
    try {
      const { port, state, held } = offline();
      const { secrets, vela, listed } = removal({}, port);
      await vela.downloads.hydrate();
      secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
        { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/', machineIdentifier: 'machine-1' },
        { id: TWO, kind: 'plex', name: 'One', origin: 'http://two.test', basePath: '/', machineIdentifier: 'machine-1' },
      ] }));
      const session = (vela.servers as unknown as { session: Session }).session;
      const connection = session.connection(TWO);
      const changed: string[] = [];
      session.onServerSessionChange(id => { changed.push(id); });
      const events: string[] = [];
      listeners(vela, events, () => true);
      await vela.servers.refresh();
      expect(listed()).toEqual([ONE]);
      expect(events).toEqual([`series ${TWO}`, `orders ${TWO}`]);
      expect(changed).toContain(TWO);
      expect((session as unknown as { connections: Map<string, unknown> }).connections.get(TWO)).not.toBe(connection);
      expect(held(vela)).toEqual([ONE]);
      expect(state.removed).toEqual([TWO]);
    } finally {
      restoreFetch();
    }
  });

  /** Held at `pass()` until `open()`, which can make it throw; `reached` resolves once something waits there. */
  const gate = () => {
    let open = (_fails: boolean) => {};
    let reach = () => {};
    const reached = new Promise<void>(resolve => { reach = resolve; });
    const opened = new Promise<boolean>(resolve => { open = resolve; });
    return { reached, open: (fails = false) => open(fails), pass: async () => {
      reach();
      if (await opened) throw new Error('sign-out failed');
    } };
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  for (const [when, snapshotFails] of [
    ['joins a Plex duplicate drop still running', false],
    ['joins a Plex duplicate drop still running, with its downloads not savable', true],
    ['finds a Plex duplicate drop already over', false],
    ['has a Plex duplicate drop start meanwhile', false],
  ] as const) {
    test(`Forget held in its sign-out that ${when} whose library views cannot be reset returns that error with the row, its library order, series track choices, downloads and queued progress all kept`, async () => {
      routeFetch({});
      try {
        const { port, state, held } = offline();
        const setup = removal({}, port);
        const { vela, listed } = setup;
        await vela.downloads.hydrate();
        const kept = choices(vela);
        state.failWrites = snapshotFails;
        vela.libraryViews.serverRemoved = () => { throw new Error(RESET); };
        const drop = duplicates(setup);
        const signOut = gate(), downloads = gate();
        const session = (vela.servers as unknown as { session: Session }).session;
        session.beforeEndSession = () => signOut.pass();
        const removeDownloads = vela.downloads.removeServer.bind(vela.downloads);
        vela.downloads.removeServer = async (id: string) => {
          if (id === TWO) await downloads.pass();
          return removeDownloads(id);
        };
        let refreshing: Promise<void>, forgetting: Promise<{ id: string; error: string }>;
        if (when.startsWith('has')) {
          forgetting = vela.servers.remove(TWO);
          await signOut.reached;
          refreshing = vela.servers.refresh();
          await drop.reached;
        } else {
          refreshing = vela.servers.refresh();
          await drop.reached;
          forgetting = vela.servers.remove(TWO);
          await signOut.reached;
        }
        drop.release();
        if (when.startsWith('finds')) {
          downloads.open();
          await refreshing;
        } else {
          await Promise.race([downloads.reached, tick()]);
        }
        signOut.open();
        await tick();
        downloads.open();
        expect(await forgetting).toEqual({ id: '', error: RESET });
        await refreshing;
        expect(listed()).toEqual([ONE, TWO]);
        expect(vela.getState().servers.list.map(row => row.id)).toEqual([ONE, TWO]);
        expect(kept()).toEqual({ orders: 2, tracks: 2 });
        expect(held(vela)).toEqual([ONE, TWO]);
        expect(state.removed).toEqual([]);
        // Nothing is left joined: once the views can be reset, a duplicate drop alone removes it all.
        vela.libraryViews.serverRemoved = undefined;
        state.failWrites = false;
        await vela.servers.refresh();
        expect(listed()).toEqual([ONE]);
        expect(kept()).toEqual({ orders: 1, tracks: 1 });
        expect(held(vela)).toEqual([ONE]);
      } finally {
        restoreFetch();
      }
    });
  }

  test('Forget putting back a row that a duplicate drop removed from a listed picker shows it signed out, and the drop\'s refresh, still checking another server, publishes nothing over it', async () => {
    routeFetch({});
    try {
      const THREE = '00000000-0000-4000-8000-000000000003';
      const setup = removal({ 'vela.server-sessions': JSON.stringify({ [ONE]: tokens(), [TWO]: tokens(), [THREE]: tokens('token-3') }) });
      const { secrets, vela, listed } = setup;
      const store = (duplicate: boolean) => secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
        { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/', machineIdentifier: 'machine-1' },
        { id: TWO, kind: 'plex', name: 'One', origin: 'http://two.test', basePath: '/', ...(duplicate ? { machineIdentifier: 'machine-1' } : {}) },
        { id: THREE, kind: 'plex', name: 'Three', origin: 'http://three.test', basePath: '/', machineIdentifier: 'machine-3' },
      ] }));
      store(false);
      const session = (vela.servers as unknown as { session: Session }).session;
      // Other servers' sessions check out as stored; THREE's next check waits once `holdThree` is set.
      const check = gate();
      let holdThree = false;
      for (const id of [TWO, THREE]) {
        const adapter = session.connection(id).adapter as unknown as { validateSession: () => Promise<unknown> };
        adapter.validateSession = async () => {
          if (id === THREE && holdThree) { holdThree = false; await check.pass(); }
          return session.tokens(session.connection(id));
        };
      }
      const picker = () => vela.getState().servers.list.map(row => `${row.id} ${row.status}`);
      await vela.servers.refresh();
      expect(picker()).toContain(`${TWO} ready`);
      store(true);
      vela.libraryViews.serverRemoved = () => { throw new Error(RESET); };
      const drop = paused(vela);
      const signOut = gate();
      session.beforeEndSession = () => signOut.pass();
      const forgetting = vela.servers.remove(TWO);
      await signOut.reached;
      holdThree = true;
      const refreshing = vela.servers.refresh();
      await drop.reached;
      drop.release();
      await check.reached;
      signOut.open();
      expect(await forgetting).toEqual({ id: '', error: RESET });
      check.open();
      await refreshing;
      expect(listed()).toEqual([ONE, TWO, THREE]);
      expect(picker().slice(1)).toEqual([`${TWO} signed-out`, `${THREE} ready`]);
    } finally {
      restoreFetch();
    }
  });

  test('Forget whose sign-out fails while a Plex duplicate drop starts and ends ends as removed, with every cleanup the drop did kept done', async () => {
    routeFetch({});
    try {
      const { port, state, held } = offline();
      const setup = removal({}, port);
      const { vela, listed } = setup;
      await vela.downloads.hydrate();
      const kept = choices(vela);
      const drop = duplicates(setup);
      const signOut = gate();
      const session = (vela.servers as unknown as { session: Session }).session;
      session.beforeEndSession = () => signOut.pass();
      const forgetting = vela.servers.remove(TWO);
      await signOut.reached;
      const refreshing = vela.servers.refresh();
      await drop.reached;
      drop.release();
      await refreshing;
      signOut.open(true);
      expect(await forgetting).toEqual({ id: TWO, error: '' });
      expect(listed()).toEqual([ONE]);
      expect(kept()).toEqual({ orders: 1, tracks: 1 });
      expect(held(vela)).toEqual([ONE]);
      expect(state.removed).toEqual([TWO]);
    } finally {
      restoreFetch();
    }
  });

  test('a Forget that failed leaves a later Plex duplicate drop that no Forget joins to end as removed with every other cleanup done', async () => {
    routeFetch({});
    try {
      const { port, state, held } = offline();
      const setup = removal({}, port);
      const { secrets, vela, listed, failing } = setup;
      await vela.downloads.hydrate();
      const kept = choices(vela);
      secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
        { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/', machineIdentifier: 'machine-1' },
        { id: TWO, kind: 'plex', name: 'One', origin: 'http://two.test', basePath: '/', machineIdentifier: 'machine-1' },
      ] }));
      failing.add('vela.servers');
      expect((await vela.servers.remove(TWO)).error).toBe('storage full');
      failing.clear();
      vela.libraryViews.serverRemoved = () => { throw new Error(RESET); };
      await vela.servers.refresh();
      expect(listed()).toEqual([ONE]);
      expect(kept()).toEqual({ orders: 1, tracks: 1 });
      expect(held(vela)).toEqual([ONE]);
      expect(state.removed).toEqual([TWO]);
    } finally {
      restoreFetch();
    }
  });

  test('a removal whose library views cannot be reset keeps the server\'s downloads and queued offline progress, and a retry removes them', async () => {
    routeFetch({});
    try {
      const { port, state, held } = offline();
      const { vela, listed } = removal({}, port);
      await vela.downloads.hydrate();
      let fails = true;
      vela.libraryViews.serverRemoved = () => { if (fails) throw new Error(RESET); };
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: RESET });
      expect(listed()).toEqual([ONE, TWO]);
      expect(held(vela)).toEqual([ONE, TWO]);
      expect(state.removed).toEqual([]);
      expect(state.written).toEqual([]);
      fails = false;
      expect(await vela.servers.remove(TWO)).toEqual({ id: TWO, error: '' });
      expect(listed()).toEqual([ONE]);
      expect(held(vela)).toEqual([ONE]);
      expect(state.removed).toEqual([TWO]);
    } finally {
      restoreFetch();
    }
  });

  test('a removal whose downloads cannot be saved as removed returns that error with the server gone and its downloads no longer held', async () => {
    routeFetch({});
    try {
      const { port, state, held } = offline();
      const { vela, listed } = removal({}, port);
      await vela.downloads.hydrate();
      const events: string[] = [];
      listeners(vela, events, () => false);
      state.failWrites = true;
      expect(await vela.servers.remove(TWO)).toEqual({ id: '', error: 'disk full' });
      expect(listed()).toEqual([ONE]);
      expect(vela.getState().servers.list.map(row => row.id)).toEqual([ONE]);
      expect(events).toEqual([`views ${TWO}`, `series ${TWO}`, `orders ${TWO}`]);
      expect(held(vela)).toEqual([ONE]);
      // The next save of the downloads writes the list without them.
      state.failWrites = false;
      await vela.downloads.removeServer(ONE);
      expect(state.written).toEqual([{ items: [], outbox: [] }]);
    } finally {
      restoreFetch();
    }
  });

  test('Forget joining a pending Plex duplicate drop whose library views cannot be reset keeps the row, its library order, series track choices and downloads', async () => {
    routeFetch({});
    try {
      const { port, state, held } = offline();
      const setup = removal({}, port);
      const { vela, listed } = setup;
      await vela.downloads.hydrate();
      const kept = choices(vela);
      const { reached, release } = duplicates(setup);
      vela.libraryViews.serverRemoved = () => { throw new Error(RESET); };
      const refreshing = vela.servers.refresh();
      await reached;
      const forgetting = vela.servers.remove(TWO);
      release();
      expect(await forgetting).toEqual({ id: '', error: RESET });
      await refreshing;
      expect(listed()).toEqual([ONE, TWO]);
      expect(kept()).toEqual({ orders: 2, tracks: 2 });
      expect(held(vela)).toEqual([ONE, TWO]);
      expect(state.removed).toEqual([]);
    } finally {
      restoreFetch();
    }
  });

  test('a registry put back where the host\'s own server was hidden keeps it listed and selected while another window has it selected, even as the fallback, and hides it again otherwise', () => {
    const host = 'https://host.example';
    const ether = { id: 'ether', name: 'Vela', kind: 'ether' as const, origin: host, basePath: '/' };
    for (const selects of [false, true]) {
      const secrets = new MemoryStore();
      const registry = new ServerRegistry(secrets, host);
      const added = registry.add('jellyfin', 'Added', 'https://added.example');
      registry.select(added.id);
      registry.remove('ether');
      const restore = registry.remove(added.id);
      // The other window, finding no server, falls back to the host's own; adding one saves that.
      const other = new ServerRegistry(secrets, host);
      expect(other.read()).toMatchObject({ selectedId: 'ether', servers: [{ id: 'ether' }] });
      const third = other.add('plex', 'Third', 'https://third.example');
      if (selects) other.select(third.id);
      restore();
      expect(registry.read()).toEqual(selects
        ? { selectedId: third.id, servers: [added, third], hiddenEtherOrigin: host }
        : { selectedId: 'ether', servers: [ether, added, third] });
    }
  });

  test('a registry put back where the host\'s own server was hidden keeps it listed and selected after another window added and selected a server, removed the host\'s and added and selected it again', () => {
    const host = 'https://host.example';
    const secrets = new MemoryStore();
    const registry = new ServerRegistry(secrets, host);
    const added = registry.add('jellyfin', 'Added', 'https://added.example');
    registry.select(added.id);
    registry.remove('ether');
    const restore = registry.remove(added.id);
    const other = new ServerRegistry(secrets, host);
    const third = other.add('plex', 'Third', 'https://third.example');
    other.select(third.id);
    other.remove('ether');
    expect(other.read()).toMatchObject({ selectedId: third.id, servers: [third], hiddenEtherOrigin: host });
    other.select(other.add('ether', 'Vela', host).id);
    restore();
    expect(registry.read()).toEqual({ selectedId: 'ether', servers: [{ id: 'ether', name: 'Vela', kind: 'ether', origin: host, basePath: '/' }, added, third] });
  });

  test('a dropped Plex duplicate ends as removed', async () => {
    routeFetch({});
    try {
      const { secrets, vela, listed, events } = removal();
      secrets.set('vela.servers', JSON.stringify({ selectedId: ONE, servers: [
        { id: ONE, kind: 'plex', name: 'One', origin: 'http://one.test', basePath: '/', machineIdentifier: 'machine-1' },
        { id: TWO, kind: 'plex', name: 'One', origin: 'http://two.test', basePath: '/', machineIdentifier: 'machine-1' },
      ] }));
      await vela.servers.refresh();
      expect(listed()).toEqual([ONE]);
      expect(events).toEqual([`removed ${TWO} ${ONE}`]);
    } finally {
      restoreFetch();
    }
  });
});

test('filter choices keep only normalized browse selections and clear independently of sort', () => {
  const key = libraryViewKey('srv-1', 'viewer-a', 'movies');
  const filters = { played: false, facets: { genre: ['drama', 'comedy', 'drama'] } };
  expect(libraryViewChoice({ filters }, { filters: { played: false, facets: { genre: ['comedy', 'drama'] } } })).toBeUndefined();
  const stored = storedLibraryViews({ [key]: { sort: 'title', filters: {
    ...filters, genre: '', year: '2001', kind: 'person', favorite: 'true', query: 'private search', collectionId: '42',
    facets: { ...filters.facets, studio: [null, '', 'north'], person: {}, empty: [] },
  } } });
  expect(stored).toEqual({ [key]: { sort: 'title', filters: { played: false, facets: { genre: ['comedy', 'drama'], studio: ['north'] } } } });
  expect(removeServerLibraryViews(stored, 'srv-1')).toEqual({});

  const box = new StateBox({ auth: { serverId: 'srv-1', viewerId: 'viewer-a' }, libraryViews: stored } as VelaState);
  const views = new LibraryViews(box, { onForget() {} } as unknown as Session);
  views.remember('movies', { filters: {} }, defaults);
  expect(viewerLibraryView(box.get(), 'movies')).toEqual({ sort: 'title' });
  views.remember('movies', { sort: defaults.sort }, defaults);
  expect(viewerLibraryView(box.get(), 'movies')).toBeUndefined();
});
