// What a plugin screen's presses do in the app (docs/plugin-screens.md: Actions): open a page
// (apps/vela/app/screen/[id]/[page].tsx) or a built-in route, play through the watch routes, add to
// the multiview while it is available, open a vetted link outside the app, confirm, go back.
import { router } from './router';
import { useEffect, useMemo, useRef } from 'react';
import { useVela } from '@vela/core/react';
import { Alert, Linking, Platform } from 'react-native';
import type { ScreenAppActions, ScreenDestination } from '@vela/skin/src/screen/host';
import type { SkinHost } from '@vela/skin';
import { useMultiview } from './multiview-registry';
import { screenItemRoute } from './screen-playback';
import { noteTitleNavigation } from './title-origin';

/** A record key's id (`channel:ch-1` -> `ch-1`); an id as it is. */
const bare = (value: string) => value.replace(/^(channel|item|event|entity|detail):/, '');

/** The address of a plugin screen's page. */
export function screenPagePath(screen: string, page: string): string {
  return `/screen/${encodeURIComponent(screen)}/${encodeURIComponent(page)}`;
}

function openTitle(id: string) {
  if (!id) return;
  noteTitleNavigation(id);
  router.push({ pathname: '/title/[id]', params: { id } });
}

function confirm(text: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(typeof window === 'undefined' || window.confirm(text));
  return new Promise(resolve => Alert.alert('', text, [
    { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
    { text: 'OK', onPress: () => resolve(true) },
  ], { cancelable: true, onDismiss: () => resolve(false) }));
}

export function useAppScreenActions({ host, back, setParams }: {
  /** The app's skin host here: built-in routes go through its dispatch, as the shell's presses do. */
  host: SkinHost | null;
  back(): void;
  setParams(params: Record<string, string>): void;
}): ScreenAppActions {
  const multiview = useMultiview();
  const store = useVela();
  const loadingItem = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => loadingItem.current?.abort(), [store]);
  return useMemo<ScreenAppActions>(() => ({
    navigate(to: ScreenDestination) {
      loadingItem.current?.abort();
      if (to.kind === 'route') {
        switch (to.route) {
          case 'title': if (to.id) openTitle(bare(to.id)); return;
          case 'live': case 'guide': host?.dispatch('live', ''); return;
          case 'search': host?.dispatch('search', ''); return;
          case 'home': host?.dispatch('home', ''); return;
          case 'library': if (to.id) host?.dispatch('library', to.id); return;
        }
        return;
      }
      if (!to.screen) return;
      // The page's document href comes from the screen's bootstrap entry (screenDocumentHref).
      router.push({ pathname: '/screen/[id]/[page]', params: { id: to.screen, page: to.page, ...to.params } });
    },
    setParams,
    async play(args) {
      loadingItem.current?.abort();
      const channel = args.channel ? bare(args.channel) : '';
      if (args.programme && channel) {
        router.navigate({ pathname: '/watch/[id]', params: { id: args.programme, kind: 'programme', channelId: channel, ...(args.from === 'startOver' || args.from === 'start' ? { from: 'start' } : {}) } });
      } else if (channel) {
        router.navigate({ pathname: '/watch/[id]', params: { id: channel, kind: 'channel' } });
      } else if (args.item) {
        const id = bare(args.item);
        if (!id) return;
        const request = new AbortController();
        loadingItem.current = request;
        const revision = store.getState().auth.revision;
        const known = store.getState().titles[id];
        if (known?.load !== 'ready') await store.catalogue.title(id, known?.load === 'loading', request.signal);
        if (request.signal.aborted || revision !== store.getState().auth.revision) return;
        const pathname = screenItemRoute(id, store.getState().titles[id]?.value);
        if (pathname === '/title/[id]') openTitle(id);
        else router.navigate({ pathname, params: { id } });
      }
    },
    ...(multiview ? { multiview: (channel: string) => multiview(bare(channel)) } : {}),
    openLink(href) {
      if (Platform.isTV || !/^https:\/\//.test(href)) {
        if (__DEV__) console.warn('[Vela] openLink refused: external links require HTTPS and a non-TV device');
        return;
      }
      void Linking.openURL(href).catch(() => {
        if (__DEV__) console.warn('[Vela] openLink failed: the platform could not open the URL');
      });
    },
    back() { loadingItem.current?.abort(); back(); },
    confirm,
    toast() {
      // The screen host draws its own toast line.
    },
  }), [host, back, setParams, multiview, store]);
}
