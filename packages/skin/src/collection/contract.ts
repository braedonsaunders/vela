import type { ComponentType, ReactNode } from 'react';
import type { ViewProps } from 'react-native';

/** Geometry is in React Native points. Percentages refer to the containing box. */
export type DrawingStyle = Readonly<Record<string, string | number | readonly unknown[] | Readonly<Record<string, number>>>>;

interface DrawingBase {
  /** Earlier index in this list, or -1 for the root. Children paint in document order. */
  parent: number;
  style: DrawingStyle;
}

export type DrawingCommand = DrawingBase & (
  | { kind: 'box' }
  | { kind: 'image'; uri: string; headers?: Record<string, string>; fit: string; inset?: number; fallback?: DrawingCommand[] }
  | { kind: 'text'; text: string; lines?: number }
  | { kind: 'icon'; paths: string[]; viewBox?: string; stroke?: boolean; fillRule?: string }
);

export interface CollectionCard {
  /** Stable within its lane and generation, including duplicate title occurrences. */
  id: string;
  label: string;
  testId?: string;
  rest: DrawingCommand[];
  /** An omitted variant is identical to rest. */
  focused?: DrawingCommand[];
}

export interface CollectionLane {
  id: string;
  total: number;
  /** Android library exposes scroll space once the title addresses are known. */
  available?: number;
  cardWidth: number;
  cardHeight: number;
  columnGap: number;
  rowGap: number;
  columns: number;
  /** Present only on rails with differing authored card extents, in item order. */
  tracks?: { width: number; height: number }[];
  align?: 'start' | 'center' | 'end';
  /** The leading and trailing drawing room, in logical order. */
  leading?: number;
  trailing?: number;
  heading?: { text: string; style: DrawingStyle; height: number; pressable?: boolean };
}

export interface CollectionLayout {
  generation: number;
  mode: 'grid' | 'rows';
  /** One horizontal shelf inside a surrounding native React ScrollView. */
  horizontal?: boolean;
  /** Report horizontal metrics for the skin's pager buttons. */
  pager?: boolean;
  /** Extra room outside the cards, including authored route and shelf padding. */
  insetTop?: number;
  insetBottom?: number;
  letterExit?: boolean;
  lanes: CollectionLane[];
  placeholder: DrawingStyle;
  rtl: boolean;
  fontScale?: number;
  reduceMotion: boolean;
}

export interface CollectionPage {
  lane: string;
  start: number;
  cards: (CollectionCard | null)[];
}

/** A patch replaces only its ranges. Null removes an entry. Sequence is monotonic per generation;
 * the transport retains patches in order until the native host acknowledges them. */
export interface CollectionPatch {
  generation: number;
  sequence: number;
  pages: CollectionPage[];
}

export interface CollectionRange {
  generation: number;
  lane: string;
  start: number;
  /** Exclusive. */
  end: number;
  instance?: string;
  sequence?: number;
  /** Forward movement through the lane, in items per second. */
  speed?: number;
  /** A directional input tried to cross into cards that have not arrived. */
  edge?: boolean;
}

export interface CollectionSelection {
  generation: number;
  lane: string;
  index: number;
  id: string;
  rect?: { left: number; top: number; right: number; bottom: number };
}

export interface CollectionCommand {
  generation: number;
  serial: number;
  lane?: string;
  index?: number;
  focus?: boolean;
  /** Logical horizontal offset in points, for an authored shelf pager. */
  offset?: number;
  animated?: boolean;
}

export interface CollectionScroll {
  generation: number;
  offset: number;
  index: number;
  width?: number;
  contentWidth?: number;
}

type Event<T> = (event: { nativeEvent: T }) => void;

/** Native owns the scroll offset and D-pad cursor. The optional React header is child zero and
 * participates in native vertical scrolling. Its controls remain ordinary React controls. */
export interface NativeCollectionProps extends ViewProps {
  layout: string;
  patches?: string;
  command?: string;
  diagnostics?: boolean;
  refreshing?: boolean;
  pullEnabled?: boolean;
  children?: ReactNode;
  onApplied?: Event<{ generation: number; sequence: number; instance?: string }>;
  onRange?: Event<CollectionRange>;
  onItemFocus?: Event<CollectionSelection>;
  onItemBlur?: Event<{ generation: number }>;
  onLanePress?: Event<{ generation: number; lane: string }>;
  onItemPress?: Event<CollectionSelection>;
  onItemLongPress?: Event<CollectionSelection>;
  onReachEdge?: Event<CollectionSelection & { direction: 'up' | 'down' | 'left' | 'right' }>;
  onCollectionScroll?: Event<CollectionScroll>;
  onPull?: Event<{ generation: number }>;
}

export interface NativeCollections {
  NativeRows: ComponentType<NativeCollectionProps>;
  NativeGrid: ComponentType<NativeCollectionProps>;
  HomeScroll?: ComponentType<ViewProps & { reduceMotion?: boolean; headerBottom?: number }>;
  HomeFocusScope?: ComponentType<ViewProps>;
  clampHomeScroll?: true;
  /** Draw Home shelf frames only near the vertical viewport. */
  windowHomeShelves?: true;
}

export function collectionPageBounds(total: number, first: number, end: number, size = 24) {
  if (first >= end || total <= 0) return [];
  const pages: { start: number; end: number }[] = [];
  for (let start = Math.floor(Math.max(0, first) / size) * size; start < Math.min(total, end); start += size) {
    pages.push({ start, end: Math.min(start + size, total) });
  }
  return pages;
}

export function collectionFetchEnd(end: number, speed = 0) {
  // Cursors are sequential. Lead by up to two pages while the viewer is moving.
  return end + Math.max(8, Math.min(200, Math.ceil(speed * 3)));
}
