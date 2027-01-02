import { guideScaleMinutes } from './geometry';
import { guideChannelIdentity, guideChannelRail, guideRulerLabelStride, guideRulerShowsLabel, guideRulerTickText, type GuideChannelIdentity } from './channel-layout';
import { COMPACT_PHONE_GUIDE_ROW, COMPACT_PHONE_GUIDE_RULER, LANDSCAPE_GUIDE_COPY, landscapeGuideCopy, landscapeGuideRow, TOUCH_GUIDE_RULER } from './phone-layout';
import type { GuideCalendarDay } from './viewport-day';
import { guideTailPending } from './timeline';
import { guideCalendarDays, guideClockChannel, guideClockEpoch, guideClockProgramme, guideClockRows, guideRowById, guideRowIndex, guideRowsBasis, restoredGuideRow, guideModelTrace, localeContext, msg } from '@vela/core';
import type { SharedValue } from 'react-native-reanimated';
import { useGuideClockEpoch, useGuideMinute } from './clock';
import { androidGuideRowCache, androidTVGuideDrawingWindow, androidTouchDrawingWindow, appleGuidePaintRows, appleTabletGuideDrawingWindow, appleTabletGuideRead, compatibleNativeGuideListings, mergeNativeTvGuideRow, nativeCursorMoved, nativeGuideChannels, nativeGuideCommandChannel, nativeGuideIndex, nativeGuideLineup, nativeGuidePayloadRows, nativeGuidePlaybackTarget, nativeGuideWindowStart, guideRowInView, newGuidePlaceId, nativeTouchChannelCount, nativeTouchDrawingWindow, nativeTouchTimeRead, nativeTvConfirmedRow, nativeTvRunwayAt, tvGuideDrawingWindow, nativeGuideMoving, settledTouchRowRunway } from './native-data';
import { useCallback, useContext, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type Ref } from 'react';
import { View, findNodeHandle, useWindowDimensions, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { GuideNativeFocus, useGuideNavigation } from './focus';
import type { GridProps } from './grid';
import { rowDrawing, type RowDrawing } from './drawing';
import { liveGuideLeft, railWidth, rowHeight, programmeBox, programmeOverlapping, RULER, type GuideDrive } from './geometry';
import { guideDayAtMinute, programmeMinute, rowWindow, resolveTimeTarget, type TimeTarget } from './navigation';
import { startGuideFrames } from './diagnostics';
import { useRecordingMarks } from './recording';
import { useGuideReminderMarks } from './reminder-button';
import { useOptionalHost } from '../../host';
import { useGuideCovered, useLiveContext } from './live';
import { useBackHolding } from '../../menu-key';
import type { GuideLook } from './look';
import type { GuideChannelFailures } from './channel-failure';
import { guideChannelStar, type GuideChannelStar } from './channel-star';
import { nativeTouchData, type TouchGuideStyle } from './native-touch-data';
import { LaunchInteractive } from '../../launch-signal';
import { latestFocusFrame } from '../../focus-frame';
import { guideHandOffLandingReport } from './focus-selection';

export type NativeGuideSurface = ComponentType<NativeGuideProps> & {
  touch?: boolean;
  /** The host reports when a touch viewport settles, so adjacent rows can be filled then. */
  settledTouchRowRunway?: boolean;
  nativeFold?: boolean;
  nativeGroups?: boolean;
  GroupStrip?: ComponentType<NativeGuideGroupStripProps>;
  /** The view keeps its own ruler, focus and listings of the channels it has left, on the whole timeline. */
  selfDrawn?: boolean;
  /** Logos arrive with the bounded paint rows instead of the lineup. */
  windowLogos?: boolean;
  /** Keep extra prepared programme time on both sides of a TV viewport. */
  timePaintGutter?: number;
  /** The canvas host uses the desktop grid's dimensions and DOM focus. */
  web?: boolean;
  /** Accepts stable programme geometry and applies the frame clock on the native canvas. */
  rowDeltas?: boolean;
  directRowDelivery?: boolean;
  /** Budget background listing projection on this host's JS thread. */
  rowBudgetMs?: number;
  /** A native worker formats raw listings and prepares their cell labels. */
  compactListings?: true;
  /** Free covered guide views for the full-screen decoder when retention is unavailable. */
  releaseDuringPlayback?: boolean;
  /** Keep the guide mounted while the route is covered; the host releases its drawing resources. */
  retainWhileCovered?: boolean;
  /** Resume the controller after the retained surface acknowledges its first frame. */
  acknowledgesReveal?: boolean;
};

export interface NativeGuideGroupStripProps {
  choices: readonly { id: string; label: string }[];
  label: string;
  selected: string;
  side: number;
  small: boolean;
  look: GuideLook;
  onPick(id: string): void;
}

export interface NativeGuideGroups {
  serial: number;
  selected: string;
  title: string;
  close: string;
  choices: readonly { id: string; label: string }[];
}

export interface NativeGuideProps {
  channels: ReturnType<typeof nativeGuideLineup>;
  topInToolbar?: boolean;
  holdBack?: boolean;
  /** A long Back belongs to the guide from every control of its page, not only from its own cells. */
  holdBackOutside?: boolean;
  panelOpen?: boolean;
  /** Stream metadata from a shared lineup instead of keeping a second array of channel objects. */
  railRows?: Readonly<GridProps['rows']>;
  data: { touch?: TouchGuideStyle; web?: { look: GuideLook; still: boolean; small: boolean; identity?: GuideChannelIdentity; touch?: boolean; ruler: number; landscapeRows?: boolean };
    days?: readonly GuideCalendarDay[]; nameMotion?: boolean; logoStar: GuideChannelStar; favouriteLabel: string; channelFailures?: GuideChannelFailures;
    ticks: { minute: number; label: string; hour: boolean }[]; dayLabel: string; naturalCorner?: boolean; nowLabel: string; chrome: { background: string; surface: string; rail: string; railOn: string; separator: string; logo: string; ink: string; secondary: string; accent: string; now: string }; emptyLabel: string; rows: (ReturnType<typeof nativeGuideChannels>[number] & { coverage?: GridProps['model']['loadedRanges'] })[];
    drawings: RowDrawing[];
    androidClock?: { locale: string; minutesLeft: string; watchChannel: string };
    clockAt?: number;
    android?: { ruler: number; small: boolean; radius: number; logoRadius: number; font: string; mediumFont: string; boldFont: string; watch: string;
      colours: { ruler: string; cell: string; selected: string; track: string; hourLine: string; halfLine: string; nowLine: string; nowPill: string; nowInk: string; edge: string; edgeStrong: string } };
    minutes: number; scale: number; row: number; rail: number; now: number; startsAt: number;
    loadedRanges?: GridProps['model']['loadedRanges']; travelStartAt?: number; travelEndAt?: number };
  subscribeData?: (deliver: (data: NativeGuideProps['data']) => void | Promise<void>) => () => void;
  /** Coverage can toggle the retained layer before the React preview commits. */
  subscribeVisibility?: (show: (visible: boolean) => void) => () => void;
  onRevealed?(): void;
  /** Ask a revealed surface to restore focus on its retained cursor. */
  restoreFocusRef?: Ref<() => boolean>;
  foldProgress?: SharedValue<number>;
  groups?: NativeGuideGroups;
  selection?: { channel: string; programme: string; times: string };
  command: { serial: number; channel: string; minute: number; focus: boolean; left?: number; startsAt?: number; retainPosition?: boolean;
    openOnAiring?: boolean; restoreSelection?: boolean; topRow?: number; awaitChannel?: boolean;
    /** Names this guide across the native views a covered page goes through, for the hosts that rebuild them. */
    place?: string };
  active: boolean;
  diagnostics: boolean;
  onWindow(event: { nativeEvent: { first: number; last: number; from: number; to: number; folded?: boolean; channel?: string; requestedMinute?: number | null; drive?: GuideDrive; visibleFirst?: number; visibleLast?: number; landingFirst?: number; landingLast?: number; minute?: number; startsAt?: number; pageTurn?: boolean; day?: number; moving?: boolean; nowList?: boolean } }): void;
  onProgramme(event: { nativeEvent: { channel: string; minute: number; press: boolean; id?: string; focused?: boolean; startsAt?: number; opening?: boolean; action?: 'watch' | 'channelTap' | 'top' | 'now' | 'earlier' | 'later' | 'details' | 'options' | 'groups' | 'filter'; filter?: string } }): void;
  /** Focus left the grid: for the toolbar, or (`navigation`) up from the first channel to the top bar. */
  onExit(event: { nativeEvent: { toolbar: boolean; navigation?: boolean; escape?: boolean; groups?: boolean; heldBack?: boolean } }): void;
  style?: StyleProp<ViewStyle>;
  onLayout?: ViewProps['onLayout'];
}

type GuideWindow = Parameters<NativeGuideProps['onWindow']>[0]['nativeEvent'];
const surfaceStyle = { flex: 1, minHeight: 0 };
const preparedTvLineups = new WeakMap<readonly import('@vela/core').GuideChannel[], ReturnType<typeof nativeGuideLineup>>();
const emptyNativeLineup: NativeGuideProps['channels'] = [];
const subscribeIdle = () => () => {};
const readIdle = () => null;

type NativeGridProps = GridProps & { Surface: NativeGuideSurface };
type TouchMetrics = { fontScale: number; insets?: { bottom: number; left: number; right: number } };

const listingsGenerations = new WeakMap<object, number>();
let listingsGeneration = 0;
function listingsVersion(rows: object) {
  const version = listingsGenerations.get(rows) ?? ++listingsGeneration;
  listingsGenerations.set(rows, version);
  return version;
}


/** A long Back from elsewhere on the page yields to a menu or panel that holds Back itself. */
function HeldBackSurface({ Surface, holdBackOutside, ...props }: NativeGuideProps & { Surface: NativeGuideSurface }) {
  const held = useBackHolding();
  return <Surface {...props} holdBackOutside={holdBackOutside && !held} />;
}

/** Native scrolling reports a bounded viewport; shared TS still owns data, tuning and selection. */
export function NativeGuideGrid(props: NativeGridProps) {
  return props.Surface.touch ? <NativeTouchGuideGrid {...props} /> : <NativeGuideGridContent {...props} />;
}

function NativeTouchGuideGrid(props: NativeGridProps) {
  const { fontScale } = useWindowDimensions();
  const insets = useOptionalHost()?.viewport.insets;
  return <NativeGuideGridContent {...props} touchMetrics={{ fontScale, insets }} />;
}

function NativeGuideGridContent(props: NativeGridProps & { touchMetrics?: TouchMetrics }) {
  const { model, rows, look, small, guideScale, normalTv, Surface, touchMetrics } = props;
  const covered = useGuideCovered();
  const active = props.active && !covered;
  const navigation = useGuideNavigation();
  const nativeClock = Surface.compactListings === true;
  const now = useGuideMinute(model, !nativeClock);
  const epoch = useGuideClockEpoch(!nativeClock);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const touch = touchMetrics !== undefined, nowList = props.nowList === true, android = Surface.selfDrawn === true;
  const web = Surface.web === true;
  const androidTouch = android && touch && !web;
  const interactive = useContext(LaunchInteractive);
  const controller = useLiveContext()?.controller;
  const shown = props.active;
  const subscribeVisibility = useCallback<NonNullable<NativeGuideProps['subscribeVisibility']>>(show => {
    if (controller) return controller.subscribeGuideVisibility(visible => show(shown && visible));
    show(shown);
    return subscribeIdle();
  }, [controller, shown]);
  const directListings = !touch || !web && !nowList;
  const readListings = useCallback(() => directListings && active ? props.liveView().guide : null,
    [directListings, active, props.liveView]);
  const deliverDirect = Surface.directRowDelivery === true && directListings && !nowList;
  const rowBudget = deliverDirect ? Surface.rowBudgetMs : undefined;
  const androidTV = deliverDirect && android && !touch && rowBudget === undefined;
  const readRenderedListings = deliverDirect ? readIdle : readListings;
  const latestListings = useSyncExternalStore(!deliverDirect && directListings && active ? controller?.subscribe ?? subscribeIdle : subscribeIdle,
    readRenderedListings, readRenderedListings);
  // The chrome can defer its render. Match the timeline origin until the grid receives its new geometry.
  const listingModel = latestListings && latestListings.startsAt === model.startsAt && latestListings.minutes === model.minutes
    ? latestListings : model;
  const viewportFontScale = useWindowDimensions().fontScale;
  const fontScale = touchMetrics?.fontScale ?? (web ? viewportFontScale : 1), insets = touchMetrics?.insets;
  const fixedPreview = touch && props.fixedPreview === true;
  const { activation, compactPhone, landscapeRows, topInToolbar } = props;
  const touchGuide = props.touchGuide === true && !nowList;
  const cornerCount = useMemo(() => props.cornerCount && !nowList ? nativeTouchChannelCount(rows.length) : '', [props.cornerCount, nowList, rows.length]);
  const phone = touch && !!props.phone, reserve = touch ? props.phone?.nativePreviewHeight ?? 0 : 0;
  const appleTablet = touch && !android && !web && !phone && !nowList;
  const groups = touch && (!!props.onGroups || !!props.nativeGroups), compact = (touch || web) && props.compact, still = (touch || web) && props.still;
  // The long projection competes with drawing on compact Android hardware.
  // Keep its bounded paint window and reserve the extra runway for wide layouts.
  const wideTouchRunway = androidTouch && !small && !compact && !nowList;
  const baseDayLabel = (touch || touchGuide) && small ? model.days.find(d => d.offset === model.day)?.label ?? '' : model.dayLabel;
  const slimCorner = touchGuide && small;
  const dayLabel = cornerCount && !slimCorner ? `${baseDayLabel} · ${cornerCount}` : baseDayLabel;
  const ruler = landscapeRows || compactPhone ? COMPACT_PHONE_GUIDE_RULER : touchGuide ? TOUCH_GUIDE_RULER : RULER;
  const row = landscapeRows ? landscapeGuideRow(fontScale) : compactPhone ? COMPACT_PHONE_GUIDE_ROW : nowList ? 72
    : (compact ? 44 : rowHeight(small || touchGuide, !touch && !web, phone)) + (touch ? Math.ceil(Math.max(0, fontScale - 1) * 40) : 0);
  const identity = useMemo(() => landscapeRows || props.touchGuide && (nowList || !small)
    ? guideChannelIdentity(nowList, !!compactPhone || !!landscapeRows) : undefined,
    [props.touchGuide, nowList, small, compactPhone, landscapeRows]);
  const panelWidth = measuredWidth || props.initialWidth;
  const rail = nowList ? 0 : guideChannelRail(railWidth(small || compact && !touchGuide, !touch && !web),
    panelWidth, touchGuide && (!small || !!landscapeRows), slimCorner && !landscapeRows);
  const programmeWidth = Math.max(1, panelWidth - rail);
  const span = guideScaleMinutes(programmeWidth, guideScale, normalTv);
  const scale = programmeWidth / span;
  useLayoutEffect(() => { if (active && !nowList) controller?.setGuideSpan(span); }, [active, controller, span, nowList]);
  const rulerLabelStride = touchGuide ? guideRulerLabelStride(scale, fontScale, slimCorner ? 44 : 82) : 1;
  const guideTicks = useMemo(() => rulerLabelStride === 1 && !slimCorner ? model.ticks : model.ticks.map(tick => ({
    ...tick,
    label: guideRulerShowsLabel(tick.minute, rulerLabelStride) ? guideRulerTickText(tick.label, scale, fontScale, slimCorner) : '',
  })), [model.ticks, rulerLabelStride, slimCorner, scale, fontScale]);
  const fallbackStart = useRef(Date.now() - Math.max(0, model.nowMinute) * 60000);
  const selection = useMemo(() => touch ? { ...props.selected, times: props.phone?.times ?? '' } : undefined,
    [touch, props.selected.channel, props.selected.programme, props.phone?.times]);
  const windowLogos = Surface.windowLogos === true;
  const rowBasis = windowLogos ? guideRowsBasis(rows) : undefined;
  const railRows = windowLogos ? rowBasis?.base ?? rows : undefined;
  const previousLineup = useRef<{ rows: typeof rows; channels: ReturnType<typeof nativeGuideLineup> } | undefined>(undefined);
  const channels = useMemo(() => {
    if (windowLogos) return emptyNativeLineup;
    const basis = !touch ? guideRowsBasis(rows)?.base : undefined;
    if (basis) {
      const cached = preparedTvLineups.get(basis);
      if (cached) return cached;
      const next = nativeGuideLineup(basis, [], android || web);
      preparedTvLineups.set(basis, next);
      return next;
    }
    const previous = previousLineup.current;
    const next = nativeGuideLineup(rows, previous?.channels, android || web, previous?.rows);
    previousLineup.current = { rows, channels: next };
    return next;
  }, [rows, android, web, windowLogos, touch]);
  const setFocusTarget = useContext(GuideNativeFocus)?.setTarget;
  const onNativeLayout: NonNullable<NativeGuideProps['onLayout']> = useCallback(event => {
    const target = event.currentTarget;
    setFocusTarget?.(typeof target === 'number' ? target : findNodeHandle(target) ?? undefined);
  }, [setFocusTarget]);
  useEffect(() => android && !touch ? () => setFocusTarget?.(undefined) : undefined, [setFocusTarget, android, touch]);
  const index = rowBasis?.index ?? nativeGuideIndex(railRows ?? channels);
  const rowIndex = useRef(index); rowIndex.current = index;
  // The touch host knows the exact measured timeline width for the phone's third.
  const liveLeft = (minute: number) => phone || compact ? undefined : liveGuideLeft(minute);
  const initialLeft = !nowList && !props.landing.explicit ? liveLeft(props.landing.minute) : undefined;
  const landingViewport = (): GuideWindow => {
    if (nowList) {
      const first = index.get(props.landing.channelId) ?? 0;
      return { first, last: first + 12, from: 0, to: 0 };
    }
    const first = Math.max(0, (index.get(props.landing.channelId) ?? 0) - 1);
    return { first, last: first + 12, ...((!android || touch) && { channel: rows[first]?.id }),
      from: initialLeft ?? Math.max(0, props.landing.minute - 60), to: props.landing.minute + 240 };
  };
  const [timelineWindow, setTimelineWindow] = useState(landingViewport);
  const [listWindow, setListWindow] = useState<GuideWindow>(() => nowList ? landingViewport() : { first: 0, last: 12, from: 0, to: 0 });
  const timelinePresented = useRef(!nowList);
  useLayoutEffect(() => {
    if (nowList || timelinePresented.current) return;
    timelinePresented.current = true;
    liveTimeline.current = viewport;
    setTimelineWindow(viewport);
  }, [nowList]);
  const viewport = nowList ? listWindow : timelinePresented.current ? timelineWindow : landingViewport();
  const setViewport = nowList ? setListWindow : setTimelineWindow;
  const liveTimeline = useRef(timelineWindow);
  const liveList = useRef(listWindow);
  const liveViewport = nowList ? liveList : liveTimeline;
  const reportedDay = useRef<number | undefined>(undefined);
  const viewportRows = useRef(rows);
  const tvHeldRows = useRef<{ first: number; last: number } | undefined>(undefined);
  const screenWindow = () => androidTouch || rowBudget !== undefined ? liveViewport.current : viewport;
  const lastPaintRow = useRef<number | undefined>(undefined);
  const rowDirection = useRef(1);
  const landingCommand = (serial: number): NativeGuideProps['command'] => ({
    serial, channel: props.landing.channelId || (nowList ? rows[0]?.id ?? '' : props.selected.channel),
    minute: props.landing.minute, focus: active && !touch && (!web || interactive), left: initialLeft, startsAt: touch ? undefined : model.startsAt,
    openOnAiring: web && !props.landing.explicit && !props.landing.known && model.nowMinute >= 0,
  });
  const [command, setCommand] = useState(() => landingCommand(0));
  const [placeId] = useState(newGuidePlaceId);
  const placedCommand = useMemo(() => ({ ...command, place: placeId }), [command, placeId]);
  const [landedRequest, setLandedRequest] = useState(props.landing.request);
  const openedWebGuide = useRef(web && active && interactive);
  useEffect(() => {
    if (!web || !interactive || !active || openedWebGuide.current) return;
    openedWebGuide.current = true;
    // The launch cover owns focus until it leaves; the canvas can paint behind it.
    setCommand(old => ({ ...old, serial: old.serial + 1, focus: true, retainPosition: true }));
  }, [web, interactive, active]);
  const latest = useRef(props); latest.current = active === props.active ? props : { ...props, active };
  const selectionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSelection = useRef<{ channel: typeof rows[number]; programme: typeof rows[number]['programmes'][number] | null } | null>(null);
  const flushSelection = useCallback(() => {
    clearTimeout(selectionTimer.current); selectionTimer.current = undefined;
    const pending = pendingSelection.current; pendingSelection.current = null;
    if (pending) latest.current.onSelect(pending.channel, pending.programme);
  }, []);
  useEffect(() => () => clearTimeout(selectionTimer.current), []);
  const time = useRef(props.landing.minute);
  const nativeChannel = useRef(props.landing.channelId);
  const atHandOff = useRef(!!props.landing.programmeId);
  /** The hand-off during which the viewer went to another channel. */
  const movedFrom = useRef<string | undefined>(undefined);
  const origin = useRef(model.startsAt);
  useEffect(() => {
    if (origin.current !== undefined && model.startsAt !== undefined) time.current += (origin.current - model.startsAt) / 60000;
    origin.current = model.startsAt;
  }, [model.startsAt]);
  const waiting = useRef<(TimeTarget & { channel?: string }) | null>(null);
  if (!props.landing.handOff && landedRequest !== undefined ||
      props.landing.request !== undefined && props.landing.request !== landedRequest) {
    setLandedRequest(props.landing.request);
    if (props.landing.request) {
      // One native update carries both the destination command and the rows around it.
      const target = landingViewport();
      liveViewport.current = target;
      setViewport(target);
      waiting.current = null;
      nativeChannel.current = props.landing.channelId;
      time.current = props.landing.minute;
      atHandOff.current = !!props.landing.programmeId;
      origin.current = model.startsAt;
      setCommand(landingCommand(command.serial + 1));
    }
  }
  const enter = (channel?: string, minute?: number, focus = !touch, left?: number, retainPosition = false, restoreSelection = false, topRow?: number,
    awaitChannel = topRow !== undefined) => {
    if (channel !== undefined || minute !== undefined) atHandOff.current = false;
    setCommand(old => ({
      serial: old.serial + 1, minute: minute ?? time.current, focus,
      left: left ?? (retainPosition && !latest.current.landing.explicit ? liveGuideLeft(time.current) : undefined),
      retainPosition, restoreSelection, topRow, awaitChannel,
      channel: nativeGuideCommandChannel(channel, touch, android, focus,
        nativeChannel.current, latest.current.selected.channel, rowIndex.current),
      startsAt: touch ? undefined : latest.current.model.startsAt,
    }));
  };
  useEffect(() => {
    if (touch) return;
    navigation?.register('guide-native-grid', { target: { requestTVFocus: () => enter(undefined, undefined, true, undefined, true) }, nativeGrid: true });
    return () => navigation?.register('guide-native-grid', null);
  }, [navigation, touch]);
  useEffect(() => active ? startGuideFrames() : undefined, [active]);
  const applyTime = () => {
    if (!waiting.current) return true;
    const live = waiting.current.kind === 'now' && waiting.current.offset === 0;
    const current = props.liveView();
    if (live && (model.day !== current.day || model.startsAt !== current.guide?.startsAt ||
        model.minutes < (current.guide?.minutes ?? 0))) return false;
    const channel = waiting.current.channel;
    const minute = current.guide?.startsAt === model.startsAt ? current.guide?.nowMinute ?? model.nowMinute : model.nowMinute;
    const { from, to } = screenWindow();
    const target = resolveTimeTarget(waiting.current, model.dayStarts ?? {}, minute,
      Math.max(30, to - from), model.minutes);
    if (!target) return false;
    waiting.current = null;
    time.current = target.minute;
    enter(channel, target.minute, false, live ? liveLeft(target.minute) : target.left);
    return true;
  };
  useEffect(() => { if (!Surface.retainWhileCovered || active) applyTime(); }, [active, Surface.retainWhileCovered, model.day, model.dayStarts, model.minutes, now]);
  const toTop = () => {
    const channel = rows[0];
    if (!channel) return;
    if (nowList) { enter(channel.id, 0, false, 0); return; }
    clearTimeout(selectionTimer.current); selectionTimer.current = undefined; pendingSelection.current = null;
    const now = props.liveView().guide?.nowMinute ?? model.nowMinute;
    props.onSelect(channel, now >= 0 ? programmeOverlapping(channel, now) ?? null : null);
    const current = props.liveView().guide;
    if (now < 0 || model.day !== props.liveView().day || model.startsAt !== current?.startsAt || model.minutes < (current?.minutes ?? 0)) {
      if (touch) {
        const { from } = screenWindow();
        enter(channel.id, from, false, from);
      }
      waiting.current = { kind: 'now', offset: 0, channel: channel.id };
      return;
    }
    waiting.current = null; time.current = now;
    enter(channel.id, now, false, liveLeft(now));
  };
  const tvFocused = useRef(false);
  useLayoutEffect(() => { if (props.tvPanelOpen || !active) tvFocused.current = false; }, [props.tvPanelOpen, active]);
  const restoreNativeFocus = useRef<(() => boolean) | null>(null);
  useImperativeHandle(props.handle, () => ({
    followAiring(channel, programme) {
      clearTimeout(selectionTimer.current);
      pendingSelection.current = null;
      if (touch) return; // The selection prop owns the native touch ring.
      const minute = programmeMinute(programme, props.liveView().guide?.nowMinute ?? model.nowMinute);
      time.current = minute;
      nativeChannel.current = channel.id;
      setCommand(old => ({ serial: old.serial + 1, channel: channel.id, minute, focus: false,
        retainPosition: true, restoreSelection: true, startsAt: model.startsAt }));
    },
    tvPlace: () => {
      // `viewport` may still be the window a drawing bucket began with.
      const window = androidTV ? liveViewport.current : screenWindow();
      return { channel: nativeChannel.current, minute: time.current, left: window.from, startsAt: model.startsAt, topRow: window.visibleFirst ?? window.first };
    },
    returnTvPlace(place) {
      const channel = rowIndex.current.has(place.channel) ? place.channel : rows[0]?.id;
      // Earlier days may have arrived under the panel: the same minute then counts from another start.
      const shift = place.startsAt === undefined || model.startsAt === undefined ? 0 : (place.startsAt - model.startsAt) / 60_000;
      if (channel) enter(channel, place.minute + shift, true, place.left + shift, false, false, place.topRow);
      else enter(undefined, undefined, true, undefined, true);
    },
    tvHasFocus: () => tvFocused.current,
    land(channel, minute, programmeId) {
      if (!index.has(channel)) return false;
      // The channel can arrive long after the first page of a large lineup. A viewer who already
      // went looking for something else is not pulled away from it.
      if (movedFrom.current !== undefined && movedFrom.current === latest.current.landing.handOff) return true;
      waiting.current = null;
      // The rows reach the native view after this command.
      enter(channel, minute, !touch, undefined, false, false, undefined, true);
      atHandOff.current = !!programmeId;
      return true;
    },
    focusGrid: channel => enter(channel, undefined, !touch, undefined, !touch && !channel),
    restoreAfterPlayback(place) {
      // A touch activation already updated the native cursor. Leave its scroll position alone.
      if (touch) {
        const shown = screenWindow(), row = index.get(place.channel);
        if (place.flicked && row !== undefined && !guideRowInView(row, shown)) {
          const minute = Math.max(0, props.liveView().guide?.nowMinute ?? model.nowMinute);
          enter(place.channel, minute, false, liveLeft(minute));
        }
        return true;
      }
      if (place.flicked && index.has(place.channel)) {
        time.current = Math.max(0, props.liveView().guide?.nowMinute ?? model.nowMinute);
        enter(place.channel, time.current, true, liveLeft(time.current));
        return true;
      }
      const target = nativeGuidePlaybackTarget(Surface.retainWhileCovered === true || web || nativeChannel.current === place.channel, place.channel,
        { channel: nativeChannel.current, minute: time.current });
      if (target.retainPosition) {
        if (!restoreNativeFocus.current?.()) {
          setCommand(old => ({ ...old, ...target, serial: old.serial + 1, focus: true }));
        }
        return true;
      }
      const programme = rows[index.get(target.channel) ?? -1]?.programmes.find(candidate => candidate.id === place.programme);
      enter(target.channel, programme ? programmeMinute(programme, target.minute) : undefined, !touch);
      return true;
    },
    leaveGrid() {},
    selectChannel(channel) { if (!index.has(channel)) return false; enter(channel); return true; },
    jumpNow(channel) { waiting.current = { kind: 'now', offset: 0, channel }; return applyTime(); },
    shift(hours) {
      if (waiting.current) { waiting.current.offset += hours * 60; applyTime(); return; }
      const { from } = screenWindow();
      const left = Math.max(0, Math.min(model.minutes - 1, from + hours * 60));
      time.current = touch ? Math.min(model.minutes - 1, left + 60) : Math.max(0, Math.min(model.minutes - 1, from + hours * 60 + 60));
      enter(undefined, time.current, false, left);
      return guideDayAtMinute(model.dayStarts ?? {}, time.current);
    },
    jumpDay(day) { waiting.current = { kind: 'day', day, offset: 0 }; return applyTime(); },
    toTop,
  }));
  useImperativeHandle(props.nowHandle, () => ({ toTop }));
  const top = props.onTop ?? toTop;
  const topRef = useRef(top); topRef.current = top;
  const marks = useRecordingMarks();
  const reminders = useGuideReminderMarks();
  // The Apple view anchors the old viewport to this channel during lineup replacement.
  // Include that row's listings in the same generation as the new lineup.
  const appleTV = !touch && !android && !web;
  const previousRows = viewportRows.current;
  const first = useMemo(() => {
    if (previousRows === rows || guideRowsBasis(previousRows)?.base === guideRowsBasis(rows)?.base && guideRowsBasis(rows)) {
      return nativeGuideWindowStart(viewport, index);
    }
    const selected = guideRowIndex(previousRows, nativeChannel.current);
    const anchor = selected >= viewport.first && selected < viewport.last ? selected : viewport.first;
    const next = restoredGuideRow(previousRows, anchor, rows.length, id => index.get(id));
    return Math.max(0, Math.min(viewport.first + next - anchor, rows.length - 1));
  }, [previousRows, rows, viewport, index]);
  const visibleCount = Math.max(1, viewport.last - viewport.first);
  const { start: firstRow, end: endRow } = appleTV && lastPaintRow.current !== undefined
    ? appleGuidePaintRows(first, rows.length, visibleCount, rowDirection.current)
    : rowWindow(first, rows.length, visibleCount, touch ? undefined : 12);
  const horizontalTravel = viewport.drive === 'left' || viewport.drive === 'right';
  const drawingWindow = androidTouch ? androidTouchDrawingWindow(viewport, model.minutes)
    : deliverDirect && rowBudget === undefined ? androidTVGuideDrawingWindow(viewport, model.minutes)
    : Surface.timePaintGutter !== undefined || appleTV && horizontalTravel
      ? tvGuideDrawingWindow(viewport, model.minutes, Surface.timePaintGutter)
    : appleTablet ? appleTabletGuideDrawingWindow(viewport, model.minutes)
    : touch || web ? nativeTouchDrawingWindow(viewport, model.minutes, androidTouch && !phone)
      : { from: Math.max(0, viewport.from - 60), to: Math.min(model.minutes, viewport.to + 60) };
  const { from: drawingFrom, to: drawingTo } = drawingWindow;
  const locale = localeContext();
  const startsAt = model.startsAt ?? fallbackStart.current;
  const firstDay = Math.min(-1, model.days[0]?.offset ?? 0);
  const lastDay = model.days.at(-1)?.offset ?? 6;
  const calendarDays = useMemo(() => model.startsAt === undefined ? undefined
    : guideCalendarDays(Date.now(), firstDay, lastDay, locale).map(day => {
      if (cornerCount && !slimCorner) {
        const label = `${day.shortLabel} · ${cornerCount}`;
        return { ...day, shortLabel: label, label };
      }
      return day.offset === model.day ? { ...day, label: model.dayLabel } : day;
    }),
  [cornerCount, slimCorner, model.day, model.dayLabel, model.startsAt, firstDay, lastDay, locale]);
  const nameMotion = !props.still;
  const deltaRows = Surface.rowDeltas === true && !nowList;
  const prepared = useMemo(() => deltaRows ? androidGuideRowCache(look, small, touch, scale, row, startsAt, Surface.compactListings, wideTouchRunway || androidTV) : undefined,
    [deltaRows, look, small, touch, scale, row, startsAt, locale, Surface.compactListings, wideTouchRunway, androidTV]);
  const androidClock = useMemo(() => deltaRows ? {
    locale: locale.formatLocale,
    minutesLeft: msg('live.minutesLeft', { minutes: '{minutes}' }),
    watchChannel: msg('ui.watchChannel', { channel: '{channel}' }),
  } : undefined, [deltaRows, locale]);
  const channelCount = useMemo(() => Surface.nativeFold ? nativeTouchChannelCount(rows.length) : undefined,
    [Surface.nativeFold, rows.length, locale]);
  const paintRows = useCallback((listingModel: typeof model) => {
    const listingRows = directListings ? guideClockRows(listingModel) : rows;
    return directListings ? nativeGuidePayloadRows(rows, listingRows, index, firstRow, endRow, android && !web && !props.tvPanelOpen)
      : rows.slice(firstRow, endRow);
  }, [rows, index, firstRow, endRow, directListings, android, web, props.tvPanelOpen]);
  const prepareData = useCallback((listingModel: typeof model, frameOnly = false): NativeGuideProps['data'] => {
    const pendingTail = !nowList && !androidTouch && guideTailPending(listingModel, viewport.from, viewport.to);
    const started = prepared && process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? performance.now() : undefined;
    const extended = androidTV && listingModel.minutes > model.minutes;
    const window = extended ? androidTVGuideDrawingWindow(viewport, listingModel.minutes) : { from: drawingFrom, to: drawingTo };
    // TV can place ruler labels ahead of the reported viewport while focus moves.
    const baseTicks = extended ? listingModel.ticks : android || !touch ? guideTicks : nowList ? []
      : guideTicks.filter(tick => tick.minute >= window.from && tick.minute <= window.to);
    const held = tvHeldRows.current;
    const nearby = (channel: { id: string }) => {
      const position = index.get(channel.id);
      return position !== undefined && (!held || position >= held.first - 4 && position < held.last + 4);
    };
    const payload = frameOnly ? [] : held ? paintRows(listingModel).filter(nearby) : paintRows(listingModel);
    const runwayModel = androidTV && controller?.tvGuideRunways().at(-1);
    const runway = runwayModel ? nativeTvRunwayAt(runwayModel, startsAt) : undefined;
    const priorityRows = runway ? [...runway.rows.values()].filter(channel => channel.listingsLoaded && nearby(channel)) : [];
    const priorityIds = runway && new Set(priorityRows.map(channel => channel.id));
    const ordinaryRows = runway && new Map(payload.map(channel => [channel.id, channel]));
    const ticks = runway ? [...new Map([...runway.ticks, ...baseTicks].map(tick => [tick.minute, tick])).values()]
      .sort((a, b) => a.minute - b.minute) : baseTicks;
    const visible = prepared ? payload : payload.map(channel =>
      !web && pendingTail && channel.listingsLoaded ? { ...channel, listingsLoaded: false } : channel);
    if (!frameOnly && !touch && process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1') {
      const current = props.liveView().guide;
      if (current) {
        const upstream = guideClockRows(current);
        const overlaps = (row: typeof rows[number] | undefined, delta = 0) =>
          row?.programmes.some(p => p.at + delta + p.span > window.from && p.at + delta < window.to);
        const delta = ((current.startsAt ?? 0) - (model.startsAt ?? 0)) / 60000;
        const painted = visible.slice(0, endRow - firstRow);
        guideModelTrace('native listings generation', listingsVersion(upstream), listingsVersion(guideClockRows(listingModel)),
          firstRow, endRow, painted.filter(channel => overlaps(guideRowById(upstream, channel.id), delta)).length,
          painted.filter(channel => overlaps(channel)).length);
      }
    }
    const cached = prepared && [
      ...(priorityIds ? payload.filter(channel => !priorityIds.has(channel.id)) : payload)
        .map(channel => prepared(channel, window.from, window.to, pendingTail, marks, undefined, reminders)),
      ...priorityRows.flatMap(channel => {
        const coverage = runway?.rowCoverage.get(channel.id);
        if (!coverage?.length) return [];
        const ordinary = ordinaryRows?.get(channel.id);
        const row = mergeNativeTvGuideRow(ordinary, channel, coverage);
        const from = coverage[0]!.from, to = coverage.at(-1)!.to;
        return [prepared(row, ordinary ? Math.min(window.from, from) : from,
          ordinary ? Math.max(window.to, to) : to, false, marks, coverage, reminders)];
      }),
    ];
    const cellBox = landscapeRows ? programmeBox(row) : undefined;
    const copy = cellBox ? landscapeGuideCopy(cellBox.height, fontScale) : undefined;
    const touchStyle = touch ? {
      ...nativeTouchData(prepared ? [] : visible, epoch, look, small, compact, nowList, phone, reserve,
        fontScale, still, groups, landscapeRows && insets ? { ...insets, bottom: 0 } : insets, androidTouch),
      identity, fixedPreview, compactRows: compactPhone, landscapeRows,
      landscapeCell: cellBox && copy ? { ...cellBox, gap: copy.gap, edge: LANDSCAPE_GUIDE_COPY.edge,
        title: copy.title, detail: copy.detail } : undefined,
      activation, ruler, topInToolbar, compactHeader: touchGuide,
    } : undefined;
    const result = { channelFailures: look.channelFailures, logoStar: guideChannelStar, favouriteLabel: msg('live.favourite'), ...(web && { web: { look, still, small: small || compact, identity, touch: touchGuide, ruler, landscapeRows } }), touch: touchStyle && (Surface.nativeFold ? { ...touchStyle,
      labels: { ...touchStyle.labels, guide: msg(nowList ? 'live.onNow' : 'live.guide') },
      count: compactPhone || props.touchGuide ? undefined : channelCount } : touchStyle), ticks, dayLabel, naturalCorner: !!cornerCount, days: calendarDays, nameMotion, nowLabel: props.liveView().guide?.nowLabel ?? model.nowLabel, chrome: { background: look.page, surface: look.ui.raised, rail: look.rail, railOn: look.railOn, separator: look.hairline, logo: look.logoTile, ink: look.ink, secondary: look.inkQuiet, accent: look.accent, now: look.rulerNow, ...(appleTV && { liveNow: look.now, liveNowInk: look.liveInk, focusFill: look.cellHover }) }, emptyLabel: msg('live.noListings'), watchLabel: msg('live.watch'),
      ...(androidClock && { androidClock, clockAt: epoch === undefined ? undefined : Math.floor(epoch / 60_000) * 60_000 }),
      rows: cached ? cached.map(entry => entry.row) : nowList ? [] : nativeGuideChannels(visible, window.from, window.to, android || web ? { epoch } : undefined),
      ...(android && { android: { ruler, small, radius: look.radiusCell, logoRadius: 8,
        font: String(look.font(400).fontFamily ?? ''), mediumFont: String(look.font(620).fontFamily ?? ''),
        boldFont: String(look.font(680).fontFamily ?? ''), watch: msg('live.watch'),
        colours: { ruler: look.ruler, cell: look.cell, selected: look.cellHover, track: look.track,
          hourLine: look.hour, halfLine: look.half, nowLine: look.now, nowPill: look.now, nowInk: look.liveInk, edge: look.edge, edgeStrong: look.edgeStrong } } }),
      drawings: cached ? cached.map(entry => entry.drawing) : nowList ? [] : (appleTV ? visible.filter(c => c.programmes.length > 0) : visible).map(c => rowDrawing(androidTouch ? c : guideClockChannel(c, epoch),
        c.programmes.filter(p => p.at + p.span > window.from && p.at < window.to).map(p => guideClockProgramme(p, epoch)),
        scale, row, window, now, look, small, marks, android, touch || web, !androidTouch, reminders)),
      minutes: Math.max(extended ? listingModel.minutes : model.minutes, runway?.minutes ?? 0), scale, row, rail, now, startsAt,
      ...(runwayModel && { travelStartAt: runwayModel.travelStartAt, travelEndAt: runwayModel.travelEndAt }),
      ...((android || !touch) && { loadedRanges: runway
        ? [...listingModel.loadedRanges ?? [], ...runway.coverage].sort((a, b) => a.from - b.from)
        : listingModel.loadedRanges }) };
    if (started !== undefined) guideModelTrace('android row preparation', Math.round((performance.now() - started) * 10) / 10, payload.length);
    return result;
  }, [paintRows, index, controller, firstRow, endRow, drawingFrom, drawingTo, viewport.from, viewport.to, viewport.drive, model.minutes, guideTicks, dayLabel, cornerCount, calendarDays, identity, nameMotion, model.nowLabel, now, epoch, startsAt, scale, row, ruler, rail, look, small, marks, reminders, android, androidTouch, androidTV, androidClock, prepared, appleTV, touch, web, nowList, fontScale, compact, phone, fixedPreview, activation, compactPhone, landscapeRows, topInToolbar, touchGuide, props.touchGuide, reserve, still, groups, channelCount, Surface.nativeFold, insets?.bottom, insets?.left, insets?.right]);
  const { startsAt: renderedStart, minutes: renderedMinutes, day: renderedDay } = model;
  const compatibleListings = useCallback(() => compatibleNativeGuideListings(
    { startsAt: renderedStart, minutes: renderedMinutes, day: renderedDay }, readListings(), androidTV),
  [readListings, renderedStart, renderedMinutes, renderedDay, androidTV]);
  const renderedListings = useMemo(() => (deliverDirect ? compatibleListings() : listingModel) ?? model,
    [prepareData, deliverDirect, compatibleListings, listingModel, model]);
  const data = useMemo(() => prepareData(renderedListings, rowBudget !== undefined),
    [prepareData, renderedListings, rowBudget]);
  const deliveredWindow = useRef<{ model: typeof model; prepare: typeof prepareData }>(undefined);
  const subscribeData = useCallback<NonNullable<NativeGuideProps['subscribeData']>>(deliver => {
    if (rowBudget !== undefined && prepared) {
      let generation = 0;
      let timer: ReturnType<typeof setTimeout>;
      let previous: typeof model | null = null;
      const receive = (current: typeof model) => {
        if (current === previous || previous && guideClockRows(current) === guideClockRows(previous)
          && current.loadedRanges === previous.loadedRanges && (current.nowMinute < 0) === (previous.nowMinute < 0)) return;
        previous = current;
        const serial = ++generation;
        clearTimeout(timer);
        const frame = prepareData(current, true);
        const visibleWindow = liveViewport.current;
        const pending = guideTailPending(current, visibleWindow.from, visibleWindow.to);
        const visibleEnd = first + visibleCount;
        const distance = (id: string) => {
          const at = index.get(id) ?? first;
          return Math.max(0, first - at, at - visibleEnd + 1);
        };
        const payload = paintRows(current).sort((a, b) => distance(a.id) - distance(b.id));
        const visible = payload.filter(channel => distance(channel.id) === 0).length;
        const drawings: RowDrawing[] = [];
        const rows: NativeGuideProps['data']['rows'] = [];
        let next = 0;
        const slice = async () => {
          if (serial !== generation || !latest.current.active) return;
          const started = performance.now();
          do {
            const channel = payload[next++];
            if (!channel) break;
            const entry = prepared(channel, drawingFrom, drawingTo, pending, marks, undefined, reminders);
            drawings.push(entry.drawing);
            rows.push(entry.row);
          } while (next < payload.length && performance.now() - started < rowBudget);
          if (process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1') {
            guideModelTrace('native row preparation slice', Math.round((performance.now() - started) * 10) / 10, next, payload.length);
          }
          // The first delivery must fill the visible window before extending the runway.
          if (next >= visible) await deliver({ ...frame, rows: rows.slice(), drawings: drawings.slice() });
          if (serial !== generation || !latest.current.active) return;
          if (next < payload.length) timer = setTimeout(slice, 0);
          else deliveredWindow.current = { model: current, prepare: prepareData };
        };
        timer = setTimeout(slice, 0);
      };
      const initial = compatibleListings() ?? model;
      const delivered = deliveredWindow.current;
      if (delivered?.prepare === prepareData && guideClockRows(initial) === guideClockRows(delivered.model)
          && initial.loadedRanges === delivered.model.loadedRanges
          && (initial.nowMinute < 0) === (delivered.model.nowMinute < 0)) previous = initial;
      else receive(initial);
      const unsubscribe = controller?.subscribe(() => {
        const current = compatibleListings();
        if (current) receive(current);
      });
      return () => { generation++; clearTimeout(timer); unsubscribe?.(); };
    }
    let previous = compatibleListings();
    let previousRunway = androidTV && controller?.tvGuideRunways().at(-1);
    deliver(previous && previous !== renderedListings ? prepareData(previous) : data);
    const frame = wideTouchRunway ? latestFocusFrame(requestAnimationFrame,
      (listings: typeof model) => deliver(prepareData(listings))) : undefined;
    const unsubscribe = controller?.subscribe(() => {
      const current = compatibleListings();
      const runway = androidTV && controller?.tvGuideRunways().at(-1);
      if (!current || current === previous && runway === previousRunway) return;
      previous = current;
      previousRunway = runway;
      if (frame) frame.request(current);
      else deliver(prepareData(current));
    });
    return () => {
      frame?.clear();
      unsubscribe?.();
    };
  }, [androidTV, controller, compatibleListings, prepareData, data, wideTouchRunway, renderedListings, rowBudget, prepared, model,
    first, visibleCount, index, paintRows, drawingFrom, drawingTo, marks, reminders]);
  const lastLanding = useRef<string | undefined>(undefined);
  const onWindow = useCallback(({ nativeEvent }: Parameters<NativeGuideProps['onWindow']>[0]) => {
    const p = latest.current;
    if (!p.active || nativeEvent.nowList !== undefined && nativeEvent.nowList !== (p.nowList === true)) return;
    let v = nativeEvent;
    if (!p.nowList && typeof v.day === 'number' && v.day !== reportedDay.current) {
      reportedDay.current = v.day;
      p.onViewportDay?.(v.day);
    }
    if (!p.tvPanelOpen) controller?.setGuideMotion(nativeGuideMoving(v));
    if (!v.channel || p.rows[v.first]?.id === v.channel) viewportRows.current = p.rows;
    if (androidTV && v.startsAt !== undefined && v.minute !== undefined) {
      const first = v.visibleFirst ?? v.first;
      const last = v.visibleLast ?? v.last;
      tvHeldRows.current = v.drive === 'right' || v.drive === 'left' ? { first, last } : undefined;
      if (!p.tvPanelOpen) controller?.setTvGuideViewport(p.rows, first, last, v.startsAt + v.minute * 60000, v.drive, v.pageTurn);
      // Native paints its confirmed runway as it moves. Rebuilding the small
      // chrome window on every reported time bucket is unnecessary.
      if (tvHeldRows.current) {
        if (!p.tvPanelOpen) controller?.setGuideUpdateViewport(p.rows, first, last - first);
        return;
      }
      if (p.model.startsAt !== undefined) {
        const shift = (v.startsAt - p.model.startsAt) / 60000;
        if (shift) v = { ...v, from: v.from + shift, to: v.to + shift,
          requestedMinute: v.requestedMinute == null ? v.requestedMinute : v.requestedMinute + shift };
      }
    }
    if (androidTouch || androidTV || rowBudget !== undefined) liveViewport.current = v;
    const first = nativeGuideWindowStart(v, rowIndex.current);
    if (appleTV) {
      const previous = lastPaintRow.current;
      if (previous !== undefined && previous !== first) rowDirection.current = Math.sign(first - previous);
      lastPaintRow.current = first;
    }
    setViewport(old => {
      if (androidTouch && !p.nowList && old.first === v.first && old.last === v.last && old.channel === v.channel) {
        const before = androidTouchDrawingWindow(old, p.model.minutes);
        const after = androidTouchDrawingWindow(v, p.model.minutes);
        return before.from === after.from && before.to === after.to ? old : v;
      }
      if (androidTV && old.first === v.first && old.last === v.last && old.channel === v.channel) {
        if (old.drive !== v.drive) return v;
        const before = androidTVGuideDrawingWindow(old, p.model.minutes);
        const after = androidTVGuideDrawingWindow(v, p.model.minutes);
        if (before.from === after.from && before.to === after.to &&
          guideTailPending(p.model, old.from, old.to) === guideTailPending(p.model, v.from, v.to)) return old;
      }
      if (rowBudget !== undefined && old.first === v.first && old.last === v.last && old.channel === v.channel) {
        const before = tvGuideDrawingWindow(old, p.model.minutes, Surface.timePaintGutter);
        const after = tvGuideDrawingWindow(v, p.model.minutes, Surface.timePaintGutter);
        if (before.from === after.from && before.to === after.to) return old;
      }
      if (old.first !== v.first || old.last !== v.last || old.from !== v.from || old.to !== v.to || old.channel !== v.channel) return v;
      if ((!touch && !web) || p.nowList || old.requestedMinute === v.requestedMinute) return old;
      const wide = android && touch && !web && !p.phone;
      const windowFor = appleTablet ? appleTabletGuideDrawingWindow : nativeTouchDrawingWindow;
      const before = windowFor(old, p.model.minutes, wide);
      const after = windowFor(v, p.model.minutes, wide);
      return before.from === after.from && before.to === after.to ? old : v;
    });
    if (p.tvPanelOpen) return;
    if (v.folded !== undefined) p.phone?.onFold(v.folded);
    const landingKey = (!v.channel || p.rows[v.first]?.id === v.channel) &&
      v.landingFirst !== undefined && v.landingLast !== undefined
      ? `${v.landingFirst}:${v.landingLast}:${p.rows[v.landingFirst]?.id ?? ''}` : undefined;
    if (landingKey !== lastLanding.current) {
      lastLanding.current = landingKey;
      if (landingKey && v.landingFirst !== undefined && v.landingLast !== undefined) {
        controller?.prioritizeTouchGuideLanding(p.rows, v.landingFirst, v.landingLast);
      } else if (v.drive === 'left' || v.drive === 'right') controller?.cancelTouchGuideLanding();
    }
    const side = v.drive === 'left' || v.drive === 'right';
    // The time window can change while the channel index is stationary. Keep
    // the adjacent channels subscribed at that new time for the next gesture.
    const retainRows = !androidTV && deliverDirect && (!touch || rowBudget === undefined && wideTouchRunway) &&
      controller?.setNativeGuideRunway(p.rows, first, v.last - v.first, v.to, v.drive, androidTouch);
    const wantsSettledRows = settledTouchRowRunway({
      capable: touch && Surface.settledTouchRowRunway, small, compact, nowList: p.nowList, moving: v.moving, drive: v.drive,
    });
    const settledRows = wantsSettledRows && controller?.setSettledTouchGuideViewport(p.rows, first, v.last - v.first);
    if (!retainRows && !settledRows) {
      const drive = wantsSettledRows || touch && web ? undefined
        : androidTouch && side ? 'rest' : v.drive;
      p.onViewport(p.rows, first, v.last - v.first, drive);
    }
    if (retainRows || v.visibleFirst !== undefined) {
      const updateFirst = v.visibleFirst ?? first;
      controller?.setGuideUpdateViewport(p.rows, updateFirst, (v.visibleLast ?? v.last) - updateFirst);
    }
    if (!p.nowList) {
      if (deliverDirect && !touch) {
        const { from, to } = androidTVGuideDrawingWindow(v, p.model.minutes);
        const near = androidTVGuideDrawingWindow({ ...v, drive: 'rest' }, p.model.minutes);
        if (side) p.onRange(from, to, { ...near, blockMinutes: v.drive === 'right' ? 360 : 180 });
        else p.onRange(from, Math.max(v.to, to));
      } else if (!touch && (v.drive === 'left' || v.drive === 'right')) {
        // Stable three-hour buckets share earlier requests while the view moves
        // inside one bucket. Only the rows alongside the time axis are read.
        const from = Math.floor(v.from / 180) * 180;
        const to = Math.ceil(v.to / 180) * 180;
        p.onRange(from - (v.drive === 'left' ? 360 : 0), to + (v.drive === 'right' ? 360 : 0));
      } else if (android && touch && !web) {
        const { from, to } = androidTouchDrawingWindow(v, p.model.minutes);
        const near = { from, to };
        if (!wideTouchRunway) {
          p.onRange(from, to);
        } else if (v.drive === 'left' || v.drive === 'right') {
          const requested = nativeTouchTimeRead(v, v.drive);
          const horizon = { from: Math.min(from, requested.from), to: Math.max(to, requested.to) };
          if (!controller?.setLegacyAndroidTouchRange(near, horizon, v.drive))
            p.onRange(horizon.from, horizon.to, { ...near, blockMinutes: v.drive === 'right' ? 360 : 180 });
        } else if (!retainRows && !controller?.setLegacyAndroidTouchRange(near, { from, to: to + 360 }, v.drive)) {
          p.onRange(from, to);
        }
      } else if (touch && !web && (v.drive === 'left' || v.drive === 'right')) {
        const { from, to } = nativeTouchTimeRead(v, v.drive);
        p.onRange(from, to, { from: v.from, to: v.to, blockMinutes: 180 });
      } else if (appleTablet) {
        const { from, to, near } = appleTabletGuideRead(v, p.model.minutes);
        p.onRange(from, to, to > near.to ? near : undefined);
      } else p.onRange(Math.min(v.from, v.requestedMinute ?? v.from) - 120,
        Math.max(v.to, v.requestedMinute ?? v.to) + 120);
    }
  }, [android, androidTouch, androidTV, appleTablet, appleTV, controller, deliverDirect, rowBudget, Surface.settledTouchRowRunway, Surface.timePaintGutter,
    compact, small, touch, web, wideTouchRunway, setViewport, liveViewport]);
  const onProgramme = useCallback(({ nativeEvent: e }: Parameters<NativeGuideProps['onProgramme']>[0]) => {
    const p = latest.current;
    if (!p.active || p.tvPanelOpen) return;
    if (e.focused !== undefined) tvFocused.current = e.focused;
    if (e.action === 'filter') {
      const choice = p.nativeGroups?.data.choices.find(choice => choice.id === e.filter);
      if (choice) p.nativeGroups?.onPick(choice.id);
      return;
    }
    if (e.action === 'groups') { p.onGroups?.(); return; }
    if (e.action === 'top') { topRef.current(); return; }
    if (e.action === 'now') { p.onNow?.(); return; }
    if (e.action === 'earlier' || e.action === 'later') { p.onTimeShift?.(e.action === 'earlier' ? -2 : 2); return; }
    const webActivation = web && (e.press || e.action === 'watch' || e.action === 'details');
    const guide = directListings || webActivation ? p.liveView().guide : null;
    const gridChannel = webActivation ? undefined : p.rows[rowIndex.current.get(e.channel) ?? -1];
    const channel = guide && (webActivation || guide.startsAt === p.model.startsAt && (!touch || guide.minutes === p.model.minutes))
      ? guideRowById(guideClockRows(guide), e.channel) ?? gridChannel : gridChannel;
    if (!channel) return;
    if (e.action === 'channelTap') { p.onWatch(channel.id); return; }
    if (e.action === 'watch' && (!web || !e.id)) { (p.onWatchFull ?? p.onWatch)(channel.id, e.id); return; }
    // A stale web hit must have no effects, including changing the preview selection.
    const exactProgramme = webActivation && e.id ? channel.programmes.find(p => p.id === e.id) : undefined;
    if (webActivation && e.id && !exactProgramme) return;
    const delta = e.startsAt !== undefined && p.model.startsAt !== undefined ? (e.startsAt - p.model.startsAt) / 60000 : 0;
    const previousDelta = origin.current !== undefined && p.model.startsAt !== undefined
      ? (origin.current - p.model.startsAt) / 60000 : 0;
    const moved = nativeCursorMoved({ channel: channel.id, minute: e.minute + delta, press: e.press },
      { channel: nativeChannel.current, minute: time.current + previousDelta });
    // A native surface may report the resting cursor before its programme row arrives.
    // The route already supplied the exact programme at that position.
    if (guideHandOffLandingReport(atHandOff.current, moved, e)) {
      if (!touch && e.focused !== false) navigation?.focused('guide-native-grid');
      return;
    }
    if (moved) {
      controller?.viewerActive();
      // A view that did not know its landing channel starts on another row by itself.
      if (channel.id !== nativeChannel.current && rowIndex.current.has(nativeChannel.current)) movedFrom.current = p.landing.handOff;
    }
    time.current = e.minute + delta;
    origin.current = p.model.startsAt;
    nativeChannel.current = channel.id;
    const retainedPress = e.press && Surface.retainWhileCovered;
    const runwayRow = androidTV && controller && p.model.startsAt !== undefined
      ? nativeTvConfirmedRow(controller.tvGuideRunways(), p.model.startsAt, e.channel, time.current) : undefined;
    const listing = runwayRow ?? channel;
    const programme = (webActivation ? exactProgramme
      : e.id ? listing.programmes.find(p => p.id === e.id) : programmeOverlapping(listing, time.current)) ?? null;
    if (e.id && !programme) return;
    if (e.action === 'options' || e.action === 'details' && p.landscapeRows) {
      if (programme) p.onTvOptions?.(guideRowById(p.rows, channel.id) ?? channel,
        guideClockProgramme(programme, guideClockEpoch(p.model)));
      return;
    }
    atHandOff.current = false;
    if (!retainedPress) p.onPreviewFocus(channel.id);
    if (!touch && e.focused !== false) navigation?.focused('guide-native-grid');
    if (retainedPress) {
      // The native cursor is already set. Let the action cover the guide
      // before its pending selection can mount a different preview.
      clearTimeout(selectionTimer.current);
      selectionTimer.current = undefined;
      pendingSelection.current = null;
      if (programme) p.onPress(channel, programme);
      else if (!touch && !web) p.onWatch(channel.id);
      return;
    }
    pendingSelection.current = { channel, programme };
    if (e.press || e.action === 'details') flushSelection();
    else { clearTimeout(selectionTimer.current); selectionTimer.current = setTimeout(flushSelection, 250); }
    if (e.press) { if (programme) p.onPress(channel, programme); else if (!touch && !web) p.onWatch(channel.id); }
  }, [navigation, flushSelection, androidTV, controller, directListings, Surface.retainWhileCovered, touch, web]);
  const onExit = useCallback(({ nativeEvent: e }: Parameters<NativeGuideProps['onExit']>[0]) => {
    if (Surface.retainWhileCovered && !latest.current.active) return;
    flushSelection();
    if (e.groups) { latest.current.onTvGroups?.(); return; }
    if (e.heldBack && latest.current.onTvHoldBack?.()) return;
    if (e.escape || e.heldBack) { navigation?.escape(); return; }
    if (e.navigation) { navigation?.top(); return; }
    tvFocused.current = false;
    if (!touch) navigation?.blurred('guide-native-grid'); if (e.toolbar) navigation?.toolbar();
  }, [navigation, flushSelection, touch]);
  return <View style={surfaceStyle} onLayout={event => setMeasuredWidth(event.nativeEvent.layout.width)}>
    <HeldBackSurface Surface={Surface} panelOpen={!touch && !!props.tvPanelOpen} holdBack={!!props.onTvHoldBack && !props.tvPanelOpen} holdBackOutside={!!props.onTvHoldBack && !props.tvPanelOpen && !!props.tvPreviewing} {...(web && { topInToolbar })} channels={channels} railRows={railRows} diagnostics={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'} style={android ? surfaceStyle : [surfaceStyle, { backgroundColor: look.page }]} data={data} subscribeData={deliverDirect && active ? subscribeData : undefined}
      subscribeVisibility={Surface.retainWhileCovered ? subscribeVisibility : undefined}
      onRevealed={Surface.acknowledgesReveal ? controller?.guideRevealed : undefined}
      restoreFocusRef={Surface.acknowledgesReveal ? restoreNativeFocus : undefined}
      groups={props.nativeGroups?.data} foldProgress={Surface.nativeFold ? props.phone?.nativeFoldProgress : undefined} selection={selection} command={placedCommand} active={active}
      onLayout={android && !touch && !web ? onNativeLayout : undefined} onWindow={onWindow} onProgramme={onProgramme} onExit={onExit} />
  </View>;
}
