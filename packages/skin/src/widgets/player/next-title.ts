import { useEffect, useState } from 'react';
import { msg, type Card } from '@vela/core';
import { useVela } from '@vela/core/react';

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

/** The successor's name as the player offers it: "S1 · E3 · Name", or the name. */
export function nextTitleLabel(title: Card): string {
  return title.kind === 'episode' && title.seasonNumber && title.episodeNumber
    ? msg('ui.sSeasonEEpisodeTitle', { season: title.seasonNumber, episode: title.episodeNumber, title: title.name })
    : title.name;
}

export function nextButtonLabel(next: { episode: Card; label: string }): string {
  return msg(next.episode.kind === 'movie' ? 'player.nextFilmNamed' : 'player.nextEpisodeNamed', { name: next.label });
}
