// The player chrome (widget `playerChrome`): drawn over the player view by the watch route,
// in the document's own colours and type (look.ts). The top bar names what is playing, the
// middle shows the spinner or an honest failure, the bottom bar holds the timeline and the
// controls with their menus, and the info card sits at the top right. It hides itself while
// playback runs untouched and comes back on any pointer, key or remote input.
import { FocusPressable as Pressable } from '../../focus';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, Text, type GestureResponderEvent, type PointerEvent } from 'react-native';
import { defaultPlaybackChoices, clampSeek, stepLandsLive, msg, second, type TitleVersions } from '@vela/core';
import { useAndroidMouse } from '../../android-pointer';
import { useHost } from '../../host';
import { BottomBar, TopBar, bottomFade, topFade, type Opened, type Reveal, type TickerToggle } from './bars';
import { usePlayerChrome, type CommandInput, type PlayerChromeState } from './context';
import { hidesPlayerCursor } from './cursor';
import { holdsChrome } from './hold';
import { useIdle } from './idle';
import { useScreenAwake } from './wake-lock';
import { watchBackAction } from './back-action';
import { SheetModal } from '../common/sheet-modal';
import { sheetReturnTarget } from '../common/sheet-focus';
import { INFO_BUTTON, infoAccess, restoreInfoFocus, rowInfoAllowed, rowInfoFromMove, type InfoInput, type InfoState } from './info-access';
import type { Focusable } from '../../escape';
import { focusPlayerButton } from './button';
import { InfoCard } from './info-card';
import { playbackInfoLayout } from './info-layout';
import { LiveDial, LiveNotice, useLiveWatchChrome } from './live';
import { useShortcuts } from './keys';
import { togglePlayerFullscreen, usePlayerFullscreen } from './fullscreen';
import { usePlayerLook } from './look';
import { PLAYER_BUTTON_WIDTH } from './phone-layout';
import { PausedCast } from './paused-cast';
import { pausedCastBounds } from './paused-cast-model';
import { belongs, present, type PlayerView } from './present';
import { withClock } from './snapshot-pace';
import { NO_CLICK, pictureClick, UNDO_AFTER_MS, type ClickMemory, type PlayCommand } from './picture-click';
import { engineWindow, fingerPress, NO_GESTURE, NO_TAP, pictureGesture, pictureTap, TAP_RUN_MS, tapReach, tapSide, type PictureGesture, type TapMemory, type TapSide } from './picture-tap';
import { PICTURE_TEST_ID, PLAYER_CLAIM_IDS, SCRUBBER_TEST_ID, type RemoteTimeline } from './remote-actions';
import { REMOTE_TRACE, traceRemoteEntry } from './remote-trace';
import { keepsStageOnReveal, stageInputFocusable, stageInputMounted, stageStillKept, timelineOnReveal } from './stage-input';
import { watchFrames, watchPictureBounds, watchWidth } from './fold-layout';
import type { CaptionInsets } from '@vela/player-api';
import { CAPTION_MOVE_MS, captionInsets, moveCaptionInsets, type CaptionRect } from './caption-area';
import { Status, type Failed } from './status';
import { statusLayout } from './status-layout';
import { slowStartMessage, START_WAIT_MS } from './start-failure';
import { SkipButton } from './skip';
import { playbackSkip } from './skip-model';
import { UpNextCard } from './up-next-card';
import { useUpNext } from './up-next';
import { END_WATCH_INITIAL, endReturnTitle, upNextEnded, upNextStart, watchEnd } from './up-next-model';
import { useVela, useVelaState } from '@vela/core/react';
import { VersionsSheet } from '../title-actions';
import { PlayerOverlays, usePlayerSurfaces } from '../../surfaces/player';
import { PlayerToasts, takeToastKey } from '../../surfaces/toasts';
import { guidedTvFocus, isTvFocus, isTvFormFactor, lastInput, modalFocus, guardRemoteFocus, reportsFocusGuard, reportsFocusMoves, reportsPressFocus, systemTvFocus, type FocusMove } from '../../tv-focus';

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
  onUpNextVisible?(visible: boolean): void;
  onCursorHidden?(hidden: boolean): void;
}

export const WatchPlayerChrome = memo(function WatchPlayerChrome({ onCaptionInsets, onUpNextVisible, onCursorHidden }: ChromeProps) {
  const state = usePlayerChrome();
  return state ? <Chrome state={state} onCaptionInsets={onCaptionInsets} onUpNextVisible={onUpNextVisible} onCursorHidden={onCursorHidden} /> : null;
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

function Chrome({ state, onCaptionInsets, onUpNextVisible, onCursorHidden }: ChromeProps & { state: PlayerChromeState }) {
  const look = usePlayerLook();
  const vela = useVela();
  const { viewport, pointerEvents } = useHost();
  // A chrome that rested had its clock drawn only every few seconds (session.ts): back up, it shows the
  // engine's latest clock at once (the facts, unchanged, are the drawn report's).
  const latest = state.latestSnapshot?.();
  const snapshot = latest && state.snapshot && latest !== state.snapshot && belongs(latest, state.plan)
    && Math.abs(latest.position - state.snapshot.position) > 1.5 ? withClock(state.snapshot, latest, true) : state.snapshot;
  const [panel, setPanel] = useState<InfoState>(null);
  const info = !!panel;
  const closeRef = useRef<Focusable>(null);
  const rowOrigin = useRef<string>(undefined);
  const rowControls = useRef(new Set<string>());
  const closeButton = useRef<Focusable>(null);
  const rowRecoveryFrame = useRef<number>(undefined);
  const [infoPresented, setInfoPresented] = useState(false);
  const returnFocus = useRef<string>(undefined);
  const fullscreen = usePlayerFullscreen(state.routeFocused !== false && !info);
  const view = useMemo(() => {
    const playback = present(state.plan, snapshot, state.sound, state.restoringVersionCursor);
    return {
      ...playback,
      pip: state.pipSupported ?? playback.pip,
      fullscreen: fullscreen.available || playback.fullscreen,
      fullscreenActive: fullscreen.active,
    };
  }, [state.plan, snapshot, state.sound, state.restoringVersionCursor, state.pipSupported, fullscreen.available, fullscreen.active]);
  const toggleFullscreen = () => {
    if (fullscreen.available) togglePlayerFullscreen();
    else if (view.fullscreen) state.send({ type: 'fullscreen' });
  };
  const [opened, setOpened] = useState<Opened>(null);
  const [infoSourceHeight, setInfoSourceHeight] = useState<number>();
  const [infoBounds, setInfoBounds] = useState<CaptionRect>();
  const [active, setActive] = useState(false);
  const [settlingSeek, setSettlingSeek] = useState(false);
  const seekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(seekTimer.current), []);
  /** The top and bottom bars' measured heights (fades included). */
  const [topBarHeight, setTopBarHeight] = useState(0);
  const [barHeight, setBarHeight] = useState(0);
  const [rowHeight, setRowHeight] = useState(0);
  const [menuLayout, setMenuLayout] = useState<{ menu: Opened; width: number; height: number }>();
  const captionCurrent = useRef<CaptionInsets | null>(null);
  /** What a hidden chrome focuses when it comes up (TV): the play toggle, or the timeline after a
   * step from the remote, so that the next side presses keep stepping. */
  const [reveal, setReveal] = useState<Reveal>('toggle');
  /** The picture's input view kept through a timeline reveal until focus has left it (stage-input.ts). */
  const [stageKept, setStageKept] = useState(false);
  const lastStep = useRef<{ seconds: number; at: number } | null>(null);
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
  if ((view.playing || view.state === 'paused') && !view.waiting && sessionId) {
    playedSession.current = watching;
    presentedAttempt.current = startAttempt;
  }
  const [slowAttempt, setSlowAttempt] = useState('');
  const [startVersions, setStartVersions] = useState<{
    attempt: string; loading?: boolean; data?: TitleVersions; open?: boolean; message?: string;
  }>();
  const failure = failureOf(state, view);
  const awaitingStart = presentedAttempt.current !== startAttempt && !failure && !state.retrying
    && !state.pendingVersionId && !state.restoringVersionCursor && !state.plan?.sourceFailure && (!state.plan || view.waiting);
  useEffect(() => {
    if (!awaitingStart) return;
    const timer = setTimeout(() => setSlowAttempt(startAttempt), START_WAIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingStart, startAttempt]);
  const slowStart = awaitingStart && slowAttempt === startAttempt;
  const currentStartVersions = startVersions?.attempt === startAttempt ? startVersions : undefined;
  const failed = failure ? { ...failure, message: currentStartVersions?.message || failure.message }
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
  const waiting = !failed && !slowStart && !seeking && (!state.plan || view.waiting);
  const sendLive = (command: CommandInput) => {
    const plan = state.plan;
    if (command.type === 'catchUp' && (plan?.live?.timeshift || plan?.live?.mode === 'startOver'))
      setLiveSeek({ sessionId: plan.sessionId, generation: plan.seekGeneration });
    state.send(command);
  };
  const live = useLiveWatchChrome(state.plan, snapshot, state.target, sendLive, seeking ? liveSeek.seconds : undefined, seeking);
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
  // Next episode keeps this chrome: no run of taps, its badge or a quick step's target carries into
  // another title or session.
  useEffect(() => {
    interrupt();
    lastStep.current = null;
    setTapped(null);
  }, [watching]);
  const idle = useIdle(holdsChrome({
    state: view.state, started: playedSession.current === watching,
    panelOpen: opened !== null || info, active, failed: !!failed,
  }));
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
    setOpened('quality');
    idle.wake();
  } : !state.plan && state.target && state.startVersion
    ? () => requestStartVersions(state.target!.id) : undefined;
  useEffect(() => {
    if (failure?.versionUnavailable) setOpened(null);
  }, [failure?.versionUnavailable]);
  // A menu opening or closing, the player's own quality offer included, ends a run of picture taps.
  useEffect(interrupt, [opened]);
  const chromeUp = idle.visible || !!failed;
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
  const start = upNextStart(state.plan?.markers, duration);
  // Stepped on every report, Up Next deferred or not, so the end reads the same whichever end arrives first.
  const server = state.plan?.state === 'ended';
  const endWatch = useRef(END_WATCH_INITIAL);
  const watch = watchEnd(endWatch.current, { sessionId: state.plan?.sessionId ?? '', server, state: view.state,
    position: view.position, duration });
  useLayoutEffect(() => { endWatch.current = watch; }, [watch]);
  const ended = upNextEnded(watch, state.sessionCompleted === true);
  const choices = state.playbackChoices ?? defaultPlaybackChoices;
  const autoplayEligible = !!state.autoplay?.enabled && state.routeFocused !== false && !failed && !!state.plan
    && !state.autoplaySleepEnded && (!state.sleep || state.sleep.value.mode === 'off')
    && !live.live && !live.archive;
  const playbackBusy = active || settlingSeek || opened !== null || info || snapshot?.seekTarget != null;
  const upNext = useUpNext({
    titleId: state.target?.id ?? '',
    next: state.nextEpisode ?? null,
    eligible: autoplayEligible,
    busy: playbackBusy,
    startSource: start && view.position >= start.seconds ? start.source : null,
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
  useEffect(() => { onUpNextVisible?.(showUpNext); }, [onUpNextVisible, showUpNext]);
  const dismissUpNext = () => {
    card?.dismiss();
    idle.wake();
  };

  // A channel's rewind window bounds every seek; one that reaches the live edge goes back to live.
  const rewind = live.live && live.window?.seekable ? live.window : null;
  const seek = (seconds: number, toLive = !!rewind && seconds >= rewind.edge - 0.5, viewer = true) => {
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
    lastStep.current = { seconds, at: Date.now() };
    send({ type: 'seek', seconds });
  };
  const recentStep = () =>
    lastStep.current && Date.now() - lastStep.current.at < STEP_MEMORY_MS ? lastStep.current.seconds : null;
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
    seek(to, toLive);
  };
  /** How far a double tap's step would move the picture (picture-tap.ts). */
  const stepReach = (delta: number) => tapReach(delta, {
    blocked, live: live.live, archive: !!live.archive, window: rewind, engineWindow: engineWindow(state.snapshot?.live),
    duration: view.duration, ...stepTarget(delta),
  });
  const toggle = (menu: Exclude<Opened, null>) => {
    // One version read per opening of the quality menu, never a poll while it stands open.
    if (menu === 'quality' && opened !== 'quality') state.refreshVersions?.();
    setOpened(current => (current === menu ? null : menu));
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
    setOpened(null);
    setPanel(next.state);
  };
  const openInfo = (input: InfoInput) => handleInfo({ type: 'activate', input });
  const rowInfoAvailable = rowInfoAllowed({ visible: idle.visible, presented: infoPresented || !!opened, upNext: showUpNext, failed: !!failed, active: state.routeFocused !== false });
  const openRowInfo = (opener: string) => handleInfo({ type: 'activate', input: 'remote', opener });
  const enterRowInfo = (move: FocusMove) => {
    const opener = rowInfoFromMove(move, {
      supported: isTvFormFactor() && (!isTvFocus() || reportsFocusMoves()),
      available: rowInfoAvailable, origin: rowOrigin.current, controls: rowControls.current,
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
    const playing = undo ? undo === 'play' : view.playing;
    if (playing) live.leftLive();
    if (!view.ended && state.plan) send({ type: playing ? 'pause' : 'play' });
  };
  const play = () => {
    if (card?.prompt) { card.play(); return; }
    const undone = takeUndo() !== null;
    if (!view.ended && state.plan && (undone || !view.playing)) send({ type: 'play' });
  };
  const pause = () => {
    const undone = takeUndo() !== null;
    live.leftLive();
    if (state.plan && (undone || view.playing)) send({ type: 'pause' });
  };

  const timelineFacts = { blocked, live: live.live, liveSeekable: !!live.window?.seekable, duration: view.duration };
  const wake = (focus?: Reveal) => {
    if (focus) setReveal(focus);
    if (Platform.isTV && keepsStageOnReveal(focus, {
      visible: idle.visible, systemFocus: systemTvFocus(), pressFocus: reportsPressFocus(), focusGuard: reportsFocusGuard(),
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

  const guidedTV = guidedTvFocus();
  const backAction = watchBackAction({
    tv: isTvFocus(),
    routeFocused: state.routeFocused !== false,
    upNext: showUpNext,
    menuOpen: opened !== null,
    info,
    failed: !!failed,
    disc: !!state.disc,
    controlsVisible: idle.visible,
  });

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
    toggleInfo, enterRowInfo,
    fullscreen: toggleFullscreen,
    closeMenu: card ? dismissUpNext : () => setOpened(null),
    backAction,
    closeInfo, infoOpen: info,
    hideControls: idle.hide,
    liveKey: live.live || live.archive ? live.key : undefined,
    liveSteps: !!rewind,
    alertKey: takeToastKey,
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
    seek(skipChoice.action.toSeconds, false, false);
  });
  const skip = skipChoice?.mode === 'button' ? skipChoice.action : null;
  const fade = bottomFade(look);
  const skipBottom = surfaces.lift + (chromeUp && barHeight > fade ? barHeight - fade + look.size(look.small ? 8 : 12) : look.size(look.small ? 20 : 44));

  // Touch: a tap on the picture shows a hidden chrome, or hides a standing one (closing a menu first);
  // a second tap on the same half steps by the chosen interval (picture-tap.ts).
  const tapStage = (event: GestureResponderEvent) => {
    upNext.activity();
    // Every press takes the gesture's mark, so no later click can use it.
    const finger = fingerPress(gesture.current, event.nativeEvent, { pointers: !!pointerEvents, mouse: androidMouse }, Date.now());
    gesture.current = NO_GESTURE;
    if (opened) {
      setOpened(null);
      lastTap.current = NO_TAP;
    }
    // A mouse click on the picture plays or pauses (and shows the chrome), as in every desktop
    // web player; a double click changes full screen only (picture-click.ts). A finger or a pen
    // taps, on a touch screen beside a mouse too.
    else if (POINTER_CLICKS && !finger) {
      const undo = takeUndo();
      const click = pictureClick(lastClick.current, {
        now: Date.now(),
        playing: undo ? undo === 'play' : view.playing,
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
  const measuredControlsTop = barHeight > fade ? barBottom - barHeight + fade : undefined;
  const controlsTop = chromeUp && !failed ? measuredControlsTop ?? Infinity : Infinity;
  const topBarFade = topFade(look);
  const topBarClearance = topBarHeight > topBarFade ? topBarHeight - topBarFade + look.size(8) : 0;
  const topClearance = Math.max(top, topBarClearance);
  const headerAnchor = look.stackFacts ? topClearance : top;
  // A failure card's menus float over it: opening one does not move or resize the card.
  const bottomBarVisible = idle.visible && !failed;
  const bottomClearance = surfaces.lift + (bottomBarVisible && barHeight > fade ? barHeight - fade : 0);
  const centerStatus = statusLayout({
    width: Math.max(0, width - frame.left - frame.right),
    height: Math.max(0, height - frame.top - frame.bottom),
    topInset: chromeUp ? topClearance : 0,
    bottomInset: bottomClearance,
    scale: look.scale,
    small: look.small,
  });
  const castHeight = look.size(look.short ? 44 : 56);
  const castBounds = choices.showCastWhenPaused && view.state === 'paused' && !waiting && !active
    && !opened && !info && !card && state.routeFocused !== false && !!state.cast?.people.length
    ? pausedCastBounds(controlsTop, frame.top, headerAnchor, castHeight, look.size(look.small ? 8 : 12),
      skip ? look.size(PLAYER_BUTTON_WIDTH + (look.small ? 8 : 12)) + 2 : 0)
    : undefined;
  const hasPanel = chromeUp && !failed && opened !== null && !(opened === 'chapters' && Platform.OS === 'web' && !look.small);
  const panelRight = width - frame.right - look.gutter;
  const rowPadding = look.small ? (look.short ? 6 : 18) : look.size(30);
  const panelBottom = barBottom - rowPadding - rowHeight - look.size(12);
  const portrait = look.small && height > width;
  const menuHeight = Math.round(Math.min(
    (height - frame.top - frame.bottom) * 0.55,
    portrait ? Math.max(44, panelBottom - video.top - Math.min(128, (video.bottom - video.top) * 0.55)) : Infinity,
  ));
  const wide = opened === 'quality' && (state.plan?.versions?.length ?? 0) > 1;
  const panelWidth = menuLayout?.menu === opened ? menuLayout.width :
    portrait && !wide ? panelRight - frame.left - look.gutter : look.size(wide ? 420 : 320);
  const panelHeight = menuLayout?.menu === opened ? Math.min(menuHeight, menuLayout.height) : menuHeight;
  const panels: CaptionRect[] = [];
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
  const castVisible = !!castBounds;
  const controlsInset = captionInsets(picture, video, controlsTop).bottom;
  const { left, right, top: captionTop, bottom } = captionInsets(picture, video, castBounds?.top ?? controlsTop, panels);
  useLayoutEffect(() => {
    if (!onCaptionInsets) return;
    const target = { left, right, top: captionTop, bottom };
    const from = captionCurrent.current;
    const put = (value: CaptionInsets) => {
      captionCurrent.current = value;
      onCaptionInsets(value);
    };
    // Reserve the cast band before painting the strip. Animate the cue back after it leaves.
    if (!from || look.still || castVisible) { put(target); return; }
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
  }, [left, right, captionTop, bottom, controlsInset, look.still, castVisible, onCaptionInsets]);
  // Give the cue its column/band before mounting the panel. Closing removes the
  // panel immediately so the cue has room to return along the same path.
  const [presentedMenu, setPresentedMenu] = useState<Opened>(null);
  useEffect(() => {
    if (!hasPanel || look.still) { setPresentedMenu(opened); return; }
    const timer = setTimeout(() => setPresentedMenu(opened), CAPTION_MOVE_MS + 34);
    return () => clearTimeout(timer);
  }, [opened, hasPanel, look.still]);
  // Fade across the whole picture, including the area under side insets or a book's other pane.
  const bleed = useMemo(() => (look.small ? { left: -frame.left, right: -frame.right } : undefined), [look.small, frame.left, frame.right]);
  const steady = useSteady({
    toggleFullscreen, openInfo, openRowInfo, recoverRowInfo, restoreRowInfo,
    stepFrom: recentStep, seek, seekBy, toggle, closeMenu: () => setOpened(null),
    timelineFocus: (focused: boolean) => { if (focused) setStageKept(false); },
    onMenuLayout: (width: number, height: number) => setMenuLayout(previous =>
      previous?.menu === opened && previous.width === width && previous.height === height
        ? previous : { menu: opened, width, height }),
  });
  // Keep the measured card available while the sheet animates out.
  const infoCard = infoLayout && <InfoCard closeRef={closeRef} look={look} view={view} {...infoLayout} compact={centerStatus.compact}
    onSourceLayout={event => setInfoSourceHeight(event.nativeEvent.layout.height)}
    onClose={closeInfo} onLayout={event => {
      const { x, y, width, height } = event.nativeEvent.layout;
      setInfoBounds(previous => previous?.left === x && previous.top === y &&
        previous.right === x + width && previous.bottom === y + height
        ? previous : { left: x, top: y, right: x + width, bottom: y + height });
  }} />;

  // Kept only while the timeline is still a hand-off target, rechecked each render (stage-input.ts).
  const kept = stageStillKept(stageKept, timelineFacts);
  const stageInput = stageInputMounted({ tv: Platform.isTV, visible: idle.visible, kept, upNext: showUpNext, failed: !!failed });
  // Kept through a reveal, the view is no destination of its own for accessibility.
  const stageHidden = Platform.isTV && idle.visible && stageInput;
  useLayoutEffect(() => {
    if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-stage', mounted: stageInput, kept });
    if (!stageInput || !kept) setStageKept(false);
  }, [stageInput, kept]);
  // The host keeps the picture focused while a press begun on it is down, for as long as it is mounted.
  useLayoutEffect(() => {
    if (!stageInput) return;
    guardRemoteFocus(PICTURE_TEST_ID, SCRUBBER_TEST_ID, PLAYER_CLAIM_IDS);
    return () => guardRemoteFocus(null);
  }, [stageInput]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" testID="player-chrome"
      nativeID={guidedTV && state.routeFocused !== false ? 'vela-player-transport' : undefined} onTouchStart={upNext.activity}>
      {/* On TV remove the picture's focus destination on reveal, rather than leaving a
          mounted preferred target competing with the control row during native layout. On a
          host with the native focus guard (Apple TV) a timeline reveal from the picture keeps it,
          not preferred, until focus has left it, since moving focus would cancel a press begun on
          it (stage-input.ts). */}
      {stageInput && <Pressable
        accessible={false}
        testID={PICTURE_TEST_ID}
        // The remote shortcut owns Select on the picture when the host supplies its focus.
        onPress={guidedTV || reportsPressFocus() ? undefined : tapStage}
        onPointerDown={pictureDown}
        onPointerUp={pictureUp}
        onPointerCancel={pictureCancel}
        style={StyleSheet.absoluteFill}
        focusable={isTvFocus() ? stageInputFocusable(idle.visible, kept) : Platform.OS === 'android'}
        // Focus has left the kept picture: it goes.
        onBlur={kept ? () => { if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-stage', blur: true }); setStageKept(false); } : undefined}
        accessibilityElementsHidden={stageHidden || undefined}
        importantForAccessibility={stageHidden ? 'no-hide-descendants' : undefined}
        // A skip button over the hidden chrome takes focus instead, so select skips.
        hasTVPreferredFocus={Platform.isTV && !skip && !idle.visible}
      />}
      {/* A touch on an overlay's control ends a run of picture taps, as one on the chrome's does. */}
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none" onTouchStart={interrupt} onPointerDown={interrupt}>
        <PlayerOverlays look={look} surfaces={surfaces} chrome={chromeUp} top={headerAnchor}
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
      <View style={[StyleSheet.absoluteFill, frame]} pointerEvents="box-none" onTouchStart={interrupt} onPointerDown={interrupt}>
      {!card ? <>
      {/* Each bar holds its own edge: on a short screen they overlap at the middle rather than
          push the controls off the bottom. On TV, moving focus along a bar keeps the chrome up:
          the focus engine takes those presses, so they never reach the remote's event stream,
          but a control's focus bubbles to its bar (and counts only while the chrome stands). */}
      <View style={styles.top} pointerEvents="box-none" onFocus={tv ? idle.stir : undefined}
        onLayout={event => setTopBarHeight(event.nativeEvent.layout.height)}>
        <TopBar facts={view.facts} closeButton={closeButton} openInfo={failed ? undefined : steady.openInfo} look={look} title={state.title} visible={idle.visible || !!failed} onClose={state.close} bleed={bleed} />
      </View>
      {/* Alert toasts stay under the bars so a menu always covers them. */}
      <PlayerToasts active={state.routeFocused !== false} keysBlocked={opened !== null} look={look} top={chromeUp ? headerAnchor : look.small ? 18 : look.size(30)} playingChannelId={live.live ? live.channelId : ''}
        right={info && !failed && !look.small ? look.gutter + look.size(300) + look.size(14) : undefined} />
      <View style={[styles.bottom, { bottom: surfaces.lift }, opened === 'quality' && (state.plan?.versions?.length ?? 0) > 1 && styles.menuAboveStatus]}
        pointerEvents="box-none" onFocus={tv ? idle.stir : undefined} onLayout={event => setBarHeight(event.nativeEvent.layout.height)}>
        <BottomBar rowOrigin={rowOrigin} rowControls={rowControls} closeButton={closeButton} rowInfoAvailable={rowInfoAvailable}
          openRowInfo={steady.openRowInfo} recoverRowInfo={steady.recoverRowInfo} openInfo={steady.openInfo}
          look={look}
          state={controlsState}
          view={view}
          visible={idle.visible && (!failed || opened === 'quality')}
          reveal={reveal}
          stepFrom={steady.stepFrom}
          remoteTimeline={remoteTimeline}
          onTimelineFocus={steady.timelineFocus}
          blocked={blocked}
          opened={opened}
          presentPanel={!hasPanel || presentedMenu === opened}
          info={info}
          menuHeight={menuHeight}
          onRowLayout={setRowHeight}
          onMenuLayout={steady.onMenuLayout}
          bleed={bleed}
          send={send}
          toggleFullscreen={steady.toggleFullscreen}
          seek={steady.seek}
          seekBy={steady.seekBy}
          toggle={steady.toggle}
          closeMenu={steady.closeMenu}
          onActive={setActive}
          live={live}
          overlay={overlay}
          overlaySwitches={surfaces.switches}
        />
      </View>
      {castBounds && state.cast ? <PausedCast look={look} people={state.cast.people} openPerson={state.cast.openPerson}
        bottom={height - frame.bottom - castBounds.bottom} height={castHeight}
        availableWidth={Math.max(0, width - frame.left - frame.right - look.gutter * 2)} /> : null}
      {/* Over the bottom bar's fade (which would dim it and take its presses); gone while a menu is open. */}
      {skip && !opened ? <SkipButton look={look} action={skip} next={manualNext} bottom={skipBottom} chromeUp={idle.visible} seek={seek} /> : null}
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
          onRetry={() => {
            setRetryCount(count => count + 1);
            state.retry();
          }}
          chooseVersion={chooseStartVersion}
          useAutomatic={failed && !failed.slowStart && !failed.capacity && !failed.unreleased && !failed.switchLoop ? state.useAutomatic : undefined}
          useOriginal={state.startFailure?.streamingCap && state.streaming ? () => {
            const streaming = state.streaming!;
            streaming.set({ [streaming.metered ? 'mobile' : 'wifi']: 'original' });
            state.retry();
          } : undefined}
          onClose={state.close}
          zap={live.live && live.canZap ? live.zap : undefined}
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
      {!idle.visible && !failed ? <LiveNotice look={look} watch={live} lift={surfaces.lift} /> : null}
      {(state.liveRecoveryNotice || state.versionMessage || state.qualityNotice) && !failed ? (
        <View pointerEvents="none" accessibilityLiveRegion="polite"
          testID={state.liveRecoveryNotice ? 'player-live-recovery-notice' : state.versionMessage ? 'player-version-notice' : 'player-quality-notice'}
          style={{ position: 'absolute', top: Math.max(headerAnchor, top + look.size(64)), alignSelf: 'center', maxWidth: '80%',
            paddingVertical: look.size(8), paddingHorizontal: look.size(14), borderRadius: look.radiusControl, backgroundColor: look.scrim }}>
          <Text style={look.text(14, 500, look.ink)}>{state.liveRecoveryNotice || state.versionMessage || state.qualityNotice}</Text>
        </View>
      ) : null}
      </> : (
        <UpNextCard episode={card.episode} look={look} width={width - frame.left - frame.right} height={height - frame.top - frame.bottom}
          deadline={card.deadline} remainingMs={card.remainingMs} countdownMs={card.countdownMs} waitingForEnd={card.waitingForEnd}
          prompt={card.prompt} preferPlay play={card.play} dismiss={dismissUpNext} />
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
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  menuAboveStatus: { zIndex: 1 },
});
