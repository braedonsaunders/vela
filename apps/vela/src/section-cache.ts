const HOME = 'home:home';
export const LIVE_GUIDE_SECTION = 'live:live';

export function recentSectionLimit({ lowRam, totalMemoryMiB }: { lowRam?: boolean; totalMemoryMiB?: number }): number {
  if (lowRam) return 0;
  if (totalMemoryMiB === undefined || !Number.isFinite(totalMemoryMiB) || totalMemoryMiB <= 0) return 3;
  return totalMemoryMiB <= 3072 ? 0 : 1;
}

/** Map order is least to most recently visited. Record the current visit before evicting. */
export function trimSectionCache<T>(cache: Map<string, T>, current: string, outgoing: string | undefined, recentLimit: number): void {
  if (cache.has(current)) {
    const scene = cache.get(current)!;
    cache.delete(current);
    cache.set(current, scene);
  }
  const recent = [...cache.keys()].filter(key => key !== HOME && key !== current && key !== outgoing && key !== LIVE_GUIDE_SECTION);
  for (const key of recent.slice(0, Math.max(0, recent.length - recentLimit))) cache.delete(key);
}
