// The A–Z jump index (features.libraryJump), as Ether answers it for an unfiltered title-ascending
// listing: `#` before "a", `A`–`Z`, then `~` for anything after "z". The listing and the buckets use
// one sort key folded the way Ether documents it, compared byte-wise, so a bucket's start is where
// its first title lists.
import type * as V from '@vela/protocol/types';

export const JUMP_KEYS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '~'];

const FOLDS: Record<string, string> = { æ: 'ae', œ: 'oe', ß: 'ss', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** From the first letter or digit on, or empty when there is none. */
const fromAlnum = (text: string) => {
  const at = text.search(/[\p{L}\p{N}]/u);
  return at < 0 ? '' : text.slice(at);
};

/** Ether's sort title for a display title (its TitleSortKey): format characters removed, lower case,
 * leading non-alphanumerics skipped unless that leaves nothing (an emoji-only title keeps its
 * symbols, so it sorts after z), one leading English article dropped with any punctuation after it,
 * Latin letters folded to their base (ligatures spelled out, marks after them dropped), and digit
 * runs padded to ten so numbers sort by value. */
export function sortKey(name: string): string {
  let key = name.replace(/\p{Cf}/gu, '').trim().toLowerCase();
  if (!key) return '';
  key = fromAlnum(key) || key;
  const article = /^(?:the|a|an)\s/u.exec(key);
  const rest = article ? key.slice(article[0].length).trim() : '';
  if (rest) key = fromAlnum(rest) || rest;
  let folded = '';
  let latin = false;
  for (const char of key) {
    if (latin && /\p{M}/u.test(char)) continue;
    latin = char in FOLDS || /\p{Script=Latin}/u.test(char);
    folded += FOLDS[char] ?? (latin ? char.normalize('NFD').replace(/\p{M}/gu, '') : char);
  }
  return folded.replace(/\d+/g, digits => (digits.replace(/^0+/, '') || '0').padStart(10, '0'));
}

/** The title-ascending listing order: the sort key byte-wise, then the id. */
export function byTitle(a: { id: string; title: { name: string } }, b: { id: string; title: { name: string } }): number {
  return Buffer.compare(Buffer.from(sortKey(a.title.name)), Buffer.from(sortKey(b.title.name))) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The bucket a title lists under. */
export function jumpKey(name: string): string {
  const first = sortKey(name).charAt(0);
  if (!first || first < 'a') return '#';
  return first <= 'z' ? first.toUpperCase() : '~';
}

/** Non-empty buckets, in listing order, for titles already in that order. */
export function jumpIndex(names: readonly string[]): V.LibraryJumpContents {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(jumpKey(name), (counts.get(jumpKey(name)) ?? 0) + 1);
  const buckets = JUMP_KEYS.filter(key => counts.has(key)).map(key => ({ key, label: key === '~' ? '…' : key, count: counts.get(key)! }));
  return { buckets, total: names.length };
}

/** Where a `from` listing starts: the first title in that bucket or a later one. */
export function jumpStart(names: readonly string[], from: string): number {
  const rank = JUMP_KEYS.indexOf(from);
  const start = names.findIndex(name => JUMP_KEYS.indexOf(jumpKey(name)) >= rank);
  return start < 0 ? names.length : start;
}
