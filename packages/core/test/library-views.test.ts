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
import type { VelaState } from '../src';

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
});
