import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useVela, useVelaState } from '@vela/core/react';
import type { Env } from '@vela/skin';
import type { CollectionPage } from '@vela/skin/src/widgets/library/model';

export interface CollectionState {
  page: CollectionPage;
  load: Env['load'];
  more(): void;
  sort(sort: string, direction?: string): void;
  retry(): void;
}

export function useCollectionPage(id: string, playlist = false, rowId?: string): CollectionState {
  const store = useVela();
  const current = useVelaState(state => state.collections[id]);
  const origin = playlist ? undefined : rowId;
  const readPart = useCallback(() => origin ? store.catalogue.collectionRows(id, origin) : undefined, [store, id, origin]);
  const part = useSyncExternalStore(store.catalogue.subscribeParts, readPart, readPart);
  const missing = current === undefined;

  const open = useCallback((signal?: AbortSignal) =>
    store.catalogue.openCollection(id, origin, signal).catch(() => {}), [store, id, origin]);
  useEffect(() => {
    if (!origin || !id) return;
    const request = new AbortController();
    void open(request.signal);
    return () => request.abort();
  }, [open, id, origin]);

  useEffect(() => {
    if (!origin && missing && id) void (playlist ? store.playlists.open(id) : store.catalogue.collection(id));
  }, [store, id, missing, playlist, origin]);

  const layout = part?.value;
  const page = useMemo<CollectionPage>(() => ({
    kind: 'collection',
    rowsPage: layout?.collection ? { ...layout.collection, rows: layout.rows } : undefined,
    model: current?.value,
    moreLoading: !!current?.value && current.load === 'loading',
    moreFailed: !!current?.value && current.load === 'failed',
  }), [current, layout]);
  const load: Env['load'] = part?.load === 'failed' ? 'failed' : layout ? 'ready'
    : origin && part?.load !== 'ready' ? 'loading' : current?.load === 'failed' ? 'failed' : current?.value ? 'ready' : 'loading';
  const more = () => void (playlist ? store.playlists.open(id, true) : store.catalogue.collection(id, true));
  const retry = () => void (playlist ? store.playlists.open(id) : open());
  const sort = (key: string, direction?: string) => {
    if (!playlist && !layout) void store.catalogue.sortCollection(id, key, direction);
  };
  return { page, load, more, retry, sort };
}
