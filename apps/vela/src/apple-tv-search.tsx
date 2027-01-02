// Apple TV's search screen: the system's search field and keyboard (UISearchController in a
// UISearchContainerViewController, @vela/search-native), with the skin's search results drawn
// below them from the shared search store. Typing (on the TV, by
// dictation or on the iPhone remote keyboard) feeds the shared store; Return submits the
// search and moves focus into the results when there are any.
//
// Menu steps back: from the results to the keyboard (natively), from the keyboard out of search
// (onLeave).
import { useIsFocused, useNavigation } from 'expo-router';
import { router } from './router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { processColor, ScrollView, View } from 'react-native';
import { markSearchInput, msg } from '@vela/core';
import { ScreenActive, SkinRoute, useReturnFocus } from '@vela/skin';
import { documentScale } from '@vela/skin/src/css';
import { HostContext, InheritedContext } from '@vela/skin/src/host';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { searchDoneFocus } from '@vela/skin/src/widgets/search/focus-policy';
import { RecentSearches } from '@vela/skin/src/widgets/search/search-choices';
import { NativeSearchView, resultsFocus } from '@vela/search-native';
import { useSearchReturn } from './search-return';
import { useNativeDismissal } from './native-dismissal';
import { useVela } from './vela';
import { pageAppearance } from './system-bar-style';
import { currentSearchSeed, fieldSeed, seedSearchField, subscribeSearchSeed } from './system-search';

export const appleTvSearch = NativeSearchView !== undefined;

/** `opening`: the query this visit opened with (a link's or the system's in-app search's term),
 * shown in the field; a term delivered while search is open is shown there too. */
export function AppleTvSearch({ opening }: { opening: string }) {
  const vela = useVela();
  const { store } = vela;
  const host = vela.host('search', 'search');
  const isCurrent = useIsFocused();
  // Back from a title opened here puts focus back on its card.
  useReturnFocus(isCurrent);
  useSearchReturn(store, isCurrent, host?.env.query);
  // Leaving pops the route, which dismisses the screen, back to where search was opened from.
  const navigation = useNavigation();
  const leaving = useRef(false);
  const leave = useCallback(() => {
    if (leaving.current || !navigation.isFocused()) return;
    leaving.current = true;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [navigation]);
  useNativeDismissal();
  // Return asks for focus in the results once they have answered for the submitted text.
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const view = host?.env.search;
  useEffect(() => {
    if (submitted === null) return;
    const grouped = view?.query === submitted && (view.sections || view.typeAhead) ? searchDoneFocus(submitted, view) : undefined;
    const next = grouped ? (grouped.to === 'wait' ? 'wait' : 'focus') : resultsFocus(submitted, view);
    if (next === 'wait') return;
    setSubmitted(null);
    if (next === 'focus') setFocusRequest(request => request + 1);
  }, [submitted, view]);

  const latestSeed = useSyncExternalStore(subscribeSearchSeed, currentSearchSeed);
  const [openedAt] = useState(latestSeed.serial);
  const seed = useMemo(() => fieldSeed(opening, openedAt, latestSeed), [opening, openedAt, latestSeed]);

  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const ui = useMemo(() => resolveUi(vela.doc?.document.ui), [vela.doc]);
  // Drawn outside the shell, the results take the text the shell's root gives its routes.
  const scale = documentScale(vela.viewport);
  const text = useMemo(() => ({ rows: { color: ui.ink, 'font-family': ui.font }, fontSize: 16 * scale }), [ui, scale]);
  if (!NativeSearchView) return null;
  const colour = processColor(ui.page);
  const appearance = pageAppearance(typeof colour === 'number' ? colour : undefined);
  const tree = host?.doc.routes.search;
  const placeholder = host?.env.home?.descriptiveAvailable ? msg('ui.searchPlaceholderDescriptive') : msg('ui.searchPlaceholder');
  return (
    <ScreenActive.Provider value={isCurrent}>
      {/* Keep the native search mounted with its query and focus history while a route covers it.
          Leave only the page background visible until search comes back into focus. */}
      <View style={{ flex: 1, backgroundColor: ui.page }}>
        <NativeSearchView
          style={{ flex: 1, opacity: isCurrent ? 1 : 0 }}
          placeholder={placeholder}
          appearance={appearance}
          active={isCurrent}
          focusResults={focusRequest}
          seed={seed}
          onChangeText={event => {
            setSubmitted(null);
            const { text, emittedAt } = event.nativeEvent;
            markSearchInput(text, emittedAt);
            if (store.getState().search.query !== text) store.search.setQuery(text);
          }}
          onSubmit={event => {
            store.search.submit(event.nativeEvent.text);
            // tvOS moves focus into results already drawn; ask only when it could not yet.
            if (!event.nativeEvent.focused) setSubmitted(event.nativeEvent.text);
          }}
          onLeave={leave}
          onResultsLayout={event => setArea({ width: event.nativeEvent.width, height: event.nativeEvent.height })}
        >
          <View collapsable={false} style={{ position: 'absolute', left: 0, top: 0, width: area?.width ?? 0, height: area?.height ?? 0 }}>
            {/* Keep the scroller observed by the system keyboard mounted across edits. The
                shared Search route reveals its results when the query is non-blank. */}
            {host && area && tree &&
              <HostContext.Provider value={host}>
                <InheritedContext.Provider value={text}>
                  <SkinRoute host={host} node={tree} openingFocus={false} />
                  {!host.env.query.trim() && <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="always">
                    <RecentSearches labelStyle={{ color: ui.ink, fontSize: 16 * scale }} onPick={search => {
                      if (search.kind !== host.env.search?.controls?.kind) host.dispatch('searchKind', search.kind ?? '');
                      if (search.library !== host.env.search?.controls?.library) host.dispatch('searchLibrary', search.library ?? '');
                      seedSearchField(search.query);
                      store.search.setQuery(search.query, true);
                      store.search.submit(search.query);
                      setSubmitted(search.query);
                    }} />
                  </ScrollView>}
                </InheritedContext.Provider>
              </HostContext.Provider>}
          </View>
        </NativeSearchView>
      </View>
    </ScreenActive.Provider>
  );
}
