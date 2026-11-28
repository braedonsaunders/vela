import { useCallback, useMemo, useState } from 'react';
import { useVela, useVelaState } from '@vela/core/react';
import type { SkinHost } from '@vela/skin';
import { useLibraryPage } from './library-page';
import { libraryRemember, queryOf, type LibraryParams } from './library-query';
import { libraryHostBuilder } from './page-host';

/** Shared library view model and actions for experiences using the library scenes. A Watch or
 * Read library keeps the tab and sort its viewer picks, weighed against the library's opening. */
export function useLibraryRoutePage(id: string, params: LibraryParams) {
  const { sort, dir, kind, genre, year, played, fav, collectionId, query: search, facets, start } = params;
  const query = useMemo(
    () => queryOf({ sort, dir, kind, genre, year, played, fav, collectionId, query: search, facets, start }),
    [sort, dir, kind, genre, year, played, fav, collectionId, search, facets, start],
  );
  const library = useLibraryPage(id, query, params.view, params.facetTitle);
  const store = useVela();
  const destination = useVelaState(state => state.libraries.value?.find(item => item.id === id));
  const remember = useMemo(() => libraryRemember(store, id, destination), [store, id, destination]);
  const [build] = useState(libraryHostBuilder);
  return useCallback((host: SkinHost) => build(host, id, query, library, remember), [build, id, query, library, remember]);
}
