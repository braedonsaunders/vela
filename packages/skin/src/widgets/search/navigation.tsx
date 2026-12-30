import { createContext, use, useContext, useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { findNodeHandle, type HostInstance } from 'react-native';
import type { Focusable } from '../../escape';
import { isTvFocus } from '../../tv-focus';
import type { Ctx } from '../../vocabulary';
import type { SearchView } from './model';
import { searchResultPresses } from './vocabulary';

/** The result lane owning this press and, on a native grid, the row it sits in. */
export function searchResultLane(action: string | undefined, ctx: Ctx): string | undefined {
  if (action === 'openSearchResult' && ctx.searchSection) return `server:${ctx.searchSection.id}`;
  if (action === 'openHit' && ctx.hit) return ctx.hit.kind === 'programme' && !ctx.hit.programme.airing ? 'upcoming' : 'live';
  if (action === 'select' && ctx.searchSource) return `source:${ctx.searchSource.id}`;
  if (action === 'select' && ctx.card) return 'titles';
}

type Target = { lane: string; tag: number };
export const SearchResultFirstRow = createContext(true);

function resultNavigation() {
  const listeners = new Set<() => void>();
  const mounted = new Map<string, Target>();
  let order: string[] = [];
  let first: Target | undefined;
  let field: number | undefined;
  let up: { lane: string; tag: number } | undefined;
  let pending = false;
  const publish = () => {
    if (pending) return;
    pending = true;
    // Renderer refs can detach and reattach together in one commit.
    queueMicrotask(() => {
      pending = false;
      const action = order.find(press => mounted.has(press));
      first = action ? mounted.get(action) : undefined;
      if (field === undefined || !first) up = undefined;
      else if (up?.tag !== field || up.lane !== first.lane) up = { lane: first.lane, tag: field };
      listeners.forEach(listener => listener());
    });
  };
  return {
    listen(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setOrder(actions: string[]) { order = actions; publish(); },
    setField(view: Focusable | null) {
      field = view ? findNodeHandle(view as HostInstance) ?? undefined : undefined;
      publish();
    },
    firstTag: () => first?.tag,
    up: () => up,
    register(view: Focusable, action: string, lane: string) {
      const tag = findNodeHandle(view as HostInstance);
      if (tag == null) return;
      const entry = { tag, lane };
      mounted.set(action, entry);
      publish();
      return () => {
        if (mounted.get(action) !== entry) return;
        mounted.delete(action);
        publish();
      };
    },
  };
}

export const SearchResultNavigation = createContext<ReturnType<typeof resultNavigation> | null>(null);
const SearchResultUp = createContext<{ lane: string; tag: number } | undefined>(undefined);
const noListen = () => () => {};
const noTag = () => undefined;

export function SearchNavigation({ search, children }: { search?: SearchView; children: ReactNode }) {
  const navigation = useMemo(() => isTvFocus() ? resultNavigation() : null, []);
  useLayoutEffect(() => navigation?.setOrder(search ? searchResultPresses(search) : []), [navigation, search]);
  const up = useSyncExternalStore(navigation?.listen ?? noListen, navigation?.up ?? noTag);
  return <SearchResultNavigation.Provider value={navigation}>
    <SearchResultUp.Provider value={up}>{children}</SearchResultUp.Provider>
  </SearchResultNavigation.Provider>;
}

export function useSearchRowNavigation() {
  const navigation = useContext(SearchResultNavigation);
  const nextFocusDown = useSyncExternalStore(navigation?.listen ?? noListen, navigation?.firstTag ?? noTag);
  return { nextFocusDown, setField: navigation?.setField };
}

export function useSearchResultUp(lane: string | undefined) {
  const up = lane ? use(SearchResultUp) : undefined;
  return up?.lane === lane ? up?.tag : undefined;
}
