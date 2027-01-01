import type { Card } from '../models';
import { normalizeQuery } from './search-list';

/** An earlier answer is drawn while the server is asked again only this long: enough for typing back
 * and forth. An older one may name titles the server no longer lists, or miss new ones. */
export const SEARCH_CACHE_MS = 30_000;

export class SearchCache<T> {
  private readonly entries = new Map<string, { value: T; at: number }>();

  constructor(private readonly limit = 16, private readonly maxAgeMs = SEARCH_CACHE_MS) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (Date.now() - entry.at >= this.maxAgeMs) return undefined;
    // Used again, so evicted last; its age still counts from the server's answer.
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: Date.now() });
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
  }

  clear(): void {
    this.entries.clear();
  }
}

export function narrowResults(previous: string, query: string, items: Card[]): Card[] {
  const prefix = normalizeQuery(previous);
  const text = normalizeQuery(query);
  if (!prefix || !text.startsWith(prefix)) return [];
  return items.filter(item => [item.name, item.media?.byline, item.showName]
    .some(label => label && normalizeQuery(label).includes(text)));
}

const key = (item: Card) => JSON.stringify([item.kind, item.id]);

/** Keep server-confirmed cards in their slots during refinement, updating only changed cards. */
export function reconcileResults(shown: Card[], incoming: Card[], append: boolean): Card[] {
  const before = new Map(shown.map(item => [key(item), item]));
  const after = new Map(incoming.map(item => {
    const previous = before.get(key(item));
    return [key(item), previous && JSON.stringify(previous) === JSON.stringify(item) ? previous : item];
  }));
  const items = append
    ? [...shown.map(item => after.get(key(item)) ?? item), ...[...after.values()].filter(item => !before.has(key(item)))]
    : [...after.values()];
  return items.length === shown.length && items.every((item, index) => item === shown[index]) ? shown : items;
}

export function retryDelay(retry?: { afterSeconds?: number }): number {
  const seconds = retry?.afterSeconds ?? 1;
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : 1000;
}
