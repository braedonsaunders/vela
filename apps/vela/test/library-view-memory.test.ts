// A library opened afresh starts from its viewer's saved tab and sort where the library still
// offers them; the library page's presses, through the host's dispatch, against a viewer who
// already has a different choice saved: only a press that changes what is on show keeps anything.
import { expect, mock, test } from 'bun:test';
import { libraryKey, type Destination, type LibraryModel, type LibraryQuery, type LibraryViewChoice, type Vela, type VelaState } from '@vela/core';
import type { SkinHost } from '@vela/skin';
import { LibraryViews, libraryViewKey, viewerLibraryView } from '../../../packages/core/src/store/library-views';
import { StateBox } from '../../../packages/core/src/store/state';
import { actionHref } from '../src/action-href';

const routed: object[] = [];
const navigated: unknown[] = [];
mock.module('../src/router', () => ({ router: {
  setParams: (params: object) => routed.push(params),
  push: (target: unknown) => navigated.push(target),
  replace: (target: unknown) => navigated.push(target),
} }));
const { libraryHost } = await import('../src/browse/page-host');
const { libraryOpening, libraryOpenParams, libraryRemember } = await import('../src/browse/library-query');
const { openLibrary } = await import('../src/browse/open');
const { prefetchLibrary } = await import('../src/browse/prefetch');

const destination = (extra: Partial<Destination> = {}): Destination => ({
  id: 'movies', name: 'Movies', kind: 'movies', experience: 'watch', dateDisplay: 'year', backdrop: '',
  tabs: [
    { id: 'recommended', label: 'Recommendations', kind: 'recommended' },
    { id: 'library', label: 'Library', kind: 'library' },
    { id: 'tv', label: 'Live', kind: 'live' },
  ],
  browse: { sorts: [{ id: 'server', directions: ['asc'] }, { id: 'year', directions: ['asc', 'desc'] }], defaultSort: 'server', defaultDirection: 'asc' },
  ...extra,
});
/** A store whose libraries are `libraries`, signed in as `viewerId` on `serverId`, with `saved` stored. */
function opener(saved: Record<string, object>, options: { libraries?: Destination[]; serverId?: string; viewerId?: string; live?: boolean; recommend?: boolean } = {}) {
  const state = {
    auth: { phase: 'signed-in', serverId: options.serverId ?? 'srv-1', viewerId: options.viewerId ?? 'viewer-a' },
    libraries: { value: options.libraries ?? [destination()] },
    home: { value: { libraryLiveAvailable: options.live ?? false } },
    libraryViews: saved,
    library: {} as VelaState['library'],
  } as unknown as VelaState;
  const reads: LibraryQuery[] = [];
  const catalogue = {
    libraryRecommendationsAvailable: options.recommend ?? true,
    async library(id: string, query: LibraryQuery) {
      reads.push(query);
      (state.library as Record<string, unknown>)[libraryKey(id, query)] = { load: 'ready', value: { tabs: destination().tabs, kind: 'movies' } };
    },
    libraryRecommendations: async () => { reads.push({ tab: 'recommendations' }); },
  };
  return { store: { getState: () => state, catalogue } as unknown as Vela, reads };
}
const key = libraryViewKey('srv-1', 'viewer-a', 'movies');

test('a fresh open starts from the viewer\'s saved tab and sort, for presses, links and the read ahead alike', async () => {
  const { store, reads } = opener({ [key]: { view: 'library', sort: 'year', direction: 'desc' } });
  expect(libraryOpenParams(store, 'movies')).toEqual({ view: 'library', sort: 'year', dir: 'desc' });
  navigated.length = 0;
  openLibrary(store, 'movies', 'home');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(navigated).toEqual([{ pathname: '/library/[id]', params: { id: 'movies', view: 'library', sort: 'year', dir: 'desc' } }]);
  expect(actionHref({ route: 'home', entry: 'home' }, 'library', 'movies', libraryOpenParams(store, 'movies'))).toBe('/library/movies?view=library&sort=year&dir=desc');
  // The read ahead reads what that page reads: the saved sort, and no first-tab recommendations.
  await prefetchLibrary(store, 'movies');
  expect(reads).toEqual([{ sort: 'year', direction: 'desc' }]);
});

test('a saved tab or sort the library no longer offers is left out', () => {
  const saved = (choice: object, options = {}) => libraryOpenParams(opener({ [key]: choice }, options).store, 'movies');
  expect(saved({ view: 'gone', sort: 'year', direction: 'desc' })).toEqual({ sort: 'year', dir: 'desc' });
  expect(saved({ view: 'library', sort: 'rating', direction: 'desc' })).toEqual({ view: 'library' });
  // A direction the sort no longer offers drops the sort too; with no direction saved, the sort
  // only where it offers the library's default direction.
  expect(saved({ view: 'library', sort: 'server', direction: 'desc' })).toEqual({ view: 'library' });
  const descending = destination({ browse: { sorts: [{ id: 'server', directions: ['asc'] }, { id: 'added', directions: ['desc'] }], defaultSort: 'server', defaultDirection: 'asc' } });
  expect(saved({ view: 'library', sort: 'added' }, { libraries: [descending] })).toEqual({ view: 'library' });
  expect(saved({ sort: 'added', direction: 'desc' }, { libraries: [descending] })).toEqual({ sort: 'added', dir: 'desc' });
  expect(saved({ sort: 'year' })).toEqual({ sort: 'year' });
  // A server that declares no tabs or sorts: its views, Collections only where it recommends.
  const plain = destination({ tabs: undefined, browse: undefined });
  expect(saved({ view: 'collections', sort: 'year' }, { libraries: [plain] })).toEqual({ view: 'collections' });
  expect(saved({ view: 'collections' }, { libraries: [plain], recommend: false })).toEqual({});
});

test('a Live tab and Genres on a server without tabs are never opened from memory', () => {
  const saved = (choice: object, options = {}) => libraryOpenParams(opener({ [key]: choice }, options).store, 'movies');
  expect(saved({ view: 'tv', sort: 'year' })).toEqual({ sort: 'year' });
  expect(saved({ view: 'tv', sort: 'year' }, { live: true })).toEqual({ sort: 'year' });
  expect(saved({ view: 'genres' }, { libraries: [destination({ tabs: undefined })] })).toEqual({});
});

test('explicit destinations and other experiences are left as they are', async () => {
  const { store } = opener({ [key]: { view: 'library', sort: 'year' } }, { libraries: [
    destination({ id: 'tv', kind: 'live', experience: 'live' }), destination({ id: 'music', experience: 'listen' }), destination({ id: 'photos', experience: 'gallery' }),
  ] });
  const views = store.getState().libraryViews as Record<string, object>;
  for (const id of ['tv', 'music', 'photos']) views[libraryViewKey('srv-1', 'viewer-a', id)] = { view: 'library', sort: 'year' };
  expect(['music', 'photos', 'tv', 'movies', 'unknown'].map(id => libraryOpenParams(store, id))).toEqual([{}, {}, {}, {}, {}]);
  navigated.length = 0;
  openLibrary(store, 'tv', 'home');
  openLibrary(store, 'screen:sports', 'home');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(navigated).toEqual(['/live', { pathname: '/screen/[id]', params: { id: 'sports' } }]);
  // Only a library's own address takes them; a link with its own view or a collection is its own.
  expect(actionHref({ route: 'library', entry: 'movies' }, 'select', 'c-1|collection', { view: 'library' })).toBe('/collection/c-1');
});

test('another viewer and another server open the library on its opening', () => {
  const saved = { [key]: { view: 'library', sort: 'year', direction: 'desc' } };
  expect(libraryOpenParams(opener(saved, { viewerId: 'viewer-b' }).store, 'movies')).toEqual({});
  expect(libraryOpenParams(opener(saved, { serverId: 'srv-2' }).store, 'movies')).toEqual({});
  expect(libraryOpenParams(opener(saved, { viewerId: '' }).store, 'movies')).toEqual({});
});

const tabs = [
  { id: 'recommended', label: 'Recommendations', kind: 'recommended' },
  { id: 'library', label: 'Library', kind: 'library' },
  { id: 'recent', label: 'Recently watched', kind: 'view', sort: 'lastViewed', direction: 'desc' },
];
const model = (extra: object = {}) => ({
  tabs, kind: 'movies', sort: 'server', direction: 'asc',
  sorts: [{ id: 'server', directions: ['asc'] }, { id: 'title', directions: ['asc', 'desc'] }, { id: 'year', directions: ['asc', 'desc'] }],
  ...extra,
}) as unknown as LibraryModel;

/** A library page on `tabId` (as a host sees it, for the `library` destination) for a viewer whose
 * saved choice is Library by year, descending, keeping presses as the library route does. */
function page(tabId: string, query: LibraryQuery = {}, extra: { model?: object; facetTitle?: string; view?: string; library?: Destination; saved?: LibraryViewChoice } = {}) {
  const destinationShown = extra.library ?? destination();
  const box = new StateBox({ auth: { serverId: 'srv-1', viewerId: 'viewer-a' }, libraries: { value: [destinationShown] }, libraryViews: {} } as unknown as VelaState);
  const views = new LibraryViews(box, { onForget: () => {} } as never);
  const store = { getState: box.get, catalogue: { libraryRecommendationsAvailable: true }, libraryViews: views } as unknown as Vela;
  views.remember('movies', extra.saved ?? { view: 'library', sort: 'year', direction: 'desc' }, libraryOpening(store, destinationShown).defaults);
  const library = { page: { model: model(extra.model), tabId, view: extra.view ?? (tabId === 'recent' ? 'view' : tabId), facetTitle: extra.facetTitle } } as never;
  const host = { env: {}, dispatch: () => {}, loadMore: () => {} } as unknown as SkinHost;
  const dispatch = libraryHost(host, 'movies', query, library, libraryRemember(store, 'movies', destinationShown)).dispatch;
  routed.length = 0;
  return { dispatch, saved: () => viewerLibraryView(box.get(), 'movies') };
}
const kept = { view: 'library', sort: 'year', direction: 'desc' };

test('pressing the tab, sort or direction already on show keeps the saved choice', () => {
  // A link naming the library's opening: its own tab pressed again.
  const opening = page('recommended', {}, { model: { sort: 'server', direction: 'asc' } });
  opening.dispatch('libraryView', 'recommended');
  expect(routed).toHaveLength(1);
  expect(opening.saved()).toEqual(kept);
  // The sort on show picked again: a new query naming the same sort and direction.
  opening.dispatch('librarySort', 'server');
  expect(routed).toHaveLength(2);
  expect(opening.saved()).toEqual(kept);
  // A Smart View reads with its own sort and direction, so a sort picked there changes nothing on show.
  const smart = page('recent', {}, { model: { sort: 'lastViewed', direction: 'desc' } });
  smart.dispatch('librarySort', 'title');
  smart.dispatch('librarySortFlip', '');
  expect(routed).toHaveLength(2);
  expect(smart.saved()).toEqual(kept);
});

test('a collection\'s page keeps nothing: neither its sort nor its heading\'s Back', () => {
  const opened = page('library', { sort: 'title', direction: 'asc' }, { facetTitle: 'Studio North', model: { sort: 'title', direction: 'asc' } });
  opened.dispatch('librarySort', 'year');
  opened.dispatch('libraryView', 'library');
  expect(routed).toHaveLength(2);
  expect(opened.saved()).toEqual(kept);
  // A collection link names the collection by its id alone.
  const linked = page('library', { collectionId: 'c-1' }, { model: { sort: 'title', direction: 'asc' } });
  linked.dispatch('librarySort', 'server');
  linked.dispatch('librarySortFlip', '');
  expect(routed).toHaveLength(2);
  expect(linked.saved()).toEqual(kept);
});

test('a press that changes what is on show is kept', () => {
  const library = page('library', { sort: 'year', direction: 'desc' }, { model: { sort: 'year', direction: 'desc' } });
  library.dispatch('librarySortFlip', '');
  expect(library.saved()).toEqual({ view: 'library', sort: 'year', direction: 'asc' });
  library.dispatch('libraryView', 'recommended');
  expect(library.saved()).toEqual({ sort: 'year', direction: 'desc' });
});

test('choosing a Live tab or Genres clears the saved tab and keeps the sort; Library after a first Live tab is kept', () => {
  const liveFirst = destination({ tabs: [{ id: 'tv', label: 'Live', kind: 'live' }, { id: 'library', label: 'Library', kind: 'library' }, { id: 'collections', label: 'Collections', kind: 'collections' }] });
  // The opening is the first declared tab, Live, whether or not the server plays it now.
  expect(libraryOpening(opener({}, { libraries: [liveFirst] }).store, liveFirst).defaults).toEqual({ view: 'tv', sort: 'server', direction: 'asc' });
  const year = { sort: 'year', direction: 'desc' } as const;
  const onLive = page('tv', year, { model: { tabs: liveFirst.tabs, ...year }, library: liveFirst, saved: { view: 'collections', ...year } });
  onLive.dispatch('libraryView', 'library');
  expect(onLive.saved()).toEqual({ view: 'library', ...year });
  const onLibrary = page('library', year, { model: { tabs: liveFirst.tabs, ...year }, library: liveFirst });
  onLibrary.dispatch('libraryView', 'tv');
  expect(onLibrary.saved()).toEqual(year);
  // A sort picked on the Live tab keeps no tab either.
  onLive.dispatch('librarySortFlip', '');
  expect(onLive.saved()).toEqual({ sort: 'year', direction: 'asc' });
  // On a server without tabs, Genres is not kept.
  const plain = page('', year, { model: { tabs: undefined, ...year }, view: 'library', library: destination({ tabs: undefined }) });
  plain.dispatch('libraryView', 'genres');
  expect(plain.saved()).toEqual(year);
});

test('choosing a Live tab from a route without a sort keeps the saved sort and clears the tab', () => {
  const library = page('library', {}, { model: { tabs: destination().tabs } });
  library.dispatch('libraryView', 'tv');
  expect(library.saved()).toEqual({ sort: 'year', direction: 'desc' });
});

test('choosing Genres on a server without tabs from a route without a sort keeps the saved sort and clears the tab', () => {
  const library = page('', {}, { model: { tabs: undefined }, view: 'library', library: destination({ tabs: undefined }) });
  library.dispatch('libraryView', 'genres');
  expect(library.saved()).toEqual({ sort: 'year', direction: 'desc' });
});

test('choosing a Live tab from a route with another sort leaves the saved sort as it is', () => {
  const library = page('library', { sort: 'title', direction: 'asc' }, { model: { tabs: destination().tabs, sort: 'title', direction: 'asc' } });
  library.dispatch('libraryView', 'tv');
  expect(library.saved()).toEqual({ sort: 'year', direction: 'desc' });
});
