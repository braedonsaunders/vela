import { normalizeQuery } from '@vela/core';

/** A completed search, kept on this device for the current server and viewer. */
export interface RecentSearch {
  query: string;
  kind?: string;
  library?: string;
}

export const RECENT_SEARCH_LIMIT = 8;

/** The local preference key is scoped to the connected server and signed-in viewer. */
export function searchHistoryKey(serverId: string, viewerId: string): string {
  return `search.recent.${JSON.stringify([serverId, viewerId])}`;
}

/** Normalize, de-duplicate by query and filters, and keep the newest search first. */
export function rememberSearch(recent: readonly RecentSearch[], value: RecentSearch): RecentSearch[] {
  const query = value.query.trim().replace(/\s+/g, ' ');
  if (!query) return [...recent];
  const normalized = { ...value, query };
  const key = identity(normalized);
  return [normalized, ...recent.filter(item => identity(item) !== key)].slice(0, RECENT_SEARCH_LIMIT);
}

/** Remove one matching query and filter combination. */
export function forgetSearch(recent: readonly RecentSearch[], value: RecentSearch): RecentSearch[] {
  const key = identity(value);
  return recent.filter(item => identity(item) !== key);
}

/** Resolve a drawn history row's index against the current history safely. */
export function recentSearchAt(recent: readonly RecentSearch[], index: string): RecentSearch | undefined {
  const at = Number(index);
  return Number.isInteger(at) && at >= 0 ? recent[at] : undefined;
}

/** Corrupt or old preference data reads as an empty history. */
export function readRecentSearches(raw: string | null | undefined): RecentSearch[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    if (value.every(item => typeof item === 'string')) {
      return value.filter((item): item is string => typeof item === 'string' && !!item.trim())
        .map(query => ({ query: query.trim().replace(/\s+/g, ' ') }))
        .slice(0, RECENT_SEARCH_LIMIT);
    }
    return value.filter((item): item is RecentSearch => typeof item === 'object' && item !== null
      && typeof (item as RecentSearch).query === 'string' && !!(item as RecentSearch).query.trim()
      && ((item as RecentSearch).kind === undefined || typeof (item as RecentSearch).kind === 'string')
      && ((item as RecentSearch).library === undefined || typeof (item as RecentSearch).library === 'string'))
      .map(item => ({ ...item, query: item.query.trim().replace(/\s+/g, ' ') }))
      .slice(0, RECENT_SEARCH_LIMIT);
  } catch {
    return [];
  }
}

function identity(value: RecentSearch): string {
  return JSON.stringify([normalizeQuery(value.query), value.kind ?? '', value.library ?? '']);
}
