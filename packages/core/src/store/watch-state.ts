import { msg } from '../i18n';
import type { Card, DetailModel, HomeModel, LibraryModel, CollectionModel, Row } from '../models';
import type { WatchRequest, WatchState } from '../wire';
import type { VelaState } from './index';
import type { Loadable } from './state';
import type { LikedList, MusicState } from './music';

export type Change = Omit<WatchRequest, 'idempotencyKey'> & {
  positionSeconds?: number;
  progressLabel?: string;
  season?: Pick<Card, 'showId' | 'seasonNumber'>;
};

export interface CardWatchSnapshot extends WatchState { progressLabel: string }
export function cardWatch(card: Card): CardWatchSnapshot {
  return {
    positionSeconds: card.progressSeconds,
    played: card.played,
    favorite: card.favorite ?? false,
    watchlisted: card.watchlisted ?? false,
    ...(card.notInterested !== undefined ? { notInterested: card.notInterested } : {}),
    ...(card.thumbsUp !== undefined ? { thumbsUp: card.thumbsUp } : {}),
    progressLabel: card.progressLabel,
  };
}

function matchesWatch(card: Card, id: string, change: Change): boolean {
  if (card.id === id) return true;
  if (change.played !== false) return false;
  // Ether episode cards can carry the season number without the season ID.
  const season = change.season;
  return card.showId === id || card.seasonId === id || (
    card.kind === 'episode' && !!season?.showId && card.showId === season.showId && card.seasonNumber === season.seasonNumber
  );
}

export function changeCardWatch(card: Card, id: string, change: Change): Card {
  if (!matchesWatch(card, id, change)) return card;
  const played = change.played ?? card.played;
  const position = change.played !== undefined ? 0 : change.positionSeconds ?? card.progressSeconds;
  return {
    ...card,
    played,
    progressSeconds: position,
    progressLabel: change.played !== undefined ? '' : change.progressLabel ?? card.progressLabel,
    ...(change.favorite !== undefined ? { favorite: change.favorite } : {}),
    ...(change.notInterested !== undefined || change.thumbsUp === true
      ? { notInterested: change.notInterested === true } : {}),
    ...(change.thumbsUp !== undefined || change.notInterested === true
      ? { thumbsUp: change.notInterested === true ? false : change.thumbsUp === true } : {}),
    ...(change.watchlisted !== undefined ? { watchlisted: change.watchlisted } : {}),
  };
}

const cards = (values: Card[], id: string, change: Change) => values.map(card => changeCardWatch(card, id, change));
/** A row after one viewer mutation: a progress row drops a title whose progress was cleared. */
export const watchRow = (value: Row, id: string, change: Change): Row => row(value, id, change);
const row = (value: Row, id: string, change: Change): Row => !value.items.some(card => matchesWatch(card, id, change)) ? value : ({
  ...value,
  items: change.notInterested === true || (value.purpose === 'continue' && change.played !== undefined)
    || (value.purpose === 'continue' && change.continueWatching === false)
    ? value.items.filter(card => !matchesWatch(card, id, change))
    : cards(value.items, id, change),
});
const load = <T>(known: Loadable<T>, map: (value: T) => T): Loadable<T> => known.value ? { ...known, value: map(known.value) } : known;

function detail(value: DetailModel, id: string, change: Change): DetailModel {
  const own = value.title.some(card => matchesWatch(card, id, change));
  return {
    ...value,
    title: cards(value.title, id, change), seasons: cards(value.seasons, id, change), episodes: cards(value.episodes, id, change),
    nextUp: value.nextUp ? cards(value.nextUp, id, change) : value.nextUp,
    related: value.related.map(item => row(item, id, change)),
    ...(own && change.played !== undefined ? { resumeSeconds: 0, resumePosition: '' } : {}),
  };
}

export function homeWatch(home: HomeModel, id: string, change: Change): HomeModel {
  const targets = change.played === false
    ? new Map([...home.hero, ...home.rows.flatMap(row => row.items)]
      .filter(card => matchesWatch(card, id, change)).map(card => [card.id, card]))
    : undefined;
  return {
    ...home,
    hero: cards(home.hero, id, change),
    rows: home.rows.map(item => row(item, id, change)),
    heroActions: targets ? home.heroActions.map(action => {
      if (action.action !== 'resume' || (action.targetId !== id && !targets.has(action.targetId))) return action;
      const target = targets.get(action.targetId);
      const actionLabel = target?.kind === 'episode' && target.seasonNumberLabel && target.episodeNumberLabel
        ? msg('hero.action.playEpisode', { season: target.seasonNumberLabel, episode: target.episodeNumberLabel })
        : msg('hero.action.play');
      return { ...action, action: 'play', actionLabel, actionDetail: '', progress: 0 };
    }) : home.heroActions,
  };
}

/** The viewer's liked lists (Liked Songs, Your Library's albums and artists) after a like changes:
 * an unliked title leaves them at once; a new like arrives with the list's next read. */
export function likedAfter(liked: MusicState['liked'], id: string, change: Change): MusicState['liked'] {
  if (change.favorite !== false) return liked;
  let changed = false;
  const next: MusicState['liked'] = {};
  for (const [role, known] of Object.entries(liked)) {
    const list: LikedList | undefined = known?.value;
    if (!known || !list?.items.some(item => item.id === id)) { next[role] = known; continue; }
    changed = true;
    const items = list.items.filter(item => item.id !== id);
    next[role] = { ...known, value: { ...list, items, total: Math.max(items.length, list.total - (list.items.length - items.length)) } };
  }
  return changed ? next : liked;
}

/** Optimistically apply one viewer mutation everywhere the title is currently drawn. */
export function optimisticWatchState(state: VelaState, id: string, change: Change): VelaState {
  const mapRecord = <T>(record: Record<string, Loadable<T>>, map: (value: T) => T) =>
    Object.fromEntries(Object.entries(record).map(([key, known]) => [key, load(known, map)]));
  return {
    ...state,
    home: state.home.value ? { ...state.home, value: homeWatch(state.home.value, id, change) } : state.home,
    titles: mapRecord(state.titles, value => detail(value, id, change)),
    related: mapRecord(state.related, value => value.map(item => row(item, id, change))),
    rows: mapRecord(state.rows, value => row(value, id, change)),
    library: mapRecord(state.library, value => {
      let items = cards(value.items, id, change);
      if (change.notInterested === true) items = items.filter(card => card.id !== id);
      if (change.played !== undefined && value.playedFilter) items = items.filter(card => !matchesWatch(card, id, change) || String(card.played) === value.playedFilter);
      if (change.favorite !== undefined && value.favoriteFilter) items = items.filter(card => card.id !== id || card.favorite === true);
      return { ...value, items } as LibraryModel;
    }),
    collections: mapRecord(state.collections, value => ({ ...value, items: change.notInterested === true ? value.items.filter(card => !matchesWatch(card, id, change)) : cards(value.items, id, change) } as CollectionModel)),
    ...(state.music ? { music: { ...state.music, liked: likedAfter(state.music.liked, id, change) } } : {}),
    search: {
      ...state.search,
      sections: state.search.sections?.map(section => section.id === state.auth.serverId ? {
        ...section, results: section.results.map(result => result.viewer === state.auth.viewerId && matchesWatch(result.card, id, change)
          ? { ...result, card: changeCardWatch(result.card, id, change) } : result),
      } : section),
      fast: { ...state.search.fast, items: cards(state.search.fast.items, id, change) },
      descriptive: { ...state.search.descriptive, items: cards(state.search.descriptive.items, id, change) },
      ai: { ...state.search.ai, items: cards(state.search.ai.items, id, change) },
    },
  };
}

type Undo = (current: unknown) => unknown;

function fields(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function sameEntry(current: unknown, optimistic: unknown): boolean {
  if (!fields(optimistic)) return true;
  if (!fields(current)) return false;
  return current.id === optimistic.id && current.entryId === optimistic.entryId;
}

/** Capture only changed fields. Roll each back against the value this action wrote. */
function watchUndo(before: unknown, optimistic: unknown): Undo | undefined {
  if (Object.is(before, optimistic)) return;
  if (Array.isArray(before) && Array.isArray(optimistic)) {
    if (before.length !== optimistic.length) {
      // Watch actions only filter arrays. Match surviving entries so their newer fields stay intact.
      let kept = 0;
      const slots = before.map(value => value === optimistic[kept] ? kept++ : -1);
      if (kept !== optimistic.length) return current => current === optimistic ? before : current;
      return current => {
        if (!Array.isArray(current) || current.length !== optimistic.length
            || !current.every((value, index) => sameEntry(value, optimistic[index]))) return current;
        return slots.map((slot, index) => slot < 0 ? before[index] : current[slot]);
      };
    }
    const undo = optimistic.map((value, index) => watchUndo(before[index], value));
    if (!undo.some(Boolean)) return;
    return current => {
      if (!Array.isArray(current) || current.length !== optimistic.length
          || !current.every((value, index) => sameEntry(value, optimistic[index]))) return current;
      const next = current.map((value, index) => undo[index] ? undo[index]!(value) : value);
      return next.some((value, index) => !Object.is(value, current[index])) ? next : current;
    };
  }
  if (fields(before) && fields(optimistic)) {
    const changes = Object.keys(optimistic).flatMap(key => {
      const undo = watchUndo(before[key], optimistic[key]);
      return undo ? [{ key, undo, present: Object.hasOwn(before, key) }] : [];
    });
    if (!changes.length) return;
    return current => {
      if (!fields(current)) return current;
      let next = current;
      for (const { key, undo, present } of changes) {
        const value = undo(current[key]);
        if (Object.is(value, current[key])) continue;
        if (next === current) next = { ...current };
        if (!present && value === undefined) delete next[key];
        else next[key] = value;
      }
      return next;
    };
  }
  return current => Object.is(current, optimistic) ? before : current;
}

export function optimisticTitleWatch(state: VelaState, id: string, change: Change) {
  const next = optimisticWatchState(state, id, change);
  const oldHidden = state.titleFeedback?.hidden.has(id) ?? false;
  const hidden = change.notInterested === true || (change.notInterested !== false && change.thumbsUp !== true && oldHidden);
  const setHidden = (current: VelaState, value: boolean): VelaState => {
    if (!current.titleFeedback || current.titleFeedback.hidden.has(id) === value) return current;
    const hidden = new Set(current.titleFeedback.hidden);
    if (value) hidden.add(id);
    else hidden.delete(id);
    return { ...current, titleFeedback: { ...current.titleFeedback, hidden } };
  };
  const undo = watchUndo(state, next);
  return {
    next: setHidden(next, hidden),
    rollback(current: VelaState): VelaState {
      const rolledBack = undo ? undo(current) as VelaState : current;
      return oldHidden !== hidden && rolledBack.titleFeedback?.hidden.has(id) === hidden
        ? setHidden(rolledBack, oldHidden) : rolledBack;
    },
  };
}

export function watchInState(state: VelaState, id: string): CardWatchSnapshot | undefined {
  const home = state.home.value;
  const found = home?.hero.find(card => card.id === id)
    ?? home?.rows.flatMap(item => item.items).find(card => card.id === id)
    ?? Object.values(state.titles).flatMap(known => known.value ? [...known.value.title, ...known.value.episodes] : []).find(card => card.id === id)
    ?? state.search.fast.items.find(card => card.id === id);
  return found ? cardWatch(found) : undefined;
}
