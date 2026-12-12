/** Use the same accessibility text threshold as the player menus. */
export function shouldReflowLibraryToolbar(fontScale: number): boolean {
  return fontScale >= 1.5;
}

/** Arrows describe real clipped content, not the number of tabs or reserved padding. */
export function tabOverflow(x: number, viewport: number, content: number): { before: boolean; after: boolean } {
  return { before: x > 2, after: content > viewport + 2 && x + viewport < content - 2 };
}

/** Where a control sits along the toolbar: the tabs first (their index), then the controls. */
export const CHAIN = { search: 100, filters: 101, sort: 102, jump: 103, live: 110 } as const;

export interface ChainLinks { nextFocusLeft?: number; nextFocusRight?: number }

export type ChainEntries = Readonly<Record<string, { rank: number; tag: number }>>;

/** The tags of a control's drawn neighbours along the toolbar; none at either end. */
export function chainLinks(entries: ChainEntries, key: string): ChainLinks {
  const own = entries[key];
  if (!own) return {};
  const order = Object.values(entries).sort((a, b) => a.rank - b.rank);
  const at = order.indexOf(own);
  return { nextFocusLeft: order[at - 1]?.tag, nextFocusRight: order[at + 1]?.tag };
}
