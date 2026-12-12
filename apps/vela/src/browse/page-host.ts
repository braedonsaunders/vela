// The host a library or collection page draws with: the app's host, with the page in the
// environment (its model, load state and section) and the page's own actions. Sorting and
// filtering set the route's parameters; paging and retrying read through core's store. Choices the
// viewer edits are handed to `remember`, so the library opens on them next time.
import { router } from '../router';
import { facetCollectionQuery, libraryFilters, watchStateFacet, type LibraryQuery, type LibraryViewChoice, type Row } from '@vela/core';
import type { SkinHost } from '@vela/skin';
import type { CollectionState } from './collection-page';
import type { LibraryState } from './library-page';
import { collectionHref, collectionRoute, filteredBy, flipped, paramsOf, sortedBy } from './library-query';
import { webHref } from '../action-href';

function view(query: LibraryQuery): void {
  router.setParams({ ...paramsOf(query), savedFilters: undefined });
}

/** Keeps the field the viewer edited in this library. */
export type RememberView = (change: LibraryViewChoice) => void;

export function libraryHost(host: SkinHost, id: string, query: LibraryQuery, library: LibraryState, remember?: RememberView): SkinHost {
  const { model: source } = library.page;
  const model = source && !host.env.favoritesAllowed ? {
    ...source, canFavorite: false, favoriteFilter: false,
    facets: source.facets?.filter(facet => watchStateFacet(facet.id) !== 'favorite'),
  } : source;
  // A collection's page opened from the library (or a collection link) keeps nothing: its sort and
  // its heading's Back belong to that collection.
  const inCollection = !!library.page.facetTitle || !!query.collectionId;
  // A Smart View (or a tab listing one level) reads with its own sort or direction over the route's.
  const tab = model?.tabs?.find(candidate => candidate.id === library.page.tabId);
  const own = !query.collectionId && (tab?.kind === 'view' || (tab?.kind === 'library' && tab.level)) ? tab : undefined;
  // Kept when the sort or direction on show changes, and when the viewer picks a sort or direction
  // even if it is the one on show (a link can show another over a saved one), unless the tab fixes
  // the field picked: a Smart View's own sort or direction stays on show, so that pick is not kept.
  const sorted = (next: LibraryQuery, picked?: 'sort' | 'direction') => {
    const sort = own?.sort ?? next.sort;
    const direction = own?.direction ?? next.direction;
    const pick = picked === 'sort' ? !own?.sort : picked === 'direction' && !own?.direction;
    const changed = next !== query && (!model || pick || sort !== model.sort || (!!direction && direction !== model.direction));
    if (changed && !inCollection) remember?.({ sort: next.sort, direction: next.direction });
    view(next);
  };
  const collectionDestination = (arg: string) => {
    const [target, kind] = arg.split('|');
    if (kind !== 'collection' || !target) return undefined;
    const tab = model?.tabs?.find(candidate => candidate.id === library.page.tabId);
    const facetQuery = tab ? facetCollectionQuery(target, tab) : undefined;
    if (!model?.canCollectionId && !facetQuery) return undefined;
    const card = library.page.extras?.collections.find(candidate => candidate.id === target);
    return { target, tab, query: facetQuery ?? { collectionId: target }, card };
  };
  const rowDestination = (row: Row) => {
    const [path, search] = row.seeAll?.href.split('?') ?? [];
    if (path !== `/vela/v0/libraries/${encodeURIComponent(id)}/items`) return;
    const collectionId = new URLSearchParams(search).get('collectionId');
    if (!collectionId) return;
    return { query: { collectionId }, view: library.page.tabId ?? 'recommended', card: { name: row.name, facts: '' } };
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
          return router.setParams({ ...paramsOf({ sort: query.sort, direction: query.direction, genre }), savedFilters: undefined, view: 'library' });
        }
        return host.dispatch(action, arg);
      }
      case 'librarySort':
        return sorted(sortedBy(query, model, arg), 'sort');
      case 'librarySortFlip':
        return sorted(flipped(query, model, arg), arg ? 'direction' : undefined);
      case 'libraryFilter': {
        if (arg.startsWith('tabQuery|')) return library.setSearch(arg.slice('tabQuery|'.length));
        if (arg.startsWith('liveFilter|')) return library.setLiveFilter(arg.slice('liveFilter|'.length));
        // The letter a jump that fell back to the top asked for: read the window again to start there.
        if (arg.startsWith('start|') && library.page.jumpFellBack && filteredBy(query, arg).start === query.start) return library.retry();
        const next = filteredBy(query, arg);
        const filters = libraryFilters(next);
        // Only an actual browse-filter edit replaces the saved selection. A collection's
        // locked scope, a typed search and an alphabet jump belong to the current URL.
        if (!inCollection && JSON.stringify(filters) !== JSON.stringify(libraryFilters(query))) remember?.({ filters });
        if (library.page.view === 'genres') return router.setParams({ ...paramsOf(next), savedFilters: undefined, view: 'library' });
        return view(next);
      }
      case 'libraryView':
        // A tab pressed is kept even when it is the one on show (a link can show another than the saved one).
        if (model?.tabs ? model.tabs.some(tab => tab.id === arg && ['recommended', 'library', 'collections', 'people', 'live', 'view'].includes(tab.kind)) : ['recommended', 'library', 'collections', 'genres'].includes(arg)) {
          router.setParams({ ...(library.page.facetTitle ? { ...paramsOf({}), savedFilters: undefined } : {}), view: arg, collectionId: undefined, facetTitle: undefined, start: undefined });
          if (!inCollection) remember?.({ view: arg });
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
    env: { ...host.env, section: id, load: library.load, library: model === source ? library.page : { ...library.page, model }, rowLoading: library.rowLoading },
    ...(library.page.view === 'live' ? { refresh: library.retry, refreshing: library.page.viewLoad === 'loading' } : {}),
    dispatch,
    href: host.href ? (action, arg) => {
      const collection = action === 'select' ? collectionDestination(arg) : undefined;
      return collection
        ? webHref(collectionHref(id, collection.query, collection.target, collection.tab?.id ?? library.page.tabId ?? 'collections', collection.card))
        : host.href?.(action, arg);
    } : undefined,
    openRow: host.openRow ? row => {
      const target = rowDestination(row);
      if (target) router.push(collectionRoute(id, target.query, target.query.collectionId, target.view, target.card));
      else host.openRow?.(row);
    } : undefined,
    rowHref: host.rowHref ? row => {
      const target = rowDestination(row);
      return target ? webHref(collectionHref(id, target.query, target.query.collectionId, target.view, target.card)) : host.rowHref?.(row) ?? '';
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
  const openRow: SkinHost['openRow'] = row => latest.openRow?.(row);
  const rowHref: SkinHost['rowHref'] = row => latest.rowHref?.(row) ?? '';
  return (host, id, query, library, remember) => {
    latest = libraryHost(host, id, query, library, remember);
    if (!href || host.href !== parent) { parent = host.href; href = (action, arg) => latest.href?.(action, arg); }
    return { ...latest, dispatch, href: latest.href ? href : undefined, loadMore,
      openRow: latest.openRow ? openRow : undefined, rowHref: latest.rowHref ? rowHref : undefined };
  };
}

export function collectionHost(host: SkinHost, collection: CollectionState): SkinHost {
  const gridId = collection.page.rowsPage?.gridId;
  const dispatch: SkinHost['dispatch'] = (action, arg) => {
    if (action === 'collectionSeeAll' && gridId) {
      return router.push({ pathname: '/collection/[id]', params: { id: gridId, grid: '1' } });
    }
    if (action === 'collectionMore') return collection.more();
    if (action === 'retry') return collection.retry();
    return host.dispatch(action, arg);
  };
  return {
    ...host,
    env: { ...host.env, load: collection.load, collection: collection.page },
    // Layout rows belong to this page and have no standalone row endpoint.
    openRow: collection.page.rowsPage ? undefined : host.openRow,
    dispatch,
    href: host.href ? (action, arg) => action === 'collectionSeeAll' && gridId
      ? webHref(`/collection/${encodeURIComponent(gridId)}?grid=1`) : host.href?.(action, arg) : undefined,
    loadMore: (on, entry) => (on === 'collection' ? collection.more() : host.loadMore(on, entry)),
  };
}
