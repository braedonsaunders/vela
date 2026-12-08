import type { Card, DetailModel, Vela } from '@vela/core';

export function seasonByKey(detail: DetailModel | undefined, key: string): Card | undefined {
  return key.startsWith('@number:')
    ? detail?.seasons.find(season => String(season.seasonNumber) === key.slice(8))
    : detail?.seasons.find(season => season.id === key);
}

export function openingSeasonName(seasons: readonly Card[] | undefined, id: string, cachedTitle: Card | undefined): string | undefined {
  return seasons?.find(season => season.id === id)?.name ?? cachedTitle?.name;
}

/** Warm the focused season first, then its immediate neighbours in shelf order. */
export function adjacentSeasonIds(seasons: readonly Card[], key?: string): string[] {
  const index = key ? seasons.findIndex(card => card.id === key) : 0;
  if (index < 0) return [];
  return [seasons[index], seasons[index + 1], seasons[index - 1]]
    .flatMap(card => card?.kind === 'season' ? [card.id] : []);
}

export async function warmSeasons(ids: readonly string[], read: (id: string) => Promise<void>, signal: AbortSignal) {
  for (const id of ids) {
    if (signal.aborted) return;
    await read(id);
  }
}

/** A one-season show opens its episodes directly. The show answer can contain only a preview. */
export function inlineSeason(detail: DetailModel | undefined): string {
  return detail?.title[0]?.kind === 'show' && !detail.pending.includes('seasons') && detail.seasons.length === 1
    ? detail.seasons[0]!.id : '';
}

export function seriesDetail(detail: DetailModel | undefined, loaded: DetailModel | undefined, resume?: Card): DetailModel | undefined {
  const title = detail?.title[0];
  if (!detail || detail.pluginContainer || (title?.kind !== 'show' && title?.kind !== 'season')) return detail;
  const season = inlineSeason(detail);
  const episodes = loaded?.episodes ?? detail.episodes;
  const progress = resume ?? episodes.find(episode => episode.progressSeconds > 0 && !episode.played);
  const nextUp = detail.nextUp?.length ? detail.nextUp : progress ? [progress] : loaded?.nextUp ?? detail.nextUp;
  return {
    ...detail, episodes, nextUp,
    pending: season && loaded && !loaded.pending.includes('episodes')
      ? detail.pending.filter(part => part !== 'episodes') : detail.pending,
  };
}

type SeasonPresenter = (title: string, navigate: () => void) => void;
export type SeasonOpenings = Map<string, SeasonPresenter>;
const openingsByStore = new WeakMap<Vela, SeasonOpenings>();

export function seasonOpenings(store: Vela): SeasonOpenings {
  let openings = openingsByStore.get(store);
  if (!openings) {
    openings = new Map();
    openingsByStore.set(store, openings);
  }
  return openings;
}

export function presentSeasonOpening(openings: SeasonOpenings, source: string, presenter: SeasonPresenter): () => void {
  openings.set(source, presenter);
  return () => {
    if (openings.get(source) === presenter) openings.delete(source);
  };
}

export function openSeasonFrom(openings: SeasonOpenings, source: string, title: string | undefined, navigate: () => void) {
  const presenter = openings.get(source);
  if (presenter && title) presenter(title, navigate);
  else navigate();
}
