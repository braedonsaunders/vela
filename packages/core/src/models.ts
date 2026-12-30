// The models the app and skin documents read: the wire data projected for display, with every
// label already formatted for the current locale and every image URL sized and validated for the
// selected server. They replace the shapes Exact generated from app.contract (app.contract.d.ts),
// field for field, so the projections in discovery/, live/ and appearance/ did not change.
import type * as V from './wire';
import type { CardMedia, CardShape } from './media';
import type { PluginLevels } from './plugin-levels';
import type { VelaExperience } from './library-presentation';
import type { TrailerEmbed } from './trailer-embed';

/** A labelled piece of a title's parent context and its select action, when known. */
export interface ContextPart { label: string; select: string }

/** A card: a title, or a row entry that is not one (a collection, channel, playlist or directory). */
export interface Card {
  /** Titles that belong to a directory entry when the server knows their count. */
  itemCount?: number;
  /** A Home network represented by an Ether collection. */
  network?: true;
  networkLogoIsWordmark?: boolean;
  thumbnail?: string;
  thumbnailFit?: V.ArtworkRef['fit'];
  posterFit?: V.ArtworkRef['fit'];
  backdropFit?: V.ArtworkRef['fit'];
  /** The wide picture already has the title on it, so a card need not write its name over it. */
  backdropTitled?: true;
  id: string;
  /** A title kind (`movie`, `show`, `season`, `episode`) or the entry's kind (`collection`, `channel`, …). */
  kind: string;
  name: string;
  summary: string;
  airDate: string;
  year: number;
  rating: string;
  durationSeconds: number;
  progressSeconds: number;
  played: boolean;
  favorite?: boolean;
  watchlisted?: boolean;
  notInterested?: boolean;
  thumbsUp?: boolean;
  lastViewedAt?: string;
  showId: string;
  showName: string;
  episodeContext: string;
  contextParts: ContextPart[];
  seasonId: string;
  seasonNumber: number;
  episodeNumber: number;
  genres: string[];
  durationLabel: string;
  yearLabel: string;
  /** A coming live event: what it is called, and its start (UTC, or the day alone) for the device to write out. */
  event?: { label: string; startsAt: string };
  progressLabel: string;
  seasonNumberLabel: string;
  episodeNumberLabel: string;
  /** Year, rating and duration, joined with " · ". */
  facts: string;
  poster: string;
  backdrop: string;
  logo: string;
  accent: string;
  /** The ranking receipt the server issued with this card ('' when none). */
  receipt: string;
  /** Stable playlist member identity; absent outside playlist contents. */
  entryId?: string;
  /** Music, book and audiobook facts (docs/media-kinds.md); absent for video. */
  media?: CardMedia;
  /** Catalogue measurement for a video title. A playback plan can provide a track-specific value. */
  loudness?: V.Loudness;
  /** The card's own cover shape ('' or absent: the row's or library's). */
  shape?: CardShape;
  cardShape?: V.LibraryCard;
  viewerActions?: V.TitleViewerAction[];
  /** A plugin's video child's own role (a concert; features.pluginLevels); absent for other titles. */
  videoRole?: string;
  /** The title needs a host that can launch an interactive plugin. */
  interactive?: true;
  /** The library the title is in, when the server names it; absent otherwise. */
  libraryId?: string;
  /** Watchlist entries only: ready to play, or waiting for a stream. */
  availability?: string;
}

/** A row of cards, in the server's order. */
export interface Row {
  /** The server's id for the row as read: it opens the row (/rows/{id}) and may change between
   * reads (Ether re-mints row ids when the feed recomputes after playback). */
  id: string;
  /** The server's opaque key for the row, the same across reads, when it sends one. */
  key?: string;
  /** What the row was drawn as when a later read re-minted its id, so it is not drawn again from
   * scratch (drawnAs in discovery/progress). Absent: its key, else its id. */
  drawnAs?: string;
  name: string;
  /** The original wire name when the display name needed a fallback. */
  sourceName?: string;
  /** Why the server placed this row; progress reconciliation uses this instead of its label. */
  purpose: V.Row['purpose'];
  receipt: string;
  items: Card[];
  nextCursor: string;
  continuation: V.Row['continuation'];
  collectionId?: V.Row['collectionId'];
  seeAll?: V.Row['seeAll'];
  previewOnFocus: boolean;
  /** A row a plugin surface draws (its id in `HomeModel.surfaces`) and that plugin; the row has no items of its own. */
  surface?: string;
  plugin?: string;
  /** `ranked` (Top 10), else ''. */
  presentation: string;
  /** How the row draws: `standard` when the server said nothing or something unknown. */
  layout: V.RowLayout;
  /** The items' card, when the server chose one (library pages: the library's). */
  card?: V.RowCard;
  /** The items' media role (album, track, movie, …), when known. */
  role?: string;
  /** The titles differ per viewer. */
  personal: boolean;
  /** The library a one-row-per-library row (or a library's surface row) belongs to. */
  library?: string;
  experience?: V.RowExperience;
}

/** What a hero's button does, and how it is labelled. */
export interface HeroAction {
  heroId: string;
  reason: V.HeroReason;
  reasonLabel: string;
  action: V.HeroAction['kind'];
  targetId: string;
  /** The target's kind when it is the hero's own title, `episode` for a next episode, else ''. */
  targetKind: string;
  actionLabel: string;
  actionDetail: string;
  /** Resume progress, 0 to 1. */
  progress: number;
}

export interface PreviewGrant {
  id: string;
  url: string;
  expiresAt: number;
}

export interface HomeModel {
  viewer: string;
  /** The signed-in viewer's picture (a Plex or Jellyfin avatar) on the server's own origin; '' for none. */
  viewerAvatar: string;
  defaultSkinId: string;
  skins: string[];
  hero: Card[];
  heroActions: HeroAction[];
  heroPreviewIds: string[];
  previews: PreviewGrant[];
  rows: Row[];
  homeMediaExcludes?: readonly string[];
  showHomeMedia?: boolean;
  nextCursor: string;
  liveAvailable: boolean;
  libraryLiveAvailable: boolean;
  aiAvailable: boolean;
  descriptiveAvailable: boolean;
  trailerPreviewAvailable: boolean;
  /** Plugin screens from bootstrap navigation (Sports), as navigation destinations. */
  screens: ScreenNav[];
  /** Plugin surfaces this client may show (player overlays, toasts, Home rows, title panels). */
  surfaces: V.SurfaceContribution[];
  /** What the server answers for plugin levels (features.pluginLevels), known once bootstrap is: pages
   * that depend on it (a recommended tab's own rows, an artist's sections) wait for it or follow it. */
  pluginLevels?: PluginLevels;
}

/** A plugin screen the viewer may open (bootstrap `navigation`): its landing page's document. */
export interface ScreenNav { id: string; title: string; icon: string; page: string; library?: string; document: { href: string; renderer: number } }

export interface Rating {
  /** `rt-critics`, `rt-audience`, or the wire source (`imdb`, `tmdb`, …). */
  source: string;
  label: string;
  value: string;
  /** The rating on a 0–100 scale. */
  score: number;
  state: string;
}

export interface Person {
  id?: string;
  canOpen?: boolean;
  name: string;
  role: string;
  portrait: string;
}

export interface Extra {
  id: string;
  name: string;
  kind: string;
  /** It plays here: on the server, or in the trailer embed. */
  ready: boolean;
  /** Played in YouTube's privacy-enhanced embed on this device; `fallback`: the server can play it instead. */
  embed?: TrailerEmbed & { fallback: boolean };
}

export interface TitleGuideItem { text: string; spoiler: boolean }
export interface TitleGuideCategory { key: string; name: string; severity: string; items: TitleGuideItem[] }
export interface TitleGuide { key: string; title: string; summary: string; source: string; updatedAt: string; categories: TitleGuideCategory[] }

export interface DetailModel {
  /** A video plugin hierarchy presented as browseable child items. */
  pluginContainer?: boolean;
  canOpenDiscMenu?: boolean;
  disc?: V.TitleDisc;
  posterColor?: string;
  /** The title's own card (one item, so documents can repeat over it). */
  title: Card[];
  ratings: Rating[];
  trailerId: string;
  trailerReady: boolean;
  themeMusicUrl: string;
  themeMusicExpiresAt: number;
  related: Row[];
  /** The title response supplied its own related shelves, even if empty. */
  relatedFromTitle?: true;
  /** Ether is still preparing the title's related shelves. */
  relatedPending?: true;
  mediaFacts: string[];
  /** Plugin title detail sections, bounded and cleaned for display. */
  titleGuides?: TitleGuide[];
  resumePosition: string;
  crew: string[];
  crewPeople: Person[];
  canPlay: boolean;
  /** An optional player-specific target for the shared Play action. */
  playTarget?: string;
  clientResume?: { label: string; thumbnail: string };
  clientLaunchUnavailable?: boolean;
  resumeSeconds: number;
  seasons: Card[];
  episodes: Card[];
  nextUp?: Card[];
  extras: Extra[];
  cast: string[];
  castPeople: Person[];
  /** Parts the server is still making (`seasons`, `episodes`, `extras`, `trailer`): not yet there, not absent. */
  pending: V.PendingPart[];
  /** Chapters of a playable title (an audiobook's), in order. */
  chapters?: V.Chapter[];
}

/** A library as a destination in the shell. */
export interface Destination {
  id: string;
  name: string;
  kind: string;
  /** What the library holds; 'video' for servers without media classes. */
  media?: V.MediaClass;
  /** The library's declared card shape (a landscape library's thumbnails). */
  presentation?: V.Library['presentation'];
  /** How it opens (libraryExperience): watch, listen, read, gallery or live; absent reads as watch. */
  experience?: VelaExperience;
  /** The experience the server named, as sent (chosen again once the server's features are known). */
  declaredExperience?: string;
  /** The library's declared tabs (absent from a server that declares none). */
  tabs?: V.LibraryTab[];
  /** Browse options advertised in the library list, before any items have been read. */
  browse?: Pick<V.LibraryBrowseOptions, 'sorts' | 'defaultSort' | 'defaultDirection'> & { filters?: V.LibraryBrowseOptions['filters'] };
  dateDisplay: 'year' | 'date';
  backdrop: string;
}

export interface Choice {
  id: string;
  label: string;
}

export interface SortChoice extends Choice {
  directions: V.SortDirection[];
}

/** One entry in a library's jump index (A–Z, `#`, …), in the server's title-sort order. */
export interface LibraryJumpBucket {
  key: string;
  label: string;
  count: number;
  /** Zero-based item offset where this bucket starts in ascending title sort. */
  startOffset: number;
  /** The server's key to start the listing at this bucket (`LibraryBrowseQuery.from`), when it takes one
   * instead of a numeric offset (Ether). */
  from?: string;
}

/** One library, browsed with a sort and filters. */
export interface LibraryModel {
  /** Filter capabilities returned by the browse itself, including adapter-discovered facets. */
  browseFilters?: V.LibraryBrowseOptions['filters'];
  canSearch?: boolean;
  presentation?: V.Library["presentation"];
  /** What the library holds; 'video' for servers without media classes. */
  media?: V.MediaClass;
  tabs?: V.LibraryTab[];
  facets?: V.LibraryFacet[];
  query?: string;
  facetFilters?: Record<string, string[]>;
  canCollectionId?: boolean;
  id: string;
  name: string;
  kind: V.Library['kind'];
  dateDisplay: 'year' | 'date';
  backdrop: string;
  sorts: SortChoice[];
  sort: V.LibrarySort;
  direction: V.SortDirection;
  kinds: Choice[];
  genres: Choice[];
  kindFilter: string;
  genreFilter: string;
  /** 'true', 'false', or '' for either. */
  playedFilter: string;
  favoriteFilter: boolean;
  yearFilter: number;
  canYear: boolean;
  canPlayed: boolean;
  canFavorite: boolean;
  /** Watchlist only: the availability filter in force ('' for either) and whether it is offered. */
  availabilityFilter?: string;
  canAvailability?: boolean;
  items: Card[];
  more: boolean;
  /** Titles matching the whole view when the server counts them. */
  total?: number;
  /** Zero-based item offset this window began at (absent or 0 from the start of the library). */
  startOffset?: number;
  /** How many pages the items fill (the next read asks for one more). */
  pages: number;
}

export interface LibraryLiveModel {
  items: Card[];
  filters: V.LibraryLiveFilter[];
  cursor: string;
  continuation: V.LibraryLiveContents['continuation'];
}

/** Server-specific library sections, absent when the server has no scoped operations. */
export interface LibraryExtras {
  /** Independent answers: rows may arrive before collections. */
  rowsLoad?: import('./store/state').Load;
  collectionsLoad?: import('./store/state').Load;
  genresLoad?: import('./store/state').Load;
  recommendationsAvailable: boolean;
  collectionsAvailable: boolean;
  rows: Row[];
  collections: Card[];
  collectionCursor: string;
  genres: Choice[];
  failed: boolean;
}

export interface CollectionRowsModel {
  network?: { logo: string };
  name: string;
  summary: string;
  gridId: string;
}

export interface CollectionModel {
  browse?: Pick<LibraryModel, 'sort' | 'direction'> & { sorts: (SortChoice & { id: V.LibrarySort })[] };
  id?: string;
  kind?: string;
  name: string;
  items: Card[];
  more: boolean;
  smart?: boolean;
  entryCount?: number;
  /** A playlist's description. */
  summary?: string;
  /** True only when the server says the list is exhausted. */
  complete: boolean;
}

export interface PlaylistModel {
  id: string;
  name: string;
  poster: string;
  posterFit?: Card['posterFit'];
  backdrop: string;
  itemCount: number;
  smart: boolean;
  updatedAt: string;
}
