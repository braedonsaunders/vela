import { VelaError } from '../adapter/errors';
import type { Channel, Page } from '../wire';
import { guideModelTrace } from './diagnostics';

async function readPages<T>(read: (cursor?: string) => Promise<Page<T>>, first?: (items: T[]) => void,
  prefix?: (items: readonly T[]) => void, beforePage?: () => Promise<void> | undefined): Promise<T[]> {
  const items: T[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const waiting = cursor && beforePage?.();
    if (waiting) await waiting;
    const started = performance.now();
    const page = await read(cursor);
    guideModelTrace('page', page.items.length, Math.round(performance.now() - started));
    items.push(...page.items);
    if (page.continuation === 'exhausted') break;
    if (page.continuation === 'unknown') throw new Error('Guide pagination is incomplete');
    if (!page.nextCursor || cursors.has(page.nextCursor)) throw new Error('Invalid guide continuation');
    if (first) { first([...items]); first = undefined; }
    prefix?.(items);
    cursor = page.nextCursor;
    cursors.add(cursor);
  } while (true);
  return items;
}

/** The listings changed on the server between two pages. */
export function guidePagesExpired(error: unknown): boolean {
  return error instanceof VelaError && error.status === 409 && error.detail.code === 'cursor_expired';
}

/** A busy server can change its listings again during the second read, so start over a few times. */
const RESTARTS = 3;

/** Every page. `first` gets the first page as soon as it is here when more follow. */
export async function readGuidePages<T>(read: (cursor?: string) => Promise<Page<T>>, first?: (items: T[]) => void,
  prefix?: (items: readonly T[]) => void, beforePage?: () => Promise<void> | undefined): Promise<T[]> {
  for (let restart = 0; ; restart++) {
    try { return await readPages(read, first, prefix, beforePage); }
    catch (error) { if (restart === RESTARTS || !guidePagesExpired(error)) throw error; }
  }
}

/** Only this revision, when supplied, is comparable to the lineup event. */
export type ChannelPage = Page<Channel> & { channelsRevision?: string };
export type LineupRevision = (revision: string | undefined) => void;

export function readLineupPages(read: (cursor?: string) => Promise<ChannelPage>, first?: (items: Channel[]) => void,
  prefix?: (items: readonly Channel[]) => void, beforePage?: () => Promise<void> | undefined, revision?: LineupRevision): Promise<Channel[]> {
  return readGuidePages(async cursor => {
    const page = await read(cursor);
    // A cursor restart takes its revision from the new chain, not the failed chain.
    if (!cursor || page.channelsRevision !== undefined) revision?.(page.channelsRevision);
    return page;
  }, first, prefix, beforePage);
}
