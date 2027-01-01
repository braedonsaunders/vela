// One library page: its view (the URL's sort and filters) read from core's store when it is not
// held yet, what the page shows meanwhile, and its next page. Each view is kept in the store for
// the session, so a revisited view shows at once and paging continues where it stopped.
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { WATCHLIST_ID, libraryCardArtwork, libraryTabs, libraryKey, recommendationTab, recommendationTabWaits, refreshCards, refreshRows, settledPluginLevels, tabCard, type Card, type Choice, type CollectionPage, type LibraryExtras, type LibraryLiveModel, type LibraryQuery, type Row } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import type { Env } from '@vela/skin';
import { letterStripBuckets } from '@vela/skin/src/widgets/library/jump-model';
import type { LibraryPage } from '@vela/skin/src/widgets/library/model';
import { watchViewerVisibility } from '../data/viewer-visibility';
import { useSectionFocus } from '../section-focus';
import { asQueried, jumpIndexEligible, libraryAnswerQuery, queryForLibraryTab, rejectedSavedFilters, withoutLibraryFilters } from './library-query';
import { libraryExtras, noPart, viewPart, type Part } from './library-parts';

type CollectionsPart = Part<CollectionPage> & { firstPage?: CollectionPage };

export interface LibraryState {
  page: LibraryPage;
  query: LibraryQuery;
  setSearch(query: string): void;
  setLiveFilter(filter: string): void;
  load: Env['load'];
  /** Read the view's next page (the document's Show more, or its sentinel). */
  more(): void;
  rowLoading: string[];
  moreRow(id: string): void;
  /** Read the view again after a failure. */
  retry(): void;
  /** Start the results on show at the top again: the viewer chose the request already on show (a
   * sort picked again), which reads nothing and leaves the route as it was. */
  toTop(): void;
}

export function useLibraryPage(id: string, query: LibraryQuery, requestedView?: string, facetTitle?: string, remembered = false): LibraryState {
  const store = useVela();
  // The library list is published again once a server without declared tabs has been probed.
  const destinations = useVelaState(state => state.libraries.value);
  const declaredTabs = destinations?.find(library => library.id === id)?.tabs;
  const canRecommend = store.catalogue.libraryRecommendationsAvailable;
  const canJump = store.catalogue.libraryJumpIndexAvailable;
  const liveAvailable = useVelaState(state => state.home.value?.libraryLiveAvailable ?? false);
  const progressRevision = useVelaState(state => state.home.progressRevision);
  const revision = useVelaState(state => state.auth.revision);
  const feedback = useVelaState(state => state.titleFeedback);
  // Changes that can alter which titles a held view lists: feedback everywhere, membership on the watchlist.
  const changes = useVelaState(state => state.titleFeedback.revision + (id === WATCHLIST_ID ? state.watchlist.revision : 0));
  const focused = useSectionFocus() ?? true;
  const initialKey = libraryKey(id, query);
  const initial = useVelaState(state => state.library[initialKey]);
  const earlier = useMemo(() => Object.values(store.getState().library)
    .find(view => view.value?.id === id)?.value, [store, id, initial]);
  const tabs = libraryTabs((initial?.value ?? earlier)?.tabs ?? (id === WATCHLIST_ID ? [] : remembered ? declaredTabs : undefined))?.filter(tab => tab.kind !== 'live' || liveAvailable);
  const selectedTab = tabs?.find(tab => tab.id === requestedView) ?? tabs?.[0];
  const collectionTab = (selectedTab?.kind === 'collections' || selectedTab?.kind === 'people') ? selectedTab.id : undefined;
  const liveTab = selectedTab?.kind === 'live' ? selectedTab.id : undefined;
  // A Smart View, or a library tab listing one level (Albums, Tracks; docs/media-kinds.md), is read by its tab.
  const viewTab = selectedTab?.kind === 'view' || (selectedTab?.kind === 'library' && selectedTab.level) ? selectedTab : undefined;
  const [searchState, setSearchState] = useState({ tab: '', value: '' });
  const [topRequest, setTopRequest] = useState(0);
  const toTop = useCallback(() => setTopRequest(value => value + 1), []);
  const searchKey = `${id}:${collectionTab ?? liveTab ?? viewTab?.id ?? ''}`;
  const tabQuery = searchState.tab === searchKey ? searchState.value : '';
  const setSearch = useCallback((value: string) => setSearchState({ tab: searchKey, value: value.trim().slice(0, liveTab ? 256 : 100) }), [searchKey, liveTab]);
  if (searchState.tab !== searchKey) setSearchState({ tab: searchKey, value: '' });
  const requestedQuery = useMemo(() => queryForLibraryTab(query, viewTab, tabQuery), [query, viewTab, tabQuery]);
  const requestedKey = libraryKey(id, requestedQuery);
  const fallback = useVelaState(state => remembered && rejectedSavedFilters(state.library[requestedKey]));
  const browseQuery = useMemo(() => fallback ? withoutLibraryFilters(requestedQuery) : requestedQuery, [fallback, requestedQuery]);
  const effectiveQuery = useMemo(() => fallback ? withoutLibraryFilters(query) : query, [fallback, query]);
  const key = libraryKey(id, browseQuery);
  const current = useVelaState(state => state.library[key]);
  const missing = current === undefined;
  const kind = current?.value?.kind;
  const view = tabs ? selectedTab?.kind ?? 'library' : requestedView === 'library' || requestedView === 'recommended' || requestedView === 'collections' || requestedView === 'genres'
    ? requestedView : canRecommend ? 'recommended' : 'library';
  // What the view on show reads beyond the library's items: Recommended its rows, a Collections or
  // people tab its collections, Genres its genres. A slow or failed part never holds back a view
  // that does not show it, and nothing is read for a view that is not on show.
  const shows = facetTitle ? 'library' : view;
  // A recommended tab past the first has its own rows when the server answers tab rows; each is
  // read and held under its own key (core's recommendationTab), the first sharing the library's.
  // Followed from bootstrap, so a page opened straight from its address draws again once the
  // server has said what it answers; a later recommended tab waits for it rather than read untabbed.
  const homeLevels = useVelaState(state => state.home.value?.pluginLevels);
  const homeFailed = useVelaState(state => state.home.load === 'failed' && !state.home.value);
  const levels = settledPluginLevels(homeLevels, homeFailed, () => store.catalogue.pluginLevels());
  const rowsWait = shows === 'recommended' && recommendationTabWaits(tabs, selectedTab?.id, levels);
  const rowsTab = shows === 'recommended' ? recommendationTab(tabs, selectedTab?.id, levels?.tabRows ?? false) : undefined;
  // A waiting tab has a key of its own, so it never shows the library's held rows under its name.
  const rowsKey = `${id}|${rowsWait ? '\u0000wait' : rowsTab ?? ''}|${revision}`;
  const collectionsKey = `${id}|${revision}|${collectionTab ?? ''}|${tabQuery}`;
  const genresKey = `${id}|${revision}`;
  const needRows = canRecommend && shows === 'recommended' && !rowsWait;
  const needCollections = canRecommend && (shows === 'collections' || shows === 'people');
  const needGenres = canRecommend && shows === 'genres';
  const [rowsAttempt, setRowsAttempt] = useState(0);
  const [collectionsAttempt, setCollectionsAttempt] = useState(0);
  const [genresAttempt, setGenresAttempt] = useState(0);
  const [rowLoading, setRowLoading] = useState<string[]>([]);
  /** The last quiet re-read of the recommendations on show, so an unchanged answer is not read again on every return. */
  const checked = useRef('');
  const [liveFilterState, setLiveFilterState] = useState({ tab: '', value: '' });
  const liveFilter = liveFilterState.tab === searchKey ? liveFilterState.value : '';
  const setLiveFilter = useCallback((value: string) => setLiveFilterState({ tab: searchKey, value: value.slice(0, 128) }), [searchKey]);
  const liveGeneration = useRef(0);
  const [liveAttempt, setLiveAttempt] = useState(0);
  const [liveState, setLiveState] = useState<{ key: string; loading: boolean; failed: boolean; moreLoading?: boolean; items: Card[]; filters: LibraryLiveModel['filters']; cursor: string }>({ key: '', loading: false, failed: false, items: [], filters: [], cursor: '' });
  // A section drawn again (Android releases hidden ones) or prefetched starts from the session's
  // last answer for each part, and refreshes its recommendations quietly if progress moved since.
  const [rows, setRows] = useState<Part<Row[]>>(() => {
    const cached = rowsWait ? undefined : store.catalogue.cachedLibraryRecommendations(id, rowsTab);
    return cached ? { key: rowsKey, load: 'ready', attempt: 0, value: cached.value, progressRevision: cached.progressRevision } : noPart;
  });
  const [collections, setCollections] = useState<CollectionsPart>(() => {
    const cached = store.catalogue.cachedLibraryCollections(id, collectionTab, tabQuery);
    return cached ? { key: collectionsKey, load: 'ready', attempt: 0, value: cached, firstPage: cached } : noPart;
  });
  const [genres, setGenres] = useState<Part<Choice[]>>(() => {
    const cached = store.catalogue.cachedLibraryGenres(id);
    return cached ? { key: genresKey, load: 'ready', attempt: 0, value: cached } : noPart;
  });
  // The store drops a library's index when the server refuses a jump by key; the letters follow it.
  const heldJump = useSyncExternalStore(store.catalogue.subscribeParts, () => store.catalogue.cachedLibraryJumpIndex(id, browseQuery.tab));

  // The Live read the tab's current search and filter ask for.
  const liveKey = `${id}:${liveTab}:${tabQuery}:${liveFilter}:${revision}:${liveAttempt}`;
  useEffect(() => {
    if (!id || !liveTab || !focused || !kind) return;
    const key = liveKey;
    if (liveState.key === key && !liveState.loading) {
      if (liveState.moreLoading) setLiveState(previous => ({ ...previous, moreLoading: false }));
      return;
    }
    let active = true;
    const leave = new AbortController();
    liveGeneration.current++;
    setLiveState({ key, loading: true, failed: false, items: [], filters: [], cursor: '' });
    void store.catalogue.libraryLive(id, liveTab, tabQuery, liveFilter, undefined, leave.signal).then(value => {
      if (active) setLiveState({ key, loading: false, failed: false, items: value.items, filters: value.filters, cursor: value.cursor });
    }).catch(() => { if (active) setLiveState({ key, loading: false, failed: true, items: [], filters: [], cursor: '' }); });
    return () => { active = false; leave.abort(); liveGeneration.current++; };
    // A completed response is retained across reconnects. Only a new request input starts a read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, id, liveTab, tabQuery, liveFilter, revision, liveAttempt, focused, kind]);

  // Recommendations: read while Recommended is on show, and again quietly when progress moves.
  useEffect(() => {
    if (!id || !kind || !focused || !needRows) return;
    const check = `${rowsKey}|${progressRevision}`;
    let held = rows.key === rowsKey && rows.load === 'ready' ? rows.value : undefined;
    let heldRevision = rows.progressRevision;
    if (!held) {
      const cached = store.catalogue.cachedLibraryRecommendations(id, rowsTab);
      if (cached) {
        held = cached.value;
        heldRevision = cached.progressRevision;
        setRows({ key: rowsKey, load: 'ready', attempt: rowsAttempt, value: cached.value, progressRevision: cached.progressRevision });
      }
    }
    if (held && (heldRevision === progressRevision || checked.current === check)) return;
    let active = true;
    if (held) {
      // A progress read updates the cards in place, including when paging finishes during the read.
      void store.catalogue.refreshLibraryRecommendations(id, kind, rowsTab, true).then(value => {
        if (!active || !value) return;
        checked.current = check;
        startTransition(() => setRows(previous => {
          if (previous.key !== rowsKey || !previous.value) return previous;
          const next = refreshRows(previous.value, value);
          return next === previous.value ? previous : { ...previous, value: next, progressRevision };
        }));
      }).catch(() => {});
      return () => { active = false; };
    }
    const leave = new AbortController();
    setRows({ key: rowsKey, load: 'loading', attempt: rowsAttempt, progressRevision });
    void store.catalogue.libraryRecommendations(id, kind, progressRevision > 0, rowsTab, leave.signal).then(value => {
      if (active) setRows({ key: rowsKey, load: 'ready', attempt: rowsAttempt, value: value ?? [], progressRevision });
    }).catch(() => {
      if (active) setRows({ key: rowsKey, load: 'failed', attempt: rowsAttempt, progressRevision });
    });
    return () => { active = false; leave.abort(); };
  }, [store, id, kind, rowsKey, rowsTab, needRows, progressRevision, focused, rowsAttempt]);

  // Focus names the surface for the next ambient lifecycle event. The watchlist follows Home's read, which says
  // whether its tab stays and has the page on show read itself again.
  useEffect(() => id === WATCHLIST_ID && focused ? store.ambient.show({ kind: 'home' }) : undefined, [store, id, focused]);
  useEffect(() => id && kind && focused && needRows
    ? store.ambient.show({ kind: 'library', id, library: kind, tab: rowsTab }) : undefined, [store, id, kind, focused, needRows, rowsTab]);
  const heldRows = useSyncExternalStore(store.catalogue.subscribeParts,
    () => needRows ? store.catalogue.cachedLibraryRecommendations(id, rowsTab)?.value : undefined);
  useEffect(() => {
    if (!heldRows) return;
    setRows(previous => {
      if (previous.key !== rowsKey || previous.load !== 'ready' || !previous.value) return previous;
      const value = refreshRows(previous.value, heldRows);
      return value === previous.value ? previous : { ...previous, value };
    });
  }, [heldRows, rowsKey]);

  // Read Collections and People when first shown, then revalidate on foreground events.
  useEffect(() => {
    if (!id || !kind || !focused || !needCollections) return;
    let refresh = collections.key === collectionsKey && collections.attempt !== collectionsAttempt;
    let reading = false;
    const leave = new AbortController();
    const stopWatching = watchViewerVisibility(away => {
      if (away || reading) return;
      reading = true;
      const cached = store.catalogue.cachedLibraryCollections(id, collectionTab, tabQuery);
      setCollections(previous => previous.key === collectionsKey && previous.load === 'ready' ? previous
        : cached ? { key: collectionsKey, load: 'ready', attempt: collectionsAttempt, value: cached, firstPage: cached }
        : { key: collectionsKey, load: 'loading', attempt: collectionsAttempt });
      void store.catalogue.libraryCollectionPage(id, collectionTab, tabQuery, refresh, leave.signal).then(value => {
        if (leave.signal.aborted) return;
        const firstPage = value ?? { items: [], cursor: '' };
        setCollections(previous => {
          if (previous.key !== collectionsKey || !previous.value) {
            return { key: collectionsKey, load: 'ready', attempt: collectionsAttempt, value: firstPage, firstPage };
          }
          if (previous.firstPage === firstPage && previous.attempt === collectionsAttempt) return previous;
          const sameFirstPage = previous.firstPage?.items.length === firstPage.items.length
            && firstPage.items.every((card, index) => card.id === previous.firstPage?.items[index]?.id);
          // A changed first page owns membership and ordering. Pages fetched from
          // the old prefix no longer describe the same collection list.
          if (!sameFirstPage || !firstPage.cursor && previous.value.items.length > firstPage.items.length) {
            return { key: collectionsKey, load: 'ready', attempt: collectionsAttempt, value: firstPage, firstPage };
          }
          const items = refreshCards(previous.value.items, firstPage.items);
          const cursor = !previous.moreLoading && previous.value.cursor === previous.firstPage?.cursor
            ? firstPage.cursor : previous.value.cursor;
          const value = items === previous.value.items && cursor === previous.value.cursor ? previous.value : { items, cursor };
          return { ...previous, attempt: collectionsAttempt, value, firstPage };
        });
      }).catch(() => {
        if (leave.signal.aborted) return;
        setCollections(previous => previous.key === collectionsKey && previous.load === 'ready' ? previous
          : { key: collectionsKey, load: 'failed', attempt: collectionsAttempt });
      }).finally(() => { reading = false; });
      refresh = false;
    });
    return () => { stopWatching(); leave.abort(); };
  }, [store, id, kind, collectionsKey, needCollections, collectionTab, tabQuery, focused, collectionsAttempt]);

  // Genres: read while the Genres view is on show, held for the session.
  useEffect(() => {
    if (!id || !kind || !focused || !needGenres) return;
    if (genres.key === genresKey && genres.attempt === genresAttempt && genres.load === 'ready') return;
    const refresh = genres.key === genresKey && genres.attempt !== genresAttempt;
    const cached = refresh ? undefined : store.catalogue.cachedLibraryGenres(id);
    if (cached) {
      setGenres({ key: genresKey, load: 'ready', attempt: genresAttempt, value: cached });
      return;
    }
    let active = true;
    const leave = new AbortController();
    setGenres({ key: genresKey, load: 'loading', attempt: genresAttempt });
    void store.catalogue.libraryGenreChoices(id, refresh, leave.signal).then(value => {
      if (active) setGenres({ key: genresKey, load: 'ready', attempt: genresAttempt, value: value ?? [] });
    }).catch(() => {
      if (active) setGenres({ key: genresKey, load: 'failed', attempt: genresAttempt });
    });
    return () => { active = false; leave.abort(); };
  }, [store, id, kind, genresKey, needGenres, focused, genresAttempt]);

  const rowsPart = rows.key === rowsKey ? rows : undefined;
  const collectionsPart = collections.key === collectionsKey ? collections : undefined;
  const genresPart = genres.key === genresKey ? genres : undefined;
  const nativeExtras = useMemo<LibraryExtras | undefined>(() => canRecommend ? libraryExtras(shows, rowsPart, collectionsPart, genresPart) : undefined,
    [canRecommend, shows, rowsPart, collectionsPart, genresPart]);
  const rawExtras = useMemo<LibraryExtras | undefined>(() => nativeExtras ? { ...nativeExtras, genres: nativeExtras.genres.length ? nativeExtras.genres : current?.value?.genres ?? [] } : (current?.value?.genres.length ? {
    recommendationsAvailable: false, collectionsAvailable: false, rows: [], collections: [], collectionCursor: '', genres: current.value.genres, failed: false,
  } : undefined), [nativeExtras, current?.value]);
  // The tab's own card (a Concerts tab's 16:9 video cards in a square Music library) over the library's.
  const libraryCard = (current?.value ?? earlier)?.presentation?.card;
  const card = selectedTab?.kind === 'live' ? undefined : tabCard(selectedTab, libraryCard, levels?.tabCards ?? false);
  const landscape = (card ?? libraryCard) === 'landscape';
  const extras = useMemo(() => {
    if (!rawExtras || !landscape && !feedback.hidden.size) return rawExtras;
    const rows = rawExtras.rows.map(row => {
      const items = row.items.filter(card => !feedback.hidden.has(card.id));
      return landscape ? { ...row, items: items.map(card => libraryCardArtwork(card, row.card ?? 'landscape')) }
        : items.length === row.items.length ? row : { ...row, items };
    });
    return { ...rawExtras, rows: rows.filter(row => row.items.length > 0 || row.surface) };
  }, [rawExtras, landscape, feedback.hidden]);
  const usableView = facetTitle ? 'library' : tabs ? view : view === 'recommended' && !canRecommend || view === 'collections' && !canRecommend || view === 'genres' && !extras?.genres.length ? 'library' : view;
  const layout = viewTab?.layout ?? 'grid';
  const jumpEligible = canJump && jumpIndexEligible(current?.value ?? earlier, browseQuery, { view: usableView, layout, facetTitle });

  const answerKey = libraryAnswerQuery(id, browseQuery);
  // An eligible visit or a new sort request can retry an unavailable index. The catalogue holds
  // usable answers and deduplicates reads, and answerKey excludes the current letter offset.
  useEffect(() => {
    if (!id || !focused || !jumpEligible) return;
    const leave = new AbortController();
    void store.catalogue.libraryJumpIndex(id, false, leave.signal, browseQuery.tab).catch(() => undefined);
    return () => leave.abort();
  }, [store, id, revision, jumpEligible, focused, answerKey, topRequest, browseQuery.tab]);

  // The changes the last read of a view began after; `read` marks one, and a view behind it is read again.
  const feedbackRead = useRef('');
  const read = `${revision}|${key}|${changes}`;
  useEffect(() => {
    if (!id || !focused || current?.value || current?.load === 'loading' || current?.load === 'failed') return;
    feedbackRead.current = read;
    void store.catalogue.library(id, browseQuery);
    // The key names the query; a session change empties the store, which reads it again.
  }, [store, id, key, missing, focused, browseQuery]);

  const loaded = !!current?.value;
  useEffect(() => {
    if (!focused || !changes || feedbackRead.current === read) return;
    if (usableView !== 'library' && usableView !== 'view') return;
    const held = store.getState().library[key]?.value;
    if (!held) return;
    feedbackRead.current = read;
    void store.catalogue.library(id, browseQuery, held.pages, true);
  }, [store, id, browseQuery, key, read, loaded, focused, changes, usableView]);

  const page = useMemo<LibraryPage>(() => {
    const held = current?.value;
    const extrasView = usableView === 'recommended' || usableView === 'collections' || usableView === 'people' || usableView === 'genres' && canRecommend;
    const part = extrasView ? viewPart(usableView, rowsPart, collectionsPart, genresPart) : undefined;
    const jumpBuckets = jumpEligible && heldJump && heldJump.length >= 2 ? heldJump : undefined;
    // While a new view is read, the library's last view stays on show under the new controls.
    return {
      model: (() => {
        const model = held ?? (earlier ? asQueried(earlier, browseQuery) : undefined);
        return model ? { ...model, genres: extras?.genres ?? model.genres,
          ...(card && card !== model.presentation?.card ? { presentation: { card }, ...(card === 'landscape' ? { items: model.items.map(item => libraryCardArtwork(item, card)) } : {}) } : {}),
          ...(usableView === 'live' ? { presentation: { card: selectedTab?.card ?? 'landscape' }, items: liveState.items, more: !!liveState.cursor, pages: 1 } : {}) } : model;
      })(),
      loading: !held && current?.load !== 'failed',
      moreLoading: usableView === 'live' ? !!liveState.moreLoading : (usableView === 'collections' || usableView === 'people') ? !!collectionsPart?.moreLoading : !!held && current?.load === 'loading',
      view: usableView,
      layout,
      viewLoad: usableView === 'live' ? liveState.failed ? 'failed' : liveState.loading ? 'loading' : 'ready'
        : !extrasView ? current?.load ?? 'idle'
        : part?.load ?? 'idle',
      tabId: selectedTab?.id,
      tabQuery,
      liveFilter,
      liveFilters: usableView === 'live' ? liveState.filters : undefined,
      facetTitle,
      canRecommend,
      liveAvailable,
      viewRequest: requestedView ?? '',
      extras,
      jumpBuckets,
      letterStrip: letterStripBuckets(jumpBuckets),
      // A window that loaded from the top instead of its jump shows where it really is.
      jumpStart: jumpEligible ? held ? held.startOffset : browseQuery.start : undefined,
      // Only for an answer on show, not while the window is read again (a letter picked again).
      jumpFellBack: held && current?.load !== 'loading' && (browseQuery.start ?? 0) > 0 && held.startOffset === undefined ? browseQuery.start : undefined,
      queryKey: answerKey,
      topRequest,
      // Only the reset reads this: viewLoad keeps reporting the earlier Live answer as before.
      liveAnswered: usableView !== 'live' || (liveState.key === liveKey && !liveState.loading),
      // Only the part the view shows: Recommended never waits on, or fails with, collections.
      extrasLoading: extrasView && (!part || part.load === 'idle' || part.load === 'loading'),
      extrasFailed: extrasView && (part?.load === 'failed' || !!part?.moreFailed),
    };
  }, [current, earlier, browseQuery, facetTitle, card, selectedTab?.id, selectedTab?.card, layout, usableView, requestedView, extras, rowsPart, collectionsPart, genresPart, canRecommend, liveAvailable, tabQuery, liveFilter, liveState, liveKey, jumpEligible, heldJump, answerKey, topRequest]);

  // Keep the loaded cards and their manual Show more action if a continuation fails.
  // The failed viewLoad stops the automatic fetch until the viewer retries.
  const failed = current?.load === 'failed' && !current.value?.items.length;
  const load: Env['load'] = failed ? 'failed' : page.model ? 'ready' : 'loading';

  const more = useCallback(() => {
    if (page.view === 'live' && liveTab && liveState.cursor && !liveState.moreLoading) {
      const cursor = liveState.cursor;
      const generation = liveGeneration.current;
      setLiveState(previous => ({ ...previous, moreLoading: true }));
      void store.catalogue.libraryLive(id, liveTab, tabQuery, liveFilter, cursor).then(value => setLiveState(previous => generation !== liveGeneration.current || previous.cursor !== cursor ? previous : {
        ...previous, moreLoading: false, items: [...previous.items, ...value.items], filters: value.filters, cursor: value.cursor,
      })).catch(() => setLiveState(previous => generation === liveGeneration.current ? { ...previous, moreLoading: false, failed: true } : previous));
      return;
    }
    if (page.view === 'collections' || page.view === 'people') {
      const cursor = collectionsPart?.value?.cursor;
      if (!cursor || collectionsPart.moreLoading || collectionsPart.moreFailed) return;
      const key = collectionsKey;
      const same = (previous: Part<CollectionPage>) => previous.key === key && previous.value?.cursor === cursor;
      setCollections(previous => same(previous) ? { ...previous, moreLoading: true } : previous);
      void store.catalogue.moreLibraryCollections(id, cursor, collectionTab, tabQuery).then(result => setCollections(previous => {
        if (!same(previous) || !previous.moreLoading || !previous.value) return previous;
        const seen = new Set(previous.value.items.map(card => card.id));
        const added = result.items.filter(card => !seen.has(card.id) && !!seen.add(card.id));
        return { ...previous, moreLoading: false, value: { items: [...previous.value.items, ...added], cursor: result.cursor } };
      })).catch(() => setCollections(previous => same(previous) && previous.moreLoading
        ? { ...previous, moreLoading: false, moreFailed: true } : previous));
      return;
    }
    if (page.view !== 'library' && page.view !== 'view') return;
    const held = current?.value;
    if (!held?.more || current?.load === 'loading') return;
    void store.catalogue.library(id, browseQuery, held.pages + 1);
  }, [store, id, browseQuery, current, page.view, collectionsPart, collectionsKey, collectionTab, tabQuery, liveTab, liveFilter, liveState]);

  const retry = useCallback(() => {
    if (page.view === 'live') {
      setLiveAttempt(value => value + 1);
      return;
    }
    if (page.view === 'recommended') setRowsAttempt(value => value + 1);
    else if (page.view === 'genres') setGenresAttempt(value => value + 1);
    else if (page.view === 'collections' || page.view === 'people') {
      // A page that failed to follow keeps what it shows and may page again; a failed first page is read again.
      if (collectionsPart?.moreFailed && collectionsPart.load === 'ready') setCollections(previous => ({ ...previous, moreFailed: false }));
      else setCollectionsAttempt(value => value + 1);
    }
    if (current?.load === 'failed' || page.view === 'library' || page.view === 'view') void store.catalogue.library(id, browseQuery, current?.value?.pages ?? 1);
  }, [store, id, browseQuery, current, page.view, collectionsPart]);

  const moreRow = useCallback((rowId: string) => {
    const row = rowsPart?.value?.find(item => item.id === rowId);
    if (!row?.nextCursor || rowLoading.includes(rowId)) return;
    const cursor = row.nextCursor;
    const key = rowsKey;
    setRowLoading(ids => [...ids, rowId]);
    void store.catalogue.moreLibraryRow(rowId, cursor, id).then(next => setRows(previous => {
      if (previous.key !== key || !previous.value) return previous;
      return { ...previous, value: previous.value.map(item => {
        if (item.id !== rowId || item.nextCursor !== cursor) return item;
        const seen = new Set(item.items.map(card => card.id));
        const added = next.items.filter(card => !seen.has(card.id) && !!seen.add(card.id));
        return { ...item, items: [...item.items, ...added], nextCursor: next.nextCursor, continuation: next.continuation };
      }) };
    })).catch(() => { /* The row keeps its cursor; the viewer can page again. */ })
      .finally(() => setRowLoading(ids => ids.filter(value => value !== rowId)));
  }, [store, id, rowsKey, rowsPart, rowLoading]);

  return useMemo(() => ({ page, query: effectiveQuery, load, more, rowLoading, moreRow, retry, toTop, setSearch, setLiveFilter }), [page, effectiveQuery, load, more, rowLoading, moreRow, retry, toTop, setSearch, setLiveFilter]);
}
