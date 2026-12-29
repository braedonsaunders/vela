export const GUIDE_NAME_REST = 1000;
export const GUIDE_NAME_END_PAUSE = 850;

export function restingGuideName<T>(hovered: T | undefined, chosen: T | undefined, allowed: boolean, held: boolean, scrolling: boolean) {
  return allowed && !held && !scrolling ? hovered ?? chosen : undefined;
}

export function guideNameTravel(content: number, available: number) {
  const distance = content - available;
  return available > 0 && distance > 0 ? { distance, duration: Math.max(750, distance / 32 * 1000) } : undefined;
}
