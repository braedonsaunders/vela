import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { I18nManager, PixelRatio, Platform, StyleSheet, Text, View, useWindowDimensions, type HostInstance } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useHost, type SkinHost } from '../../host';
import { usePageTop } from '../../page-header';
import { LetterFacts, RouteLayout, web, type GridLane, type RouteLayoutValue } from '../../render-shared';
import { isTvFormFactor } from '../../tv-focus';
import { useLook } from '../common/look';
import { FAST_LETTER_FADE_MS, FAST_LETTER_HOLD_MS, bucketAt, currentTitle, fastScrollWatcher, laneOffset, letterMode, letterSpace, stripLengths, tenFootLane, tenFootUnit, type LetterSpaceValue } from './jump-model';

export const LetterSpace = createContext<LetterSpaceValue>(null);

type Frame = { x: number; width: number; top: number; height: number };

const coarseQuery = () => typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : undefined;
const listenPointer = (change: () => void) => {
  const query = coarseQuery();
  query?.addEventListener?.('change', change);
  return () => query?.removeEventListener?.('change', change);
};
const readPointer = () => coarseQuery()?.matches ?? false;
const noPointer = () => () => {};
const touchPointer = () => true;

/** A mouse or trackpad on web takes compact rows; touch hosts keep finger-sized ones. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(web ? listenPointer : noPointer, web ? readPointer : touchPointer);
}

/** The strip on tablets, desktop and TV, the scroll handle on touch phones. Phones keep Jump beside
 * the handle. Native hosts are touch hosts; on web the primary pointer decides, as it does for the
 * strip's rows, and a change of it is followed. The route reads both once and shares them (LetterFacts). */
export function useLetterFacts(host: Pick<SkinHost, 'viewport'>) {
  const coarse = useCoarsePointer();
  return { coarse, mode: letterMode(host.viewport, Platform.isTV, coarse) };
}

/** The free lane past the grid's end edge, below the toolbar (on a phone, the frame's end edge over
 * the grid). The letters have no space in the scroll flow. */
export function LetterOverlay({ children }: { children: ReactNode }) {
  const host = useHost();
  const { viewport, env } = host;
  const layout = useContext(RouteLayout)!;
  const pageTop = usePageTop(host);
  const frame = useRef<HostInstance>(null);
  const [bounds, setBounds] = useState<Frame>();
  const measure = useRef<() => void>(undefined);
  const tenFoot = isTvFormFactor();
  const unit = tenFoot ? tenFootUnit(viewport.width, viewport.height, viewport.tvInterfaceSize) : 1;
  const ratio = tenFoot ? PixelRatio.get() : 1;
  const lengths = stripLengths(unit, ratio);
  const gapTop = lengths.gapTop;
  const bottom = viewport.insets.bottom + lengths.gapBottom;
  const current = useSyncExternalStore(layout.gridLane.listen, layout.gridLane.get);
  // While a mounted grid measures again, keep its last lane so a focused letter stays mounted.
  const known = useRef<GridLane>(undefined);
  if (current) known.current = current;
  else if (current === undefined) known.current = undefined;
  useLayoutEffect(() => {
    let live = true;
    let pending = 0;
    let measuring = false;
    let edges: string | undefined;
    const update = () => {
      if (pending || measuring) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        const toolbar = layout.toolbar;
        if (!frame.current) return;
        if (!toolbar) {
          setBounds(old => old?.height === 0 ? old : { x: 0, width: 0, top: 0, height: 0 });
          return;
        }
        measuring = true;
        frame.current.measureInWindow((x, y, width, height) => {
          toolbar.measureInWindow((_left, toolbarY, toolbarWidth, toolbarHeight) => {
            measuring = false;
            if (!live || toolbar !== layout.toolbar || !toolbarWidth || !width || !height) return;
            // A non-sticky toolbar can scroll away. Keep the rail below the shell bar and the status bar.
            const covered = Math.max(0, pageTop, viewport.insets.top - y, toolbarY + toolbarHeight - y);
            // A native grid reads the cutoff on its next report: give it one now.
            if (layout.contentTop !== y + covered) {
              layout.contentTop = y + covered;
              layout.scrolled();
            }
            // Both are window positions, and a page still sliding in moves between the two reads.
            // Each new one asks for the other, until frame and lane come from the same place.
            if (edges !== `${x} ${width}`) {
              edges = `${x} ${width}`;
              layout.measureLane?.();
            }
            const top = covered + gapTop;
            const space = Math.max(0, height - top - bottom);
            setBounds(old => old?.top === top && old.height === space && old.x === x && old.width === width
              ? old : { x, width, top, height: space });
          });
        });
      });
    };
    measure.current = update;
    const unsubscribe = layout.onScroll(update);
    const unlisten = layout.gridLane.listen(update);
    update();
    return () => { live = false; cancelAnimationFrame(pending); unsubscribe(); unlisten(); layout.contentTop = undefined; };
  }, [layout, bottom, gapTop, pageTop, viewport.insets.top]);
  const fontScale = Math.min(2, useWindowDimensions().fontScale);
  const lane = tenFoot ? tenFootLane(unit, fontScale, ratio) : env.small ? 18 : 24;
  const handle = useContext(LetterFacts).mode === 'handle';
  const space = letterSpace(known.current, current === null, bounds, lane, handle, lengths.narrowest);
  // The frame only measures the route, under everything; only the lane is drawn over the grid. With
  // a layer over the whole route (the toolbar included), tvOS moved Up from the titles past the
  // toolbar and kept Down on it.
  return <>
    <View ref={frame} collapsable={false} onLayout={() => measure.current?.()} testID="library-letter-frame"
      pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: -1 }]} />
    {space?.height ? <FastLetterBadge layout={layout} top={bounds?.top ?? 0} bottom={bottom} /> : null}
    {space && <View pointerEvents="box-none" style={{ position: 'absolute', zIndex: 19, top: bounds?.top ?? 0, width: space.width,
      ...(handle ? { end: 0 } : laneOffset(space.left, !web && I18nManager.isRTL)) }}>
      <LetterSpace.Provider value={space}>{children}</LetterSpace.Provider>
    </View>}
  </>;
}

/** A transient, non-interactive current-letter badge for fast scrolling. It never takes focus,
 * changes the listing, or turns the scrolling gesture into letter selection. */
function FastLetterBadge({ layout, top, bottom }: {
  layout: RouteLayoutValue;
  top: number;
  bottom: number;
}) {
  const host = useHost();
  const look = useLook();
  const buckets = host.env.library?.letterStrip;
  const [shown, setShown] = useState(false);
  const [mounted, setMounted] = useState(false);
  const shownRef = useRef(false);
  const watcher = useMemo(() => fastScrollWatcher(), []);

  useEffect(() => {
    watcher.reset();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const arm = () => {
      clear();
      timer = setTimeout(() => {
        timer = undefined;
        shownRef.current = false;
        setShown(false);
      }, FAST_LETTER_HOLD_MS);
    };
    const reset = () => {
      watcher.reset();
      clear();
      shownRef.current = false;
      setShown(false);
      setMounted(false);
    };
    shownRef.current = false;
    setShown(false);
    setMounted(false);
    layout.resetFastScroll = reset;
    const stop = layout.scrollY.listen(() => {
      if (watcher.record(layout.scrollY.get())) {
        shownRef.current = true;
        setShown(true);
        setMounted(true);
        arm();
      } else if (shownRef.current) {
        arm();
      }
    });
    return () => {
      stop();
      clear();
      watcher.reset();
      if (layout.resetFastScroll === reset) layout.resetFastScroll = undefined;
    };
  }, [layout, watcher, host.env.route, host.env.entry, host.env.library?.queryKey]);

  // Keep the row-reading child alive only while the badge is visible (including its fade-out).
  useEffect(() => {
    if (shown) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    if (look.still) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => setMounted(false), FAST_LETTER_FADE_MS);
    return () => clearTimeout(timer);
  }, [shown, mounted, look.still]);

  useLayoutEffect(() => layout.fastLetter.set(mounted && !!buckets?.length), [layout, mounted, buckets]);
  useLayoutEffect(() => () => layout.fastLetter.set(false), [layout]);

  const opacity = useSharedValue(0);
  useLayoutEffect(() => {
    if (look.still) {
      opacity.value = shown ? 1 : 0;
      return;
    }
    opacity.value = withTiming(shown ? 1 : 0, { duration: shown ? 120 : FAST_LETTER_FADE_MS });
  }, [shown, look.still, opacity]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (!buckets?.length) return null;

  const size = Math.round(Math.min(220, Math.max(96, Math.min(host.viewport.width, host.viewport.height) * 0.28)));
  const fontSize = Math.round(size * 0.64);
  return <View pointerEvents="none" testID="library-fast-letter" accessible={false} aria-hidden
    importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
    style={{ position: 'absolute', zIndex: 18, top, bottom, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
    <Animated.View {...(web ? { dataSet: { velaFastLetter: shown ? 'shown' : 'hidden' } } : {})}
      style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: look.ui.accent,
        alignItems: 'center', justifyContent: 'center', shadowColor: '#000000', shadowOpacity: 0.35, shadowRadius: 24,
        shadowOffset: { width: 0, height: 12 }, elevation: 12 }, fade]}>
      {mounted && <FastLetterGlyph layout={layout} fontSize={fontSize} />}
    </Animated.View>
  </View>;
}

/** Reads the visible row only while the fast-scroll badge is mounted, so hidden scrolling rows
 * do not redraw the route's letter overlay. */
function FastLetterGlyph({ layout, fontSize }: { layout: RouteLayoutValue; fontSize: number }) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const buckets = page?.letterStrip;
  const row = useSyncExternalStore(layout.visibleItem.listen, layout.visibleItem.get);
  const current = buckets ? bucketAt(buckets, currentTitle(page, row)) : undefined;
  return <Text accessible={false} allowFontScaling={false}
    style={[look.text({ 'font-family': '$ui.fontDisplay', 'font-weight': '800', color: '$ui.onAccent' }), { fontSize }]}>
    {current?.label ?? ''}
  </Text>;
}
