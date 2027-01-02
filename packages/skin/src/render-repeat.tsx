// Draw repeated items, keep their scroll windows current, and manage grid focus.
import { GRID_DRAWN, GRID_OPEN, gridFocus, rowOf, type GridFocus, type GridKey } from './grid-focus';
import { GRID_INTENT, GRID_POSITION, gridIntentFocus, gridIntentIndices, type GridIntentFocus, type GridIntentWindow } from './grid-intent';
import { LAZY_STILL_MS, shelfLookahead, extendLazyPrefix, gridDrawn, gridSpacerHeight, homeShelfScrollDelay, lazyBatch, lazyExtent, lazyHomeBatch, lazyInitialCount, lazyNear, lazyPitch, lazyReach, matchesLazyDemand, railFocusSlots, searchGridAhead, type LazyFocusDemand, type LazySample } from './lazy-items';
import { WebLibraryGrid } from './web-library-grid';
import { titleGridColumns } from './title-text';
import { memo, startTransition, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useLayoutEffect, useSyncExternalStore, type ReactElement } from 'react';
import { DeviceEventEmitter, Dimensions, I18nManager, Platform, View, findNodeHandle, useWindowDimensions, type HostInstance, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { markSearchRenderEvent } from './widgets/search/paint';
import { guidedTvFocus, systemTvFocus } from './tv-focus';
import { type Effects } from './translate';
import { liteRender } from './device-tier';
import { RouteLayout, RowScroll } from './render-shared';
import { viewerPressedSince } from './route-focus';
import { SearchResultFirstRow } from './widgets/search/navigation';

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
export const LAZY_REPEATS: Record<string, { axis: 'x' | 'y'; first: number; batch: number; restReach?: number } | undefined> = {
  'home.rows': { axis: 'y', first: 3, batch: 2 },
  'library.rows': { axis: 'y', first: 3, batch: 2 },
  'detail.episodes': { axis: 'y', first: 3, batch: 3 },
  // The shelves below a title. Drawn all at once they kept its page away for seconds on a TV. While the page
  // rests they are drawn one by one to the last, so that a quick way down finds them.
  'detail.related': { axis: 'y', first: 1, batch: 1, restReach: 20 },
  'detail.extras': { axis: 'x', first: 8, batch: 6 },
  'detail.cast': { axis: 'x', first: 8, batch: 6 },
  'detail.crewCards': { axis: 'x', first: 8, batch: 6 },
  'row.items': { axis: 'x', first: 8, batch: 6 },
};

/** Android TV: a press waiting for rows (or a row's cards) not drawn yet keeps the scroll still, and drawing
 * ahead follows the scroll; the activity asks the lazily drawn repeats of that axis to draw on
 * (`velaLazyHeld`, apps/vela/plugins/android-tv-keys.js). */
const lazyHeld = new Set<(demand: LazyFocusDemand) => void>();

let lazyHeldSubscribed = false;
let homeHeldEpoch = 0;
let homeHeldAxis: 'x' | 'y' | undefined;

function onLazyHeld(entry: (demand: LazyFocusDemand) => void) {
  lazyHeld.add(entry);
  if (!lazyHeldSubscribed) {
    lazyHeldSubscribed = true;
    DeviceEventEmitter.addListener('velaAndroidTVKey', (event: GridKey) => {
      if (event.eventKeyAction !== 0) return;
      const axis = event.eventType === 'down' ? 'y' : event.eventType === 'right' ? 'x' : undefined;
      // A different direction cancels the activity's pending press.
      if (homeHeldAxis !== axis) ++homeHeldEpoch;
      homeHeldAxis = axis;
    });
    DeviceEventEmitter.addListener('velaLazyHeld', (event: LazyFocusDemand) => {
      for (const each of [...lazyHeld]) each(event);
    });
  }
  return () => { lazyHeld.delete(entry); };
}

/** When the route or a row last scrolled (lazily drawn items draw further ahead once it is still),
 * and when still-time drawing last added to the page: one piece at a time, across the page. */
let lazyScrolledAt = 0;

let homeScrolledAt: number | undefined;
let homeScrollEndedAt: number | undefined;
let homeScroller: object | undefined;
/** The row the viewer moved last, when it was a row and not the page. */
let homeRowMoved: object | null = null;
let homeSettleTimer: ReturnType<typeof setTimeout> | undefined;
const homeChecks = new Set<() => void>();

export function noteHomeShelfScroll(scroller: object, row: object | null = null) {
  homeScroller = scroller;
  homeRowMoved = row;
  homeScrolledAt = lazyScrolledAt = Date.now();
  homeScrollEndedAt = undefined;
}

export function endHomeShelfScroll(scroller: object) {
  if (scroller !== homeScroller) return;
  homeScrollEndedAt = Date.now();
  if (homeSettleTimer !== undefined) {
    clearTimeout(homeSettleTimer);
    settleHomeChecks();
  }
}

function homeScrollDelay() {
  return homeShelfScrollDelay(homeScrolledAt, Date.now(), homeScrollEndedAt);
}

/** At most one fresh viewport check per repeat after the scroll, shared by the whole page. */
function queueHomeCheck(check: () => void) {
  homeChecks.add(check);
  if (homeSettleTimer === undefined) homeSettleTimer = setTimeout(settleHomeChecks, homeScrollDelay());
}

function settleHomeChecks() {
  homeSettleTimer = undefined;
  const delay = homeScrollDelay();
  if (delay > 0) {
    homeSettleTimer = setTimeout(settleHomeChecks, delay);
    return;
  }
  const checks = [...homeChecks];
  homeChecks.clear();
  for (const check of checks) check();
}

let lazyStillDrawnAt = 0;

const LAZY_STILL_PIECE_MS = 48;

function lazyQuiet(homeSettled: boolean) {
  const cutoff = Date.now() - LAZY_STILL_MS;
  return (homeSettled || lazyScrolledAt <= cutoff) && !viewerPressedSince(cutoff);
}

export const HomeShelf = createContext<{ cursor: ReturnType<typeof shelfLookahead>; slot: number } | null>(null);

type LazyRepeatBudget = { axis: 'x' | 'y'; first: number; batch: number; restReach?: number; laterShelf?: boolean; viewportOnly?: boolean; quietAfterScroll?: boolean; reserveSpace?: boolean; eagerFirst?: boolean; windowShelves?: boolean };

/** Items drawn as they come within reach, the rest held by a spacer of their estimated extent (the
 * drawn items' average pitch), so a row's scroll extent and a page's height stay as they were.
 * Items never leave once drawn. Growth is checked after each draw, as the route scrolls and as the
 * row scrolls. */
export function LazyRepeat<T>({ axis, first, batch, restReach, items, draw, children, wanted = 0, laterShelf = false, viewportOnly = false, quietAfterScroll = false, reserveSpace = true, eagerFirst = false, windowShelves = false }: LazyRepeatBudget & {
  items?: T[]; draw?: (item: T, slot: number) => ReactElement; children?: ReactElement[]; wanted?: number;
}) {
  const [count, setCount] = useState(() => liteRender() && !eagerFirst ? lazyInitialCount(axis, true, laterShelf) : first);
  const length = items?.length ?? children?.length ?? 0;
  const guidedTV = guidedTvFocus();
  const spacer = useRef<HostInstance>(null);
  const counted = useRef(count);
  const budget = quietAfterScroll ? count : Math.max(count, wanted);
  counted.current = budget;
  const total = useRef(length);
  total.current = length;
  const route = useContext(RouteLayout);
  const row = useContext(RowScroll);
  const shown = Math.min(budget, length);
  const complete = shown >= length;
  const shelf = useContext(HomeShelf);
  const page = useMemo(() => viewportOnly && axis === 'y' ? shelfLookahead() : undefined, [viewportOnly, axis]);
  const cursor = page ?? (viewportOnly ? shelf?.cursor : undefined);
  const slot = page ? undefined : shelf?.slot;
  const prefix = useMemo<ReactElement[]>(() => [], [items, draw]);
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const measuring = useRef(false);
  /** The viewer has moved along this row. */
  const rowMoved = useRef(false);
  const idle = useRef<number | undefined>(undefined);
  const heldAt = useRef<{ count: number; epoch: number } | undefined>(undefined);
  const aheadRef = useRef<(held?: boolean) => void>(() => {});
  const checkHome = useCallback(() => aheadRef.current(), []);
  const pitchRef = useRef(0);
  const notePitch = useCallback((pitch: number) => { pitchRef.current = pitch; }, []);
  const cancelIdle = useCallback(() => {
    if (idle.current === undefined) return;
    cancelIdleCallback(idle.current);
    idle.current = undefined;
  }, []);
  const retry = useCallback((delay: number) => {
    clearTimeout(later.current);
    later.current = setTimeout(() => {
      later.current = undefined;
      aheadRef.current();
    }, delay);
  }, []);
  // A touch swipe along this very row runs into its cards that are not drawn yet: they can't wait
  // until it is still, as the other rows' can. A remote's row brings its next cards itself.
  const swiped = useCallback(() => axis === 'x' && !Platform.isTV && !!row && homeRowMoved === row, [axis, row]);
  const deferForScroll = useCallback(() => {
    const delay = quietAfterScroll && !swiped() ? homeScrollDelay() : 0;
    if (delay > 0) queueHomeCheck(checkHome);
    return delay > 0;
  }, [quietAfterScroll, swiped, checkHome]);
  // A press blocked on the spacer can request a batch beyond the visible area.
  const ahead = useCallback((held?: boolean) => {
    const view = spacer.current;
    const at = counted.current;
    const quiet = quietAfterScroll && !swiped();
    const visibleOnly = viewportOnly && !swiped();
    if (!view || at >= total.current) return;
    // Guided focus asks once per blocked control. Keep that request across any scroll retries.
    if (quiet && held) heldAt.current = { count: at, epoch: homeHeldEpoch };
    if (deferForScroll()) return;
    if (quiet && wanted > at) {
      setCount(current => Math.max(current, Math.min(wanted, total.current)));
      return;
    }
    const pending = heldAt.current;
    const waiting = quiet
      ? pending?.count === at && pending.epoch === homeHeldEpoch
      : held;
    if (measuring.current && !waiting) return;
    if (!waiting) measuring.current = true;
    view.measureInWindow((x, y, w, h) => {
      if (!waiting) measuring.current = false;
      if (view !== spacer.current) return;
      const moving = !quiet && Date.now() - lazyScrolledAt < LAZY_STILL_MS;
      // A hidden scene (a retained section behind another) has no size: it draws nothing ahead.
      if ((!w && !h) || counted.current !== at || at >= total.current) return;
      if (deferForScroll()) return;
      const measuredScroll = homeScrolledAt;
      const requested = waiting && (!quiet || pending?.epoch === homeHeldEpoch);
      const rect = { x, y, height: h };
      const screen = Dimensions.get('window');
      const lite = liteRender();
      const reach = windowShelves ? (moving ? 1.5 : 1) : visibleOnly ? 0 : lazyReach(axis, moving, Platform.isTV, lite, !rowMoved.current, restReach);
      const visible = lazyNear(axis, rect, screen, reach);
      const nextShelf = () => cursor?.needs(slot, at, x, screen.width);
      const near = visible || nextShelf();
      // A generic horizontal request can expose a next card only in a rail already in view.
      const drawnForFocus = requested && (!quiet || axis === 'y' || (rect.y < screen.height && rect.y + rect.height > 0));
      if (!near && !(drawnForFocus && lazyNear(axis, rect, screen, 1))) return;
      if (visibleOnly && !requested && !lazyQuiet(quiet)) {
        retry(quiet ? LAZY_STILL_PIECE_MS : LAZY_STILL_MS);
        return;
      }
      const grow = () => {
        if (view !== spacer.current || counted.current !== at || deferForScroll()) return;
        if (quiet && homeScrolledAt !== measuredScroll) {
          aheadRef.current();
          return;
        }
        if (!visible && !requested && !nextShelf()) return;
        // Across the page, space out idle mounts so the native renderer can upload artwork
        // between shelf updates.
        if (!requested && !moving && (lite || !lazyNear(axis, rect, screen, lazyReach(axis, true, Platform.isTV, lite)))) {
          const now = Date.now();
          if (now - lazyStillDrawnAt < LAZY_STILL_PIECE_MS) {
            retry(LAZY_STILL_PIECE_MS);
            return;
          }
          lazyStillDrawnAt = now;
        }
        const next = at + (quiet && visibleOnly
          ? (drawnForFocus && !near ? 1 : lazyHomeBatch(axis, batch, lite, pitchRef.current, screen.width - rect.x))
          : lazyBatch(axis, batch, moving, lite));
        const mount = () => setCount(n => {
          if (quiet && (homeScrolledAt !== measuredScroll || (requested && pending?.epoch !== homeHeldEpoch))) return n;
          const current = quiet ? n : Math.max(n, wanted);
          return current === at && at < total.current ? next : n;
        });
        // A press on the remote waits for these: they come before anything drawn ahead.
        if (quiet || requested || windowShelves && moving) mount();
        else startTransition(mount);
      };
      const warming = !requested && (visibleOnly || (lite && !moving && !lazyNear(axis, rect, screen, 0)));
      if (warming && typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
        if (idle.current !== undefined) return;
        idle.current = requestIdleCallback(() => {
          idle.current = undefined;
          if (deferForScroll()) return;
          if (visibleOnly && !lazyQuiet(quiet)) retry(quiet ? LAZY_STILL_PIECE_MS : LAZY_STILL_MS);
          else if (quiet || Date.now() - lazyScrolledAt >= LAZY_STILL_MS) grow();
        }, { timeout: 200 });
      } else {
        grow();
      }
    });
  }, [axis, batch, restReach, wanted, viewportOnly, quietAfterScroll, swiped, deferForScroll, retry, cursor, slot, windowShelves]);
  aheadRef.current = ahead;
  // A scroll checks at once (it may be about to reach the spacer) and again once it is still.
  const scrolled = useCallback((fillVisible: boolean) => {
    lazyScrolledAt = Date.now();
    cancelIdle();
    if (deferForScroll()) return;
    retry(LAZY_STILL_MS + 16);
    if (fillVisible) ahead();
  }, [ahead, cancelIdle, deferForScroll, retry]);
  useEffect(() => () => {
    homeChecks.delete(checkHome);
    clearTimeout(later.current);
    cancelIdle();
  }, [cancelIdle, checkHome]);
  useEffect(() => {
    if (complete) return;
    const frame = requestAnimationFrame(() => ahead());
    return () => cancelAnimationFrame(frame);
  }, [budget, complete, ahead]);
  // Focus can arrive before the first scroll sample. Let the existing
  // settle and idle checks revalidate the destination after that press.
  useLayoutEffect(() => complete ? undefined : cursor?.watch(slot, () => retry(LAZY_STILL_MS)),
    [complete, cursor, slot, retry]);
  useEffect(() => (complete || !route ? undefined : route.onScroll(() => scrolled(!viewportOnly && (axis === 'y' || !liteRender())))), [complete, route, scrolled, axis, viewportOnly]);
  useEffect(() => (complete || !row || axis !== 'x' ? undefined : row.onScroll(() => { rowMoved.current = true; scrolled(!viewportOnly || swiped()); })), [complete, row, scrolled, axis, viewportOnly, swiped]);
  useEffect(() => (complete || !guidedTV ? undefined : onLazyHeld(demand => {
    if (matchesLazyDemand(axis, findNodeHandle(spacer.current), counted.current, demand)) aheadRef.current(true);
  })), [complete, axis, guidedTV]);
  // The same two slots whether or not anything is left to draw, so drawn items are never remounted.
  // On Android TV the spacer's native ID tells the activity that a press finding nothing past the
  // drawn items should wait for them (apps/vela/plugins/android-tv-keys.js).
  const drawn = items && draw
    ? extendLazyPrefix(prefix, items, windowShelves || page ? (entry, slot) => {
      const item = draw(entry, slot);
      return windowShelves ? <WindowedShelf key={item.key}>{item}</WindowedShelf>
        : <HomeShelf.Provider key={item.key} value={{ cursor: page!, slot }}>{item}</HomeShelf.Provider>;
    } : draw, shown)
    : children?.slice(0, shown);
  return (
    <>
      {drawn}
      {complete ? null : <LazySpacer key="lazy-rest" axis={axis} shown={shown} length={length}
        guided={guidedTV} spacer={spacer} notePitch={notePitch} ahead={ahead} reserveSpace={reserveSpace} />}
    </>
  );
}

/** Keep a measured shelf's extent when it is far enough away to free its cards and native view. */
const WindowedShelf = memo(function WindowedShelf({ children }: { children: ReactElement }) {
  const route = useContext(RouteLayout);
  const frame = useRef<HostInstance>(null);
  const height = useRef(0);
  const top = useRef<number | undefined>(undefined);
  const [shown, setShown] = useState(true);
  const mounted = useRef(shown);
  const motion = useRef({ offset: 0, at: 0, lead: 0 });
  const scroll = route?.scrollY;
  const check = useCallback(() => {
    const contentY = top.current;
    if (contentY === undefined || !scroll) return;
    const screen = Dimensions.get('window').height;
    const offset = scroll.get();
    const y = contentY - offset;
    const now = performance.now();
    const sample = motion.current;
    const elapsed = now - sample.at;
    if (offset !== sample.offset || elapsed > 180) {
      sample.lead = elapsed > 0 && elapsed < 180
        ? Math.max(-screen / 2, Math.min(screen / 2, (offset - sample.offset) * 500 / elapsed)) : 0;
      sample.offset = offset;
      sample.at = now;
    }
    const margin = screen * (mounted.current ? 2 : 1);
    const near = y + height.current > -margin + Math.min(0, sample.lead) &&
      y < screen + margin + Math.max(0, sample.lead);
    if (near !== mounted.current) {
      mounted.current = near;
      setShown(near);
    }
  }, [scroll]);
  useLayoutEffect(() => scroll?.listen(check), [check, scroll]);
  return <View ref={frame} collapsable={false} style={shown ? undefined : { height: height.current }}
    onLayout={event => {
      const nextHeight = event.nativeEvent.layout.height;
      if (nextHeight <= 0) return;
      if (mounted.current) height.current = nextHeight;
      const view = frame.current;
      // Measure when Yoga moves the shelf. Scrolling uses the last content coordinate
      // and a shared offset, with no per-frame native queries for each shelf.
      view?.measureInWindow((_x, y, width) => {
        if (frame.current !== view || !width) return;
        top.current = y + (scroll?.get() ?? 0);
        check();
      });
    }}>
    {shown ? children : null}
  </View>;
});

/** Changing an estimated spacer size does not render the repeat or its mounted items again. */
const LazySpacer = memo(function LazySpacer({ axis, shown, length, guided, spacer, notePitch, ahead, reserveSpace }: {
  axis: 'x' | 'y'; shown: number; length: number; guided: boolean;
  spacer: React.RefObject<HostInstance | null>; notePitch(pitch: number): void; ahead(): void;
  reserveSpace: boolean;
}) {
  const [pitch, setPitch] = useState(0);
  const sample = useRef<LazySample | null>(null);
  const guess = axis === 'x' ? 0 : Dimensions.get('window').height / 3;
  const extent = reserveSpace ? lazyExtent(length - shown, pitch, guess) : 1;
  return <View ref={spacer} nativeID={guided ? `vela-lazy-rest-${axis}:${shown}` : undefined}
    pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={axis === 'x' ? { width: extent, alignSelf: 'stretch' } : { height: extent }}
    onLayout={event => {
      const at = axis === 'x' ? event.nativeEvent.layout.x : event.nativeEvent.layout.y;
      const next = lazyPitch(sample.current, shown, at, axis);
      sample.current = { count: shown, at };
      if (next !== undefined) {
        notePitch(next);
        setPitch(next);
      }
      ahead();
    }} />;
});

export function HorizontalIntentRepeat<T>({ lazy, items, draw, positions }: {
  lazy?: LazyRepeatBudget; items: T[]; draw: (item: T) => ReactElement; positions: boolean[];
}) {
  const native = railFocusSlots(positions);
  const current = useRef(native.slots);
  current.current = native.slots;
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
  const total = native.slots.length;
  useLayoutEffect(() => { focus.shape({ columns: Math.max(1, total), shown: total, total }); }, [focus, total]);
  const values = useRef(new Map<number, GridCellValue>());
  const cell = (entry: T, slot: number) => {
    const item = draw(entry);
    const position = native.positions[slot];
    if (position === undefined) return item;
    let value = values.current.get(position);
    if (!value) values.current.set(position, value = { grid: focus, index: position });
    return <View key={item.key} nativeID={`vela-rail-position:${position}:${total}`} collapsable={false} style={{ flexShrink: 0 }}>
      <GridCell.Provider value={value}>{item}</GridCell.Provider>
    </View>;
  };
  return lazy ? <LazyRepeat {...lazy} wanted={wanted} items={items} draw={cell} /> : <>{items.map(cell)}</>;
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
  const { fontScale, width: windowWidth, height: windowHeight } = useWindowDimensions();
  const count = titleGridColumns(grid.count ?? Math.max(1, Math.floor((width + gap) / ((grid.min ?? 160) + gap))), fontScale, width, gap);
  const budget = search ? Math.max(count, drawn) : drawn;
  const androidTouch = Platform.OS === 'android' && !Platform.isTV;
  const wideAndroidTouch = androidTouch && Math.min(windowWidth, windowHeight) >= 600;
  const narrowAndroidSearch = !!search && androidTouch && !wideAndroidTouch;
  const { reach, batch } = search ? searchGridAhead(count, wideAndroidTouch, narrowAndroidSearch)
    : { reach: GRID_REACH, batch: GRID_BATCH };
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
        const next = gridDrawn(at, at, total.current, y, Dimensions.get('window').height, reach, batch, wantedRef.current);
        if (next === at) return;
        // Keep only one expansion pending for the last committed set of cards. Speculative
        // renders and repeated scroll events can otherwise stack batches ahead of the viewer.
        requestedFrom.current = at;
        startTransition(() => setDrawn(previous =>
          (search ? Math.max(count, previous) : previous) === at ? next : previous));
      });
    });
  }, [search, count, reach, batch]);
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
    layout.measureLane = report;
    report();
    return () => {
      live = false;
      unsubscribe();
      if (layout.measureLane === report) layout.measureLane = undefined;
    };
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
  const reportPressOrigin = letters && systemTvFocus();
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
          searchRow={search ? index < count : undefined}
          value={focus ? cellValue(focus, index) : undefined}
          nativeID={intent ? `${GRID_POSITION}:${index}` : undefined}
          pressOrigin={reportPressOrigin ? `vela-library-position:${index}:${count}:${items.length}` : undefined}
          top={positioned ? rowOf(index, count) * pitch : undefined}
          start={positioned ? (index % count) * (cell + gap) : undefined}
          onLayout={index === 0 ? firstLayout : undefined} />;
      }) : null}
      {!positioned && width > 0 && rowsLeft > 0 ? <View ref={spacer} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: '100%', height: gridSpacerHeight(rowsLeft, rowHeight, gapPoints, narrowAndroidSearch) }} /> : null}
    </View>
  );
}

/** Stable slots let a one-row advance mount a row without re-binding the retained controls. */
const GridSlot = memo(function GridSlot({ item, value, width, nativeID, pressOrigin, top, start, onLayout, searchRow }: {
  item: ReactElement; value?: GridCellValue; width: number; nativeID?: string; pressOrigin?: string;
  top?: number; start?: number; onLayout?: (event: LayoutChangeEvent) => void; searchRow?: boolean;
}) {
  const content = searchRow === undefined ? item : <SearchResultFirstRow.Provider value={searchRow}>{item}</SearchResultFirstRow.Provider>;
  return <View style={{ position: top === undefined ? undefined : 'absolute', top, start, width }}
    nativeID={nativeID} testID={pressOrigin} collapsable={nativeID || pressOrigin ? false : undefined} onLayout={onLayout}>
    {value ? <GridCell.Provider value={value}>{content}</GridCell.Provider> : content}
  </View>;
});
