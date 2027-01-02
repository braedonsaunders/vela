// The player chrome (widget `playerChrome`): drawn over the player view by the watch route,
// in the document's own colours and type (look.ts). The top bar names what is playing, the
// middle shows the spinner or an honest failure, the bottom bar holds the timeline and the
// controls with their menus, and the info card sits at the top right. It hides itself while
// playback runs untouched and comes back on any pointer, key or remote input.
import { FocusPressable as Pressable } from '../../focus';
import { memo, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Platform, StyleSheet, View, Text, type GestureResponderEvent, type LayoutChangeEvent, type PointerEvent } from 'react-native';
import { defaultPlaybackChoices, clampSeek, stepLandsLive, msg, second, type TitleVersions } from '@vela/core';
import { useAndroidMouse } from '../../android-pointer';
import { useHost } from '../../host';
import { BottomBar, TopBar, topFade, type Opened, type Reveal, type TickerToggle } from './bars';
import { usePlayerChrome, type CommandInput, type PlayerChromeState } from './context';
import { hidesPlayerCursor } from './cursor';
import { holdsChrome } from './hold';
import { useIdle } from './idle';
import { useScreenAwake } from './wake-lock';
import { initialMenus, reduceMenus } from './menu-stack';
import { watchBackAction } from './back-action';
import { SheetModal } from '../common/sheet-modal';
import { sheetReturnTarget } from '../common/sheet-focus';
import { INFO_BUTTON, infoAccess, restoreInfoFocus, rowInfoAllowed, rowInfoFromMove, type InfoInput, type InfoState } from './info-access';
import type { Focusable } from '../../escape';
import { viewerInterruptedReturnSince } from '../../route-focus';
import { focusPlayerButton } from './button';
import { picturePreferredFocus, PlayerRemoteContext, playerRemote, TimelineFocusClaim, type PlayerFocusReport } from './player-focus';
import { handOff, playerElsewhere, type HandOffEvent } from './hand-off';
import { InfoCard } from './info-card';
import { STATS_CLOSE, StatsOverlay } from './stats-overlay';
import { statsCardPlace } from './performance';
import { playbackInfoLayout } from './info-layout';
import { LiveDial, LiveNotice, useLiveWatchChrome } from './live';
import { liveRowHeight, TvLivePlayerPanels, TvLivePlayerRow, useTvLivePlayer } from './tv-live';
import { useShortcuts } from './keys';
import { togglePlayerFullscreen, usePlayerFullscreen } from './fullscreen';
import { usePlayerLook } from './look';
import { bottomBarPadding, bottomBarReach, phoneRowFit, skipPlacement } from './phone-layout';
import { chapterAt } from './chapters';
import { pausedAccessoryBounds, pausedAccessoryVisibility, pausedRailsEligible } from './paused-cast-model';
import { pausedTitle } from './paused-info-model';
import { PausedAccessoryRow } from './paused-rail';
import { hasPausedChapters, hasPausedPlayQueue, nextPausedTab, pausedRowKeyMove, pausedTabOrder, resolvePausedTab, type PausedCardTabKind, type PausedRowDirection, type PausedRowKeyState, type PausedTabKind } from './paused-rails-model';
import { belongs, present, raiseTransportLayer, seekPreviewOnSource, seekPreviewSource, type PlayerView } from './present';
import { withClock } from './snapshot-pace';
import { NO_CLICK, pictureClick, UNDO_AFTER_MS, type ClickMemory, type PlayCommand } from './picture-click';
import { engineWindow, fingerPress, NO_GESTURE, NO_TAP, pictureGesture, pictureTap, TAP_RUN_MS, tapReach, tapSide, type PictureGesture, type TapMemory, type TapSide } from './picture-tap';
import { PICTURE_TEST_ID, SCRUBBER_TEST_ID, setChannelFlip, type RemoteTimeline } from './remote-actions';
import { REMOTE_TRACE, traceRemoteEntry } from './remote-trace';
import { keepsStageOnReveal, stageInputFocusable, stageInputMounted, stageStillKept, timelineOnReveal } from './stage-input';
import { barBleeds, watchFrames, watchPictureBounds, watchWidth } from './fold-layout';
import { captionAuthoredSize, captionFontSize, captionTextHeightOverride, portraitCaptionMinimum, type CaptionInsets, type Snapshot } from '@vela/player-api';
import { CAPTION_MOVE_MS, captionInsets, captionColumns, captionsClear, statsCaptionRoom, topCaptionBoundary, moveCaptionInsets, type CaptionRect } from './caption-area';
import { Status, type Failed } from './status';
import { statusLayout } from './status-layout';
import { pictureProgress, PICTURE_PROGRESS_MS } from './picture-progress';
import { slowStartMessage, START_WAIT_MS } from './start-failure';
import { SkipButton } from './skip';
import { playbackSkip } from './skip-model';
import { UpNextCard } from './up-next-card';
import { useUpNext } from './up-next';
import { END_WATCH_INITIAL, endReturnTitle, upNextDue, upNextEnd, upNextEnded, upNextStart, upNextTimeLeftMs, watchEnd } from './up-next-model';
import { useVela, useVelaState } from '@vela/core/react';
import { VersionsSheet } from '../title-actions';
import { PlayerOverlays, usePlayerSurfaces } from '../../surfaces/player';
import { focusReminder, useReminderRemote } from '../../surfaces/reminder-notice';
import { PlayerToasts, takeToastKey } from '../../surfaces/toasts';
import { guidedTvFocus, isTvFocus, isTvFormFactor, lastInput, modalFocus, playerFocusHost, playerHoldsPressFocus, reportsFocusMoves, reportsPressFocus, subscribeFocusMoves, systemTvFocus, type FocusMove, type FocusTargetRef } from '../../tv-focus';
import type { SeekReason } from '@vela/protocol/types';

const sameRect = (a: CaptionRect | null | undefined, b: CaptionRect | null) =>
  a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom);
const noReport = () => null;

/** After Back to live on a return to the foreground, the play (the view takes one command a render). */
const RETURN_PLAY_MS = 300;

/** Rapid steps add up from the last target, not from a position the engine has yet to report. */
const STEP_MEMORY_MS = 1500;
/** A mouse or trackpad drives the web page: clicks on the picture play and pause. Touch screens
 * keep tap-to-show-the-controls. */
const POINTER_CLICKS = Platform.OS === 'web' && typeof window !== 'undefined'
  && typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** Callbacks that keep their identity across redraws and call the latest closure: the controls skip a
 * redraw that only moved the clock (bars.tsx sameControls), which a new callback each time would defeat. */
function useSteady<T extends Record<string, (...args: never[]) => unknown>>(handlers: T): T {
  const latest = useRef(handlers);
  latest.current = handlers;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => Object.fromEntries(Object.keys(handlers).map(key =>
    [key, (...args: never[]) => latest.current[key]!(...args)])) as T, []);
}

/** Draws nothing outside a watch route (the route provides the chrome's state). */
export function PlayerChrome() {
  return <WatchPlayerChrome />;
}

interface ChromeProps {
  onCaptionInsets?(value: CaptionInsets): void;
  onCursorHidden?(hidden: boolean): void;
}

export const WatchPlayerChrome = memo(function WatchPlayerChrome({ onCaptionInsets, onCursorHidden }: ChromeProps) {
  const state = usePlayerChrome();
  return state ? <Chrome state={state} onCaptionInsets={onCaptionInsets} onCursorHidden={onCursorHidden} /> : null;
});

/** What stops playback, in the viewer's words: a start the server refused, or the engine's failure. */
function failureOf(state: PlayerChromeState, view: PlayerView): Failed | null {
  if (state.startFailure) {
    const message = state.startFailure.capacity ? msg('player.capacity') : state.startFailure.message;
    return { ...state.startFailure, message };
  }
  if (state.failure && !state.failure.recoverable) return { message: state.failure.message, capacity: false };
  if (view.state === 'failed') return { message: view.reason || msg('ui.playbackCouldnTBeStarted'), capacity: false };
  return null;
}

function waitingLabel(view: PlayerView): string {
  if (view.state === 'recovering') return msg('ui.findingAWayForward');
  if (view.state === 'loading' || view.state === 'idle') return msg('ui.preparingYourScreening');
  return msg('ui.buildingALittleBreathingRoom');
}

function Chrome({ state, onCaptionInsets, onCursorHidden }: ChromeProps & { state: PlayerChromeState }) {
  const look = usePlayerLook();
  const vela = useVela();
  const { viewport, pointerEvents, env } = useHost();
  // A chrome that rested had its clock drawn only every few seconds (session.ts): back up, it shows the
  // engine's latest clock at once (the facts, unchanged, are the drawn report's).
  const latest = state.latestSnapshot?.();
  const latestReport = state.latestSnapshot ?? noReport;
  const snapshot = latest && state.snapshot && latest !== state.snapshot && belongs(latest, state.plan)
    && Math.abs(latest.position - state.snapshot.position) > 1.5 ? withClock(state.snapshot, latest, true) : state.snapshot;
  const [panel, setPanel] = useState<InfoState>(null);
  const info = !!panel;
  const closeRef = useRef<Focusable>(null);
  const rowOrigin = useRef<{ id: string }>(undefined);
  const rowControls = useRef(new Set<string>());
  const closeButton = useRef<Focusable>(null);
  const rowRecoveryFrame = useRef<number>(undefined);
  const [infoPresented, setInfoPresented] = useState(false);
  const returnFocus = useRef<string>(undefined);
  // An open menu, Up Next or shown pinned stats take Escape before full screen does (keys.ts), in that order.
  const escapeFirst = useRef(false);
  // Closing the card with its X focused (its own press, Back or Escape) hands focus to the bar's Close while
  // the bar stands; with the controls at rest nothing visible could take it, so focus is left alone.
  const statsCloseFocused = useRef(false);
  const statsCloseReturn = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!reportsFocusMoves()) return;
    // Directional moves also arrive on hosts where the native focus engine consumes the key.
    return subscribeFocusMoves(() => { statsCloseReturn.current = null; });
  }, []);
  const leaveStats = useRef(() => {});
  const fullscreen = usePlayerFullscreen(state.routeFocused !== false && !info, escapeFirst);
  const view = useMemo(() => {
    const playback = present(state.plan, snapshot, state.sound, state.restoringVersionCursor, state.automaticPath, state.heldPaused);
    return {
      ...playback,
      audioShaping: state.audioShaping,
      pip: state.pipSupported ?? playback.pip,
      fullscreen: fullscreen.available || playback.fullscreen,
      fullscreenActive: fullscreen.active,
    };
  }, [state.plan, snapshot, state.sound, state.audioShaping, state.restoringVersionCursor, state.automaticPath, state.heldPaused, state.pipSupported, fullscreen.available, fullscreen.active]);
  const toggleFullscreen = () => {
    if (fullscreen.available) togglePlayerFullscreen();
    else if (view.fullscreen) state.send({ type: 'fullscreen' });
  };
  const [{ stack, dialogShown, dialogKey }, dispatchMenu] = useReducer(reduceMenus, initialMenus);
  const opened = stack.menu;
  const closeMenu = () => dispatchMenu({ open: null });
  const popMenu = (source: 'dialog' | 'route' | 'button' = 'button') => dispatchMenu(source);
  useLayoutEffect(() => {
    const target = stack.focus;
    if (stack.menu || !target) return;
    const restore = () => focusPlayerButton(target) || focusPlayerButton('player-more-button');
    if (!isTvFocus()) {
      restore();
      return;
    }
    // A separate window may leave the opener focused. Its old focus event
    // cannot confirm delivery of a request made while the dialog dismisses.
    const previousFocus = rowOrigin.current;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const retry = () => {
      // Stop on a fresh focus event, including a move to another control.
      if (attempts && rowOrigin.current && rowOrigin.current !== previousFocus) return;
      restore();
      if (++attempts < 5) timer = setTimeout(retry, 80);
    };
    timer = setTimeout(retry, 32);
    return () => clearTimeout(timer);
  }, [stack]);
  const [infoSourceHeight, setInfoSourceHeight] = useState<number>();
  const [infoBounds, setInfoBounds] = useState<CaptionRect>();
  const [statsBounds, setStatsBounds] = useState<CaptionRect>();
  const [toastBounds, setToastBounds] = useState<CaptionRect | null>(null);
  const [skipSize, setSkipSize] = useState<{ width: number; height: number }>();
  const [noticeBounds, setNoticeBounds] = useState<CaptionRect | null>(null);
  const [overlayCorners, setOverlayCorners] = useState<{ topLeft?: CaptionRect | null; topRight?: CaptionRect | null }>({});
  const [active, setActive] = useState(false);
  const [previewClearance, setPreviewClearance] = useState(0);
  const [settlingSeek, setSettlingSeek] = useState(false);
  const seekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(seekTimer.current), []);
  /** The top bar's measured height (fade included), and the bottom bar's controls' (without its fade and padding). */
  const [topBarHeight, setTopBarHeight] = useState(0);
  const [barControls, setBarControls] = useState(0);
  const [rowHeight, setRowHeight] = useState(0);
  const [menuLayout, setMenuLayout] = useState<{ menu: Opened; width: number; height: number }>();
  const captionCurrent = useRef<CaptionInsets | null>(null);
  /** What a hidden chrome focuses when it comes up (TV): the play toggle, or the timeline after a
   * step from the remote, so that the next side presses keep stepping. */
  const [reveal, setReveal] = useState<Reveal>('toggle');
  /** The bar is up only because the viewer changed channel (remote-actions.ts ChannelFlip):
   * the object is the shortcuts' copy, the state is this chrome's, so the bar can hold
   * focus on the picture while it stands. It survives the tune itself (a new session of
   * the same watch), and ends with any other press or with the bar. */
  const [channelFlip] = useState(() => ({ active: false }));
  const [flipActive, setFlipActive] = useState(false);
  const endChannelFlip = () => {
    if (!channelFlip.active) return;
    channelFlip.active = false;
    setFlipActive(false);
  };
  /** The picture's input view kept through a timeline reveal until focus has left it (stage-input.ts). */
  const [stageKept, setStageKept] = useState(false);
  const lastStep = useRef<{ seconds: number; at: number; source: string } | null>(null);
  const lastClick = useRef<ClickMemory>(NO_CLICK);
  /** A double click's undo, waiting behind its full-screen command (picture-click.ts). */
  const pendingUndo = useRef<{ command: PlayCommand; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** Cancels a waiting undo and returns it: the caller's own play or pause takes its place. */
  const takeUndo = (): PlayCommand | null => {
    const pending = pendingUndo.current;
    if (!pending) return null;
    clearTimeout(pending.timer);
    pendingUndo.current = null;
    return pending.command;
  };
  useEffect(() => () => { if (pendingUndo.current) clearTimeout(pendingUndo.current.timer); }, []);
  const lastTap = useRef<TapMemory>(NO_TAP);
  /** When a control, a menu or a scrub was last touched, or the title or session changed: a run of
   * picture taps never reaches across it (picture-tap.ts). */
  const interruptedAt = useRef(Number.NEGATIVE_INFINITY);
  const interrupt = () => { interruptedAt.current = Date.now(); };
  /** A touch on the picture, a control or an overlay ends the flip, as any press does. */
  const touchInterrupt = () => { endChannelFlip(); interrupt(); };
  /** What the picture's pointer events have said of the press under way (picture-tap.ts). */
  const gesture = useRef<PictureGesture>(NO_GESTURE);
  const pictureDown = (event: PointerEvent) => { gesture.current = pictureGesture(gesture.current, 'down', event.nativeEvent, Date.now()); };
  const pictureUp = (event: PointerEvent) => { gesture.current = pictureGesture(gesture.current, 'up', event.nativeEvent, Date.now()); };
  const pictureCancel = (event: PointerEvent) => { gesture.current = pictureGesture(gesture.current, 'cancel', event.nativeEvent, Date.now()); };
  const androidMouse = useAndroidMouse();
  /** What a double tap's run has stepped, shown over the half it was tapped in until the run ends (picture-tap.ts). */
  const [tapped, setTapped] = useState<{ side: TapSide; seconds: number } | null>(null);
  useEffect(() => {
    if (!tapped) return;
    const timer = setTimeout(() => setTapped(null), TAP_RUN_MS);
    return () => clearTimeout(timer);
  }, [tapped]);

  const sessionId = state.plan?.sessionId ?? '';
  const watching = `${state.target?.kind}:${state.target?.id}:${sessionId}`;
  const [retryCount, setRetryCount] = useState(0);
  // A watchdog can replace the session before a picture ever arrives. It is still the same wait.
  const startAttempt = `${state.target?.kind}:${state.target?.id}:${retryCount}:${state.startVersion?.selected ?? ''}`;
  const playedSession = useRef('');
  const presentedAttempt = useRef('');
  const progress = useRef<{ attempt: string; snapshot: Snapshot | null; advancedAt: number }>({
    attempt: '', snapshot: null, advancedAt: -Infinity,
  });
  const current = belongs(state.snapshot, state.plan) ? state.snapshot : null;
  if (current !== progress.current.snapshot || startAttempt !== progress.current.attempt) {
    const previous = progress.current.attempt === startAttempt ? progress.current.snapshot : null;
    progress.current = {
      attempt: startAttempt, snapshot: current,
      advancedAt: pictureProgress(previous, current, progress.current.advancedAt, Date.now()),
    };
  }
  const [, refreshWaiting] = useState(0);
  const pictureUntil = progress.current.advancedAt + PICTURE_PROGRESS_MS;
  const pictureMoving = Date.now() < pictureUntil;
  useEffect(() => {
    if (!view.waiting || !pictureMoving) return;
    const timer = setTimeout(() => refreshWaiting(n => n + 1), Math.max(0, pictureUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [view.waiting, pictureMoving, pictureUntil]);
  const audioOnly = state.plan?.media === 'audio' || current?.audioOnlyOutput;
  const cleanStart = !view.waiting && (view.playing || view.state === 'paused') &&
    (audioOnly || current?.videoPresented === undefined || (view.state === 'paused' && current.videoPresented));
  if (pictureMoving || cleanStart) {
    playedSession.current = watching;
    presentedAttempt.current = startAttempt;
  }
  const [slowAttempt, setSlowAttempt] = useState('');
  const [startVersions, setStartVersions] = useState<{
    attempt: string; loading?: boolean; data?: TitleVersions; open?: boolean; message?: string;
  }>();
  const failure = failureOf(state, view);
  const awaitingStart = presentedAttempt.current !== startAttempt && !failure && !state.retrying
    && !state.pendingVersionId && !state.restoringVersionCursor && !state.plan?.sourceFailure && !view.ended;
  useEffect(() => {
    if (!awaitingStart) return;
    const timer = setTimeout(() => setSlowAttempt(startAttempt), START_WAIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingStart, startAttempt]);
  const slowStart = awaitingStart && slowAttempt === startAttempt;
  const currentStartVersions = startVersions?.attempt === startAttempt ? startVersions : undefined;
  const failed = failure ? { ...failure, message: currentStartVersions?.message || failure.message }
    : state.reconnectingPicture ? { reconnectingPicture: true, message: '', capacity: false }
    : slowStart && opened !== 'quality' ? {
      slowStart: true, message: currentStartVersions?.message || slowStartMessage(state.plan), capacity: false,
    } : null;
  const blocked = !state.plan || view.ended || !!failed;
  const [liveSeek, setLiveSeek] = useState<{ sessionId: string; generation: number; seconds?: number } | null>(null);
  const seeking = liveSeek != null && liveSeek.sessionId === state.plan?.sessionId && !failed;
  useEffect(() => {
    if (!liveSeek) return;
    const snapshot = state.snapshot;
    const settled = snapshot && snapshot.seekGeneration > liveSeek.generation && !snapshot.waiting
      && (liveSeek.seconds === undefined ? snapshot.state === 'playing' : Math.abs(snapshot.position - liveSeek.seconds) < 3);
    if (!seeking || settled || state.actionError) setLiveSeek(null);
  }, [liveSeek, seeking, state.snapshot, state.actionError]);
  useEffect(() => {
    if (!liveSeek) return;
    const timer = setTimeout(() => setLiveSeek(null), 12_000);
    return () => clearTimeout(timer);
  }, [liveSeek]);
  const waiting = !failed && !slowStart && !seeking && (!state.plan || (view.waiting && !pictureMoving && !state.localSeekInProgress));
  const sendLive = (command: CommandInput) => {
    const plan = state.plan;
    if (command.type === 'catchUp' && (plan?.live?.timeshift || plan?.live?.mode === 'startOver'))
      setLiveSeek({ sessionId: plan.sessionId, generation: plan.seekGeneration });
    state.send(command);
  };
  const live = useLiveWatchChrome(state.plan, snapshot, state.target, sendLive, seeking ? liveSeek.seconds : undefined, seeking);
  const liveRemote = useTvLivePlayer(live.channelId,
    live.live && !live.archive && live.canZap && !failed && state.routeFocused !== false);
  // A watch that stops being a zappable live channel (a film, an archive programme,
  // multiview taking over) never holds the flip; the tune to a new channel keeps it.
  useEffect(() => { if (!live.live || live.archive) endChannelFlip(); }, [live.live, live.archive]);
  // A channel back in the foreground goes to the live edge and plays (session.ts, returnedLive).
  const returnedLive = state.returnedLive ?? 0;
  useEffect(() => {
    if (!returnedLive || !live.live || live.archive) return;
    live.backToLive();
    // The engine paused as the app left; a play that finds it playing changes nothing.
    const timer = setTimeout(() => state.send({ type: 'play' }), RETURN_PLAY_MS);
    return () => clearTimeout(timer);
  }, [returnedLive]);
  // Plugin overlays and toasts (docs/plugin-screens.md: Surfaces), where the app draws them.
  const liveEvent = useVelaState(s => s.playback.liveEvent);
  // This player's own focus requests and Back hand-off window, bound to its scope token (player-focus.ts):
  // created as it mounts, so its press facts are heard from then on. Outcomes go to its hand-off (below).
  const scopeToken = useId();
  const reportFocus = useRef<PlayerFocusReport | null>(null);
  const [remote] = useState(() => playerRemote(scopeToken, (target, outcome, reason) => reportFocus.current?.(target, outcome, reason)));
  // Next episode keeps this chrome: no run of taps, its badge or a quick step's target carries into
  // another title or session.
  useEffect(() => {
    interrupt();
    lastStep.current = null;
    setTapped(null);
    remote.steps.reset();
  }, [watching]);
  // A focus hand-off to the picture is running (hand-off.ts): the chrome does not idle out meanwhile.
  const [hiding, setHiding] = useState(false);
  const hidingRef = useRef(false);
  const reminder = useReminderRemote();
  const idle = useIdle(holdsChrome({
    state: view.state, started: playedSession.current === watching,
    panelOpen: opened !== null || info, active: active || hiding, failed: !!failed,
  }), remote.steps, reminder.yielded, !!liveRemote.panel);
  const requestStartVersions = (id: string) => {
    if (currentStartVersions?.loading) return;
    setStartVersions({ attempt: startAttempt, loading: true, message: msg('player.start.loadingVersions') });
    void vela.catalogue.titleVersions(id).then(data => {
      setStartVersions(previous => previous?.attempt !== startAttempt ? previous : data && data.versions.length > 1
        ? { attempt: startAttempt, data, open: true }
        : { attempt: startAttempt, message: msg('player.start.noVersions') });
    }).catch(() => {
      setStartVersions(previous => previous?.attempt !== startAttempt ? previous
        : { attempt: startAttempt, message: msg('player.start.versionsUnavailable') });
    });
  };
  const chooseStartVersion = !failed || failed.capacity || failed.unreleased || failed.serverNeedsUpdating ? undefined : failed.versionUnavailable && state.target && state.startVersion
    ? () => requestStartVersions(state.target!.id)
    : (state.plan?.versions?.length ?? 0) > 1 ? () => {
    state.refreshVersions?.();
    dispatchMenu({ open: 'quality' });
    idle.wake();
  } : !state.plan && state.target && state.startVersion
    ? () => requestStartVersions(state.target!.id) : undefined;
  const failureAction = <Args extends unknown[],>(action?: (...args: Args) => void) =>
    action && ((...args: Args) => {
      if (failed && !failed.reconnectingPicture && state.target?.kind === 'channel') vela.playback.cancelSilentSource(state.target.id);
      action(...args);
    });
  useEffect(() => {
    if (failure?.versionUnavailable) closeMenu();
  }, [failure?.versionUnavailable]);
  // A menu opening or closing, the player's own quality offer included, ends a run of picture taps.
  useEffect(interrupt, [opened]);
  const chromeUp = idle.visible || !!failed;
  leaveStats.current = () => {
    const handOn = statsCloseFocused.current && chromeUp;
    statsCloseFocused.current = false;
    state.pinStats?.(false);
    if (handOn) focusPlayerButton('player-close');
  };
  // Out of sight, the chrome draws nothing from the clock but a skip button or the end (session.ts).
  const quiet = !chromeUp && !info && opened === null;
  const { chromeQuiet } = state;
  useEffect(() => { chromeQuiet?.(quiet); }, [chromeQuiet, quiet]);
  useEffect(() => () => chromeQuiet?.(false), [chromeQuiet]);
  const surfaces = usePlayerSurfaces({
    channelId: live.live ? live.channelId : '', eventId: live.live ? liveEvent?.id ?? '' : '', feed: live.live ? liveEvent?.feed : undefined,
    kind: live.live ? 'channel' : live.archive ? 'programme' : 'title', titleId: !live.live && !live.archive ? state.target?.id : undefined,
    chrome: chromeUp, behindSeconds: live.behindSeconds, pictureAt: live.pictureAt,
  });
  // A `toggle` overlay's switch is the chrome's ticker button (the others are in the subtitles menu).
  const toggleSwitch = surfaces.switches.find(s => s.button);
  const overlay: TickerToggle = useMemo(() => ({ available: !!toggleSwitch, ticker: toggleSwitch?.on ?? false,
    toggleTicker: () => toggleSwitch?.toggle(), label: toggleSwitch?.label ?? '' }), [toggleSwitch]);
  // No screensaver or display sleep over a playing film (web and desktop; native players hold it themselves).
  useScreenAwake(view.playing);
  const { send } = state;
  // A multipart source can end before the plan's full episode timeline does.
  const duration = state.plan?.durationSeconds || view.duration;
  // Stepped on every report, Up Next deferred or not, so the end reads the same whichever end arrives first.
  const server = state.plan?.state === 'ended';
  const endWatch = useRef(END_WATCH_INITIAL);
  const watch = watchEnd(endWatch.current, { sessionId: state.plan?.sessionId ?? '', server, state: view.state,
    position: view.position, duration, engineDuration: view.duration });
  useLayoutEffect(() => { endWatch.current = watch; }, [watch]);
  const ended = upNextEnded(watch, state.sessionCompleted === true);
  const choices = state.playbackChoices ?? defaultPlaybackChoices;
  // One end for a card without tail credits: where it starts and the time it counts down.
  const upNextEndSeconds = upNextEnd({ sessionId: state.plan?.sessionId ?? '', duration, engineDuration: view.duration });
  const start = upNextStart(state.plan?.markers, duration, choices.upNextSeconds, upNextEndSeconds);
  const upNextSource = upNextDue(start, state.plan?.markers, view.position);
  const autoplayEligible = !!state.autoplay?.enabled && state.routeFocused !== false && !failed && !!state.plan
    && !state.autoplaySleepEnded && (!state.sleep || state.sleep.value.mode === 'off')
    && !live.live && !live.archive;
  const playbackBusy = active || settlingSeek || opened !== null || info || snapshot?.seekTarget != null;
  const upNext = useUpNext({
    titleId: state.target?.id ?? '',
    next: state.nextEpisode ?? null,
    eligible: autoplayEligible,
    busy: playbackBusy,
    startSource: upNextSource,
    // A fallback countdown is the time left, read from the position once the card is due.
    endInMs: snapshot?.seekTarget != null ? null : upNextTimeLeftMs(upNextSource, upNextEndSeconds, view.position),
    rate: view.speed,
    end: upNextEndSeconds,
    landedSeeks: state.landedSeeks,
    // Playing after the server ended the session (a Play, or a host resuming) does not count down the credits.
    playing: view.playing && !view.waiting && !server,
    ended,
    countdownMs: choices.upNextSeconds * 1000,
    promptAfter: state.autoplay?.promptAfter ?? 3,
    pause: () => send({ type: 'pause' }),
    resume: () => send({ type: 'play' }),
  });
  const endReturn = state.endReturn;
  const returnTitle = endReturn && endReturnTitle({
    title: endReturn.title,
    ended,
    excluded: !state.plan || state.routeFocused === false || !upNext.foreground || !!failed
      || view.state === 'failed' || state.target?.kind !== 'title' || !!state.disc || !!live.live || !!live.archive
      || state.plan.media === 'audio' || state.plan.purpose === 'preview',
    nextPending: upNext.pending || (autoplayEligible && !endReturn.nextKnown),
  });
  const openAfterEnd = useSteady({ open: (titleId: string, sessionId: string) => endReturn?.open(titleId, sessionId) }).open;
  const endSessionId = state.plan?.sessionId;
  useEffect(() => {
    if (!returnTitle || !endSessionId) return;
    const timer = setTimeout(() => openAfterEnd(returnTitle, endSessionId), 1000);
    return () => clearTimeout(timer);
  }, [returnTitle, endSessionId, openAfterEnd]);

  const card = upNext.card;
  const showUpNext = !!card;
  const [upNextBounds, setUpNextBounds] = useState<CaptionRect | null>(null);
  // Pinned stats stand aside (still pinned) for Info, a menu, Up Next or a failure, and while toasts leave no
  // room for them below; never on a disc's menus.
  const topNotice = !!(state.liveRecoveryNotice || state.versionMessage || state.qualityNotice) && !failed;
  const [statsCrowded, setStatsCrowded] = useState(false);
  const statsEligible = !!state.statsPinned && !state.disc && !info && opened === null && !showUpNext && !failed
    && state.routeFocused !== false;
  // A crowded card must keep sampling and measuring so it can shrink back into the space. It shows only once
  // the captions have been given the room it needs, so a cue is never under it.
  const statsWanted = statsEligible && !statsCrowded;
  const [statsClear, setStatsClear] = useState(false);
  const statsReveal = useRef({ clear: false, frame: 0 });
  // Hide at once when the captions lose the card's room. When they have it, the renderer draws them on its own
  // next frame, so the card appears on the frame after that.
  const markStatsClear = (clear: boolean) => {
    const reveal = statsReveal.current;
    if (!clear) {
      if (!reveal.clear && !reveal.frame) return;
      cancelAnimationFrame(reveal.frame);
      reveal.frame = 0;
      reveal.clear = false;
      setStatsClear(false);
      return;
    }
    if (reveal.clear || reveal.frame) return;
    reveal.frame = requestAnimationFrame(() => {
      reveal.frame = requestAnimationFrame(() => {
        reveal.frame = 0;
        reveal.clear = true;
        setStatsClear(true);
      });
    });
  };
  useEffect(() => () => {
    cancelAnimationFrame(statsReveal.current.frame);
    statsReveal.current.frame = 0;
  }, []);
  // With no captions there is nothing to wait for.
  const statsShown = statsWanted && (statsClear || !onCaptionInsets || !view.subtitleId);
  escapeFirst.current = statsShown || opened !== null || showUpNext;
  // The X is gone or display-only now: it no longer holds focus. If the card is only waiting for captions to
  // move, the X takes focus back when it returns.
  if (!statsShown || !chromeUp) {
    if (statsCloseFocused.current && chromeUp && statsWanted) statsCloseReturn.current = Date.now();
    statsCloseFocused.current = false;
  }
  if (!statsWanted || !chromeUp) statsCloseReturn.current = null;
  useEffect(() => {
    const hiddenAt = statsCloseReturn.current;
    if (!statsShown || !chromeUp || hiddenAt === null) return;
    statsCloseReturn.current = null;
    if (viewerInterruptedReturnSince(hiddenAt)) return;
    const active = globalThis.document?.activeElement;
    // Leave focus that has since moved to another control where it is.
    if (!active || active === globalThis.document.body) focusPlayerButton(STATS_CLOSE);
  }, [statsShown, chromeUp]);
  const cursorHidden = hidesPlayerCursor({
    playing: view.playing, chromeUp, menuOpen: opened !== null,
    sheetOpen: info || showUpNext, failed: !!failed || !!state.actionError,
  });
  useLayoutEffect(() => {
    onCursorHidden?.(cursorHidden);
  }, [onCursorHidden, cursorHidden]);
  useLayoutEffect(() => () => onCursorHidden?.(false), [onCursorHidden]);
  const goNext = useSteady({ play: upNext.manualAdvance }).play;
  const manualNext = useMemo(() => state.nextEpisode ? { ...state.nextEpisode, play: goNext } : null, [state.nextEpisode, goNext]);
  const controlsState = useMemo(() => ({ ...state, nextEpisode: manualNext }), [state, manualNext]);
  const dismissUpNext = () => {
    card?.dismiss();
    idle.wake();
  };

  // A channel's rewind window bounds every seek; one that reaches the live edge goes back to live.
  const rewind = live.live && live.window?.seekable ? live.window : null;
  const seekSource = seekPreviewSource(state.plan);
  const seek = (seconds: number, toLive = !!rewind && seconds >= rewind.edge - 0.5, viewer = true, bufferedStep = false, reason: SeekReason = 'timeline') => {
    if (rewind) {
      if (!live.archive && toLive) {
        lastStep.current = null;
        live.backToLive();
        return;
      }
      seconds = clampSeek(rewind, seconds);
      live.leftLive();
      if (state.plan) setLiveSeek({ sessionId: state.plan.sessionId, generation: state.plan.seekGeneration, seconds });
    }
    if (viewer) upNext.activity();
    if (state.nextEpisode) {
      clearTimeout(seekTimer.current);
      setSettlingSeek(true);
      seekTimer.current = setTimeout(() => setSettlingSeek(false), STEP_MEMORY_MS);
    }
    lastStep.current = { seconds, at: Date.now(), source: seekSource };
    send({ type: 'seek', seconds, bufferedStep, reason });
  };
  const recentStep = () => {
    const step = seekPreviewOnSource(lastStep.current, seekSource);
    return step && Date.now() - step.at < STEP_MEMORY_MS ? step.seconds : null;
  };
  // Where the picture is now: a resting chrome draws its clock only every few seconds (session.ts), so a step
  // taken from it counts from the engine's latest report, not from the last drawn one.
  const currentPosition = () => {
    const latest = state.latestSnapshot?.();
    return latest && belongs(latest, state.plan) ? latest.seekTarget ?? latest.position : view.position;
  };
  /** Where a step lands: from the last target while steps come quickly, kept within the film or the rewind window. */
  const stepTarget = (delta: number) => {
    const from = recentStep() ?? (rewind ? rewind.position : currentPosition());
    const limit = rewind ? rewind.edge : view.duration > 0 ? view.duration : Number.POSITIVE_INFINITY;
    const toLive = !!rewind && stepLandsLive({ edge: rewind.edge, position: from }, delta);
    return { from, to: Math.max(rewind ? rewind.start : 0, Math.min(limit, from + delta)), toLive };
  };
  const seekBy = (delta: number) => {
    if (blocked) return;
    const { to, toLive } = stepTarget(delta);
    seek(to, toLive, true, true, 'step');
  };
  /** How far a double tap's step would move the picture (picture-tap.ts). */
  const stepReach = (delta: number) => tapReach(delta, {
    blocked, live: live.live, archive: !!live.archive, window: rewind, engineWindow: engineWindow(state.snapshot?.live),
    duration: view.duration, ...stepTarget(delta),
  });
  const toggle = (menu: Exclude<Opened, null>, from?: string) => {
    // One version read per opening of the quality menu, never a poll while it stands open.
    if (menu === 'quality' && opened !== 'quality') state.refreshVersions?.();
    dispatchMenu({ toggle: menu, from });
  };
  useLayoutEffect(() => {
    setPanel(null);
    returnFocus.current = undefined;
  }, [watching, !!failed, state.routeFocused, showUpNext]);
  useLayoutEffect(() => () => {
    if (rowRecoveryFrame.current !== undefined) cancelAnimationFrame(rowRecoveryFrame.current);
  }, []);
  const handleInfo = (event: Parameters<typeof infoAccess>[1]) => {
    const next = infoAccess(panel, event);
    if (!next.consumed || showUpNext || failed || state.routeFocused === false) return;
    if (next.state) setInfoPresented(true);
    returnFocus.current = next.state?.returnFocus ?? next.returnFocus;
    closeMenu();
    setPanel(next.state);
  };
  const openInfo = (input: InfoInput) => handleInfo({ type: 'activate', input });
  const rowInfoAvailable = !liveRemote.active && rowInfoAllowed({ visible: idle.visible, presented: infoPresented || !!opened, upNext: showUpNext, failed: !!failed, active: state.routeFocused !== false });
  const openRowInfo = (opener: string) => handleInfo({ type: 'activate', input: 'remote', opener });
  const enterRowInfo = (move: FocusMove) => {
    const opener = rowInfoFromMove(move, {
      supported: isTvFormFactor() && (!isTvFocus() || reportsFocusMoves()),
      available: rowInfoAvailable, origin: rowOrigin.current?.id, controls: rowControls.current,
    });
    if (!opener) return false;
    openRowInfo(opener);
    return true;
  };
  const recoverRowInfo = (id: string | undefined) => {
    if (rowRecoveryFrame.current !== undefined || state.routeFocused === false) return;
    if (!idle.visible) idle.wake();
    rowRecoveryFrame.current = requestAnimationFrame(() => steady.restoreRowInfo(id));
  };
  const restoreRowInfo = (id: string | undefined) => {
    rowRecoveryFrame.current = undefined;
    // An open native menu owns focus through its modal and focus guide.
    if (state.routeFocused === false || opened) return;
    if (showUpNext) focusPlayerButton('player-up-next-play');
    else if (failed) focusPlayerButton('player-close');
    else if (info) closeRef.current?.requestTVFocus?.();
    else if (infoPresented) returnFocus.current ??= id;
    else restoreInfoFocus(focusPlayerButton, id);
  };
  const toggleInfo = () => handleInfo({ type: 'shortcut' });
  const closeInfo = () => handleInfo({ type: 'close' });
  // While a double click's undo waits, the picture is about to be back as it was before the double
  // click: a toggle starts from there, and an explicit play or pause is sent even when the view
  // already reads that way, since the undo it replaces would have changed it.
  const togglePlay = () => {
    if (card?.prompt) { card.play(); return; }
    const undo = takeUndo();
    const playing = undo ? undo === 'play' : view.running;
    if (playing) live.leftLive();
    if (!view.ended && state.plan) send({ type: playing ? 'pause' : 'play' });
  };
  const play = () => {
    if (card?.prompt) { card.play(); return; }
    const undone = takeUndo() !== null;
    if (!view.ended && state.plan && (undone || !view.running)) send({ type: 'play' });
  };
  const pause = () => {
    const undone = takeUndo() !== null;
    live.leftLive();
    if (state.plan && (undone || view.running)) send({ type: 'pause' });
  };

  const timelineFacts = { blocked, live: live.live, liveSeekable: !!live.window?.seekable, duration: view.duration };
  // A TV system's own focus reaches the timeline from beside it. On the web the nearest control is measured
  // from the middle of so wide a bar, which the row above it wins.
  const enterTimeline = () => {
    if (isTvFocus()) return false;
    const bar = globalThis.document?.querySelector<HTMLElement>(`[data-testid="${SCRUBBER_TEST_ID}"]`);
    bar?.focus();
    return !!bar;
  };
  const wake = (focus?: Reveal) => {
    if (focus) setReveal(focus);
    if (keepsStageOnReveal(focus, {
      visible: idle.visible, systemFocus: systemTvFocus(), pressFocus: reportsPressFocus(), holdsPressFocus: playerHoldsPressFocus(),
      timelineReady: timelineOnReveal(timelineFacts),
    })) setStageKept(true);
    idle.wake();
  };
  // A chrome brought up by anything else (a press up or down, a pause) comes up on the toggle.
  useEffect(() => {
    if (!idle.visible) {
      setReveal('toggle');
      setStageKept(false);
    }
  }, [idle.visible]);

  // Back claims the picture through this player's requests on every host; the host's adapter grants it and
  // does the focusing. On a host that reports remote presses (Apple TV) the controls stay mounted and
  // focusable while the picture's input mounts and asks for focus through the guarded request
  // (focus-request.ts); they hide once it is granted, so a press that began on a control ends there instead
  // of being cancelled by its control going away. The picture asks once it is laid out (a request before
  // the native view exists is rejected), or at once when it already is. Elsewhere the request is granted at
  // once and the controls hide in the same step; the picture takes its preferred focus as it mounts (below),
  // as before. The decisions are hand-off.ts's; this carries them out.
  const [focusOwner] = useState(() => ({}));
  // While flipping, the picture is claimed through the same guarded requests as a
  // Back hand-off: a host that moves focus into the bar by itself as it appears is
  // asked for the picture instead, and a claim declined mid-press asks again on its
  // end. The claim is let go the moment the flip ends.
  const [flipFocusOwner] = useState(() => ({}));
  const pictureRef = useRef<Focusable>(null);
  /** The channel and group panels keep the remote until they close: nothing behind them may ask for focus. */
  const panelHasRemote = !!liveRemote.panel;
  useEffect(() => {
    if (!flipActive || panelHasRemote) return;
    remote.requests.claim(PICTURE_TEST_ID, pictureRef.current, flipFocusOwner);
    return () => remote.requests.release(flipFocusOwner, 'flip-ended');
  }, [flipActive, panelHasRemote, remote, flipFocusOwner]);
  const pictureLaidOut = useRef(false);
  const pictureFocused = useRef(false);
  const timelineRef = useRef<FocusTargetRef | null>(null);
  const keptRef = useRef(false);
  const elsewhereRef = useRef(false);
  const idleHide = useRef(idle.hide);
  idleHide.current = idle.hide;
  const [runHandOff] = useState(() => (event: HandOffEvent) => {
    const step = handOff({ hiding: hidingRef.current }, event);
    if (REMOTE_TRACE && (event.type !== 'outcome' || event.outcome !== 'declined')) traceRemoteEntry({ src: 'js-handoff', ...event, ...step, was: hidingRef.current });
    if (step.hiding !== hidingRef.current) {
      hidingRef.current = step.hiding;
      setHiding(step.hiding);
    }
    const { requests } = remote;
    if (step.release) requests.release(focusOwner, 'hand-off');
    if (step.releaseTimeline) requests.release(focusOwner, 'kept-gone');
    if (step.claim === 'picture') requests.claim(PICTURE_TEST_ID, pictureRef.current, focusOwner);
    if (step.claim === 'timeline') requests.claim(SCRUBBER_TEST_ID, timelineRef.current, focusOwner);
    if (step.unkeep) setStageKept(false);
    // The Back hand-off's steps (back-steps.ts): a window counts once its Back hides through this hand-off;
    // the grant lets keys.ts take its steps; any other end of the hand-off drops them.
    if (event.type === 'back' && step.hiding) remote.steps.handOffBegan();
    const granted = event.type === 'outcome' && event.target === PICTURE_TEST_ID && step.hide && event.outcome === 'granted';
    if (granted) remote.steps.granted();
    else if (event.type === 'interrupt' || (!step.hiding && (step.release || step.hide))) remote.steps.abandoned();
    if (step.hide) {
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-hide', event: event.type, outcome: event.type === 'outcome' ? event.outcome : undefined });
      idleHide.current(granted ? 'back' : 'other');
    }
    return step;
  });
  // The controls can still hold Back between idle.hide() and the commit that removes their handler.
  const hideToPicture = (identified = false) => {
    if (!idle.visible) return true;
    const step = runHandOff({
      type: 'back', laidOut: pictureLaidOut.current, waits: remote.waits, identified, hiddenBy: idle.hiddenBy(),
    });
    if (!step.exit) return true;
    // A distinct second Back during the controls' hand-off still has the pinned card to dismiss.
    if (!statsShown) return false;
    idle.hide('back');
    leaveStats.current();
    return true;
  };
  useEffect(() => { if (!idle.visible) runHandOff({ type: 'hidden' }); }, [idle.visible]);
  useLayoutEffect(() => {
    if (liveRemote.panel) {
      pictureFocused.current = false;
      rowOrigin.current = undefined;
      return;
    }
    let hidingPictureChrome = false;
    return liveRemote.restore(idle.visible, () => {
      if (!hidingPictureChrome) {
        hidingPictureChrome = true;
        idle.hide();
        return;
      }
      const picture = pictureRef.current;
      if (picture?.requestTVFocus) picture.requestTVFocus();
      else picture?.focus?.();
    }, id => {
      if (id === PICTURE_TEST_ID) return pictureFocused.current;
      if (id === SCRUBBER_TEST_ID) return remoteTimeline.current?.focused === true;
      return rowOrigin.current?.id === id || globalThis.document?.activeElement?.getAttribute('data-testid') === id;
    });
  }, [liveRemote.panel, liveRemote.restore]);
  // Outcomes of this player's requests: the picture's only while its hand-off runs, the timeline's only
  // while the picture is kept (the reducer ignores the rest, so a repeated answer does nothing).
  reportFocus.current = (target, outcome) => {
    if (target === SCRUBBER_TEST_ID && !keptRef.current) return;
    runHandOff({ type: 'outcome', target, outcome });
  };

  const guidedTV = guidedTvFocus();
  // A reminder over the picture answers the remote like the channel panels do.
  const reminded = reminder.wants && !failed && !showUpNext && !opened && !info && !liveRemote.panel;
  const focusAfterReminder = useRef<() => void>(() => undefined);
  focusAfterReminder.current = () => {
    if (state.routeFocused === false || showUpNext || opened || info || liveRemote.panel) return;
    if (idle.visible) focusPlayerButton(rowOrigin.current?.id ?? 'player-toggle');
    else pictureRef.current?.requestTVFocus?.();
  };
  useLayoutEffect(() => {
    if (!reminded) return;
    reminder.yielded.current = true;
    focusReminder();
    return () => {
      reminder.yielded.current = false;
      focusAfterReminder.current();
    };
  }, [reminded]);
  const backAction = watchBackAction({
    routeFocused: state.routeFocused !== false,
    upNext: showUpNext,
    menuOpen: opened !== null || !!liveRemote.panel || reminded,
    info,
    failed: !!failed,
    disc: !!state.disc,
    controlsVisible: idle.visible,
    backExits: !!state.backExits,
    statsShown,
  });

  const [timelineNode, setTimelineNode] = useState<number | undefined>();
  const [pausedRowNode, setPausedRowNode] = useState<number | undefined>();
  const [liveRowNode, setLiveRowNode] = useState<number | undefined>();
  const [selectedPausedTab, setSelectedPausedTab] = useState<PausedTabKind | null>(null);
  const [pausedEpisodeFits, setPausedEpisodeFits] = useState(true);
  const [rememberedCard, setRememberedCard] = useState<Partial<Record<PausedCardTabKind, number>>>({});
  useEffect(() => {
    setSelectedPausedTab(null);
    setRememberedCard({});
  }, [sessionId, state.target?.id]);
  const pausedRowKeyState = useRef<PausedRowKeyState>({
    activeTab: null,
    hasTabToggle: false,
    cardCount: 0,
    currentChapter: 0,
  });
  const navigatePausedRails = (direction: PausedRowDirection, activeId: string | null | undefined) => {
    const move = pausedRowKeyMove(direction, activeId, pausedRowKeyState.current);
    if (!move.consumed) return false;
    if (move.target) focusPlayerButton(move.target);
    return true;
  };
  const remoteTimeline = useRef<RemoteTimeline | null>(null);
  useShortcuts({
    active: state.routeFocused !== false,
    visible: showUpNext || idle.visible,
    wakeOnKey: () => { if (!showUpNext && !failed) idle.wake(); },
    wake,
    activity: upNext.activity,
    menuOpen: showUpNext || opened !== null,
    togglePlay,
    play,
    pause,
    stop: state.disc?.stop,
    seekBack: choices.seekBack,
    seekForward: choices.seekForward,
    seekBy,
    stepBlocked: blocked,
    volumeBy: delta => send({ type: 'volume', value: Math.max(0, Math.min(1, view.volume + delta)) }),
    toggleMute: () => send({ type: 'mute', muted: !view.muted }),
    toggleInfo, enterRowInfo, navigatePausedRails,
    fullscreen: toggleFullscreen,
    closeMenu: card ? dismissUpNext : () => popMenu('route'),
    close: state.close,
    backAction,
    closeInfo, infoOpen: info,
    statsShown, rowControls: rowControls.current, unpinStats: () => leaveStats.current(),
    hideControls: hideToPicture,
    liveKey: live.live || live.archive ? live.key : undefined,
    livePanelOpen: !!liveRemote.panel || reminded,
    closeLivePanel: () => { if (reminded) reminder.leave.current?.(); else liveRemote.side('back'); },
    tvLiveKey: (key, origin) => liveRemote.key(key, origin ?? (pictureFocused.current ? PICTURE_TEST_ID
      : remoteTimeline.current?.focused ? SCRUBBER_TEST_ID : rowOrigin.current?.id),
    idle.visible && !channelFlip.active, rowControls.current, () => {
      endChannelFlip();
      wake('toggle');
    }, input => {
      if (live.dialled) return false;
      const tuned = live.key(input);
      if (tuned) {
        setChannelFlip({ channelFlip, onChannelFlipChange: setFlipActive }, true);
        idle.wake();
      }
      return tuned;
    }, timelineOnReveal(timelineFacts) ? enterTimeline : undefined),
    liveCanZap: live.live && !live.archive && live.canZap && !failed,
    liveDialled: () => live.dialled,
    liveCommit: () => live.commitDial(),
    liveCancel: () => live.cancelDial(),
    channelFlip,
    onChannelFlipChange: active => setFlipActive(active),
    pictureFocused: () => pictureFocused.current,
    liveSteps: !!rewind,
    alertKey: takeToastKey,
    elsewhere: () => elsewhereRef.current,
    pictureKept: () => keptRef.current,
    remote,
  }, remoteTimeline);

  const tv = look.tv && Platform.isTV;
  // Skip intro, Skip credits or Next episode, while the position is inside a range the plan names.
  const skipTitle = state.target?.id ?? '';
  const skipMemory = useRef({ title: skipTitle, ranges: new Set<string>() });
  const skipChoice = showUpNext || failed || live.live || live.archive || view.ended ? null
    : playbackSkip(state.plan?.markers, view.position, choices, !!state.nextEpisode,
      autoplayEligible && (state.nextEpisode || state.nextEpisodePending) ? start : null,
      skipMemory.current.title === skipTitle ? skipMemory.current.ranges : new Set<string>());
  useEffect(() => {
    if (skipMemory.current.title !== skipTitle) skipMemory.current = { title: skipTitle, ranges: new Set() };
    if (skipChoice?.mode !== 'automatic' || !view.playing || view.waiting || playbackBusy
      || server || state.routeFocused === false || skipMemory.current.ranges.has(skipChoice.key)) return;
    skipMemory.current.ranges.add(skipChoice.key);
    seek(skipChoice.action.toSeconds, false, false, false, 'chapter');
  });
  // On TV the scrub preview, Skip and paused accessories share a single band.
  const scrubPreviewUp = idle.visible && !failed && !opened && previewClearance > 0;
  const skip = skipChoice?.mode === 'button' && !(look.tenFoot && scrubPreviewUp) ? skipChoice.action : null;
  // A plugin's bottom band stands between the bar and the bottom inset; else the inset is under it.
  const barInset = surfaces.lift ? 0 : watchFrames(viewport).chrome.bottom;
  const barPadding = bottomBarPadding(look, barInset);
  // Less the phone row's sink into that padding (bars.tsx), which the panel's anchor follows too.
  const rowPadding = barPadding - phoneRowFit(look.phoneRow, barPadding).sink;
  // Only the bar's controls are measured, without the row's sink. Their fade, their bottom padding and
  // the sink follow the look and the inset at once, so when they change (a rotation, the navigation
  // mode) what clears the bar moves in the same frame rather than after the bar's next layout.
  const barReach = bottomBarReach(barControls, rowPadding);
  const skipClearance = chromeUp && barReach > 0 ? barReach + look.size(look.small ? 8 : 12) : look.size(look.small ? 20 : 44);

  // Touch: a tap on the picture shows a hidden chrome, or hides a standing one (closing a menu first);
  // a second tap on the same half steps by the chosen interval (picture-tap.ts).
  const tapStage = (event: GestureResponderEvent) => {
    endChannelFlip();
    upNext.activity();
    // Every press takes the gesture's mark, so no later click can use it.
    const finger = fingerPress(gesture.current, event.nativeEvent, { pointers: !!pointerEvents, mouse: androidMouse }, Date.now());
    gesture.current = NO_GESTURE;
    if (opened) {
      closeMenu();
      lastTap.current = NO_TAP;
    }
    // A mouse click on the picture plays or pauses (and shows the chrome), as in every desktop
    // web player; a double click changes full screen only (picture-click.ts). A finger or a pen
    // taps, on a touch screen beside a mouse too.
    else if (POINTER_CLICKS && !finger) {
      const undo = takeUndo();
      const click = pictureClick(lastClick.current, {
        now: Date.now(),
        playing: undo ? undo === 'play' : view.running,
        canToggle: !view.ended && !!state.plan,
        fullscreen: view.fullscreen,
      });
      lastClick.current = click.memory;
      if (click.now === 'pause') live.leftLive();
      if (click.now === 'fullscreen') toggleFullscreen();
      else if (click.now) send({ type: click.now });
      const later = click.later;
      // The view takes one command a render: the undo follows full screen once the host has it.
      if (later) pendingUndo.current = {
        command: later,
        timer: setTimeout(() => {
          pendingUndo.current = null;
          send({ type: later });
        }, UNDO_AFTER_MS),
      };
      idle.wake();
    }
    else {
      // Only a finger or a pen taps a half; anything else stays a single press.
      const side = finger ? tapSide(event.nativeEvent, watchWidth(viewport)) : null;
      const delta = side === 'back' ? -choices.seekBack : choices.seekForward;
      const tap = pictureTap(lastTap.current, { now: Date.now(), side, chromeUp: idle.visible, reach: side ? stepReach(delta) : 0,
        interruptedAt: interruptedAt.current, scrubbing: active });
      lastTap.current = tap.memory;
      if (tap.kind === 'single' || !side) {
        if (idle.visible && view.playing) idle.hide();
        else idle.wake();
        return;
      }
      // The same step as the buttons, the keys and the remote take.
      if (tap.kind === 'step') seekBy(delta);
      if (tap.chrome === 'hide') idle.hide();
      else if (tap.chrome === 'show') idle.wake();
      else idle.stir();
      setTapped({ side, seconds: tap.memory.seconds });
    }
  };
  const top = look.small ? (look.short ? 54 : 76) : look.size(108);
  // The chrome spans the stage, so a tap anywhere on the picture wakes it; its controls keep to
  // the safe area (and to a tabletop's lower half: fold-layout.ts).
  const frames = watchFrames(viewport);
  const frame = frames.chrome;
  const width = watchWidth(viewport);
  const height = viewport.height;
  const picture = { left: frames.picture.left, top: frames.picture.top,
    right: width - frames.picture.right, bottom: height - frames.picture.bottom };
  const shown = watchPictureBounds(viewport, { ...frames, chrome: frames.picture }, state.snapshot?.video, state.picture?.fill ?? false);
  const video = { left: shown.left, top: shown.top, right: width - shown.right, bottom: height - shown.bottom };
  const barBottom = height - frame.bottom - surfaces.lift;
  const measuredControlsTop = barReach > 0 ? barBottom - barReach : undefined;
  const controlsTop = chromeUp && !failed && !showUpNext ? measuredControlsTop ?? Infinity : Infinity;
  const topBarFade = topFade(look);
  const topBarClearance = topBarHeight > topBarFade ? topBarHeight - topBarFade + look.size(8) : 0;
  const topClearance = Math.max(top, topBarClearance);
  const headerAnchor = look.stackFacts ? topClearance : top;
  // A failure card's menus float over it: opening one does not move or resize the card.
  const bottomBarVisible = idle.visible && !failed;
  const bottomClearance = surfaces.lift + (bottomBarVisible ? barReach : 0);
  const centerStatus = statusLayout({
    width: Math.max(0, width - frame.left - frame.right),
    height: Math.max(0, height - frame.top - frame.bottom),
    topInset: chromeUp ? topClearance : 0,
    bottomInset: bottomClearance,
    scale: look.scale,
    small: look.small,
  });
  const scrubClearance = bottomBarVisible && !opened ? Math.ceil(previewClearance) : 0;
  const transportLayer = raiseTransportLayer(isTvFormFactor(), bottomBarVisible, scrubClearance) ? styles.transportLayer : undefined;
  const lastTransport = useRef<{ sessionId: typeof sessionId; paused: boolean }>(undefined);
  useLayoutEffect(() => {
    if (view.state === 'paused' || view.state === 'playing') {
      lastTransport.current = { sessionId, paused: view.state === 'paused' };
    }
  }, [sessionId, view.state]);
  const accessoriesVisible = !liveRemote.active && !opened && !info && !card && state.routeFocused !== false;
  // A pinned Playback info card already carries the stream facts and needs the room above the cast.
  const pausedAccessories = pausedAccessoryVisibility(view.state, active, scrubClearance > 0,
    lastTransport.current?.sessionId === sessionId && lastTransport.current.paused, statsEligible);
  const railsEligible = pausedRailsEligible(accessoriesVisible, pausedAccessories, live.live);
  const availablePausedTabs = pausedTabOrder({
    info: accessoriesVisible && pausedAccessories.info,
    chapters: railsEligible && hasPausedChapters(view.chapters),
    playQueue: railsEligible && hasPausedPlayQueue(state.playQueue?.episodes),
    cast: accessoriesVisible && pausedAccessories.cast && choices.showCastWhenPaused && !!state.cast?.people.length,
  });
  // Playing again starts the next pause on Info. A sheet opened from the row (a person, a menu)
  // only hides it for a moment, so coming back keeps the tab the viewer chose.
  useEffect(() => {
    if (view.state === 'playing') setSelectedPausedTab(null);
  }, [view.state]);
  const resolvedPausedTab = resolvePausedTab(selectedPausedTab, availablePausedTabs);
  const {
    row: pausedRowBounds,
    rowHeight: pausedRowHeight,
    activeTab: pausedActiveTab,
  } = pausedAccessoryBounds(
    look, controlsTop - scrubClearance, frame.top, headerAnchor, !!skip, look.tenFoot && (skip || scrubPreviewUp) ? null : resolvedPausedTab,
  );
  const activeCardCount = pausedActiveTab === 'chapters'
    ? view.chapters.length
    : pausedActiveTab === 'playQueue'
      ? (state.playQueue?.episodes.length ?? 0)
      : pausedActiveTab === 'cast'
        ? (state.cast?.people.length ?? 0)
        : 0;
  pausedRowKeyState.current = {
    activeTab: pausedActiveTab,
    hasTabToggle: availablePausedTabs.length > 1,
    cardCount: activeCardCount,
    rememberedCard: pausedActiveTab && pausedActiveTab !== 'info' ? rememberedCard[pausedActiveTab] : undefined,
    currentChapter: chapterAt(view.chapters, view.position),
  };
  const timelineNextFocusUp = liveRowNode ?? (pausedRowBounds ? pausedRowNode : undefined);
  const liveChannelRow = liveRemote.active && bottomBarVisible && !flipActive && !opened && !info && !card
    && !liveRemote.panel && !live.dialled && !scrubPreviewUp;
  const liveRowBottom = bottomClearance + look.size(6);
  const accessoryBounds = liveChannelRow ? { top: height - frame.bottom - liveRowBottom - liveRowHeight(look),
    bottom: height - frame.bottom - liveRowBottom } : pausedRowBounds;
  const pauseHeading = view.state === 'paused' && state.target?.kind === 'title'
    ? pausedTitle(state.target.id, state.title, state.playingTitle) : undefined;
  const episodeLine = pausedActiveTab === 'info' ? pauseHeading?.episode ?? '' : '';
  // Every actionable surface that can share the pinned card's columns, in the frame's coordinates: the card
  // goes below them, or steps aside while they leave it no room above the controls.
  const toFrame = (rect: CaptionRect | null | undefined) => rect
    && { left: rect.left - frame.left, top: rect.top - frame.top, right: rect.right - frame.left, bottom: rect.bottom - frame.top };
  // Moving Skip above the preview changes its position without resizing it. Use the same
  // offset as the button, even when layout only reports size changes.
  const skipLayout = skipPlacement({ width: width - frame.left - frame.right, height: height - frame.top - frame.bottom },
    look.gutter, surfaces.lift, skipClearance, scrubClearance, skipSize);
  const statsOccupied = [
    toastBounds,
    skip && !opened ? skipLayout.bounds : null,
    topNotice ? noticeBounds : null,
    toFrame(overlayCorners.topLeft),
    toFrame(overlayCorners.topRight),
    accessoryBounds && toFrame({ left: frame.left, top: accessoryBounds.top, right: width - frame.right,
      bottom: accessoryBounds.bottom }),
  ];
  const statsCard = { left: statsBounds?.left ?? look.gutter, right: statsBounds?.right ?? look.gutter + look.size(200),
    height: statsBounds ? statsBounds.bottom - statsBounds.top : 0 };
  const statsPlace = statsCardPlace(topClearance, statsCard, statsOccupied, look.size(10),
    height - frame.top - frame.bottom - bottomClearance);
  const statsTop = statsPlace ?? topClearance;
  const inlineChapters = opened === 'chapters' && !stack.from && Platform.OS === 'web' && !look.small;
  const hasPanel = chromeUp && !failed && opened !== null && !inlineChapters;
  const panelRight = width - frame.right - look.gutter;
  const panelBottom = barBottom - rowPadding - rowHeight - look.size(12);
  const portrait = look.small && height > width;
  const menuHeight = Math.round(Math.min(
    (height - frame.top - frame.bottom) * 0.55,
    portrait ? Math.max(44, panelBottom - video.top - Math.min(128, (video.bottom - video.top) * 0.55)) : Infinity,
  ));
  const wide = opened === 'quality' && (state.plan?.versions?.length ?? 0) > 1;
  const panelWidth = menuLayout?.menu === opened ? menuLayout.width :
    portrait ? panelRight - frame.left - look.gutter : look.size(wide ? 420 : 320);
  const panelHeight = menuLayout?.menu === opened ? Math.min(menuHeight, menuLayout.height) : menuHeight;
  const panels: CaptionRect[] = [];
  if (showUpNext && upNextBounds) panels.push({
    left: frame.left + upNextBounds.left, right: frame.left + upNextBounds.right,
    top: frame.top + upNextBounds.top, bottom: frame.top + upNextBounds.bottom,
  });
  useLayoutEffect(() => { if (!showUpNext) setUpNextBounds(null); }, [showUpNext]);
  if (hasPanel) panels.push({
    left: panelRight - panelWidth, right: panelRight, bottom: panelBottom, top: panelBottom - panelHeight,
  });
  const infoLayout = !failed ? playbackInfoLayout(
    measuredControlsTop === undefined ? undefined : measuredControlsTop - frame.top,
    look.size(12),
    centerStatus.compact && topBarClearance > 0 ? topBarClearance : headerAnchor,
    centerStatus.compact && view.source && infoSourceHeight !== undefined
      ? Math.ceil(infoSourceHeight) + look.size(12) + 2
      : undefined,
    look.stackFacts ? Math.max(0, topBarHeight - topBarFade) : undefined,
  ) : undefined;
  if (info && infoLayout && infoBounds) panels.push({
    left: frame.left + infoBounds.left, right: frame.left + infoBounds.right,
    top: frame.top + infoBounds.top, bottom: frame.top + infoBounds.bottom,
  });
  const pauseAccessoryVisible = !!accessoryBounds;
  const controlsInset = captionInsets(picture, video, controlsTop).bottom;
  const topBoundary = topCaptionBoundary(topBarHeight, topBarFade);
  const source = state.snapshot?.video;
  const aspect = source ? source.width / source.height : 0;
  const pictureWidth = picture.right - picture.left;
  const pictureHeight = picture.bottom - picture.top;
  const textHeight = captionTextHeightOverride(pictureWidth, pictureHeight, aspect, state.picture?.fill ?? false);
  const textMinimum = portraitCaptionMinimum(viewport.width, viewport.height, look.touch, viewport.handsetLandscape);
  const { width: authoredWidth, height: authoredHeight } = captionAuthoredSize(pictureWidth, pictureHeight, aspect);
  const controlsBottom = idle.visible && !card && topBoundary > 0 ? frame.top + topBoundary : undefined;
  const subtitleTrack = view.subtitleId ? state.plan?.subtitleTracks.find(track => track.id === view.subtitleId)
    ?? state.snapshot?.subtitleTracks.find(track => track.id === view.subtitleId) : undefined;
  // Test the candidate even while hidden, so the card can return when caption space opens up.
  const statsRect = statsBounds ? {
    left: frame.left + statsBounds.left, right: frame.left + statsBounds.right,
    top: frame.top + statsTop, bottom: frame.top + statsTop + statsCard.height,
  } : undefined;
  const subtitled = !!view.subtitleId;
  const columns = !subtitled || captionColumns(subtitleTrack);
  const room = statsEligible && statsRect && statsPlace !== null ? statsCaptionRoom(picture, video, controlsTop, statsRect,
    controlsBottom, view.subtitleId ? captionFontSize(textHeight ?? video.bottom - video.top, textMinimum,
      state.snapshot?.subtitleStyle?.subtitleSize ?? 'medium') : 0, accessoryBounds?.top, columns) : undefined;
  const crowded = (!!statsBounds && statsPlace === null) || room === null;
  useLayoutEffect(() => setStatsCrowded(crowded), [crowded]);
  const statsRoom = statsWanted && room ? room : null;
  // Whether captions placed with these insets stay out of the card's area. Authored cues keep their x, so only
  // clearance above or below counts for them. With no captions selected there is nothing to clear.
  const clearOfStats = (given: CaptionInsets | null) => !!statsRoom && (!view.subtitleId
    || (!!statsRect && captionsClear(given, picture, statsRect, columns)));
  const clearOfStatsRef = useRef(clearOfStats);
  clearOfStatsRef.current = clearOfStats;
  // The captions still reach into the card's place: reserve its room at once rather than animating.
  const statsReserve = !!statsRoom && !clearOfStats(captionCurrent.current);
  useLayoutEffect(() => markStatsClear(clearOfStats(captionCurrent.current)), [
    statsRoom?.left, statsRoom?.right, statsRoom?.top, statsRoom?.bottom, statsRect?.left, statsRect?.right, statsRect?.top,
    statsRect?.bottom, picture.left, picture.right, picture.top, picture.bottom, columns, !view.subtitleId]);
  const { left, right, top: captionTop, bottom } = statsRoom
    || captionInsets(picture, video, controlsTop, panels, accessoryBounds?.top, controlsBottom);
  useLayoutEffect(() => {
    if (!onCaptionInsets) return;
    const target = { left, right, top: captionTop, bottom };
    const from = captionCurrent.current;
    const put = (value: CaptionInsets) => {
      const geometry = { ...value, textHeight, textMinimum, authoredWidth, authoredHeight };
      captionCurrent.current = geometry;
      onCaptionInsets(geometry);
      markStatsClear(clearOfStatsRef.current(geometry));
    };
    // Reserve room in the frame that paints a menu, pause accessories or stats, so nothing the viewer opened
    // waits for the cue. Animate the cue back after they leave. Without subtitles there is no cue to animate.
    if (!from || look.still || !subtitled || hasPanel || pauseAccessoryVisible || statsReserve) { put(target); return; }
    // The scrubber can appear in the same frame. Reserve its band before animating any other inset.
    if (from.bottom < controlsInset) put(moveCaptionInsets(from, target, 0, controlsInset));
    let tick = 0;
    let start: number | undefined;
    const animate = (now: number) => {
      start ??= now;
      const progress = (now - start) / CAPTION_MOVE_MS;
      put(moveCaptionInsets(from, target, progress, controlsInset));
      if (progress < 1) tick = requestAnimationFrame(animate);
    };
    tick = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(tick);
  }, [left, right, captionTop, bottom, textHeight, textMinimum, authoredWidth, authoredHeight, controlsInset, look.still, subtitled, hasPanel,
    pauseAccessoryVisible, statsReserve, onCaptionInsets]);
  // Fade across the whole picture, including the area under the safe-area insets or a book's other pane.
  const bleeds = useMemo(
    () => barBleeds({ top: frame.top, right: frame.right, bottom: frame.bottom, left: frame.left }, viewport.insets.top, look.small, barInset),
    [frame.top, frame.right, frame.bottom, frame.left, viewport.insets.top, look.small, barInset]);
  const steady = useSteady({
    // Pinning closes Info the way its Close does, so the stats show at once and focus goes back to its opener.
    pinStats: (pinned: boolean) => { state.pinStats?.(pinned); if (pinned) closeInfo(); },
    closeStats: () => leaveStats.current(),
    statsCloseFocus: (focused: boolean) => { statsCloseFocused.current = focused; },
    measureCorner: (anchor: 'topLeft' | 'topRight', bounds: CaptionRect | null) => setOverlayCorners(previous =>
      sameRect(previous[anchor], bounds) ? previous : { ...previous, [anchor]: bounds }),
    measureToasts: (bounds: CaptionRect | null) => setToastBounds(previous => sameRect(previous, bounds) ? previous : bounds),
    measureSkip: (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      setSkipSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    },
    measureNotice: (event: LayoutChangeEvent) => {
      const { x, y, width, height } = event.nativeEvent.layout;
      const bounds = { left: x, top: y, right: x + width, bottom: y + height };
      setNoticeBounds(previous => sameRect(previous, bounds) ? previous : bounds);
    },
    measureStats: (event: LayoutChangeEvent) => {
      const { x, y, width, height } = event.nativeEvent.layout;
      setStatsBounds(previous => previous?.left === x && previous.top === y && previous.right === x + width && previous.bottom === y + height
        ? previous : { left: x, top: y, right: x + width, bottom: y + height });
    },
    toggleFullscreen, openInfo, openRowInfo, recoverRowInfo, restoreRowInfo,
    onNextIntent: idle.stir,
    stepFrom: recentStep, seek, seekTo: (seconds: number, reason?: SeekReason) => seek(seconds, undefined, undefined, undefined, reason), seekBy, toggle, closeMenu, popMenu,
    nativeActivity: () => idle.stir(),
    nativeSeek: (seconds: number, reason?: SeekReason) => {
      state.nativeSeekIntent?.(seconds, reason);
      if (state.nextEpisode) {
        clearTimeout(seekTimer.current);
        setSettlingSeek(true);
        seekTimer.current = setTimeout(() => setSettlingSeek(false), STEP_MEMORY_MS);
      }
      lastStep.current = { seconds, at: Date.now(), source: seekSource };
      upNext.activity();
    },
    timelineFocus: (focused: boolean) => { if (focused) setStageKept(false); },
    onTimelineNode: (tag: number | undefined) => setTimelineNode(previous => (previous === tag ? previous : tag)),
    onPausedRowNode: (tag: number | undefined) => setPausedRowNode(previous => (previous === tag ? previous : tag)),
    selectPausedTab: (tab: PausedTabKind) => setSelectedPausedTab(tab),
    cyclePausedTab: () => setSelectedPausedTab(previous => nextPausedTab(availablePausedTabs, resolvePausedTab(previous, availablePausedTabs))),
    rememberPausedCard: (tab: PausedCardTabKind, index: number) => setRememberedCard(previous => (previous[tab] === index ? previous : { ...previous, [tab]: index })),
    onRailFocusActivity: () => { if (tv) idle.stir(); },
    onMenuLayout: (width: number, height: number) => setMenuLayout(previous =>
      previous?.menu === opened && previous.width === width && previous.height === height
        ? previous : { menu: opened, width, height }),
  });
  // Keep the measured card available while the sheet animates out.
  const infoCard = infoLayout && <InfoCard closeRef={closeRef} look={look} view={view} {...infoLayout} compact={centerStatus.compact}
    statsPinned={!!state.statsPinned} onPinStats={state.pinStats && !state.disc ? steady.pinStats : undefined}
    onSourceLayout={event => setInfoSourceHeight(event.nativeEvent.layout.height)}
    onClose={closeInfo} onLayout={event => {
      const { x, y, width, height } = event.nativeEvent.layout;
      setInfoBounds(previous => previous?.left === x && previous.top === y &&
        previous.right === x + width && previous.bottom === y + height
        ? previous : { left: x, top: y, right: x + width, bottom: y + height });
  }} />;

  // Kept only while the timeline is still a hand-off target, rechecked each render (stage-input.ts).
  const kept = stageStillKept(stageKept, timelineFacts);
  // While flipping, the picture's target stays mounted and focusable under the bar, as
  // it does through a timeline reveal, so no host can move focus into the bar by itself.
  const stageInput = stageInputMounted({ tv: isTvFocus(), visible: idle.visible, kept: kept || hiding || flipActive, upNext: showUpNext, failed: !!failed });
  // Kept through a reveal, the view is no destination of its own for accessibility.
  const stageHidden = isTvFocus() && idle.visible && stageInput;
  useLayoutEffect(() => {
    if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-stage', mounted: stageInput, kept });
    if (!stageInput || !kept) setStageKept(false);
  }, [stageInput, kept]);
  // A timeline revealed from the kept picture asks for focus through the guarded request, which waits
  // while the press that stepped (begun on the picture) is down. Any other reveal keeps the timeline's
  // ordinary preferred focus (no context).
  keptRef.current = kept;
  if (!stageInput) {
    pictureLaidOut.current = false;
    pictureFocused.current = false;
  }
  const [claimTimeline] = useState(() => (ref: FocusTargetRef | null) => {
    timelineRef.current = ref;
    runHandOff({ type: 'timelineAsk', kept: keptRef.current, elsewhere: elsewhereRef.current });
  });
  // The kept picture went (its blur, the timeline no longer a target): a timeline request still waiting goes too.
  useEffect(() => { if (!kept) runHandOff({ type: 'keptGone', pending: remote.requests.pending() }); }, [kept]);
  // Anything that takes the player elsewhere ends a hand-off to the picture without hiding the controls.
  const elsewhere = playerElsewhere({
    upNext: showUpNext, failed: !!failed, info, menuOpen: opened !== null || reminded, routeFocused: state.routeFocused !== false, ended: view.state === 'ended',
  });
  elsewhereRef.current = elsewhere;
  useEffect(() => {
    if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-elsewhere', elsewhere, upNext: showUpNext, failed: !!failed, info, opened, routeFocused: state.routeFocused !== false, ended: view.state === 'ended' });
    if (elsewhere) runHandOff({ type: 'interrupt', pending: remote.requests.pending() });
  }, [elsewhere]);

  // The host's press scope (Apple TV) is the native ancestor of the picture and every control; other
  // hosts add no view.
  const PressScope = playerFocusHost().Scope;
  // This player hears its host while mounted; a request of its own still waiting when it goes is dropped.
  useEffect(() => {
    const detach = remote.attach();
    return () => {
      remote.requests.release(focusOwner, 'teardown');
      detach();
    };
  }, [remote, focusOwner]);
  const chrome = (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" testID="player-chrome"
      nativeID={guidedTV && state.routeFocused !== false ? 'vela-player-transport' : undefined} onTouchStart={upNext.activity}>
      {/* On TV remove the picture's focus destination on reveal, rather than leaving a
          mounted preferred target competing with the control row during native layout. On a
          host whose focus requests wait for presses (Apple TV) a timeline reveal from the picture
          keeps it, not preferred, until focus has left it, since moving focus would cancel a press
          begun on it, and Back mounts it before the controls go (stage-input.ts). */}
      {stageInput && <Pressable
        accessible={false}
        testID={PICTURE_TEST_ID}
        // The remote shortcut owns Select on the picture when the host supplies its focus.
        onPress={guidedTV || reportsPressFocus() ? undefined : liveRemote.active ? () => wake('toggle') : tapStage}
        onPointerDown={pictureDown}
        onPointerUp={pictureUp}
        onPointerCancel={pictureCancel}
        style={StyleSheet.absoluteFill}
        ref={pictureRef as never}
        // Laid out while the controls hide: the picture asks for focus (Back, above).
        onLayout={() => { pictureLaidOut.current = true; runHandOff({ type: 'laidOut' }); }}
        focusable={isTvFocus() || liveRemote.active ? !panelHasRemote && stageInputFocusable(idle.visible, kept || hiding || flipActive) : Platform.OS === 'android'}
        // Focus has left the kept picture: it goes.
        onFocus={() => { pictureFocused.current = true; }}
        onBlur={() => {
          pictureFocused.current = false;
          if (!kept) return;
          if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-stage', blur: true });
          setStageKept(false);
        }}
        accessibilityElementsHidden={stageHidden || undefined}
        importantForAccessibility={stageHidden ? 'no-hide-descendants' : undefined}
        // A skip button over the hidden chrome takes focus instead, so select skips.
        hasTVPreferredFocus={picturePreferredFocus(!skip && !reminded && !panelHasRemote && !idle.visible)}
      />}
      {/* A touch on an overlay's control ends a run of picture taps, as one on the chrome's does. */}
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none" onTouchStart={touchInterrupt} onPointerDown={touchInterrupt}>
        <PlayerOverlays look={look} surfaces={surfaces} chrome={chromeUp} top={headerAnchor} onCorner={steady.measureCorner}
          video={belongs(state.snapshot, state.plan) ? state.snapshot.video : null} fill={state.picture?.fill ?? false} />
      </View>
      {tapped && !showUpNext ? (
        // What a double tap has stepped, over the half of the picture it landed in. It takes no
        // touches, so the further taps of a run reach the picture through it.
        <View pointerEvents="none" style={{ position: 'absolute', top: picture.top, height: picture.bottom - picture.top,
          left: tapped.side === 'back' ? picture.left : (picture.left + picture.right) / 2, width: (picture.right - picture.left) / 2,
          alignItems: 'center', justifyContent: 'center' }}>
          <View accessibilityLiveRegion="polite" testID="player-tap-skip"
            style={{ paddingVertical: look.size(8), paddingHorizontal: look.size(14), borderRadius: look.radiusControl, backgroundColor: look.scrim }}>
            <Text style={[look.text(15, 600, look.ink), { fontVariant: ['tabular-nums'] }]}>
              {msg(tapped.side === 'back' ? 'ui.rewindAmount' : 'ui.forwardAmount', { seconds: second(Math.round(tapped.seconds)) })}
            </Text>
          </View>
        </View>
      ) : null}
      {/* A touch on any control or menu ends a run of picture taps. */}
      <View style={[StyleSheet.absoluteFill, frame]} pointerEvents="box-none" onTouchStart={touchInterrupt} onPointerDown={touchInterrupt}>
      {!card ? <>
      {/* Each bar holds its own edge: on a short screen they overlap at the middle rather than
          push the controls off the bottom. On TV, moving focus along a bar keeps the chrome up:
          the focus engine takes those presses, so they never reach the remote's event stream,
          but a control's focus bubbles to its bar (and counts only while the chrome stands). */}
      <View style={styles.top} pointerEvents="box-none" onFocus={tv ? idle.stir : undefined}
        onLayout={event => setTopBarHeight(event.nativeEvent.layout.height)}>
        <TopBar Layer={state.NativeControlsLayer} Button={state.NativeControlsButton}
          armed={state.routeFocused !== false && !blocked && !opened && !info && !reminded && !panelHasRemote} quietKeys={liveRemote.quietKeys}
          menuOpen={!!opened} facts={view.facts} closeButton={closeButton} openInfo={failed ? undefined : steady.openInfo} look={look}
          channel={live.heading?.channel}
          title={pauseHeading?.name || live.heading?.programme || state.title} logo={pauseHeading?.logo}
          episode={(pausedActiveTab !== 'info' || !pausedEpisodeFits) && pauseHeading?.showName ? pauseHeading.episode : live.heading?.details}
          visible={idle.visible || !!failed} onClose={state.close}
          bleed={bleeds.top} fadeTrim={Math.max(0, topBarHeight - topBoundary)} />
      </View>
      {/* Alert toasts stay under the bars so a menu always covers them. */}
      <PlayerToasts active={state.routeFocused !== false} keysBlocked={opened !== null} look={look} top={Math.max(chromeUp ? headerAnchor : look.small ? 18 : look.size(30), reminder.bottom && reminder.bottom + look.size(10))} playingChannelId={live.live ? live.channelId : ''}
        right={info && !failed && !look.small ? look.gutter + look.size(300) + look.size(14) : undefined}
        onBounds={steady.measureToasts} />
      {/* The same layer for every menu: Android drops the open dialog when this row's layer changes under it,
          so Quality opened from More stayed invisible. */}
      <View style={[styles.bottom, { bottom: surfaces.lift }, opened !== null && styles.menuAboveStatus,
        transportLayer]}
        pointerEvents="box-none" onFocus={tv ? idle.stir : undefined} >
        <BottomBar remoteElsewhere={info || reminded || panelHasRemote} quietKeys={liveRemote.quietKeys} onInputActivity={steady.nativeActivity} noteNativeSeek={steady.nativeSeek} rowOrigin={rowOrigin} rowControls={rowControls} closeButton={closeButton} rowInfoAvailable={rowInfoAvailable}
          openRowInfo={steady.openRowInfo} recoverRowInfo={steady.recoverRowInfo} openInfo={steady.openInfo}
          look={look}
          state={controlsState}
          view={view}
          visible={idle.visible && (!failed || opened === 'quality')}
          reveal={reveal}
          informational={flipActive || panelHasRemote}
          stepFrom={steady.stepFrom}
          remoteTimeline={remoteTimeline}
          onTimelineFocus={steady.timelineFocus}
          timelineNextFocusUp={timelineNextFocusUp}
          onTimelineNode={steady.onTimelineNode}
          blocked={blocked}
          opened={opened}
          inlineChapters={inlineChapters}
          dialogKey={dialogKey} onDialogEvent={dispatchMenu}
          menuFrom={stack.from}
          menuFocus={stack.focus}
          popMenu={steady.popMenu}
          onNextIntent={steady.onNextIntent}
          menuHeight={menuHeight}
          onRowLayout={setRowHeight}
          onControlsLayout={setBarControls}
          onMenuLayout={steady.onMenuLayout}
          bleed={bleeds.bottom}
          bottomInset={barInset}
          send={send}
          toggleFullscreen={steady.toggleFullscreen}
          seek={steady.seekTo}
          seekBy={steady.seekBy}
          toggle={steady.toggle}
          closeMenu={steady.closeMenu}
          onActive={setActive}
          onPreviewClearance={setPreviewClearance}
          live={live}
          overlay={overlay}
          overlaySwitches={surfaces.switches}
        />
      </View>
      {liveChannelRow ? <TvLivePlayerRow look={look} channel={live.channelId} remote={liveRemote} bottom={liveRowBottom} timelineNode={timelineNode} onEntryNode={setLiveRowNode} Card={state.NativeControlsButton} /> : null}
      {liveRemote.panel ? <TvLivePlayerPanels channel={live.channelId} remote={liveRemote} /> : null}
      {/* Single paused accessory row directly above the timeline (Info | Chapters | Up next | Cast).
          Keep it above the transport fade without an elevated full-frame wrapper covering the timeline. */}
      {pausedRowBounds && pausedActiveTab ? (
        <PausedAccessoryRow
          look={look}
          tabs={availablePausedTabs}
          activeTab={pausedActiveTab}
          onSelectTab={steady.selectPausedTab}
          onCycleTab={steady.cyclePausedTab}
          bottom={height - frame.bottom - pausedRowBounds.bottom}
          height={pausedRowHeight}
          zIndex={transportLayer?.zIndex}
          availableWidth={Math.max(0, width - frame.left - frame.right - look.gutter * 2)}
          episodeLine={episodeLine}
          onEpisodeFits={setPausedEpisodeFits}
          view={view}
          thumbnail={state.thumbnail}
          seekDisabled={blocked}
          onSeek={steady.seek}
          playQueue={state.playQueue ?? undefined}
          cast={state.cast}
          remembered={rememberedCard}
          onRememberCard={steady.rememberPausedCard}
          timelineNode={timelineNode}
          onEntryNode={steady.onPausedRowNode}
          onFocusActivity={steady.onRailFocusActivity}
        />
      ) : null}
      {skip && !opened ? <SkipButton onLayout={steady.measureSkip} look={look} action={skip} next={manualNext} bottom={skipLayout.offset}
        zIndex={transportLayer?.zIndex} chromeUp={idle.visible} seek={seconds => steady.seekTo(seconds, 'chapter')} /> : null}
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: centerStatus.top,
          bottom: centerStatus.bottom,
          alignItems: 'center',
          justifyContent: 'center',
        }}
        pointerEvents="box-none"
      >
        <Status
          look={look}
          layout={centerStatus}
          failed={failed}
          waiting={waiting}
          waitingLabel={waitingLabel(view)}
          retrying={failed ? null : state.retrying ?? null}
          onRetry={failureAction(() => {
            setRetryCount(count => count + 1);
            state.retry();
          })!}
          chooseVersion={failureAction(chooseStartVersion)}
          useAutomatic={failed && !failed.slowStart && !failed.capacity && !failed.unreleased && !failed.switchLoop ? failureAction(state.useAutomatic) : undefined}
          useOriginal={state.startFailure?.streamingCap && state.streaming ? failureAction(() => {
            const streaming = state.streaming!;
            streaming.set({ [streaming.metered ? 'mobile' : 'wifi']: 'original' });
            state.retry();
          }) : undefined}
          onClose={state.close}
          zap={live.live && live.canZap ? failureAction(live.zap) : undefined}
          dial={failed && live.canZap ? <LiveDial channelId={live.channelId} small={look.small} still={look.still} /> : null}
        />
      </View>
      {currentStartVersions?.data && state.target ? <VersionsSheet id={state.target.id}
        data={currentStartVersions.data} open={!!currentStartVersions.open}
        currentId={state.startVersion?.selected ?? currentStartVersions.data.selectedVersionId ?? undefined}
        onClose={() => setStartVersions({ ...currentStartVersions, open: false })}
        onClosed={() => setStartVersions(undefined)}
        onChoose={version => {
          setStartVersions(undefined);
          setRetryCount(count => count + 1);
          if (failed?.versionUnavailable || state.startVersion?.selected !== version.id) state.startVersion?.choose(version.id);
        }}
        onAutomatic={data => setStartVersions({ ...currentStartVersions, data })} /> : null}
      {/* Below the top bar whether it shows or not: a card that rose as the bar hid would drop away from a
          pointer that woke the bar on its way to the card's close button. */}
      {statsEligible ? <StatsOverlay visible={statsShown} look={look} plan={state.plan} latest={latestReport} controlsUp={chromeUp}
        top={statsTop} onClose={steady.closeStats} onCloseFocus={steady.statsCloseFocus} onLayout={steady.measureStats}
        onFocus={tv ? idle.stir : undefined} /> : null}
      {!idle.visible && !failed ? <LiveNotice look={look} watch={live} lift={surfaces.lift} inset={barInset} /> : null}
      {topNotice ? (
        <View pointerEvents="none" accessibilityLiveRegion="polite" onLayout={steady.measureNotice}
          testID={state.liveRecoveryNotice ? 'player-live-recovery-notice' : state.versionMessage ? 'player-version-notice' : 'player-quality-notice'}
          style={{ position: 'absolute', top: Math.max(headerAnchor, top + look.size(64)), alignSelf: 'center', maxWidth: '80%',
            paddingVertical: look.size(8), paddingHorizontal: look.size(14), borderRadius: look.radiusControl, backgroundColor: look.scrim }}>
          <Text style={look.text(14, 500, look.ink)}>{state.liveRecoveryNotice || state.versionMessage || state.qualityNotice}</Text>
        </View>
      ) : null}
      </> : (
        <UpNextCard episode={card.episode} look={look} width={width - frame.left - frame.right} height={height - frame.top - frame.bottom}
          deadline={card.deadline} remainingMs={card.remainingMs} countdownMs={card.countdownMs} waitingForEnd={card.waitingForEnd}
          prompt={card.prompt} preferPlay play={card.play} dismiss={dismissUpNext}
          onLayout={({ nativeEvent: { layout: { x, y, width, height } } }) => {
            const bounds = { left: x, top: y, right: x + width, bottom: y + height };
            setUpNextBounds(previous => sameRect(previous, bounds) ? previous : bounds);
          }} />
      )}
      </View>
      <SheetModal openedBy={panel?.openedBy ?? lastInput()} label={msg('player.info')}
        open={info && !showUpNext && !failed && state.routeFocused !== false} scrim="transparent" still={look.still}
        onRequestClose={closeInfo} initialFocus={closeRef}
        returnFocus={!showUpNext && !failed && state.routeFocused !== false
          ? sheetReturnTarget(modalFocus(), returnFocus.current, INFO_BUTTON) : undefined}
        onClosed={restored => {
          setInfoPresented(false);
          const id = sheetReturnTarget(modalFocus(), returnFocus.current, INFO_BUTTON);
          returnFocus.current = undefined;
          if (!restored && id && !showUpNext && !failed && state.routeFocused !== false) {
            restoreInfoFocus(focusPlayerButton, id);
          }
        }}>
        <View testID="sheet-backdrop" accessible={false} style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true} onResponderRelease={closeInfo} />
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, frame]}>{infoCard}</View>
      </SheetModal>
    </View>
  );
  const claimed = <PlayerRemoteContext.Provider value={remote}>
    <TimelineFocusClaim.Provider value={kept ? claimTimeline : null}>{chrome}</TimelineFocusClaim.Provider>
  </PlayerRemoteContext.Provider>;
  return PressScope ? <PressScope scope={remote.scope} style={StyleSheet.absoluteFill} pointerEvents="box-none">{claimed}</PressScope> : claimed;
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  menuAboveStatus: { zIndex: 1 },
  transportLayer: { zIndex: 2 },
});
