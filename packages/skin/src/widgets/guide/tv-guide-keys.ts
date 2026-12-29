export const GUIDE_HOLD_MS = 350;

/** The current cell can begin well before the cursor's clock minute. */
export function opensTvGuideGroups(cursor: number, now: number, airing = false): boolean {
  return now >= 0 && (airing || cursor <= now);
}
