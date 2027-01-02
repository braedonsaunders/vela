import type { GuideScale } from '@vela/core';
import { guideScaleMinutes } from './geometry';
import { guideChannelIdentity, guideChannelRail } from './channel-layout';
import { useSharedGuideNameMotion } from './shared-name-motion';
// The EPG grid: one panel that scrolls on both axes, with a time ruler that follows it sideways,
// a channel rail that follows it down, half-hour lines, and a now line. Rows are
// virtualized and each row draws only the programmes near the visible time, so a lineup of
// hundreds over a whole day scrolls as smoothly as a dozen. On the web, arrow keys walk the grid
// (Enter watches what is airing). TV uses one focus anchor so recycling cannot displace focus.
import { NativeGuideGrid, type NativeGuideGroups } from './native-grid';
import { useLiveContext } from './live';
import { useGuideLightweight, useGuideNavigation, useHeldGuideDirection } from './focus';
import { bandOffset, deepInGuide, guideDayAtMinute, guideEscapeKey, ProgrammeSlots, programmeMinute, resolveTimeTarget, rowWindow, prefetchRows, type TimeTarget } from './navigation';
import { guideViewportMinute } from './viewport-day';
import { BackToTop, PHONE_TOP_CLEARANCE } from './back-to-top';
import { memo, startTransition, useCallback, useContext, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type Ref } from 'react';
import { FlatList, Platform, Text, TVFocusGuideView, useWindowDimensions, View, type LayoutChangeEvent, type PanResponderInstance, type ViewStyle } from 'react-native';
import Animated, { runOnJS, scrollTo as scrollNative, useAnimatedReaction, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';
import { guideRowById, guideRowIndex, guideRowsBasis, restoredGuideRow, msg, type GuideChannel, type GuideModel, type GuideProgramme } from '@vela/core';
import { cellId, guideColumn, guideColumnMinute, guidePaints, guideScrollCommandReady, guideScrollLayoutReady, rebasedGuideLeft, leftFor, liveGuideLeft, openingGuideTop, openingLeft, programmeOverlapping, programmeGap, gapId, railWidth, rowHeight, RULER, type GuideDrive, type GuidePaintWindow } from './geometry';
import type { GuideLook } from './look';
import { guideTailPending, prependOffset } from './timeline';
import { Press } from './parts';
import { RailCell } from './rail';
import { Ruler as GuideRuler } from './ruler';
const Ruler = memo(GuideRuler);
import { TimelineRow } from './timeline-row';
import { currentlyAiring, sameGridContent } from './content';
import { useGuideMinute } from './clock';
import type { LiveController } from './controller';
import { guideRender, navigationTiming, startGuideFrames } from './diagnostics';
import { latestFocusAfterPause, latestFocusFrame } from '../../focus-frame';
import { LaunchInteractive } from '../../launch-signal';
import { guideRowFocus, type GuideRowFocus } from './row-focus';
import { airingGuideRow, guideAccessibilityLabel, guideFocusSelection, guideTimeStep, missingGuideCoverage, playbackGuideSelection, type GuidePlaybackPlace, type GuideSelection } from './focus-selection';
import { guideDirectionQueue } from './direction-queue';
import type { PhoneGuideActivation } from './phone-activation';
import { COMPACT_PHONE_GUIDE_RULER, TOUCH_GUIDE_RULER, landscapeGuideRow, phonePreviewFolded } from './phone-layout';
import { guideScrollHost } from '../../tv-focus';

interface PendingFocus { index: number; minute: number; after?: string; takeFocus?: boolean; alignTime?: boolean; immediate?: boolean }
interface GuideDestination { channel: string; programme?: string; minute: number; after?: string }

/** `minute` and `left` count from `startsAt`, which moves when earlier days arrive. */
export interface TvGridPlace { channel: string; minute: number; left: number; topRow: number; startsAt?: number }
export interface GridHandle {
  tvPlace?(): TvGridPlace;
  returnTvPlace?(place: TvGridPlace): void;
  tvHasFocus?(): boolean;
  land(channelId: string, minute: number, programmeId?: string): boolean;
  /** Enter the grid at the selected channel and visible time. */
  focusGrid(channelId?: string): void;
  /** Restore the retained viewport before taking back focus from fullscreen playback. */
  restoreAfterPlayback(place: GuidePlaybackPlace): boolean;
  moveFromSelection?(key: string): void;
  followAiring?(channel: GuideChannel, programme: GuideProgramme): void;
  leaveGrid(): void;
  selectChannel(channelId: string): boolean;
  /** Bring now into view; false when the shown day is not today. */
  jumpNow(channelId?: string): boolean;
  /** Step the time by hours and return the day containing the destination time. */
  shift(hours: number): number | undefined;
  jumpDay(day: number): boolean;
  /** Back to the first channel at now (today), selecting it without taking focus. */
  toTop(): void;
}

export interface GridProps {
  active: boolean;
  compactPhone?: boolean;
  landscapeRows?: boolean;
  touchGuide?: boolean;
  cornerCount?: boolean;
  topInToolbar?: boolean;
  fixedPreview?: boolean;
  activation?: PhoneGuideActivation;
  liveView: LiveController['view'];
  look: GuideLook;
  model: GuideModel;
  rows: GuideChannel[];
  /** The width allotted by the guide panel, before the grid's first layout callback. */
  initialWidth: number;
  small: boolean;
  compact: boolean;
  phone?: {
    times: string;
    previewReserve: SharedValue<number>;
    fixedPreview?: boolean;
    nativePreviewHeight?: number;
    nativeFoldProgress?: SharedValue<number>;
    bottomInset: number;
    onFold(folded: boolean): void;
    railGesture: PanResponderInstance['panHandlers'];
  };
  guideScale: GuideScale;
  normalTv: boolean;
  still: boolean;
  lite?: boolean;
  onViewportDay?(day: number): void;
  selected: { channel: string; programme: string };
  /** Where to open: a time of day, and a channel to bring into view (a search hand-off). `known` is a
   * channel the viewer had on: the guide opens there even when its listings have nothing at that time. */
  landing: { minute: number; channelId: string; explicit: boolean; known: boolean; programmeId?: string; handOff?: string; request?: string };
  onSelect(channel: GuideChannel, programme: GuideProgramme | null): void;
  onPreviewFocus(channelId: string): void;
  onPress(channel: GuideChannel, programme: GuideProgramme): void;
  onWatch(channelId: string, programmeId?: string): void;
  onWatchFull?(channelId: string, programmeId?: string): void;
  onVisible(ids: string[]): void;
  onViewport(rows: readonly GuideChannel[], first: number, visible: number, drive?: GuideDrive): void;
  onTop?(): void;
  onNow?(): void;
  onTimeShift?(hours: number): void;
  onGroups?(): void;
  onTvGroups?(): void;
  onTvHoldBack?(): boolean;
  /** The preview plays now: there is a picture a long Back can bring to full screen. */
  tvPreviewing?: boolean;
  tvPanelOpen?: boolean;
  onTvOptions?(channel: GuideChannel, programme: GuideProgramme): void;
  nativeGroups?: { data: NativeGuideGroups; onPick(id: string): void };
  onRange(from: number, to: number, near?: { from: number; to: number; blockMinutes?: number }): void;
  handle: Ref<GridHandle>;
  nowList?: boolean;
  nowHandle?: Ref<{ toTop(): void }>;
}

/** Programmes this far either side of the visible time are drawn ahead of a scroll. */
const MARGIN = 30;
// Programme details stay on the last programme until navigation settles.
const PREVIEW_SETTLE_MS = 1250;
// Start the next listing reads while known programmes are still moving.
const HELD_TIME_LOOKAHEAD = 48 * 60;
const HELD_TIME_NEAR = 9 * 60;

export const GuideGrid = memo(GuideGridContent, (a, b) =>
  a.liveView === b.liveView && a.look === b.look && a.small === b.small && a.compact === b.compact && a.guideScale === b.guideScale && a.normalTv === b.normalTv && a.still === b.still && a.lite === b.lite && a.onViewportDay === b.onViewportDay
  && a.nowList === b.nowList && a.nowHandle === b.nowHandle
  && a.phone === b.phone && a.active === b.active && a.initialWidth === b.initialWidth
  && a.selected.channel === b.selected.channel && a.selected.programme === b.selected.programme
  && a.landing.handOff === b.landing.handOff && a.landing.request === b.landing.request && a.landing.explicit === b.landing.explicit && a.landing.known === b.landing.known && a.landing.channelId === b.landing.channelId && a.landing.programmeId === b.landing.programmeId && (!a.landing.explicit || a.landing.minute === b.landing.minute)
  && a.cornerCount === b.cornerCount && a.touchGuide === b.touchGuide && a.topInToolbar === b.topInToolbar
  && a.landscapeRows === b.landscapeRows && a.compactPhone === b.compactPhone && a.fixedPreview === b.fixedPreview && a.activation === b.activation
  && a.onSelect === b.onSelect && a.onPreviewFocus === b.onPreviewFocus && a.onPress === b.onPress && a.onWatch === b.onWatch && a.onWatchFull === b.onWatchFull
  && a.onNow === b.onNow && a.onTimeShift === b.onTimeShift && a.onTop === b.onTop && a.onGroups === b.onGroups && a.onTvGroups === b.onTvGroups && a.onTvHoldBack === b.onTvHoldBack && a.tvPreviewing === b.tvPreviewing && a.tvPanelOpen === b.tvPanelOpen && a.onTvOptions === b.onTvOptions && a.nativeGroups === b.nativeGroups && a.onVisible === b.onVisible && a.onViewport === b.onViewport && a.onRange === b.onRange && a.handle === b.handle
  && sameGridContent(a.model, a.rows, b.model, b.rows));

function GuideGridContent(props: GridProps) {
  const Surface = useLiveContext()?.GuideSurface;
  return Surface ? <NativeGuideGrid {...props} Surface={Surface} /> : <SharedGuideGrid {...props} />;
}

function SharedGuideGrid(props: GridProps) {
  guideRender('grid');
  const interactive = useContext(LaunchInteractive);
  const navigation = useGuideNavigation();
  const controller = useLiveContext()?.controller;
  const held = useHeldGuideDirection();
  const lightweight = useGuideLightweight();
  const deferredLightweight = useDeferredValue(lightweight);
  const simplifyRows = lightweight || deferredLightweight;
  useEffect(() => props.active ? startGuideFrames() : undefined, [props.active]);
  const { look, model, rows, small, guideScale, normalTv, still, selected, landing, phone, active } = props;
  const phoneLayout = !!phone;
  const bottomInset = phone?.bottomInset ?? 0;
  const { fontScale } = useWindowDimensions();
  const landscapeScale = props.landscapeRows ? fontScale : undefined;
  const row = landscapeScale !== undefined ? landscapeGuideRow(landscapeScale) : props.compact ? 44 : rowHeight(small || props.touchGuide === true, Platform.isTV, !!props.phone);
  const rulerHeight = props.landscapeRows || props.compactPhone ? COMPACT_PHONE_GUIDE_RULER : props.touchGuide ? TOUCH_GUIDE_RULER : RULER;
  const compactRail = small || props.compact;
  const ordinaryRail = railWidth(compactRail && (!props.touchGuide || small), Platform.isTV);
  const nameRoot = useRef<ComponentRef<typeof View>>(null);
  const [layout, setLayout] = useState<{ width: number; height: number } | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ channel: string; programme: string }>();
  // The first rows do not need the measured height. Paint them at their final
  // coordinates, then extend the row window once the native layout arrives.
  const body = layout ?? { width: props.initialWidth, height: rulerHeight + 2 * row };
  const channelIdentity = useMemo(() => props.landscapeRows || props.touchGuide && !small
    ? guideChannelIdentity(false, props.landscapeRows === true) : undefined, [props.landscapeRows, props.touchGuide, small]);
  const rail = guideChannelRail(ordinaryRail, body.width, !!channelIdentity, !!props.touchGuide && small && !props.landscapeRows);
  useSharedGuideNameMotion(nameRoot, props.active && !props.lite && !still, selected.channel, rail);
  const programmeWidth = Math.max(1, body.width - rail);
  const span = guideScaleMinutes(programmeWidth, guideScale, normalTv);
  const scale = programmeWidth / span;
  useLayoutEffect(() => { if (active) controller?.setGuideSpan(span); }, [active, controller, span]);
  const width = model.minutes * scale;
  const [canvasWidth, setCanvasWidth] = useState(0);
  const scrollable = !Platform.isTV;
  const { nativeLayout, followsChildFocus } = guideScrollHost();
  const [timelineWidth, setTimelineWidth] = useState(0);
  const [positioned, setPositioned] = useState(false);
  type ScrollRequest = { x: number; animated: boolean; serial: number; previousLeft: number };
  const [scrollCommand, setScrollCommand] = useState<ScrollRequest | null>(null);
  const requestedScroll = useRef<ScrollRequest | null>(null);
  const scrollSerial = useRef(0);
  const [paintedScrollSerial, setPaintedScrollSerial] = useState(0);
  const [appliedScrollSerial, setAppliedScrollSerial] = useState(0);
  const nativeScroll = useSharedValue<ScrollRequest | null>(null);
  const scrollLayoutReady = scrollable && props.active && guideScrollLayoutReady(canvasWidth, width, timelineWidth);
  const visibleMinutes = Math.max(30, (body.width - rail) / scale);
  // A phone shows too little time for the half-hour before now, so it keeps now a third of the way across.
  const liveLeft = (minute: number) => (phoneLayout || props.compact) ? leftFor(minute, visibleMinutes, model.minutes) : liveGuideLeft(minute);
  const openingMinute = landing.explicit ? leftFor(landing.minute, visibleMinutes, model.minutes)
    : rebasedGuideLeft(liveLeft(landing.minute), 0, visibleMinutes, model.minutes);
  const openingOffset = useRef<{ x: number; y: number } | undefined>(undefined);
  if (body.width > 0 && !openingOffset.current) openingOffset.current = { x: openingMinute * scale, y: 0 };

  const openingX = scrollable ? 0 : openingOffset.current?.x ?? 0;
  const scrollX = useSharedValue(openingX);
  const [viewportDay, setViewportDay] = useState<number>();
  const publishDay = useCallback((day: number) => {
    setViewportDay(day);
    props.onViewportDay?.(day);
  }, [props.onViewportDay]);
  const dayStarts = model.dayStarts;
  const modelDay = model.day;
  const dayNow = model.nowMinute;
  useAnimatedReaction(() => {
    if (!active || !positioned) return undefined;
    const minute = guideViewportMinute(scrollX.value / scale, dayNow);
    let day = modelDay, latest = -Infinity;
    if (dayStarts) for (const key in dayStarts) {
      const at = dayStarts[key]!;
      if (at <= minute && at > latest) { latest = at; day = Number(key); }
    }
    return day;
  }, (day, previous) => {
    if (day !== undefined && day !== previous) runOnJS(publishDay)(day);
  }, [dayStarts, modelDay, dayNow, positioned, active, scale, publishDay]);
  const scrollY = useSharedValue(0);
  const position = useRef({ x: openingX, y: 0 });
  const targetX = useSharedValue(openingX);
  const currentX = () => Platform.isTV || requestedScroll.current && !requestedScroll.current.animated
    ? position.current.x : scrollX.value;
  const currentY = () => Platform.isTV ? position.current.y : scrollY.value;
  const focusRow = landing.channelId ? guideRowIndex(rows, landing.channelId) : -1;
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
  const list = useAnimatedRef<FlatList<GuideChannel>>();
  const phoneRail = useAnimatedRef<Animated.ScrollView>();
  // Only the last input surface publishes its offset. The mirrored scroll event is ignored.
  const scrollFromRail = useSharedValue(false);
  const railPositioned = useRef(false);
  const folded = useSharedValue(false);
  const [showPhoneTop, setShowPhoneTop] = useState(false);
  const onFold = phone?.onFold;
  const fixedPreview = phone?.fixedPreview;
  const publishFold = useCallback((next: boolean) => {
    setShowPhoneTop(next);
    onFold?.(next);
  }, [onFold]);
  useLayoutEffect(() => {
    if (!phoneLayout) {
      railPositioned.current = false;
      scrollFromRail.value = false;
      folded.value = false;
      setShowPhoneTop(false);
      return;
    }
    const next = !fixedPreview && phonePreviewFolded(false, scrollY.value);
    folded.value = next;
    publishFold(next);
  }, [phoneLayout, scrollFromRail, folded, publishFold, scrollY, fixedPreview]);
  const takeRailScroll = () => { scrollFromRail.value = true; };
  const takeListScroll = () => { scrollFromRail.value = false; };
  const landed = useRef(false);
  /** The first layout came together with an earlier day: the grid still has to be placed. */
  const unplaced = useRef(false);
  const followOpening = useRef(!landing.explicit);
  const lastScale = useRef(scale);
  const focusMinute = useRef(-1);
  const preview = useRef<{ channel: GuideChannel; programme: GuideProgramme | null } | null>(null);
  const committedSelection = useRef<GuideSelection | null>(null);
  const previewPaused = useRef(false);
  const publishPreviewRef = useRef<(deferred?: boolean) => void>(() => {});
  const previewQuiet = useMemo(() => latestFocusAfterPause<null>(
    PREVIEW_SETTLE_MS, () => publishPreviewRef.current(true),
  ), []);
  const publishPreview = (deferred = false) => {
    previewQuiet.clear();
    const selection = preview.current;
    preview.current = null;
    if (!selection) return;
    const select = () => props.onSelect(selection.channel, selection.programme);
    if (deferred) startTransition(select);
    else select();
  };
  publishPreviewRef.current = publishPreview;
  const toolbarMinute = useRef<number | null>(null);
  const waitingTime = useRef<(TimeTarget & { channel?: string }) | null>(null);
  const deferredEnter = useRef(false);
  const deferredChannel = useRef<string | undefined>(undefined);
  const pending = useRef<PendingFocus | null>(null);
  const cursor = useRef<GuideDestination | null>(null);
  const directionInput = useMemo(guideDirectionQueue, []);
  const heldRangeRequest = useRef<number | undefined>(undefined);
  const heldTimeRange = useRef<{ key: string; from: number; to: number; near: { from: number; to: number } } | undefined>(undefined);
  const timeCovered = (minute: number) => !model.loadedRanges
    || model.loadedRanges.some(range => range.from <= minute && range.to > minute);
  const presentDirection = useRef<(target: GuideDestination) => void>(() => {});
  const directionFrame = useMemo(() => latestFocusFrame<GuideDestination>(requestAnimationFrame, target => presentDirection.current(target)), []);
  const clearDirection = () => {
    cursor.current = null;
    directionInput.clear();
    previewPaused.current = false;
    heldRangeRequest.current = undefined;
    heldTimeRange.current = undefined;
    directionFrame.clear();
    held?.clear();
    publishPreview();
  };
  useEffect(() => { if (!props.active) clearDirection(); }, [props.active]);
  useEffect(() => () => {
    directionFrame.clear();
    held?.clear();
    previewQuiet.clear();
  }, [held, directionFrame, previewQuiet]);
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
  const appliedScroll = useCallback((serial: number) => {
    if (requestedScroll.current?.serial !== serial) return;
    requestedScroll.current = null;
    setAppliedScrollSerial(serial);
    setPositioned(true);
  }, []);
  // Commit the destination rows and wait for the measured canvas before moving the scroller.
  useLayoutEffect(() => {
    if (!scrollLayoutReady || !scrollCommand ||
        !guideScrollCommandReady(scrollCommand, requestedScroll.current?.serial, paintedScrollSerial, rows.length > 0)) return;
    if (nativeLayout) {
      nativeScroll.value = scrollCommand;
      return;
    }
    let frame = 0;
    const dispatch = () => {
      if (requestedScroll.current !== scrollCommand) return;
      const view = timeline.current;
      const node = view?.getScrollableNode() as HTMLElement | null | undefined;
      // A browser can report the retained canvas's last size while the route
      // is still covered. A command to that DOM node is clamped to zero.
      if (!node || !guideScrollLayoutReady(node.scrollWidth, width, node.clientWidth)) {
        frame = requestAnimationFrame(dispatch);
        return;
      }
      view?.scrollTo({ x: scrollCommand.x, animated: scrollCommand.animated });
      if (!scrollCommand.animated) {
        if (Math.abs(node.scrollLeft - scrollCommand.x) > 1) {
          frame = requestAnimationFrame(dispatch);
          return;
        }
        scrollX.value = node.scrollLeft;
      }
      appliedScroll(scrollCommand.serial);
    };
    dispatch();
    return () => cancelAnimationFrame(frame);
  }, [scrollCommand, scrollLayoutReady, width, nativeLayout, paintedScrollSerial, rows.length, nativeScroll, timeline, scrollX, appliedScroll]);
  useAnimatedReaction(() => nativeLayout && scrollLayoutReady ? nativeScroll.value : null, request => {
    if (!request) return;
    scrollNative(timeline, request.x, 0, request.animated);
    // A move to the reported offset does not produce another scroll event.
    if (request.animated || Math.abs(scrollX.value - request.x) <= 1) {
      nativeScroll.value = null;
      runOnJS(appliedScroll)(request.serial);
    }
  }, [nativeLayout, scrollLayoutReady, appliedScroll]);
  useAnimatedReaction(() => guideColumn(scrollX.value, scale), (next, previous) => {
    if (previous !== null && next !== previous) runOnJS(syncColumn)();
  }, [scale, syncColumn]);
  const onTimeline = useAnimatedScrollHandler(
    {
      onBeginDrag: () => {
        if (scrollable) nativeScroll.value = null;
      },
      onScroll: e => {
        if (nativeReady || !props.active) return;
        const request = nativeScroll.value;
        // An event from before an instant jump must not pull the render window back.
        if (request && !request.animated && Math.abs(e.contentOffset.x - request.x) > 1) return;
        scrollX.value = e.contentOffset.x;
        if (request && !request.animated) {
          nativeScroll.value = null;
          runOnJS(appliedScroll)(request.serial);
        }
      },
    },
    [nativeReady, scrollable, appliedScroll, props.active],
  );
  const updateRows = useCallback((offset: number) => {
    'worklet';
    scrollY.value = offset;
    const next = Math.floor(offset / row / 4) * 4;
    if (next !== lastRowBucket.value) { lastRowBucket.value = next; runOnJS(setRowBase)(next); }
    if (phoneLayout && !fixedPreview) {
      const nextFold = phonePreviewFolded(folded.value, offset);
      if (nextFold !== folded.value) {
        folded.value = nextFold;
        runOnJS(publishFold)(nextFold);
      }
    }
  }, [scrollY, row, lastRowBucket, phoneLayout, fixedPreview, folded, publishFold]);
  const onRows = useAnimatedScrollHandler({
    onBeginDrag: () => { scrollFromRail.value = false; },
    onScroll: event => {
      if (phoneLayout && scrollFromRail.value) return;
      const offset = event.contentOffset.y;
      updateRows(offset);
      if (phoneLayout) scrollNative(phoneRail, 0, offset, false);
    },
  }, [phoneLayout, updateRows]);
  const onRail = useAnimatedScrollHandler({
    onBeginDrag: () => { scrollFromRail.value = true; },
    onScroll: event => {
      if (!scrollFromRail.value) return;
      const offset = event.contentOffset.y;
      updateRows(offset);
      scrollNative(list, 0, offset, false);
    },
  }, [updateRows]);

  const scrollTo = useCallback(
    (minute: number, animated: boolean) => {
      const x = Math.max(0, Math.min(width - (body.width - rail), minute * scale));
      position.current.x = x;
      if (Platform.isTV) targetX.value = animated && !still ? withSpring(x, { damping: 30, stiffness: 240, overshootClamping: true }) : x;
      else {
        const request = { x, animated: animated && !still, serial: ++scrollSerial.current, previousLeft: scrollX.value / scale };
        requestedScroll.current = request;
        setScrollCommand(request);
      }
      if (!animated || still) {
        if (!scrollable) scrollX.value = x;
        setColumn(guideColumn(x, scale));
      }
    },
    [width, body.width, rail, scale, still, scrollX, scrollable],
  );

  // Use the measured viewport before publishing the initial TV row window.
  useLayoutEffect(() => {
    if (landed.current || !layout || body.width <= rail) return;
    landed.current = true;
    if (Platform.isTV) {
      position.current.y = openingGuideTop(focusRow, row, rows.length, layout.height - rulerHeight);
      rowFocus.setOffset(position.current.y);
    }
    if (!originShift) {
      scrollTo(openingMinute, false);
      // Placed at this scale already: the next effect must not convert it from the estimated one.
      lastScale.current = scale;
    } else unplaced.current = true;
  }, [layout, body.width, rail, scale, openingMinute, originShift, scrollTo, focusRow, row, rulerHeight, rows.length, rowFocus]);

  useLayoutEffect(() => {
    const added = originShift;
    const oldScale = lastScale.current;
    lastScale.current = scale;
    previousStarts.current = model.dayStarts ?? {};
    previousOrigin.current = model.startsAt;
    if (!added && oldScale === scale) return;
    // Read the requested place, not the painted one: a scroll still waiting for its layout must not be lost.
    const next = unplaced.current ? openingMinute : rebasedGuideLeft(currentX() / oldScale, added, visibleMinutes, model.minutes);
    unplaced.current = false;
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
    }
    scrollTo(next, false);
  }, [model.dayStarts, model.minutes, model.startsAt, originShift, scale, scrollTo, scrollX, visibleMinutes, openingMinute]);

  const enterGrid = (channelId?: string) => {
    clearDirection();
    if (!props.active || !layout || !body.width || Platform.isTV && !canvasWidth ||
        scrollable && (!positioned || !scrollLayoutReady) || waitingTime.current) {
      deferredEnter.current = true;
      if (channelId) deferredChannel.current = channelId;
      return;
    }
    const desired = channelId || deferredChannel.current || selected.channel;
    deferredChannel.current = undefined;
    const index = Math.max(0, guideRowIndex(rows, desired));
    const channel = rows[index];
    if (!channel) return;
    const left = currentX() / scale;
    const picked = channel.programmes.find(p => p.id === selected.programme);
    const forced = toolbarMinute.current !== null;
    const retained = !forced && picked && picked.at + picked.span > left && picked.at < left + visibleMinutes ? picked : null;
    const now = props.liveView().guide?.nowMinute ?? model.nowMinute;
    const live = followOpening.current && now >= 0 && Math.abs(currentX() - position.current.x) <= 1;
    const middle = left + visibleMinutes / 3;
    const minute = toolbarMinute.current ?? (live ? now : retained
      ? programmeMinute(retained, focusMinute.current >= 0 ? focusMinute.current : middle) : middle);
    toolbarMinute.current = null;
    focusMinute.current = minute;
    if (live) revealAiring(index, minute, true, !forced);
    else reveal(index, retained ?? programmeOverlapping(channel, minute) ?? null, channel, true, !forced);
  };
  const applyTimeTarget = (rewindChannel?: string) => {
    if (!waitingTime.current) return true;
    const request = waitingTime.current;
    rewindChannel ??= request.channel;
    const current = props.liveView();
    const live = request.kind === 'now' && request.offset === 0;
    if (live && (model.day !== current.day || model.startsAt !== current.guide?.startsAt ||
        model.minutes < (current.guide?.minutes ?? 0))) {
      // Wait for the new timeline geometry to be committed before placing the live viewport.
      return false;
    }
    const minute = current.guide?.startsAt === model.startsAt ? current.guide?.nowMinute ?? model.nowMinute : model.nowMinute;
    const target = resolveTimeTarget(request, model.dayStarts ?? {}, minute, visibleMinutes, model.minutes);
    if (!target) return false;
    waitingTime.current = null;
    toolbarMinute.current = target.minute;
    followOpening.current = live;
    scrollTo(live ? liveLeft(target.minute) : target.left, !live);
    if (live) {
      const index = Math.max(0, guideRowIndex(rows, rewindChannel ?? selected.channel));
      if (!rewindChannel) revealAiring(index, target.minute, navigation?.inGrid() ?? false, false);
      else {
        focusMinute.current = target.minute;
        const channel = rows[index];
        if (channel) reveal(index, programmeOverlapping(channel, target.minute) ?? null, channel, false, false);
      }
    }
    if (deferredEnter.current) { deferredEnter.current = false; enterGrid(); }
    return true;
  };
  useEffect(() => { applyTimeTarget(); }, [model.day, model.dayStarts, model.nowMinute, model.loadedRanges]);
  useImperativeHandle(props.handle, () => ({
    followAiring(channel, programme) {
      const minute = programmeMinute(programme, model.nowMinute);
      focusMinute.current = minute;
      cursor.current = { channel: channel.id, programme: programme.id, minute };
      if (nativeReady) rowFocus.set({ ...cursor.current, programme: programme.id, label: guideAccessibilityLabel(channel, programme) });
      else if (navigation?.inGrid()) navigation.request(cellId(programme.id, channel.id));
    },
    leaveGrid() { clearDirection(); pending.current = null; deferredEnter.current = false; deferredChannel.current = undefined; initialFocus.current = true; },
    selectChannel(channelId) {
      clearDirection();
      const index = guideRowIndex(rows, channelId);
      const channel = rows[index];
      if (!channel) return false;
      const minute = focusMinute.current >= 0 ? focusMinute.current : currentX() / scale + visibleMinutes / 3;
      reveal(index, programmeOverlapping(channel, minute) ?? null, channel, false);
      return true;
    },
    land(channelId, minute, programmeId) {
      const index = guideRowIndex(rows, channelId);
      const channel = rows[index];
      if (!channel) return false;
      clearDirection();
      initialFocus.current = true;
      followOpening.current = false;
      focusMinute.current = minute;
      const programme = channel.programmes.find(candidate => candidate.id === programmeId) ?? programmeOverlapping(channel, minute);
      reveal(index, programme ?? null, channel, true, true, true);
      return true;
    },
    focusGrid: enterGrid,
    restoreAfterPlayback(place) {
      if (!props.active || !landed.current || nativeReady && !canvasWidth ||
          scrollable && (!positioned || !scrollLayoutReady)) return false;
      const target = playbackGuideSelection(rows, place, place.flicked && model.nowMinute >= 0 ? model.nowMinute
        : focusMinute.current >= 0 ? focusMinute.current : landing.minute);
      if (!target) return true;
      clearDirection();
      if (scrollable) scrollTo(currentX() / scale, false);
      focusMinute.current = target.minute;
      reveal(target.index, target.programme, target.channel, true, false);
      return !pending.current && (!nativeReady || navigation?.inGrid() === true);
    },
    moveFromSelection(key) {
      if (!props.active || !positioned || pending.current) return;
      const channel = guideRowById(rows, selected.channel);
      if (!channel) return;
      const programme = channel.programmes.find(candidate => candidate.id === selected.programme) ?? null;
      onKey(channel, programme, key, () => {});
    },
    jumpDay(day) {
      clearDirection();
      pending.current = null; initialFocus.current = true;
      waitingTime.current = { kind: 'day', day, offset: 0 };
      return applyTimeTarget();
    },
    jumpNow(channel) {
      clearDirection();
      pending.current = null; initialFocus.current = true;
      waitingTime.current = { kind: 'now', offset: 0, channel };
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
      else {
        takeListScroll();
        list.current?.scrollToOffset({ offset: 0, animated: !still });
      }
      // Entering again lands at now on the first channel; its details show meanwhile.
      waitingTime.current = { kind: 'now', offset: 0 };
      if (!applyTimeTarget(channel.id)) props.onSelect(channel, null);
    },
    shift(hours) {
      clearDirection();
      pending.current = null; deferredEnter.current = false; initialFocus.current = true;
      if (waitingTime.current) { waitingTime.current.offset += hours * 60; applyTimeTarget(); return; }
      followOpening.current = false;
      const target = Math.floor(currentX() / scale / 30) * 30 + hours * 60;
      const left = Math.max(0, Math.min(model.minutes - visibleMinutes, target));
      toolbarMinute.current = left + visibleMinutes / 3;
      scrollTo(left, true);
      return guideDayAtMinute(model.dayStarts ?? {}, toolbarMinute.current);
    },
  }), [model, rows, selected, visibleMinutes, scale, scrollTo, scrollX, props.active, layout, body.width, canvasWidth, positioned, scrollLayoutReady, scrollable]);

  const leftMinute = guideColumnMinute(column, openingMinute, originShift);
  const previousLeft = scrollCommand && !scrollCommand.animated && scrollCommand.serial !== appliedScrollSerial
    ? scrollCommand.previousLeft : undefined;
  const window = useMemo(() => ({
    from: leftMinute - MARGIN, to: leftMinute + visibleMinutes + MARGIN, left: leftMinute,
    previous: previousLeft === undefined ? undefined
      : { from: previousLeft - MARGIN, to: previousLeft + visibleMinutes + MARGIN },
  }), [leftMinute, visibleMinutes, previousLeft]);
  /** Web keyboard: move focus through the grid, bringing the target into view first. */
  const onKey = (channel: GuideChannel, p: GuideProgramme | null, key: string, prevent: () => void, presentWhileMoving = false) => {
    if (p && key === 'Enter' && currentlyAiring(props.liveView().guide ?? model, channel.id, p.id)) {
      prevent();
      props.onPress(channel, p);
      return;
    }
    const previous = nativeReady ? cursor.current : null;
    const index = guideRowIndex(rows, previous?.channel ?? channel.id);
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
        previewQuiet.clear();
        held?.waitForPresentation();
        directionFrame.request(destination);
      } else {
        reveal(index, programme, target);
        if (pending.current) pending.current.after = after;
      }
    };
    // A fresh keyboard event starts at the mounted focus target. The pending
    // listing request is still shared, but its last destination may be stale.
    if (!nativeReady) pending.current = null;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      followOpening.current = false;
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
    // Up from the first channel goes to the guide's toolbar. Past it, to the top bar, a TV could not come back:
    // Down from there returns to the grid, the place last focused in this page.
    if (index === 0 && step < 0) { clearDirection(); navigation?.toolbar(); return; }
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
    const opening = !initialFocus.current;
    const handedProgramme = opening && landing.channelId === targetChannel.id ? landing.programmeId : undefined;
    if (handedProgramme) programme = targetChannel.programmes.find(p => p.id === handedProgramme) ?? null;
    else if (nativeReady) programme = guideFocusSelection(targetChannel, minute, programme?.id).programme;
    if (cursor.current?.channel === targetChannel.id && cursor.current.minute === minute) {
      cursor.current.programme = programme?.id;
    }
    pending.current = null;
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
    const visibleHeight = body.height - rulerHeight;
    const offset = bandOffset(index * row, row, currentY(), visibleHeight, rows.length * row);
    if (offset !== currentY()) {
      position.current.y = offset;
      if (!nativeReady) {
        setRowBase(Math.floor(offset / row / 4) * 4);
        scrollY.value = offset;
        takeListScroll();
        list.current?.scrollToOffset({ offset, animated: !still });
      }
    }
    if (opening && alignTime) {
      const left = currentX() / scale;
      const next = openingLeft(left, minute, visibleMinutes, model.minutes);
      if (landing.explicit && next !== left) scrollTo(next, false);
    }
    if (!opening && alignTime) {
      const anchor = programme ? programmeMinute(programme, focusMinute.current) : Math.max(0, minute);
      const next = bandOffset(anchor * scale, 1, currentX(), body.width - rail, width);
      if (next !== currentX()) scrollTo(next / scale, !immediate && (nativeReady || !takeFocus || !!focused));
    }
    if (nativeReady) {
      const deferDetails = !handedProgramme && (immediate || held?.snapshot());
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
      else if (!handedProgramme) props.onSelect(targetChannel, programme);
    } else if (!handedProgramme) props.onSelect(targetChannel, programme);
    if (takeFocus && nativeReady) navigation?.request('guide-grid-focus');
  };

  const revealAiring = (preferred: number, minute: number, takeFocus: boolean, alignTime: boolean) => {
    const known = !initialFocus.current && landing.known && rows[preferred]?.id === landing.channelId;
    const index = known ? preferred : airingGuideRow(rows, preferred, minute);
    const channel = rows[index];
    if (!channel) return;
    focusMinute.current = minute;
    reveal(index, programmeOverlapping(channel, minute) ?? null, channel, takeFocus, alignTime);
  };

  presentDirection.current = target => {
    const index = guideRowIndex(rows, target.channel);
    const channel = rows[index];
    if (!channel || !props.active) return;
    focusMinute.current = target.minute;
    const programme = channel.programmes.find(programme => programme.id === target.programme) ?? null;
    reveal(index, programme, channel, true, true, true);
    if (pending.current) pending.current.after = target.after;
  };

  useEffect(() => {
    // The grid can paint behind the launch cover, but must claim opening focus after it leaves.
    if (!interactive || !props.active || !landed.current || Platform.isTV && !canvasWidth ||
        scrollable && (!positioned || !scrollLayoutReady)) return;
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
        if (!initialFocus.current && followOpening.current && !programme && model.nowMinute >= 0)
          revealAiring(index, model.nowMinute, takeFocus !== false, alignTime !== false);
        else reveal(index, programme, channel, takeFocus !== false, alignTime !== false, immediate);
      }
      return;
    }
    if (initialFocus.current) {
      if (!navigation?.inGrid()) return;
      const chosen = nativeReady ? rowFocus.current() : selected;
      const index = guideRowIndex(rows, chosen.channel);
      const channel = rows[index];
      if (chosen.programme && channel?.listingsUnavailable && !channel.programmes.some(p => p.id === chosen.programme)) {
        reveal(index, programmeOverlapping(channel, focusMinute.current) ?? null, channel, true, false);
        return;
      }
      if (!chosen.programme && channel?.listingsLoaded) {
        const programme = programmeOverlapping(channel, focusMinute.current);
        if (programme) reveal(index, programme, channel, true, false);
      }
      return;
    }
    const index = Math.max(0, guideRowIndex(rows, landing.channelId));
    const channel = rows[index];
    if (!channel || !channel.listingsLoaded && !channel.listingsUnavailable) {
      pending.current = { index, minute: landing.minute };
      const range = rowWindow(index, rows.length, Math.ceil(body.height / row));
      props.onVisible(rows.slice(range.start, range.end).map(c => c.id));
      return;
    }
    if (!landing.explicit && model.nowMinute >= 0) revealAiring(index, landing.minute, true, true);
    else {
      focusMinute.current = landing.minute;
      reveal(index, programmeOverlapping(channel, landing.minute) ?? null, channel);
    }
  }, [model.loadedRanges, rows, landing.minute, landing.channelId, layout, body.width, canvasWidth, positioned, scrollLayoutReady, props.active, interactive]);

  const events = useRef({
    onKey, select: props.onSelect, press: props.onPress, watch: props.onWatch, rows, model,
    onRange: props.onRange, onVisible: props.onVisible,
  });
  events.current = {
    onKey, select: props.onSelect, press: props.onPress, watch: props.onWatch, rows, model,
    onRange: props.onRange, onVisible: props.onVisible,
  };
  const drainDirectionKeys = useCallback(() => {
    const { rows, onKey, model, onRange } = events.current;
    for (let key = directionInput.peek(); key !== undefined; key = directionInput.peek()) {
      const selected = cursor.current ?? rowFocus.current();
      const channel = guideRowById(rows, selected.channel);
      if (!channel) { directionInput.clear(); return; }
      const programme = guideFocusSelection(channel, selected.minute, selected.programme).programme;
      if (key === 'Select') {
        directionInput.take();
        if (programme) events.current.press(channel, programme);
        else events.current.watch(channel.id);
        return;
      }
      if ((key === 'ArrowLeft' || key === 'ArrowRight') && !channel.listingsUnavailable) {
        // Do not jump to a later loaded programme across an unknown part of the
        // timeline. Retry this move when coverage arrives if it is still the latest intent.
        const right = key === 'ArrowRight';
        const step = guideTimeStep(channel, programme, selected.minute, right ? 1 : -1, model.minutes);
        if (!channel.listingsLoaded) {
          if (directionInput.waitForListings()) return;
          continue;
        }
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
            if (directionInput.waitForListings()) return;
            continue;
          }
        }
      }
      heldRangeRequest.current = undefined;
      const repeat = directionInput.take();
      const previous = cursor.current;
      onKey(channel, programme, key, () => {}, true);
      if (cursor.current && cursor.current !== previous) directionInput.waitForCommit(repeat);
    }
  }, [directionInput, rowFocus]);
  useEffect(() => { if (props.active) drainDirectionKeys(); }, [props.active, model, rows, drainDirectionKeys]);
  const anchorKey = useCallback((key: string, prevent: () => void, sequence?: number, repeat = false) => {
    const measure = navigationTiming('guide direction received');
    controller?.guideInput();
    held?.input(repeat, sequence);
    prevent();
    if (held?.snapshot()) {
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
          Math.ceil((Math.max(0, body.height - rulerHeight) + y % row) / row), 0);
        onVisible(rows.slice(visible.start, visible.end).map(channel => channel.id));
        onRange(from, to, near);
      }
    }
    // Draw each explicit press as soon as the preceding destination commits.
    // Host quiet still restores the full guide after a hold.
    if (!repeat) held?.waitForPresentation();
    directionInput.input(key, repeat);
    drainDirectionKeys();
    measure?.();
  }, [body.height, controller, drainDirectionKeys, held, directionInput, row, rowFocus]);
  const schedulePreview = useCallback(() => {
    const selection = preview.current;
    const committed = committedSelection.current;
    const target = rowFocus.current();
    if (previewPaused.current) return;
    if (!selection) {
      if (!pending.current && directionInput.idle() && held?.snapshot()) held.presented(() => {});
      return;
    }
    if (!committed || target.minute !== committed.minute ||
        selection.channel.id !== committed.channel
        || (selection.programme?.id ?? '') !== committed.programme) return;
    if (held?.snapshot()) {
      if (!pending.current && directionInput.idle()) held.presented(() => publishPreviewRef.current());
      return;
    }
    previewQuiet.request(null);
  }, [held, directionInput, previewQuiet, rowFocus]);
  useEffect(() => held?.subscribeQuiet(() => {
    directionInput.quiet();
    if (pending.current && directionInput.waitingRepeat()) {
      // A repeat awaiting row listings has yet to change the visible focus.
      pending.current = null;
      cursor.current = null;
      focusMinute.current = rowFocus.current().minute;
      previewPaused.current = false;
      directionInput.committed();
    }
    directionFrame.flush();
    drainDirectionKeys();
    schedulePreview();
  }), [drainDirectionKeys, held, directionFrame, directionInput, rowFocus, schedulePreview]);
  const anchorQuiet = useCallback((sequence: number) => {
    held?.quiet(sequence);
  }, [held]);
  const onPreviewFocus = props.onPreviewFocus;
  const anchorCommitted = useCallback((selection: GuideSelection) => {
    const measure = navigationTiming('guide anchor layout effect', true);
    committedSelection.current = selection;
    if (selection.channel) onPreviewFocus(selection.channel);
    const destination = cursor.current;
    if (!destination || destination.channel === selection.channel && destination.minute === selection.minute) {
      directionInput.committed();
      drainDirectionKeys();
    }
    schedulePreview();
    measure?.();
  }, [drainDirectionKeys, directionInput, onPreviewFocus, schedulePreview]);
  const anchorPress = useCallback(() => {
    directionInput.input('Select', false);
    drainDirectionKeys();
  }, [directionInput, drainDirectionKeys]);
  const keyHandler = useCallback((channel: GuideChannel, programme: GuideProgramme | null, key: string, prevent: () => void) => {
    if (key.startsWith('Arrow') || key === 'PageUp' || key === 'PageDown') {
      controller?.guideInput(Platform.OS !== 'web');
    }
    events.current.onKey(channel, programme, key, prevent);
  }, [controller]);
  useEffect(() => {
    if (Platform.OS !== 'web' || !props.active || !controller) return;
    const release = () => controller.setGuideMotion(false);
    const keyUp = (event: KeyboardEvent) => {
      if (event.key.startsWith('Arrow') || event.key === 'PageUp' || event.key === 'PageDown') release();
    };
    globalThis.addEventListener('keyup', keyUp);
    globalThis.addEventListener('blur', release);
    return () => {
      globalThis.removeEventListener('keyup', keyUp);
      globalThis.removeEventListener('blur', release);
      release();
    };
  }, [controller, props.active]);
  const oldLineup = useRef<{ rows: typeof rows; channel: string; owned: boolean } | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = oldLineup.current;
    const channel = nativeReady ? rowFocus.current().channel : selected.channel;
    oldLineup.current = { rows, channel, owned: navigation?.inGrid() === true };
    if (!props.active || !previous || rows === previous.rows ||
        guideRowsBasis(rows)?.base === guideRowsBasis(previous.rows)?.base && guideRowsBasis(rows)) return;
    const oldRow = guideRowIndex(previous.rows, previous.channel);
    const y = currentY();
    const first = Math.floor(y / row);
    const visible = oldRow >= first && oldRow * row < y + body.height - rulerHeight;
    const anchor = visible ? oldRow : first;
    const index = guideRowsBasis(rows)?.index ?? new Map(rows.map((item, at) => [item.id, at]));
    const indexOf = (id: string) => index.get(id);
    const next = restoredGuideRow(previous.rows, anchor, rows.length, indexOf);
    const offset = Math.max(0, Math.min(y + (next - anchor) * row, rows.length * row - (body.height - rulerHeight)));
    if (offset !== y) {
      position.current.y = offset;
      if (nativeReady) rowFocus.setOffset(offset);
      else {
        setRowBase(Math.floor(offset / row / 4) * 4);
        scrollY.value = offset;
        takeListScroll();
        list.current?.scrollToOffset({ offset, animated: false });
      }
    }
    if (oldRow < 0 || indexOf(previous.channel) !== undefined || !rows.length) return;
    const replacement = rows[restoredGuideRow(previous.rows, oldRow, rows.length, indexOf)]!;
    const minute = Math.max(0, focusMinute.current);
    const programme = programmeOverlapping(replacement, minute) ?? null;
    const gap = !programme && replacement.listed ? programmeGap(replacement, minute, model.minutes) : undefined;
    if (nativeReady) rowFocus.set({ channel: replacement.id, programme: programme?.id ?? '', minute }, offset);
    else if (previous.owned || navigation?.inGrid()) {
      const id = programme ? cellId(programme.id, replacement.id)
        : gap ? gapId(replacement.id, gap.at) : `guide-empty-${replacement.id}`;
      if (!navigation?.request(id) && programme) setFocusTarget({ channel: replacement.id, programme: programme.id });
    }
    props.onSelect(replacement, programme);
  }, [rows, selected.channel, props.active, nativeReady, row, body.height]);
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
    // A retained route reports zero size while the player covers it. Keep its
    // mounted scrollers and their offsets until the next visible layout.
    if (w > 0 && h > 0 && (w !== layout?.width || h !== layout?.height)) setLayout({ width: w, height: h });
  };

  useLayoutEffect(() => {
    if (Platform.isTV) scrollY.value = tvOffset;
  }, [scrollY, tvOffset]);
  const followRows = useAnimatedStyle(() => ({ transform: [{ translateY: -scrollY.value }] }));
  const { start: firstRow, end: lastRow } = rowWindow(rowBase, rows.length, Math.ceil(body.height / row));
  const listHeight = Math.max(0, body.height - rulerHeight);
  const previousRows = useRef({ row, landscape: props.landscapeRows });
  useLayoutEffect(() => {
    const previous = previousRows.current;
    previousRows.current = { row, landscape: props.landscapeRows };
    if (!(previous.landscape || props.landscapeRows) || previous.row === row) return;
    const offset = Math.min(scrollY.value / previous.row * row, Math.max(0, rows.length * row - listHeight));
    scrollY.value = offset;
    const bucket = Math.floor(offset / row / 4) * 4;
    lastRowBucket.value = bucket;
    setRowBase(bucket);
    scrollFromRail.value = false;
    list.current?.scrollToOffset({ offset, animated: false });
    phoneRail.current?.scrollTo({ y: offset, animated: false });
  }, [row, props.landscapeRows, rows.length, listHeight, scrollY, lastRowBucket, scrollFromRail]);
  const previewReserve = phone?.previewReserve;
  const rowContentHeight = rows.length * row;
  const footerStyle = useAnimatedStyle(() => {
    const reserve = previewReserve?.value ?? 0;
    // Hold the scroll extent as the viewport grows. Leave room to read the last row above the arrow.
    const clearance = rowContentHeight > listHeight - reserve ? PHONE_TOP_CLEARANCE + bottomInset : 0;
    return { height: reserve + clearance };
  }, [previewReserve, rowContentHeight, listHeight, bottomInset]);
  const commandRow = scrollCommand ? Math.min(rows.length - 1, Math.max(0, Math.floor(currentY() / row))) : -1;
  useEffect(() => {
    if (props.active && layout && body.width > rail && !simplifyRows && !pending.current && waitingTime.current?.kind !== 'now')
      props.onRange(window.from - 120, window.to + 120);
  }, [props.active, layout, body.width, rail, simplifyRows, window.from, window.to, props.onRange]);
  useEffect(() => {
    if (!props.active || !layout || body.height <= rulerHeight || simplifyRows || pending.current) return;
    props.onViewport(rows, rowBase, Math.ceil(body.height / row));
  }, [props.active, layout, simplifyRows, rows, rowBase, body.height, row, props.onViewport]);

  // Position and resident rows change in the same Fabric transaction. Scrolling a
  // separate native list first exposed a blank viewport until its new rows mounted.
  const paint = rowWindow(Math.floor(tvOffset / row), rows.length, layout ? Math.ceil((listHeight + tvOffset % row) / row) : 0, 0);
  const painted = rows.slice(paint.start, paint.end);
  const nativeRows = Platform.isTV ? rowSlots.ordered(painted, channel => channel.id) : [];
  const railRows = Platform.isTV ? nativeRows.map(({ key, index, item }) => ({ key, index: paint.start + index, channel: item }))
    : rows.slice(firstRow, lastRow).map((channel, index) => ({ key: channel.id, index: firstRow + index, channel }));
  const tailPending = guideTailPending(model, window.left, window.left + visibleMinutes);
  const renderRow = (item: GuideChannel, index: number) => <TimelineRow
    look={look} lightweight={simplifyRows} channel={tailPending && item.listingsLoaded ? { ...item, listingsLoaded: false } : item} scale={scale} row={row} small={small} width={width}
    landscapeScale={landscapeScale} window={window} visibleWidth={body.width - rail} visibleHeight={listHeight} rowTop={index * row} scrollY={scrollY} nowMinute={model.nowMinute}
    focus={nativeReady ? rowFocus : undefined}
    selectedChannel={!nativeReady && item.id === selected.channel}
    selectedMinute={!nativeReady && item.id === selected.channel ? focusMinute.current : -1}
    selectedProgramme={!nativeReady && item.id === selected.channel ? selected.programme : ''}
    focusTarget={item.id === focusTarget?.channel ? focusTarget.programme : undefined}
    activation={props.activation} scrollX={scrollX} onFocus={focusHandler} onPress={props.onPress} onKey={keyHandler} onWatch={props.onWatch}
  />;
  const railCells = railRows.map(({ key, index, channel: c }) => (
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
        identity={channelIdentity}
        touch={props.touchGuide}
        landscapeRows={props.landscapeRows}
        look={look}
        channel={c}
        lightweight={simplifyRows}
        small={compactRail}
        phone={phoneLayout}
        width={rail}
        row={row}
        focus={nativeReady ? rowFocus : undefined}
        selected={!nativeReady && c.id === selected.channel}
        activation={props.activation} onWatch={props.onWatch}
      />
    </View>
  ));
  return (
    <View
      style={{ flex: 1, minHeight: 0 }}
      ref={nameRoot}
      onLayout={onBody}
      accessibilityLabel={msg('ui.programmeGuideUseArrowKeysToMoveAndEnterToWatch')}
      accessibilityActions={props.touchGuide ? [
        { name: 'earlier', label: msg('ui.earlierProgrammes') },
        { name: 'later', label: msg('ui.laterProgrammes') },
      ] : undefined}
      onAccessibilityAction={props.touchGuide ? ({ nativeEvent }) => {
        if (nativeEvent.actionName === 'earlier') props.onTimeShift?.(-2);
        if (nativeEvent.actionName === 'later') props.onTimeShift?.(2);
      } : undefined}
    >
      <Ruler height={rulerHeight} viewportWidth={Math.max(0, body.width - rail)} look={look} model={model} scale={scale} rail={rail} small={small} viewportDay={viewportDay} scrollX={scrollX} window={window} times={phone?.times} onNow={props.touchGuide ? props.onNow : undefined} separateLabels={props.touchGuide} channelCount={props.cornerCount ? rows.length : undefined} />
      {body.width > 0 ? (
        <View style={{ flex: 1, flexDirection: 'row', minHeight: 0 }}>
          {phone ? (
            <View {...phone.railGesture} style={{ width: rail, height: listHeight, overflow: 'hidden', backgroundColor: look.rail, zIndex: 3 }}>
              <Animated.ScrollView ref={phoneRail} onScroll={onRail} onTouchStart={takeRailScroll} {...{ onWheel: takeRailScroll }}
                onLayout={() => {
                  if (railPositioned.current) return;
                  railPositioned.current = true;
                  if (currentY() > 0) phoneRail.current?.scrollTo({ y: currentY(), animated: false });
                }}
                scrollEventThrottle={16} scrollsToTop={false} bounces={false} overScrollMode="never"
                showsVerticalScrollIndicator={false} style={{ touchAction: 'pan-y pinch-zoom' } as ViewStyle}>
                <View style={{ height: rowContentHeight }}>{railCells}</View>
                <Animated.View style={footerStyle} />
              </Animated.ScrollView>
            </View>
          ) : (
            <View style={{ width: rail, height: listHeight, overflow: 'hidden', backgroundColor: look.rail, zIndex: 3 }}>
              <Animated.View style={[{ height: rowContentHeight }, Platform.isTV ? undefined : followRows]}>
                {railCells}
              </Animated.View>
            </View>
          )}
          <Animated.ScrollView
            ref={timeline}
            horizontal
            contentOffset={scrollable ? undefined : openingOffset.current}
            scrollsChildToFocus={followsChildFocus ? false : undefined}
            onLayout={scrollable ? e => setTimelineWidth(e.nativeEvent.layout.width) : undefined}
            scrollEnabled={!Platform.isTV}
            // iOS scrolls to the top on a status-bar tap only when one scroller on screen asks to:
            // the channel list, not the sideways timeline.
            scrollsToTop={false}
            onScroll={onTimeline}
            onScrollBeginDrag={() => { followOpening.current = false; requestedScroll.current = null; }}
            onContentSizeChange={setCanvasWidth}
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
                testID="guide-rows"
                ref={list}
                data={rows}
                scrollEnabled={!Platform.isTV}
                keyExtractor={c => c.id}
                onScroll={onRows}
                {...(phone ? {
                  onTouchStart: takeListScroll, onWheel: takeListScroll, bounces: false, overScrollMode: 'never' as const,
                  onScrollToTop: () => {
                    takeListScroll();
                    phoneRail.current?.scrollTo({ y: 0, animated: false });
                    scrollY.value = 0;
                    lastRowBucket.value = 0;
                    setRowBase(0);
                    folded.value = false;
                    publishFold(false);
                  },
                  ListFooterComponent: <Animated.View style={footerStyle} />,
                } : {})}
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                scrollsChildToFocus={followsChildFocus ? false : undefined}
                removeClippedSubviews={false}
                style={{ width, height: listHeight }}
                getItemLayout={(_, index) => ({ length: row, offset: row * index, index })}
                initialScrollIndex={focusRow > 1 ? focusRow - 1 : undefined}
                initialNumToRender={Math.ceil(listHeight / row) + 2}
                windowSize={3}
                maxToRenderPerBatch={8}
                updateCellsBatchingPeriod={16}
                extraData={`${column}|${selected.channel}|${selected.programme}|${model.nowMinute}|${scale}|${row}|${focusTarget?.channel}|${focusTarget?.programme}`}
                renderItem={({ item, index }) => (
                  <>
                    {renderRow(item, index)}
                    {scrollCommand && !scrollCommand.animated && index === commandRow &&
                      <View key={scrollCommand.serial} collapsable={false} pointerEvents="none"
                        style={{ position: 'absolute', width: 1, height: 1 }}
                        onLayout={() => {
                          if (requestedScroll.current?.serial === scrollCommand.serial) setPaintedScrollSerial(scrollCommand.serial);
                        }} />}
                  </>
                )}
              />
              )}
              <NowLine look={look} model={model} scale={scale} />
            </View>
          </Animated.ScrollView>
        </View>
      ) : null}
      {!props.topInToolbar && !Platform.isTV && body.width > 0 && (phone && !fixedPreview ? showPhoneTop : deepInGuide(rowBase * row, listHeight))
        ? <BackToTop look={look} phone={phoneLayout} onPress={() => {
          navigation?.rewind();
          // The button leaves with the depth: keyboard focus goes on to the first channel at now.
          const first = rows[0]?.id;
          if (Platform.OS === 'web' && first) requestAnimationFrame(() => enterGrid(first));
        }} /> : null}
      {/* The native anchor lives outside the scrollers: tvOS must not auto-scroll a recycled
          cell into view. Logical programme focus and its ring move only after data is ready. */}
      {Platform.isTV && body.width > 0 ? <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight
        style={{ position: 'absolute', left: rail, top: rulerHeight, width: 2, height: 2 }}>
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
  const channel = guideRowById(rows, selected.channel);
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

/** Half-hour and hour lines under every row, drawn once for the whole panel. */
const TimeLines = memo(function TimeLines({ look, model, scale, window }: { look: GuideLook; model: GuideModel; scale: number; window: GuidePaintWindow }) {
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: model.minutes * scale }}
    >
      {model.ticks.filter(tick => guidePaints(window, tick.minute, tick.minute + 30)).map(tick => (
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
  const minute = useGuideMinute(model);
  const counts = guideRender('marker');
  if (minute < 0) return null;
  return <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: minute * scale }}>
    <View style={{ position: 'absolute', right: -0.5, top: 0, bottom: 0, width: 1, backgroundColor: look.now, boxShadow: `0px 0px 14px ${look.nowGlow}` }} />
    {counts ? <Text style={{ position: 'absolute', right: 8, top: 4, color: '#ffff00', backgroundColor: '#000000', fontSize: 14 }}>{counts}</Text> : null}
  </View>;
}, (a, b) => a.look === b.look && a.scale === b.scale && Math.floor(a.model.nowMinute) === Math.floor(b.model.nowMinute));
