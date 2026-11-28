// The host a library or collection page draws with: the app's host, with the page in the
// environment (its model, load state and section) and the page's own actions. Sorting and
// filtering set the route's parameters; paging and retrying read through core's store. A tab or
// sort the viewer picks is also handed to `remember`, so the library opens on it next time.
import { router } from '../router';
import { facetCollectionQuery, type LibraryQuery, type LibraryViewChoice } from '@vela/core';
import type { SkinHost } from '@vela/skin';
import type { CollectionState } from './collection-page';
import type { LibraryState } from './library-page';
import { collectionHref, collectionRoute, filteredBy, flipped, keptView, paramsOf, sortedBy } from './library-query';
import { webHref } from '../action-href';

function view(query: LibraryQuery): void {
  router.setParams(paramsOf(query));
}

/** Keeps the tab and sort the viewer picked for this library; with no choice (a Live tab or legacy
 * Genres), clears only the saved tab. */
export type RememberView = (choice?: LibraryViewChoice) => void;

export function libraryHost(host: SkinHost, id: string, query: LibraryQuery, library: LibraryState, remember?: RememberView): SkinHost {
  const model = library.page.model;
  const shown = model?.tabs ? library.page.tabId : library.page.view;
  // A collection's page opened from the library (or a collection link) keeps nothing: its sort and
  // its heading's Back belong to that collection.
  const inCollection = !!library.page.facetTitle || !!query.collectionId;
  // A Smart View (or a tab listing one level) reads with its own sort or direction over the route's.
  const tab = model?.tabs?.find(candidate => candidate.id === library.page.tabId);
  const own = tab?.kind === 'view' || (tab?.kind === 'library' && tab.level) ? tab : undefined;
  // Kept only when the sort or direction on show changes, so pressing the one on show never
  // replaces a different saved choice.
  const sorted = (next: LibraryQuery) => {
    const sort = own?.sort ?? next.sort;
    const direction = own?.direction ?? next.direction;
    const changed = next !== query && (!model || sort !== model.sort || (!!direction && direction !== model.direction));
    if (changed && !inCollection) remember?.({ view: keptView(model?.tabs, shown), sort: next.sort, direction: next.direction });
    view(next);
  };
  const collectionDestination = (arg: string) => {
    const [target, kind] = arg.split('|');
    if (kind !== 'collection' || !target) return undefined;
    const tab = model?.tabs?.find(candidate => candidate.id === library.page.tabId);
    const facetQuery = tab ? facetCollectionQuery(target, tab) : undefined;
    if (!model?.canCollectionId && !facetQuery) return undefined;
    const card = library.page.extras?.collections.find(candidate => candidate.id === target);
    return { target, tab, query: facetQuery ?? { ...query, collectionId: target, start: undefined }, card };
  };
  const dispatch: SkinHost['dispatch'] = (action, arg) => {
    switch (action) {
      case 'select': {
        const [target, kind] = arg.split('|');
        if (kind === 'library-live' && target) return router.push({ pathname: '/watch/[id]', params: { id: target, kind, libraryId: id, tab: library.page.tabId } });
        // A person opened from a library's people tab keeps the library's scope and card shape.
        if (kind === 'person' && target) return router.push({ pathname: '/person', params: { id: target, name: library.page.extras?.collections.find(card => card.id === target)?.name ?? '', library: id } });
        const collection = collectionDestination(arg);
        if (collection) return router.push(collectionRoute(id, collection.query, collection.target, collection.tab?.id ?? library.page.tabId ?? 'collections', collection.card));
        if (kind === 'directory' && target?.startsWith('vela-library-genre:')) {
          const genre = decodeURIComponent(target.slice('vela-library-genre:'.length));
          return router.setParams({ ...paramsOf(filteredBy(query, `genre|${genre}`)), view: 'library' });
        }
        return host.dispatch(action, arg);
      }
      case 'librarySort':
        return sorted(sortedBy(query, model, arg));
      case 'librarySortFlip':
        return sorted(flipped(query, model));
      case 'libraryFilter':
        if (arg.startsWith('tabQuery|')) return library.setSearch(arg.slice('tabQuery|'.length));
        if (arg.startsWith('liveFilter|')) return library.setLiveFilter(arg.slice('liveFilter|'.length));
        if (library.page.view === 'genres') return router.setParams({ ...paramsOf(filteredBy(query, arg)), view: 'library' });
        return view(filteredBy(query, arg));
      case 'libraryView':
        if (model?.tabs ? model.tabs.some(tab => tab.id === arg && ['recommended', 'library', 'collections', 'people', 'live', 'view'].includes(tab.kind)) : ['recommended', 'library', 'collections', 'genres'].includes(arg)) {
          router.setParams({ ...(library.page.facetTitle ? paramsOf({}) : {}), view: arg, collectionId: undefined, facetTitle: undefined, start: undefined });
          if (!inCollection && arg !== shown) remember?.(keptView(model?.tabs, arg) ? { view: arg, sort: query.sort, direction: query.direction } : undefined);
        }
        return;
      case 'libraryMore':
        return library.more();
      case 'moreRow':
        return library.moreRow(arg);
      case 'retry':
        return library.retry();
      default:
        return host.dispatch(action, arg);
    }
  };
  return {
    ...host,
    // The shell marks this library's destination as the section on show.
    env: { ...host.env, section: id, load: library.load, library: library.page, rowLoading: library.rowLoading },
    ...(library.page.view === 'live' ? { refresh: library.retry, refreshing: library.page.viewLoad === 'loading' } : {}),
    dispatch,
    href: host.href ? (action, arg) => {
      const collection = action === 'select' ? collectionDestination(arg) : undefined;
      return collection
        ? webHref(collectionHref(id, collection.query, collection.target, collection.tab?.id ?? library.page.tabId ?? 'collections', collection.card))
        : host.href?.(action, arg);
    } : undefined,
    loadMore: (on, entry) => (on === 'library' ? library.more() : on === 'row' ? library.moreRow(entry) : host.loadMore(on, entry)),
  };
}

/** libraryHost for one retained library section, with the same dispatch and loadMore for its life
 * and the same href until the app's own changes: they read the latest page when called. New
 * functions on each update made the whole page redraw (its tree compares host functions) whenever
 * any store value changed. */
export function libraryHostBuilder(): (host: SkinHost, id: string, query: LibraryQuery, library: LibraryState, remember?: RememberView) => SkinHost {
  let latest: SkinHost;
  let parent: SkinHost['href'], href: SkinHost['href'];
  const dispatch: SkinHost['dispatch'] = (action, arg) => latest.dispatch(action, arg);
  const loadMore: SkinHost['loadMore'] = (on, entry) => latest.loadMore(on, entry);
  return (host, id, query, library, remember) => {
    latest = libraryHost(host, id, query, library, remember);
    if (!href || host.href !== parent) { parent = host.href; href = (action, arg) => latest.href?.(action, arg); }
    return { ...latest, dispatch, href: latest.href ? href : undefined, loadMore };
  };
}

export function collectionHost(host: SkinHost, collection: CollectionState): SkinHost {
  const dispatch: SkinHost['dispatch'] = (action, arg) => {
    if (action === 'collectionMore') return collection.more();
    if (action === 'retry') return collection.retry();
    return host.dispatch(action, arg);
  };
  return {
    ...host,
    env: { ...host.env, load: collection.load, collection: collection.page },
    dispatch,
    loadMore: (on, entry) => (on === 'collection' ? collection.more() : host.loadMore(on, entry)),
  };
}
