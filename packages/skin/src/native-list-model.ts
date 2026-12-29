import type { ListEvent, ListRow, ListUpdate } from './native-list';

export function listItemForEvent<T extends { id: string }>(
  items: readonly T[], { id, index }: Pick<ListEvent, 'id' | 'index'>,
): T | undefined {
  const item = items[index];
  return item?.id === id ? item : items.find(candidate => candidate.id === id);
}

/** Build the complete set of overrides for the visible window and its overscan. */
export function listWindowUpdates<T extends { id: string }>(
  lineup: readonly T[], rows: readonly T[], first: number, last: number, overscan: number,
  current: (row: T) => T, draw: (row: T) => ListRow,
): ListUpdate[] {
  const start = Math.max(0, first - overscan);
  const end = Math.min(rows.length, last + overscan + 1);
  const updates: ListUpdate[] = [];
  for (let index = start; index < end; index++) {
    const row = rows[index];
    const base = lineup[index];
    if (!row || row.id !== base?.id) continue;
    const resolved = current(row);
    if (resolved !== base) updates.push({ index, row: draw(resolved) });
  }
  return updates;
}
