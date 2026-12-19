import { useEffect, useState } from 'react';
import { msg, type Card } from '@vela/core';
import { useVela } from '@vela/core/react';
export { playQueueEpisodes } from './paused-rails-model';

/** The next playable title, undefined while looking it up, or null when there is none. */
export function useNextTitle(title: Card | undefined): Card | null | undefined {
  const vela = useVela();
  const [found, setFound] = useState<{ of: string; next: Card | null } | null>(null);
  const kind = !title?.media && (title?.kind === 'episode' || title?.kind === 'movie') ? title.kind : undefined;
  const id = title?.id, showId = title?.showId, seasonId = title?.seasonId, seasonNumber = title?.seasonNumber;
  useEffect(() => {
    if (!id || !kind) return;
    let current = true;
    vela.playback.nextTitle({ id, kind, showId, ...(seasonId ? { seasonId } : {}), ...(seasonNumber !== undefined ? { seasonNumber } : {}) })
      .then(next => { if (current) setFound({ of: id, next }); }, () => { if (current) setFound({ of: id, next: null }); });
    return () => { current = false; };
  }, [vela, id, kind, showId, seasonId, seasonNumber]);
  if (!id || !kind) return null;
  return found?.of === id ? found.next : undefined;
}

/** Upcoming episodes after `title` for the paused Play Queue rail (empty for non-episodes or while loading). */
export function useNextEpisodes(title: Card | undefined, limit = 10): Card[] {
  const vela = useVela();
  const [found, setFound] = useState<{ of: string; episodes: Card[] } | null>(null);
  const isEpisode = !title?.media && title?.kind === 'episode';
  const id = isEpisode ? title?.id : undefined;
  const showId = isEpisode ? title?.showId : undefined;
  const seasonId = isEpisode ? title?.seasonId : undefined;
  const seasonNumber = isEpisode ? title?.seasonNumber : undefined;
  useEffect(() => {
    if (!id) return;
    let current = true;
    vela.playback.nextEpisodes(
      { id, kind: 'episode', showId, ...(seasonId ? { seasonId } : {}), ...(seasonNumber !== undefined ? { seasonNumber } : {}) },
      limit,
    ).then(
      episodes => { if (current) setFound({ of: id, episodes }); },
      () => { if (current) setFound({ of: id, episodes: [] }); },
    );
    return () => { current = false; };
  }, [vela, id, showId, seasonId, seasonNumber, limit]);
  if (!id) return [];
  return found?.of === id ? found.episodes : [];
}

/** The successor's name as the player offers it: "S1 · E3 · Name", or the name. */
export function nextTitleLabel(title: Card): string {
  return title.kind === 'episode' && title.seasonNumber && title.episodeNumber
    ? msg('ui.sSeasonEEpisodeTitle', { season: title.seasonNumber, episode: title.episodeNumber, title: title.name })
    : title.name;
}

export function nextButtonLabel(next: { episode: Card; label: string }): string {
  return msg(next.episode.kind === 'movie' ? 'player.nextFilmNamed' : 'player.nextEpisodeNamed', { name: next.label });
}
