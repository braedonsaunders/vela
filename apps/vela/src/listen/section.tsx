// A library whose experience is 'listen' opens as the listen experience: its built-in shell and page
// documents (ExperienceView), given the app's router, player, the card menu and the playlist drawer,
// worded for what the library holds (music, audiobooks, podcasts). The page in view lives in the
// address (`?m=`).
import { router } from '../router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { audioCardsOf, isUnreleased, likedTitleIds, setTitleLiked, type Card } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import type { SkinHost } from '@vela/skin';
import { TrackedHost } from '@vela/skin/src/host';
import { CardContextMenu } from '@vela/skin/src/widgets/card-context-menu';
import { useRefreshOwnerFeaturesOnOpen } from '@vela/skin/src/owner-features';
import { MusicContext, placeOf, type MusicApp, type MusicMenuRequest } from '@vela/skin/src/blocks/listen/app';
import { parsePlace, placeParam, type MusicPlace } from '@vela/skin/src/blocks/listen/place';
import { PlaylistDrawer, type PlaylistDrawerRequest } from '@vela/skin/src/blocks/listen/playlist-drawer';
import { listenFrom, listeningOf } from '@vela/skin/src/blocks/listen/listening';
import { forgetSearch, readRecent, rememberSearch } from '@vela/skin/src/blocks/listen/search-results';
import { preferences } from '../data/preferences';
import { useVela } from '../vela';
import { ListenKeys, useListenBack } from './keys';
import { ExperienceView } from '@vela/skin/src/screen/experience';
import { addressOfPlace, placeOfAddress, type ExperiencePlace } from '@vela/skin/src/screen/experience-route';
import type { ScreenStateHandle } from '@vela/skin/src/screen/host';
import { useAppScreenActions } from '../screen-actions';
import { useSectionFocus } from '../section-focus';
import { isTvFocus } from '@vela/skin/src/tv-focus';

/** Titles the audio app opens in place: its roles (and the card kinds media titles carry). */
const OPENS_IN_PLACE = ['artist', 'album', 'track', 'season', 'show', 'audiobook', 'part', 'series', 'episode', 'podcast', 'podcastEpisode'];

export function ListenSection({ libraryId, address }: { libraryId: string; address: { m?: string; id?: string } }) {
  const { at, routeParams, routePlace } = useMemo(() => {
    const { m, id: _library, ...rest } = address;
    return { at: m, routeParams: rest, routePlace: placeOfAddress(m, rest) };
    // Address values are stable even when the router returns a fresh params object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(address)]);
  const vela = useVela();
  const store = vela.store;
  const base = vela.host('library', libraryId);
  // The place is read from the address on every draw; the same address must give the same place,
  // or every tile of the page draws again whenever the app's shell does.
  const place = useMemo(() => parsePlace(at), [at]);
  const focused = useSectionFocus() ?? true;
  useRefreshOwnerFeaturesOnOpen(focused && place.kind === 'title' ? place.id : undefined);
  const listening = listeningOf(useVelaState(state => state.libraries.value?.find(library => library.id === libraryId)?.media));
  const [menu, setMenu] = useState<MusicMenuRequest | null>(null);
  const { playlistsAvailable, favoritesAllowed } = useVelaState(state => state.ownerFeatures);
  const [drawer, setDrawer] = useState<PlaylistDrawerRequest | null>(null);
  const [likes, setLikes] = useState<Record<string, boolean>>({});
  // Recent searches are this library's on this server for this viewer, kept on this device.
  const searchesKey = useVelaState(state => `music.recentSearches.${state.servers.selectedId}.${state.auth.viewerId || state.auth.viewer}.${libraryId}`);
  const [searches, setSearches] = useState<string[]>(() => readRecent(preferences.get(searchesKey)));
  useEffect(() => { setSearches(readRecent(preferences.get(searchesKey))); }, [searchesKey]);
  const keepSearches = useCallback((change: (list: string[]) => string[]) => setSearches(list => {
    const next = change(list);
    preferences.set(searchesKey, JSON.stringify(next));
    return next;
  }), [searchesKey]);
  const favorites = useVelaState(state => state.collections);
  const roleLists = useVelaState(state => state.music.liked);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const likedIds = useMemo(() => likedTitleIds(store.getState()), [store, favorites, roleLists]);

  // One like or unlike, from a heart, Follow or a card's menu: the hearts change at once, the
  // title leaves Liked Songs and Your Library at once (the store's optimistic watch change), and
  // the lists that show it read again. A refusal puts the heart back and rejects.
  const setLike = useCallback((card: Card, on: boolean): Promise<void> => {
    setLikes(current => ({ ...current, [card.id]: on }));
    return setTitleLiked(store, card, on)
      .then(() => undefined, (error: unknown) => {
        setLikes(current => ({ ...current, [card.id]: !on }));
        throw error;
      });
  }, [store]);

  const go = useCallback((next: MusicPlace) => {
    router.push({ pathname: '/library/[id]', params: { id: libraryId, m: placeParam(next) } });
  }, [libraryId]);
  const searching = place.kind === 'search';
  useListenBack({
    active: focused, searching,
    toHome: () => router.replace({ pathname: '/library/[id]', params: { id: libraryId } }),
  });
  const music = useMemo<Omit<MusicApp, 'place'>>(() => ({
    libraryId,
    listening,
    go,
    play: (items: Card[], index: number, source, shuffle, positionSeconds, picked) => store.audio.play({ items, index: Math.max(0, index), source, shuffle, positionSeconds, picked }),
    playCard: (card: Card, shuffle?: boolean) => {
      if (isUnreleased(card.airDate)) return;
      const role = card.media?.role;
      const leaf = role === 'track' || role === 'episode' || role === 'part';
      const source = leaf ? undefined : { id: card.id, name: card.name, kind: card.kind === 'playlist' ? 'playlist' as const : 'title' as const };
      // A book resumes where the viewer left it (in the part under way), a show at its episode
      // under way, else its newest.
      void audioCardsOf(store, card).then(items => store.audio.play({ ...(role === 'show' || role === 'audiobook' ? listenFrom(card, items) : { items, index: 0 }), shuffle, source }));
    },
    menu: setMenu,
    toggle: () => store.audio.toggle(),
    drawer: setDrawer,
    like: (card: Card, on: boolean) => { void setLike(card, on).catch(() => undefined); },
    liked: (id: string) => likes[id] ?? likedIds.has(id),
    searches,
    noteSearch: (query: string) => keepSearches(list => rememberSearch(list, query)),
    dropSearch: (query?: string) => keepSearches(list => (query === undefined ? [] : forgetSearch(list, query))),
  }), [libraryId, listening, go, store, setLike, likes, likedIds, searches, keepSearches]);
  const app = useMemo(() => ({ ...music, place }), [music, place]);

  // The shell document's state: Q toggles its queue panel (the wide shell's; Sound closes).
  const shell = useRef<ScreenStateHandle | null>(null);
  const keysApp = useMemo(() => ({
    listening, searching, search: () => go({ kind: 'search' }), like: app.like, liked: app.liked,
    toggleQueue: () => shell.current?.toggle('queue', { clear: ['sound'] }),
  }), [listening, searching, go, app]);

  // In the music app a title opens in place, not as the title page above it.
  const host = useMemo<SkinHost | null>(() => base ? {
    ...base,
    dispatch: (action: string, arg: string) => {
      if (action === 'select') {
        const [id = '', kind = ''] = arg.split('|');
        if (id && OPENS_IN_PLACE.includes(kind)) { go({ kind: 'title', id }); return; }
      }
      base.dispatch(action as never, arg);
    },
  } : null, [base, go]);
  const goPlace = useCallback((next: ExperiencePlace, options?: { replace?: boolean }) => {
    const { m, rest } = addressOfPlace(next);
    if (options?.replace) {
      const cleared = Object.fromEntries(Object.keys(routeParams).map(name => [name, undefined]));
      router.setParams({ ...cleared, ...rest, m });
    } else router.push({ pathname: '/library/[id]', params: { ...rest, id: libraryId, m } });
  }, [libraryId, routeParams]);
  const back = useCallback(() => (router.canGoBack() ? router.back() : router.replace('/')), []);
  const setParams = useCallback((next: Record<string, string>) => router.setParams(next), []);
  const screenActions = useAppScreenActions({ host, back, setParams });
  const retainPage = useCallback((entry: ExperiencePlace, page: ReactNode) => (
    <RetainedListenPage music={music} entry={entry}>{page}</RetainedListenPage>
  ), [music]);
  const closeDrawer = useCallback(() => setDrawer(null), []);
  useEffect(() => {
    if (playlistsAvailable === false) setDrawer(null);
  }, [playlistsAvailable]);
  if (!host) return null;
  const allowedPlace = (place.kind !== 'playlist' && place.kind !== 'import' || playlistsAvailable !== false)
    && (place.kind !== 'liked' || favoritesAllowed && (store.music.likedAvailable || playlistsAvailable !== false));
  // A tracked host: the music app's parts draw again only for the host and env keys they read,
  // not whenever any of Vela's view state changes (a flag elsewhere, the home hero).
  return (
    <TrackedHost host={host}>
      <MusicContext.Provider value={app}>
        <View pointerEvents="box-none" style={{ flex: 1 }}>
          <ExperienceView experience="listen" libraryId={libraryId} place={allowedPlace ? routePlace : placeOfAddress(undefined)} go={goPlace} host={host} active={focused} actions={screenActions} shell={shell} retainPage={isTvFocus() ? retainPage : undefined} />
          {playlistsAvailable !== false ? <PlaylistDrawer request={drawer} close={closeDrawer} /> : null}
          <ListenKeys store={store} app={keysApp} />
          {menu ? (
            <CardContextMenu card={menu.card} primary={{ action: 'select', arg: `${menu.card.id}|${menu.card.media?.role ?? menu.card.kind}|` }}
              anchor={menu.anchor} mode={menu.mode ?? 'pointer'} opener={menu.opener ?? null} playlistEntry={menu.entry} close={() => setMenu(null)}
              favorite={{ on: app.liked(menu.card.id), set: on => setLike(menu.card, on) }}
              href={`/library/${libraryId}?m=${encodeURIComponent(placeParam(placeOf(menu.card)))}`} />
          ) : null}
        </View>
      </MusicContext.Provider>
    </TrackedHost>
  );
}

function RetainedListenPage({ music, entry, children }: {
  music: Omit<MusicApp, 'place'>; entry: ExperiencePlace; children: ReactNode;
}) {
  const app = useMemo(() => ({ ...music, place: parsePlace(addressOfPlace(entry).m) }), [music, entry]);
  return <MusicContext.Provider value={app}>{children}</MusicContext.Provider>;
}
