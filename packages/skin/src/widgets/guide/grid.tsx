// The EPG grid: one panel that scrolls on both axes, with a time ruler that follows it sideways,
// a channel rail that follows it down, half-hour lines, the past dimmed and a now line. Rows are
// virtualized and each row draws only the programmes near the visible time, so a lineup of
// hundreds over a whole day scrolls as smoothly as a dozen. On the web, arrow keys walk the grid
// (Enter watches what is airing). TV uses one focus anchor so recycling cannot displace focus.
import { NativeGuideGrid } from './native-grid';
import { useLiveContext } from './live';
import { useGuideLightweight, useGuideNavigation, useHeldGuideDirection } from './focus';
import { bandOffset, deepInGuide, guideDayAtMinute, guideEscapeKey, ProgrammeSlots, programmeMinute, resolveTimeTarget, rowWindow, prefetchRows, type TimeTarget } from './navigation';
import { BackToTop } from './back-to-top';
import { memo, startTransition, useCallback, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { FlatList, Platform, Text, TVFocusGuideView, View, type LayoutChangeEvent } from 'react-native';
import Animated, { runOnJS, scrollTo as scrollNative, useAnimatedReaction, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { msg, type GuideChannel, type GuideModel, type GuideProgramme } from '@vela/core';
import { cellId, guideColumn, guideColumnMinute, leftFor, minuteWidth, programmeOverlapping, programmeGap, gapId, railWidth, rowHeight, RULER, type Zoom } from './geometry';
import type { GuideLook } from './look';
import { prependOffset } from './timeline';
import { Press } from './parts';
import { RailCell } from './rail';
import { Ruler as GuideRuler } from './ruler';
const Ruler = memo(GuideRuler);
import { TimelineRow } from './timeline-row';
import { currentlyAiring, sameGridContent } from './content';
import { useGuideMinute } from './clock';
import type { LiveController } from './controller';
import { guideRender, startGuideFrames } from './diagnostics';
import { latestFocusAfterPause, latestFocusFrame } from '../../focus-frame';
import { guideRowFocus, type GuideRowFocus } from './row-focus';
import { guideAccessibilityLabel, guideFocusSelection, guideTimeStep, missingGuideCoverage, type GuideSelection } from './focus-selection';
import { guideDirectionQueue } from './direction-queue';

interface PendingFocus { index: number; minute: number; after?: string; takeFocus?: boolean; alignTime?: boolean; immediate?: boolean }
interface GuideDestination { channel: string; programme?: string; minute: number; after?: string }

export interface GridHandle {
  /** Enter the grid at the selected channel and visible time. */
  focusGrid(channelId?: string): void;
  leaveGrid(): void;
  selectChannel(channelId: string): boolean;
  /** Bring now into view; false when the shown day is not today. */
  jumpNow(): boolean;
  /** Step the time by hours and return the day containing the destination time. */
  shift(hours: number): number | undefined;
  jumpDay(day: number): boolean;
  /** Back to the first channel at now (today), selecting it without taking focus. */
  toTop(): void;
}

export interface GridProps {
  active: boolean;
  liveView: LiveController['view'];
  look: GuideLook;
  model: GuideModel;
  rows: GuideChannel[];
  /** The width allotted by the guide panel, before the grid's first layout callback. */
  initialWidth: number;
  small: boolean;
  compact: boolean;
  zoom: Zoom;
  still: boolean;
  selected: { channel: string; programme: string };
  /** Where to open: a time of day, and a channel to bring into view (a search hand-off). */
  landing: { minute: number; channelId: string; explicit: boolean };
  onSelect(channel: GuideChannel, programme: GuideProgramme | null): void;
  onPress(channel: GuideChannel, programme: GuideProgramme): void;
  onWatch(channelId: string): void;
  onVisible(ids: string[]): void;
  onRange(from: number, to: number, near?: { from: number; to: number }): void;
  handle: Ref<GridHandle>;
}

/** Programmes this far either side of the visible time are drawn ahead of a scroll. */
const MARGIN = 30;
// Keep paced taps coalesced. Held input presents lightweight intermediate rows.
const DIRECTION_PAUSE_MS = 180;
// Start the next listing reads while known programmes are still moving.
const HELD_TIME_LOOKAHEAD = 48 * 60;
const HELD_TIME_NEAR = 9 * 60;

export const GuideGrid = memo(GuideGridContent, (a, b) =>
  a.liveView === b.liveView && a.look === b.look && a.small === b.small && a.compact === b.compact && a.zoom === b.zoom && a.still === b.still
  && a.active === b.active && a.initialWidth === b.initialWidth
  && a.selected.channel === b.selected.channel && a.selected.programme === b.selected.programme
  && a.landing.explicit === b.landing.explicit && a.landing.channelId === b.landing.channelId && (!a.landing.channelId || a.landing.minute === b.landing.minute)
  && a.onSelect === b.onSelect && a.onPress === b.onPress && a.onWatch === b.onWatch
  && a.onVisible === b.onVisible && a.onRange === b.onRange && a.handle === b.handle
  && sameGridContent(a.model, a.rows, b.model, b.rows));

function GuideGridContent(props: GridProps) {
  const Surface = useLiveContext()?.GuideSurface;
  return Surface ? <NativeGuideGrid {...props} Surface={Surface} /> : <SharedGuideGrid {...props} />;
}

function SharedGuideGrid(props: GridProps) {
  guideRender('grid');
  const navigation = useGuideNavigation();
  const held = useHeldGuideDirection();
  const lightweight = useGuideLightweight();
  const deferredLightweight = useDeferredValue(lightweight);
  const simplifyRows = lightweight || deferredLightweight;
  useEffect(() => props.active ? startGuideFrames() : undefined, [props.active]);
  const { look, model, rows, small, zoom, still, selected, landing } = props;
  const scale = minuteWidth(small, zoom);
  const row = props.compact ? 44 : rowHeight(small, Platform.isTV);
  const compactRail = small || props.compact;
  const rail = railWidth(compactRail, Platform.isTV);
  const width = model.minutes * scale;
  const [layout, setLayout] = useState<{ width: number; height: number } | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ channel: string; programme: string }>();
  // The first rows do not need the measured height. Paint them at their final
  // coordinates, then extend the row window once the native layout arrives.
  const body = layout ?? { width: props.initialWidth, height: RULER + 2 * row };
  const [canvasWidth, setCanvasWidth] = useState(0);
  const visibleMinutes = Math.max(30, (body.width - rail) / scale);
  const openingMinute = leftFor(landing.minute, visibleMinutes, model.minutes);
  const openingOffset = useRef<{ x: number; y: number } | undefined>(undefined);
  if (body.width > 0 && !openingOffset.current) openingOffset.current = { x: openingMinute * scale, y: 0 };

  const openingX = openingOffset.current?.x ?? 0;
  const scrollX = useSharedValue(openingX);
  const scrollY = useSharedValue(0);
  const position = useRef({ x: openingX, y: 0 });
  const targetX = useSharedValue(openingX);
  const currentX = () => Platform.isTV ? position.current.x : scrollX.value;
  const currentY = () => Platform.isTV ? position.current.y : scrollY.value;
  const focusRow = landing.channelId ? rows.findIndex(c => c.id === landing.channelId) : -1;
  const [rowFocus] = useState(() => guideRowFocus({ ...selected, minute: -1 }, Math.max(0, focusRow - 1) * row));
  const tvOffset = useSyncExternalStore(rowFocus.watchOffset, rowFocus.offset, rowFocus.offset);
  const rowSlots = useRef(new ProgrammeSlots()).current;
  const lastRowBucket = useSharedValue(-1);
  const [column, setColumn] = useState(-1);
  const paintScale = useRef(scale);
  paintScale.current = scale;
  const syncColumn = useCallback(() => {
    // A queued notification can outlive an instant jump or a model rebase.
    // Paint the current offset instead of applying the notification's old bucket.
    setColumn(guideColumn(scrollX.value, paintScale.current));
  }, [scrollX]);
  const [listRowBase, setRowBase] = useState(() => Math.max(0, focusRow - 1));
  const rowBase = Platform.isTV ? Math.floor(tvOffset / row / 4) * 4 : listRowBase;
  const previousRow = useRef(rowBase);
  const rowDirection = useRef(1);
  if (rowBase !== previousRow.current) {
    rowDirection.current = rowBase > previousRow.current ? 1 : -1;
    previousRow.current = rowBase;
  }
  const timeline = useAnimatedRef<Animated.ScrollView>();
  const list = useRef<FlatList<GuideChannel>>(null);
  const landed = useRef(false);
  const lastScale = useRef(scale);
  const focusMinute = useRef(-1);
  const preview = useRef<{ channel: GuideChannel; programme: GuideProgramme | null } | null>(null);
  const previewFrame = useRef(0);
  const committedSelection = useRef<GuideSelection | null>(null);
  const previewPaused = useRef(false);
  const publishPreview = (deferred = false) => {
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = 0;
    const selection = preview.current;
    preview.current = null;
    if (!selection) return;
    const select = () => props.onSelect(selection.channel, selection.programme);
    if (deferred) startTransition(select);
    else select();
  };
  const publishPreviewRef = useRef(publishPreview);
  publishPreviewRef.current = publishPreview;
  const toolbarMinute = useRef<number | null>(null);
  const waitingTime = useRef<TimeTarget | null>(null);
  const deferredEnter = useRef(false);
  const deferredChannel = useRef<string | undefined>(undefined);
  const pending = useRef<PendingFocus | null>(null);
  const cursor = useRef<GuideDestination | null>(null);
  const heldInput = useMemo(guideDirectionQueue, []);
  const heldRangeRequest = useRef<number | undefined>(undefined);
  const heldTimeRange = useRef<{ key: string; from: number; to: number; near: { from: number; to: number } } | undefined>(undefined);
  const timeCovered = (minute: number) => !model.loadedRanges
    || model.loadedRanges.some(range => range.from <= minute && range.to > minute);
  const presentDirection = useRef<(target: GuideDestination) => void>(() => {});
  const directionBurst = useMemo(() => latestFocusAfterPause<GuideDestination>(DIRECTION_PAUSE_MS, target => presentDirection.current(target)), []);
  const heldFrame = useMemo(() => latestFocusFrame<GuideDestination>(requestAnimationFrame, target => presentDirection.current(target)), []);
  const clearDirection = () => {
    cursor.current = null;
    heldInput.clear();
    previewPaused.current = false;
    heldRangeRequest.current = undefined;
    heldTimeRange.current = undefined;
    directionBurst.clear();
    heldFrame.clear();
    held?.clear();
    publishPreview();
  };
  useEffect(() => { if (!props.active) clearDirection(); }, [props.active]);
  useEffect(() => () => {
    directionBurst.clear();
    heldFrame.clear();
    held?.clear();
    cancelAnimationFrame(previewFrame.current);
  }, [directionBurst, held, heldFrame]);
  const initialFocus = useRef(false);
  const previousStarts = useRef(model.dayStarts ?? {});
  const previousOrigin = useRef(model.startsAt);
  const originShift = prependOffset(previousStarts.current, model.dayStarts ?? {}, previousOrigin.current, model.startsAt);

  const nativeReady = Platform.isTV && body.width > 0;
  useLayoutEffect(() => {
    if (nativeReady && !cursor.current) rowFocus.set({
      channel: selected.channel, programme: selected.programme, minute: focusMinute.current,
    });
  }, [nativeReady, rowFocus, selected.channel, selected.programme]);
  useAnimatedReaction(() => [nativeReady && canvasWidth > 0 ? targetX.value : -1, canvasWidth], (next, previous) => {
    const x = next[0]!;
    if (x >= 0 && (x !== previous?.[0] || next[1] !== previous?.[1])) {
      scrollNative(timeline, x, 0, false);
      scrollX.value = x;
    }
  }, [nativeReady, canvasWidth]);
  useAnimatedReaction(() => guideColumn(scrollX.value, scale), (next, previous) => {
    if (previous !== null && next !== previous) runOnJS(syncColumn)();
  }, [scale, syncColumn]);
  const onTimeline = useAnimatedScrollHandler(
    {
      onScroll: e => {
        if (!nativeReady) scrollX.value = e.contentOffset.x;
      },
    },
    [nativeReady],
  );
  const onRows = useAnimatedScrollHandler(
    {
      onScroll: e => {
        scrollY.value = e.contentOffset.y;
        const next = Math.floor(e.contentOffset.y / row / 4) * 4;
        if (next !== lastRowBucket.value) { lastRowBucket.value = next; runOnJS(setRowBase)(next); }
      },
    },
    [row],
  );

  const scrollTo = useCallback(
    (minute: number, animated: boolean) => {
      const x = Math.max(0, Math.min(width - (body.width - rail), minute * scale));
      position.current.x = x;
      if (Platform.isTV) targetX.value = animated && !still ? withSpring(x, { damping: 30, stiffness: 240, overshootClamping: true }) : x;
      else timeline.current?.scrollTo({ x, animated: animated && !still });
      if (!animated || still) {
        scrollX.value = x;
        setColumn(guideColumn(x, scale));
      }
    },
    [width, body.width, rail, scale, still, scrollX],
  );

  // Open with the landing time a third of the way across, so the past reads to its left.
  useLayoutEffect(() => {
    if (landed.current || !layout || body.width === 0) return;
    landed.current = true;
    if (Platform.isTV && focusRow > 1) {
      position.current.y = (focusRow - 1) * row;
      rowFocus.setOffset(position.current.y);
    }
    scrollTo(openingMinute, false);
  }, [layout, body.width, openingMinute, scrollTo]);

  // Zooming keeps the time at the panel's left edge where it was.
  useLayoutEffect(() => {
    if (lastScale.current === scale) return;
    const minute = currentX() / lastScale.current;
    lastScale.current = scale;
    scrollTo(minute, false);
  }, [scale, scrollTo, scrollX]);

  useLayoutEffect(() => {
    const added = originShift;
    previousStarts.current = model.dayStarts ?? {};
    previousOrigin.current = model.startsAt;
    if (added) {
      if (focusMinute.current >= 0) focusMinute.current += added;
      if (cursor.current) cursor.current.minute += added;
      if (toolbarMinute.current !== null) toolbarMinute.current += added;
      if (pending.current) pending.current.minute += added;
      if (heldTimeRange.current) {
        heldTimeRange.current.from += added;
        heldTimeRange.current.to += added;
        heldTimeRange.current.near.from += added;
        heldTimeRange.current.near.to += added;
      }
      const focused = rowFocus.current();
      if (focused.minute >= 0) rowFocus.set({ ...focused, minute: focused.minute + added });
      scrollTo(currentX() / scale + added, false);
    }
  }, [model.dayStarts, model.startsAt, originShift, scale, scrollTo]);

  const enterGrid = (channelId?: string) => {
    clearDirection();
    if (!props.active || !layout || !body.width || Platform.isTV && !canvasWidth || waitingTime.current) {
      deferredEnter.current = true;
      if (channelId) deferredChannel.current = channelId;
      return;
    }
    const desired = channelId || deferredChannel.current || selected.channel;
    deferredChannel.current = undefined;
    const index = Math.max(0, rows.findIndex(c => c.id === desired));
    const channel = rows[index];
    if (!channel) return;
    const left = currentX() / scale;
    const picked = channel.programmes.find(p => p.id === selected.programme);
    const forced = toolbarMinute.current !== null;
    const retained = !forced && picked && picked.at + picked.span > left && picked.at < left + visibleMinutes ? picked : null;
    const minute = toolbarMinute.current ?? (retained ? programmeMinute(retained, focusMinute.current >= 0 ? focusMinute.current : left + visibleMinutes / 3) : left + visibleMinutes / 3);
    toolbarMinute.current = null;
    focusMinute.current = minute;
    reveal(index, retained ?? programmeOverlapping(channel, minute) ?? null, channel, true, !forced);
  };
  const applyTimeTarget = () => {
    if (!waitingTime.current) return true;
    const now = props.liveView().guide?.nowMinute ?? model.nowMinute;
    const target = resolveTimeTarget(waitingTime.current, model.dayStarts ?? {}, now, visibleMinutes, model.minutes);
    if (!target) return false;
    waitingTime.current = null;
    toolbarMinute.current = target.minute;
    scrollTo(target.left, true);
    if (deferredEnter.current) { deferredEnter.current = false; enterGrid(); }
    return true;
  };
  useEffect(() => { applyTimeTarget(); }, [model.dayStarts, model.nowMinute]);
  useImperativeHandle(props.handle, () => ({
    leaveGrid() { clearDirection(); pending.current = null; deferredEnter.current = false; deferredChannel.current = undefined; initialFocus.current = true; },
    selectChannel(channelId) {
      clearDirection();
      const index = rows.findIndex(channel => channel.id === channelId);
      const channel = rows[index];
      if (!channel) return false;
      const minute = focusMinute.current >= 0 ? focusMinute.current : currentX() / scale + visibleMinutes / 3;
      reveal(index, programmeOverlapping(channel, minute) ?? null, channel, false);
      return true;
    },
    focusGrid: enterGrid,
    jumpDay(day) {
      clearDirection();
      pending.current = null; initialFocus.current = true;
      waitingTime.current = { kind: 'day', day, offset: 0 };
      return applyTimeTarget();
    },
    jumpNow() {
      clearDirection();
      pending.current = null; initialFocus.current = true;
      waitingTime.current = { kind: 'now', offset: 0 };
      return applyTimeTarget();
    },
    toTop() {
      clearDirection();
      pending.current = null; deferredEnter.current = false; deferredChannel.current = undefined; initialFocus.current = true;
      const channel = rows[0];
      if (!channel) return;
      position.current.y = 0;
      setRowBase(0);
      if (Platform.isTV) rowFocus.setOffset(0);
      else list.current?.scrollToOffset({ offset: 0, animated: !still });
      // Entering again lands at now on the first channel; its details show meanwhile.
      waitingTime.current = { kind: 'now', offset: 0 };
      applyTimeTarget();
      const now = props.liveView().guide?.nowMinute ?? model.nowMinute;
      if (now >= 0) focusMinute.current = now;
      props.onSelect(channel, now >= 0 ? programmeOverlapping(channel, now) ?? null : null);
    },
    shift(hours) {
      clearDirection();
      pending.current = null; deferredEnter.current = false; initialFocus.current = true;
      if (waitingTime.current) { waitingTime.current.offset += hours * 60; applyTimeTarget(); return; }
      const target = Math.floor(currentX() / scale / 30) * 30 + hours * 60;
      const left = Math.max(0, Math.min(model.minutes - visibleMinutes, target));
      toolbarMinute.current = left + visibleMinutes / 3;
      scrollTo(left, true);
      return guideDayAtMinute(model.dayStarts ?? {}, toolbarMinute.current);
    },
  }), [model, rows, selected, visibleMinutes, scale, scrollTo, scrollX, props.active, layout, body.width, canvasWidth]);

  const leftMinute = guideColumnMinute(column, openingMinute, originShift);
  const window = useMemo(() => ({ from: leftMinute - MARGIN, to: leftMinute + visibleMinutes + MARGIN, left: leftMinute }), [leftMinute, visibleMinutes]);
  /** Web keyboard: move focus through the grid, bringing the target into view first. */
  const onKey = (channel: GuideChannel, p: GuideProgramme | null, key: string, prevent: () => void, sequence?: number, presentWhileMoving = false) => {
    if (p && key === 'Enter' && currentlyAiring(props.liveView().guide ?? model, channel.id, p.id)) {
      prevent();
      props.onWatch(channel.id);
      return;
    }
    const previous = nativeReady ? cursor.current : null;
    const index = rows.findIndex(row => row.id === (previous?.channel ?? channel.id));
    // A memoized focused cell can still hold the channel from before a listings update.
    channel = rows[index] ?? channel;
    if (previous) {
      p = guideFocusSelection(channel, previous.minute, previous.programme).programme;
      focusMinute.current = previous.minute;
    } else if (!nativeReady && p) {
      const activated = channel.programmes.find(programme => programme.id === p?.id) ?? p;
      focusMinute.current = programmeMinute(activated, focusMinute.current);
    }
    const move = (index: number, programme: GuideProgramme | null, target: GuideChannel = rows[index]!, after?: string) => {
      if (nativeReady && target) {
        const presented = rowFocus.current();
        if (presentWhileMoving && target.id === presented.channel && focusMinute.current === presented.minute &&
            (programme?.id ?? '') === presented.programme) return;
        const destination = { channel: target.id, programme: programme?.id, minute: focusMinute.current, after };
        cursor.current = destination;
        previewPaused.current = true;
        cancelAnimationFrame(previewFrame.current);
        if (presentWhileMoving || held?.snapshot()) {
          held?.waitForPresentation();
          heldFrame.request(destination);
        } else directionBurst.request(destination, sequence);
      } else {
        reveal(index, programme, target);
        if (pending.current) pending.current.after = after;
      }
    };
    // A fresh keyboard event starts at the mounted focus target. The pending
    // listing request is still shared, but its last destination may be stale.
    if (!nativeReady) pending.current = null;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      prevent();
      const minute = focusMinute.current >= 0 ? focusMinute.current : landing.minute;
      const step = guideTimeStep(channel, p, minute, key === 'ArrowRight' ? 1 : -1, model.minutes);
      if (!step) return;
      if (step.extend) {
        // A single press at the end of a loaded day still owns its destination.
        // The next response must finish the move even if the key has come up.
        if (!nativeReady) pending.current = { index, minute: step.minute, after: step.after };
        props.onRange(step.minute - 180, step.minute + 180);
        return;
      }
      focusMinute.current = step.minute;
      move(index, step.programme, channel, step.after);
      return;
    }
    if (Platform.OS === 'web' && guideEscapeKey(key)) { prevent(); navigation?.escape(); return; }
    const steps: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, PageUp: -6, PageDown: 6 };
    const step = steps[key];
    if (step === undefined) return;
    prevent();
    // Up from the first channel: a TV goes on to the top bar, a keyboard to the guide's toolbar.
    if (index === 0 && step < 0) { clearDirection(); if (nativeReady) navigation?.top(); else navigation?.toolbar(); return; }
    const target = Math.max(0, Math.min(rows.length - 1, index + step));
    const minute = focusMinute.current >= 0 ? focusMinute.current : Math.max(p?.at ?? landing.minute, currentX() / scale);
    focusMinute.current = minute;
    const channelThere = rows[target];
    if (channelThere) move(target, programmeOverlapping(channelThere, minute) ?? null, channelThere);
  };

  const reveal = (index: number, programme: GuideProgramme | null, channel?: GuideChannel, takeFocus = true, alignTime = true, immediate = false) => {
    const targetChannel = channel ?? rows[index];
    if (!targetChannel) return;
    const minute = focusMinute.current >= 0 ? focusMinute.current : programme?.at ?? landing.minute;
    const covered = timeCovered(minute);
    if ((!targetChannel.listingsLoaded || !covered) && !targetChannel.listingsUnavailable) {
      pending.current = { index, minute, takeFocus, alignTime, immediate };
      if (!takeFocus) props.onSelect(targetChannel, null);
      if (!covered) props.onRange(minute - 150, minute + 240);
      const range = immediate ? prefetchRows(index, rows.length, Math.ceil(body.height / row), rowDirection.current)
        : rowWindow(index, rows.length, Math.ceil(body.height / row));
      props.onVisible(rows.slice(range.start, range.end).map(c => c.id));
      return;
    }
    if (nativeReady) programme = guideFocusSelection(targetChannel, minute, programme?.id).programme;
    if (cursor.current?.channel === targetChannel.id && cursor.current.minute === minute) {
      cursor.current.programme = programme?.id;
    }
    pending.current = null;
    const opening = !initialFocus.current;
    initialFocus.current = true;
    const gap = !programme && targetChannel.listed && !targetChannel.listingsUnavailable ? programmeGap(targetChannel, minute, model.minutes) : undefined;
    const id = programme ? cellId(programme.id, targetChannel.id) : gap ? gapId(targetChannel.id, gap.at) : `guide-empty-${targetChannel.id}`;
    // Transfer focus while both cells are mounted. The viewport update below
    // can recycle the previous row before the browser paints again.
    const focused = takeFocus && !nativeReady && navigation?.request(id);
    if (takeFocus && !nativeReady && !focused && programme) {
      // A quantized paint window can stop just before a target the scroller
      // already considers visible. Mount it while retaining the current cell.
      setFocusTarget(old => old?.channel === targetChannel.id && old.programme === programme.id
        ? old : { channel: targetChannel.id, programme: programme.id });
    }
    const visibleHeight = body.height - RULER;
    const offset = bandOffset(index * row, row, currentY(), visibleHeight, rows.length * row);
    if (offset !== currentY()) {
      position.current.y = offset;
      if (!nativeReady) {
        setRowBase(Math.floor(offset / row / 4) * 4);
        scrollY.value = offset;
        list.current?.scrollToOffset({ offset, animated: !still });
      }
    }
    if (!opening && alignTime) {
      const anchor = programme ? programmeMinute(programme, focusMinute.current) : Math.max(0, minute);
      const next = bandOffset(anchor * scale, 1, currentX(), body.width - rail, width);
      if (next !== currentX()) scrollTo(next / scale, !immediate && (nativeReady || !takeFocus || !!focused));
    }
    if (nativeReady) {
      const deferDetails = immediate || held?.snapshot();
      if (deferDetails) {
        // The anchor signals the committed selection. Programme details cannot
        // contend with the urgent window and focus transaction.
        previewPaused.current = false;
        preview.current = { channel: targetChannel, programme };
      }
      rowFocus.set({
        channel: targetChannel.id, programme: programme?.id ?? '', minute,
        label: guideAccessibilityLabel(targetChannel, programme),
      }, offset);
      if (deferDetails) schedulePreview();
      else props.onSelect(targetChannel, programme);
    } else if (Platform.isTV || !takeFocus || !programme || focused) props.onSelect(targetChannel, programme);
    if (takeFocus && nativeReady) navigation?.request('guide-grid-focus');
  };

  presentDirection.current = target => {
    const index = rows.findIndex(row => row.id === target.channel);
    const channel = rows[index];
    if (!channel || !props.active) return;
    focusMinute.current = target.minute;
    const programme = channel.programmes.find(programme => programme.id === target.programme) ?? null;
    reveal(index, programme, channel, true, true, true);
    if (pending.current) pending.current.after = target.after;
  };

  useEffect(() => {
    if (!props.active || !layout || !body.width || Platform.isTV && !canvasWidth) return;
    if (deferredEnter.current && !waitingTime.current) { deferredEnter.current = false; enterGrid(); return; }
    if (pending.current) {
      if (cursor.current && (cursor.current.channel !== rows[pending.current.index]?.id || cursor.current.minute !== pending.current.minute)) return;
      const { index, minute, after, takeFocus, alignTime, immediate } = pending.current;
      const channel = rows[index];
      if (!channel?.listingsUnavailable && model.loadedRanges && !model.loadedRanges.some(range => range.from <= minute && range.to > minute)) return;
      if (channel?.listingsLoaded || channel?.listingsUnavailable) {
        focusMinute.current = minute;
        const programme = programmeOverlapping(channel, minute) ?? null;
        if (after && programme?.id === after) { pending.current = null; return; }
        if (cursor.current) cursor.current.programme = programme?.id;
        reveal(index, programme, channel, takeFocus !== false, alignTime !== false, immediate);
      }
      return;
    }
    if (initialFocus.current) {
      if (!navigation?.inGrid()) return;
      const chosen = nativeReady ? rowFocus.current() : selected;
      const index = rows.findIndex(c => c.id === chosen.channel);
      const channel = rows[index];
      if (chosen.programme && channel?.listingsUnavailable && !channel.programmes.some(p => p.id === chosen.programme)) {
        reveal(index, programmeOverlapping(channel, focusMinute.current) ?? null, channel);
        return;
      }
      if (!chosen.programme && channel?.listingsLoaded) {
        const programme = programmeOverlapping(channel, focusMinute.current);
        if (programme) reveal(index, programme, channel);
      }
      return;
    }
    const index = Math.max(0, rows.findIndex(c => c.id === landing.channelId));
    const channel = rows[index];
    if (!channel || !channel.listingsLoaded && !channel.listingsUnavailable) {
      pending.current = { index, minute: landing.minute };
      const range = rowWindow(index, rows.length, Math.ceil(body.height / row));
      props.onVisible(rows.slice(range.start, range.end).map(c => c.id));
      return;
    }
    focusMinute.current = landing.minute;
    reveal(index, programmeOverlapping(channel, landing.minute) ?? null, channel);
  }, [model.loadedRanges, rows, layout, body.width, canvasWidth, props.active]);

  const events = useRef({
    onKey, select: props.onSelect, press: props.onPress, watch: props.onWatch, rows, model,
    onRange: props.onRange, onVisible: props.onVisible,
  });
  events.current = {
    onKey, select: props.onSelect, press: props.onPress, watch: props.onWatch, rows, model,
    onRange: props.onRange, onVisible: props.onVisible,
  };
  const drainHeldKeys = useCallback(() => {
    const { rows, onKey, model, onRange } = events.current;
    for (let key = heldInput.peek(); key !== undefined; key = heldInput.peek()) {
      const selected = cursor.current ?? rowFocus.current();
      const channel = rows.find(c => c.id === selected.channel);
      if (!channel) { heldInput.clear(); return; }
      const programme = guideFocusSelection(channel, selected.minute, selected.programme).programme;
      if ((key === 'ArrowLeft' || key === 'ArrowRight') && !channel.listingsUnavailable) {
        // Do not jump to a later loaded programme across an unknown part of the
        // timeline. Keep this key queued and retry it when that coverage arrives.
        const right = key === 'ArrowRight';
        const step = guideTimeStep(channel, programme, selected.minute, right ? 1 : -1, model.minutes);
        if (!channel.listingsLoaded) return;
        if (step) {
          const boundary = programme ? (right ? programme.at + programme.span : programme.at - 0.01) : selected.minute;
          const from = Math.max(0, Math.min(boundary, step.minute));
          const to = Math.max(boundary, step.minute);
          let missing = missingGuideCoverage(from, to, model.loadedRanges);
          if (step.extend) {
            const loadedDays = Object.keys(model.dayStarts ?? { [model.day]: 0 }).map(Number);
            const edge = right ? Math.max(...loadedDays) : Math.min(...loadedDays);
            const extendable = model.days.some(day => right ? day.offset > edge : day.offset < edge);
            missing = extendable ? step.minute : undefined;
          }
          if (missing !== undefined) {
            const request = (model.startsAt ?? 0) + missing * 60_000;
            if (heldRangeRequest.current !== request) {
              heldRangeRequest.current = request;
              const ahead = heldTimeRange.current;
              if (ahead?.key === key && ahead.from <= missing && missing < ahead.to) {
                onRange(ahead.from, ahead.to, ahead.near);
              } else if (right) onRange(Math.min(boundary, missing - 150), missing + 540);
              else onRange(Math.min(from, missing) - 240, to + 150);
            }
            return;
          }
        }
      }
      heldRangeRequest.current = undefined;
      const repeat = heldInput.take();
      const previous = cursor.current;
      onKey(channel, programme, key, () => {}, undefined, true);
      if (cursor.current && cursor.current !== previous) heldInput.waitForCommit(repeat);
    }
  }, [heldInput, rowFocus]);
  useEffect(() => { if (props.active) drainHeldKeys(); }, [props.active, model, rows, drainHeldKeys]);
  const anchorKey = useCallback((key: string, prevent: () => void, sequence?: number, repeat = false) => {
    const startsHold = repeat && held && !held.snapshot();
    held?.input(repeat, sequence);
    if (startsHold) {
      directionBurst.clear();
      heldRangeRequest.current = undefined;
      heldTimeRange.current = undefined;
      // The initial press is discrete input. Present it before accepting a repeat.
      const first = cursor.current;
      const presented = rowFocus.current();
      if (first && (first.channel !== presented.channel || first.minute !== presented.minute)) {
        held.waitForPresentation();
        heldInput.waitForCommit();
        heldFrame.request(first);
      }
    }
    if (held?.snapshot() || !heldInput.idle()) {
      prevent();
      const focus = cursor.current ?? rowFocus.current();
      if (!pending.current && focus.minute >= 0 && heldTimeRange.current?.key !== key &&
          (key === 'ArrowRight' || key === 'ArrowLeft')) {
        const right = key === 'ArrowRight';
        const from = focus.minute - (right ? 150 : HELD_TIME_LOOKAHEAD);
        const to = focus.minute + (right ? HELD_TIME_LOOKAHEAD : 150);
        const near = {
          from: right ? from : focus.minute - HELD_TIME_NEAR,
          to: right ? focus.minute + HELD_TIME_NEAR : to,
        };
        heldTimeRange.current = { key, from, to, near };
        const { rows, onRange, onVisible } = events.current;
        // A horizontal hold needs listings for the drawn rows only. Overscan
        // returns with the ordinary viewport request after the final selection.
        const y = rowFocus.offset();
        const visible = rowWindow(Math.floor(y / row), rows.length,
          Math.ceil((Math.max(0, body.height - RULER) + y % row) / row), 0);
        onVisible(rows.slice(visible.start, visible.end).map(channel => channel.id));
        onRange(from, to, near);
      }
      if (!repeat) held?.waitForPresentation();
      heldInput.input(key, repeat);
      drainHeldKeys();
      return;
    }
    const { rows, onKey } = events.current;
    const selected = rowFocus.current();
    if (sequence !== undefined) directionBurst.retag(sequence);
    const channel = rows.find(c => c.id === selected.channel);
    const programme = channel?.programmes.find(p => p.id === selected.programme) ?? null;
    if (channel) onKey(channel, programme, key, prevent, sequence);
  }, [body.height, directionBurst, drainHeldKeys, held, heldFrame, heldInput, row, rowFocus]);
  const schedulePreview = useCallback(() => {
    const selection = preview.current;
    const committed = committedSelection.current;
    const target = rowFocus.current();
    if (previewPaused.current) return;
    if (!selection) {
      if (!pending.current && heldInput.idle() && held?.snapshot()) held.presented(() => {});
      return;
    }
    if (!committed || target.minute !== committed.minute ||
        selection.channel.id !== committed.channel
        || (selection.programme?.id ?? '') !== committed.programme) return;
    if (held?.snapshot()) {
      if (!pending.current && heldInput.idle()) held.presented(() => publishPreviewRef.current());
      return;
    }
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = requestAnimationFrame(() => {
      previewFrame.current = requestAnimationFrame(() => publishPreviewRef.current(true));
    });
  }, [held, heldInput, rowFocus]);
  useEffect(() => held?.subscribeQuiet(() => {
    heldInput.quiet();
    if (pending.current && heldInput.waitingRepeat()) {
      // A repeat awaiting row listings has yet to change the visible focus.
      pending.current = null;
      cursor.current = null;
      focusMinute.current = rowFocus.current().minute;
      previewPaused.current = false;
      heldInput.committed();
    }
    heldFrame.flush();
    drainHeldKeys();
    schedulePreview();
  }), [drainHeldKeys, held, heldFrame, heldInput, rowFocus, schedulePreview]);
  const anchorQuiet = useCallback((sequence: number) => {
    directionBurst.quiet(sequence);
    held?.quiet(sequence);
  }, [directionBurst, held]);
  const anchorCommitted = useCallback((selection: GuideSelection) => {
    committedSelection.current = selection;
    const destination = cursor.current;
    if (!destination || destination.channel === selection.channel && destination.minute === selection.minute) {
      heldInput.committed();
      drainHeldKeys();
    }
    schedulePreview();
  }, [drainHeldKeys, heldInput, schedulePreview]);
  const anchorPress = useCallback(() => {
    const chosen = cursor.current ?? rowFocus.current();
    const channel = events.current.rows.find(c => c.id === chosen.channel);
    const programme = channel && guideFocusSelection(channel, chosen.minute, chosen.programme).programme;
    if (channel && programme) events.current.press(channel, programme);
    else if (channel) events.current.watch(channel.id);
  }, [rowFocus]);
  const keyHandler = useCallback((channel: GuideChannel, programme: GuideProgramme | null, key: string, prevent: () => void) => events.current.onKey(channel, programme, key, prevent), []);
  const focusHandler = useCallback((channel: GuideChannel, programme: GuideProgramme | null) => {
    if (pending.current && !nativeReady) {
      // Keep the details on the actual focused cell while another destination loads.
      events.current.select(channel, programme);
      return;
    }
    if (!pending.current) {
      if (programme) focusMinute.current = programmeMinute(programme, focusMinute.current);
      events.current.select(channel, programme);
    }
  }, [nativeReady]);
  const onBody = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    if (w !== layout?.width || h !== layout?.height) setLayout({ width: w, height: h });
  };

  useLayoutEffect(() => {
    if (Platform.isTV) scrollY.value = tvOffset;
  }, [scrollY, tvOffset]);
  const followRows = useAnimatedStyle(() => ({ transform: [{ translateY: -scrollY.value }] }));
  const { start: firstRow, end: lastRow } = rowWindow(rowBase, rows.length, Math.ceil(body.height / row));
  const listHeight = Math.max(0, body.height - RULER);
  useEffect(() => {
    if (layout && body.width > rail && !simplifyRows && !pending.current) props.onRange(window.from - 120, window.to + 120);
  }, [layout, body.width, rail, simplifyRows, window.from, window.to, props.onRange]);
  useEffect(() => {
    if (!props.active || !layout || body.height <= RULER || simplifyRows || pending.current) return;
    const range = prefetchRows(rowBase, rows.length, Math.ceil(body.height / row), rowDirection.current);
    props.onVisible(rows.slice(range.start, range.end).map(c => c.id));
  }, [props.active, layout, simplifyRows, rows, firstRow, rowBase, focusRow, body.height, row, props.onVisible]);

  // Position and resident rows change in the same Fabric transaction. Scrolling a
  // separate native list first exposed a blank viewport until its new rows mounted.
  const paint = rowWindow(Math.floor(tvOffset / row), rows.length, Math.ceil((listHeight + tvOffset % row) / row), 0);
  const painted = rows.slice(paint.start, paint.end);
  const nativeRows = Platform.isTV ? rowSlots.ordered(painted, channel => channel.id) : [];
  const railRows = Platform.isTV ? nativeRows.map(({ key, index, item }) => ({ key, index: paint.start + index, channel: item }))
    : rows.slice(firstRow, lastRow).map((channel, index) => ({ key: channel.id, index: firstRow + index, channel }));
  const renderRow = (item: GuideChannel, index: number) => <TimelineRow
    look={look} lightweight={simplifyRows} channel={item} scale={scale} row={row} small={small} width={width}
    window={window} visibleWidth={body.width - rail} visibleHeight={listHeight} rowTop={index * row} scrollY={scrollY} nowMinute={model.nowMinute}
    focus={nativeReady ? rowFocus : undefined}
    selectedChannel={!nativeReady && item.id === selected.channel}
    selectedMinute={!nativeReady && item.id === selected.channel ? focusMinute.current : -1}
    selectedProgramme={!nativeReady && item.id === selected.channel ? selected.programme : ''}
    focusTarget={item.id === focusTarget?.channel ? focusTarget.programme : undefined}
    scrollX={scrollX} onFocus={focusHandler} onPress={props.onPress} onKey={keyHandler} onWatch={props.onWatch}
  />;
  return (
    <View
      style={{ flex: 1, minHeight: 0 }}
      onLayout={onBody}
      accessibilityLabel={msg('ui.programmeGuideUseArrowKeysToMoveAndEnterToWatch')}
    >
      <Ruler viewportWidth={Math.max(0, body.width - rail)} look={look} model={model} scale={scale} rail={rail} small={small} scrollX={scrollX} window={window} />
      {body.width > 0 ? (
        <View style={{ flex: 1, flexDirection: 'row', minHeight: 0 }}>
          <View style={{ width: rail, height: listHeight, overflow: 'hidden', backgroundColor: look.rail, zIndex: 3 }}>
            <Animated.View style={[{ height: rows.length * row }, Platform.isTV ? undefined : followRows]}>
              {railRows.map(({ key, index, channel: c }) => (
                <View
                  key={key}
                  style={{
                    position: 'absolute',
                    top: index * row - (Platform.isTV ? tvOffset : 0),
                    left: 0,
                    borderBottomWidth: 1,
                    borderBottomColor: look.hairline,
                  }}
                >
                  <RailCell
                    look={look}
                    channel={c}
                    lightweight={simplifyRows}
                    small={compactRail}
                    width={rail}
                    row={row}
                    focus={nativeReady ? rowFocus : undefined}
                    selected={!nativeReady && c.id === selected.channel}
                    onWatch={props.onWatch}
                  />
                </View>
              ))}
            </Animated.View>
          </View>
          <Animated.ScrollView
            ref={timeline}
            horizontal
            contentOffset={openingOffset.current}
            scrollEnabled={!Platform.isTV}
            // iOS scrolls to the top on a status-bar tap only when one scroller on screen asks to:
            // the channel list, not the sideways timeline.
            scrollsToTop={false}
            onScroll={onTimeline}
            onContentSizeChange={Platform.isTV ? setCanvasWidth : undefined}
            scrollEventThrottle={16}
            showsHorizontalScrollIndicator={false}
            style={{ flex: 1 }}
          >
            <View style={{ width, height: listHeight }}>
              <TimeLines look={look} model={model} scale={scale} window={window} />
              {Platform.isTV ? <View style={{ width, height: listHeight, overflow: 'hidden' }}>
                {nativeRows.map(({ key, index, item: channel }) => {
                  const rowIndex = paint.start + index;
                  return <View key={key} style={{ position: 'absolute', top: rowIndex * row - tvOffset, left: 0 }}>
                    {renderRow(channel, rowIndex)}
                  </View>;
                })}
              </View> : (
              <Animated.FlatList
                ref={list}
                data={rows}
                scrollEnabled={!Platform.isTV}
                keyExtractor={c => c.id}
                onScroll={onRows}
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={{ width, height: listHeight }}
                getItemLayout={(_, index) => ({ length: row, offset: row * index, index })}
                initialScrollIndex={focusRow > 1 ? focusRow - 1 : undefined}
                initialNumToRender={Math.ceil(listHeight / row) + 2}
                windowSize={3}
                maxToRenderPerBatch={8}
                updateCellsBatchingPeriod={16}
                extraData={`${column}|${selected.channel}|${selected.programme}|${model.nowMinute}|${scale}|${row}|${focusTarget?.channel}|${focusTarget?.programme}`}
                renderItem={({ item, index }) => renderRow(item, index)}
              />
              )}
              <NowLine look={look} model={model} scale={scale} />
            </View>
          </Animated.ScrollView>
        </View>
      ) : null}
      {!Platform.isTV && body.width > 0 && deepInGuide(rowBase * row, listHeight)
        ? <BackToTop look={look} onPress={() => {
          navigation?.rewind();
          // The button leaves with the depth: keyboard focus goes on to the first channel at now.
          const first = rows[0]?.id;
          if (Platform.OS === 'web' && first) requestAnimationFrame(() => enterGrid(first));
        }} /> : null}
      {/* The native anchor lives outside the scrollers: tvOS must not auto-scroll a recycled
          cell into view. Logical programme focus and its ring move only after data is ready. */}
      {Platform.isTV && body.width > 0 ? <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight
        style={{ position: 'absolute', left: rail, top: RULER, width: 2, height: 2 }}>
        <GuideAnchor focus={rowFocus} rows={rows} onKey={anchorKey} onDirectionQuiet={anchorQuiet} onCommitted={anchorCommitted} onPress={anchorPress} />
      </TVFocusGuideView> : null}
    </View>
  );
}

const GuideAnchor = memo(function GuideAnchor({ focus, rows, onKey, onDirectionQuiet, onCommitted, onPress }: {
  focus: GuideRowFocus;
  rows: GuideChannel[];
  onKey(key: string, prevent: () => void, sequence?: number, repeat?: boolean): void;
  onDirectionQuiet(sequence: number): void;
  onCommitted(selection: GuideSelection): void;
  onPress(): void;
}) {
  const selected = useSyncExternalStore(focus.observe, focus.current, focus.current);
  useLayoutEffect(() => { onCommitted(selected); }, [onCommitted, selected]);
  const channel = rows.find(c => c.id === selected.channel);
  const programme = channel?.programmes.find(p => p.id === selected.programme);
  return <Press
    containedFocus
    nativeID="guide-grid-focus"
    label={selected.label ?? guideAccessibilityLabel(channel, programme)}
    onKey={onKey}
    onDirectionQuiet={onDirectionQuiet}
    onPress={onPress}
    style={() => ({ flex: 1, backgroundColor: 'transparent' })}
  ><View /></Press>;
});

/** Half-hour and hour lines under every row, and the past dimmed: drawn once for the whole panel. */
const TimeLines = memo(function TimeLines({ look, model, scale, window }: { look: GuideLook; model: GuideModel; scale: number; window: { from: number; to: number } }) {
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: model.minutes * scale }}
    >
      {model.ticks.filter(tick => tick.minute + 30 > window.from && tick.minute < window.to).map(tick => (
        <View
          key={tick.id}
          style={{
            position: 'absolute',
            left: tick.minute * scale,
            top: 0,
            bottom: 0,
            width: 1,
            backgroundColor: tick.hour ? look.hour : look.half,
          }}
        />
      ))}

    </View>
  );
});

const NowLine = memo(function NowLine({ look, model, scale }: { look: GuideLook; model: GuideModel; scale: number }) {
  const minute = useGuideMinute(model.nowMinute);
  const counts = guideRender('marker');
  if (minute < 0) return null;
  return <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: minute * scale, backgroundColor: look.past }}>
    <View style={{ position: 'absolute', right: -0.5, top: 0, bottom: 0, width: 1, backgroundColor: look.now, boxShadow: `0px 0px 14px ${look.nowGlow}` }} />
    {counts ? <Text style={{ position: 'absolute', right: 8, top: 4, color: '#ffff00', backgroundColor: '#000000', fontSize: 14 }}>{counts}</Text> : null}
  </View>;
}, (a, b) => a.look === b.look && a.scale === b.scale && Math.floor(a.model.nowMinute) === Math.floor(b.model.nowMinute));
