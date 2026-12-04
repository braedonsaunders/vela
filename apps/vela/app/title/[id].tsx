import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { backToOrigin } from '../../src/router';
import { useCallback, useEffect, useRef } from 'react';
import { TitleChromeLayout } from '@vela/skin/src/blocks/media/viewport';
import { useTitleToastChrome } from '../../src/surfaces';
import { DetailSystemBars, DocumentScreen } from '../../src/screen';
import { useVela } from '../../src/vela';
import { useVelaState } from '@vela/core/react';
import { useRefreshOwnerFeaturesOnOpen } from '@vela/skin/src/owner-features';
import { opensMediaPage } from '@vela/core';
import { MediaTitleScreen } from '../../src/media/screen';
import { ReadTitleScreen } from '../../src/experiences/read-title';
import { GalleryTitleScreen } from '../../src/experiences/gallery-title';
import { useModalRoute } from '../../src/modal-route';
import { libraryOpenParams } from '../../src/browse/library-query';
import { clientLaunchParentOrigin } from '../../src/data/platform';
import type { SkinHost } from '@vela/skin';

export default function Title() {
  const { id, library, media, galleryFrom, parent } = useLocalSearchParams<{ id: string; library?: string; media?: string; galleryFrom?: string; parent?: string }>();
  // A music, book, audiobook, podcast or photo title draws its own page (docs/media-kinds.md):
  // known from the card that opened it, or from the title once read (its card kind: a podcast's
  // show is 'podcast', never video's 'show').
  const kind = useVelaState(state => state.titles[id ?? '']?.value?.title[0]?.kind);
  const revision = useVelaState(state => state.auth.revision);
  const role = kind ?? media ?? '';
  const mediaPage = opensMediaPage(role);
  const { openTitle, store } = useVela();
  const parentId = useVelaState(state => {
    const title = state.titles[id ?? '']?.value?.title[0];
    return title?.kind === 'season' && !title.poster ? parent || title.showId : undefined;
  });
  const parentPoster = useVelaState(state => parentId ? state.titles[parentId]?.value?.title[0]?.poster : undefined);
  useEffect(() => {
    if (parentId && parentId !== id) void store.catalogue.title(parentId);
  }, [parentId, id, store]);
  const withParentPoster = useCallback((host: SkinHost): SkinHost => {
    const detail = host.env.detail;
    const title = detail?.title[0];
    return parentPoster && title && !title.poster
      ? { ...host, env: { ...host.env, detail: { ...detail!, title: [{ ...title, poster: parentPoster }] } } }
      : host;
  }, [parentPoster]);
  useEffect(() => (id ? openTitle(id) : undefined), [id, openTitle, revision]);
  const back = useModalRoute(useCallback(() => backToOrigin(() => library
    ? { pathname: '/library/[id]', params: { id: library, ...libraryOpenParams(store, library) } }
    : '/'), [store, library]));
  const focused = useIsFocused();
  const launchable = useVelaState(state => {
    const detail = state.titles[id ?? '']?.value;
    return detail?.canPlay && detail.playTarget === `${id}|app`;
  });
  const prepared = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focused || !id || !launchable) return;
    const visit = JSON.stringify([revision, id]);
    if (prepared.current === visit) return;
    prepared.current = visit;
    let discard: (() => void) | undefined;
    const dwell = setTimeout(() => { discard = store.catalogue.prepareClientApp(id, clientLaunchParentOrigin()); }, 500);
    return () => {
      clearTimeout(dwell);
      discard?.();
    };
  }, [focused, id, launchable, revision, store]);
  useRefreshOwnerFeaturesOnOpen(focused ? id : undefined);
  const reportChrome = useTitleToastChrome(focused);
  const content = role === 'book' || role === 'series'
    ? <ReadTitleScreen page={role} id={id ?? ''} library={library} active={focused} back={back} />
    : role === 'photo'
      ? <GalleryTitleScreen id={id ?? ''} library={library} galleryFrom={galleryFrom} active={focused} back={back} />
      : mediaPage
        ? <MediaTitleScreen id={id ?? ''} library={library} active={focused} back={back} />
        : <DocumentScreen route="title" entry={id ?? ''} library={library} page={withParentPoster} />;
  return <DetailSystemBars><TitleChromeLayout.Provider value={reportChrome}>{content}</TitleChromeLayout.Provider></DetailSystemBars>;
}
