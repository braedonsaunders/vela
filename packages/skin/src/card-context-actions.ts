import { isUnreleased, msg, type Card, type TitleActions, type WatchRequest } from '@vela/core';
import type { Action } from '@vela/protocol/skin';

export function playedActions(kind: string, watch: Pick<TitleActions['watch'], 'played' | 'positionSeconds'>, hasProgress = false) {
  const group = kind === 'show' || kind === 'season';
  const actions = [];
  if (!watch.played) actions.push({ played: true, label: msg(group ? 'cardMenu.markShowWatched' : 'cardMenu.markWatched') });
  if (watch.played || watch.positionSeconds > 0 || hasProgress) {
    actions.push({ played: false, label: msg(group ? 'cardMenu.markShowUnwatched' : 'cardMenu.markUnwatched') });
  }
  return actions;
}

export interface CardPress {
  action: Action;
  arg: string;
}

export type CardContextCommand =
  | { kind: 'dispatch'; action: Action; arg: string }
  | { kind: 'openLink'; href: string }
  | { kind: 'copyLink'; href: string }
  | { kind: 'watch'; change: Omit<WatchRequest, 'idempotencyKey'> }
  /** Music: play now, play next or add to the queue (a track, or an album's/playlist's tracks). */
  | { kind: 'audio'; op: 'play' | 'next' | 'queue' }
  /** Music: take this entry out of the playlist it is listed in. */
  | { kind: 'removeEntry'; playlistId: string; entryId: string };

export interface CardContextAction {
  id: string;
  label: string;
  icon: 'thumbs-down' | 'thumbs-up' | 'multiview' | 'play' | 'restart' | 'info' | 'external' | 'copy' | 'checked' | 'unchecked' | 'heart' | 'heart-filled' | 'bookmark' | 'bookmark-filled' | 'remove' | 'show' | 'season' | 'playlist-add' | 'play-next' | 'queue' | 'artist' | 'album';
  group: 'play' | 'details' | 'link' | 'watch' | 'remove';
  tone?: 'warning';
  command: CardContextCommand;
}

const TITLE_KINDS = new Set(['movie', 'show', 'season', 'episode']);
const PLAYABLE_KINDS = new Set(['movie', 'episode']);

function dispatch(
  id: string,
  label: string,
  action: Action,
  arg: string,
  icon: CardContextAction['icon'],
  group: CardContextAction['group'],
): CardContextAction {
  return { id, label, icon, group, command: { kind: 'dispatch', action, arg } };
}

function restartArg(arg: string): string {
  const [id = '', source = '', audio = ''] = arg.split('|');
  return `${id}|${source}|${audio}|0`;
}

function resumeLabel(card: Card): string {
  const seconds = Math.max(0, Math.floor(card.progressSeconds));
  const clock = seconds >= 3600
    ? `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
    : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const time = card.progressLabel && !card.progressLabel.includes('%') ? card.progressLabel : clock;
  return time ? msg('cardMenu.resumeAt', { time }) : msg('cardMenu.resume');
}

function addParentActions(actions: CardContextAction[], card: Card): void {
  if (card.kind !== 'episode') return;
  const [show, season] = card.contextParts;
  if (show?.select) actions.push(dispatch('show', msg('cardMenu.goToShow'), 'select', show.select, 'show', 'details'));
  if (season?.select) actions.push(dispatch('season', msg('cardMenu.goToSeason'), 'select', season.select, 'season', 'details'));
}

/**
 * The useful actions for one drawn card. Server mutations are present only when the adapter
 * returned TitleActions; absence is a capability answer, never a disabled menu row.
 */
export interface CardMenuContext {
  continueWatching?: boolean;
  playlists?: boolean;
  favoritesAllowed?: boolean;
  href?: string;
  multiview?: boolean;
  /** The card is an entry of this playlist (Remove from this playlist). */
  playlistEntry?: { playlistId: string; entryId: string };
  /** Music: whether the listener's liked lists (Liked Songs, Your Library) hold this title, as
   * the music app knows it. The like entry is offered from this at once, without waiting on the
   * title's actions, and a title either source calls liked reads as liked. */
  liked?: boolean;
}

/** Whether a music title is liked: the music app's liked lists or the server's watch state. */
export function musicLiked(liked: boolean | undefined, management: TitleActions | null | undefined): boolean {
  return liked === true || management?.watch.favorite === true;
}

const MUSIC_QUEUEABLE = new Set(['track', 'album']);

/** A music title's menu: the actions a listener expects on a song, an album or an artist. */
function musicActions(card: Card, primary: CardPress, management: TitleActions | null | undefined, context: CardMenuContext): CardContextAction[] {
  const media = card.media!;
  const role = media.role;
  const actions: CardContextAction[] = [];
  const audio = (id: string, label: string, op: 'play' | 'next' | 'queue', icon: CardContextAction['icon']): CardContextAction =>
    ({ id, label, icon, group: 'play', command: { kind: 'audio', op } });
  if (MUSIC_QUEUEABLE.has(role) && !isUnreleased(card.airDate)) {
    actions.push(audio('play', msg('cardMenu.play'), 'play', 'play'));
    actions.push(audio('play-next', msg('cardMenu.playNext'), 'next', 'play-next'));
    actions.push(audio('add-queue', msg('cardMenu.addToQueue'), 'queue', 'queue'));
  } else {
    actions.push(dispatch('open', msg('cardMenu.open'), primary.action, primary.arg, 'info', 'details'));
  }
  if (context.favoritesAllowed !== false && (card.viewerActions?.includes('favorite') ?? true)
    && (management?.favorite || context.liked !== undefined)) {
    const on = musicLiked(context.liked, management);
    const label = role === 'artist' ? (on ? 'cardMenu.unfollow' : 'cardMenu.follow')
      : role === 'track' ? (on ? 'cardMenu.unlikeSong' : 'cardMenu.likeSong')
      : (on ? 'cardMenu.removeFromLibrary' : 'cardMenu.saveToLibrary');
    actions.push({ id: 'favorite', label: msg(label), icon: on ? 'heart-filled' : 'heart', group: 'watch', command: { kind: 'watch', change: { favorite: !on } } });
  }
  if (context.playlists && role !== 'artist' && (card.viewerActions?.includes('playlist') ?? true)) {
    actions.push(dispatch('playlist', msg('cardMenu.addToPlaylist'), 'addToPlaylist', `${card.id}|${role}`, 'playlist-add', 'watch'));
  }
  if (context.playlistEntry) {
    actions.push({ id: 'remove-entry', label: msg('cardMenu.removeFromPlaylist'), icon: 'remove', group: 'watch', command: { kind: 'removeEntry', ...context.playlistEntry } });
  }
  const artist = media.parents.find(parent => parent.role === 'artist')
    ?? (media.bylineTarget.startsWith('title:') ? { id: media.bylineTarget.slice(6), name: media.byline, role: 'artist' as const } : undefined);
  if (artist && role !== 'artist') actions.push(dispatch('artist', msg('cardMenu.goToArtist'), 'select', `${artist.id}|artist|`, 'artist', 'details'));
  const album = role === 'track' ? media.parents.find(parent => parent.role === 'album') : undefined;
  if (album) actions.push(dispatch('album', msg('cardMenu.goToAlbum'), 'select', `${album.id}|album|`, 'album', 'details'));
  if (context.href) actions.push({ id: 'copy-link', label: msg('cardMenu.copyLink'), icon: 'copy', group: 'link', command: { kind: 'copyLink', href: context.href } });
  return actions;
}

export function cardContextActions(card: Card, primary: CardPress, management?: TitleActions | null, context: CardMenuContext = {}): CardContextAction[] {
  if (card.media?.class === 'music' && ['track', 'album', 'artist'].includes(card.media.role)) return musicActions(card, primary, management, context);
  const actions: CardContextAction[] = [];
  const playable = PLAYABLE_KINDS.has(card.kind);
  const resumable = playable && card.progressSeconds > 0 && card.durationSeconds > 0 && !card.played;

  if (primary.action === 'watch') {
    actions.push(dispatch('watch-live', msg('cardMenu.watchLive'), primary.action, primary.arg, 'play', 'play'));
    if (context.multiview && primary.arg) actions.push(dispatch('multiview', msg('multiview.add'), 'multiview', primary.arg, 'multiview', 'play'));
  } else if (primary.action === 'playExtra') {
    actions.push(dispatch('play', msg('cardMenu.play'), primary.action, primary.arg, 'play', 'play'));
  } else if (playable && !isUnreleased(card.airDate)) {
    const playArg = primary.action === 'play' ? primary.arg : card.id;
    actions.push(dispatch('play', resumable ? resumeLabel(card) : msg('cardMenu.play'), 'play', playArg, 'play', 'play'));
    if (resumable) actions.push(dispatch('restart', msg('ui.restart'), 'play', restartArg(playArg), 'restart', 'play'));
  } else if (!playable) {
    actions.push(dispatch('open', TITLE_KINDS.has(card.kind) ? msg('cardMenu.openDetails') : msg('cardMenu.open'), primary.action, primary.arg, 'info', 'details'));
  }

  if (playable) {
    const details = primary.action === 'play'
      ? { action: 'select' as const, arg: `${card.id}|${card.kind}|${card.receipt}` }
      : primary;
    actions.push(dispatch('details', msg('cardMenu.openDetails'), details.action, details.arg, 'info', 'details'));
  }

  if (context.href) {
    actions.push({ id: 'open-new-tab', label: msg('cardMenu.openNewTab'), icon: 'external', group: 'link', command: { kind: 'openLink', href: context.href } });
    actions.push({ id: 'copy-link', label: msg('cardMenu.copyLink'), icon: 'copy', group: 'link', command: { kind: 'copyLink', href: context.href } });
  }

  addParentActions(actions, card);

  if (management?.watched) {
    for (const { played, label } of playedActions(card.kind, management.watch, card.progressSeconds > 0 || management.hasEpisodeProgress)) {
      actions.push({
        id: played || management.watch.played ? 'watched' : 'unwatched',
        label,
        icon: played ? 'unchecked' : 'checked',
        group: 'watch',
        command: { kind: 'watch', change: { played } },
      });
    }
  }
  if (context.favoritesAllowed !== false && management?.favorite) actions.push({
    id: 'favorite',
    label: msg(management.watch.favorite ? 'cardMenu.removeFavourite' : 'cardMenu.addFavourite'),
    icon: management.watch.favorite ? 'heart-filled' : 'heart',
    group: 'watch',
    command: { kind: 'watch', change: { favorite: !management.watch.favorite } },
  });
  if (management?.watchlist) actions.push({
    id: 'watchlist',
    label: msg(management.watch.watchlisted ? 'cardMenu.removeWatchlist' : 'cardMenu.addWatchlist'),
    icon: management.watch.watchlisted ? 'bookmark-filled' : 'bookmark',
    group: 'watch',
    command: { kind: 'watch', change: { watchlisted: !management.watch.watchlisted } },
  });
  if (management?.notInterested) actions.push({
    id: 'not-interested',
    label: msg(management.watch.notInterested ? 'cardMenu.clearNotInterested' : 'cardMenu.notInterested'),
    icon: 'thumbs-down',
    group: 'watch',
    command: { kind: 'watch', change: { notInterested: !management.watch.notInterested } },
  });
  if (management?.notInterested && management.thumbsUp) actions.push({
    id: 'thumbs-up',
    label: msg(management.watch.thumbsUp ? 'cardMenu.clearThumbsUp' : 'cardMenu.thumbsUp'),
    icon: 'thumbs-up',
    group: 'watch',
    command: { kind: 'watch', change: { thumbsUp: !management.watch.thumbsUp } },
  });
  if (context.playlists && TITLE_KINDS.has(card.kind) && (card.viewerActions?.includes('playlist') ?? true)) {
    actions.push(dispatch('playlist', msg('cardMenu.addToPlaylist'), 'addToPlaylist', `${card.id}|${card.kind}`, 'playlist-add', 'watch'));
  }
  if (context.continueWatching && management?.removeFromContinue) actions.push({
    id: 'remove-continue', label: msg('cardMenu.removeContinue'),
    icon: 'remove', group: 'remove', tone: 'warning',
    command: { kind: 'watch', change: { continueWatching: false } },
  });
  return actions;
}

export function supportsTitleActions(card: Card): boolean {
  return TITLE_KINDS.has(card.kind) || (card.media?.class === 'music' && ['track', 'album', 'artist'].includes(card.media.role));
}
