export type TvLivePanelKind = 'channels' | 'groups';
type Direction = 'left' | 'right' | 'up' | 'down';

export function tvLivePanelKey(panel: TvLivePanelKind | null, key: 'left' | 'right' | 'back'): TvLivePanelKind | null {
  if (key === 'left') return panel === null ? 'channels' : 'groups';
  return panel === 'groups' ? 'channels' : null;
}

export function tvLivePlayerAction(key: Direction | 'select', where: 'picture' | 'timeline' | 'controls' | 'row' | 'row-start' | 'other') {
  if (where === 'picture') {
    if (key === 'select') return 'show';
    if (key === 'left') return 'channels';
    if (key === 'up' || key === 'down') return key === 'up' ? 'previous' : 'next';
  }
  if (where === 'row' || where === 'row-start') {
    if (key === 'down') return 'controls';
    if (key === 'left' && where === 'row-start') return 'channels';
  }
  if ((where === 'timeline' || where === 'controls') && key === 'up') return 'row';
  return undefined;
}

export function recentLiveChannels(recent: readonly string[], current: string, order: readonly string[], limit: number) {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const source of [recent, [current], order]) {
    for (const id of source) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
      if (result.length === limit) return result;
    }
  }
  return result;
}
