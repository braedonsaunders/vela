// A watched position applied to models already drawn, before the server's answer arrives: the
// title's resume point, its cards' progress (Continue Watching, the hero) and the hero's resume
// detail. The server's next read replaces these with its own.
import type { Card, DetailModel, HeroAction, HomeModel, Row } from '../models';
import { clock, duration as timeLeft, msg, percent } from '../i18n';
import { withPlaybackDuration } from './models';

/** Where the viewer left a title: a position, or finished. */
export interface Watched {
  titleId: string;
  positionSeconds: number;
  finished: boolean;
  played?: boolean;
  durationSeconds?: number;
  /** When the server says the title was last viewed, as it acknowledged this place (its watch
   * state's `lastViewedAt`), if it said. */
  viewedAt?: string;
  /** Orders stops of one title that carry the same values (a replay to the same place). */
  sequence?: number;
  pending?: boolean;
}

export function watchedProgressCard(value: Card, watched: Watched, reset = false): Card {
  if (value.id !== watched.titleId) return value;
  const next = withPlaybackDuration(value, watched.durationSeconds);
  const progressSeconds = watched.finished ? 0 : watched.positionSeconds;
  const played = watched.played ?? (watched.finished || next.played);
  const progressLabel = !reset && next.durationSeconds
    ? percent(Math.min(1, Math.max(0, progressSeconds / next.durationSeconds))) : '';
  const lastViewedAt = watched.played === undefined ? watched.viewedAt ?? next.lastViewedAt : watched.viewedAt;
  return next.progressSeconds === progressSeconds && next.played === played &&
    next.progressLabel === progressLabel && next.lastViewedAt === lastViewedAt
    ? next : { ...next, progressSeconds, played, progressLabel, lastViewedAt };
}

/** Where a server card says the viewer is in its title. */
export function watchedCard(value: Card): Watched {
  return { titleId: value.id, positionSeconds: value.progressSeconds, finished: value.played && !value.progressSeconds,
    ...(value.durationSeconds ? { durationSeconds: value.durationSeconds } : {}), ...(value.lastViewedAt ? { viewedAt: value.lastViewedAt } : {}) };
}

/** Project the action and remaining time for the hero's actual playback target. */
export function watchedHeroAction(action: HeroAction, target: Card | undefined, watched: Watched): HeroAction {
  if ((action.targetId || action.heroId) !== watched.titleId ||
      (action.action !== 'resume' && action.action !== 'play')) return action;
  const position = watched.finished ? 0 : watched.positionSeconds;
  const kind = position > 0 ? 'resume' : 'play';
  const duration = watched.durationSeconds ?? target?.durationSeconds ?? 0;
  const progress = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const actionDetail = position > 0 && duration > position ? msg('hero.detail.remaining', { time: timeLeft(duration - position) }) : '';
  const actionLabel = kind === action.action ? action.actionLabel
    : target?.kind === 'episode' && target.seasonNumberLabel && target.episodeNumberLabel
      ? msg(`hero.action.${kind}Episode`, { season: target.seasonNumberLabel, episode: target.episodeNumberLabel })
      : msg(`hero.action.${kind}`);
  return kind === action.action && progress === action.progress && actionDetail === action.actionDetail
    ? action : { ...action, action: kind, actionLabel, progress, actionDetail };
}

export function homeWatched(home: HomeModel, watched: Watched): HomeModel {
  const hero = home.hero.map(value => watchedProgressCard(value, watched));
  // Rows that do not show the title keep their objects, so only what changed draws again.
  const rows = home.rows.map(row => {
    if (!row.items.some(value => value.id === watched.titleId)) return row;
    return { ...row, items: row.items.map(value => watchedProgressCard(value, watched)) };
  });
  return {
    ...home,
    hero,
    heroActions: home.heroActions.map(action => watchedHeroAction(action, [...hero, ...rows.flatMap(row => row.items)].find(each => each.id === watched.titleId), watched)),
    rows,
  };
}

/** A server-owned progress shelf: Continue Watching (Reading, Listening) or Next Up. */
export const progressRow = (row: Row) => row.purpose === 'continue' || row.purpose === 'nextUp';

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * A fresh card drawn over the one already shown. The shown object when nothing about it changed,
 * so nothing draws again; otherwise the fresh card with the shown artwork, so a picture re-signed
 * for the same title is never reloaded and faded in again while the viewer looks at it.
 */
export function freshCard(shown: Card | undefined, fresh: Card): Card {
  if (!shown || shown.id !== fresh.id) return fresh;
  const next: Card = { ...fresh,
    poster: shown.poster || fresh.poster, posterFit: shown.poster ? shown.posterFit : fresh.posterFit,
    backdrop: shown.backdrop || fresh.backdrop, backdropFit: shown.backdrop ? shown.backdropFit : fresh.backdropFit,
    backdropTitled: shown.backdrop ? shown.backdropTitled : fresh.backdropTitled,
    ...(shown.thumbnail || fresh.thumbnail ? { thumbnail: shown.thumbnail || fresh.thumbnail,
      thumbnailFit: shown.thumbnail ? shown.thumbnailFit : fresh.thumbnailFit } : {}),
    logo: shown.logo || fresh.logo };
  return sameValue(shown, next) ? shown : next;
}

/** A fresh row drawn over the one already shown: the shown object when nothing changed, and every
 * card it still holds through freshCard. */
export function freshRow(shown: Row | undefined, fresh: Row): Row {
  if (!shown) return fresh;
  // A row given another shape shows other pictures: those on show are the old shape's.
  const known = new Map(shown.card === fresh.card ? shown.items.map(value => [value.id, value]) : []);
  const items = fresh.items.map(value => freshCard(known.get(value.id), value));
  const next = { ...fresh, items };
  const sameItems = items.length === shown.items.length && items.every((value, index) => value === shown.items[index]);
  return sameItems && sameValue({ ...shown, items: [] }, { ...next, items: [] }) ? shown : next;
}

/** A card's progress (where the viewer is, finished, a book's place) taken from a fresh copy of it. */
function withProgress(shown: Card, fresh: Card | undefined): Card {
  if (!fresh) return shown;
  const media = shown.media && fresh.media ? { ...shown.media, readingFraction: fresh.media.readingFraction, readingLocator: fresh.media.readingLocator, readingLabel: fresh.media.readingLabel } : shown.media;
  const next: Card = { ...withPlaybackDuration(shown, fresh.durationSeconds), progressSeconds: fresh.progressSeconds, progressLabel: fresh.progressLabel, played: fresh.played, lastViewedAt: fresh.lastViewedAt, ...(media ? { media } : {}) };
  return sameValue(shown, next) ? shown : next;
}

/** What a row is, for matching it across reads without a key: a plugin's surface row by its plugin,
 * surface and library; a feed row by its purpose, name and library. */
function what(row: Row): string {
  if (row.surface) return `surface\u0000${row.plugin ?? ''}\u0000${row.surface}\u0000${row.library ?? ''}`;
  return `feed\u0000${row.purpose}\u0000${row.sourceName ?? row.name}\u0000${row.library ?? ''}`;
}

/** What a row draws as: kept across reads that re-mint its id (Row.drawnAs), else its key, else its id. */
export const drawnAs = (row: Row): string => row.drawnAs ?? row.key ?? row.id;

/**
 * The same row in a newer read, for each fresh row that has one among `shown`: the same id; else
 * the same server key; else, when neither carries a key, the same surface (plugin, surface,
 * library) or the same purpose, name and library, provided exactly one row on each side has it.
 * A row the server re-minted (its id changes with the feed after playback) is still matched; two
 * rows that cannot be told apart are not.
 */
export function matchRows(shown: readonly Row[], fresh: readonly Row[]): Map<Row, Row> {
  const matched = new Map<Row, Row>();
  const taken = new Set<Row>();
  const take = (next: Row, value: Row | undefined) => { if (value && !taken.has(value)) { matched.set(next, value); taken.add(value); } };
  const byId = new Map(shown.map(row => [row.id, row]));
  for (const next of fresh) take(next, byId.get(next.id));
  const byKey = new Map(shown.flatMap(row => row.key ? [[row.key, row] as const] : []));
  for (const next of fresh) if (!matched.has(next) && next.key) take(next, byKey.get(next.key));
  const count = (rows: readonly Row[]) => rows.reduce((counts, row) => counts.set(what(row), (counts.get(what(row)) ?? 0) + 1), new Map<string, number>());
  const shownCount = count(shown), freshCount = count(fresh);
  const byWhat = new Map(shown.map(row => [what(row), row]));
  for (const next of fresh) {
    if (matched.has(next)) continue;
    const name = what(next), value = byWhat.get(name);
    // Two keys that differ are two rows, whatever they are called.
    if (value && next.key && value.key) continue;
    if (shownCount.get(name) === 1 && freshCount.get(name) === 1) take(next, value);
  }
  return matched;
}

/**
 * A fresh row drawn over the shown one it matched: the fresh row (its id, cursor, items in the
 * server's order) drawn as the shown row was (drawnAs), so it is not drawn again from scratch, with
 * every card it still holds (freshRow). A row the viewer paged further than the fresh read, whose
 * fresh items begin exactly as the shown ones, keeps the further items too, so what has focus stays.
 */
function adoptRow(shown: Row | undefined, fresh: Row): Row {
  if (!shown) return fresh;
  const drawn = drawnAs(shown);
  const further = shown.card === fresh.card && fresh.continuation === 'more' && shown.items.length > fresh.items.length
    && fresh.items.every((value, index) => shown.items[index]?.id === value.id);
  const { drawnAs: _, ...own } = fresh;
  const next: Row = { ...own, ...(drawn !== (fresh.key ?? fresh.id) ? { drawnAs: drawn } : {}),
    ...(further ? { items: [...fresh.items, ...shown.items.slice(fresh.items.length)] } : {}) };
  return freshRow(shown, next);
}

/**
 * Take a fresh read of a page's rows over the rows on show. The fresh read decides which rows there
 * are, their ids and their order; a shown row it no longer has goes, and a shown row's old id is
 * never kept (a server re-mints row ids when the feed recomputes after playback, and the old id no
 * longer opens). What stays is what avoids a visible refresh: a row matched to a shown one
 * (matchRows) keeps its identity and its unchanged cards, and an unchanged row is the shown
 * object. Nothing changed: the very same list.
 */
export function adoptRows(current: Row[], fresh: Row[]): Row[] {
  const matched = matchRows(current, fresh);
  const rows = fresh.map(row => adoptRow(matched.get(row), row));
  return rows.length === current.length && rows.every((row, index) => row === current[index]) ? current : rows;
}

/** Update cards already on screen. Their slots and impression receipts belong to the
 * displayed list, including cards from pages the fresh read did not cover. */
export function refreshCards(current: Card[], fresh: Card[]): Card[] {
  const byId = new Map(fresh.map(card => [card.id, card]));
  const items = current.map(card => {
    const next = byId.get(card.id);
    return next ? freshCard(card, { ...next, receipt: card.receipt }) : card;
  });
  return items.every((card, index) => card === current[index]) ? current : items;
}

/** Refresh a displayed feed in place. A matching row can pick up a new server id and
 * cursor for paging while its renderer key and the order and membership of its cards stay fixed. */
export function refreshRows(current: Row[], fresh: Row[]): Row[] {
  const incoming = new Map([...matchRows(current, fresh)].map(([next, shown]) => [shown, next]));
  const rows = current.map(row => {
    const next = incoming.get(row);
    if (!next) return row;
    const items = refreshCards(row.items, next.items);
    if (items === row.items && next.id === row.id && next.name === row.name && next.sourceName === row.sourceName
      && next.nextCursor === row.nextCursor && next.continuation === row.continuation) return row;
    const key = drawnAs(row);
    return { ...row, id: next.id, name: next.name, sourceName: next.sourceName, nextCursor: next.nextCursor, continuation: next.continuation, items,
      ...(next.id !== row.id ? { drawnAs: key } : {}) };
  });
  return rows.every((row, index) => row === current[index]) ? current : rows;
}

/**
 * What the server announces beside Home (plugin screens and surfaces) is not layout: a plugin
 * updated while the app is open names a new document address, and the next opening reads that one.
 * One missing from this read keeps its place (a plugin restarting answers nothing for a moment);
 * a full Home read settles who is there.
 */
function announced<T extends { id: string }>(current: T[], fresh: T[]): T[] {
  if (sameValue(current, fresh)) return current;
  const incoming = new Map(fresh.map(value => [value.id, value]));
  const shown = new Set(current.map(value => value.id));
  const next = current.every(value => incoming.has(value.id)) ? fresh
    : [...current.map(value => incoming.get(value.id) ?? value), ...fresh.filter(value => !shown.has(value.id))];
  const held = new Map(current.map(value => [value.id, value]));
  const kept = next.map(value => { const old = held.get(value.id); return old && sameValue(old, value) ? old : value; });
  return kept.length === current.length && kept.every((value, index) => value === current[index]) ? current : kept;
}

/**
 * A fresh Home read (its first page and any further pages read to cover what is shown) over Home on
 * show, with the new cursor for the next page. Ambient reads refresh the displayed rows in
 * place. The hero carousel keeps its titles and order, taking progress, library and resume data from the read.
 */
export function adoptHome(current: HomeModel, fresh: HomeModel, keepLayout = false): HomeModel {
  const rows = (keepLayout ? refreshRows : adoptRows)(current.rows, fresh.rows);
  const freshHeroes = new Map(fresh.hero.map(hero => [hero.id, hero]));
  const hero = current.hero.map(value => {
    const next = freshHeroes.get(value.id);
    if (!next || value.progressSeconds === next.progressSeconds && value.progressLabel === next.progressLabel && value.played === next.played
      && value.lastViewedAt === next.lastViewedAt && (!next.libraryId || value.libraryId === next.libraryId)) return value;
    // The library too: a later read may name the one a title is in (Jellyfin looks it up).
    return { ...value, progressSeconds: next.progressSeconds, progressLabel: next.progressLabel, played: next.played, lastViewedAt: next.lastViewedAt,
      ...(next.libraryId ? { libraryId: next.libraryId } : {}) };
  });
  const freshActions = new Map(fresh.heroActions.map(action => [action.heroId, action]));
  const heroActions = current.heroActions.map(action => {
    const next = freshActions.get(action.heroId);
    return next && (action.action === 'resume' || next.action === 'resume') && !sameValue(action, next) ? next : action;
  });
  const screens = announced(current.screens, fresh.screens);
  const surfaces = announced(current.surfaces, fresh.surfaces);
  const same = rows === current.rows && screens === current.screens && surfaces === current.surfaces
    && current.nextCursor === fresh.nextCursor && hero.every((value, index) => value === current.hero[index])
    && heroActions.every((value, index) => value === current.heroActions[index]);
  return same ? current : { ...current, hero, heroActions, rows, screens, surfaces, nextCursor: fresh.nextCursor };
}

/**
 * Home's progress shelves read again on their own (no full Home read), in place: each shelf read
 * takes its fresh copy (an emptied one goes), and the hero and other shelves showing a title from
 * them take its progress. A shelf that was not read keeps what it shows; heroes and their actions
 * keep the watched position already applied (homeWatched).
 */
export function reconcileShelves(current: HomeModel, shelves: Row[]): HomeModel {
  const read = new Map(shelves.map(row => [row.id, row]));
  const cards = new Map<string, Card>();
  for (const row of shelves) for (const value of row.items) if (!cards.has(value.id)) cards.set(value.id, value);
  const rows: Row[] = [];
  for (const row of current.rows) {
    const next = read.get(row.id);
    if (next) { if (next.items.length) rows.push(freshRow(row, next)); continue; }
    if (progressRow(row)) { rows.push(row); continue; }
    const items = row.items.map(value => withProgress(value, cards.get(value.id)));
    rows.push(items.every((value, at) => value === row.items[at]) ? row : { ...row, items });
  }
  const hero = current.hero.map(value => withProgress(value, cards.get(value.id)));
  // A resume hero follows its playback target's place on the shelves read.
  const actions = current.heroActions.map(action => {
    const target = cards.get(action.targetId);
    return target ? watchedHeroAction(action, target, watchedCard(target)) : action;
  });
  const heroActions = actions.every((value, index) => sameValue(value, current.heroActions[index])) ? current.heroActions : actions;
  const same = rows.length === current.rows.length && rows.every((row, index) => row === current.rows[index])
    && hero.every((value, index) => value === current.hero[index]) && heroActions === current.heroActions;
  return same ? current : { ...current, hero, heroActions, rows };
}

/**
 * A title a reconcile's read (`fresh`, the rows it read) shows on Continue, carried into a newer
 * layout that lacks it, and nothing else from that read: into the matching Continue shelf (its
 * id, cursor and other cards kept) at the place the read gave it, else onto that shelf brought
 * back with the title alone, where it stood in `layout` (the Home the read stands for). Unchanged
 * when Continue already holds it.
 */
export function joinContinue(current: HomeModel, fresh: readonly Row[], id: string, layout: readonly Row[] = fresh): HomeModel {
  const holds = (row: Row) => row.purpose === 'continue' && row.items.some(value => value.id === id);
  const from = fresh.find(holds);
  if (!from || current.rows.some(holds)) return current;
  const at = from.items.findIndex(value => value.id === id);
  const value = from.items[at]!;
  const shown = matchRows(current.rows.filter(row => row.purpose === 'continue'), [from]).get(from);
  if (shown) {
    return { ...current, rows: current.rows.map(row => row === shown ? { ...row, items: [...row.items.slice(0, at), value, ...row.items.slice(at)] } : row) };
  }
  const { drawnAs: _, ...own } = from;
  const rows = [...current.rows];
  rows.splice(Math.min(Math.max(0, layout.findIndex(row => row.id === from.id)), rows.length), 0, { ...own, items: [value], nextCursor: '', continuation: 'exhausted' });
  return { ...current, rows };
}

export function detailWatched(detail: DetailModel, watched: Watched): DetailModel {
  const own = detail.title[0]?.id === watched.titleId;
  const position = watched.finished ? 0 : watched.positionSeconds;
  return {
    ...detail,
    title: detail.title.map(value => watchedProgressCard(value, watched)),
    episodes: detail.episodes.map(value => watchedProgressCard(value, watched)),
    nextUp: detail.nextUp?.map(value => watchedProgressCard(value, watched)),
    ...(own ? { resumeSeconds: position, resumePosition: clock(position) } : {}),
  };
}

/** How far a server's recorded position may lag the player's last report and still agree. */
const AGREEMENT_SECONDS = 15;

/**
 * Whether a card the server sent already records where the viewer left the title. A server can
 * answer before it has stored the last report; such an answer is read again, not drawn.
 */
export function recorded(value: Card | undefined, watched: Watched): boolean {
  if (!value) return true;
  if (watched.finished) return value.played || value.progressSeconds === 0;
  return Math.abs(value.progressSeconds - watched.positionSeconds) <= AGREEMENT_SECONDS;
}

/** The card for the watched title among a detail's own and its episodes, if it shows one. */
export function detailCard(detail: DetailModel, titleId: string): Card | undefined {
  return detail.title.find(card => card.id === titleId) ?? detail.episodes.find(card => card.id === titleId) ?? detail.nextUp?.find(card => card.id === titleId);
}
