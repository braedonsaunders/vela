import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useVela, useVelaState } from '@vela/core/react';
import { SearchHistory } from '@vela/skin/src/widgets/search/search-choices';
import { preferences } from './data/preferences';
import { forgetSearch, readRecentSearches, rememberSearch, searchHistoryKey, type RecentSearch } from './search-history-data';
import { seedSearchField } from './system-search';

function safeReadRecent(scope: string): RecentSearch[] | null {
  try {
    const raw = preferences.get(scope);
    return raw === null || raw === undefined ? null : readRecentSearches(raw);
  } catch {
    return null;
  }
}

export function SearchHistoryProvider({ children }: { children: ReactNode }) {
  const store = useVela();
  const scope = useVelaState(state => searchHistoryKey(state.servers.selectedId, state.auth.viewerId || state.auth.viewer));
  const searchKinds = useVelaState(state => state.search.searchKinds);
  const home = useVelaState(state => state.home.value);
  const authRevision = useVelaState(state => state.auth.revision);
  const kinds = useMemo(() => store.search.availableKinds() ?? searchKinds, [store, searchKinds, home, authRevision]);
  const stored = useMemo(() => safeReadRecent(scope) ?? [], [scope]);
  const [changed, setChanged] = useState<{ key: string; recent: RecentSearch[] }>();
  const recent = changed?.key === scope ? changed.recent : stored;
  const recentRef = useRef(recent);
  recentRef.current = recent;
  const dirtyScopes = useRef(new Set<string>());

  const update = useCallback((transform: (current: RecentSearch[]) => RecentSearch[]) => {
    const latest = dirtyScopes.current.has(scope) ? recentRef.current : (safeReadRecent(scope) ?? recentRef.current);
    const next = transform(latest);
    try {
      preferences.set(scope, JSON.stringify(next));
      dirtyScopes.current.delete(scope);
    } catch {
      dirtyScopes.current.add(scope);
    }
    recentRef.current = next;
    setChanged({ key: scope, recent: next });
  }, [scope]);

  const remember = useCallback((search: RecentSearch) => {
    if (search.query.trim()) update(current => rememberSearch(current, search));
  }, [update]);

  const apply = useCallback((search: RecentSearch) => {
    seedSearchField(search.query);
    const capsLoaded = store.search.availableKinds() !== undefined;
    const librariesLoaded = store.getState().libraries.value != null;
    store.search.apply(search.query, { kind: search.kind, library: search.library });
    const after = store.getState().search;
    const normalized: RecentSearch = {
      query: search.query,
      kind: capsLoaded ? after.kind : search.kind,
      library: capsLoaded && librariesLoaded ? after.library : search.library,
    };
    update(current => rememberSearch(forgetSearch(current, search), normalized));
  }, [store, update]);

  const remove = useCallback((search: RecentSearch) => {
    update(current => forgetSearch(current, search));
  }, [update]);

  const clear = useCallback(() => {
    update(() => []);
  }, [update]);

  const value = useMemo(() => ({ recent, kinds, remember, apply, remove, clear }), [recent, kinds, remember, apply, remove, clear]);
  return <SearchHistory.Provider value={value}>{children}</SearchHistory.Provider>;
}
