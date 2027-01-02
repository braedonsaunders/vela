// One watch session on the client, over core's playback slice: start it when the route opens and
// stop it when the route leaves, number the chrome's commands for the view, take the view's
// snapshots and failures, and hand the engine's session commands and observations to core, which
// talks to the server and follows the session. Core owns the server; this owns the order of things.
import { forcedMute, quietPlayback } from '../../quiet-playback';
import { isTvFormFactor } from '../../tv-focus';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { hasLivePictureRecovery, AUDIO_SHAPING_OFF, audioShapingDSP, shapingActive, shapingFor, adaptiveVodPolicy, AWAKE, hasResumePosition, commandOrigin, deliveryWatch, discReachedEnd, discTitleDuration, heardDelivery, msg, playerAdapts, recoveredPath, stepDown, TV_DESKTOP_FLOOR_BPS, sleepDue, sleepFrom, VelaError, versionUnavailableReason, withSessionVersions, type PlaybackChoices, type PlaybackState, type PlaybackTarget, type Sleep, type SleepMode, type StartRefusal, type StreamingSettings } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import type { AudioShaping, ImageSubtitleFormat, PlaybackPlan, SeekReason } from '@vela/protocol/types';
import type { BufferedSeek, Command, Failure, PlaybackSound, RecoveryRefusal, Snapshot, VelaPlayerProps, WarmAdmission } from '@vela/player-api';
import { playbackTimeline } from './timeline';
import type { ChromeTarget, CommandInput, PlayerChromeState, StartRetrying } from './context';
import { belongs, reopenAutomatic, confirmedQuality, manualRetryPosition, needsNewSession, planSource, presentedAfter, qualityReached, restartAt, settlePick, type ConfirmedQuality, type PendingPick } from './present';
import { pictureProgress } from './picture-progress';
import { clockMoved, clockRedrawMs, nativeClockMoved, paceSnapshot, withClock, type Paced } from './snapshot-pace';
import { nativeDeliveryObservation } from './session-delivery';
import { backgroundCheckpoint, liveReturnsToEdge, stopsInBackground } from './background';
import { useImageSubtitles } from './image-subtitles';
import { ownedStartFailure, startFailure, startRetrying } from './start-failure';
import { initialPlaybackSound, playbackSound, reportedPlaybackSound, watchViewControls } from './sound';
import { preparingRetry, versionRetryNotice, versionSwitchRequestBudget, VERSION_SWITCH_LIMIT_MS } from '../versions';
import { matchesWatch, watchNeedsRestart } from './watch-focus';
import { failedVersionSwitch, selectedRecoveryVersion, versionCanRecoverInSDR, versionPictureReady, versionRecoveryStage, versionStillLoading, versionSwitchOrigin, versionSwitchOutcome } from './version-switch';
import { canSeekLocally } from './local-seek';
import { seekReports } from './seek-report';
import { livePaceWatch } from './live-pace';
import { seekBurst } from './seek-burst';
import { watchUpNextSeek } from './up-next-model';
import { watchPlaybackSnapshot } from './watch-playback-state';

const SEEK_BURST_MS = 90;
const LOCAL_SEEK_COMMAND_MS = 5_000;
/** The native players give up a seek the server never answers after 10 s. A kept timeline target ends this long after
 * it was sent (a host that reports nothing, or a give-up report not yet nearer the target than where it left), unless
 * the player's latest report still carries it under way. */
const SENT_SEEK_MS = 11_000;
/** The viewer's own jump back is not a player that keeps falling behind. */
const VIEWER_MOVE_MS = 2_500;

/** A kept timeline seek's target while it still stands: not refused, and sent within the limit or still carried by the
 * player's latest report. */
function liveTarget(sent: { seconds: number | null; until: number; latestMatches: boolean }): number | undefined {
  return sent.seconds !== null && (performance.now() <= sent.until || sent.latestMatches) ? sent.seconds : undefined;
}
const LOCAL_SEEK_BUFFERING_MS = 1_250;

export interface PlaybackSession {
  chrome: Omit<PlayerChromeState, 'title' | 'close'>;
  /** The props the route hands VelaPlayerView. */
  view: VelaPlayerProps;
  /** Stop the session on the server (the route then leaves). */
  stop(): void;
}

/** A live channel whose session another owner (the live controller's tile) starts and holds. */
export interface LiveSessionOwner {
  kind?: 'disc';
  plan: PlaybackPlan | null;
  presented?: boolean;
  picturePresented?: boolean;
  /** Sound of the guide preview when it passes its session to the fullscreen view. */
  initialSound?: PlaybackSound;
  defaultMuted?: boolean;
  /** Why the owner could not start the channel, once it gave up. */
  failure: StartRefusal | null;
  /** The owner is asking again on the server's terms. */
  retrying: StartRetrying | null;
  snapshot(snapshot: Snapshot): void;
  /** The viewer's Try again: the owner starts the channel afresh. */
  retry(): void;
  updatePlan(plan: PlaybackPlan): void;
}

/** Media3 (Android) and Aether (iOS, tvOS) play a server path at the one rate it has: a stream the network cannot
 * carry steps down to the plan's adaptive HLS path, else a server transcode (core delivery.ts). Both engines report
 * the bytes they receive (loadProgress), which measure the throughput the observations report. The web engine picks
 * HLS renditions itself and asks for no adaptive path. */
const STEPS_DOWN = Platform.OS === 'android' || Platform.OS === 'ios';
/** How often the evidence is weighed (snapshots arrive four times a second). */
const STEP_CHECK_MS = 1000;
/** How long the step-down notice stands. */
const QUALITY_NOTICE_MS = 6000;


/** Native handhelds offer both picture modes. The watch route opts in on compact web. */
const HANDHELD_PICTURE_CHOICE = Platform.OS === 'ios' || Platform.OS === 'android';

/** `shownAway`: whether the player's picture stays on screen while the app is in the background (Android's
 * picture-in-picture window), read as the app leaves the foreground; the watch then goes on. */
export function usePlaybackSession(target: PlaybackTarget, owner?: LiveSessionOwner, shownAway?: () => boolean, webPicture = false, playbackRequest?: string, focused = true, playActionId?: string, fetchMedia?: Parameters<typeof useImageSubtitles>[1], bufferedSeek?: (seek: BufferedSeek) => void, nativeControls = false, retainGuide = false, initialCommandId = 0, reminderStart?: string): PlaybackSession {
  const pictureChoice = isTvFormFactor() || HANDHELD_PICTURE_CHOICE || webPicture;
  const vela = useVela();
  const selectPlayback = useMemo(() => retainGuide ? watchPlaybackSnapshot() : (state: { playback: PlaybackState }) => state.playback, [retainGuide]);
  const playback = useVelaState(selectPlayback);
  const titleLoudness = useVelaState(state => target.kind === 'title' ? state.titles[target.id]?.value?.title[0]?.loudness : undefined);
  const airDate = useVelaState(state => target.kind === 'title' ? state.titles[target.id]?.value?.title[0]?.airDate : undefined);
  const settings = useVelaState(state => state.playerSettings);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [pictureInPictureWindow, setPictureInPictureWindow] = useState(false);
  // The chrome normally redraws for a report that only moves the clock once a second (snapshot-pace.ts).
  const paced = useRef<Paced | null>(null);
  const shownSnapshot = useRef<Snapshot | null>(null);
  /** The chrome rests out of sight (chromeQuiet): the clock is drawn less often (clockRedrawMs). */
  const quiet = useRef(false);
  const chromeQuiet = useCallback((value: boolean) => { quiet.current = value; }, []);
  const latest = useRef<Snapshot | null>(null);
  const latestSnapshot = useCallback(() => latest.current, []);
  const upNextSeek = useRef<ReturnType<typeof watchUpNextSeek>>(undefined);
  /** Pinned performance stats: for this watch only, kept through sources and the next episode (one mounted route). */
  const [statsPinned, pinStats] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [refused, setRefused] = useState('');
  const startupSound = () => initialPlaybackSound(owner?.initialSound, owner?.defaultMuted, quietPlayback(), forcedMute());
  const guideSound = target.kind === 'channel' || target.kind === 'programme' || target.kind === 'library-live';
  const [soundScope, setSoundScope] = useState(guideSound);
  const [sound, setSound] = useState(startupSound);
  if (soundScope !== guideSound) {
    setSoundScope(guideSound);
    setSound(startupSound());
  }
  // A transport command belongs to the session it was sent on.
  const [recoveryRefusal, setRecoveryRefusal] = useState<RecoveryRefusal>();
  const [sent, setSent] = useState<{ command: Command | undefined; on: string }>({ command: undefined, on: '' });
  const nextId = useRef(initialCommandId);
  type LocalSeek = { plan: PlaybackPlan; seconds: number; until: number };
  const [localSeek, setLocalSeekState] = useState<LocalSeek>();
  const localSeekRef = useRef<LocalSeek | undefined>(undefined);
  const setLocalSeek = useCallback((seek?: LocalSeek) => {
    localSeekRef.current = seek;
    setLocalSeekState(seek);
  }, []);
  const lastSeekInput = useRef(-Infinity);
  useEffect(() => {
    if (!localSeek) return;
    const timer = setTimeout(() => {
      if (localSeekRef.current === localSeek) setLocalSeek(undefined);
    }, LOCAL_SEEK_COMMAND_MS);
    return () => clearTimeout(timer);
  }, [localSeek, setLocalSeek]);
  // The host may apply the command after the next render. Time the spinner from the
  // engine's first waiting report so command delivery doesn't consume the grace period.
  const localSeekWaiting = !!localSeek && belongs(snapshot, localSeek.plan)
    && (snapshot.waiting || snapshot.seekTarget !== null || snapshot.state === 'buffering');
  useEffect(() => {
    if (!localSeekWaiting) return;
    const timer = setTimeout(() => {
      if (localSeekRef.current === localSeek) setLocalSeekState(undefined);
    }, LOCAL_SEEK_BUFFERING_MS);
    return () => clearTimeout(timer);
  }, [localSeek, localSeekWaiting]);
  const [confirmedPick, setConfirmedPick] = useState<ConfirmedQuality>();
  const pendingQuality = useRef(0);
  const pendingQualitySource = useRef<number | undefined>(undefined);
  const [pendingQualityId, setPendingQualityId] = useState<string>();
  /** The viewer's quality pick awaiting the engine, read synchronously when the engine asks the server. */
  const qualityPick = useRef<string | undefined>(undefined);
  qualityPick.current = pendingQualityId;
  /** Deliberate audio/subtitle picks awaiting engine confirmation before remembering for the series. */
  const pendingAudio = useRef<(PendingPick & { commandId: number }) | null>(null);
  const pendingSubtitle = useRef<(PendingPick & { commandId: number }) | null>(null);
  const [pendingVersionId, setPendingVersionId] = useState<string>();
  const [versionMessage, setVersionMessage] = useState('');
  const [rollbackMessage, setRollbackMessage] = useState('');
  const [restoringVersion, setRestoringVersion] = useState<{
    position: number; versionId: string | null; duration?: number; abandoned?: boolean;
  }>();
  const [slowVersion, setSlowVersion] = useState<{ restore: NonNullable<typeof restoringVersion>; stage: string }>();
  const versionAttempt = useRef(0);
  const versionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const versionDeadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const versionRequest = useRef<AbortController | undefined>(undefined);
  const observeVersionSwitch = useRef<((sample: Snapshot | null) => boolean) | undefined>(undefined);
  const position = useRef(0);
  const paused = useRef(false);
  /** Delivery evidence for an automatic step down (delivery.ts), when it was last weighed, and the session the
   * viewer chose a quality on (an automatic step never overrides that). */
  const delivery = useRef(deliveryWatch());
  const deliveryChecked = useRef(0);
  const viewerQuality = useRef('');
  const automated = useRef<{ sessionId: string; pathId: string; previous: string[] } | null>(null);
  const deliverySwitch = useRef<string | null>(null);
  const [qualityNotice, setQualityNotice] = useState('');
  const presented = useRef(false);
  /** A TV timeline seek already sent to the player, until a report presents a picture again: Home records its
   * target (`seconds`, until the seek ends) and the viewer's pause intent. The app can be suspended before the
   * player reports the new picture. */
  const committedSeek = useRef<{
    seconds: number | null; left: number[]; sessionId: string; sourceGeneration: number; commandId: number; until: number;
    latestMatches: boolean;
  } | null>(null);
  /** The viewer's latest play or pause intent: an explicit Play or Pause, or the player's own report of playing or
   * paused (system remote controls reach the player without passing here). Other states say nothing about it. */
  const pauseIntent = useRef<boolean | null>(null);
  /** The same intent for the controls, which offer Pause while a title that is meant to play still loads. */
  const [heldPaused, setHeldPaused] = useState(false);
  const intend = useCallback((pause: boolean | null) => {
    pauseIntent.current = pause;
    setHeldPaused(pause === true);
  }, []);
  const nativePlayIntent = useCallback((pause: boolean) => {
    viewerPaused.current = pause;
    livePace.viewerMoved();
    intend(pause);
    setRefused('');
  }, [intend]);
  const [seekReport] = useState(seekReports);
  const [livePace] = useState(livePaceWatch);
  const nativeSeekIntent = useCallback((_seconds: number, reason: SeekReason = 'timeline') => {
    seekReport.ask(reason, Date.now());
    livePace.viewerMoved();
    presented.current = false;
    committedSeek.current = null;
    setRefused('');
  }, [seekReport]);
  const reported = useRef<Snapshot | null>(null);
  /** The source whose picture React has seen move: until then the native clock is not enough (the start card waits for it). */
  const pictureSeen = useRef('');
  const { kind, id } = target;
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const external = owner !== undefined;
  const ownedPlan = owner?.plan;
  const ownedId = ownedPlan?.sessionId ?? '';

  const plan = matchesWatch(target, playback.target) ? playback.plan : null;
  const sessionId = plan?.sessionId ?? '';
  const [seeks] = useState(() => seekBurst<number>(SEEK_BURST_MS));
  const sourceGeneration = plan?.sourceGeneration;
  const timeline = useMemo(() => playbackTimeline(() => {
    const active = vela.getState().playback.plan;
    return !!active && active.sessionId === sessionId && active.sourceGeneration === sourceGeneration;
  }, Platform.isTV && !external), [vela, kind, id, sessionId, sourceGeneration, external]);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  useLayoutEffect(() => () => {
    timeline.discard();
    seeks.cancel();
    committedSeek.current = null;
  }, [timeline, seeks]);
  useLayoutEffect(() => () => seeks.focusChanged(), [seeks, focused]);
  useLayoutEffect(() => {
    if (!focused) timeline.finishHold();
  }, [focused, timeline]);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  // The file showing, which a track pick names a track of.
  const sourceRef = useRef(planSource(plan));
  sourceRef.current = planSource(plan);

  useEffect(() => {
    if (!external || !ownedPlan) return;
    void vela.playback.attach(target, ownedPlan, owner?.kind, ownerRef.current?.presented,
      target.kind === 'channel' ? {
        picturePresented: ownerRef.current?.picturePresented,
        takeReplacement: plan => ownerRef.current?.updatePlan(plan),
      } : undefined).catch(error => console.warn('Playback attach failed', error));
    return () => vela.playback.detach(ownedPlan.sessionId);
  }, [vela, external, ownedId, kind, id, owner?.kind]);

  useEffect(() => {
    if (external && playback.plan && playback.target?.id === id) ownerRef.current?.updatePlan(playback.plan);
  }, [external, playback.plan, playback.sessionId, ownedId, id]);

  useLayoutEffect(() => {
    if (!focused || kind !== 'channel') return;
    return vela.playback.watchChannel(id);
  }, [vela, focused, kind, id]);

  const begin = useCallback(
    (positionSeconds?: number, versionId?: string | null, actionId?: string) => {
      timelineRef.current.discard();
      seeks.cancel();
      committedSeek.current = null;
      intend(null);
      automated.current = null;
      delivery.current = deliveryWatch();
      paced.current = null;
      shownSnapshot.current = null;
      latest.current = null;
      reported.current = null;
      setSnapshot(null);
      setFailure(null);
      setRefused('');
      setConfirmedPick(undefined);
      pendingQuality.current = 0;
      pendingQualitySource.current = undefined;
      setPendingQualityId(undefined);
      pendingAudio.current = null;
      pendingSubtitle.current = null;
      // A start at the item's own position (a new request for it) is not where the last session presented.
      if (positionSeconds === undefined) presented.current = false;
      const from = hasResumePosition(target) && positionSeconds !== undefined ? { positionSeconds } : {};
      const version = kind === 'title' && versionId === null
        ? { versionId: undefined, mediaSourceId: undefined, audioTrackId: undefined }
        : kind === 'title' && versionId ? { versionId, mediaSourceId: undefined, audioTrackId: undefined } : {};
      if (target.kind !== 'title' || !actionId || !vela.playback.takeTitleStart(target, actionId)) {
        void vela.playback.start({ ...target, ...from, ...version } as PlaybackTarget, actionId);
      }
    },
    [vela, seeks, kind, id, hasResumePosition(target) ? target.positionSeconds : undefined, target.kind === 'title' ? target.mediaSourceId : undefined, target.kind === 'title' ? target.audioTrackId : undefined, target.kind === 'title' ? target.versionId : undefined],
  );

  // A position belongs to the item it was reported for: another item (Next Episode) starts without it.
  useEffect(() => {
    presented.current = false;
    position.current = 0;
    reported.current = null;
  }, [kind, id]);

  const away = useRef<(ReturnType<typeof backgroundCheckpoint> & {
    source?: Pick<PlaybackPlan, 'sessionId' | 'sourceGeneration'>;
  }) | null>(null);

  // A retained route can unmount after another watch has taken over.
  const stop = useCallback((suspending = false) => {
    if (!suspending && away.current?.source) away.current = null;
    timelineRef.current.discard();
    seeks.cancel();
    committedSeek.current = null;
    if (kind === 'channel') vela.playback.cancelSilentSource(id);
    if (!external && matchesWatch(target, vela.getState().playback.target)) void vela.playback.stop();
  }, [vela, external, kind, id, seeks]);

  useLayoutEffect(() => {
    if (!id || external) return;
    if (reminderStart && kind === 'channel') {
      if (!vela.playback.takeReminderChannel(id, reminderStart))
        setFailure({ message: msg('liveReminder.noStream'), kind: 'source', recoverable: false });
    } else begin(undefined, undefined, playActionId);
    return stop;
  }, [id, kind, vela, begin, external, playbackRequest, stop, playActionId, reminderStart]);

  // Person and title pages can cover a watch without replacing its playback.
  const wasFocused = useRef(focused);
  const resumePaused = useRef(false);
  useEffect(() => {
    const returning = watchNeedsRestart(wasFocused.current, focused, target, vela.getState().playback.target);
    wasFocused.current = focused;
    if (!id || external || !returning) return;
    resumePaused.current = presented.current && paused.current;
    begin(restartAt(position.current, presented.current));
  }, [vela, id, begin, external, focused]);

  // A backgrounded app may be suspended and ended there without running JavaScript (the Apple TV's TV
  // button): the session is stopped as the app leaves the foreground, and started again where it was when
  // it returns (stopsInBackground: not a playing iPhone or iPad watch, nor the web). The transient
  // 'inactive' state (Control Center, a system alert) keeps it. A picture-in-picture window keeps the
  // watch while the app is away, until the viewer closes it.
  const suspend = useCallback(() => {
    away.current = backgroundCheckpoint(position.current, presented.current, paused.current);
    const committed = committedSeek.current;
    if (Platform.isTV && sessionId && sourceGeneration !== undefined) {
      // The sent target and the pause intent are for on-demand titles; live and catch-up keep main's checkpoint.
      const active = vela.getState().playback.plan;
      const onDemand = active?.sessionId === sessionId && active.sourceGeneration === sourceGeneration && !active.live && !active.catchUp;
      const sent = onDemand && committed?.sessionId === sessionId && committed.sourceGeneration === sourceGeneration ? committed : undefined;
      // A newer preview supersedes an earlier step still in the VOD queue, and both supersede one already sent.
      const seconds = timelineRef.current.takeForBackground() ?? seeks.take() ?? (sent && liveTarget(sent));
      if (onDemand && (sent || seconds !== undefined) && pauseIntent.current !== null) away.current.paused = pauseIntent.current;
      if (seconds !== undefined) {
        away.current.position = seconds;
        away.current.source = { sessionId, sourceGeneration };
      }
    }
    stop(true);
  }, [vela, stop, sessionId, sourceGeneration, seeks]);
  const shownAwayRef = useRef(shownAway);
  shownAwayRef.current = shownAway;
  useEffect(() => {
    if (!id || external || Platform.OS === 'web') return;
    const subscription = AppState.addEventListener('change', state => {
      const current = vela.getState().playback;
      if (state === 'background' && !away.current && matchesWatch(target, current.target) &&
          !vela.playback.waitingForSilentSource &&
          !shownAwayRef.current?.() && stopsInBackground({ os: Platform.OS, tv: Platform.isTV }, paused.current, current.phase)) {
        suspend();
      } else if (state === 'active' && away.current) {
        const resume = away.current;
        away.current = null;
        // A stopped watch has no plan. A replacement plan owns its own cursor.
        if (resume.source && current.plan && (current.plan.sessionId !== resume.source.sessionId ||
            current.plan.sourceGeneration !== resume.source.sourceGeneration)) return;
        if (wasFocused.current) {
          resumePaused.current = resume.paused;
          begin(resume.position);
        }
      }
    });
    return () => subscription.remove();
  }, [vela, id, begin, external, suspend]);

  // A channel's session is the live controller's and goes on while the app is away; the engine pauses
  // as the app leaves (Android) and stayed paused on return, behind live with Play focused. Back in the
  // foreground it goes to the live edge and plays (the chrome's Back to live, which knows the window),
  // unless the viewer had paused it: then it waits where it was for their Play.
  const viewerPaused = useRef(false);
  const viewerMovedUntil = useRef(0);
  const [returnedLive, setReturnedLive] = useState(0);
  useEffect(() => {
    if (!id || !external || owner?.kind === 'disc' || Platform.OS === 'web') return;
    let left = false;
    let pausedThen = false;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background' && !left && !shownAwayRef.current?.()) {
        left = true;
        pausedThen = viewerPaused.current;
      } else if (state === 'active' && left) {
        left = false;
        if (liveReturnsToEdge(pausedThen)) setReturnedLive(count => count + 1);
      }
    });
    return () => subscription.remove();
  }, [vela, id, external, owner?.kind]);

  // The server ended the session under the player (it heard nothing from it for two minutes, or it restarted):
  // a new session starts where this one was, once per session, and stays paused if it was paused.
  const restarted = useRef('');
  const startOver = useCallback(
    (gone: string, livePosition?: number) => {
      if (versionRequest.current || restarted.current === gone) return;
      restarted.current = gone;
      resumePaused.current = paused.current;
      vela.playback.recover(gone, undefined, livePosition);
    },
    [vela],
  );

  const dispatch = useCallback((input: CommandInput, step?: 'early' | 'settled', timelineCommit = false) => {
    // A Studio preview keeps the sound off (quiet-playback.ts forcedMute).
    if (input.type === 'mute' || input.type === 'volume') {
      if (input.type === 'mute' && !input.muted && forcedMute()) return;
      const muted = latest.current?.muted ?? false;
      setSound(previous => playbackSound(previous, input, muted));
      return;
    }
    const current = vela.getState().playback.plan;
    if (input.type === 'quality' && current?.sessionId === sessionIdRef.current && current
      && !external && reopenAutomatic(current, input.renditionId, vela.playback.usesWebAuto)) {
      resumePaused.current = paused.current;
      begin(position.current, current.selectedVersionId);
      return;
    }
    if (['seek', 'seekBy', 'catchUp', 'pause', 'play'].includes(input.type)) livePace.viewerMoved();
    // Before the ways part: a rewind window seeks through the server and returns below.
    if (input.type === 'seek' || input.type === 'seekBy') seekReport.ask(input.reason ?? 'step', Date.now());
    else if (input.type === 'catchUp') seekReport.ask('live', Date.now());
    else if (input.type === 'retry') seekReport.ask('reopen', Date.now());
    const live = current?.live;
    if (current && live && current.sessionId === sessionIdRef.current && (live.timeshift || live.mode === 'startOver')) {
      const transport = input.type === 'catchUp' ? { kind: 'goLive' as const }
        : input.type === 'pause' ? { kind: 'pause' as const }
        : input.type === 'play' ? { kind: 'resume' as const }
        : input.type === 'seek' ? { kind: 'seek' as const, positionSeconds: input.seconds }
        : null;
      if (transport) {
        setRefused('');
        if (transport.kind === 'seek') presented.current = false;
        void vela.playback.liveTransport(current.sessionId, transport).then(accepted => {
          if (!accepted || current.sessionId !== sessionIdRef.current || transport.kind === 'seek') return;
          viewerPaused.current = transport.kind === 'pause';
          setSent({ command: { id: ++nextId.current, type: viewerPaused.current ? 'pause' : 'play' }, on: current.sessionId });
        });
        return;
      }
    }
    nextId.current += 1;
    setRefused('');
    if (input.type === 'pause') viewerPaused.current = true;
    else if (input.type === 'play' || input.type === 'catchUp') viewerPaused.current = false;
    if (input.type === 'pause' || input.type === 'play') intend(input.type === 'pause');
    // A seek leaves the presented place; the player's next presenting report says where it is.
    if (input.type === 'seek' || input.type === 'seekBy') {
      const kept = committedSeek.current;
      const same = kept && current && kept.sessionId === current.sessionId && kept.sourceGeneration === current.sourceGeneration;
      const earlier = same ? liveTarget(kept) : undefined;
      committedSeek.current = timelineCommit && input.type === 'seek' && current ? {
        seconds: input.seconds, left: earlier !== undefined ? [...kept!.left, earlier] : [position.current],
        sessionId: current.sessionId, sourceGeneration: current.sourceGeneration,
        commandId: nextId.current, until: performance.now() + SENT_SEEK_MS, latestMatches: false,
      } : null;
    }
    if (input.type === 'seek' || input.type === 'seekBy') viewerMovedUntil.current = performance.now() + VIEWER_MOVE_MS;
    if (input.type === 'seek' || input.type === 'seekBy') presented.current = false;
    if (input.type === 'quality') {
      vela.playback.markQualityChoice(sessionIdRef.current);
      viewerQuality.current = sessionIdRef.current;
      pendingQuality.current = nextId.current;
      pendingQualitySource.current = current && input.renditionId === `path:${current.selectedPathId}` ? current.sourceGeneration : undefined;
      if (current && pendingQualitySource.current !== undefined) {
        vela.playback.rememberActiveQuality(current.sessionId, current.selectedPathId);
        if (!external && vela.playback.usesWebAuto && vela.playback.hasFixedQuality) {
          // Pinning the direct file already on screen needs no generation change.
          setPendingQualityId(undefined);
          setConfirmedPick({ sessionId: current.sessionId, sourceGeneration: current.sourceGeneration,
            sourceId: current.selectedPathId, id: input.renditionId! });
          return;
        }
      }
      qualityPick.current = input.renditionId ?? 'auto';
      setPendingQualityId(qualityPick.current);
    }
    if (input.type === 'audio' && sessionIdRef.current) {
      pendingAudio.current = { commandId: nextId.current, sessionId: sessionIdRef.current, source: sourceRef.current, trackId: input.trackId };
    } else if (input.type === 'subtitle' && sessionIdRef.current) {
      pendingSubtitle.current = { commandId: nextId.current, sessionId: sessionIdRef.current, source: sourceRef.current, trackId: input.trackId };
    }
    const sample = latest.current;
    const target = input.type === 'seek' ? input.seconds
      : input.type === 'seekBy' && sample ? Math.max(0, sample.position + input.seconds) : undefined;
    const command = target !== undefined && current?.sessionId === sessionIdRef.current && current &&
      !versionRequest.current && canSeekLocally(current, sample, target)
      ? { type: 'seek' as const, seconds: target, local: true, preferSync: !!step }
      : input;
    if (step === 'early' && command.type === 'seek' && command.local && current) {
      bufferedSeek?.({
        id: nextId.current, afterId: nextId.current - 1, seconds: command.seconds,
        sessionId: current.sessionId, sourceGeneration: current.sourceGeneration,
        seekGeneration: current.seekGeneration, pathId: current.selectedPathId,
      });
    }
    if (command.type === 'seek' || command.type === 'seekBy') {
      setLocalSeek(command.type === 'seek' && command.local && current ? { plan: current, seconds: command.seconds, until: performance.now() + LOCAL_SEEK_COMMAND_MS } : undefined);
    }
    setSent({ command: { ...command, id: nextId.current } as Command, on: sessionIdRef.current });
  }, [vela, begin, external, setLocalSeek, bufferedSeek, seekReport]);

  const send = useCallback((input: CommandInput) => {
    if (input.type !== 'seek') {
      dispatch(input);
      return;
    }
    const { bufferedStep, ...command } = input;
    const current = vela.getState().playback.plan;
    if (!current || current.sessionId !== sessionIdRef.current || current.live || current.catchUp) {
      dispatch(command);
      return;
    }
    const now = performance.now();
    const quiet = now - lastSeekInput.current >= SEEK_BURST_MS;
    lastSeekInput.current = now;
    const landing = () => {
      const seek = localSeekRef.current;
      return !!seek && seek.plan.sessionId === current.sessionId && seek.plan.sourceGeneration === current.sourceGeneration &&
        seek.plan.seekGeneration === current.seekGeneration && performance.now() < seek.until;
    };
    const timelineCommit = Platform.isTV && timelineRef.current.isSettling();
    if (bufferedStep && quiet && !versionRequest.current && !landing() && canSeekLocally(current, latest.current, input.seconds)) {
      // The first buffered step can reach the engine with the input event. A newer
      // step supersedes any target whose timer was delayed by the controls rendering.
      seeks.cancel();
      dispatch(command, 'early', timelineCommit);
      return;
    }
    seeks.submit(input.seconds, function sendTarget(seconds) {
      const active = vela.getState().playback.plan;
      // While a local move lands, retain the last requested target. A transient waiting
      // report from that move must not turn a buffered repeat into a server seek.
      if (active?.sessionId === current.sessionId && active.sourceGeneration === current.sourceGeneration &&
          active.seekGeneration === current.seekGeneration && !versionRequest.current && landing()) {
        seeks.submit(seconds, sendTarget);
        return;
      }
      if (active?.sessionId === current.sessionId && active.sourceGeneration === current.sourceGeneration &&
          !versionRequest.current) {
        dispatch({ type: 'seek', seconds, reason: command.reason }, bufferedStep ? 'settled' : undefined, timelineCommit);
      }
    }, timelineCommit);
  }, [vela, dispatch, seeks]);

  // The sleep timer (core sleep.ts, as spoken audio has it): an ordinary pause after some minutes, or at
  // the end of what plays, which also holds back anything that would start after it. Each watch starts awake.
  const [sleep, setSleepState] = useState<Sleep>(AWAKE);
  const sleepRef = useRef(sleep);
  sleepRef.current = sleep;
  useEffect(() => setSleepState(AWAKE), [kind, id]);
  const setSleep = useCallback((mode: SleepMode, minutes = 0) => setSleepState(sleepFrom(mode, minutes, Date.now(), position.current)), []);
  const sleepNow = useCallback(() => {
    setSleepState(AWAKE);
    if (!paused.current) send({ type: 'pause' });
  }, [send]);
  // A timer runs out between position reports too.
  useEffect(() => {
    if (sleep.mode !== 'timer') return;
    const timer = setTimeout(sleepNow, Math.max(0, sleep.endsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [sleep, sleepNow]);

  // Core's stall policy may reopen a stalled seek or resume in place once before it rebuilds the session.
  useEffect(() => {
    if (!sessionId || external) return;
    return vela.playback.onSourceRetry(sessionId, () => send({ type: 'retry' }));
  }, [vela, sessionId, external, send]);

  const livePictureCommands = useRef(new Set<number>());
  const livePictureRecovery = hasLivePictureRecovery(plan);
  useLayoutEffect(() => {
    if (!sessionId || !livePictureRecovery) return;
    const disconnect = vela.playback.onLivePictureRecovery(sessionId, action => {
      const command: Command | undefined = action.step === 'reopen'
        ? { type: 'retry', id: ++nextId.current, position: action.position }
        : action.target === undefined ? undefined
          : { type: 'seek', id: ++nextId.current, seconds: action.target, local: true, liveRecovery: true };
      if (!command) return;
      livePictureCommands.current.add(command.id);
      seekReport.ask(command.type === 'retry' ? 'reopen' : 'recovery', Date.now());
      setSent({ command, on: sessionId });
    });
    return () => {
      disconnect();
      livePictureCommands.current.clear();
    };
  }, [vela, sessionId, livePictureRecovery, seekReport]);

  // An engine failure it can recover from is retried in place; anything else starts over where it stopped.
  const retry = useCallback(() => {
    if (playback.reconnectingPicture && vela.playback.retryFrozenPicture()) {
      // A new tune waits while the viewer holds the picture paused. Try again asks for the picture.
      if (paused.current || viewerPaused.current) send({ type: 'play' });
      return;
    }
    if (failure?.recoverable && playback.plan) {
      setFailure(null);
      send({ type: 'retry' });
      return;
    }
    if (restoringVersion) begin(restoringVersion.position, restoringVersion.versionId);
    else if (external) ownerRef.current?.retry();
    else begin(manualRetryPosition(playback, { kind, id }, position.current, presented.current, !!reported.current));
  }, [failure, playback, send, begin, external, restoringVersion, kind, id, vela]);

  const versionRecoveryFailed = !!restoringVersion &&
    (restoringVersion.abandoned || playback.phase === 'ended' || playback.phase === 'failed' && !playback.retryAfterSeconds
      || !!failure && !failure.recoverable);
  const unavailableSource = !pendingVersionId && plan?.sourceFailure === 'version_unavailable';
  const versionFailure = versionRecoveryFailed || unavailableSource;
  const recoveryStage = versionRecoveryStage(playback.phase, playback.retryAfterSeconds, sessionId);
  const versionSlow = !!restoringVersion && recoveryStage !== null
    && slowVersion?.restore === restoringVersion && slowVersion.stage === recoveryStage;
  const showVersionRecovery = versionFailure || versionSlow;

  useEffect(() => {
    setRestoringVersion(undefined);
    setRollbackMessage('');
  }, [kind, id, playbackRequest]);
  useEffect(() => {
    setSlowVersion(undefined);
    if (!restoringVersion || versionFailure || recoveryStage === null) return;
    // The viewer can intervene while the current start or decoder keeps working.
    const timer = setTimeout(() => setSlowVersion({ restore: restoringVersion, stage: recoveryStage }), VERSION_SWITCH_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [restoringVersion, versionFailure, recoveryStage]);
  useEffect(() => {
    if (!rollbackMessage || restoringVersion) return;
    const timer = setTimeout(() => setRollbackMessage(''), QUALITY_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [rollbackMessage, restoringVersion]);
  useEffect(() => {
    if (versionFailure) setRollbackMessage('');
  }, [versionFailure]);
  useEffect(() => {
    versionAttempt.current++;
    setPendingVersionId(undefined); setVersionMessage('');
    pendingAudio.current = null;
    pendingSubtitle.current = null;
    return () => {
      versionAttempt.current++;
      clearTimeout(versionTimer.current);
      clearTimeout(versionDeadline.current);
      versionRequest.current?.abort();
      versionRequest.current = undefined;
      observeVersionSwitch.current = undefined;
    };
  }, [sessionId]);
  const restartVersion = useCallback((versionId?: string) => {
    setRollbackMessage('');
    resumePaused.current = viewerPaused.current;
    const current = vela.getState().playback.plan;
    const cursor = restoringVersion?.position ?? (current?.sourceFailure ? current.positionSeconds
      : current ? versionSwitchOrigin(current, latest.current, viewerPaused.current).position : position.current);
    setRestoringVersion({ position: cursor, versionId: versionId ?? null, duration: current?.durationSeconds ?? restoringVersion?.duration });
    begin(cursor, versionId ?? null);
  }, [begin, vela, restoringVersion]);
  const switchVersion = useCallback((versionId: string) => {
    if (!sessionId || versionRequest.current || restoringVersion) return;
    // The server plans a switch within the session's own limits. One set for the release playing would shrink the picked one.
    if (!external && vela.playback.hasAutomaticLimit(sessionId)) {
      restartVersion(versionId);
      return;
    }
    const playback = vela.getState().playback;
    const starting = playback.plan;
    if (!starting || starting.sessionId !== sessionId) return;
    const origin = versionSwitchOrigin(withSessionVersions(starting, playback.versions), latest.current, viewerPaused.current);
    let outgoing = belongs(latest.current, starting) ? latest.current : null;
    let acknowledged = false;
    const token = ++versionAttempt.current;
    const request = new AbortController();
    versionRequest.current = request;
    const deadline = Date.now() + VERSION_SWITCH_LIMIT_MS;
    const commandAtStart = nextId.current;
    automated.current = null;
    delivery.current = deliveryWatch();
    setRollbackMessage('');
    setPendingVersionId(versionId); setVersionMessage(msg('player.version.preparing'));
    const finish = () => {
      versionAttempt.current++;
      clearTimeout(versionTimer.current);
      clearTimeout(versionDeadline.current);
      request.abort();
      versionRequest.current = undefined;
      observeVersionSwitch.current = undefined;
      setPendingVersionId(undefined);
      setVersionMessage('');
    };
    vela.playback.holdVersionRecovery(sessionId, request.signal, current => {
      if (!versionCanRecoverInSDR(origin, current, versionId)) return undefined;
      const recovery = versionPictureReady(starting, outgoing) ? { rollbackVersion: origin.versionId ?? null } : {};
      resumePaused.current = viewerPaused.current;
      finish();
      return recovery;
    });
    const fail = (code?: string, reason?: string, explanation?: string) => {
      const paused = nextId.current === commandAtStart ? origin.paused : viewerPaused.current;
      const rollback = failedVersionSwitch(origin, vela.getState().playback.plan, latest.current,
        paused, code, versionId, outgoing);
      finish();
      if (rollback.kind === 'superseded') return;
      const notice = code === 'version_unavailable' ? msg('player.version.unavailable')
        : code === 'feature_unavailable' ? msg('player.version.cannotSwitch') : msg('player.version.failed');
      setRollbackMessage([notice, versionUnavailableReason(reason) || explanation].filter(Boolean).join(' '));
      if (rollback.kind === 'restart' && !external) {
        setRestoringVersion({ ...rollback, duration: starting.durationSeconds });
        resumePaused.current = rollback.paused;
        begin(rollback.position, rollback.versionId);
      } else if (rollback.kind === 'restart') {
        setRestoringVersion({ ...rollback, duration: starting.durationSeconds, abandoned: true });
      } else if (code === 'version_unavailable') {
        void vela.playback.refreshVersions(sessionId);
      }
    };
    const timedOut = () => {
      const current = vela.getState().playback.plan;
      if (external || !current || !versionStillLoading(current, latest.current, versionId, acknowledged)) {
        fail(undefined, undefined, msg('player.version.timeout'));
        return;
      }
      // The server plays the picked version and the player is still loading it. A slow source needs longer than this, and
      // the release the viewer left is often the one that could not keep up: the pick stays, and the viewer is offered others.
      const cursor = latest.current?.seekTarget ?? (versionPictureReady(starting, outgoing) && outgoing ? outgoing.position : origin.position);
      finish();
      setRestoringVersion({ position: cursor, versionId, duration: current.durationSeconds ?? starting.durationSeconds });
    };
    versionDeadline.current = setTimeout(timedOut, VERSION_SWITCH_LIMIT_MS);
    observeVersionSwitch.current = sample => {
      const current = vela.getState().playback.plan;
      if (!current || current.sessionId !== sessionId) return false;
      if (belongs(sample, current) && current.sourceGeneration === origin.sourceGeneration
          && current.selectedVersionId === origin.selectedVersionId) outgoing = sample;
      const outcome = versionSwitchOutcome(current, sample, versionId, acknowledged);
      if (outcome.kind === 'ready') finish();
      else if (outcome.kind === 'unavailable') fail('version_unavailable');
      else if (outcome.kind === 'different') fail('different_release', undefined, msg('player.version.differentRelease'));
      else if (outcome.kind === 'failed') {
        const unplayable = outcome.failure?.kind === 'decoder' || outcome.failure?.kind === 'unsupported';
        fail(undefined, undefined, msg(unplayable ? 'player.version.deviceFailure' : 'player.version.startFailure'));
      }
      return outcome.kind !== 'waiting' && outcome.kind !== 'ready';
    };
    const attempt = async (number: number) => {
      if (versionAttempt.current !== token) return;
      const budget = versionSwitchRequestBudget(deadline - Date.now());
      if (!budget) { timedOut(); return; }
      setVersionMessage(msg('player.version.preparing'));
      const timeout = setTimeout(timedOut, budget);
      versionTimer.current = timeout;
      try {
        const next = await vela.playback.switchVersion(sessionId, versionId, latest.current?.seekTarget ?? position.current, request.signal);
        if (versionAttempt.current !== token) return;
        if (next.sourceFailure === 'version_unavailable') {
          fail(next.sourceFailure);
          return;
        }
        acknowledged = true;
        clearTimeout(versionDeadline.current);
        versionDeadline.current = setTimeout(timedOut, VERSION_SWITCH_LIMIT_MS);
        observeVersionSwitch.current?.(latest.current);
      } catch (error) {
        if (versionAttempt.current !== token) return;
        const detail = error instanceof VelaError ? error.detail : undefined;
        const seconds = preparingRetry(detail?.code, detail?.retry, number, deadline - Date.now());
        if (seconds !== null) {
          setVersionMessage(versionRetryNotice(detail?.code));
          versionTimer.current = setTimeout(() => void attempt(number + 1), seconds * 1000);
          return;
        }
        fail(detail?.code, detail?.reason);
      } finally {
        clearTimeout(timeout);
      }
    };
    void attempt(1);
  }, [vela, sessionId, begin, external, restoringVersion, restartVersion]);
  // The quality menu opening re-reads the session's version list (a plan answered before the
  // title's release search finished offers placeholders). The chrome shows the refreshed list;
  // the engine keeps the plan it has, so playback never reloads for it.
  const refreshVersions = useCallback(() => {
    if (sessionId) void vela.playback.refreshVersions(sessionId);
  }, [vela, sessionId]);
  // Another source has other thumbnails, and an offer can go away. Whoever holds a picture sees that
  // by this value. An offer that comes later changes nothing.
  const offered = useRef({ now: false, ended: 0 });
  if (offered.current.now && !plan?.trickplay) offered.current.ended++;
  offered.current.now = !!plan?.trickplay;
  const offersEnded = offered.current.ended;
  const thumbnail = useMemo<PlayerChromeState['thumbnail']>(() => sessionId ? {
    frame: seconds => vela.playback.trickplayFrame(sessionId, seconds),
    own: (seconds, read) => vela.playback.ownTrickplay(sessionId, seconds, read),
    ask: seconds => vela.playback.askTrickplay(sessionId, seconds),
    subscribe: listener => vela.playback.onTrickplay(listener),
  } : undefined, [vela, sessionId, sourceGeneration, offersEnded]);
  const versions = playback.versions;
  const chromePlan = useMemo(() => (plan ? withSessionVersions(plan, versions) : null), [plan, versions]);
  const recoveryVersion = showVersionRecovery && kind === 'title' && !external ? {
    selected: selectedRecoveryVersion(plan, restoringVersion), choose: restartVersion,
  } : undefined;
  useEffect(() => {
    if (pendingQualityId && snapshot && snapshot.sourceGeneration !== pendingQualitySource.current && qualityReached(pendingQualityId, snapshot, plan)) {
      const { sessionId, sourceGeneration, sourceId } = snapshot;
      const automatic = pendingQualityId === 'auto' || (pendingQualityId.startsWith('path:') && playerAdapts(plan, sourceId ?? undefined));
      setConfirmedPick(automatic ? undefined
        : { sessionId, sourceGeneration, sourceId, id: pendingQualityId });
      setPendingQualityId(undefined);
    }
  }, [pendingQualityId, snapshot, plan]);
  useEffect(() => {
    if (playback.error) {
      setPendingQualityId(undefined);
      pendingAudio.current = null;
      pendingSubtitle.current = null;
    }
  }, [playback.error]);

  useEffect(() => {
    if (!sessionId || !resumePaused.current) return;
    resumePaused.current = false;
    send({ type: 'pause' });
  }, [sessionId, send]);

  const adjustDelivery = (next: Snapshot) => {
    const now = Date.now();
    delivery.current = heardDelivery(delivery.current, next, now);
    if (playerAdapts(plan)) {
      automated.current = null;
      return;
    }
    if (!plan || vela.playback.hasFixedQuality || viewerQuality.current === sessionId || deliverySwitch.current === sessionId || pendingVersionId
      || now - deliveryChecked.current < STEP_CHECK_MS) return;
    deliveryChecked.current = now;
    const last = automated.current;
    const previous = last?.sessionId === plan.sessionId && last.pathId === plan.selectedPathId ? last.previous : [];
    const restore = previous.at(-1);
    const recovered = restore && recoveredPath(delivery.current, plan, restore, now);
    const step = recovered ? null : stepDown(delivery.current, plan, now, {
      serverHandoff: vela.playback.serverHandoff,
      minimumRateBps: Platform.isTV ? TV_DESKTOP_FLOOR_BPS : undefined,
    });
    const pathId = recovered || step?.pathId;
    if (!pathId) return;
    const target = plan.sessionId;
    const version = versionAttempt.current;
    deliverySwitch.current = target;
    delivery.current = deliveryWatch();
    void vela.playback.command(target, {
      kind: 'switch', pathId, atSeconds: next.position, sourceGeneration: plan.sourceGeneration,
      seekGeneration: plan.seekGeneration, idempotencyKey: `${target}:delivery:${plan.sourceGeneration}:${plan.seekGeneration}:${pathId}`,
    }, 'engine').then(accepted => {
      if (!accepted || sessionIdRef.current !== target || viewerQuality.current === target || versionAttempt.current !== version) return;
      if (vela.getState().playback.plan?.selectedPathId !== pathId) return;
      automated.current = { sessionId: target, pathId, previous: recovered ? previous.slice(0, -1) : [...previous, plan.selectedPathId] };
      if (!step) return;
      const quality = plan.paths.find(path => path.id === pathId)?.quality;
      setQualityNotice(step.adaptive ? msg('player.quality.steppedDownAdaptive')
        : msg('player.quality.steppedDown', { quality: quality ? `${quality.height}p · ${Math.round(step.rateBps / 1e5) / 10} Mb/s` : '' }));
    }).finally(() => {
      if (deliverySwitch.current === target) deliverySwitch.current = null;
    });
  };
  useEffect(() => {
    if (!qualityNotice) return;
    const timer = setTimeout(() => setQualityNotice(''), QUALITY_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [qualityNotice]);
  useEffect(() => { delivery.current = deliveryWatch(); setQualityNotice(''); }, [sessionId]);

  const recovery = playback.timeshiftRecovery;
  const enginePlan = useMemo(() => {
    if (!plan) return undefined;
    const policy = adaptiveVodPolicy(plan);
    const adaptiveVod = policy && { ...policy, ...vela.playback.openingSelection(plan) };
    const timeshiftRecoveryAtMs = Platform.OS === 'android' && recovery?.sessionId === plan.sessionId && recovery.seekGeneration === plan.seekGeneration
      ? recovery.at : undefined;
    if (!adaptiveVod && timeshiftRecoveryAtMs === undefined) return plan;
    return { ...plan, adaptiveVod, timeshiftRecoveryAtMs };
  }, [plan, recovery, vela]);
  const lastWarmRung = useRef("");
  const [warmAdmission, setWarmAdmission] = useState<WarmAdmission>();
  const actionError = playback.phase === 'playing' ? playback.error : '';
  const liveRecoveryNotice = Platform.OS === 'android' && actionError === msg('catchUp.recoveredLive') ? actionError : '';
  const [imageSubtitleFormats, setImageSubtitleFormats] = useState<ImageSubtitleFormat[]>();
  useEffect(() => {
    let mounted = true;
    void vela.client().then(client => {
      if (mounted) setImageSubtitleFormats(client.imageSubtitleWindowFormats ?? []);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [vela]);
  const imageSubtitles = useImageSubtitles(versionFailure || external ? null : plan, fetchMedia, imageSubtitleFormats, (command, snapshot) => {
    if (snapshot.sessionId !== sessionId) return;
    void vela.playback.command(sessionId, command, 'engine', {
      positionSeconds: snapshot.seekTarget ?? snapshot.position, paused: viewerPaused.current || snapshot.state === 'paused',
    });
  });
  const shaping = playback.audioShaping ?? plan?.audioDefaults ?? AUDIO_SHAPING_OFF;
  const routeAvailable = !belongs(snapshot, plan) ||
    (snapshot?.audioShapingAvailable !== false && snapshot?.audioShapingState !== 'unavailable');
  const shapingPaths = vela.playback.audioShapingPaths(plan, routeAvailable);
  const measuredLUFS = (plan?.loudness ?? (plan?.audioDefaults ? undefined : titleLoudness))?.lufs;
  const clientShaping = useMemo(() => audioShapingDSP(shapingFor(shaping, shapingPaths, 'client'), measuredLUFS),
    [shaping.nightMode, shaping.dialogueBoost, shaping.loudness, shapingPaths.nightMode, shapingPaths.dialogueBoost, shapingPaths.loudness, measuredLUFS]);
  const chooseShaping = useCallback((changes: Partial<AudioShaping>) => {
    const keepPaused = viewerPaused.current || latest.current?.state === 'paused';
    if (vela.playback.setAudioShaping(sessionId, changes, routeAvailable)) resumePaused.current = keepPaused;
  }, [vela, sessionId, routeAvailable]);
  useEffect(() => {
    if (sessionId && !routeAvailable && !playback.serverAudioShaping && !versionRequest.current) chooseShaping({});
  }, [sessionId, routeAvailable, playback.serverAudioShaping, chooseShaping]);

  const view: VelaPlayerProps = {
    audioShaping: clientShaping,
    seekSteps: { back: settings.seekBack, forward: settings.seekForward,
      backLabel: msg('ui.backSeconds', { seconds: settings.seekBack }),
      forwardLabel: msg('ui.forwardSeconds', { seconds: settings.seekForward }) },
    plan: versionFailure ? undefined : enginePlan,
    livePictureRecovery,
    warmAdmission,
    recoveryRefusal: recoveryRefusal?.sessionId === sessionId ? recoveryRefusal : undefined,
    playActionId: playback.playActionId,
    pgsWindow: imageSubtitles.pgsWindow,
    vobSubWindow: imageSubtitles.vobSubWindow,
    ...watchViewControls(sound, sent, sessionId),
    videoFill: pictureChoice && settings.picture === 'fill',
    onSnapshot: next => {
      if (ownerRef.current?.kind === 'disc') {
        if (!belongs(next, plan) || !plan) return;
        const duration = discTitleDuration(plan, next.duration);
        const state = next.state === 'ended' && !discReachedEnd(plan, next, next.position) ? 'buffering' : next.state;
        if (duration !== next.duration || state !== next.state) next = { ...next, duration, state };
      }
      latest.current = next;
      const landing = localSeekRef.current;
      if (landing && belongs(next, landing.plan) && !next.waiting && next.seekTarget === null
        && (next.state === 'playing' || next.state === 'paused') && Math.abs(next.position - landing.seconds) < 1.5) {
        setLocalSeek(undefined);
      }
      imageSubtitles.update(next);
      if (observeVersionSwitch.current?.(next)) return;
      const previousSeekCount = upNextSeek.current?.landed ?? 0;
      const accepted = belongs(next, plan);
      if (accepted && next.adaptiveBody && next.sessionId) {
        vela.playback.observeAdaptiveBody(next.sessionId, next.sourceGeneration, next.seekGeneration, next.adaptiveBody);
      }
      if (accepted && next.warmRung && next.sessionId) {
        const { variant, attempt } = next.warmRung;
        const { sessionId, sourceGeneration, seekGeneration } = next;
        const hint = `${sessionId}/${sourceGeneration}/${seekGeneration}/${variant}/${attempt}`;
        if (hint !== lastWarmRung.current) {
          lastWarmRung.current = hint;
          void vela.playback.warmAdaptiveRung(sessionId, sourceGeneration, variant, seekGeneration).then(admitted => {
            if (lastWarmRung.current === hint) {
              setWarmAdmission({ sessionId, sourceGeneration, seekGeneration, variant, attempt, admitted });
            }
          });
        }
      }
      if (accepted) upNextSeek.current = watchUpNextSeek(upNextSeek.current, next);
      const seekLanded = (upNextSeek.current?.landed ?? 0) !== previousSeekCount;
      const redraw = clockRedrawMs({ quiet: quiet.current, live: !!plan?.live || !!plan?.catchUp,
        liveClock: !!plan?.catchUp || plan?.live?.mode === 'startOver' ||
          !!next.live?.canCatchUp || !!plan?.live?.timeshift && next.state !== 'playing', position: next.position,
        duration: next.duration, markers: plan?.markers, rate: next.speed });
      const upNext = accepted && plan && !plan.live && !plan.catchUp && settings.autoplayNext
        ? { plan, shown: shownSnapshot.current, countdownSeconds: settings.upNextSeconds } : undefined;
      const drawn = paceSnapshot(seekLanded ? null : paced.current, next, Date.now(), redraw, upNext);
      const same = !!drawn && drawn.facts === paced.current?.facts;
      const picture = `${next.sessionId}/${next.sourceGeneration}/${next.seekGeneration}`;
      // A report due only for the clock, with the clock where it was (a paused title), draws nothing new.
      if (drawn && same && !(nativeControls && !statsPinned && plan && !plan.live && !plan.catchUp && pictureSeen.current === picture
        ? nativeClockMoved(shownSnapshot.current, next, plan.markers, upNext, plan.chapters)
        : clockMoved(shownSnapshot.current, next))) paced.current = drawn;
      else if (drawn) {
        const shown = withClock(shownSnapshot.current, next, same);
        if (pictureProgress(shownSnapshot.current, shown, -Infinity, 0) === 0) pictureSeen.current = picture;
        paced.current = drawn;
        shownSnapshot.current = shown;
        setSnapshot(shown);
      }
      if (accepted) {
        if (restoringVersion && !versionFailure && versionPictureReady(plan, next)) {
          setRestoringVersion(undefined);
          setRollbackMessage('');
        }
        presented.current = presentedAfter(presented.current, reported.current, next);
        // The kept target ends with its seek: it landed (as a local seek does), or the picture is nearer it than every
        // place it left (a report from before the seek is still at, or playing on from, the old place or an earlier
        // sent step); or the players' own limit passed and their latest report no longer carries it. A refusal ends it
        // in onCommand. The record goes once a picture is presented and its target has ended.
        const sent = committedSeek.current;
        const off = (seconds: number) => Math.abs(next.position - seconds);
        if (sent) sent.latestMatches = sent.seconds !== null && next.seekTarget != null && Math.abs(next.seekTarget - sent.seconds) < 1.5;
        if (sent && next.seekTarget == null) {
          if (liveTarget(sent) === undefined) sent.seconds = null;
          if (presented.current && (sent.seconds === null || off(sent.seconds) < 1.5 ||
              sent.left.every(place => off(sent.seconds!) < off(place)))) committedSeek.current = null;
        }
        if ((sound?.muted === undefined || sound.volume === undefined) && (next.state === 'playing' || next.state === 'paused')) {
          setSound(previous => reportedPlaybackSound(previous, next));
        }
        if (next.seekReason) seekReport.ask(next.seekReason, Date.now());
        seekReport.see(next, Date.now());
        reported.current = next;
        if (plan?.sourceFailure !== 'version_unavailable') position.current = next.position;
        paused.current = next.state === 'paused';
        if (next.state === 'playing' || next.state === 'paused') intend(paused.current);
        for (const [track, pending] of [['audio', pendingAudio], ['subtitle', pendingSubtitle]] as const) {
          const chosen = pending.current;
          const settled = chosen ? settlePick(chosen, track, next, plan) : 'wait';
          if (settled !== 'wait') pending.current = null;
          if (chosen && settled === 'confirm') vela.playback.rememberTrack(chosen.sessionId, track, chosen.trackId);
        }
        if (STEPS_DOWN && !external) adjustDelivery(next);
        // Like the picture's own recovery, these answer nobody's press: a refusal is not shown.
        const ownCommand = () => {
          const id = ++nextId.current;
          livePictureCommands.current.add(id);
          return id;
        };
        livePace.see(plan, next, performance.now(), {
          pace: value => setSent({ command: { type: 'livePace', value, id: ownCommand() }, on: next.sessionId! }),
          rejoin: seconds => {
            seekReport.ask('recovery', Date.now());
            setSent({ command: { type: 'seek', id: ownCommand(), seconds, local: true, liveRecovery: true }, on: next.sessionId! });
          },
        });
        const asleep = sleepRef.current;
        // The end came first: an end-of-item sleep has done its work (nothing follows), a timer has none left.
        if (asleep.mode !== 'off' && next.state === 'ended') setSleepState(AWAKE);
        else if (next.state === 'playing' && sleepDue(asleep, Date.now(), next.position, plan?.chapters)) sleepNow();
      }
      if (next.failure === null) setFailure(null);
      if (next.state !== 'failed') ownerRef.current?.snapshot(next);
      if (vela.playback.snapshot(next, next.format?.videoOut ?? undefined,
        viewerPaused.current || !focused || performance.now() < viewerMovedUntil.current)) {
        setQualityNotice(msg('player.quality.smootherPlayback'));
      }
      if (next.failure?.kind === 'network' && !needsNewSession(next.failure, plan)) setFailure(next.failure);
      else if (!versionRequest.current && next.failure && needsNewSession(next.failure, plan)) vela.playback.recover(next.sessionId ?? '');
    },
    onError: error => {
      if (vela.getState().playback.sessionId !== sessionId) return;
      vela.playback.recordPlayerFailure(sessionId, error.kind);
      if (error.kind === 'decoder' && error.displayRefusal && vela.playback.recoverDecoder(error.displayRefusal)) return;
      setPendingQualityId(undefined);
      pendingAudio.current = null;
      pendingSubtitle.current = null;
      if (versionRequest.current) return;
      if (needsNewSession(error, plan)) vela.playback.recover(sessionId);
      else setFailure(error);
    },
    onCommand: event => {
      if (livePictureCommands.current.delete(event.id)) return;
      if (!event.ok) vela.playback.publishedSeekRefused(sessionId, event.id);
      if (!event.ok && committedSeek.current?.commandId === event.id) committedSeek.current.seconds = null;
      if (!event.ok && event.id === pendingQuality.current) setPendingQualityId(undefined);
      if (!event.ok && pendingAudio.current?.commandId === event.id) pendingAudio.current = null;
      if (!event.ok && pendingSubtitle.current?.commandId === event.id) pendingSubtitle.current = null;
      if (!event.ok && event.failure) setRefused(event.failure.message);
    },
    onObservation: event => {
      if (event.sessionId !== sessionId) return;
      const observation = STEPS_DOWN && !external && !plan?.live
        ? nativeDeliveryObservation(event.sessionId, event.observation, delivery.current, Date.now())
        : event.observation;
      const routes = Object.values(shapingPaths);
      const serverShaping = shapingFor(shaping, shapingPaths, 'server');
      const clientApplied = belongs(latest.current, plan) && latest.current?.audioShapingState === 'applied';
      const appliedBy = clientShaping && clientApplied ? 'client'
        : routes.includes('server') && (shapingActive(serverShaping) || !routes.includes('client')) ? 'server'
        : routes.includes('client') && !clientShaping ? 'client' : undefined;
      const audioShaping = appliedBy ? { ...AUDIO_SHAPING_OFF, ...shapingFor(shaping, shapingPaths, appliedBy), appliedBy } as const : undefined;
      const seek = seekReport.take();
      vela.playback.observe(event.sessionId, audioShaping || seek ? { ...observation, ...(audioShaping && { audioShaping }), ...(seek && { seek }) } : observation, event.clampedSeekId).catch(error => {
        const gone = error instanceof VelaError && (error.status === 404 || error.status === 410);
        if (gone) startOver(event.sessionId);
        else console.warn(`Playback observation not delivered: ${String(error)}`);
      });
    },
    onSessionCommand: event => {
      // A switch the engine chose on its own (automatic quality, recovery) is dropped if it goes
      // stale; the viewer's pending quality pick is sent again at the newer generations.
      if (event.sessionId !== sessionId) return;
      if (event.command.kind === 'seek') {
        presented.current = false;
        setLocalSeek(undefined);
      }
      const current = latest.current;
      const positionSeconds = belongs(current, plan) ? current.seekTarget ?? current.position : undefined;
      const cursor = event.command.kind === 'tracks' && positionSeconds !== undefined && Number.isFinite(positionSeconds)
        ? { positionSeconds, paused: viewerPaused.current || current?.state === 'paused' } : undefined;
      const applyPublishedSeek = event.command.kind === 'seek' && current?.capabilities.publishedSeek
        ? (accepted: PlaybackPlan) => {
          const id = ++nextId.current;
          setSent({ on: accepted.sessionId, command: {
            id, type: 'seekPublished', seconds: accepted.positionSeconds,
            sourceGeneration: accepted.sourceGeneration, seekGeneration: accepted.seekGeneration, pathId: accepted.selectedPathId,
          } });
          return id;
        } : undefined;
      const origin = event.recovery ? 'engine' : commandOrigin(event.command, qualityPick.current);
      const { sourceGeneration, seekGeneration, idempotencyKey } = event.command;
      void vela.playback.command(event.sessionId, event.command, origin, cursor, event.displayRefusal, applyPublishedSeek,
        event.recovery ? smallerPathIds => setRecoveryRefusal({
          sessionId: event.sessionId, sourceGeneration, seekGeneration, idempotencyKey, smallerPathIds,
        }) : undefined);
    },
    // The viewer closed the picture-in-picture window of an app in the background: the watch stops as it does
    // when the app leaves the foreground, and starts again where it was when the app returns.
    onPictureInPicture: event => {
      setPictureInPictureWindow(event.active && event.resizesWindow === true);
      if (!event.closed || external || away.current || AppState.currentState === 'active' ||
          !matchesWatch(target, vela.getState().playback.target)) return;
      suspend();
    },
    // An expired grant or a stale reply: core re-reads the session's authoritative plan; a gone session starts over.
    onSessionRefresh: event => {
      if (event.sessionId !== sessionId) return;
      if (versionRequest.current) return;
      if (event.reason === 'original_lost') {
        const held = Number.isFinite(event.positionSeconds) ? Math.max(0, event.positionSeconds!) : position.current;
        position.current = held;
        void vela.playback.originalLost(event.sessionId, held, event.sourceGeneration).then(result => {
          if (result === 'gone') startOver(event.sessionId, held);
        });
        return;
      }
      void vela.playback.refresh(event.sessionId, undefined, event.refusedRevision).then(live => {
        if (!live) startOver(event.sessionId);
      });
    },
  };

  const setStreaming = useCallback((next: Partial<StreamingSettings>) => vela.playerSettings.setStreaming(next), [vela]);
  const streaming = useMemo(() => ({ settings: settings.streaming, metered: settings.metered, set: setStreaming }),
    [settings.streaming, settings.metered, setStreaming]);
  const autoplay = useMemo(() => ({
    enabled: settings.autoplayNext,
    promptAfter: settings.stillWatchingAfter,
    setEnabled: (enabled: boolean) => vela.playerSettings.setAutoplayNext(enabled),
    setPromptAfter: (count: 0 | 3 | 5) => vela.playerSettings.setStillWatchingAfter(count),
  }), [settings.autoplayNext, settings.stillWatchingAfter, vela]);
  const setPlaybackChoice = useCallback(<K extends keyof PlaybackChoices>(key: K, value: PlaybackChoices[K]) => {
    vela.playerSettings.setPlaybackChoice(key, value);
  }, [vela]);
  const sleepTimer = useMemo(() => ({ value: sleep, set: setSleep }), [sleep, setSleep]);
  const setPicture = useCallback((fill: boolean) => vela.playerSettings.setPicture(fill ? 'fill' : 'fit'), [vela]);
  const picture = useMemo(() => (pictureChoice ? { fill: settings.picture === 'fill', set: setPicture } : undefined), [pictureChoice, settings.picture, setPicture]);

  const chromeTarget: ChromeTarget = target.kind === 'programme' ? { kind, id, channelId: target.channelId, ...(target.from ? { from: target.from } : {}) } : { kind, id };
  const owned = owner && !ownedPlan ? owner : undefined;
  return {
    chrome: {
      timeline,
      pictureInPictureWindow,
      returnedLive,
      target: chromeTarget,
      plan: chromePlan,
      localSeekInProgress: !!localSeek && !!chromePlan && localSeek.plan.sessionId === chromePlan.sessionId
        && localSeek.plan.sourceGeneration === chromePlan.sourceGeneration && localSeek.plan.seekGeneration === chromePlan.seekGeneration,
      sessionCompleted: !!chromePlan && playback.phase === 'ended',
      sound,
      audioShapingReplacing: !plan && !!playback.serverAudioShaping && matchesWatch(target, playback.target)
        && (playback.phase === 'starting' || playback.phase === 'preparing'),
      audioShaping: plan ? { values: shaping, paths: shapingPaths, choose: chooseShaping } : undefined,
      snapshot: playback.phase === 'preparing' ? null
        : snapshot && plan?.sourceFailure === 'version_unavailable'
          ? { ...snapshot, position: plan.positionSeconds, seekTarget: null }
          : confirmedQuality(snapshot, confirmedPick),
      startFailure: playback.errorCode === 'unsupported_client_build' ? startFailure(playback, chromeTarget, airDate) : showVersionRecovery ? {
        capacity: false, versionUnavailable: true,
        message: unavailableSource ? msg('player.version.unavailable')
          : versionFailure ? playback.error || failure?.message || msg('player.version.startFailure')
          : msg('player.version.timeout'),
      } : owner
        ? ownedStartFailure(owned?.failure ?? null, playback, chromeTarget)
        : startFailure(playback, chromeTarget, airDate),
      retrying: owner
        ? (owned && !owned.failure ? owned.retrying : null)
        : startRetrying(playback),
      failure: playback.phase === 'preparing' ? null : failure,
      actionError: refused || (liveRecoveryNotice ? '' : actionError),
      liveRecoveryNotice,
      reconnectingPicture: playback.reconnectingPicture,
      qualityNotice,
      pendingQualityId,
      pendingVersionId,
      versionMessage: showVersionRecovery ? '' : rollbackMessage || versionMessage,
      heldPaused,
      automaticPath: !external && vela.playback.usesWebAuto && !vela.playback.hasFixedQuality,
      restoringVersionCursor: restoringVersion,
      startVersion: recoveryVersion,
      useAutomatic: recoveryVersion?.selected ? () => restartVersion() : undefined,
      chromeQuiet,
      latestSnapshot,
      landedSeeks: upNextSeek.current?.landed,
      nativePlayIntent,
      nativeSeekIntent,
      statsPinned,
      pinStats,
      send,
      switchVersion,
      refreshVersions,
      retry,
      thumbnail,
      streaming,
      sleep: sleepTimer,
      autoplay,
      playbackChoices: settings,
      setPlaybackChoice,
      picture,
    },
    view,
    stop,
  };
}
