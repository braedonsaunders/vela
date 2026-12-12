import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { I18nManager, Platform, StyleSheet, View, useWindowDimensions, type HostInstance } from 'react-native';
import { useHost, type SkinHost } from '../../host';
import { usePageTop } from '../../page-header';
import { LetterFacts, RouteLayout, web, type GridLane } from '../../render-shared';
import { isTvFormFactor } from '../../tv-focus';
import { laneOffset, letterMode, letterSpace, tenFootUnit, type LetterSpaceValue } from './jump-model';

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
  const bottom = viewport.insets.bottom + 8;
  const current = useSyncExternalStore(layout.gridLane.listen, layout.gridLane.get);
  // While a mounted grid measures again, keep its last lane so a focused letter stays mounted.
  const known = useRef<GridLane>(undefined);
  if (current) known.current = current;
  else if (current === undefined) known.current = undefined;
  useLayoutEffect(() => {
    let live = true;
    let pending = 0;
    let measuring = false;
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
            const top = covered + 6;
            const space = Math.max(0, height - top - bottom);
            setBounds(old => old?.top === top && old.height === space && old.x === x && old.width === width
              ? old : { x, width, top, height: space });
          });
        });
      });
    };
    measure.current = update;
    const unsubscribe = layout.onScroll(update);
    update();
    return () => { live = false; cancelAnimationFrame(pending); unsubscribe(); layout.contentTop = undefined; };
  }, [layout, bottom, pageTop, viewport.insets.top]);
  const tenFoot = isTvFormFactor();
  const unit = tenFoot ? tenFootUnit(viewport.width, viewport.height) : 1;
  const fontScale = Math.min(2, useWindowDimensions().fontScale);
  const lane = tenFoot ? Math.round(28 * unit * Math.max(1, (fontScale + 1) / 2)) : env.small ? 18 : 24;
  const handle = useContext(LetterFacts).mode === 'handle';
  const space = letterSpace(known.current, current === null, bounds, lane, handle);
  return <View ref={frame} collapsable={false} onLayout={() => measure.current?.()}
    pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 19 }]}>
    {space && <View pointerEvents="box-none" style={{ position: 'absolute', top: bounds?.top ?? 0, width: space.width,
      ...(handle ? { end: 0 } : laneOffset(space.left, !web && I18nManager.isRTL)) }}>
      <LetterSpace.Provider value={space}>{children}</LetterSpace.Provider>
    </View>}
  </View>;
}
