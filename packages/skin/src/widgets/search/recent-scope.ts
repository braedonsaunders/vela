import { searchOption } from './vocabulary';

export interface SearchHistoryItem { query: string; kind?: string; library?: string }
export type SearchKindOption = string | { id: string; label?: string };

/** Display line for a saved search's kind and library, using the filter buttons' names. */
export function recentSearchScopeLabel(
  search: SearchHistoryItem,
  kinds: readonly SearchKindOption[] | undefined,
  libraries: readonly { id: string; name: string }[] | undefined,
): string {
  const parts: string[] = [];
  if (search.kind) {
    const matched = kinds?.find(option => (typeof option === 'string' ? option : option.id) === search.kind);
    parts.push(searchOption(matched ?? search.kind).label);
  }
  if (search.library) {
    const library = libraries?.find(item => item.id === search.library);
    if (library?.name) parts.push(library.name);
  }
  return parts.join(' · ');
}
