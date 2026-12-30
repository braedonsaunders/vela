// The seam between core's screen data (store, adapter, stream: packages/core/src/screens) and the
// skin's screen resolver and blocks (packages/skin/src/screen): one page's or surface's data as the
// renderer reads it. docs/plugin-screens.md: Data, records and live updates.
import type { RecordEntry, SurfaceContext } from '../wire';

export interface ScreenPageState {
  /** The document's href (immutable) and the page's canonical key (screen/page?params). */
  href: string;
  key: string;
  /** Page params as chosen (they change before the dependent sources answer). */
  params: Record<string, string>;
  /** Source values as Ether answered; objects may be `{ $record: key }` references. */
  sources: Record<string, unknown>;
  /** Sources whose previous values are no longer current, including a failed replacement read. */
  changing?: readonly string[];
  /** Sources re-reading now (their previous value stays) and sources that failed (error code). */
  pending: Record<string, boolean>;
  errors: Record<string, string>;
  /** Later pages are separate from initial source loading and never discard the mounted grid. */
  continuations?: Record<string, 'loading' | 'failed' | undefined>;
  /** The first read: loading until it answers, failed when it could not. */
  load: 'loading' | 'ready' | 'failed';
  /** Why the first read failed: a message, and Ether's code (`not_found` for a 404, which hosts
   *  treat as "nothing to draw" for a surface). */
  error?: string;
  failure?: string;
  /** Surfaces: what the host is showing. */
  context?: SurfaceContext;
  /** The high-water rev of what the page holds (the stream's `since`), and its sealed stream topic. */
  rev: number;
  topic?: string;
}

/** The shared record pool: every page and surface reads the same `event:`/`entity:`/`item:`/`channel:`/`p:` records. */
export type RecordPool = Record<string, RecordEntry>;
