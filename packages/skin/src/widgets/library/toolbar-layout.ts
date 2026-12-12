/** Use the same accessibility text threshold as the player menus. */
export function shouldReflowLibraryToolbar(fontScale: number): boolean {
  return fontScale >= 1.5;
}

/** Arrows describe real clipped content, not the number of tabs or reserved padding. */
export function tabOverflow(x: number, viewport: number, content: number): { before: boolean; after: boolean } {
  return { before: x > 2, after: content > viewport + 2 && x + viewport < content - 2 };
}

/** Where a control sits along the toolbar: the tabs first (their index), then the controls, in a
 * group of their own far above any tab count. */
const CONTROLS = 1_000_000_000;
/** The filters in force (their chips, then Clear all) follow on the row under the controls. */
export const CHAIN = { search: CONTROLS, filters: CONTROLS + 1, sort: CONTROLS + 2, jump: CONTROLS + 3, live: CONTROLS + 10, chips: CONTROLS + 1000 } as const;

export interface ChainLinks { nextFocusLeft?: number; nextFocusRight?: number }

export type ChainEntries = Readonly<Record<string, { rank: number; tag: number }>>;

/** The key of a control's drawn neighbour along the toolbar (-1 left, 1 right); none past either end. */
export function chainNeighbour(entries: ChainEntries, key: string, step: -1 | 1): string | undefined {
  if (!entries[key]) return undefined;
  const order = Object.keys(entries).sort((a, b) => entries[a]!.rank - entries[b]!.rank);
  return order[order.indexOf(key) + step];
}

/** The tags of a control's drawn neighbours along the toolbar. Either end links to itself, so a
 * press past it stays put instead of falling to the platform's nearest view (a poster below). */
export function chainLinks(entries: ChainEntries, key: string): ChainLinks {
  const own = entries[key];
  if (!own) return {};
  const tag = (step: -1 | 1) => { const next = chainNeighbour(entries, key, step); return next === undefined ? own.tag : entries[next]!.tag; };
  return { nextFocusLeft: tag(-1), nextFocusRight: tag(1) };
}
