// What a document's presses do. Navigation goes through expo-router; data goes through the core
// store; view state through the view-state hook. An action this app does not carry out yet is
// logged, never silently swallowed.
import { router } from './router';
import { isLiveDestination } from './navigation';
import { useCallback, useMemo } from 'react';
import { msg, opensMediaPage, type Vela as Store } from '@vela/core';
import { page, type SkinHost } from '@vela/skin';
import { liveAction, requestGuideTop, type LiveController } from '@vela/skin/src/widgets/guide';
import type { Action } from '../../../packages/protocol/skin';
import { COLLECTION_KINDS, openCollection, openHit, openLibrary, playExtra, switchSection } from './browse/open';
import { libraryOpenParams } from './browse/library-query';
import type { ViewState } from './view-state';

import { playParams } from './play-action';
import { openMediaTitle } from './media/actions';
import { isTitleNavigation, noteTitleNavigation } from './title-origin';
import { closeModal } from './modal-motion';
import { seasonByKey } from './detail-season';
import { systemSearch } from '@vela/skin/src/widgets/search/system-search';
import { guidedTvFocus } from '@vela/skin/src/tv-focus';
import { confirmAction } from '@vela/skin/src/widgets/common/confirm';
import { clientLaunchParentOrigin } from './data/platform';

const TITLE_KINDS = ['', 'movie', 'show', 'season', 'episode'];

/** Where a press came from: the route and its entry (a title's ID). */
export interface Place {
  route: string;
  entry: string;
  library?: string;
}

export interface Dispatcher {
  dispatch(place: Place, action: Action, arg: string): void;
  loadMore: SkinHost['loadMore'];
}

interface Context {
  store: Store;
  view: ViewState;
  live: LiveController | null;
  /** Open the appearance picker. */
  openPicker(): void;
  toggleExitConfirmation(): void;
  openAddToPlaylist(titleId: string, titleKind?: string): void;
  setQuery(query: string): void;
  /** Add a channel to multiview and show it; null where the server has no live TV. */
  multiview: ((channelId?: string) => void) | null;
}

const run = (go: () => void) => go();

function notYet(action: string, arg: string): void {
  console.info(`Vela: ${action} ${arg} is not carried out yet`);
}

export function useDispatcher({ store, view, live, openPicker, toggleExitConfirmation, openAddToPlaylist, setQuery, multiview }: Context): Dispatcher {
  const { setHeroIndex, setFlag, toggleFlag, onlyFlag, resetFlags } = view;
  const actions = useMemo(() => ({ setHeroIndex, setFlag, toggleFlag, onlyFlag, resetFlags }), [setHeroIndex, setFlag, toggleFlag, onlyFlag, resetFlags]);
  const loadMore = useCallback<SkinHost['loadMore']>((on, id) => {
    if (on === 'row') void store.home.rowItems(id);
    else if (on === 'home') void store.home.moreRows();
    else if (on === 'collection' && id) void store.catalogue.collection(id, true);
    // A library page reads its own next page (browse/page-host.ts); elsewhere there is none.
  }, [store]);

  const select = useCallback((place: Place, arg: string) => {
    const [id = '', kind = '', receipt = '', showId = '', ...row] = arg.split('|');
    if (receipt) void store.receipts.record(receipt, 'selected');
    const library = place.route === 'library' ? place.entry : place.library ?? '';
    const openTitle = (target: string, parent = '') => {
      noteTitleNavigation(target);
      router.push({ pathname: '/title/[id]', params: { id: target, library, ...(parent ? { parent } : {}) } });
    };
    if (kind === 'season' && id) {
      if (!id.startsWith('@number:')) return openTitle(id, showId);
      if (showId) {
        const openSeason = () => openTitle(seasonByKey(store.getState().titles[showId]?.value, id)?.id ?? showId, showId);
        if (store.getState().titles[showId]?.value) return openSeason();
        void store.catalogue.title(showId).then(openSeason);
      }
    }
    else if (kind === 'channel') router.push({ pathname: '/live', params: { ch: id } });
    else if (id && opensMediaPage(kind)) openMediaTitle(id, kind, place.route === 'library' ? place.entry : place.library);
    else if (id && COLLECTION_KINDS.includes(kind)) openCollection(id, kind, place.route === 'home' && kind === 'collection' ? row.join('|') : undefined);
    else if (id && TITLE_KINDS.includes(kind)) {
      openTitle(id);
    }
    else notYet('select', arg);
  }, [store]);

  const retry = useCallback((place: Place) => {
    if (place.route === 'title') void store.catalogue.title(place.entry, true);
    else if (store.getState().search.query.trim()) store.search.setQuery(store.getState().search.query);
    else if (place.route === 'home' && store.getState().home.load === 'loading') void store.home.retry();
    else void store.home.load();
  }, [store]);

  const dispatch = useCallback((place: Place, action: Action, arg: string) => {
    if (liveAction(live, action, arg, () => router.push('/live'))) return;
    switch (action) {
      case 'multiview':
        return multiview?.(arg || undefined);
      case 'select':
        return select(place, arg);
      case 'person':
        if (place.entry && arg) return router.push({ pathname: '/person', params: { title: place.entry, name: arg, library: place.library ?? '' } });
        return;
      case 'play':
        if (arg) {
          const params = playParams(arg);
          const title = store.getState().titles[params.id]?.value;
          if (title?.playTarget === `${params.id}|app`) {
            const restart = !!title.clientResume && arg === `${title.playTarget}|restart`;
            const open = () => {
              if (place.route === 'title' && place.entry === params.id) {
                store.catalogue.claimClientAppPreparation(params.id, clientLaunchParentOrigin());
              }
              router.navigate({ pathname: '/play/app/[id]', params: { id: params.id, ...(restart ? { restart: '1' } : {}) } });
            };
            if (restart) {
              void confirmAction(msg('ui.startOver'), msg('detail.clientResumeStartOver'), msg('ui.startOver'))
                .then(confirmed => { if (confirmed) open(); });
            } else open();
          } else {
            router.navigate({ pathname: '/watch/[id]', params });
          }
        }
        return;
      case 'pickHero':
        return actions.setHeroIndex(Number(arg) || 0);
      case 'home':
        actions.resetFlags();
        store.search.clear();
        return switchSection(options => router.dismissTo('/', options));
      case 'back':
      case 'close':
        if (action === 'close' && arg) return actions.setFlag(arg, false);
        // A title or person page leaves with its modal's exit motion (modal-motion.ts).
        return (place.route === 'title' || place.route === 'person' ? closeModal : run)(() => {
          if (place.route === 'title' && !isTitleNavigation(place.entry)) {
            if (place.library) return router.replace({ pathname: '/library/[id]', params: { id: place.library, ...libraryOpenParams(store, place.library) } });
            return router.replace('/');
          }
          if (router.canGoBack()) router.back();
          else router.replace('/');
        });
      case 'toggle':
        if (arg === 'trailer-previews') return store.playerSettings.setTrailerPreviews(!store.getState().playerSettings.trailerPreviews);
        return actions.toggleFlag(arg);
      case 'open':
        return actions.setFlag(arg, true);
      case 'only':
        return actions.onlyFlag(arg);
      case 'reset':
        return actions.resetFlags();
      case 'clearSearch':
        return setQuery('');
      case 'search':
      case 'focusSearch':
        // Apple TV searches on the system's search screen, from wherever Search was pressed.
        if (systemSearch()) {
          if (place.route !== 'search') router.push('/search');
          return;
        }
        // Home reveals its search field before handing focus to the keyboard.
        actions.setFlag('focus-search-on-home', true);
        if (place.route !== 'home') return router.dismissTo('/');
        return;
      case 'searchScope': return store.search.setAll(arg === 'all');
      case 'searchServerPage': return store.search.serverPage(arg);
      case 'openSearchResult':
        return void store.search.openResult(arg, card => select(place, [card.id, card.kind, '', card.showId ?? ''].join('|')));
      case 'searchLibrary': return store.search.setOptions({ library: arg || undefined });
      case 'searchSort': return store.search.setOptions({ sort: (arg || undefined) as import('../../../packages/protocol/types').SearchSort | undefined });
      case 'searchDirection': return store.search.setOptions({ direction: arg as import('../../../packages/protocol/types').SearchDirection });
      case 'searchKind': return store.search.setOptions({ kind: (arg || undefined) as import('../../../packages/protocol/types').SearchKind | undefined });
      // One list: its next page comes from the lane it shows, whichever lane an older document names.
      case 'searchMore': return store.search.more();
      case 'retryDescriptive':
        return store.search.retryDescriptive();
      case 'pageNext':
        return page(arg, 1);
      case 'pagePrev':
        return page(arg, -1);
      case 'moreRow':
        return arg ? loadMore('row', arg) : loadMore('home', '');
      case 'collectionMore':
        return loadMore('collection', arg);
      case 'libraryMore':
        return loadMore('library', arg);
      case 'live':
        actions.resetFlags();
        // The Live TV destination pressed again over the guide takes the guide back to the top.
        if (place.route === 'live' && requestGuideTop()) return;
        return switchSection(options => router.push('/live', options));
      case 'library':
        actions.resetFlags();
        if (place.route === 'live' && isLiveDestination(store.getState().libraries.value, arg) && requestGuideTop()) return;
        return openLibrary(store, arg, place.route);
      case 'openDiscMenu': {
        const [id, versionId] = arg.split('|');
        if (id) router.push({ pathname: '/disc/[id]', params: { id, versionId } });
        return;
      }
      case 'playExtra':
        return playExtra(arg);
      case 'openHit':
        return openHit(store, arg);
      case 'toggleExitConfirmation':
        return toggleExitConfirmation();
      case 'openPicker':
        if (guidedTvFocus()) actions.setFlag('menu', false);
        return openPicker();
      case 'switchProfile':
        actions.resetFlags();
        if (store.getState().auth.serverKind === 'silo') void store.auth.openViewerProfiles();
        else void store.auth.startPlexProfileSwitch();
        return;
      case 'playlists':
        if (!store.getState().ownerFeatures.playlistsAvailable) return;
        actions.resetFlags();
        return router.push('/playlists');
      case 'manageLibraries':
        actions.resetFlags();
        return router.push('/libraries');
      case 'downloads':
        actions.resetFlags();
        return router.push('/downloads');
      case 'addServer':
        actions.resetFlags();
        return router.push('/connect');
      case 'addToPlaylist': {
        if (!store.getState().ownerFeatures.playlistsAvailable) return;
        const [titleId, titleKind] = arg.split('|');
        if (titleId) openAddToPlaylist(titleId, titleKind || undefined);
        return;
      }
      case 'signOut':
        void (async () => {
          // Signing out deletes this viewer's downloads on this device: ask first when there are any.
          const count = store.getState().downloads.items.length;
          if (count && !await confirmAction('Sign out?', count === 1
            ? 'Your download on this device will be deleted.'
            : `Your ${count} downloads on this device will be deleted.`, 'Sign out')) return;
          await store.auth.signOut();
        })();
        return;
      case 'retry':
        return retry(place);
      default:
        notYet(action, arg);
    }
  }, [store, actions, live, select, retry, loadMore, openPicker, toggleExitConfirmation, openAddToPlaylist, setQuery, multiview]);

  return { dispatch, loadMore };
}
