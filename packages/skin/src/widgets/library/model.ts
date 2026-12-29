// What a library page and a collection page show (routes.library, routes.collection): the model
// on show and whether a read is under way. The app builds these from core's store; documents
// read them through the library vocabulary.
import type { Choice, CollectionModel, CollectionRowsModel, LibraryExtras, LibraryJumpBucket, LibraryModel, Row } from '@vela/core';
import type { LibraryLiveFilter } from '@vela/protocol/types';

export type LibraryView = 'recommended' | 'library' | 'collections' | 'people' | 'genres' | 'live' | 'view';

export interface LibraryPage {
  canRecommend?: boolean;
  liveAvailable?: boolean;
  tabId?: string;
  tabQuery?: string;
  liveFilter?: string;
  liveFilters?: LibraryLiveFilter[];
  facetTitle?: string;
  view?: LibraryView;
  /** Server-selected presentation for a Smart View; other views use the grid. */
  layout?: 'grid' | 'list' | 'timeline';
  /** Explicit URL selection; an initially arriving server view is not a tab transition. */
  viewRequest?: string;
  extras?: LibraryExtras;
  viewLoad?: import('@vela/core').Load;
  extrasLoading?: boolean;
  extrasFailed?: boolean;
  /** Non-empty first-character jump buckets when the view and server support jumping. */
  jumpBuckets?: LibraryJumpBucket[];
  /** Buckets for a large enough title-sorted grid. Smaller libraries can still use Jump. */
  letterStrip?: readonly LibraryJumpBucket[];
  /** Zero-based starting offset of a letter-jumped window (absent when at the top, also when the
   * window asked for one loaded from the top instead). */
  jumpStart?: number;
  /** The start a jumped window asked for when it loaded from the top instead (no key fitted, or the
   * server refused it); absent while it is read again. */
  jumpFellBack?: number;
  /** What the app asked for (core's libraryKey of the browse query, its window and the spaces around
   * its search left out): sort and direction as requested, filters, search, tab and collection. A
   * library starts its results at the top when the answer to another of these settles. */
  queryKey?: string;
  /** Counts the viewer choosing the request already on show again (a sort picked once more): each
   * starts the results at the top, though the query, and so `queryKey`, stay the same. */
  topRequest?: number;
  /** False while Live shows an earlier answer under a new search or filter, before its own has come. */
  liveAnswered?: boolean;
  /** The view on show: the current sort and filters' answer, or while it is read, the last one. */
  model?: LibraryModel;
  /** The first page of the current sort and filters is being read. */
  loading: boolean;
  /** A further page of the current view is being read. */
  moreLoading: boolean;
}

export interface CollectionPage {
  /** A real server collection or a row expanded through See all. */
  kind?: 'collection' | 'row';
  card?: 'poster' | 'landscape' | 'square';
  model?: CollectionModel;
  rowsPage?: CollectionRowsModel & { rows: Row[] };
  moreLoading: boolean;
  moreFailed?: boolean;
}

/** Which list a repeated option (`opt.*`) comes from. */
export type OptionOf = 'kind' | 'genre' | 'sort';

/** A kind, genre or sort a library page offers, and which list it is from. */
export interface LibraryOption extends Choice {
  of: OptionOf;
}
