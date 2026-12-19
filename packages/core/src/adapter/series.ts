import type { Title, TitleDetail } from '../wire';
import type { ServerAdapter } from './index';
import { hasWatchOrder } from './capabilities';

/** Numbered seasons/episodes in order; season zero (specials) follows the regular run. */
export function seriesOrder(items: Title[]): Title[] {
  const season = (t: Title) => t.seasonNumber === 0 ? Infinity : t.seasonNumber ?? Infinity;
  return [...items].sort((a, b) => {
    const sa = season(a), sb = season(b);
    return (sa === sb ? 0 : sa < sb ? -1 : 1) || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0);
  });
}

/** An episode as far as finding the one after it needs: itself, its show and its season. */
export interface EpisodeRef { id: string; showId?: string; seasonId?: string; seasonNumber?: number }

/** Seasons after the episode's own that are read for a first episode before giving up (empty ones are skipped). */
const SEASONS_AHEAD = 3;

/** Default number of upcoming episodes collected for the paused Play Queue rail. */
export const PLAY_QUEUE_LIMIT = 10;

/**
 * The episode after `episode` in its series, in series order, or null: the last one, or a series
 * that cannot be read. A season's detail lists all of its episodes; a show's may list only some
 * (a default season), so the episode's season is read first, then the show's own list, then the
 * seasons that follow it, for their first episode.
 */
export async function episodeAfter(episode: EpisodeRef, detail: (id: string) => Promise<TitleDetail>): Promise<Title | null> {
  return (await episodesAfter(episode, detail, 1))[0] ?? null;
}

/**
 * Up to `limit` episodes after `episode` in its series, in series order: the remainder of its own
 * season followed by subsequent seasons (at most `SEASONS_AHEAD` seasons ahead).
 */
export async function episodesAfter(
  episode: EpisodeRef,
  detail: (id: string) => Promise<TitleDetail>,
  limit = PLAY_QUEUE_LIMIT,
): Promise<Title[]> {
  if (limit <= 0) return [];
  const read = (id: string) => detail(id).catch(() => null);
  const seen = new Set<string>([episode.id]);
  const upcoming: Title[] = [];
  const push = (list: Title[]) => {
    for (const item of list) {
      if (upcoming.length >= limit) break;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      upcoming.push(item);
    }
  };
  const after = (list: Title[] | undefined): Title[] | undefined => {
    const ordered = seriesOrder((list ?? []).filter(t => t.kind === 'episode'));
    const at = ordered.findIndex(t => t.id === episode.id);
    return at < 0 ? undefined : ordered.slice(at + 1);
  };
  // undefined: not listed here; empty array: listed last in its season.
  let sameSeason = episode.seasonId ? after((await read(episode.seasonId))?.episodes) : undefined;
  if (sameSeason) push(sameSeason);
  if (upcoming.length >= limit || !episode.showId) return upcoming;
  const show = await read(episode.showId);
  if (!show) return upcoming;
  if (sameSeason === undefined) {
    sameSeason = after(show.episodes);
    if (sameSeason) push(sameSeason);
    if (upcoming.length >= limit) return upcoming;
  }
  const seasons = seriesOrder((show.seasons ?? []).filter(t => t.kind === 'season'));
  const own = seasons.findIndex(s => episode.seasonId ? s.id === episode.seasonId : episode.seasonNumber !== undefined && s.seasonNumber === episode.seasonNumber);
  if (own < 0) return upcoming;
  // Known only by its season number: that season's own list, before skipping ahead (#1204).
  if (!episode.seasonId && sameSeason === undefined) {
    sameSeason = after((await read(seasons[own]!.id))?.episodes);
    if (sameSeason) push(sameSeason);
    if (upcoming.length >= limit) return upcoming;
  }
  for (const season of seasons.slice(own + 1, own + 1 + SEASONS_AHEAD)) {
    const ordered = seriesOrder(((await read(season.id))?.episodes ?? []).filter(t => t.kind === 'episode'));
    push(ordered);
    if (upcoming.length >= limit) break;
  }
  return upcoming;
}

/** The player's single successor decision for the Up Next preview, countdown and manual advance. */
export async function playbackSuccessor(title: EpisodeRef & { kind: 'movie' | 'episode' }, adapter: ServerAdapter): Promise<Title | null> {
  if (hasWatchOrder(adapter)) {
    const next = await adapter.watchOrderNextUp(title.id).catch(() => undefined);
    if (next !== undefined) return next;
  }
  return title.kind === 'episode' && title.showId ? episodeAfter(title, id => adapter.detail(id)) : null;
}

/**
 * Upcoming episodes after `title` for the paused Play Queue rail, aligned with `playbackSuccessor`
 * so the first entry matches Up Next whenever the server offers one.
 */
export async function upcomingEpisodes(
  title: EpisodeRef & { kind: 'movie' | 'episode' },
  adapter: ServerAdapter,
  limit = PLAY_QUEUE_LIMIT,
): Promise<Title[]> {
  if (title.kind !== 'episode' || limit <= 0) return [];
  const next = hasWatchOrder(adapter) ? await adapter.watchOrderNextUp(title.id).catch(() => undefined) : undefined;
  if (next === null) return [];
  const rest = title.showId ? await episodesAfter(title, id => adapter.detail(id), limit) : [];
  if (!next || next.kind !== 'episode') return rest;
  const result: Title[] = [next];
  for (const item of rest) {
    if (result.length >= limit) break;
    if (item.id !== next.id) result.push(item);
  }
  return result;
}
