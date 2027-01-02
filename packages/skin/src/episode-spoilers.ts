import { msg, numeral, type Card, type EpisodeSpoilerSettings } from '@vela/core';

type EpisodeWatch = Pick<Card, 'kind' | 'played' | 'progressSeconds'>;

export function episodeSpoilersFor(card: EpisodeWatch, settings?: EpisodeSpoilerSettings): EpisodeSpoilerSettings | undefined {
  if (card.kind === 'episode' && !card.played && card.progressSeconds <= 0) return settings;
}

export function numberedEpisode(episode: number): string {
  return episode > 0 ? msg('marquee.episodeNumber', { episode: numeral(episode) }) : msg('ui.episode');
}

/** The display copy used by cards, detail pages and player previews. Empty artwork uses the surface's placeholder. */
export function episodeSpoilerCard(card: Card, settings?: EpisodeSpoilerSettings): Card {
  return maskSpoilers(card, episodeSpoilersFor(card, settings));
}

/** A curated film preview follows the same unwatched rule as the next episode. */
export function playbackSuccessorSpoilerCard(card: Card, settings?: EpisodeSpoilerSettings): Card {
  if (card.kind === 'movie' && !card.played && card.progressSeconds <= 0) return maskSpoilers(card, settings);
  return episodeSpoilerCard(card, settings);
}

function maskSpoilers(card: Card, spoilers?: EpisodeSpoilerSettings): Card {
  if (!spoilers) return card;
  const { hideEpisodeNames, hideEpisodeSummaries, hideEpisodeStills } = spoilers;
  if (!hideEpisodeNames && !hideEpisodeSummaries && !hideEpisodeStills) return card;
  return {
    ...card,
    ...(hideEpisodeNames ? { name: card.kind === 'movie' ? msg('ui.film') : numberedEpisode(card.episodeNumber) } : {}),
    ...(hideEpisodeSummaries ? { summary: '' } : {}),
    ...(hideEpisodeStills ? { poster: '', backdrop: '', thumbnail: '', logo: '', accent: '' } : {}),
  };
}
