import type { ScreenDocument, ScreenSourcePaging } from '../wire';

const name = /^[a-z][A-Za-z0-9]*$/;

/** A page refuses invalid paging metadata before it starts any reads. */
export function screenPagingProblem(doc: Pick<ScreenDocument, 'renderer' | 'sources' | 'params'>): string {
  for (const [source, spec] of Object.entries(doc.sources ?? {})) {
    const paging = spec?.paging;
    if (paging === undefined) continue;
    if (doc.renderer < 28) return 'Source paging needs renderer 28.';
    if (!paging || spec.from !== 'plugin' || ![paging.cursorParam, paging.itemsKey, paging.nextKey].every(key => typeof key === 'string' && name.test(key))
        || paging.itemsKey === paging.nextKey || doc.params?.[paging.cursorParam]?.type !== 'string') {
      return `Invalid paging declaration for source "${source}".`;
    }
  }
  return '';
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function sourcePageCursor(value: unknown, paging: ScreenSourcePaging): string | undefined {
  if (!object(value) || !Array.isArray(value[paging.itemsKey])) return undefined;
  const cursor = value[paging.nextKey];
  return typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 512 ? cursor : undefined;
}

function identity(item: unknown): string | undefined {
  if (object(item) && typeof item.$record === 'string') return 'record:' + item.$record;
  if (object(item) && typeof item.id === 'string') return 'id:' + item.id;
  return undefined;
}

/** Append the returned collection, keeping the first page's other fields (including header facts). */
export function appendScreenSourcePage(
  current: unknown, next: unknown, paging: ScreenSourcePaging, seen: ReadonlySet<string>,
): Record<string, unknown> | undefined {
  if (!object(current) || !object(next)) return undefined;
  const existing = current[paging.itemsKey], incoming = next[paging.itemsKey];
  if (!Array.isArray(existing) || !Array.isArray(incoming)) return undefined;
  const ids = new Set(existing.map(identity).filter(id => id !== undefined));
  const added = incoming.filter(item => {
    const id = identity(item);
    if (id === undefined) return true;
    if (ids.has(id)) return false;
    ids.add(id);
    return true;
  });
  const cursor = sourcePageCursor(next, paging);
  return { ...current, [paging.itemsKey]: [...existing, ...added], [paging.nextKey]: cursor && !seen.has(cursor) ? cursor : '' };
}
