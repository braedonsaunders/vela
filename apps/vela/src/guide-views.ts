// The zoom, filter and named Guide each viewer last chose in the Live TV guide belong to this
// device (core store/guide-views.ts): read once at launch and written back whenever a viewer
// changes them or a server is removed.
import { useEffect, useRef } from 'react';
import type { Vela } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { preferences } from './data/preferences';

const GUIDE_VIEWS = 'guide-views';

export function useGuideViews(store: Vela): void {
  const saved = useRef<string | undefined>(undefined);
  useEffect(() => {
    let stored: unknown = null;
    try { stored = JSON.parse(preferences.get(GUIDE_VIEWS) ?? 'null'); } catch {
      try { preferences.set(GUIDE_VIEWS, 'null'); } catch { /* Guide preferences are optional. */ }
    }
    store.guideViews.load(stored);
    saved.current = JSON.stringify(store.getState().guideViews);
  }, [store]);

  const guideViews = useVelaState(state => state.guideViews);
  useEffect(() => {
    if (saved.current === undefined) return;
    const value = JSON.stringify(guideViews);
    if (saved.current === value) return;
    saved.current = value;
    try { preferences.set(GUIDE_VIEWS, value); } catch { /* Kept for this run only. */ }
  }, [guideViews]);
}
