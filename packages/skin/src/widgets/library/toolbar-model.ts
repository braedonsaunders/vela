import type { LibraryFacet } from '@vela/protocol/types';
import type { LibraryPage } from './model';
import { libraryTabs, msg, type LibraryModel, type Load } from '@vela/core';

/** The toolbar can keep an earlier model for its controls while a different view is read. */
export function libraryTitleTotal(page: LibraryPage | undefined, load: Load): number | undefined {
  if (load !== 'ready' || page?.loading || page?.viewLoad === 'failed' || page?.facetTitle) return undefined;
  return page?.model?.total;
}

/** An explicit server list, including an empty list, always wins over legacy views. */
export function toolbarTabs(page: LibraryPage | undefined) {
  return libraryTabs(page?.model?.tabs)?.filter(tab => tab.kind !== 'live' || page?.liveAvailable) ?? [
    ...(page?.canRecommend ? [{ id: 'recommended', label: 'Recommended' }] : []),
    { id: 'library', label: 'Library' },
    ...(page?.extras?.collectionsAvailable ? [{ id: 'collections', label: 'Collections' }] : []),
    ...(page?.extras?.genres.length ? [{ id: 'genres', label: 'Genres' }] : []),
  ];
}

export function tabSearchEnabled(tab: { kind: string; search?: boolean } | undefined) {
  return !!tab && (tab.search ?? (tab.kind === 'collections' || tab.kind === 'people' || tab.kind === 'live'));
}

/** The facet an opened facet collection (an author, a studio) is: it names the page, so it is
 * neither a removable filter nor counted among the viewer's own. */
export function lockedFacet(page: LibraryPage | undefined): string | undefined {
  if (!page?.facetTitle) return undefined;
  const tab = page.model?.tabs?.find(candidate => candidate.id === page.tabId);
  return tab?.kind === 'collections' ? tab.facet : undefined;
}

/** One filter in force: what it reads and the `libraryFilter` arg removing it. */
export interface ActiveFilter { key: string; label: string; arg: string }

export function facetLabel(facet: LibraryFacet, id: string, labels: Record<string, Record<string, string>>, fallback = id) {
  return facet.type === 'yearRange' ? id.replace(':', '–') : labels[facet.id]?.[id] ?? fallback;
}

/** The filters in force beyond search and sort, in the order the Filters panel lists them.
 * `labels` names facet values by ID (read from the server's facet pages); an unnamed one shows its ID. */
export function activeFilters(model: LibraryModel | undefined, labels: Record<string, Record<string, string>> = {}, locked?: string): ActiveFilter[] {
  if (!model) return [];
  const out: ActiveFilter[] = [];
  const facets = model.facetFilters ?? {};
  for (const facet of model.facets ?? []) {
    if (facet.id === locked) continue;
    for (const id of facets[facet.id] ?? []) {
      const next = { ...facets, [facet.id]: (facets[facet.id] ?? []).filter(value => value !== id) };
      if (!next[facet.id]!.length) delete next[facet.id];
      out.push({ key: `facet:${facet.id}:${id}`, label: facetLabel(facet, id, labels), arg: `facets|${JSON.stringify(next)}` });
    }
  }
  if (model.kindFilter) out.push({ key: 'kind', label: model.kinds.find(kind => kind.id === model.kindFilter)?.label ?? model.kindFilter, arg: 'kind|' });
  if (model.availabilityFilter) out.push({ key: 'availability', label: msg(model.availabilityFilter === 'waiting' ? 'watchlist.waiting' : 'watchlist.available'), arg: 'availability|' });
  if (model.playedFilter === 'true' || model.playedFilter === 'false') {
    out.push({ key: 'played', label: msg(model.playedFilter === 'true' ? 'library.filter.watched' : 'library.filter.unwatched'), arg: 'played|' });
  }
  if (model.favoriteFilter) out.push({ key: 'favorite', label: msg('library.filter.favorites'), arg: 'favorite|' });
  if (model.genreFilter) out.push({ key: 'genre', label: model.genres.find(genre => genre.id === model.genreFilter)?.label ?? model.genreFilter, arg: 'genre|' });
  if (model.yearFilter > 0) out.push({ key: 'year', label: String(model.yearFilter), arg: 'year|' });
  return out;
}

/** The `libraryFilter` arg clearing every filter at once, keeping only the locked facet. */
export function clearFiltersArg(model: LibraryModel | undefined, locked?: string): string {
  const kept = locked && model?.facetFilters?.[locked] ? { [locked]: model.facetFilters[locked] } : {};
  return `clear|${JSON.stringify(kept)}`;
}

/** Whether the Filters panel has anything to offer this library. */
export function hasFilterControls(model: LibraryModel | undefined, locked?: string): boolean {
  if (!model) return false;
  return (model.canSearch === true && !!model.facets?.some(facet => facet.id !== locked))
    || model.kinds.length > 1 || model.canPlayed || model.canFavorite || model.canAvailability || model.genres.length > 0 || model.canYear;
}

/** What one toolbar row shows at a width, in document units. The views stay visible longest beside
 * a search field; labels go first, then the tabs fold into one button, then the field into its icon. */
export function toolbarPresentation(width: number, unit: number, fontScale: number) {
  const available = width / unit;
  const scale = Math.max(1, fontScale);
  const iconOnly = fontScale >= 1.5 || available < 300;
  return {
    iconOnly,
    compact: iconOnly || available < 900 * scale,
    menu: iconOnly || available < 640 * scale,
    inlineSearch: !iconOnly && available >= 340 * scale,
    /** A field that shares its row with the view button has no room for the title count. */
    countInSearch: available >= 420 * scale,
  };
}
