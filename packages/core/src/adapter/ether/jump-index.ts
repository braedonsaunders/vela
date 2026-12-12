// Ether's `/libraries/{id}/jump` parser (features.libraryJump): turns the buckets into cumulative
// start offsets in the listing's own order and keeps each key to start the listing there (`from`).
// Never re-sorts or invents letters or labels; anything malformed returns empty, so no strip is drawn.
import type { LibraryJumpBucket } from '../../models';

function count(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
}

function text(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

/** Ether's bucket keys, in listing order: `#`, `A` to `Z`, then `~`. */
const KEYS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '~'];

/** Parses a `LibraryJumpContents` answer into non-empty buckets with cumulative offsets and `from` keys.
 * Keys must be Ether's own, each at most once and in listing order, or no index is used. */
export function parseEtherJumpIndex(answer: unknown): LibraryJumpBucket[] {
  if (!answer || typeof answer !== 'object') return [];
  const { buckets: entries, total } = answer as { buckets?: unknown; total?: unknown };
  if (!Array.isArray(entries)) return [];
  const buckets: LibraryJumpBucket[] = [];
  let rank = -1;
  let offset = 0;
  for (const item of entries) {
    if (!item || typeof item !== 'object') return [];
    const entry = item as { key?: unknown; label?: unknown; count?: unknown };
    const size = count(entry.count);
    const next = typeof entry.key === 'string' ? KEYS.indexOf(entry.key) : -1;
    // Every bucket names its own label: a missing, numeric or blank one is a malformed answer.
    const label = text(entry.label);
    if (size === undefined || next <= rank || label === undefined) return [];
    rank = next;
    if (size === 0) continue;
    const key = KEYS[next]!;
    buckets.push({ key, label, count: size, startOffset: offset, from: key });
    offset += size;
  }
  // The answer's total is the sum of its counts; a mismatch means the offsets cannot be trusted.
  return count(total) === offset ? buckets : [];
}
