// The tab and sort each viewer last chose in each library belong to this device (core
// store/library-views.ts): read once at launch, then written back whenever they change.
import { useEffect } from 'react';
import type { Vela } from '@vela/core';
import { preferences } from './data/preferences';

const LIBRARY_VIEWS = 'library-views';

export function useLibraryViews(store: Vela): void {
  useEffect(() => {
    let stored: unknown = null;
    try { stored = JSON.parse(preferences.get(LIBRARY_VIEWS) ?? 'null'); } catch { /* Unreadable: start empty. */ }
    store.libraryViews.load(stored);
    // Only after hydrating: what is written is always the store's own, never an earlier snapshot.
    let saved = store.getState().libraryViews;
    return store.subscribe(() => {
      const libraryViews = store.getState().libraryViews;
      if (libraryViews === saved) return;
      saved = libraryViews;
      try { preferences.set(LIBRARY_VIEWS, JSON.stringify(libraryViews)); } catch { /* Kept for this run only. */ }
    });
  }, [store]);
}
