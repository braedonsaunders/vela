import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { View, useWindowDimensions } from 'react-native';
import type { GridLane } from './render-shared';
import { titleGridColumns } from './title-text';
import { drawnRows, gridNeedsPage, gridOffsets, gridRowAt, gridWindow } from './web-grid-layout';

export interface Props {
  grid: { gap: number; count?: number; min?: number };
  rowGap: number;
  length: number;
  getItem(index: number): ReactElement;
  /** Request the next page when scrolling nears the end of the current one. */
  loadNext?(): void;
  pageKey?: string;
  drawn?(): void;
  visibleItem?(index: number): void;
  enterLetters?(): boolean | undefined;
  /** Receives the free space between the track's end edge and the scroller's content edge. */
  lane?(lane: GridLane | null | undefined): void;
  /** Window y where content stops being covered, for the first visible row. */
  coveredTop?(): number | undefined;
}

function scrollParent(node: HTMLElement): HTMLElement {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return document.scrollingElement as HTMLElement;
}

function localTop(track: HTMLElement, scroller: HTMLElement): number {
  const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
  return top - track.getBoundingClientRect().top;
}

/** The scroller's content box in window x, without its scrollbar. */
function contentEdges(scroller: HTMLElement) {
  if (scroller === document.scrollingElement) return { left: 0, right: document.documentElement.clientWidth, top: 0 };
  const box = scroller.getBoundingClientRect();
  const left = box.left + scroller.clientLeft;
  return { left, right: left + scroller.clientWidth, top: box.top };
}

function controls(row: HTMLElement): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>('button, a[href], [tabindex], input, select, textarea'))
    .filter(control => control.tabIndex >= 0 && !control.matches(':disabled, [aria-disabled="true"]') && control.getClientRects().length);
}

const GridRow = memo(function GridRow({ index, first, count, top, gap, cell, getItem, bind }: {
  index: number; first: number; count: number; top: number; gap: number; cell: number;
  getItem: Props['getItem']; bind(index: number, node: HTMLDivElement | null): void;
}) {
  const ref = useCallback((node: HTMLDivElement | null) => bind(index, node), [bind, index]);
  return <div ref={ref} data-vela-grid-row={index}
    style={{ position: 'absolute', top, insetInline: 0, display: 'flex', columnGap: gap }}>
    {Array.from({ length: count }, (_, column) => {
      const item = getItem(first + column);
      return <View key={item.key} style={{ width: cell, flexShrink: 0 }}>{item}</View>;
    })}
  </div>;
});

/** Keep real cells in the viewport plus overscan. A measured row contributes its real height
 * even after it unmounts. The last focused row stays available for return from a title or menu. */
export function WebLibraryGrid({ grid, rowGap, length, getItem, loadNext, pageKey, drawn, visibleItem, enterLetters, lane, coveredTop }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const parents = useRef<HTMLElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const rows = useRef(new Map<number, HTMLDivElement>());
  const bindRow = useCallback((index: number, node: HTMLDivElement | null) => {
    const previous = rows.current.get(index);
    if (previous) observer.current?.unobserve(previous);
    if (node) {
      rows.current.set(index, node);
      observer.current?.observe(node);
    } else rows.current.delete(index);
  }, []);
  const pendingFocus = useRef<{ row: number; backwards: boolean } | null>(null);
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState({ start: 0, end: 3 });
  const [pinned, setPinned] = useState(-1);
  const [measurements, setMeasurements] = useState<{ width: number; heights: ReadonlyMap<number, number> }>({ width: 0, heights: new Map() });
  const { fontScale } = useWindowDimensions();
  const columns = titleGridColumns(grid.count ?? Math.max(1, Math.floor((width + grid.gap) / ((grid.min ?? 160) + grid.gap))), fontScale, width, grid.gap);
  const cell = Math.max(0, Math.floor(((width - 1 - grid.gap * (columns - 1)) / columns) * 100) / 100);
  const rowCount = Math.ceil(length / columns);
  const offsets = useMemo(() => {
    const heights = measurements.width === width ? measurements.heights : new Map<number, number>();
    const estimate = heights.values().next().value ?? Math.max(64, cell * 1.5 + 48);
    return gridOffsets(rowCount, heights, estimate, rowGap);
  }, [rowCount, measurements, width, cell, rowGap]);
  const geometry = useRef({ offsets, columns });
  const coverRef = useRef(coveredTop);
  coverRef.current = coveredTop;
  // A sticky toolbar or an overlay bar hides the scroller's top: the first visible row starts below it.
  const covered = (scroller: HTMLElement) => {
    const bottom = coverRef.current?.();
    return bottom === undefined ? 0 : Math.max(0, bottom - contentEdges(scroller).top);
  };
  const currentWidth = useRef(width);
  currentWidth.current = width;
  const pagination = useRef({ length, loadNext, pageKey });
  pagination.current = { length, loadNext, pageKey };

  useLayoutEffect(() => {
    const node = track.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const scroller = parents.current = scrollParent(node);
    const target = scroller === document.scrollingElement ? window : scroller;
    const rtl = !!lane && getComputedStyle(node).direction === 'rtl';
    let frame = 0, scrolling = false;
    let requested: { length: number; pageKey?: string } | undefined;
    lane?.(null);
    const update = () => {
      const box = node.getBoundingClientRect();
      const actual = Math.round(box.width);
      if (actual <= 0 || !node.getClientRects().length) return;
      if (actual !== currentWidth.current) setWidth(actual);
      const top = localTop(node, scroller);
      const { offsets, columns } = geometry.current;
      if (lane) {
        const edges = contentEdges(scroller);
        lane(rtl ? { from: edges.left, to: box.left } : { from: box.right, to: edges.right });
      }
      if (visibleItem) visibleItem(gridRowAt(offsets, top + covered(scroller)) * columns);
      const next = gridWindow(offsets, top, scroller.clientHeight);
      setRange(old => old.start === next.start && old.end === next.end ? old : next);
      const page = pagination.current;
      if (scrolling && page.loadNext && gridNeedsPage(offsets, top, scroller.clientHeight)
        && (page.length !== requested?.length || page.pageKey !== requested?.pageKey)) {
        requested = { length: page.length, pageKey: page.pageKey };
        page.loadNext();
      }
      scrolling = false;
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    const onScroll = () => { scrolling = true; schedule(); };
    const resize = new ResizeObserver(entries => {
      const actual = currentWidth.current;
      const changed = entries.filter(entry => entry.target !== node && entry.target !== scroller && entry.contentRect.height > 0);
      if (changed.length) setMeasurements(old => {
        const heights = new Map(old.width === actual ? old.heights : undefined);
        let dirty = old.width !== actual;
        for (const entry of changed) {
          const index = Number((entry.target as HTMLElement).dataset.velaGridRow);
          const height = entry.contentRect.height;
          if (heights.get(index) !== height && rows.current.get(index) === entry.target) {
            heights.set(index, height);
            dirty = true;
          }
        }
        return dirty ? { width: actual, heights } : old;
      });
      schedule();
    });
    observer.current = resize;
    resize.observe(node);
    if (scroller !== node) resize.observe(scroller);
    for (const row of rows.current.values()) resize.observe(row);
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      observer.current = null;
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', schedule);
      lane?.(undefined);
    };
  }, [visibleItem, lane]);

  useLayoutEffect(() => {
    const previous = geometry.current;
    geometry.current = { offsets, columns };
    const node = track.current, scroller = parents.current;
    if (!node || !scroller || !width) return;
    let top = localTop(node, scroller);
    if (previous.columns === columns && top > 0 && top < (previous.offsets.at(-1) ?? 0)) {
      const row = gridRowAt(previous.offsets, top);
      const delta = (offsets[row] ?? previous.offsets[row]!) - previous.offsets[row]!;
      if (delta) { scroller.scrollTop += delta; top = localTop(node, scroller); }
    }
    if (visibleItem) visibleItem(gridRowAt(offsets, top + covered(scroller)) * columns);
    const next = gridWindow(offsets, top, scroller.clientHeight);
    setRange(old => old.start === next.start && old.end === next.end ? old : next);
  }, [offsets, columns, width, visibleItem]);

  useLayoutEffect(() => {
    if (width && (!length || measurements.width === width)) drawn?.();
  }, [width, length, measurements.width, drawn]);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    const row = rows.current.get(pending.row);
    if (!row) return;
    pendingFocus.current = null;
    const targets = controls(row);
    (pending.backwards ? targets.at(-1) : targets[0])?.focus();
  });

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-vela-grid-row]');
    if (!row || !event.currentTarget.contains(row)) return;
    if (enterLetters && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const endKey = getComputedStyle(event.currentTarget).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      if (event.key === endKey && target === controls(row).at(-1) && enterLetters()) event.preventDefault();
      return;
    }
    if (event.key !== 'Tab') return;
    const index = Number(row.dataset.velaGridRow);
    const desired = index + (event.shiftKey ? -1 : 1);
    if (desired < 0 || desired >= rowCount || rows.current.has(desired)) return;
    const targets = controls(row);
    if (target !== (event.shiftKey ? targets[0] : targets.at(-1))) return;
    event.preventDefault();
    pendingFocus.current = { row: desired, backwards: event.shiftKey };
    setPinned(desired);
  };

  const visible = drawnRows(range, pinned, rowCount);
  return <div ref={track} data-vela-library-grid="" data-vela-grid-items={length} data-vela-grid-letters={lane ? '' : undefined} onKeyDown={keyDown}
    onFocusCapture={event => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-vela-grid-row]');
      if (row) setPinned(Number(row.dataset.velaGridRow));
    }}
    style={{ position: 'relative', alignSelf: 'stretch', height: width ? offsets.at(-1) : 0, overflowAnchor: 'none' }}>
    {width > 0 && visible.map(index => <GridRow key={index} index={index} first={index * columns}
      count={Math.min(columns, length - index * columns)} top={offsets[index]!} gap={grid.gap}
      cell={cell} getItem={getItem} bind={bindRow} />)}
  </div>;
}
