export const GUIDE_NAME_REST = 1000;
export const GUIDE_NAME_END_PAUSE = 850;
/** A long name slides again after this rest, for as long as it stays chosen. The native guides hold the same value. */
export const GUIDE_NAME_AGAIN = 3000;
export const GUIDE_NAME_MIN_TRAVEL = 750;
export const GUIDE_NAME_SPEED = 32;

export function restingGuideName<T>(hovered: T | undefined, chosen: T | undefined, allowed: boolean, held: boolean, scrolling: boolean) {
  return allowed && !held && !scrolling ? hovered ?? chosen : undefined;
}

export function guideNameTravel(content: number, available: number) {
  const distance = content - available;
  return available > 0 && distance > 0 ? { distance, duration: Math.max(GUIDE_NAME_MIN_TRAVEL, distance / GUIDE_NAME_SPEED * 1000) } : undefined;
}

/** Match the wide rail's two-line block. The last line is ellipsized by the painter. */
export function guideNameLines(name: string, width: number, measure: (text: string) => number) {
  if (measure(name) <= width) return { first: name, second: '', overflow: false };
  const chars = Array.from(name);
  let low = 0, high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(chars.slice(0, middle).join('')) <= width) low = middle;
    else high = middle - 1;
  }
  if (!low) return { first: name, second: '', overflow: true };
  const prefix = chars.slice(0, low).join('');
  const rest = chars.slice(low).join('');
  const boundary = /\s+\S*$/.exec(prefix);
  const breakWord = !/^\s/.test(rest) && boundary && boundary.index > 0 ? boundary.index : undefined;
  if (breakWord === undefined && !/^\s/.test(rest) && !/\s$/.test(prefix)) {
    const wordEnd = name.search(/\s/u);
    const first = wordEnd < 0 ? name : name.slice(0, wordEnd);
    return { first, second: wordEnd < 0 ? '' : name.slice(wordEnd).trimStart(), overflow: true };
  }
  const first = breakWord === undefined ? prefix.trimEnd() : prefix.slice(0, breakWord);
  const second = (breakWord === undefined ? rest : prefix.slice(breakWord) + rest).trimStart();
  return { first, second, overflow: measure(second) > width };
}
