export const GUIDE_RETURN_TO_NOW_MS = 30 * 60_000;

/** Remember when a retained guide last stopped being visible. */
export function guideReturnClock(visible: boolean, now = Date.now) {
  let hiddenAt: number | undefined;
  return (shown: boolean): 'short' | 'stale' | undefined => {
    if (shown === visible) return;
    visible = shown;
    const at = now();
    if (!shown) {
      hiddenAt = at;
      return;
    }
    const elapsed = hiddenAt === undefined ? 0 : at - hiddenAt;
    hiddenAt = undefined;
    return elapsed >= GUIDE_RETURN_TO_NOW_MS ? 'stale' : 'short';
  };
}
