// Draw repeated items, keep their scroll windows current, and manage grid focus.
import { GRID_DRAWN, GRID_OPEN, gridFocus, rowOf, type GridFocus, type GridKey } from './grid-focus';
import { GRID_INTENT, GRID_POSITION, gridIntentFocus, gridIntentIndices, type GridIntentFocus, type GridIntentWindow } from './grid-intent';
import { LAZY_STILL_MS, gridDrawn, lazyBatch, lazyExtent, lazyInitialCount, lazyNear, lazyPitch, lazyReach, type LazySample } from './lazy-items';
import { WebLibraryGrid } from './web-library-grid';
import { titleGridColumns } from './title-text';
import { memo, startTransition, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useLayoutEffect, useSyncExternalStore, type ReactElement } from 'react';
import { DeviceEventEmitter, Dimensions, I18nManager, Platform, View, useWindowDimensions, type HostInstance, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { markSearchRenderEvent } from './widgets/search/paint';
import { guidedTvFocus } from './tv-focus';
import { type Effects } from './translate';
import { liteRender } from './device-tier';
import { RouteLayout, RowScroll } from './render-shared';

/** Android TV grids drawn a batch at a time (GridTrack), and the remote's presses they keep: one
 * listener for all of them, each taking the presses made on its own cards. */
const androidGrids = new Set<GridFocus>();

let androidGridKeysSubscribed = false;

function listenGridKeys(grid: GridFocus) {
  androidGrids.add(grid);
  if (!androidGridKeysSubscribed) {
    androidGridKeysSubscribed = true;
    DeviceEventEmitter.addListener('velaAndroidTVKey', (event: GridKey) => {
      for (const each of [...androidGrids]) each.key(event);
    });
  }
  return () => { androidGrids.delete(grid); };
}

/** The grid card a button belongs to (GridTrack's cells on Android TV). */
interface GridCellValue { grid: GridFocus; index: number; immediate?: boolean }

export const GridCell = createContext<GridCellValue | null>(null);

/** Shelves mount a small prefix, then draw more as the viewer approaches the remaining items. */
export const LAZY_REPEATS: Record<string, { axis: 'x' | 'y'; first: number; batch: number } | undefined> = {
  'home.rows': { axis: 'y', first: 3, batch: 2 },
  'library.rows': { axis: 'y', first: 3, batch: 2 },
  'detail.episodes': { axis: 'y', first: 3, batch: 3 },
  'row.items': { axis: 'x', first: 8, batch: 6 },
};

/** Android TV: a press waiting for rows (or a row's cards) not drawn yet keeps the scroll still, and drawing
 * ahead follows the scroll; the activity asks the lazily drawn repeats of that axis to draw on
 * (`velaLazyHeld`, apps/vela/plugins/android-tv-keys.js). Each draws if within reach, as on a scroll. */
const lazyHeld = new Set<{ axis: 'x' | 'y'; ahead: () => void }>();

let lazyHeldSubscribed = false;

function onLazyHeld(entry: { axis: 'x' | 'y'; ahead: () => void }) {
  lazyHeld.add(entry);
  if (!lazyHeldSubscribed) {
    lazyHeldSubscribed = true;
    DeviceEventEmitter.addListener('velaLazyHeld', (event: { axis?: string }) => {
      for (const each of [...lazyHeld]) if (each.axis === event.axis) each.ahead();
    });
  }
  return () => { lazyHeld.delete(entry); };
}

/** When the route or a row last scrolled (lazily drawn items draw further ahead once it is still),
 * and when still-time drawing last added to the page: one piece at a time, across the page. */
let lazyScrolledAt = 0;

let lazyStillDrawnAt = 0;

const LAZY_STILL_PIECE_MS = 48;

/** Items drawn as they come within reach, the rest held by a spacer of their estimated extent (the
 * drawn items' average pitch), so a row's scroll extent and a page's height stay as they were.
 * Items never leave once drawn. Growth is checked after each draw, as the route scrolls and as the
 * row scrolls. */
export function LazyRepeat<T>({ axis, first, batch, items, draw, children, wanted = 0, laterShelf = false }: {
  axis: 'x' | 'y'; first: number; batch: number; items?: T[]; draw?: (item: T) => ReactElement;
  children?: ReactElement[]; wanted?: number; laterShelf?: boolean;
}) {
  const [count, setCount] = useState(() => liteRender() ? lazyInitialCount(axis, true, laterShelf) : first);
  const length = items?.length ?? children?.length ?? 0;
  const guidedTV = guidedTvFocus();
  const [pitch, setPitch] = useState(0);
  const spacer = useRef<HostInstance>(null);
  const counted = useRef(count);
  const budget = Math.max(count, wanted);
  counted.current = budget;
  const total = useRef(length);
  total.current = length;
  // The spacer's offset at an earlier count: its movement per item is the items' pitch.
  const sample = useRef<LazySample | null>(null);
  const route = useContext(RouteLayout);
  const row = useContext(RowScroll);
  const shown = Math.min(budget, length);
  const complete = shown >= length;
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const measuring = useRef(false);
  const idle = useRef<number | undefined>(undefined);
  const cancelIdle = useCallback(() => {
    if (idle.current === undefined) return;
    cancelIdleCallback(idle.current);
    idle.current = undefined;
  }, []);
  // A press blocked on the spacer can request a batch beyond the visible area.
  const ahead = useCallback((waiting?: boolean) => {
    const view = spacer.current;
    const at = counted.current;
    if (!view || at >= total.current || (measuring.current && !waiting)) return;
    if (!waiting) measuring.current = true;
    view.measureInWindow((x, y, w, h) => {
      if (!waiting) measuring.current = false;
      if (view !== spacer.current) return;
      const moving = Date.now() - lazyScrolledAt < LAZY_STILL_MS;
      // A hidden scene (a retained section behind another) has no size: it draws nothing ahead.
      if ((!w && !h) || counted.current !== at || at >= total.current) return;
      const rect = { x, y, height: h };
      const screen = Dimensions.get('window');
      if (!lazyNear(axis, rect, screen, lazyReach(axis, moving, Platform.isTV, liteRender())) && !(waiting && lazyNear(axis, rect, screen, 1))) return;
      const lite = liteRender();
      const grow = () => {
        if (view !== spacer.current || counted.current !== at) return;
        // Across the page, space out idle mounts so the native renderer can upload artwork
        // between shelf updates.
        if (!waiting && !moving && (lite || !lazyNear(axis, rect, screen, lazyReach(axis, true, Platform.isTV, lite)))) {
          const now = Date.now();
          if (now - lazyStillDrawnAt < LAZY_STILL_PIECE_MS) {
            clearTimeout(later.current);
            later.current = setTimeout(() => aheadRef.current(), LAZY_STILL_PIECE_MS);
            return;
          }
          lazyStillDrawnAt = now;
        }
        startTransition(() => setCount(n => (Math.max(n, wanted) === at && at < total.current ? at + lazyBatch(axis, batch, moving, lite) : n)));
      };
      const warming = lite && !waiting && !moving && !lazyNear(axis, rect, screen, 0);
      if (warming && typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
        if (idle.current !== undefined) return;
        idle.current = requestIdleCallback(() => {
          idle.current = undefined;
          if (Date.now() - lazyScrolledAt >= LAZY_STILL_MS) grow();
        }, { timeout: 200 });
      } else {
        grow();
      }
    });
  }, [axis, batch, wanted]);
  const aheadRef = useRef(ahead);
  aheadRef.current = ahead;
  // A scroll checks at once (it may be about to reach the spacer) and again once it is still.
  const scrolled = useCallback((fillVisible: boolean) => {
    lazyScrolledAt = Date.now();
    cancelIdle();
    clearTimeout(later.current);
    later.current = setTimeout(() => aheadRef.current(), LAZY_STILL_MS + 16);
    if (fillVisible) ahead();
  }, [ahead, cancelIdle]);
  useEffect(() => () => { clearTimeout(later.current); cancelIdle(); }, [cancelIdle]);
  useEffect(() => {
    if (complete) return;
    const frame = requestAnimationFrame(() => ahead());
    return () => cancelAnimationFrame(frame);
  }, [budget, complete, ahead]);
  useEffect(() => (complete || !route ? undefined : route.onScroll(() => scrolled(axis === 'y' || !liteRender()))), [complete, route, scrolled, axis]);
  useEffect(() => (complete || !row || axis !== 'x' ? undefined : row.onScroll(() => scrolled(true))), [complete, row, scrolled, axis]);
  useEffect(() => (complete || !guidedTV ? undefined : onLazyHeld({ axis, ahead: () => aheadRef.current(true) })), [complete, axis, guidedTV]);
  // Until two counts have been laid out, a row's items are taken to start its content and a page's
  // rows to be a third of the screen apart.
  const guess = axis === 'x' ? 0 : Dimensions.get('window').height / 3;
  const extent = lazyExtent(length - shown, pitch, guess);
  // The same two slots whether or not anything is left to draw, so drawn items are never remounted.
  // On Android TV the spacer's native ID tells the activity that a press finding nothing past the
  // drawn items should wait for them (apps/vela/plugins/android-tv-keys.js).
  return (
    <>
      {items && draw ? items.slice(0, shown).map(draw) : children?.slice(0, shown)}
      {complete ? null : <View key="lazy-rest" ref={spacer} nativeID={guidedTV ? `vela-lazy-rest-${axis}` : undefined} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={axis === 'x' ? { width: extent, alignSelf: 'stretch' } : { height: extent }}
        onLayout={e => {
          const at = axis === 'x' ? e.nativeEvent.layout.x : e.nativeEvent.layout.y;
          const next = lazyPitch(sample.current, shown, at, axis);
          if (next !== undefined) setPitch(next);
          sample.current = { count: shown, at };
          // Shown again (a retained section coming back) or moved: draw ahead if now within reach.
          ahead();
        }} />}
    </>
  );
}

export function HorizontalIntentRepeat({ lazy, items, positions }: {
  lazy?: { axis: 'x' | 'y'; first: number; batch: number }; items: ReactElement[]; positions: boolean[];
}) {
  const nativeIndices = positions.flatMap((eligible, index) => eligible ? [index] : []);
  const current = useRef(nativeIndices);
  current.current = nativeIndices;
  const [wanted, setWanted] = useState(0);
  const focus = useMemo(() => gridIntentFocus({
    axis: 'horizontal',
    window(value) {
      const child = value.destination === undefined ? undefined : current.current[value.destination];
      if (child !== undefined) setWanted(previous => Math.max(previous, child + 1));
    },
    later: requestAnimationFrame, afterMount: queueMicrotask,
    afterDelay: (run, ms) => setTimeout(run, ms), now: () => performance.now(),
    whenQuiet() {},
  }), []);
  useEffect(() => listenGridKeys(focus), [focus]);
  const total = nativeIndices.length;
  useLayoutEffect(() => { focus.shape({ columns: Math.max(1, total), shown: total, total }); }, [focus, total]);
  const values = useRef(new Map<number, GridCellValue>());
  let index = 0;
  const cells = items.map((item, slot) => {
    if (!positions[slot]) return item;
    const position = index++;
    let value = values.current.get(position);
    if (!value) values.current.set(position, value = { grid: focus, index: position });
    return <View key={item.key} nativeID={`vela-rail-position:${position}:${total}`} collapsable={false} style={{ flexShrink: 0 }}>
      <GridCell.Provider value={value}>{item}</GridCell.Provider>
    </View>;
  });
  return lazy ? <LazyRepeat {...lazy} wanted={wanted}>{cells}</LazyRepeat> : <>{cells}</>;
}

const GRID_FIRST = 24;

const GRID_BATCH = 24;

/** How far below the screen's bottom, in screen heights, a grid draws ahead of the viewer. */
const GRID_REACH = 1.5;

const noListen = () => () => {};
const notEnterable = () => false;

export function WindowedGrid({ letters, ...props }: Omit<React.ComponentProps<typeof WebLibraryGrid>, 'drawn' | 'visibleItem' | 'enterLetters' | 'lane' | 'coveredTop'> & {
  letters?: boolean;
}) {
  const layout = useContext(RouteLayout);
  useLayoutEffect(() => { if (props.length) layout?.grid(); }, [layout, props.length]);
  const coveredTop = useCallback(() => layout?.contentTop, [layout]);
  return <WebLibraryGrid {...props} drawn={layout?.drawn}
    visibleItem={letters ? layout?.visibleItem.set : undefined}
    lane={letters ? layout?.gridLane.set : undefined}
    coveredTop={letters ? coveredTop : undefined}
    enterLetters={letters ? () => layout?.enterLetters?.() : undefined} />;
}

/** A grid's cells, in a track that fills the box's content width. The track measures that width
 * itself (a box's padding may be a percentage of its parent's width), and the columns divide it:
 * auto-fill takes as many columns as fit at the minimum, then stretches them to fill the row. */
export function GridTrack({ grid, rowGap, items, search, loadNext, intent, letters }: {
  grid: NonNullable<Effects['grid']>; rowGap: unknown; items: ReactElement[]; search?: boolean; loadNext?: () => void;
  intent: boolean; letters?: boolean;
}) {
  const [width, setWidth] = useState(0);
  // A library page is a hundred cards: the first screenful draws at once and the rest a batch at a
  // time while they are within reach of the screen (GRID_REACH), so switching to a grid answers at
  // once and a long grid is drawn as the viewer moves down it rather than all before it. Cells
  // never leave once drawn; the rows not yet drawn are held by a spacer of their estimated height,
  // so the scroll extent and what follows the grid (its next-page sentinel) stay where they are.
  const [drawn, setDrawn] = useState(search ? 0 : GRID_FIRST);
  const gap = grid.gap;
  const { fontScale } = useWindowDimensions();
  const count = titleGridColumns(grid.count ?? Math.max(1, Math.floor((width + gap) / ((grid.min ?? 160) + gap))), fontScale, width, gap);
  const budget = search ? Math.max(count, drawn) : drawn;
  const batch = search ? count : GRID_BATCH;
  const [rowHeight, setRowHeight] = useState(0);
  // On Android TV a Down press past the drawn rows waits on its card for the row (grid-focus.ts): the
  // grid draws at least `wanted` cards, wherever the spacer is.
  const [wanted, setWanted] = useState(0);
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const [window, setWindow] = useState<GridIntentWindow>({ center: 0 });
  const page = useRef(loadNext);
  page.current = loadNext;
  const hasNext = loadNext !== undefined;
  const route = useContext(RouteLayout);
  // The letters beside a grid that draws only rows near focus: its row-end exit and first-card request.
  const strip = letters && intent ? route : null;
  const stripRef = useRef(strip);
  stripRef.current = strip;
  const enterable = useSyncExternalStore(strip?.lettersEnterable.listen ?? noListen, strip?.lettersEnterable.get ?? notEnterable);
  const focus = useMemo((): GridFocus | GridIntentFocus | null => {
    const nextPage = () => page.current?.();
    const later = (run: () => void) => requestAnimationFrame(run);
    if (intent) {
      let fillTimer: ReturnType<typeof setTimeout> | undefined;
      const whenQuiet = (run: () => void) => {
        if (fillTimer !== undefined) clearTimeout(fillTimer);
        fillTimer = setTimeout(run, 170);
      };
      const drawWindow = (value: GridIntentWindow, background: boolean) => {
        if (background) startTransition(() => setWindow(value));
        else setWindow(value);
      };
      const input = {
        window: drawWindow, page: nextPage, later, whenQuiet, afterMount: queueMicrotask,
        now: () => performance.now(), afterDelay: (run: () => void, ms: number) => setTimeout(run, ms),
        exit: () => stripRef.current?.enterLetters?.() ?? false,
      };
      if (process.env.EXPO_PUBLIC_VELA_GRID_TRACE !== '1') return gridIntentFocus(input);
      const samples: string[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const trace = (event: string, value: number) => {
        samples.push(`${Date.now()} ${event} ${value}`);
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          for (const sample of samples.splice(0)) console.info(`VelaGridTrace ${sample}`);
        }, 1000);
      };
      return gridIntentFocus({ ...input, trace });
    }
    return guidedTvFocus() ? gridFocus({ wanted: setWanted, page: nextPage, later }) : null;
  }, [intent]);
  useEffect(() => (focus ? listenGridKeys(focus) : undefined), [focus]);
  const cellValues = useRef(new Map<number, GridCellValue>());
  const spacer = useRef<HostInstance>(null);
  const total = useRef(items.length);
  total.current = items.length;
  const committedBudget = useRef(budget);
  const requestedFrom = useRef<number | null>(null);
  const measurementFrame = useRef<number | null>(null);
  const measurementEpoch = useRef(0);
  useLayoutEffect(() => {
    committedBudget.current = budget;
    requestedFrom.current = null;
  }, [budget]);
  const layout = route;
  useLayoutEffect(() => {
    if (!strip || !focus || !('request' in focus)) return;
    const first = () => focus.request(0);
    const drop = () => focus.drop();
    const answered = () => focus.answered();
    strip.focusFirst = first;
    strip.dropFocusFirst = drop;
    strip.focusFirstAnswered = answered;
    return () => {
      if (strip.focusFirst === first) strip.focusFirst = undefined;
      if (strip.dropFocusFirst === drop) strip.dropFocusFirst = undefined;
      if (strip.focusFirstAnswered === answered) strip.focusFirstAnswered = undefined;
    };
  }, [strip, focus]);
  const ahead = useCallback(() => {
    if (measurementFrame.current !== null) return;
    measurementFrame.current = requestAnimationFrame(() => {
      measurementFrame.current = null;
      const target = spacer.current;
      const at = committedBudget.current;
      if (!target || requestedFrom.current === at || at >= total.current) return;
      const epoch = measurementEpoch.current;
      target.measureInWindow((_x, y, w, h) => {
        if (measurementEpoch.current !== epoch || requestedFrom.current === at) return;
        // A retained, hidden scene has no size. Wait for the next draw or scroll to check again.
        if (spacer.current !== target || committedBudget.current !== at || (!w && !h)) return;
        const next = gridDrawn(at, at, total.current, y, Dimensions.get('window').height,
          search ? 0 : GRID_REACH, batch, wantedRef.current);
        if (next === at) return;
        // Keep only one expansion pending for the last committed set of cards. Speculative
        // renders and repeated scroll events can otherwise stack batches ahead of the viewer.
        requestedFrom.current = at;
        startTransition(() => setDrawn(previous =>
          (search ? Math.max(count, previous) : previous) === at ? next : previous));
      });
    });
  }, [search, count, batch]);
  useLayoutEffect(() => () => {
    if (measurementFrame.current !== null) cancelAnimationFrame(measurementFrame.current);
    measurementFrame.current = null;
    measurementEpoch.current++;
  }, [ahead]);
  const trackRef = useRef<HostInstance>(null);
  const pitch = rowHeight + (typeof rowGap === 'number' ? rowGap : 0);
  useEffect(() => {
    if (!letters || !layout || !pitch || !items.length) return;
    let measuring = false;
    let live = true;
    const report = () => {
      if (measuring || !trackRef.current) return;
      measuring = true;
      trackRef.current.measureInWindow((x, y, width) => {
        measuring = false;
        if (!live || !width) return;
        // The route frame's own edge closes the lane; native scroll indicators draw over content.
        layout.gridLane.set(I18nManager.isRTL ? { to: x } : { from: x + width });
        const row = Math.max(0, Math.min(Math.ceil(items.length / count) - 1, Math.floor(((layout.contentTop ?? 0) - y) / pitch)));
        layout.visibleItem.set(row * count);
      });
    };
    const unsubscribe = layout.onScroll(report);
    report();
    return () => { live = false; unsubscribe(); };
  }, [letters, layout, pitch, count, items.length]);
  // An empty window has no row to measure: it publishes no lane, so Jump stays.
  const hasItems = items.length > 0;
  useLayoutEffect(() => {
    if (!letters || !layout || !hasItems) return;
    layout.gridLane.set(null);
    return () => layout.gridLane.set(undefined);
  }, [letters, layout, hasItems]);
  const complete = intent || budget >= items.length;
  // Check after draw and after the grid grows, as well as after a scroll.
  useEffect(() => {
    if (!complete && (!search || rowHeight)) ahead();
  }, [budget, complete, ahead, rowHeight, width, items.length, wanted, search]);
  useEffect(() => (complete || !layout || (search && !rowHeight) ? undefined : layout.onScroll(ahead)), [complete, layout, ahead, search, rowHeight]);
  useLayoutEffect(() => { if (items.length) layout?.grid(); }, [layout, items.length]);
  // A pixel of slack, then rounded down to the hundredth, so a row's cells and gaps never sum past
  // the track and wrap: layout reports a rounded width (1325 for a 1324.81 px track on the web).
  const cell = Math.floor(((width - 1 - gap * (count - 1)) / count) * 100) / 100;
  const shown = Math.min(budget, items.length);
  const rowsLeft = Math.ceil((items.length - shown) / count);
  const gapPoints = typeof rowGap === 'number' ? rowGap : 0;
  const totalRows = Math.ceil(items.length / count);
  const positioned = intent && rowHeight > 0;
  const track = {
    alignSelf: 'stretch', flexDirection: 'row', flexWrap: 'wrap', rowGap, columnGap: gap,
    height: positioned ? Math.max(0, totalRows * pitch - gapPoints) : undefined,
  } as ViewStyle;
  const indices = positioned
    ? gridIntentIndices(window, count, items.length)
    : Array.from({ length: shown }, (_, index) => index);
  useLayoutEffect(() => { if (width > 0) focus?.shape({ columns: count, shown, total: items.length, more: hasNext }); }, [focus, width, count, shown, items.length, hasNext]);
  const cellValue = (grid: GridFocus, index: number) => {
    let value = cellValues.current.get(index);
    if (!value || value.grid !== grid) cellValues.current.set(index, value = { grid, index, immediate: intent });
    return value;
  };
  const firstLayout = useCallback((e: LayoutChangeEvent) => {
    layout?.drawn();
    const height = e.nativeEvent.layout.height;
    if (height > 0) setRowHeight(height);
    if (search && height > 0 && !rowHeight) markSearchRenderEvent('row-layout', { shown, columns: count, width: cell, height });
  }, [layout, search, rowHeight, shown, count, cell]);
  // While rows are left to draw, the activity keeps a Down press that would leave the track on its card.
  // It also brings a card focused before its layout (focus moved here as its row was drawn) on screen.
  return (
    <View ref={letters ? trackRef : undefined} style={track} nativeID={intent ? `${GRID_INTENT}:${count}:${items.length}:${hasNext ? 1 : 0}${enterable ? ':1' : ''}`
      : focus ? (width > 0 && (rowsLeft > 0 || hasNext) ? GRID_OPEN : GRID_DRAWN) : undefined}
      collapsable={focus || letters ? false : undefined} onLayout={e => {
      // Hidden retained sections report zero width. Keep their cells and scroll
      // extent mounted until a visible layout supplies the new usable width.
      const next = e.nativeEvent.layout.width;
      if (next > 0) setWidth(next);
      if (search && next > 0 && !width) markSearchRenderEvent('grid-layout', { width: next });
      // An empty library has no first cell to release the skeleton. Its track's
      // committed layout is enough, including after a populated grid becomes empty.
      if (next > 0 && !items.length) layout?.drawn();
      // A resize or rotation moves the lane past the track's end edge.
      if (letters) layout?.scrolled();
    }}>
      {width > 0 ? indices.map(index => {
        const item = items[index]!;
        return <GridSlot key={item.key} width={cell} item={item}
          value={focus ? cellValue(focus, index) : undefined}
          nativeID={intent ? `${GRID_POSITION}:${index}` : undefined}
          top={positioned ? rowOf(index, count) * pitch : undefined}
          start={positioned ? (index % count) * (cell + gap) : undefined}
          onLayout={index === 0 ? firstLayout : undefined} />;
      }) : null}
      {!positioned && width > 0 && rowsLeft > 0 ? <View ref={spacer} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: '100%', height: Math.max(1, rowsLeft * (rowHeight + gapPoints) - gapPoints) }} /> : null}
    </View>
  );
}

/** Stable slots let a one-row advance mount a row without re-binding the retained controls. */
const GridSlot = memo(function GridSlot({ item, value, width, nativeID, top, start, onLayout }: {
  item: ReactElement; value?: GridCellValue; width: number; nativeID?: string;
  top?: number; start?: number; onLayout?: (event: LayoutChangeEvent) => void;
}) {
  return <View style={{ position: top === undefined ? undefined : 'absolute', top, start, width }}
    nativeID={nativeID} collapsable={nativeID ? false : undefined} onLayout={onLayout}>
    {value ? <GridCell.Provider value={value}>{item}</GridCell.Provider> : item}
  </View>;
});
