import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { I18nManager, PixelRatio, Platform, View, type HostInstance, type ViewStyle } from 'react-native';
import { notePress, trackButton, type Focusable } from '../escape';
import { HERO_RAIL_FOCUSED } from '../hero-rotation';
import { useHost } from '../host';
import { LetterFacts, RouteLayout, ShellHeader, uiOf } from '../render-shared';
import { useRouteFocusContext } from '../route-focus';
import { CardContextMenu } from '../widgets/card-context-menu';
import { useLibraryCard } from '../widgets/library/back';
import { collectionFetchEnd, collectionPageBounds, type CollectionCommand, type CollectionLayout,
  type CollectionScroll, type CollectionPage, type CollectionPatch, type CollectionRange, type CollectionSelection } from './contract';
import { CollectionPageRequests } from './pagination';
import type { CollectionPlan, LanePlan } from './plan';

let generationCounter = 0;
const pageSize = 24;
const maxPages = 48;
const pageKey = (lane: string, start: number) => JSON.stringify([lane, start]);

export function CollectionView({ plan, children, style, connectPager, onPagerScroll, allowPull }: {
  plan: CollectionPlan; children?: ReactNode; style?: ViewStyle | ViewStyle[];
  connectPager?: (scroll: { scrollTo(options: { x?: number; animated: boolean }): void }) => () => void;
  onPagerScroll?: (scroll: CollectionScroll) => void;
  allowPull?: boolean;
}) {
  const host = useHost();
  const layout = useContext(RouteLayout);
  const header = useContext(ShellHeader);
  const routeFocus = useRouteFocusContext();
  const letters = useContext(LetterFacts);
  const gridFrame = useRef<HostInstance>(null);
  const measureLetters = useRef<() => void>(undefined);
  const letterLane = plan.mode === 'grid' && host.env.route === 'library' && !!host.env.library?.letterStrip && !!letters.mode;
  const trailing = plan.lanes[0]?.lane.trailing ?? 0;
  const library = useLibraryCard(plan.mode === 'grid' && host.env.route === 'library');
  const [generation] = useState(() => ++generationCounter);
  const [ranges, setRanges] = useState<ReadonlyMap<string, CollectionRange>>(() => new Map());
  const [patches, setPatches] = useState<CollectionPatch[]>([]);
  const sequence = useRef(0);
  const nativeInstance = useRef<string>(undefined);
  const sent = useRef(new Map<string, { lane: LanePlan; page: CollectionPage; bodies: string[] }>());
  const [command, setCommand] = useState<CollectionCommand>();
  const serial = useRef(0);
  const firstAsked = useRef(false);
  const firstAnswered = useRef(false);
  const current = useRef(plan);
  const loadedRows = useRef(-1);
  current.current = plan;
  const ui = uiOf(host.doc);
  const makeCommand = useCallback((selection?: Pick<CollectionSelection, 'lane' | 'index'>, focus = false) =>
    setCommand({ generation, serial: ++serial.current, ...selection, focus }), [generation]);
  useLayoutEffect(() => plan.pager ? connectPager?.({
    scrollTo: ({ x, animated }) => setCommand({ generation, serial: ++serial.current, offset: x, animated }),
  }) : undefined, [connectPager, generation, plan.pager]);
  const opener = (selection: CollectionSelection): Focusable => {
    const restore = () => {
      const lane = current.current.lanes.find(lane => lane.lane.id === selection.lane);
      const index = lane?.itemId(selection.index) === selection.id ? selection.index : lane?.indexOf?.(selection.id);
      if (index !== undefined) makeCommand({ lane: selection.lane, index }, true);
    };
    return { requestTVFocus: restore, focus: restore };
  };
  const remembered = useRef<{ target: Focusable; action: string; dispose?: () => void }>(undefined);
  const registerOpener = (selection: CollectionSelection, action: string) => {
    remembered.current?.dispose?.();
    const target = opener(selection);
    remembered.current = { target, action, dispose: trackButton(target, action) };
    return target;
  };
  useLayoutEffect(() => {
    const last = remembered.current;
    if (last && !last.dispose) last.dispose = trackButton(last.target, last.action);
    return () => {
      const registered = remembered.current;
      registered?.dispose?.();
      if (registered) registered.dispose = undefined;
    };
  }, []);
  const [menu, setMenu] = useState<{ selection: CollectionSelection; item: NonNullable<ReturnType<LanePlan['select']>>; opener: Focusable }>();

  const model: CollectionLayout = {
    generation, mode: plan.mode, horizontal: plan.horizontal, pager: plan.pager,
    lanes: plan.lanes.map(lane => Platform.OS === 'android' && plan.mode === 'grid' && !plan.horizontal &&
        (host.env.route === 'library' || host.env.collection?.model?.more)
      ? { ...lane.lane, available: lane.loaded } : lane.lane), rtl: I18nManager.isRTL,
    fontScale: PixelRatio.getFontScale(), reduceMotion: host.env.still, letterExit: letterLane && letters.mode === 'strip', insetTop: plan.horizontal ? plan.insetTop : undefined,
    insetBottom: plan.insetBottom, placeholder: { backgroundColor: ui.raised },
  };
  const layoutJson = JSON.stringify(model);
  const patchJson = useMemo(() => JSON.stringify(patches), [patches]);
  const pageRequests = useRef(new CollectionPageRequests());
  const ask = ({ nativeEvent: range }: { nativeEvent: CollectionRange }) => {
    if (range.generation !== generation) return;
    if (host.collectionDiagnostics) console.info(`Vela collection range generation=${generation} start=${range.start} end=${range.end}`);
    if (range.instance && range.instance !== nativeInstance.current) {
      const replaced = nativeInstance.current !== undefined;
      nativeInstance.current = range.instance;
      if (replaced) {
        // A replacement native view has its own card store, even when the
        // React route and its previously acknowledged pages are still alive.
        sent.current.clear();
        sequence.current = range.sequence ?? 0;
        setPatches([]);
        setRanges(new Map([[range.lane, range]]));
        return;
      }
    }
    if (range.edge) {
      const lane = plan.lanes.find(lane => lane.lane.id === range.lane);
      if (lane?.loadNext && range.end >= lane.loaded &&
          pageRequests.current.take(range.lane, lane.loaded, true, Date.now())) lane.loadNext();
    }
    setRanges(previous => {
      const old = previous.get(range.lane);
      if (old?.start === range.start && old.end === range.end && old.speed === range.speed) return previous;
      const next = new Map(previous);
      next.delete(range.lane);
      next.set(range.lane, range);
      // Enough for several visible shelves and the adjacent prefetch window.
      while (next.size > 12) next.delete(next.keys().next().value!);
      return next;
    });
  };

  useEffect(() => {
    const updates: CollectionPage[] = [];
    const cache = sent.current;
    const lanes = new Map(plan.lanes.map(lane => [lane.lane.id, lane]));
    const wanted = new Set<string>();
    const initial = plan.lanes[0];
    const requests: CollectionRange[] = ranges.size ? [...ranges.values()] : initial ? [{
      generation, lane: initial.lane.id, start: 0, end: Math.min(initial.lane.total, pageSize),
    }] : [];
    for (const range of requests) {
      const lane = lanes.get(range.lane);
      if (!lane) continue;
      for (const { start, end } of collectionPageBounds(lane.lane.total, range.start, range.end, pageSize)) {
        const key = pageKey(range.lane, start);
        wanted.add(key);
        const cached = cache.get(key);
        const loadedEnd = Math.min(end, lane.loaded);
        if (cached?.lane === lane && cached.bodies.length === loadedEnd - start) {
          cache.delete(key);
          cache.set(key, cached);
          continue;
        }
        const cards = [];
        for (let index = start; index < loadedEnd; index++) cards.push(lane.bind(index));
        if (!cards.length) continue;
        const page = { lane: range.lane, start, cards };
        const bodies = cards.map(card => JSON.stringify(card));
        const previous = cached?.bodies ?? [];
        const length = Math.max(bodies.length, previous.length);
        let run: CollectionPage | undefined;
        for (let offset = 0; offset < length; offset++) {
          if (bodies[offset] === previous[offset]) {
            run = undefined;
            continue;
          }
          if (!run) {
            run = { lane: range.lane, start: start + offset, cards: [] };
            updates.push(run);
          }
          run.cards.push(cards[offset] ?? null);
        }
        cache.delete(key);
        cache.set(key, { lane, page, bodies });
      }
      if (lane.loadNext && !lane.pageFailed && collectionFetchEnd(range.end, range.speed) >= lane.loaded &&
          pageRequests.current.take(range.lane, lane.loaded, false, Date.now())) {
        lane.loadNext();
      }
    }
    for (const [key, { page }] of cache) {
      if (lanes.has(page.lane) && (cache.size <= maxPages || wanted.has(key))) continue;
      updates.push({ ...page, cards: page.cards.map(() => null) });
      cache.delete(key);
    }
    if (updates.length) {
      const sequenceNumber = ++sequence.current;
      setPatches(old => [...old, { generation, sequence: sequenceNumber, pages: updates }]);
    }
  }, [plan, ranges, generation]);

  useLayoutEffect(() => {
    if (!layout || plan.horizontal) return;
    const top = () => makeCommand();
    const first = () => {
      const lane = current.current.lanes[0];
      if (!lane?.loaded) return false;
      if (!firstAsked.current) {
        firstAsked.current = true;
        makeCommand({ lane: lane.lane.id, index: 0 }, true);
      }
      return true;
    };
    const drop = () => { firstAsked.current = false; firstAnswered.current = false; };
    const answered = () => firstAnswered.current;
    layout.scrollToTop = top;
    layout.focusFirst = first;
    layout.focusFirstAnswered = answered;
    layout.dropFocusFirst = drop;
    if (plan.mode === 'grid') layout.grid();
    layout.drawn();
    return () => {
      if (layout.scrollToTop === top) layout.scrollToTop = undefined;
      if (layout.focusFirst === first) layout.focusFirst = undefined;
      if (layout.focusFirstAnswered === answered) layout.focusFirstAnswered = undefined;
      if (layout.dropFocusFirst === drop) layout.dropFocusFirst = undefined;
    };
  }, [layout, makeCommand, plan.horizontal, plan.mode]);

  useLayoutEffect(() => {
    if (!layout || !letterLane) return;
    let active = true;
    const report = () => gridFrame.current?.measureInWindow((x, _y, width) => {
      if (!active || width <= 0) return;
      layout.gridLane.set(I18nManager.isRTL ? { to: x + trailing } : { from: x + width - trailing });
    });
    layout.gridLane.set(null);
    measureLetters.current = report;
    layout.measureLane = report;
    report();
    return () => {
      active = false;
      measureLetters.current = undefined;
      if (layout.measureLane === report) layout.measureLane = undefined;
      layout.gridLane.set(undefined);
    };
  }, [layout, letterLane, trailing]);

  const lane = (selection: CollectionSelection) => selection.generation === generation
    ? plan.lanes.find(lane => lane.lane.id === selection.lane && lane.itemId(selection.index) === selection.id)
    : undefined;
  const Native = plan.mode === 'rows' ? host.nativeCollections?.NativeRows : host.nativeCollections?.NativeGrid;
  if (!Native) return null;
  const setRowFocused = (on: boolean) => {
    if (!header?.hero || plan.mode !== 'rows') return;
    if (on) header.paint.setRowFocused(true);
    else header.paint.releaseRowFocus();
    if (header.paint.railChanged(on)) host.setFlag(HERO_RAIL_FOCUSED, on);
  };
  return <>
    <View ref={gridFrame} collapsable={false} style={style} onLayout={() => measureLetters.current?.()}>
      <Native style={{ flex: 1 }} layout={layoutJson} patches={patchJson}
        command={command && JSON.stringify(command)}
        diagnostics={host.collectionDiagnostics} refreshing={host.refreshing} pullEnabled={!!host.refresh && !!allowPull && !plan.horizontal} onRange={ask}
        onApplied={({ nativeEvent }) => {
          if (nativeEvent.instance && nativeInstance.current && nativeEvent.instance !== nativeInstance.current) return;
          if (nativeEvent.generation === generation) setPatches(old => old.some(batch => batch.sequence <= nativeEvent.sequence)
            ? old.filter(batch => batch.sequence > nativeEvent.sequence) : old);
        }}
        onCollectionScroll={({ nativeEvent }) => {
          if (nativeEvent.generation !== generation) return;
          if (plan.horizontal) {
            onPagerScroll?.(nativeEvent);
            return;
          }
          layout?.scrollY.set(nativeEvent.offset);
          layout?.visibleItem.set(nativeEvent.index);
          layout?.scrolled();
          if (plan.loadMoreRows && nativeEvent.index >= plan.lanes.length - 3 && loadedRows.current !== plan.lanes.length) {
            loadedRows.current = plan.lanes.length;
            plan.loadMoreRows();
          }
        }}
        onPull={host.refresh ? () => host.refresh?.() : undefined}
        onReachEdge={({ nativeEvent }) => {
          if (plan.mode === 'grid' && nativeEvent.direction === (I18nManager.isRTL ? 'left' : 'right')) layout?.enterLetters?.();
        }}
        onItemFocus={({ nativeEvent }) => {
          const selected = lane(nativeEvent)?.select(nativeEvent.index);
          const target = opener(nativeEvent);
          firstAnswered.current = true;
          routeFocus?.focused(target);
          // A canvas item can restore its selection by command. The card has no React view tag.
          library?.focus(target, null);
          setRowFocused(true);
          if (selected) host.prefetch?.(selected.action, selected.arg);
        }}
        onLanePress={({ nativeEvent }) => {
          if (nativeEvent.generation === generation) plan.lanes.find(lane => lane.lane.id === nativeEvent.lane)?.openHeading?.();
        }}
        onItemBlur={() => { library?.blur(); setRowFocused(false); }}
        onItemPress={({ nativeEvent }) => {
          const active = lane(nativeEvent);
          if (active && nativeEvent.id.startsWith('end:')) {
            const action = `row:${nativeEvent.id.slice(4)}:end`;
            notePress(registerOpener(nativeEvent, action), action);
            if (active.openEnd?.(nativeEvent.index)) return;
          }
          const selected = active?.select(nativeEvent.index);
          if (!selected) return;
          const action = `${selected.action}:${selected.arg}`;
          notePress(registerOpener(nativeEvent, action), action);
          host.dispatch(selected.action, selected.arg);
        }}
        onItemLongPress={({ nativeEvent }) => {
          const selected = lane(nativeEvent)?.select(nativeEvent.index);
          if (selected?.context.card && nativeEvent.rect) {
            const target = registerOpener(nativeEvent, `${selected.action}:${selected.arg}`);
            setMenu({ selection: nativeEvent, item: selected, opener: target });
          }
        }}>
        {children ? <View collapsable={false} style={{ position: 'absolute', left: 0, right: 0, top: 0 }}>
          {children}
          {plan.insetTop ? <View pointerEvents="none" style={{ height: plan.insetTop }} /> : null}
        </View> : undefined}
      </Native>
    </View>
    {menu?.item.context.card && menu.selection.rect ? <CardContextMenu
      card={menu.item.context.card} primary={{ action: menu.item.action, arg: menu.item.arg }}
      opener={menu.opener} anchor={{ kind: 'card', rect: menu.selection.rect }}
      mode={Platform.isTV ? 'tv' : 'touch'} continueWatching={menu.item.context.row?.purpose === 'continue'}
      close={() => setMenu(undefined)} /> : null}
  </>;
}
