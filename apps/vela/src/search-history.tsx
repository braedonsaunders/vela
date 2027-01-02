import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useVelaState } from '@vela/core/react';
import { SearchHistory } from '@vela/skin/src/widgets/search/search-choices';
import { preferences } from './data/preferences';
import { forgetSearch, readRecentSearches, rememberSearch, searchHistoryKey, type RecentSearch } from './search-history-data';

export function SearchHistoryProvider({ children }: { children: ReactNode }) {
  const scope = useVelaState(state => searchHistoryKey(state.servers.selectedId, state.auth.viewerId || state.auth.viewer));
  const [changed, setChanged] = useState<{ key: string; recent: RecentSearch[] }>();
  const recent = changed?.key === scope ? changed.recent : readRecentSearches(preferences.get(scope));
  const save = useCallback((next: RecentSearch[]) => {
    preferences.set(scope, JSON.stringify(next));
    setChanged({ key: scope, recent: next });
  }, [scope]);
  const value = useMemo(() => ({
    recent,
    remember(search: RecentSearch) { if (search.query.trim()) save(rememberSearch(recent, search)); },
    remove(search: RecentSearch) { save(forgetSearch(recent, search)); },
    clear() { save([]); },
  }), [recent, save, scope]);
  return <SearchHistory.Provider value={value}>{children}</SearchHistory.Provider>;
}
