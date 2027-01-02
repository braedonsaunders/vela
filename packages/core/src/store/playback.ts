import type { DiagnosticRing } from '../diagnostics';
import { hasAdaptiveRungWarming } from '../adapter/capabilities';
import { AUDIO_SHAPING_KEYS, audioShapingDefaults, audioShapingRoutes, shapingActive, shapingFor, type AudioShapingRoutes } from '../audio/shaping';
import type { Downloads } from './downloads';
import { adaptiveRungs, adaptiveVod, adaptiveVodPolicy, openingHint, openingQuality, transcodeOpeningBudget } from '../adaptive-vod';
import { adaptivePath, deliveryWatch, heardDelivery, measuredDeliveryBody, playerAdapts } from '../delivery';
import { discReachedEnd } from '../disc/playback-end';
import type { SecretStore } from '../session';
// Playback: the plan for a title, extra or channel; following the session while it plays (the
// server's event stream, or snapshot reads for a server without one); the player's session
// commands and observations; and stopping. Media credentials never enter state: the trusted host
// asks `mediaAccess()` and hands the result straight to the native player.
import type * as V from '../wire';
import { hasSubtitleSearch, type SubtitleLanguages, type SubtitleSearchResult } from '../adapter/media-actions';
import { deviceLanguages, type SubtitleLanguage } from '../subtitle-languages';
import type { Connection } from '../adapter/connection';
import { sendCommand } from '../adapter/commands';
import { hasEventStream, hasLibraryLive, hasTitleManagement, hasTrickplaySheets, hasUnloadStop, hasVersions, type UnloadRequest } from '../adapter/capabilities';
import type { ServerAdapter } from '../adapter';
import { sameTrickplay, type TrickplayFrame } from '../protocol/trickplay';
import { TrickplayCache, type OwnThumbnail, type SheetRead } from './trickplay';
import { publicationOf, publishedSeekCovers, PublishedSeekFence, retainedMediaUnchanged, sameSeekMedia, sendPublishedSeek, type SeekPublication } from './published-seek';
import { smallerTranscodes } from './recovery-paths';
import { finalRefusal, serverRefused, startRefusal, startRetry, type StartRefusal } from './start-retry';
import { audioClockProgress, type AudioClock, bufferedPlaybackContinues, engineCommandAnswered, engineCommandSent, eventsBack, eventsLost, heardEngine, heardServer, mediaPresented, PATIENCE_SECONDS, QUIET_SECONDS, retryStalledSource, stallDeadline, stallReason, stallVerdict, stallWatch, tailDeadline, type StallSample, type StallWatch } from './stall';
import { liveStatus, type LiveObservation } from '../live/player';
import { FrozenLivePicture, hasLivePictureRecovery, livePictureDiagnostic, LIVE_DRAINED_MS, LIVE_PICTURE_REPORT_GRACE_MS, type LivePictureAction } from '../live/frozen-picture';
import { card, knownPlaybackDuration } from '../discovery/models';
import type { Watched } from '../discovery/progress';
import type { Card } from '../models';
import { followSession } from '../protocol/events';
import { randomId } from '../protocol/id';
import { commandFailure, staleGeneration, type CommandOrigin } from './command-failure';
import { VelaError } from '../adapter/errors';
import { hasColdVersion, sessionVersionsOf, type SessionVersions } from './session-versions';
import { withPlaying } from './playing-release';
import { onlyClockMoved } from './plan-clock';
import { PlaybackSwitches } from './playback-switches';
import { serverEnd, serverEndMessage } from './server-end';
import { liveRecoveryRest, LiveReconnect, sourceSilent, type LiveReconnectAttempt } from './silent-source';
import { sameSeekSource, seekSource, type SeekSource } from './seek-source';
import { carriedTrack, fileOf, trackChoice, type TrackChoice } from './track-match';
import { PLAY_QUEUE_LIMIT, episodeBefore, playbackSuccessor, upcomingEpisodes, type EpisodeRef } from '../adapter/series';
import { matchSeriesTracks, playableLocally } from '../series-tracks';
import { atLiveEdge, liveRestart, liveRestartSeek, type LiveResume } from '../live/recovery';
import { msg } from '../i18n';
import type { ArchiveRange } from '../live/timeshift';
import type { SeriesTracks } from './series-tracks';
import type { Session } from './session';
import { displayLimit, hdResolutionLimit, isSDRDisplay, resolutionLimit } from '../display-limit';
import { FrameDropFallback } from '../frame-drop-fallback';
import { cappedClient, type StreamingLimit } from '../streaming';
import { message, type StateBox } from './state';
import type { VelaState } from './index';

export type PlaybackTarget =
  /** `audio`: the app's audio engine plays it (music, audiobooks, podcasts), so the request declares what that engine plays. */
  | { kind: 'title'; id: string; showId?: string; airDate?: string; positionSeconds?: number; mediaSourceId?: string; audioTrackId?: string; versionId?: string; context?: V.PlayContext; audio?: true;
    /** The title's media class when the caller knows it (the audio queue does): a class that never
     * enters Continue (music) is not followed by a read of Home's progress shelves. Not sent. */
    media?: V.MediaClass }
  | { kind: 'extra'; id: string; positionSeconds?: number }
  | { kind: 'channel'; id: string }
  /** A programme from the channel's archive (features.liveCatchUp): ended, or with `from: 'start'` on air from its start. */
  | { kind: 'programme'; id: string; channelId: string; from?: 'start'; range?: ArchiveRange; positionSeconds?: number }
  | { kind: 'library-live'; id: string; libraryId: string; tab?: string };

export function hasResumePosition(target: PlaybackTarget | null): target is Extract<PlaybackTarget, { kind: 'title' | 'programme' | 'extra' }> {
  return target?.kind === 'title' || target?.kind === 'programme' || target?.kind === 'extra';
}

function sameTitleStart(left: Extract<PlaybackTarget, { kind: 'title' }>, right: Extract<PlaybackTarget, { kind: 'title' }>): boolean {
  return left.id === right.id && left.positionSeconds === right.positionSeconds && left.mediaSourceId === right.mediaSourceId &&
    left.audioTrackId === right.audioTrackId && left.versionId === right.versionId && left.audio === right.audio &&
    left.context?.kind === right.context?.kind && left.context?.id === right.context?.id;
}

export type PlaybackPhase = 'idle' | 'starting' | 'preparing' | 'playing' | 'ended' | 'failed';
export type OriginalLostResult = 'reopened' | 'version_unavailable' | 'gone' | 'superseded';

export interface PlaybackState {
  phase: PlaybackPhase;
  playActionId?: string;
  audioShaping?: V.AudioShaping;
  serverAudioShaping?: { values: Partial<V.AudioShaping>; bypassClient: boolean; subtitleTrackId?: string | null };
  target: PlaybackTarget | null;
  /** The plan the player receives (`plan` prop), every media URL validated for its server. */
  plan: V.PlaybackPlan | null;
  sessionId: string;
  /** A recovered VOD session may stage its first frame while this session keeps presenting. */
  handoffFrom?: string;
  /** The saved broadcast instant for a replacement's accepted timeshift seek. */
  timeshiftRecovery?: { sessionId: string; seekGeneration: number; at: number };
  error: string;
  errorCode: string;
  /** The v0 error class (`capacity` when every stream is in use, `auth`, `transient`, …), or ''. */
  errorClass: string;
  /** While an extra is prepared, or after a failure the server allows retrying: when to ask again. */
  retryAfterSeconds: number;
  /** After a refused start the server allows retrying: which retry is coming (1, 2, …), else 0. */
  retryAttempt: number;
  reconnectingPicture?: boolean;
  live: ReturnType<typeof liveStatus>;
  /**
   * The session's version list as last re-read (`refreshVersions`), for the chrome only: the
   * engines receive `plan`, which a refresh never touches. Null until a read describes one.
   */
  versions: SessionVersions | null;
  /** The live event on air on this live channel (a game the server matched), for the score bug; else null. */
  liveEvent?: V.LiveEventRef | null;
}

export const initialPlayback: PlaybackState = {
  phase: 'idle',
  playActionId: undefined,
  audioShaping: undefined,
  serverAudioShaping: undefined,
  target: null,
  plan: null,
  sessionId: '',
  handoffFrom: undefined,
  error: '',
  errorCode: '',
  errorClass: '',
  retryAfterSeconds: 0,
  retryAttempt: 0,
  live: null,
  versions: null,
  liveEvent: null,
};

/** The media authorization the trusted host passes to `VelaPlayer.setMediaAccess`. */
export interface MediaAccessGrant {
  /** Rotates with the server, viewer and credential, retiring readers of the old one. */
  handle: string;
  origin: string;
  pathPrefix: string;
  headers(): Promise<Record<string, string>>;
  nativeURL?(url: string): Promise<string>;
}

/** The last position the player reported for a session, and whether it said the item ended. */
interface LastPosition { sessionId: string; seconds: number; ended: boolean; generations?: V.Generations }

/** What a track command was sent on: the session, its source generation, version (not one the plan shows unavailable) and file
 * (track-match.ts `fileOf`), the versions taken in by then, the plan and the tracks it asked for. */
interface SentOn { sessionId: string; sourceGeneration: number | undefined; version: string | undefined; file: string | undefined; versions: number;
  plan: V.PlaybackPlan | undefined; tracks: TracksCommand | undefined }

type TracksCommand = Extract<V.SessionCommand, { kind: 'tracks' }>;
type TrackCursor = import('../adapter/capabilities').TrackCursor;

/** What each kind showed before a track command: the choice then, what the plan showed and (subtitles) what the player last reported,
 * on the source generation it was sent from; and whether the player has reported the command's choice of a kind since. */
interface Before { audio: (string | undefined)[]; subtitle: (string | null | undefined)[]; sourceGeneration: number | undefined; reported: { audio: boolean; subtitle: boolean } }

/** A selection the player showed, on the source generation it showed it on. */
interface Shown { id: string | null; sourceGeneration: number }

/** A track command not yet answered: a plan the session publishes after it that shows it confirms it, kind by kind (`takePick`).
 * It stays while its request awaits the answer (`inFlight`), and after it timed out or was lost while a kind of it is still to
 * be confirmed; a reply or a refusal ends it. `confirmed`: the source generation of the plan that confirmed a kind. */
/** `left`: the kinds the player showed this command's choice for (`recorded`, or `confirmed` on a later source) and then the viewer's
 * newer choice: for `recorded`, another selection on that source, or on a later source one other than the first it showed there
 * (`first`); for `confirmed`, another selection on that source or a later one. Neither a plan nor its reply records those, and a
 * stale retry does not send them again. `recorded`: for the kinds a playing or paused report of this command's choice recorded, the
 * source generation of the last such report. `first`: for those kinds, the first selection a playing or paused report showed on the
 * newest source later than that (a reopen of the same file), with its generation: that file's own selection, not a choice, so the
 * pick is still the viewer's (`passed`); a still later source has its own. `waiting`: it awaits the session (`session.ready()`);
 * until it is sent, it holds back an older stale retry only for the kinds recorded. `passed`: for the kinds the player showed its
 * choice for, also while buffering, and after it left reported another selection for while playing or paused on a plan newer than
 * it was sent on, the newest such plan: a reply older than that plan does not record those (the player's selection there is newer),
 * a reply as new does, and a stale retry still sends them again (the viewer's pick is still owed). */
interface Pick { at: V.PlaybackPlan; sent: SentOn; command: TracksCommand; origin: CommandOrigin; number: number; before: Before; left: { audio: boolean; subtitle: boolean };
  recorded: { audio?: number; subtitle?: number }; first: { audio?: Shown; subtitle?: Shown }; waiting: boolean; inFlight: boolean; confirmed: { audio?: number; subtitle?: number };
  passed: { audio?: V.PlaybackPlan; subtitle?: V.PlaybackPlan } }

/** After a track command's choice (`to`) was recorded for a kind: what the player showed before it, at the source generation and
 * on the file (track-match.ts `fileOf`) it was recorded on. A report there that still shows one of those is from before the
 * command, not a newer choice (`snapshot`). */
interface Echo { from: Set<string | null>; to: string | null; sourceGeneration: number; file: string | undefined }

// Local player evidence, separate from the session command sent to the server.
interface DisplayRefusal {
  code: number;
  eligible: boolean;
  switching: boolean;
  sessionId: string;
  revision: number;
  sourceGeneration: number;
  seekGeneration: number;
  pathId: string;
  hasSource: boolean;
}

interface FixedQuality { id: string; quality?: V.QualityTarget }

function fixedPath(plan: V.PlaybackPlan, choice: FixedQuality | undefined): V.PlaybackPath | undefined {
  if (!choice) return undefined;
  const paths = plan.paths.filter(path => !path.adaptive && (path.readiness === 'ready' || path.readiness === 'on-demand'));
  const quality = choice.quality;
  return paths.find(path => path.id === choice.id) ?? (quality && paths.find(path =>
    path.quality?.width === quality.width && path.quality?.height === quality.height));
}

function plannedVideoSize(plan: V.PlaybackPlan) {
  const path = plan.paths.find(path => path.id === plan.selectedPathId);
  return path?.qualities?.find(quality => quality.id === path.initialRenditionId) ?? path?.quality ??
    (path?.kind !== 'transcode' ? path?.originalVideo : undefined);
}

/** A channel that played this long since it was given up starts again with a short wait. */
const INTERRUPTED_FRESH_MS = 5 * 60_000;

interface LiveReplacementOwner {
  picturePresented?: boolean;
  takeReplacement(plan: V.PlaybackPlan): void;
}

interface Intent {
  openingHint?: V.PlaybackRequest['abr'];
  run: object;
  target: PlaybackTarget;
  key: string;
  mark?: (event: string) => void;
  playActionId?: string;
  /** This channel's recovery has already met a server that did not answer. */
  serverAway?: boolean;
  /** Asks for this channel again once its own retries have ended in an error that can pass. */
  returnLater?: () => void;
  silentSource?: LiveReconnectAttempt;
  frozenLive?: boolean;
  /** Asked again under a new key after the server answered with a session that had already ended. */
  fresh?: boolean;
  liveResume?: LiveResume;
  resumeAutomatic?: boolean;
  recoveryBitrateBps?: number;
  /** Null records a direct stall for which this playback has no usable measurement. */
  directRecoveryRate?: number | null;
  displayLimit?: StreamingLimit;
  /** The first attempt to reduce resolution. A later restart keeps the accepted box. */
  resolutionFallback?: 'stall' | 'drops';
  /** A title restart: it asks at the restart position as it is just before its first dispatch, and its retries keep that request. */
  atRestart?: boolean;
  stageHandoff?: boolean;
  /** The recovery timer already sampled the Apple TV output while waiting. */
  outputSampled?: boolean;
}

type SDRRecovery = { rollbackVersion?: string | null };

/** A version switch still waiting for its version: the session, the source generation it was asked from, the version asked
 * for, its number as sent, and whether its request still awaits the answer (else it was answered, timed out or was lost). */
interface VersionSwitch { sessionId: string; sourceGeneration: number; versionId: string; number: number; inFlight: boolean }

/** How many sessions this client stopped are remembered (`stoppedSessions`). */
const STOPPED_REMEMBERED = 32;

const MAX_PREPARATIONS = 30;
const FROZEN_LIVE_REASON = 'live picture stalled';
const RECOVERY_BACKOFF_SECONDS = [1, 2, 4, 8, 15, 15, 15, 15];
const POLL_SECONDS = 5;
/**
 * A session's events stream that drops while its media plays on is followed again after these
 * many seconds (together they span Ether's 15 s disconnect grace) before the session is restarted.
 * A connection up for `REFOLLOW_HELD_SECONDS` from the stream's opening starts them over, events or not.
 */
const REFOLLOW_SECONDS = [1, 2, 4, 4, 4];
const BUFFERED_REFOLLOW_SECONDS = [1, 2, 4, 4, 4, 8, 15];
const REFOLLOW_HELD_SECONDS = 30;
/** A connection whose snapshot read and stream have not both answered within this many seconds counts as failed. */
const REFOLLOW_OPEN_SECONDS = 10;
/** A plan offered with placeholder versions is read once more this long after it starts. */
const COLD_VERSIONS_SECONDS = 4;
/** A server that offers scrub thumbnails only once a session streams is asked again this often, while the viewer scrubs. */
const TRICKPLAY_OFFER_MS = 20_000;

const HDR_RANGES = ['hdr10', 'hdr10+', 'hlg', 'dv'];

/**
 * Whether the server intends to deliver a converted path in HDR, from what its plan states (as the tvOS
 * player decides it). Any explicit SDR, on the target or on a rung AVPlayer could pick, means no. Then the
 * path's target range; else the range of the rendition it opens with; else, with neither stated, HDR only
 * when every rung is HDR. Anything else is unknown, which is not HDR. AVPlayer picks its own variant, so
 * this is intent, not proof of what was decoded.
 */
export function intendsHDRDelivery(path: V.PlaybackPath | undefined): boolean {
  if (!path || path.transport !== 'hls' || path.original) return false;
  const target = path.quality?.dynamicRange?.toLowerCase();
  const ranges = (path.qualities ?? []).map(quality => quality.dynamicRange?.toLowerCase());
  if (target === 'sdr' || ranges.includes('sdr')) return false;
  if (target) return HDR_RANGES.includes(target);
  const opening = path.initialRenditionId != null
    ? path.qualities?.find(quality => quality.id != null && quality.id === path.initialRenditionId)?.dynamicRange?.toLowerCase()
    : undefined;
  if (opening) return HDR_RANGES.includes(opening);
  return ranges.length > 0 && ranges.every(range => range !== undefined && HDR_RANGES.includes(range));
}

function declaresHDR(client: V.ClientCapabilities): boolean {
  return !!client?.hdr?.length || !!client?.dolbyVisionProfiles?.length;
}

/** A video declaration without HDR, as an Apple TV declares on an SDR output. */
export function withoutHDR(client: V.ClientCapabilities): V.ClientCapabilities {
  if (!declaresHDR(client)) return client;
  return {
    ...client, hdr: [], dolbyVisionProfiles: [],
    ...(client.videoCodecs.includes('hevc') ? { dolbyVisionReshape: client.dolbyVisionReshape ?? ['5'] } : {}),
  };
}

type DeliveryRate = { bps: number; at: number };

function directFile(plan: V.PlaybackPlan | null | undefined): boolean {
  if (!plan || plan.live || plan.catchUp || plan.channelId || plan.extraId || plan.media === 'audio') return false;
  const path = plan.paths?.find(path => path.id === plan.selectedPathId);
  return path?.transport === 'file' && (path.kind === 'direct' || path.original === true);
}

export class Playback {
  private readonly deliveryHistory = new Map<string, DeliveryRate>();
  private opening?: {
    sessionId: string; sourceGeneration: number; seekGeneration: number; key: string; openingBudget: number; openingId?: string; openingHeight?: number;
    observed?: { bytes: number; bps: number }; savedAt?: number;
    direct?: { watch: ReturnType<typeof deliveryWatch>; measured?: DeliveryRate; since: number; lastBodyAt?: number };
  };

  openingSelection(plan: V.PlaybackPlan) {
    const state = this.opening;
    return state && state.sessionId === plan.sessionId && state.sourceGeneration === plan.sourceGeneration &&
      state.seekGeneration === plan.seekGeneration ? { openingBudget: state.openingBudget, openingId: state.openingId, openingHeight: state.openingHeight } : { openingBudget: 0 };
  }

  observeAdaptiveBody(sessionId: string, sourceGeneration: number, seekGeneration: number, sample: { bytes: number; bps: number }) {
    const state = this.opening;
    const plan = this.box.get().playback.plan;
    if (!state || !adaptiveVodPolicy(plan) || !plan || state.sessionId !== sessionId || state.sourceGeneration !== sourceGeneration ||
      state.seekGeneration !== seekGeneration || plan.sessionId !== sessionId || plan.sourceGeneration !== sourceGeneration ||
      plan.seekGeneration !== seekGeneration || !Number.isFinite(sample.bps) || sample.bps <= 0 ||
      sample.bps > 10_000_000_000 || !Number.isFinite(sample.bytes) || sample.bytes < adaptiveVod.firstUpgradeMinBodyBytes ||
      (state.observed?.bytes === sample.bytes && state.observed.bps === sample.bps)) return;
    this.saveDeliveryBody(state, sample);
  }

  private saveDeliveryBody(state: NonNullable<Playback['opening']>, sample: { bytes: number; bps: number }) {
    state.observed = sample;
    const previous = this.deliveryHistory.get(state.key);
    const rate = { bps: previous ? previous.bps * 0.7 + sample.bps * 0.3 : sample.bps, at: Date.now() };
    this.deliveryHistory.set(state.key, rate);
    if (!state.savedAt || rate.at - state.savedAt >= 15_000) {
      state.savedAt = rate.at;
      try { this.playbackPreferences?.set(state.key, JSON.stringify(rate)); } catch { /* History is optional. */ }
    }
  }

  private priorDeliveryRate(key: string): DeliveryRate | undefined {
    try {
      const saved = this.deliveryHistory.get(key) ?? JSON.parse(this.playbackPreferences?.get(key) ?? 'null') as DeliveryRate | null;
      if (saved && Number.isFinite(saved.bps) && saved.bps > 0 &&
        saved.at <= Date.now() && Date.now() - saved.at < 24 * 60 * 60_000) return saved;
    } catch { /* History is optional. */ }
  }

  async warmAdaptiveRung(sessionId: string, sourceGeneration: number, variant: number, seekGeneration: number): Promise<boolean> {
    const plan = this.box.get().playback.plan;
    if (!plan || plan.sessionId !== sessionId || plan.sourceGeneration !== sourceGeneration || plan.seekGeneration !== seekGeneration) return false;
    const path = plan.paths.find(candidate => candidate.id === plan.selectedPathId);
    const rung = path?.adaptive === true ? adaptiveRungs(plan.ladder).find(candidate => candidate.variant === variant) : undefined;
    if (!rung || rung.copy || !adaptiveVodPolicy(plan)) return false;
    try {
      const { adapter } = await this.session.ready();
      const active = this.box.get().playback.plan;
      if (active?.sessionId === sessionId && active.sourceGeneration === sourceGeneration &&
        active.seekGeneration === seekGeneration && active.selectedPathId === plan.selectedPathId && hasAdaptiveRungWarming(adapter)) {
        return (await adapter.warmAdaptiveRung(sessionId, variant)).warming;
      }
    } catch { /* Refusal leaves the active rendition available for playback. */ }
    return false;
  }

  private pressedStart?: { actionId: string; target: Extract<PlaybackTarget, { kind: 'title' }>; expires: ReturnType<typeof setTimeout> };
  get serverHandoff(): boolean { return this.session.features?.adaptiveHLS?.serverHandoff === true; }

  /** The current playback's own token: work for an older one stops when this changes. */
  private run: object | undefined;
  private abandoned: V.PlaybackPlan | null = null;
  private recovering = false;
  /** The current playback reached a session: a later drop is recovered patiently. */
  private established = false;
  /** Backoff for asking the server again while a recovery's start requests fail. */
  private recoveryAttempt = 0;
  private readonly silentSource = new LiveReconnect();
  private frozenReconnect?: FrozenLivePicture;
  private liveOwner?: LiveReplacementOwner;
  private channelView?: { id: string; open: boolean };

  /**
   * Sessions this client stopped, newest last. A start the server answers with one of them (Ether
   * replayed a just-stopped session, state still `ready`, to a recovery's fresh key) has no session.
   */
  private readonly stoppedSessions: string[] = [];
  /**
   * Sessions this client opened and has not finished stopping, each with the adapter that opened it
   * and its latest plan: what a page being unloaded stops (`stopOnUnload`). A failed stop stays
   * eligible for cleanup. An attached session is its owner's, never held.
   */
  private readonly held = new Map<string, { adapter: ServerAdapter; plan: V.PlaybackPlan; epoch: number; declaredHDR: boolean;
    webAuto?: boolean; displayLimited?: boolean; stallLimited?: boolean; deferredWatch?: boolean; runtime?: { sourceGeneration: number; seconds: number }; owner?: { connection: Connection; viewer: string } }>();
  /** Progress of the current session (stall.ts): when it is stalled, and how many restarts it has had. */
  private stall: StallWatch | undefined;
  private retrySource?: { sessionId: string; run: () => void };
  private observationSequence?: { sessionId: string; sequence: number; final?: boolean };
  private publication?: SeekPublication;
  private publishedSeekFence?: PublishedSeekFence;
  private tailReport?: { plan: V.PlaybackPlan; observation: V.PlayerObservation; attempts: number; retryAt?: number; accepted?: boolean };
  /** When this player last gave up on a channel, and how long it then waited before asking again. */
  private interrupted = { at: -Infinity, rest: 0 };
  /**
   * The viewer's watch its restarts count against: its target and the session its last restart
   * started. A live channel's owner hands each restarted session back (detach, then attach), so the
   * count outlives `end()`; only the viewer (a start, Stop, Try again after giving up) begins afresh.
   */
  private watch: { target: string; session: string; restarts: number; presented?: boolean; sessionPresented?: boolean; sessionPicture?: boolean; presentedSource?: number;
    bufferedStallSeen?: boolean; restartedBufferedStall?: boolean; livePicture?: FrozenLivePicture } | undefined;
  private livePictureHost?: { sessionId: string; run: (action: LivePictureAction) => void };
  private viewerVisible = true;
  private resumeFrozenLive?: () => void;
  private livePictureReportedAt = -Infinity;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private watchdogAt = 0;
  /** Apple TV: the title (`watch.target`) whose HDR server stream did not start, so its restarts declare
   * SDR. Its one SDR restart is used. Cleared by the next start; kept when a live owner hands back this
   * watch's own replacement session. */
  private sdrTitle: string | undefined;
  /** Where the viewer is, as the session's evidence says (`restartAt`: the newest of these): `settled`, the newest
   * of the session's start, admitted reports, accepted seek replies, taken versions and reopens; and `open`, a
   * published plan taken as the answer of a seek still waiting for its reply, one per seek, until that reply.
   * Each session has its own `open`, so an answer that arrives for an earlier session changes nothing. */
  private settled: Evidence = startOf(undefined);
  private open = new Map<WaitingSeek, Evidence>();
  /** Seeks sent and not yet answered, at the generations each was sent against, that a published plan can still
   * answer (once; a plan on a newer source ends that for seeks sent on an older one). */
  private seeking = new Set<WaitingSeek>();
  private viewerSeekSequence = 0;
  /** Hosts can deliver a seek after the source generation they stamped has left the screen. */
  private readonly seekSources = new Map<number, SeekSource>();
  /** The generations of the seek, version or reopen the restart position last followed: until a report is the
   * restart position, a report there that does not present is the engine's old clock. */
  private settling: { sourceGeneration: number; seekGeneration: number } | undefined;
  /** The version switches still waiting for their version, in the order sent. A refusal removes its own; a lost reply
   * leaves it. Its reply, or a plan on its session and a newer source that moves to its version, takes it and ends it
   * and those sent before it; a new session ends them all. */
  private switches: VersionSwitch[] = [];
  private switchesSent = 0;
  /** A version whose switch reply came behind a newer plan of another version: taken with that reply, but its tracks
   * are its first usable plan's. Ended by that plan, by another switch taking effect and by a new session. */
  private owedTracks: { sessionId: string; versionId: string } | undefined;
  /** The newest plan held back because it only moved the server's clock (plan-clock.ts): later
   * plans are ordered against it, though the one on show is older. */
  private clockAhead: V.PlaybackPlan | null = null;
  private liveCursor?: { sessionId: string; sourceGeneration: number; seekGeneration: number; seconds: number };
  private liveTransportIntent?: { sessionId: string; atLive: boolean };
  private liveRecoveryNotice?: { sessionId: string; text: string };
  /** The live owner can detach and reattach a replacement before its engine sees the startup seek. */
  private pendingTimeshiftRecovery?: PlaybackState['timeshiftRecovery'];
  private localTracks = false;
  private fixedQuality?: FixedQuality;
  private frameDrops = new FrameDropFallback();
  private resolutionFallback?: StreamingLimit | 'declined';
  private explicitQuality = false;
  private qualitySwitch = 0;
  private latestPathCommand?: V.SessionCommand;
  private readonly pathSwitches = new Set<{ sessionId: string }>();
  private readonly deferredRefusals = new Map<string, DisplayRefusal>();
  private audio: string | undefined;
  private subtitle: string | null | undefined;
  /** The file `audio` and `subtitle` were chosen on and what those tracks were there (track-match.ts). */
  private audioChoice: TrackChoice | undefined;
  private subtitleChoice: TrackChoice | undefined;
  /** `subtitle` is null because the viewer turned subtitles off, not because none was ever on. */
  private subtitleOff = false;
  /** What the player last reported for subtitles on the current source; undefined before its first report there. */
  private subtitleReported: string | null | undefined;
  /** The number of the newest version switch that took effect (its reply, or its version published). */
  private appliedSwitch = 0;
  /** Versions taken in (`takeVersion`): a track command sent before one belongs to the version it was chosen on. */
  private versionsTaken = 0;
  /** The session, version, source generation and file (track-match.ts `fileOf`) the last version was taken on (`takeVersion`), and
   * the plan it was taken on; a new session, a recovery and the end of the session clear it. */
  private versionTaken: { sessionId: string; versionId?: string; sourceGeneration: number; file?: string; plan: V.PlaybackPlan } | undefined;
  private readonly playbackSwitches = new PlaybackSwitches();
  private versionRecovery: { sessionId: string; signal: AbortSignal; finishForHDRRefusal?: (plan: V.PlaybackPlan) => SDRRecovery | undefined } | undefined;
  /** The track commands not yet answered, with the plan and what they were sent on (`takePick`). */
  private picks: Pick[] = [];
  /** The session's track commands are numbered as sent; for each kind, the number of the newest command or player confirmation
   * whose choice was recorded. A reply records its choice for a kind unless a newer one was (`takeTracks`). */
  private tracksSent = 0;
  private applied = { audio: 0, subtitle: 0 };
  /** The newest accepted player report of each kind, on the same clock as commands. */
  private trackReports = { audio: 0, subtitle: 0 };
  /** For each kind, the numbers of the commands sent and player confirmations the server has not refused: a stale command is
   * sent again only for the kinds it is still the newest of (`latest`). */
  private chosen = { audio: new Set<number>(), subtitle: new Set<number>() };
  /** For each kind, the plan that last confirmed a command (`takePick`): one plan confirms one command at most. */
  private confirmedBy: { audio?: V.PlaybackPlan; subtitle?: V.PlaybackPlan } = {};
  /** For each kind, the selections a report does not take for a newer choice after a command's was recorded (`snapshot`). */
  private echoes: { audio?: Echo; subtitle?: Echo } = {};
  /** The session's track commands awaiting their reply, with their numbers. */
  private outstanding = new Map<TracksCommand, number>();
  /** Series-track context for the active title session: server, viewer, title and series ID. */
  private sessionContext: { sessionId: string; serverId: string; viewerId: string; titleId: string; showId?: string; connection: Connection } | undefined;
  private externalId: string | undefined;
  private discOwned = false;
  private audioHandover?: (sessionId: string) => boolean;
  private follow: AbortController | undefined;
  /** Read the followed session's snapshot now (servers without an event stream), not at the next poll. */
  private followNow: ((sessionId: string) => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private media: { identity: string; handle: string } | undefined;
  /** Told when a new grant replaces an earlier one for the same session (`followMediaAccess`). */
  private readonly mediaListeners = new Set<() => void>();
  /** The version read in flight, so a second ask for the same session shares it. */
  private versionsRead: { run: object; sessionId: string; done: Promise<void> } | undefined;
  private versionsTimer: ReturnType<typeof setTimeout> | undefined;

  /** The last progress report in flight, so a stop is followed by a read of what it recorded. */
  private reporting: Promise<V.Ack | undefined> = Promise.resolve(undefined);
  private queuedObservation: { sessionId: string; observation: V.PlayerObservation } | undefined;
  private bufferedRecovery = false;
  private handoffHost: object | undefined;
  private handoffUntil = 0;
  private observationReloads: { command: V.Generations; before: V.PlaybackPlan; reply: Promise<V.PlaybackPlan> }[] = [];

  /** The last position the player reported for the current session. */
  private lastPosition: LastPosition | undefined;
  /** Counts confirmed stops, so two stops of a title at the same place stay distinct. */
  private stops = 0;
  private lastPresentation?: { sourceGeneration: number; paused: boolean };

  /** The session's scrub thumbnail sheets, and an offer read apart from the plan (`trickplayOffer`). */
  private readonly trickplay = new TrickplayCache();
  private trickplayOffer: { sessionId: string; sourceGeneration: number; offer: V.TrickplayMetadata | null; at: number; reading: boolean } | undefined;
  private readonly trickplayListeners = new Set<() => void>();

  /**
   * `watched` receives the local stop and its persisted resume state, and `reconcile`
   * refreshes the page after the last report (with the stopped title's media class, when known).
   * A session with no reports changes no resume.
   */
  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly watched: (watched: Watched, media?: V.MediaClass) => void,
    private readonly reconcile: (watched: Watched, media?: V.MediaClass) => void,
    private readonly seriesTracks?: SeriesTracks,
    private readonly downloads?: Downloads,
    private readonly markPlayStart?: (actionId: string, event: string) => void,
    private readonly streamingPlaybackEvents = true,
    private readonly playbackPreferences?: SecretStore,
    private readonly diagnostics?: DiagnosticRing,
  ) {
    this.trickplay.subscribe(() => this.trickplayChanged());
    session.onReset(kind => {
      this.releaseReminderChannel();
      const plan = this.box.get().playback.plan ?? this.abandoned;
      if (kind === 'server' && !this.externalId && plan && this.held.has(plan.sessionId)) void this.stop();
      else {
        this.end();
        this.watch = undefined;
        this.box.update('playback', () => initialPlayback);
      }
      this.media = undefined;
    });
  }

  get waitingForSilentSource(): boolean { return this.silentSource.active; }

  setViewerVisible(visible: boolean): void {
    this.viewerVisible = visible;
    this.silentSource.setVisible(visible);
    if (!visible) this.watch?.livePicture?.suspend();
    else if (this.resumeFrozenLive) {
      const resume = this.resumeFrozenLive;
      this.resumeFrozenLive = undefined;
      resume();
    }
  }

  watchChannel(channelId: string): () => void {
    const view = { id: channelId, open: true };
    this.channelView = view;
    return () => {
      if (this.channelView !== view) return;
      view.open = false;
      this.cancelSilentSource(channelId);
    };
  }

  cancelSilentSource(channelId?: string): void {
    const { target, phase } = this.box.get().playback;
    if (!this.silentSource.active || channelId !== undefined && (target?.kind !== 'channel' || target.id !== channelId)) return;
    this.silentSource.cancel();
    if (this.frozenReconnect) {
      this.frozenReconnect = undefined;
      if (this.watch) this.watch.livePicture = undefined;
      if (phase === 'preparing') void this.stop();
      else this.patch({ reconnectingPicture: false });
    } else if (phase === 'preparing') this.giveUp(true);
  }

  stageTitleStart(target: Extract<PlaybackTarget, { kind: 'title' }>, actionId: string): void {
    const { auth, playback } = this.box.get();
    if (!target.id || auth.phase !== 'signed-in' || playback.phase !== 'idle') return;
    void this.start(target, actionId);
    const expires = setTimeout(() => {
      if (this.pressedStart?.actionId === actionId) void this.stop();
    }, 10_000);
    this.pressedStart = { target, actionId, expires };
  }

  takeTitleStart(target: Extract<PlaybackTarget, { kind: 'title' }>, actionId: string): boolean {
    const pending = this.pressedStart;
    if (!pending || pending.actionId !== actionId || !sameTitleStart(pending.target, target)) return false;
    this.clearPressedStart();
    return true;
  }

  private clearPressedStart(): void {
    if (this.pressedStart) clearTimeout(this.pressedStart.expires);
    this.pressedStart = undefined;
  }

  /** Ask the server for a plan and follow its session. Replaces whatever played before. */
  async start(target: PlaybackTarget, playActionId?: string, shaping?: { values: V.AudioShaping; server: NonNullable<PlaybackState['serverAudioShaping']> }): Promise<void> {
    const mark = playActionId && this.markPlayStart ? (event: string) => this.markPlayStart?.(playActionId, event) : undefined;
    mark?.('start');
    const current = this.box.get().playback;
    if ((!this.pressedStart || this.pressedStart.actionId === playActionId) &&
        !this.recovering && (current.phase === 'starting' || current.phase === 'preparing') &&
        current.target?.kind === target.kind && current.target.id === target.id &&
        (target.kind !== 'title' || (current.target.kind === 'title' && sameTitleStart(current.target, target))) &&
        (target.kind !== 'library-live' || (current.target.kind === 'library-live' &&
          current.target.libraryId === target.libraryId &&
          current.target.tab === target.tab)) &&
        (target.kind !== 'programme' || (current.target.kind === 'programme' &&
          current.target.channelId === target.channelId && current.target.from === target.from &&
          current.target.positionSeconds === target.positionSeconds &&
          current.target.range?.startAt === target.range?.startAt && current.target.range?.durationSeconds === target.range?.durationSeconds))) return;
    const stopping = this.stop();
    this.playbackSwitches.reset();
    const run = {};
    this.run = run;
    this.sdrTitle = undefined;
    this.watch = { target: watchOf(target), session: '', restarts: 0 };
    this.patch({ ...initialPlayback, phase: 'starting', target, playActionId, audioShaping: shaping?.values, serverAudioShaping: shaping?.server });
    await stopping;
    mark?.('previous_stop_ready');
    if (this.run !== run) return;
    if (!shaping && target.kind === 'title' && !target.audio && this.downloads) {
      try {
        mark?.('download_lookup');
        const plan = await this.downloads.planFor(target.id, {
          positionSeconds: target.positionSeconds,
          versionId: target.versionId,
          sourceId: target.mediaSourceId,
        });
        mark?.('download_lookup_ready');
        if (this.run !== run) return;
        if (plan) {
          await this.downloads.detailFor(target.id);
          if (this.run !== run) return;
          this.begin(plan);
          this.patch({ phase: 'playing', plan, sessionId: plan.sessionId });
          return;
        }
      } catch (error) {
        if (this.run === run) this.patch({ phase: 'failed', error: message(error, 'Could not open download') });
        return;
      }
    }
    if (this.box.get().auth?.phase === 'offline') {
      this.patch({ phase: 'failed', error: 'This title is unavailable offline' });
      return;
    }
    await this.request({ run, target, key: `play-${target.kind}-${target.id}-${randomId()}`, mark, playActionId: mark ? playActionId : undefined }, 0, 0);
  }

  audioShapingPaths(plan: V.PlaybackPlan | null, routeAvailable: boolean): AudioShapingRoutes {
    const state = this.box.get().playback;
    if (!plan || state.sessionId !== plan.sessionId || plan.media === 'audio') return audioShapingRoutes(undefined, false);
    let client: V.AudioShapingCapabilities | undefined;
    try { client = this.session.client.features?.audioShaping; } catch { /* No player declaration yet. */ }
    const canRestart = !this.externalId && !!state.target &&
      (state.target.kind === 'title' || state.target.kind === 'extra' && plan.paths.some(path => path.id === plan.selectedPathId && path.transport === 'hls')) &&
      !plan.live && !plan.sessionId.startsWith('local-') && this.session.features?.audioShaping?.available === true;
    return audioShapingRoutes(client, canRestart, routeAvailable && !state.serverAudioShaping?.bypassClient);
  }

  /** Returns true when the session is being replaced at its current position. */
  setAudioShaping(sessionId: string, changes: Partial<V.AudioShaping>, routeAvailable: boolean): boolean {
    const state = this.box.get().playback;
    const { plan, target } = state;
    if (!plan || state.sessionId !== sessionId || state.phase !== 'playing') return false;
    const paths = this.audioShapingPaths(plan, routeAvailable);
    const previous = state.audioShaping ?? audioShapingDefaults(plan.audioDefaults);
    const values = audioShapingDefaults({ ...previous, ...shapingFor({ ...previous, ...changes }, paths, 'client'),
      ...shapingFor({ ...previous, ...changes }, paths, 'server') });
    const server = shapingFor(values, paths, 'server');
    const former = state.serverAudioShaping?.values ?? (routeAvailable ? shapingFor(audioShapingDefaults(plan.audioDefaults), paths, 'server') : {});
    const changed = AUDIO_SHAPING_KEYS.some(key => server[key] !== former[key]);
    if (changed && (shapingActive(server) || shapingActive(former)) &&
        (target?.kind === 'title' || target?.kind === 'extra')) {
      const from = { positionSeconds: this.restartAt() };
      const restart = target.kind === 'title' ? { ...target, ...from,
        versionId: plan.selectedVersionId ?? target.versionId, audioTrackId: plan.selectedAudioTrackId ?? target.audioTrackId,
      } : { ...target, ...from };
      void this.start(restart, undefined, { values,
        server: { values: server, bypassClient: !routeAvailable || state.serverAudioShaping?.bypassClient === true, subtitleTrackId: plan.selectedSubtitleTrackId },
      });
      return true;
    }
    if (AUDIO_SHAPING_KEYS.some(key => values[key] !== previous[key])) this.patch({ audioShaping: values });
    return false;
  }

  /** Follow an existing plan whose owner is responsible for stopping it. */
  async attach(target: PlaybackTarget, existing: V.PlaybackPlan, owner?: 'disc', presented = false, liveOwner?: LiveReplacementOwner): Promise<void> {
    if (owner !== 'disc' && this.externalId === existing.sessionId &&
        this.box.get().playback.plan?.sessionId === existing.sessionId) {
      this.liveOwner = liveOwner ?? this.liveOwner;
      return;
    }
    const recovery = this.pendingTimeshiftRecovery;
    this.end();
    const run = {};
    this.run = run;
    this.externalId = existing.sessionId;
    this.liveOwner = liveOwner;
    this.discOwned = owner === 'disc';
    const connection = await this.session.ready();
    if (this.run !== run) return;
    const plan = connection.plan(existing);
    this.established = true;
    this.begin(plan);
    // The session this watch's own restart started (the owner handing it back) goes on counting.
    const watch = this.watch;
    if (watch?.target !== watchOf(target) || watch.session !== plan.sessionId) this.watch = { target: watchOf(target), session: plan.sessionId, restarts: 0 };
    // Only the owner handing back this watch's own replacement session keeps its SDR restart.
    if (this.watch !== watch) this.sdrTitle = undefined;
    if (presented) {
      this.watch!.presented = true;
      this.watch!.sessionPresented = true;
      this.watch!.sessionPicture ||= liveOwner?.picturePresented ?? (plan.media !== 'audio');
      this.watch!.presentedSource = plan.sourceGeneration ?? 0;
    }
    this.stall = stallWatch(Date.now(), this.watch!.restarts);
    // The live owner can take over a replacement while its recovery notice is still showing.
    const notice = this.liveRecoveryNotice;
    const error = notice?.sessionId === plan.sessionId ? notice.text : '';
    this.patch({ ...initialPlayback, phase: 'playing', target, plan, sessionId: plan.sessionId, error,
      timeshiftRecovery: recovery?.sessionId === plan.sessionId ? recovery : undefined });
    this.snapshot({ sessionId: plan.sessionId, live: null, position: plan.positionSeconds ?? 0, state: 'loading' });
    this.followSession(run, connection, plan.sessionId);
  }

  /** Stop following an externally owned live session without ending the server session. */
  detach(sessionId: string): void {
    if (this.externalId !== sessionId) return;
    this.end();
    this.box.update('playback', () => initialPlayback);
  }

  /** One playback intent: every attempt and preparation re-request carries its idempotency key. */
  private async request(intent: Intent, attempt: number, preparation: number): Promise<void> {
    const { run, mark, silentSource } = intent;
    let { target } = intent;
    const epoch = this.session.epoch;
    const current = () => this.run === run && epoch === this.session.epoch && (!silentSource || silentSource.active());
    let connection: Connection;
    let viewerId = '';
    let initialShowId: string | undefined;
    let showIdLookup: Promise<string | undefined> | undefined;
    let client: V.ClientCapabilities;
    let reply: V.PlaybackPlan | V.PlaybackPreparing;
    let display: Awaited<ReturnType<Session['playbackDisplay']>>;
    let sdrViewport: V.PlaybackRequest['sdrViewport'];
    let recoveryCap: number | undefined;
    try {
      mark?.('session_wait');
      connection = await this.session.ready(mark);
      mark?.('session_ready');
      if (!current()) return;
      const api = connection.adapter;
      mark?.('client_wait');
      const viewer = this.session.tokens?.(connection).then(
        tokens => {
          mark?.('viewer_ready');
          return { id: tokens?.viewer.id ?? '' };
        },
        (error: unknown) => ({ error }),
      );
      await this.session.negotiate(api, mark);
      mark?.('client_negotiated');
      if (!current()) return;
      if (!this.session.features && this.session.knowFeatures) {
        mark?.('features_wait');
        await this.session.knowFeatures(api);
        mark?.('features_ready');
      }
      if (viewer) {
        const result = await viewer;
        if ('error' in result) throw result.error;
        viewerId = result.id;
      }
      if (!current()) return;
      let lookupShow: (() => Promise<string | undefined>) | undefined;
      if (this.seriesTracks && target.kind === 'title' && !target.audio) {
        initialShowId = target.showId || this.cachedShowId(target.id);
        const kind = this.box.get().titles?.[target.id]?.value?.title[0]?.kind;
        const serverId = connection.record?.id ?? '';
        if (!this.recovering && !initialShowId && (!kind || kind === 'episode') && serverId && viewerId && this.seriesTracks.hasForViewer(serverId, viewerId)) {
          const id = target.id;
          lookupShow = () => Promise.resolve().then(() => {
            mark?.('series_detail');
            return api.detail(id);
          }).then(detail => (detail.title.kind === 'episode' ? detail.title.showId : undefined)).catch(() => undefined).finally(() => mark?.('series_detail_ready'));
        }
      }
      if (intent.atRestart && hasResumePosition(target)) {
        // A restart asks at the restart position as it is now (a seek answered while it waited counts); retried
        // under the same key, it sends the same request.
        const position = this.restartAt();
        const canStage = this.handoffHost && this.bufferedRecovery && this.bufferedVod(this.abandoned?.sessionId) &&
          (this.stall?.marks?.ahead ?? 0) >= 16 &&
          (this.abandoned?.durationSeconds == null || this.abandoned.durationSeconds - position > 16);
        intent.target = target = { ...target, positionSeconds: position + (canStage ? 8 : 0) };
        intent.stageHandoff = !!canStage;
        intent.atRestart = false;
        const currentTarget = this.box.get().playback.target;
        if (hasResumePosition(currentTarget)) this.patch({ target: { ...currentTarget, positionSeconds: target.positionSeconds } });
      }
      const position = hasResumePosition(target) ? target.positionSeconds : undefined;
      client = target.kind === 'title' && target.audio ? this.session.audioClient
        : this.session.reportsHDROutput ? await this.videoClient(!intent.outputSampled) : this.session.client;
      if (!current()) return;
      if (intent.displayLimit) client = cappedClient(client, intent.displayLimit);
      if (target.kind === 'library-live') {
        if (!this.session.features?.libraryLive?.available || !hasLibraryLive(api)) throw new Error('Library live is unavailable');
        reply = await api.startLibraryLive(target.libraryId, { itemId: target.id, tab: target.tab, liveMode: 'adaptive', client, idempotencyKey: intent.key });
      } else {
        const shaping = this.box.get().playback.serverAudioShaping;
        if (shaping?.bypassClient && client.features?.audioShaping) {
          const { audioShaping: _removed, ...features } = client.features;
          client = { ...client, features };
        }
        const explicit = target.kind !== 'title' || target.audio || target.versionId || target.mediaSourceId || client.maxBitrate || this.fixedQuality;
        let displaySample = explicit || intent.displayLimit || this.resolutionFallback === 'declined'
          ? undefined : this.session.playbackDisplay?.();
        if (displaySample && this.session.features?.sdrViewport?.available === true) {
          // Ether decides from the source it selects, so it needs the display facts before opening the session.
          const output = await displaySample;
          if (!current()) return;
          displaySample = undefined;
          if (isSDRDisplay(output) && output.width >= 2 && output.height >= 2) {
            sdrViewport = { maxWidth: output.width, maxHeight: output.height };
            client = { ...withoutHDR(client), hdr: [] };
          }
        }
        const etherVideo = connection.record?.kind === 'ether' && target.kind === 'title' && !target.audio;
        const canRecoverDirect = etherVideo && this.session.measuresDirectDelivery;
        const recoveryBitrateBps = intent.recoveryBitrateBps;
        if (etherVideo && intent.directRecoveryRate !== null && !this.fixedQuality &&
          this.session.features?.adaptiveHLS?.available && !intent.openingHint) {
          const screen = sdrViewport ? { width: sdrViewport.maxWidth, height: sdrViewport.maxHeight } : this.session.playbackScreenSize?.();
          const metered = this.box.get().playerSettings.metered;
          const key = `abr.body.${connection.record.origin}.${metered ? 'metered' : 'unmetered'}`;
          const hint = openingHint(client, screen, metered, intent.directRecoveryRate ?? this.priorDeliveryRate(key)?.bps);
          if (hint && recoveryBitrateBps) {
            hint.sustainableBitrateKbps = Math.min(hint.sustainableBitrateKbps, Math.max(1, Math.floor(recoveryBitrateBps / 1000)));
          }
          intent.openingHint = hint;
        }
        // Keep higher rungs available when MSE can use the opening hint as a startup ceiling.
        recoveryCap = intent.directRecoveryRate != null
          ? Math.max(1, Math.floor(intent.directRecoveryRate * adaptiveVod.bandwidthFraction))
          : recoveryBitrateBps !== undefined && client?.mse && intent.openingHint ? undefined : recoveryBitrateBps;
        if (silentSource && !silentSource.canSend()) return;
        mark?.('start_request');
        const pending = api.startPlayback({
          ...(target.kind === 'extra' ? { extraId: target.id } : target.kind === 'channel' ? { channelId: target.id }
            : target.kind === 'programme' ? { channelId: target.channelId, ...(target.range ?? { programmeId: target.id, ...(target.from ? { from: target.from } : {}) }) }
            : { titleId: target.id }),
          ...(position !== undefined ? { positionSeconds: position } : {}),
          ...(target.kind === 'title' && target.mediaSourceId ? { mediaSourceId: target.mediaSourceId } : {}),
          ...(target.kind === 'title' && target.versionId ? { versionId: target.versionId } : {}),
          ...(target.kind === 'title' && target.context && this.session.features?.playContexts?.available ? { context: target.context } : {}),
          ...(target.kind === 'title' && target.audioTrackId && !this.recovering ? { audioTrackId: target.audioTrackId } : {}),
          client: recoveryCap === undefined ? client : {
            ...client, maxBitrate: Math.min(client.maxBitrate ?? Infinity, recoveryCap),
          },
          ...(canRecoverDirect ? { directStallRecovery: true } : {}),
          ...(sdrViewport ? { sdrViewport } : {}),
          ...(intent.openingHint ? { abr: intent.openingHint } : {}),
          ...(shaping ? { audioShaping: shaping.values, subtitleTrackId: shaping.subtitleTrackId } : {}),
          idempotencyKey: intent.key,
        }, mark, intent.playActionId, intent.frozenLive ? undefined : silentSource?.signal);
        showIdLookup = lookupShow?.();
        reply = await pending;
        mark?.('start_reply');
        if (displaySample) display = await displaySample;
      }
    } catch (error) {
      if (!current()) return;
      if (silentSource) throw error;
      this.failed(intent, error, attempt, preparation);
      return;
    }
    if (!current()) {
      // Navigation or a replacement start can finish before the plan request. Release the
      // session it allocated; dropping the reply alone leaks a server playback slot.
      if ('sessionId' in reply) await this.stopUnusedStart(connection, reply, intent.key);
      return;
    }
    if ('state' in reply && reply.state === 'preparing') {
      if (silentSource) return;
      const seconds = Math.ceil(reply.retryAfterSeconds);
      if (target.kind !== 'extra' || !Number.isFinite(seconds) || seconds < 1 || preparation >= MAX_PREPARATIONS) {
        this.patch({ phase: 'failed', error: 'Invalid playback preparation response', errorCode: '', errorClass: '' });
        return;
      }
      this.patch({ phase: 'preparing', retryAfterSeconds: seconds });
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.request(intent, attempt, preparation + 1);
      }, seconds * 1000);
      return;
    }
    let plan: V.PlaybackPlan;
    try {
      plan = connection.plan(reply as V.PlaybackPlan);
    } catch (error) {
      if (silentSource) {
        silentSource.finish();
        await this.stopUnusedStart(connection, reply as V.PlaybackPlan, intent.key);
      } else this.failed(intent, error, attempt, preparation);
      return;
    }
    if (silentSource && (!this.playableSilentSourceReply(plan, target.kind === 'programme' ? target.channelId : target.id) ||
        intent.frozenLive && !hasLivePictureRecovery(plan))) {
      if (plan.state === 'ended' && !sourceSilent(plan.cause)) silentSource.finish();
      if (!this.deadSession(plan)) {
        if (intent.frozenLive) {
          this.hold(connection.adapter, plan, client);
          this.abandoned = plan;
          if (await this.stopRecoveryPlan(run, plan) && current()) this.abandoned = null;
        } else await this.stopUnusedStart(connection, plan, intent.key);
      }
      return;
    }
    if (this.deadSession(plan)) {
      if (intent.resolutionFallback === 'drops') this.resumeAfterDeclinedDropLimit(intent);
      else this.startedDead(intent, plan, attempt, preparation);
      return;
    }
    this.hold(connection.adapter, plan, client, viewerId ? { connection, viewer: viewerId } : undefined,
      !!(intent.displayLimit || sdrViewport), recoveryCap !== undefined);
    if (intent.displayLimit && this.resolutionFallback === intent.displayLimit) {
      const { maxWidth: width, maxHeight: height } = intent.displayLimit;
      const oversized = resolutionLimit({ width, height }, plannedVideoSize(plan));
      const selected = plan.paths.find(path => path.id === plan.selectedPathId);
      if (intent.resolutionFallback === 'drops' && (oversized || plan.sourceFailure || !selected || selected.readiness === 'unavailable')) {
        this.resumeAfterDeclinedDropLimit(intent, plan);
        return;
      }
      if (oversized) {
        this.release(plan);
        this.abandoned = null;
        this.giveUp();
        return;
      }
    }
    const limit = display && !plan.live && displayLimit(display, plan, false);
    if (limit) {
      // The selected plan is the first reliable description of the source Auto chose. Replace
      // it before mounting the player so the provisional session earns no watch progress.
      this.stopped(plan.sessionId);
      try {
        await connection.adapter.command(plan.sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
          seekGeneration: plan.seekGeneration, idempotencyKey: `display-stop-${intent.key}` });
        this.held.delete(plan.sessionId);
      } catch { /* A replacement start can still supersede the held plan. */ }
      if (this.run === run && epoch === this.session.epoch) {
        await this.request({ ...intent, openingHint: undefined, displayLimit: limit, key: `${intent.key}-display` }, attempt, preparation);
      }
      return;
    }
    let evicted = false;
    let timeshiftRecovery: PlaybackState['timeshiftRecovery'];
    if (intent.liveResume && (!intent.frozenLive || this.viewerVisible)) {
      const resume = intent.liveResume;
      const command = async (transport: { kind: 'goLive' } | { kind: 'seek'; positionSeconds: number }) =>
        connection.plan(await this.send(connection.adapter, plan.sessionId, {
          ...transport, sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration,
          idempotencyKey: `${intent.key}-${transport.kind}`,
        }));
      let failure: { error: unknown } | undefined;
      try {
        if (resume.kind !== 'edge') {
          const position = liveRestartSeek(resume, plan);
          if (position === 'evicted') evicted = true;
          // A fresh live plan can use zero to mean join live. A seek to zero is explicit.
          else if (resume.kind === 'timeshift' || position !== plan.positionSeconds) {
            try {
              plan = await command({ kind: 'seek', positionSeconds: position });
              if (resume.kind === 'timeshift') timeshiftRecovery = { sessionId: plan.sessionId, seekGeneration: plan.seekGeneration, at: resume.at };
            } catch (error) {
              const code = error instanceof VelaError ? error.detail.code : undefined;
              evicted = resume.kind === 'timeshift' &&
                (code === 'timeshift_outside_window' || code === 'timeshift_position_evicted');
              if (!evicted) throw error;
            }
          }
        }
        if ((evicted || resume.kind === 'edge') && plan.live?.timeshift && !atLiveEdge(plan, plan.positionSeconds) &&
            current() && (!intent.frozenLive || this.viewerVisible)) {
          plan = await command({ kind: 'goLive' });
        }
      } catch (error) {
        failure = { error };
      }
      if (failure || !current()) {
        this.stopped(plan.sessionId);
        try {
          await this.send(connection.adapter, plan.sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
            seekGeneration: plan.seekGeneration, idempotencyKey: `cancel-${intent.key}` });
          this.held.delete(plan.sessionId);
        } catch {
          if (intent.frozenLive && current()) this.abandoned = plan;
        }
        if (failure && current()) {
          if (silentSource) throw failure.error;
          this.failed({ ...intent, key: `recover-${randomId()}` }, failure.error, attempt, preparation);
        }
        return;
      }
    }
    // Resolve the viewer's fixed path (or Automatic) before publishing the replacement.
    // Ether can answer the same Auto request with a direct file or an adaptive master.
    const webAuto = target.kind === 'title' && !target.audio && client?.mse === true && !this.fixedQuality &&
      connection.record?.kind === 'ether' && this.session.features?.adaptiveHLS?.available === true;
    const heldSession = this.held.get(plan.sessionId);
    if (heldSession) heldSession.webAuto = webAuto;
    const directAuto = webAuto && plan.paths.some(path => path.id === plan.selectedPathId && path.kind === 'direct');
    const choice = this.recovering && target.kind === 'title' ? this.fixedQuality : undefined;
    if (choice || intent.resumeAutomatic && !directAuto && !playerAdapts(plan)) {
      const unavailable = new VelaError({ class: 'request', code: 'quality_unavailable',
        message: msg('player.quality.adaptiveUnavailable'), retry: { allowed: false } }, 422);
      let failure: { error: unknown } | undefined;
      const switchPath = async (path: V.PlaybackPath, mode: 'fixed' | 'automatic') => {
        if (plan.selectedPathId === path.id) return;
        plan = connection.plan(await this.send(connection.adapter, plan.sessionId, {
          kind: 'switch', pathId: path.id, atSeconds: plan.positionSeconds ?? (target.kind === 'title' ? target.positionSeconds ?? 0 : 0),
          sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration,
          idempotencyKey: `${intent.key}-${mode}`,
        }, 'engine'));
      };
      const fixed = fixedPath(plan, choice);
      if (fixed) await switchPath(fixed, 'fixed').catch(() => {});
      const restored = fixed && plan.selectedPathId === fixed.id ? fixed : undefined;
      if (!restored && !playerAdapts(plan) && this.run === run && epoch === this.session.epoch) {
        try {
          const automatic = adaptivePath(plan);
          if (automatic) await switchPath(automatic, 'automatic');
          if (!choice && !playerAdapts(plan)) throw unavailable;
        } catch (error) {
          if (!choice) failure = { error };
        }
      }
      if (failure || this.run !== run || epoch !== this.session.epoch) {
        this.stopped(plan.sessionId);
        try {
          await this.send(connection.adapter, plan.sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
            seekGeneration: plan.seekGeneration, idempotencyKey: `cancel-${intent.key}` });
          this.held.delete(plan.sessionId);
        } catch { /* Keep it held for cleanup if the server could not be reached. */ }
        if (failure && this.run === run && epoch === this.session.epoch) {
          this.failed({ ...intent, key: `recover-${randomId()}` }, failure.error, attempt, preparation);
        }
        return;
      }
      this.fixedQuality = restored;
    }
    // A replacement session that already carries the viewer's tracks needs no command, and a live
    // re-tune gets none at all: its tracks are the new stream's (with new ids) and live sessions
    // refuse track commands. Only choices that name a track in the new plan are carried, by id on
    // the same file and by what the track is on another (track-match.ts), and only those the new
    // plan has not selected already. Subtitles that were never on are no choice: the server's stand.
    const live = target.kind === 'channel' || target.kind === 'library-live' || (target.kind === 'programme' && target.from === 'start');
    const { audio: carriedAudio, subtitle: carriedSubtitle } = this.carried(plan);
    const audio = carriedAudio !== plan.selectedAudioTrackId ? carriedAudio : undefined;
    const subtitle = carriedSubtitle !== (plan.selectedSubtitleTrackId ?? null) ? carriedSubtitle : undefined;
    // The new source's reports are measured against its own selection. The choice stays until that player reports.
    if (this.recovering) this.subtitleReported = undefined;
    if (this.recovering && !live && (audio !== undefined || subtitle !== undefined)) {
      if (this.localTracks) {
        // Tracks chosen locally (remembered series choices, or a server that leaves track selection
        // to the engine) stay local across recovery too — never written back to the server.
        plan = this.withLocalTracks(plan);
      } else {
        try {
          plan = connection.plan(await this.send(connection.adapter, plan.sessionId, {
            kind: 'tracks', audioTrackId: audio, subtitleTrackId: subtitle,
            sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration,
            idempotencyKey: this.session.key(),
          }, 'viewer', { trackPlan: plan }));
        } catch {
          // Subtitles off refused together with an audio change are asked for on their own: a
          // stream with burned-in subtitles cannot have them removed by the engine. Not once the
          // viewer has moved on: on Plex, Off is also stored as the part's subtitle preference.
          const off = this.run === run && subtitle === null && audio !== undefined && (plan.selectedSubtitleTrackId ?? null) !== null
            ? await this.send(connection.adapter, plan.sessionId, { kind: 'tracks', subtitleTrackId: null, sourceGeneration: plan.sourceGeneration,
              seekGeneration: plan.seekGeneration, idempotencyKey: this.session.key() }, 'viewer', { trackPlan: plan }).catch(() => undefined)
            : undefined;
          // Some servers leave track selection to the engines. Their plan still describes the
          // available tracks, so carry the viewer's choices, as matched on the new file, into the new engine session; not when
          // the server took Off on its own, which leaves selection with it.
          // Taken after the viewer left, Off still moved the session on: it is stopped where it is now.
          if (off) plan = connection.plan(off);
          else if (this.run === run) {
            this.localTracks = true;
            plan = this.withLocalTracks(plan);
          }
        }
        if (this.run !== run) {
          this.stopped(plan.sessionId);
          const sessionId = plan.sessionId;
          void connection.adapter.command(sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
            seekGeneration: plan.seekGeneration, idempotencyKey: `cancel-${intent.key}` }).catch(() => {}).finally(() => this.held.delete(sessionId));
          return;
        }
      }
    } else if (this.seriesTracks && !this.recovering && target.kind === 'title' && !target.audio) {
      const showId = initialShowId ?? (showIdLookup ? await showIdLookup : undefined);
      if (!current()) {
        this.stopped(plan.sessionId);
        const sessionId = plan.sessionId;
        void connection.adapter.command(sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
          seekGeneration: plan.seekGeneration, idempotencyKey: `cancel-${intent.key}` }).catch(() => {}).finally(() => this.held.delete(sessionId));
        return;
      }
      this.sessionContext = { sessionId: plan.sessionId, serverId: connection.record.id, viewerId, titleId: target.id, showId, connection };
      const preference = showId && viewerId ? this.seriesTracks?.get(connection.record.id, viewerId, showId) : undefined;
      if (preference) {
        let client: V.ClientCapabilities | undefined;
        try { client = this.session.client; } catch { /* Capabilities optional for matching. */ }
        const matched = matchSeriesTracks(plan, preference, { explicitAudio: !!target.audioTrackId, client });
        const audioDiff = matched.audioTrackId !== undefined && matched.audioTrackId !== plan.selectedAudioTrackId;
        const subtitleDiff = matched.subtitleTrackId !== undefined && matched.subtitleTrackId !== (plan.selectedSubtitleTrackId ?? null);
        // A remembered Off is the viewer's even when the episode starts without subtitles: a replacement keeps it.
        // Only a choice that changes the start makes the tracks local; an Off equal to it is just remembered.
        const subtitleOff = matched.subtitleTrackId === null;
        if (audioDiff || subtitleDiff || subtitleOff) {
          if (audioDiff || subtitleDiff) this.localTracks = true;
          if (audioDiff) {
            this.audio = matched.audioTrackId;
            this.audioChoice = trackChoice(plan, plan.audioTracks, this.audio);
          }
          if (subtitleDiff || subtitleOff) {
            this.subtitle = matched.subtitleTrackId;
            this.subtitleChoice = trackChoice(plan, plan.subtitleTracks, this.subtitle ?? undefined);
            this.subtitleOff = this.subtitle === null;
          }
          plan = this.withLocalTracks(plan);
        }
      }
    }
    if (this.seriesTracks && this.recovering && target.kind === 'title' && !target.audio) {
      this.sessionContext = this.sessionContext
        ? { ...this.sessionContext, sessionId: plan.sessionId, connection }
        : { sessionId: plan.sessionId, serverId: connection.record.id, viewerId, titleId: target.id, showId: initialShowId, connection };
    }
    if (this.deadSession(plan)) {
      this.held.delete(plan.sessionId);
      this.startedDead(intent, plan, attempt, preparation);
      return;
    }
    const handoffFrom = intent.stageHandoff && this.handoffHost && this.bufferedVod(this.abandoned?.sessionId)
      ? this.abandoned?.sessionId : undefined;
    this.handoffUntil = handoffFrom ? Date.now() + 17_000 : 0;
    this.abandoned = null;
    this.bufferedRecovery = false;
    this.recovering = false;
    this.established = true;
    this.recoveryAttempt = 0;
    this.resetTrackNumbers();
    const watchTarget = this.box.get().playback.target ?? target;
    if (this.watch?.target !== watchOf(watchTarget)) this.watch = { target: watchOf(watchTarget), session: '', restarts: 0 };
    this.watch.session = plan.sessionId;
    this.watch.sessionPresented = false;
    this.watch.sessionPicture = false;
    this.watch.presentedSource = undefined;
    this.stall = stallWatch(Date.now(), this.watch.restarts, intent.recoveryBitrateBps);
    this.begin(plan);
    if (this.watch.restarts && hasResumePosition(target) && target.positionSeconds !== undefined && !intent.liveResume) {
      this.offer({ ...evidenceOf(plan, CONFIRMED), seconds: target.positionSeconds });
    }
    this.switches = [];
    if (intent.liveResume && plan.live?.timeshift) {
      this.liveTransportIntent = { sessionId: plan.sessionId, atLive: evicted || intent.liveResume.kind === 'edge' };
    }
    const notice = evicted ? msg('catchUp.recoveredLive') : '';
    if (notice) this.liveRecoveryNotice = { sessionId: plan.sessionId, text: notice };
    this.pendingTimeshiftRecovery = timeshiftRecovery;
    this.opening = undefined;
    const tracksDirectDelivery = connection.record?.kind === 'ether' && directFile(plan);
    if (adaptiveVodPolicy(plan) || tracksDirectDelivery) {
      const key = `abr.body.${connection.record.origin}.${this.box.get().playerSettings.metered ? 'metered' : 'unmetered'}`;
      const maxHeight = Math.min(client.maxHeight ?? Infinity, display?.height || this.session.playbackScreenSize?.()?.height || Infinity,
        sdrViewport?.maxHeight ?? Infinity);
      const prior = this.priorDeliveryRate(key);
      const openingLimit = Math.min(client.maxBitrate ?? Infinity, intent.recoveryBitrateBps ?? Infinity);
      const preferred = openingQuality(plan, intent.openingHint, { ...client, maxBitrate: openingLimit });
      const openingBudget = preferred?.bitrate ?? transcodeOpeningBudget(plan, this.box.get().playerSettings.metered,
        prior?.bps, maxHeight, openingLimit);
      this.opening = { sessionId: plan.sessionId, sourceGeneration: plan.sourceGeneration,
        seekGeneration: plan.seekGeneration, key, openingBudget, openingId: preferred?.id, openingHeight: preferred?.height,
        ...(tracksDirectDelivery ? { direct: { watch: deliveryWatch(), since: Date.now() } } : {}) };
    }
    if (silentSource && intent.frozenLive && this.frozenReconnect) {
      this.frozenReconnect.tryReplacement();
      this.watch.livePicture = this.frozenReconnect;
      silentSource.waitForPicture();
    } else if (silentSource) this.silentSource.cancel();
    if ((silentSource || intent.frozenLive) && this.externalId && this.liveOwner) this.externalId = plan.sessionId;
    this.patch({ phase: 'playing', plan, sessionId: plan.sessionId, handoffFrom, audioShaping: this.box.get().playback.audioShaping ?? audioShapingDefaults(plan.audioDefaults), timeshiftRecovery, error: notice, errorCode: '', errorClass: '', retryAfterSeconds: 0, retryAttempt: 0, versions: null });
    if (silentSource || intent.frozenLive) {
      if (this.run !== run) return;
      this.liveOwner?.takeReplacement(plan);
    }
    this.snapshot({ sessionId: plan.sessionId, live: null, position: plan.positionSeconds ?? 0, state: 'loading' });
    if (notice) this.clearLiveRecoveryNotice(plan.sessionId, notice);
    this.followSession(run, connection, plan.sessionId);
    // Placeholder versions (Play pressed before the title's release search finished) are read
    // again once, shortly after the start; opening the quality menu reads them again too.
    if (hasColdVersion(plan.versions)) {
      const sessionId = plan.sessionId;
      this.versionsTimer = setTimeout(() => {
        this.versionsTimer = undefined;
        if (this.run === run) void this.refreshVersions(sessionId);
      }, COLD_VERSIONS_SECONDS * 1000);
    }
  }

  private async stopUnusedStart(connection: Connection, plan: V.PlaybackPlan, key: string): Promise<void> {
    if (!plan.sessionId) return;
    this.stopped(plan.sessionId);
    try {
      await this.send(connection.adapter, plan.sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
        seekGeneration: plan.seekGeneration, idempotencyKey: `cancel-${key}` });
    } catch { /* Already gone or the server could not be reached. */ }
  }

  private playableSilentSourceReply(plan: V.PlaybackPlan, channelId: string): boolean {
    const path = plan.paths.find(path => path.id === plan.selectedPathId);
    return !this.deadSession(plan) && !plan.sourceFailure && plan.purpose !== 'preview' &&
      (!plan.channelId || plan.channelId === channelId) &&
      (plan.state === 'ready' || plan.state === 'playing' || plan.state === 'paused') &&
      path?.readiness === 'ready' && typeof path.url === 'string' && !!path.url;
  }

  /**
   * A refused start. A failure the server allows retrying is asked again on its terms
   * (startRetry); anything else ends in the failed state with the server's words. Only a session
   * that was already established keeps recovery's patient backoff, and only through failures
   * that may pass (no answer, a gateway or a server restarting): the server's own refusal ends
   * recovery too, and the session is no longer recovered, so a late engine report cannot ask again.
   */
  private failed(intent: Intent, error: unknown, attempt: number, preparation: number): void {
    if (this.recovering && this.established) {
      // A server coming back can refuse a channel until Live TV has started there. After an outage
      // that is part of the outage, not the channel's own failure.
      if (!finalRefusal(error) && (!serverRefused(error) || intent.serverAway)) {
        intent.serverAway = intent.target.kind === 'channel';
        this.scheduleRecovery(intent);
        return;
      }
      if (intent.resolutionFallback === 'drops') { this.resumeAfterDeclinedDropLimit(intent); return; }
    }
    // A refusal that can pass (Live TV still starting, a provider that is slow to answer) shows at once,
    // and a channel that played is asked for again behind it. No free line is the viewer's to solve.
    if (finalRefusal(error) || error instanceof VelaError && error.detail.class === 'capacity') intent.returnLater = undefined;
    else if (this.recovering && this.established) intent.returnLater = this.channelReturn(intent, this.abandoned);
    if (this.bufferedRecovery) this.bufferedRecovery = false;
    if (this.recovering) this.established = false;
    this.recovering = false;
    const target = intent.target;
    const refusal = startRefusal(error, '', target.kind === 'title' ? target.airDate : undefined);
    const seconds = startRetry(error, attempt);
    const quickRetry = refusal.code === 'preparation_pending' && seconds > 0 && seconds < 1;
    this.patch(quickRetry ? {
      phase: 'starting',
      error: '',
      errorCode: '',
      errorClass: '',
      retryAfterSeconds: 0,
      retryAttempt: 0,
    } : {
      phase: 'failed',
      error: refusal.message,
      errorCode: refusal.code,
      errorClass: refusal.errorClass,
      retryAfterSeconds: seconds,
      retryAttempt: seconds > 0 ? attempt + 1 : 0,
    });
    if (seconds > 0) this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.request(intent, attempt + 1, preparation);
    }, seconds * 1000);
    else intent.returnLater?.();
  }

  /** A start answered with a session that has already ended, or that this client stopped. */
  private deadSession(plan: V.PlaybackPlan): boolean {
    return plan.state === 'ended' || this.stoppedSessions.includes(plan.sessionId);
  }

  /** Remember a session this client stops (before the stop is sent: it may land unanswered). */
  private stopped(sessionId: string): void {
    if (!sessionId || this.stoppedSessions.includes(sessionId)) return;
    this.stoppedSessions.push(sessionId);
    if (this.stoppedSessions.length > STOPPED_REMEMBERED) this.stoppedSessions.shift();
  }

  /**
   * The server answered a start with a session that cannot play (`deadSession`): no playable session
   * was started. It is asked once more under a new key; a second such answer is the start's failure,
   * unless the viewer already watched and has recovery attempts left.
   */
  private startedDead(intent: Intent, plan: V.PlaybackPlan, attempt: number, preparation: number): void {
    this.warnPlayback(`Vela playback: the server answered a start with session ${plan.sessionId}, which has already ended${intent.fresh ? '' : '; asking again'}`);
    if (!intent.fresh) {
      void this.request({ ...intent, key: `${intent.key}-fresh`, fresh: true }, attempt, preparation);
      return;
    }
    if (this.recovering && this.watch?.presented) {
      if (stallVerdict({ attempt: this.watch.restarts }) === 'give-up') this.giveUp(true, '', plan);
      else {
        this.watch.restarts++;
        this.scheduleRecovery({ ...intent, key: `recover-${randomId()}`, fresh: false }, null);
      }
      return;
    }
    this.recovering = false;
    this.established = false;
    this.abandoned = null;
    this.stall = undefined;
    this.watch = undefined;
    this.patch({ phase: 'failed', plan: null, sessionId: '', error: serverEndMessage(plan),
      errorCode: 'session_ended', errorClass: 'transient', retryAfterSeconds: 0, retryAttempt: 0, versions: null, live: null });
  }

  private bufferedVod(sessionId: string | undefined): boolean {
    const { plan, phase } = this.box.get().playback;
    return phase === 'playing' && !!plan && plan.sessionId === sessionId && !plan.live && !this.discOwned &&
      bufferedPlaybackContinues(this.stall, Date.now());
  }

  /** The focused view can keep one picture while it stages the replacement. */
  enableSessionHandoff(): () => void {
    const host = {};
    this.handoffHost = host;
    return () => { if (this.handoffHost === host) this.handoffHost = undefined; };
  }

  /** Follow the session until it ends or playback stops: events when the server streams them, else snapshots. */
  private followSession(run: object, connection: Connection, sessionId: string): void {
    const controller = new AbortController();
    this.follow = controller;
    const present = (plan: V.PlaybackPlan) => connection.plan(plan);
    const show = (raw: V.PlaybackPlan) => {
      if (this.run !== run || controller.signal.aborted || raw.sessionId !== sessionId || this.box.get().playback.phase === 'ended') return;
      // A snapshot read, a poll or a plan replayed from it, behind the newest plan heard (a command the server has
      // since accepted, a seek or a pause, or a version taken) would roll it back. An end is not held back.
      if (raw.state !== 'ended' && olderThanShown(raw, this.newestShown())) return;
      let plan = this.withLocalTracks(raw);
      if (this.stall && !this.recovering) {
        this.stall = heardServer(this.stall, plan, Date.now());
        this.armWatchdog(sessionId);
      }
      const ended = plan.state === 'ended';
      if (ended) {
        const seek = this.pendingTerminalSeek(raw);
        // The compact ended event can arrive before the seek reply. It carries the
        // previous plan's cursor (even before a retried generation), so let the command
        // provide the resulting generation.
        const preSeek = !!seek && (raw.sourceGeneration < seek.sourceGeneration
          || (raw.sourceGeneration === seek.sourceGeneration && raw.seekGeneration <= seek.seekGeneration));
        if (preSeek && !raw.sourceFailure && !serverEndMessage(raw)) {
          if (!seek.terminalNotice || !olderThanShown(raw, seek.terminalNotice)) seek.terminalNotice = raw;
          return;
        }
        this.acceptServerEnd(raw);
        return;
      }
      // A version taken here brings its own tracks, not the previous version's local choices.
      if (!this.recovering) {
        this.published(raw);
        plan = this.withLocalTracks(raw);
      }
      // A plan that only moves the server's clock stays off the screen: a new plan every second
      // redrew the player (and handed the engine a new plan) for nothing.
      const shown = this.box.get().playback.plan;
      if (shown && this.box.get().playback.phase === 'playing' && onlyClockMoved(shown, plan)) {
        this.clockAhead = plan;
        // It still shows what a pending track command asked for (takePick).
        this.takePick(plan);
        return;
      }
      this.clockAhead = null;
      const viewerTrackReopen = this.picks.some(pick => pick.origin === 'viewer' && !pick.waiting &&
        shown?.sourceGeneration === pick.command.sourceGeneration && this.stillOn(pick.sent, raw) &&
        raw.sourceGeneration === pick.command.sourceGeneration + 1 &&
        raw.seekGeneration === pick.command.seekGeneration &&
        (['audio', 'subtitle'] as const).some(kind => showsKind(raw, pick.command, kind) && !showsKind(pick.at, pick.command, kind)));
      this.patch({ plan, phase: 'playing' }, viewerTrackReopen);
    };
    const heardConnection = () => {
      if (this.run !== run || controller.signal.aborted || this.box.get().playback.sessionId !== sessionId) return;
      if (this.stall?.eventsDown) this.stall = eventsBack(this.stall);
      const queued = this.queuedObservation;
      if (queued?.sessionId === sessionId) {
        this.queuedObservation = undefined;
        const active = this.box.get().playback.plan;
        if (active && samePlaybackDelivery(active, queued.observation)) {
          void this.observe(sessionId, queued.observation).catch(() => {});
        }
      }
    };
    const adapter = connection.adapter;
    const recordPublication = (snapshot: V.SessionSnapshot) => {
      if (snapshot.plan.sessionId === sessionId && this.run === run && !controller.signal.aborted) this.publication = publicationOf(snapshot);
    };
    const stream = this.streamingPlaybackEvents && hasEventStream(adapter) ? adapter : undefined;
    this.followNow = stream ? undefined : id => {
      if (id !== sessionId || this.run !== run || controller.signal.aborted) return;
      void adapter.sessionSnapshot(sessionId).then(snapshot => { if (snapshot.plan.sessionId === sessionId) show(present(withPlaying(snapshot.plan, snapshot))); }).catch(() => undefined);
    };
    const loop = async () => {
      let refollows = 0, connected = 0;
      let lostPlan: V.PlaybackPlan | undefined;
      while (this.run === run && !controller.signal.aborted && this.box.get().playback.phase === 'playing') {
        try {
          if (stream) {
            connected = 0;
            const resumed = refollows > 0;
            let plans = 0, deadline: ReturnType<typeof setTimeout> | undefined;
            // Each connection has its own signal, so one given up on below cannot follow on later.
            const attempt = new AbortController();
            const abort = () => attempt.abort();
            controller.signal.addEventListener('abort', abort, { once: true });
            // The first plan is the snapshot read before connecting. Followed again after a drop, an end
            // the player never reached in that snapshot means the server let the session go while its events
            // were down (Ether's disconnect grace): it is restarted, not finished. Once the snapshot showed
            // the session alive, an end on the stream is the server's own and takes the end path.
            const onPlan = (plan: V.PlaybackPlan) => {
              const index = plans++;
              if (resumed && index === 0 && plan.state === 'ended' && this.serverEnd(plan) === 'stopped') {
                lostPlan = plan;
                throw new Error('Session ended while its events were down');
              }
              show(plan);
            };
            const follow = followSession(stream, present, sessionId, onPlan, attempt.signal, liveEvent => {
              if (this.run !== run || controller.signal.aborted) return;
              const current = this.box.get().playback.liveEvent;
              if (current?.id !== liveEvent?.id || current?.feed !== liveEvent?.feed) this.patch({ liveEvent });
            }, () => {
              // The stream opened (or sent anything, a heartbeat included): the connection counts as up.
              // An attempt already given up on that answers late is not this connection.
              if (connected || attempt.signal.aborted) return;
              connected = Date.now();
              clearTimeout(deadline);
              if (resumed && this.run === run && this.stall && !this.recovering) {
                heardConnection();
                if (this.box.get().playback.plan?.live) this.armWatchdog(sessionId);
              }
            }, snapshot => {
              if (!attempt.signal.aborted) recordPublication(snapshot);
            });
            // A connection whose snapshot read or stream never answers, the first one included, would otherwise leave a paused viewer waiting for ever.
            const timeout = new Promise<never>((_, reject) => {
              deadline = setTimeout(() => reject(new Error('Session events did not answer')), REFOLLOW_OPEN_SECONDS * 1000);
            });
            try {
              await Promise.race([follow, timeout]);
            } finally {
              clearTimeout(deadline);
              controller.signal.removeEventListener('abort', abort);
              attempt.abort();
            }
            if (controller.signal.aborted || this.box.get().playback.phase !== 'playing') {
              if (!controller.signal.aborted && this.box.get().playback.phase !== 'ended') this.recover(sessionId);
              break;
            }
            throw new Error('Session events ended');
          }
          const snapshot = await adapter.sessionSnapshot(sessionId);
          if (snapshot.plan.sessionId !== sessionId) throw new Error('Invalid session snapshot');
          if (refollows && snapshot.plan.state === 'ended' && this.serverEnd(snapshot.plan) === 'stopped' && this.bufferedVod(sessionId)) {
            this.recover(sessionId, 'session lost', undefined, false, present(snapshot.plan), undefined, false, undefined, true);
            break;
          }
          recordPublication(snapshot);
          show(present(withPlaying(snapshot.plan, snapshot)));
          if (snapshot.plan.state !== 'ended' && refollows) heardConnection();
          refollows = 0;
          await delay(POLL_SECONDS * 1000, controller.signal);
        } catch (error) {
          if (controller.signal.aborted) break;
          const buffered = this.bufferedVod(sessionId);
          if (buffered && (lostPlan || sessionGone(error))) {
            this.recover(sessionId, 'session lost', undefined, false, lostPlan, undefined, false, undefined, true);
            break;
          }
          if (buffered && !serverAnswered(error)) {
            if (this.stall) this.stall = eventsLost(this.stall, Date.now());
            if (connected && Date.now() - connected >= REFOLLOW_HELD_SECONDS * 1000) refollows = 0;
            const seconds = BUFFERED_REFOLLOW_SECONDS[Math.min(refollows++, BUFFERED_REFOLLOW_SECONDS.length - 1)]!;
            try { await delay(seconds * 1000, controller.signal); } catch { break; }
            continue;
          }
          const goLive = this.goLiveInFlight;
          if (goLive?.sessionId === sessionId && await goLive.result) continue;
          if (controller.signal.aborted) break;
          // Only the events connection was lost (it ended, the network dropped it, the server was
          // briefly unavailable): the media plays on, so the stream is followed again. A server's
          // own answer (the session is gone, the request refused, an error event) restarts at once.
          if (stream && !lostPlan && !serverAnswered(error)) {
            // The media is trusted to play on only while it is seen playing (stall.ts eventsLost): a
            // network drop that took its reads down too, or left its engine reloading behind a frozen
            // picture, is restarted once the attempt's quiet budget passes without play.
            if (this.run === run && this.stall && !this.recovering && this.box.get().playback.sessionId === sessionId) {
              this.stall = eventsLost(this.stall, Date.now());
              this.armWatchdog(sessionId);
            }
            if (connected && Date.now() - connected >= REFOLLOW_HELD_SECONDS * 1000) refollows = 0;
            if (refollows < REFOLLOW_SECONDS.length) {
              const seconds = REFOLLOW_SECONDS[refollows++]!;
              const live = !!this.box.get().playback.plan?.live;
              try { await delay((live ? Math.min(seconds, 2) : seconds) * 1000, controller.signal); } catch { break; }
              continue;
            }
          } else if (!stream && this.streamingPlaybackEvents === false && !serverAnswered(error) &&
              refollows < REFOLLOW_SECONDS.length) {
            // A missed snapshot on a buffered HTTP host doesn't require reopening its media.
            try { await delay(REFOLLOW_SECONDS[refollows++]! * 1000, controller.signal); } catch { break; }
            continue;
          }
          if (!this.failSessionRequest(sessionId, error, true)) this.recover(sessionId, undefined, undefined, false, lostPlan);
          break;
        }
      }
    };
    void loop();
  }

  private withLocalTracks(plan: V.PlaybackPlan): V.PlaybackPlan {
    if (!this.localTracks) return plan;
    // Only what the engine can switch to on this plan: a muxed transcode keeps the server's tracks.
    const { audio, subtitle } = this.carried(plan);
    let client: V.ClientCapabilities | undefined;
    try { client = this.session.client; } catch { /* Capabilities optional for matching. */ }
    const local = playableLocally(plan, { audioTrackId: audio, subtitleTrackId: subtitle }, client);
    return { ...plan,
      ...(local.audioTrackId !== undefined ? { selectedAudioTrackId: local.audioTrackId } : {}),
      ...(local.subtitleTrackId !== undefined ? { selectedSubtitleTrackId: local.subtitleTrackId } : {}),
    };
  }

  /** The viewer's choices as ids in `plan` (track-match.ts); undefined leaves the plan's own selection. */
  private carried(plan: V.PlaybackPlan): { audio: string | undefined; subtitle: string | null | undefined } {
    return {
      audio: this.audio !== undefined ? carriedTrack(this.audio, this.audioChoice, plan, plan.audioTracks) : undefined,
      subtitle: this.subtitle === null ? (this.subtitleOff ? null : undefined)
        : this.subtitle !== undefined ? carriedTrack(this.subtitle, this.subtitleChoice, plan, plan.subtitleTracks) : undefined,
    };
  }

  /**
   * Remember a viewer's deliberate audio or subtitle choice for the playing episode's series.
   * Called only after the player confirms the viewer's switch took effect; never writes to the server.
   */
  rememberTrack(sessionId: string, kind: 'audio' | 'subtitle', trackId: string | null): void {
    const current = this.box.get().playback;
    if (!sessionId || current.sessionId !== sessionId || current.plan?.sessionId !== sessionId) return;
    // A confirmation of what the latest command of this kind awaiting its reply asked for counts as that command, while no later
    // one of this kind was sent; any other is newer than all sent. Either supersedes an older command of this kind not yet
    // answered, and that command too for a plan published later (`takeTracks`, `takePick`), and it is the viewer's even when the
    // player reported something else since.
    let latest: { number: number; trackId: string | null | undefined } | undefined;
    for (const [command, number] of this.outstanding) {
      const asked = kind === 'audio' ? command.audioTrackId : command.subtitleTrackId;
      if (asked !== undefined && number > (latest?.number ?? 0)) latest = { number, trackId: asked };
    }
    if (latest?.trackId === trackId && latest.number === this.latest(kind)) this.applied[kind] = Math.max(this.applied[kind], latest.number);
    else this.chosen[kind].add(this.applied[kind] = ++this.tracksSent);
    this.echoes[kind] = undefined;
    if (kind === 'audio' && trackId) {
      this.audio = trackId;
      this.audioChoice = trackChoice(current.plan, current.plan.audioTracks, trackId);
    }
    if (kind === 'subtitle') {
      this.subtitle = trackId;
      this.subtitleChoice = trackChoice(current.plan, current.plan.subtitleTracks, trackId ?? undefined);
      this.subtitleOff = trackId === null;
    }
    if (!this.seriesTracks || this.sessionContext?.sessionId !== sessionId) return;
    const { serverId, viewerId, titleId, connection } = this.sessionContext;
    if (!viewerId) return;
    const track = kind === 'audio'
      ? (trackId ? current.plan.audioTracks.find(t => t.id === trackId) : undefined)
      : (trackId === null ? null : current.plan.subtitleTracks.find(t => t.id === trackId));
    if (track === undefined) return;
    const save = (showId: string) => {
      if (kind === 'audio') this.seriesTracks!.rememberAudio(serverId, viewerId, showId, track as V.Track);
      else this.seriesTracks!.rememberSubtitle(serverId, viewerId, showId, track as V.Track | null);
    };
    const showId = this.sessionContext.showId || this.cachedShowId(titleId);
    if (showId) {
      this.sessionContext.showId = showId;
      save(showId);
      return;
    }
    void connection.adapter.detail(titleId).then(detail => {
      if (detail.title.kind === 'episode' && detail.title.showId) {
        if (this.sessionContext?.sessionId === sessionId) this.sessionContext.showId = detail.title.showId;
        save(detail.title.showId);
      }
    }).catch(() => undefined);
  }

  /** Find an episode's showId from already-loaded state before making any network call. */
  private cachedShowId(titleId: string): string | undefined {
    const state = this.box.get();
    const titles = state.titles ?? {};
    const own = titles[titleId]?.value?.title[0];
    if (own?.kind === 'episode' && own.showId) return own.showId;
    for (const entry of Object.values(titles)) {
      const detail = entry?.value;
      if (!detail) continue;
      const hit = detail.episodes.find(c => c.id === titleId && c.showId)
        ?? detail.nextUp?.find(c => c.id === titleId && c.showId);
      if (hit?.showId) return hit.showId;
    }
    const home = state.home?.value;
    if (home) {
      const hero = home.hero.find(c => c.id === titleId && c.showId);
      if (hero?.showId) return hero.showId;
      for (const row of home.rows) {
        const card = row.items.find(c => c.id === titleId && c.showId);
        if (card?.showId) return card.showId;
      }
    }
    const searchHit = state.search?.fast?.items?.find(c => c.id === titleId && c.showId)
      ?? state.search?.descriptive?.items?.find(c => c.id === titleId && c.showId);
    return searchHit?.showId || undefined;
  }

  /**
   * Session-level recovery: the session stalled (stall.ts), its media reads failed past the
   * engine's own retries, or the server lost it. One intent owns all triggers. A session that has
   * had its last restart without playing again is not restarted: the viewer is told instead.
   */
  recover(sessionId: string, reason = 'failed', livePosition?: number, stalled = false, endedPlan?: V.PlaybackPlan,
    sdr?: SDRRecovery, sampleOutput = false, dropLimit?: StreamingLimit, bufferedHandoff = false): boolean {
    // A version switch owns recovery of the outgoing release until its request settles.
    if (this.versionRecovery?.sessionId === sessionId && !this.versionRecovery.signal.aborted) return false;
    const run = this.run;
    const current = this.box.get().playback;
    // This is the session lifecycle phase. Pause, buffering and seeks are transport state.
    if (current.phase === 'idle' || current.phase === 'ended' || current.phase === 'failed') return false;
    const goLive = this.goLiveInFlight;
    if (goLive?.sessionId === sessionId) {
      void goLive.result.then(accepted => {
        if (!accepted && this.run === run) this.recover(sessionId, reason, livePosition, stalled, endedPlan);
      });
      return false;
    }
    if (sessionId.startsWith('local-') && current.sessionId === sessionId) {
      this.patch({ phase: 'failed', error: 'Could not play this download' });
      return false;
    }
    // Only an established session is recovered: a start that never reached one (no session id)
    // already ended in its own failed or retrying state.
    if (!run || !this.established || !sessionId || this.recovering || current.sessionId !== sessionId || !current.target) return false;
    // Only the disc program can issue a new playback plan for this part of the disc.
    if (this.discOwned || (endedPlan && !this.watch?.presented)) {
      this.giveUp(true, '', endedPlan);
      return false;
    }
    const picture = this.watch?.livePicture;
    // A host error from the seek/reopen can arrive before the next snapshot.
    // Let that step expire before replacing the session. Server ends own their path.
    if (picture?.repairDeadline() !== undefined && !endedPlan && !stalled) {
      this.armWatchdog(sessionId);
      return false;
    }
    if (this.frozenReconnect && endedPlan) {
      this.acceptServerEnd(endedPlan);
      return false;
    }
    if (this.frozenReconnect && !picture?.replacing) return false;
    if (picture?.replacing && !endedPlan && !stalled && reason !== FROZEN_LIVE_REASON) {
      if (current.plan && this.frozenReconnect) this.continueFrozenPicture(current.plan);
      else this.interrupt();
      return false;
    }
    const frozenLive = reason === FROZEN_LIVE_REASON;
    const connectionLost = !current.plan?.live && this.stall?.eventsDown &&
      this.stall.marks && Number.isFinite(this.stall.marks.ahead) && this.stall.marks.ahead <= 0;
    const attempt = bufferedHandoff || frozenLive ? 0 : this.stall?.attempt ?? this.watch?.restarts ?? 0;
    const watch = this.watch;
    const playerStall = stalled && this.bufferedStall(current);
    const stallLimit = playerStall && watch?.bufferedStallSeen && !this.resolutionFallback && current.plan
      ? hdResolutionLimit(this.stall?.marks?.video ?? plannedVideoSize(current.plan)) : undefined;
    const limit = stallLimit ?? dropLimit;
    const verdict = stallLimit ? 'restart' : stallVerdict({ attempt });
    const stallReport = stalled && current.plan && current.plan.selectedPathId
      ? this.reportStall(current.plan, `${reason}; ${verdict} (attempt ${attempt + 1})`) : undefined;
    if (verdict === 'give-up') {
      if (dropLimit) return false;
      this.warnPlayback(`Vela playback: session ${sessionId} ${reason} after ${attempt} restart(s); giving up`);
      if (endedPlan) this.giveUp(true, '', endedPlan);
      else this.interrupt();
      return false;
    }
    if (!frozenLive) this.diagnostics?.playback({ ...this.diagnosticContext(current), phase: 'recovering', error: { message: reason } });
    const restartNumber = Math.min(attempt + 1, QUIET_SECONDS.length - 1);
    if (!frozenLive) this.warnPlayback(`Vela playback: session ${sessionId} ${reason}; ${limit ? `restarting within ${limit.maxWidth}x${limit.maxHeight}` : `restart ${restartNumber} of ${QUIET_SECONDS.length - 1}`}`);
    const recoveryBitrateBps = stalled && !stallLimit && current.target.kind === 'title' && !this.fixedQuality &&
      adaptiveVodPolicy(current.plan) ? this.stall?.workingBitrateBps : undefined;
    const direct = this.opening;
    const rate = direct?.direct?.measured;
    const recoveringDirect = stalled && directFile(current.plan);
    const automaticDirect = recoveringDirect && current.target.kind === 'title' && !current.target.audio &&
      !current.target.versionId && !current.target.mediaSourceId && !this.fixedQuality && !this.explicitQuality &&
      !current.plan?.rememberedChoice?.active && !current.versions?.rememberedChoice?.active;
    const currentDirectRate = automaticDirect && this.watch?.sessionPresented && this.stall?.marks?.seekTarget === null &&
      this.seeking.size === 0 && direct?.sessionId === sessionId && direct.sourceGeneration === current.plan?.sourceGeneration &&
      direct.seekGeneration === current.plan?.seekGeneration && rate && Date.now() - rate.at <= 60_000 ? rate.bps : null;
    const directRecoveryRate = recoveringDirect && !stallLimit ? currentDirectRate : undefined;
    this.resolutionFallback ??= limit;
    const recoveryLimit = this.resolutionFallback === 'declined' ? undefined : this.resolutionFallback;
    this.watch = { target: watchOf(current.target), session: '', restarts: restartNumber, presented: watch?.presented,
      bufferedStallSeen: watch?.bufferedStallSeen || playerStall, restartedBufferedStall: playerStall,
      livePicture: frozenLive ? picture : undefined };
    this.bufferedRecovery = bufferedHandoff;
    if (!bufferedHandoff) this.stall = undefined;
    this.recovering = true;
    this.switches = [];
    this.versionTaken = undefined;
    this.follow?.abort();
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    if (this.audio === undefined) {
      this.audio = current.plan?.selectedAudioTrackId;
      this.audioChoice = trackChoice(current.plan, current.plan?.audioTracks, this.audio);
    }
    if (this.subtitle === undefined) {
      this.subtitle = current.plan?.selectedSubtitleTrackId;
      this.subtitleChoice = trackChoice(current.plan, current.plan?.subtitleTracks, this.subtitle ?? undefined);
    }
    const { plan } = current;
    const sample = this.liveCursor;
    const saved = sample?.sessionId === sessionId && sample.sourceGeneration === plan?.sourceGeneration &&
      sample.seekGeneration === plan?.seekGeneration ? sample.seconds : plan?.positionSeconds ?? 0;
    const position = livePosition !== undefined && Number.isFinite(livePosition) ? livePosition : saved;
    const transport = this.liveTransportIntent;
    const restart = plan && liveRestart(current.target, plan, Math.max(0, position),
      transport?.sessionId === sessionId ? transport.atLive : !current.live?.canCatchUp && atLiveEdge(plan, position));
    const rollback = sdr?.rollbackVersion;
    const target = current.target.kind === 'title'
      ? { ...current.target, positionSeconds: this.restartAt(), ...(rollback === undefined
        ? { audioTrackId: this.audio ?? plan?.selectedAudioTrackId }
        : { versionId: rollback ?? undefined, mediaSourceId: undefined, audioTrackId: undefined }) }
      : restart?.target ?? (hasResumePosition(current.target) ? { ...current.target, positionSeconds: this.restartAt() } : current.target);
    this.abandoned = endedPlan ?? current.plan;
    if (endedPlan) this.refreshHeld(endedPlan);
    if (!bufferedHandoff) this.patch({ phase: 'preparing', plan: null, ...(hasResumePosition(target) ? { target } : {}),
      error: connectionLost ? msg('server.unreachable') : '', errorClass: '', retryAfterSeconds: 1, versions: null });
    else this.held.delete(sessionId);
    if (rollback !== undefined) {
      this.resetTrackNumbers();
      this.audio = undefined;
      this.subtitle = undefined;
      this.audioChoice = undefined;
      this.subtitleChoice = undefined;
      this.subtitleOff = false;
      this.fixedQuality = undefined;
    }
    const stop = (sdr || limit) && this.abandoned ? this.stopRecoveryPlan(run, this.abandoned, stallReport) : undefined;
    this.scheduleRecovery({ run, target, key: `recover-${randomId()}`, liveResume: restart?.resume, frozenLive,
      recoveryBitrateBps, directRecoveryRate, displayLimit: recoveryLimit,
      resolutionFallback: stallLimit ? 'stall' : dropLimit ? 'drops' : undefined,
      resumeAutomatic: !recoveryLimit && target.kind === 'title' && this.sdrTitle === undefined && playerAdapts(plan),
      atRestart: !restart && hasResumePosition(target) }, this.abandoned, stallReport, stop, sampleOutput);
    return true;
  }

  /** Restore the delivery of a film that was already playing before we tried to reduce drops. */
  private resumeAfterDeclinedDropLimit(intent: Intent, rejected: V.PlaybackPlan | null = null): void {
    const resumeAutomatic = this.sdrTitle === undefined && playerAdapts(this.abandoned);
    this.resolutionFallback = 'declined';
    this.abandoned = rejected;
    this.recoveryAttempt = 0;
    this.scheduleRecovery({ run: intent.run, target: intent.target, key: `recover-${randomId()}`, resumeAutomatic });
  }

  private async stopRecoveryPlan(run: object, old: V.PlaybackPlan, stallReport?: Promise<V.Ack | undefined>,
    canStop?: () => boolean): Promise<boolean> {
    if (!canStop) this.stopped(old.sessionId);
    try {
      if (old.state !== 'ended') {
        if (stallReport) await stallReport;
        const connection = await this.session.ready();
        if (this.run !== run || canStop && !canStop()) return false;
        this.stopped(old.sessionId);
        await this.send(connection.adapter, old.sessionId, { kind: 'stop', sourceGeneration: old.sourceGeneration,
          seekGeneration: old.seekGeneration, idempotencyKey: `recover-stop-${old.sessionId}` }, 'viewer', { canRetry: canStop });
      }
      this.held.delete(old.sessionId);
      return true;
    } catch (error) {
      if (canStop && sessionGone(error)) {
        this.held.delete(old.sessionId);
        return true;
      }
      // Keep the old session held for clean-up if the stop could not reach Ether.
      return false;
    }
  }

  private scheduleRecovery(intent: Intent, old: V.PlaybackPlan | null = this.abandoned,
    stallReport?: Promise<V.Ack | undefined>, stoppedEarly?: Promise<boolean>, sampleOutput = false): void {
    if (this.run !== intent.run || !this.recovering || this.timer !== undefined) return;
    const wait = RECOVERY_BACKOFF_SECONDS[this.recoveryAttempt++] ??
      (this.bufferedRecovery && this.bufferedVod(this.abandoned?.sessionId) ? RECOVERY_BACKOFF_SECONDS.at(-1) : undefined);
    if (wait === undefined) {
      const returnLater = this.channelReturn(intent, old);
      this.giveUp();
      returnLater?.();
      return;
    }
    const seconds = old?.live && !intent.frozenLive ? liveRecoveryRest(wait) : wait;
    // Only this timer reads the sample. Once it fires a late answer cannot affect any request.
    let output: Awaited<ReturnType<Session['hdrOutput']>>;
    let stopped = false;
    const request = async () => {
      this.timer = undefined;
      if (this.run !== intent.run || !this.recovering) return;
      if (intent.frozenLive && !this.viewerVisible) {
        this.resumeFrozenLive = () => { void request(); };
        return;
      }
      if (this.bufferedRecovery && !this.bufferedVod(this.abandoned?.sessionId)) {
        this.patch({ phase: 'preparing', plan: null, error: msg('server.unreachable'), versions: null });
      }
      if (output === 'hdrUnproven' || output === 'sdrRefused') {
        if (this.watch) this.sdrTitle = this.watch.target;
        intent.resumeAutomatic = false;
      }
      if (sampleOutput) intent.outputSampled = true;
      if (this.box.get().auth?.phase === 'offline') {
        this.scheduleRecovery(intent, old, stallReport, stoppedEarly);
        return;
      }
      if (old && !stopped && !this.bufferedRecovery && (!stoppedEarly || !await stoppedEarly) && this.run === intent.run) {
        await this.stopRecoveryPlan(intent.run, old, stallReport);
        stopped = true;
      }
      if (this.run !== intent.run) return;
      if (intent.frozenLive && !this.viewerVisible) {
        this.resumeFrozenLive = () => { void request(); };
        return;
      }
      await this.request(intent, 0, 0);
    };
    this.timer = setTimeout(request, seconds * 1000);
    if (sampleOutput) void this.session.hdrOutput().then(sample => { output = sample; });
    if (!this.bufferedRecovery) this.patch({ retryAfterSeconds: seconds });
  }

  /**
   * The selected server's playback operations, for a player that drives its own session (the
   * watch route's controller). Negotiated first; every plan comes back validated for its server.
   */
  readonly server = {
    startPlayback: async (request: V.PlaybackRequest, signal?: AbortSignal, mark?: (event: string) => void): Promise<V.PlaybackPlan | V.PlaybackPreparing> => {
      signal?.throwIfAborted();
      this.cancelSilentSource();
      const connection = await this.session.ready(mark);
      signal?.throwIfAborted();
      await this.session.negotiate(connection.adapter, mark);
      signal?.throwIfAborted();
      const reply = await connection.adapter.startPlayback(request, mark, undefined, signal);
      if (!('sessionId' in reply)) return reply;
      // Its owner stops it through `command`; until then a page being unloaded stops it too.
      const plan = connection.plan(reply);
      if (plan.state !== 'ended') this.hold(connection.adapter, plan, request.client);
      return plan;
    },
    command: async (sessionId: string, command: V.SessionCommand): Promise<V.PlaybackPlan> => {
      const connection = await this.session.ready();
      const plan = connection.plan(await this.send(connection.adapter, sessionId, command));
      if (command.kind === 'stop') this.held.delete(sessionId);
      else this.refreshHeld(plan);
      return plan;
    },
    sessionSnapshot: async (sessionId: string): Promise<V.SessionSnapshot> => {
      const connection = await this.session.ready();
      const snapshot = await connection.adapter.sessionSnapshot(sessionId);
      return { ...snapshot, plan: connection.plan(snapshot.plan) };
    },
    reportObservation: (sessionId: string, observation: V.PlayerObservation) => this.observe(sessionId, observation),
  };

  get subtitleSearchAvailable(): boolean {
    if (this.box.get().playback.sessionId.startsWith('local-')) return false;
    try { return hasSubtitleSearch(this.session.selected().adapter); } catch { return false; }
  }

  /** Languages the viewer searched in this run, most recent first: they lead the picker next time. */
  private searchedLanguages: string[] = [];
  /** One session's answer, asked once: the menu asks every time it opens. */
  private languageAnswer?: { sessionId: string; answer: Promise<SubtitleLanguages | null> };

  /** The languages a search takes, the viewer's first (the server's preference, recent searches,
   * the device's languages); null when this server has no subtitle search. */
  async subtitleLanguages(serverPreferred: readonly string[] = []): Promise<{ languages: SubtitleLanguage[]; preferred: string[] } | null> {
    const api = (await this.session.ready()).adapter;
    if (!hasSubtitleSearch(api)) return null;
    const sessionId = this.box.get().playback.sessionId;
    if (this.languageAnswer?.sessionId !== sessionId) {
      const answer = api.subtitleLanguages(sessionId);
      const entry = { sessionId, answer };
      this.languageAnswer = entry;
      answer.catch(() => { if (this.languageAnswer === entry) this.languageAnswer = undefined; });
    }
    const found = await this.languageAnswer.answer;
    if (!found?.languages.length) return null;
    return { languages: found.languages, preferred: [...serverPreferred, ...found.preferred, ...this.searchedLanguages, ...deviceLanguages()] };
  }

  /** Without a language, the server's (or the device's) most preferred one. */
  async searchSubtitles(language?: string): Promise<SubtitleSearchResult> {
    const api = (await this.session.ready()).adapter;
    if (!hasSubtitleSearch(api)) throw new Error('Subtitle search is unavailable on this server');
    const result = await api.searchSubtitles(this.box.get().playback.sessionId, language);
    if (language) this.searchedLanguages = [language, ...this.searchedLanguages.filter(code => code !== language)].slice(0, 4);
    return result;
  }

  /** Adds a found subtitle to the running session; the new track's id, or null when the server
   * added none (it is still indexing), the session moved on meanwhile, or the plan shown does not list it. */
  async downloadSubtitle(id: string): Promise<string | null> {
    const connection = await this.session.ready();
    const api = connection.adapter;
    if (!hasSubtitleSearch(api)) throw new Error('Subtitle search is unavailable on this server');
    const sessionId = this.box.get().playback.sessionId;
    const previous = this.box.get().playback.plan;
    const plan = connection.plan(await api.downloadSubtitle(sessionId, id, this.session.key()));
    if (this.box.get().playback.sessionId !== sessionId || this.recovering) return null;
    // A new track, or (the same file chosen again) the one the server selected for it.
    const added = plan.subtitleTracks.find(t => !previous?.subtitleTracks.some(p => p.id === t.id))?.id;
    const chosen = plan.selectedSubtitleTrackId && plan.selectedSubtitleTrackId !== previous?.selectedSubtitleTrackId ? plan.selectedSubtitleTrackId : null;
    // Like a command reply, a reply behind the newest plan heard is not shown. Its track is given only when the plan
    // shown is of the same version and lists it, after one read of the session when it does not yet; another version
    // (the previous one) may lack it.
    const shown = this.newestShown();
    if (olderThanShown(plan, shown)) {
      const track = added ?? chosen;
      // Only while the same session and version are still playing.
      const listed = () => {
        const { phase, sessionId: current, plan: now } = this.box.get().playback;
        return !this.recovering && phase === 'playing' && current === sessionId && now?.sessionId === sessionId &&
          now.state !== 'ended' && now.selectedVersionId === plan.selectedVersionId &&
          now.subtitleTracks.some(t => t.id === track);
      };
      if (!track || shown?.selectedVersionId !== plan.selectedVersionId) return null;
      if (listed()) return track;
      // Unless the read says the session ended or is gone, the plan shown then decides, also when the read fails (a
      // plan heard meanwhile may list it).
      let ended = false;
      await this.refresh(sessionId, () => { ended = true; });
      return !ended && listed() ? track : null;
    }
    // A reply naming the version a switch still waits for brings it, as a command reply would.
    if (this.tookVersion(plan)) this.taken(plan);
    this.expire(plan.sourceGeneration);
    this.patch({ plan: this.withLocalTracks(plan) });
    return added ?? chosen;
  }

  private pendingLiveTransport?: { sessionId: string; result: Promise<boolean> };
  private goLiveInFlight?: { sessionId: string; result: Promise<boolean> };

  liveTransport(sessionId: string, command: { kind: 'pause' | 'resume' | 'goLive' } | { kind: 'seek'; positionSeconds: number }): Promise<boolean> {
    const queue = this.pendingLiveTransport?.sessionId === sessionId ? this.pendingLiveTransport.result : Promise.resolve();
    const result = queue.then(() => {
      const plan = this.box.get().playback.plan;
      if (!plan?.live || plan.sessionId !== sessionId) return false;
      const sent = this.command(sessionId, { ...command, sourceGeneration: plan.sourceGeneration,
        seekGeneration: plan.seekGeneration, idempotencyKey: this.session.key() });
      if (command.kind !== 'goLive') return sent;
      this.goLiveInFlight = { sessionId, result: sent };
      return sent.finally(() => {
        if (this.goLiveInFlight?.result === sent) this.goLiveInFlight = undefined;
      });
    });
    this.pendingLiveTransport = { sessionId, result };
    void result.then(() => {
      if (this.pendingLiveTransport?.result === result) this.pendingLiveTransport = undefined;
    });
    return result;
  }

  /** The engine can accept a pick of the active path without sending a switch. */
  rememberActiveQuality(sessionId: string, pathId: string): void {
    const { plan, target } = this.box.get().playback;
    if (target?.kind !== 'title' || plan?.sessionId !== sessionId || plan.live || plan.selectedPathId !== pathId) return;
    const path = plan.paths.find(candidate => candidate.id === pathId);
    if (!path) return;
    this.qualitySwitch++;
    this.fixedQuality = path.adaptive ? undefined : { id: path.id, quality: path.quality };
  }

  get usesWebAuto(): boolean { return this.held.get(this.box.get().playback.sessionId)?.webAuto === true; }

  hasAutomaticDisplayLimit(sessionId: string): boolean { return this.held.get(sessionId)?.displayLimited === true; }

  /** The session was opened with a limit Vela worked out for the release then playing (what this display shows, or
   * what still came through after a stall). It says nothing about another release, which starts afresh without it. */
  hasAutomaticLimit(sessionId: string): boolean {
    return this.hasAutomaticDisplayLimit(sessionId) || this.held.get(sessionId)?.stallLimited === true;
  }

  /** Called when the quality control is used, before the host can acknowledge the choice. */
  markQualityChoice(sessionId: string): void {
    if (sessionId === this.box.get().playback.sessionId) this.explicitQuality = true;
  }

  get hasFixedQuality(): boolean { return this.fixedQuality !== undefined; }

  /**
   * A player's session command (seek, pause, track change, path switch, fallback, stop). `origin`
   * says whether the viewer asked for it (a quality pick) or the engine sent it on its own (an
   * automatic or recovery switch). A failure never shows the server's words: the viewer's own
   * command gets viewer copy. Marked recovery commands get a correlated refusal so the engine can
   * choose another path.
   */
  async command(sessionId: string, command: V.SessionCommand, origin: CommandOrigin = 'viewer', trackCursor?: TrackCursor, refusal?: DisplayRefusal,
    applyPublishedSeek?: (plan: V.PlaybackPlan) => number, onRecoveryRefused?: (smallerPathIds: string[]) => void): Promise<boolean> {
    const current = this.box.get().playback;
    if (sessionId.startsWith('local-')) {
      const plan = current.sessionId === sessionId ? current.plan : null;
      if (!plan) return false;
      if (command.kind === 'stop') await this.stop();
      if (command.kind === 'pause') await this.checkpointDownload()?.catch(() => {});
      if (command.kind === 'tracks') {
        const { audioTrackId, subtitleTrackId } = command;
        this.patch({ plan: {
          ...plan,
          revision: plan.revision + 1,
          ...(plan.audioTracks.some(t => t.id === audioTrackId) ? { selectedAudioTrackId: audioTrackId } : {}),
          ...(subtitleTrackId === null || plan.subtitleTracks.some(t => t.id === subtitleTrackId) ? { selectedSubtitleTrackId: subtitleTrackId } : {}),
        } });
      }
      // File seeks and pause/resume happen in the native player.
      return true;
    }
    const active = current.plan;
    const pathCommand = command.kind === 'switch' || command.kind === 'prepare-fallback';
    const recovery = origin === 'engine' && pathCommand && onRecoveryRefused;
    const run = this.run;
    const recoveryPlan = () => {
      const playing = this.box.get().playback;
      const plan = playing.plan;
      return playing.sessionId === sessionId && plan?.sessionId === sessionId && plan.state !== 'ended' &&
        playing.phase === 'playing' && !this.recovering && this.run === run &&
        plan.sourceGeneration === command.sourceGeneration && plan.seekGeneration === command.seekGeneration ? plan : undefined;
    };
    if (recovery && !recoveryPlan()) return false;
    if (pathCommand && active?.sessionId === sessionId) this.latestPathCommand = command;
    const engineFallback = command.kind === 'prepare-fallback' || (command.kind === 'switch' && origin === 'engine');
    if (active?.sessionId === sessionId && current.target?.kind === 'title' && !active.live &&
        command.sourceGeneration === active.sourceGeneration && command.seekGeneration === active.seekGeneration) {
      if (origin === 'viewer' && (command.kind === 'switch' || command.kind === 'tracks' || command.kind === 'seek')) {
        this.playbackSwitches.reset();
      } else if (engineFallback && command.kind === 'switch' && 'pathId' in command &&
          !this.playbackSwitches.allow('request', active, { ...active, selectedPathId: command.pathId }, sessionId)) {
        this.giveUp(false, 'The player could not switch to a compatible playback source.');
        return false;
      }
    }
    if (active?.sessionId === sessionId && current.target?.kind === 'title' && engineFallback && playerAdapts(active)) {
      // An engine fallback would leave Automatic. Reopen the master from the current position instead.
      if (command.sourceGeneration === active.sourceGeneration && command.seekGeneration === active.seekGeneration) {
        if (!refusal || !this.recoverDecoder(refusal)) this.recover(sessionId, 'adaptive path failed');
      }
      return false;
    }
    if (current.sessionId === sessionId && current.error) this.patch({ error: '' });
    // The engine recovering on its own (a path switch, a fallback) is not progress (stall.ts).
    const watch = origin === 'engine' || command.kind === 'prepare-fallback' ? this.stall : undefined;
    if (watch && current.sessionId === sessionId) this.stall = engineCommandSent(watch);
    const answered = (plan: V.PlaybackPlan | null) => {
      if (watch && this.stall && this.run === run && current.sessionId === sessionId && this.box.get().playback.sessionId === sessionId) this.stall = engineCommandAnswered(this.stall, plan);
    };
    const at = current.plan?.sessionId === sessionId ? current.plan : undefined;
    const qualityPath = origin === 'viewer' && current.target?.kind === 'title' && at && !at.live &&
      command.kind === 'switch' && 'pathId' in command ? at.paths?.find(path => path.id === command.pathId) : undefined;
    const qualitySwitch = qualityPath ? ++this.qualitySwitch : undefined;
    const switching = origin === 'viewer' && command.kind === 'switch' && at ? { sessionId } : undefined;
    if (switching) this.pathSwitches.add(switching);
    // A stale track command is retried at the generations of a fresh read that proves
    // the session still plays the same file and version. Retry only the kinds still
    // owned by the command and still wanted by the player.
    const sent: SentOn = { sessionId, sourceGeneration: at?.sourceGeneration, version: at?.sourceFailure === 'version_unavailable' ? undefined : at?.selectedVersionId,
      file: fileOf(at), versions: this.versionsTaken, plan: at, tracks: command.kind === 'tracks' ? command : undefined };
    let tracks = command.kind === 'tracks' && current.sessionId === sessionId ? command : undefined;
    const number = tracks ? ++this.tracksSent : 0;
    const chosen = this.chosen;
    if (tracks) this.outstanding.set(tracks, number);
    if (tracks?.audioTrackId !== undefined) chosen.audio.add(number);
    if (tracks?.subtitleTrackId !== undefined) chosen.subtitle.add(number);
    const before: Before = { audio: [this.audio, at?.selectedAudioTrackId], subtitle: [this.subtitle, at && (at.selectedSubtitleTrackId ?? null), this.subtitleReported],
      sourceGeneration: at?.sourceGeneration, reported: { audio: false, subtitle: false } };
    const pick: Pick | undefined = command.kind === 'tracks' && at
      ? { at, sent, command, origin, number, before, left: { audio: false, subtitle: false }, recorded: {}, first: {},
        waiting: true, inFlight: true, confirmed: {}, passed: {} } : undefined;
    const retry = command.kind === 'tracks' ? (read: V.PlaybackPlan): V.SessionCommand | undefined => {
      if (this.recovering || this.switches.some(s => s.sessionId === sessionId && s.number > this.appliedSwitch && s.inFlight)
        || !this.stillOn(sent, this.box.get().playback.plan) || !this.stillOn(sent, read)) return undefined;
      const generations = { sourceGeneration: read.sourceGeneration, seekGeneration: read.seekGeneration };
      const { audioTrackId, subtitleTrackId, ...rest } = command;
      const again = { ...rest, ...generations,
        ...(audioTrackId !== undefined && (!tracks || this.latest('audio', true) === number) && !pick?.left.audio ? { audioTrackId } : {}),
        ...(subtitleTrackId !== undefined && (!tracks || this.latest('subtitle', true) === number) && !pick?.left.subtitle ? { subtitleTrackId } : {}) };
      if (again.audioTrackId === undefined && again.subtitleTrackId === undefined) return undefined;
      if (again.subtitleTrackId === undefined) delete again.burnImageSubtitles;
      // The reply answers the kinds sent again; the others are no longer this command's choice.
      if (tracks) {
        if (again.audioTrackId === undefined) chosen.audio.delete(number);
        if (again.subtitleTrackId === undefined) chosen.subtitle.delete(number);
        this.outstanding.delete(tracks);
        this.outstanding.set(tracks = again, number);
      }
      if (pick) pick.command = again;
      return again;
    } : undefined;
    // Kept from now on, so a player report of its choice before the session is ready counts.
    if (pick) this.picks.push(pick);
    const seek: WaitingSeek | undefined = command.kind === 'seek'
      ? { sessionId, seconds: command.positionSeconds, sourceGeneration: command.sourceGeneration,
        seekGeneration: command.seekGeneration, origin, open: this.open } : undefined;
    if (seek) this.seeking.add(seek);
    const viewerSeek = seek && origin === 'viewer' ? ++this.viewerSeekSequence : undefined;
    // A late stale response must not send an older viewer target again at the
    // newer seek's generations, even if the newer seek has already completed.
    const canRetry = !seek || viewerSeek === undefined ? undefined : () =>
      this.viewerSeekSequence === viewerSeek && this.run === run && this.owns(seek);
    const seekRetry = seek && !at?.live && !at?.catchUp
      ? { issuedOn: this.seekSources.get(command.sourceGeneration) } : undefined;
    let retained: PublishedSeekFence | undefined;
    let reused = false;
    let endedPlan: V.PlaybackPlan | undefined;
    let sentToAdapter = false;
    try {
      let connection: Connection;
      // A command that never left is no choice sent, as a refused one, unless a report of the player already recorded it.
      try { connection = await this.session.ready(); } catch (error) {
        if (pick) this.dropPick(pick);
        if (tracks && pick?.recorded.audio === undefined) chosen.audio.delete(number);
        if (tracks && pick?.recorded.subtitle === undefined) chosen.subtitle.delete(number);
        throw error;
      }
      if (pick) pick.waiting = false;
      const onRetry = seek ? (again: V.SessionCommand) => {
        seek.sourceGeneration = again.sourceGeneration;
        seek.seekGeneration = again.seekGeneration;
        seek.expired = false;
        seek.matched = false;
        // An ended notice already heard stays: a session that ended does not resume, and a newer
        // ended reply to the retry still wins in the fallback below.
        if (seek.open.delete(seek) && this.owns(seek) && [REPORTED, UNPRESENTED, STARTED].includes(this.newest().rank)) {
          this.settling = undefined;
        }
      } : undefined;
      // A command lost on its way stays to be confirmed by a plan the session publishes; a reply or a refusal ends it. Refused,
      // it is no longer a choice sent: an earlier one of its kinds is the newest again.
      const reload = at && command.kind === 'tracks' && !at.live ? { command: command as V.Generations, before: at } : undefined;
      const sendOptions = {
        trackPlan: at, pickKinds: retry, trackCursor, canRetry, seekRetry,
        onRetry: reload ? (again: V.SessionCommand) => { reload.command = again; } : onRetry,
      };
      const playing = this.box.get().playback.plan;
      if (command.kind === 'seek' && applyPublishedSeek && playing && playing.sessionId === sessionId &&
          canRetry?.() !== false && !this.recovering && this.run === run &&
          (this.publishedSeekFence?.landed !== false || !sameSeekMedia(this.publishedSeekFence.plan, playing)) &&
          publishedSeekCovers(this.publication, playing, command)) {
        // Stop issuing observations before reading the highest sequence already issued.
        const watermark = this.observationSequence?.sessionId === sessionId ? this.observationSequence.sequence : 0;
        retained = this.publishedSeekFence = new PublishedSeekFence(playing, watermark);
      }
      if (recovery && (!recoveryPlan() || this.latestPathCommand !== command)) {
        answered(null);
        return false;
      }
      sentToAdapter = true;
      const reply = retained && command.kind === 'seek'
        ? sendPublishedSeek(command, retained,
          attempt => sendCommand(connection.adapter, sessionId, attempt),
          (ordinary, stale) => this.send(connection.adapter, sessionId, ordinary, origin, sendOptions, stale),
          () => this.session.key(), () => canRetry?.() === true).then(result => {
          reused = result.reused;
          return result.plan;
        })
        : this.send(connection.adapter, sessionId, command, origin, sendOptions);
      if (reload) {
        this.observationReloads = [...this.observationReloads.filter(entry => entry.before.sessionId === sessionId),
          Object.assign(reload, { reply })].slice(-8);
      }
      const plan = await reply.catch(error => {
        if (tracks && serverRefused(error)) { chosen.audio.delete(number); chosen.subtitle.delete(number); }
        if (pick) {
          pick.inFlight = false;
          if (serverRefused(error) || !this.eligible(pick).length) this.dropPick(pick);
        }
        throw error;
      });
      if (pick) this.dropPick(pick);
      if (recovery && (!recoveryPlan() || this.latestPathCommand !== command)) {
        answered(null);
        return false;
      }
      answered(plan);
      if (qualityPath && qualitySwitch === this.qualitySwitch && this.run === run &&
          this.box.get().playback.sessionId === sessionId && plan.selectedPathId === qualityPath.id) {
        this.fixedQuality = qualityPath.adaptive ? undefined : { id: qualityPath.id, quality: qualityPath.quality };
      }
      // An accepted seek is the viewer's place at its reply's position and generations, also behind the plan shown,
      // in place of a published plan taken as its answer, while its session is still the one shown.
      if (seek) {
        seek.open.delete(seek);
        if (this.owns(seek)) this.offer(evidenceOf(plan, CONFIRMED));
      }
      if (!this.recovering && this.box.get().playback.sessionId === sessionId) {
        // A late reply behind the plan already shown on its generations (a newer seek's, a version switch's)
        // is not published, though an accepted seek's evidence was offered above. One behind it only on revision
        // is not published either, but what it confirms (its seek, its tracks) still counts. The revision is the
        // newest heard, a plan held back for moving only the clock included.
        const shown = this.box.get().playback.plan;
        let nextPlan = connection.plan(plan);
        if (command.kind !== 'stop' && nextPlan.state === 'ended') {
          endedPlan = seek?.terminalNotice && olderThanShown(nextPlan, seek.terminalNotice) ? seek.terminalNotice : nextPlan;
          this.acceptServerEnd(endedPlan);
          return this.box.get().playback.phase === 'ended';
        }
        if (this.box.get().playback.phase !== 'playing') return false;
        // The plan shown, with what a track reply behind the newest plan heard brings in.
        let held = shown;
        // A track reply that brought the version a switch still waits for (below).
        let took = false;
        if (command.kind === 'tracks') {
          // Not for the kinds the player showed and then left, nor those it reported another selection for on a plan newer than the reply,
          // nor, after a reopen where the player first showed the file's own selection (also when it then showed this command's on the
          // source shown), for a reply behind the newest plan heard, those a later command not yet answered chose on a plan that already
          // showed it, when the plan shown shows that and not this command's.
          const passed = (kind: 'audio' | 'subtitle') => !!pick?.passed[kind] && olderPlan(plan, pick.passed[kind]!);
          const later = (kind: 'audio' | 'subtitle') => !!shown && !!pick && (reopenedOther(pick, kind)
            || (pick.first[kind]?.sourceGeneration === shown.sourceGeneration
              && pick.first[kind]!.id !== (kind === 'audio' ? pick.command.audioTrackId : pick.command.subtitleTrackId)))
            && olderThanShown(nextPlan, this.newestShown()) && !showsKind(shown, pick.command, kind)
            && this.picks.some(other => other.number > number && showsKind(other.at, other.command, kind) && showsKind(shown, other.command, kind));
          const left = pick && { audio: pick.left.audio || passed('audio') || later('audio'), subtitle: pick.left.subtitle || passed('subtitle') || later('subtitle') };
          const asked = left ? without(pick!.command, left) : tracks ?? command;
          // A reply for an older source than the plan shown does not replace it. Its choice stands while the
          // session plays the same file (a reopen); after a version switch or on another file it does not.
          // Nor, from behind a further reopen, the kinds the player showed another selection for first after a reopen (that file's own).
          if (shown?.sessionId === sessionId && nextPlan.sourceGeneration < shown.sourceGeneration) {
            const reopened = { audio: !!pick && reopenedOther(pick, 'audio'), subtitle: !!pick && reopenedOther(pick, 'subtitle') };
            if (this.stillOn(sent, shown)) this.takeTracks(without(asked, reopened), nextPlan, origin, number, before);
            return false;
          }
          // A reply that brings the version a switch still waits for, not behind the newest plan heard, is that version's first
          // plan: the version is taken from the reply as the server sent it, and no choice of the previous version is put on it.
          took = !olderThanShown(nextPlan, this.newestShown()) && this.tookVersion(nextPlan);
          // A kind takes when it was asked for and no later choice was recorded for it. For the others the plan shown keeps its
          // selection when a later choice was recorded or the player left it, unless the reply already shows the choice recorded;
          // a reply older than the newest plan heard only brings in the kinds that take.
          const kinds = ['audio', 'subtitle'] as const;
          const takes = (kind: 'audio' | 'subtitle') => this.onVersion(sent, shown, nextPlan)
            && (kind === 'audio' ? asked.audioTrackId : asked.subtitleTrackId) !== undefined && number >= this.applied[kind];
          const recorded = (kind: 'audio' | 'subtitle') => kind === 'audio'
            ? this.audio !== undefined && nextPlan.selectedAudioTrackId === this.audio
            : this.subtitle !== undefined && (nextPlan.selectedSubtitleTrackId ?? null) === this.subtitle;
          const keeps = (kind: 'audio' | 'subtitle') => !takes(kind) && (number < this.applied[kind] || !!left?.[kind]) && !recorded(kind);
          const older = shown?.sessionId === sessionId && olderThanShown(nextPlan, this.newestShown());
          const from = took ? [] : older ? kinds.filter(takes) : shown?.sessionId === sessionId ? kinds.filter(keeps) : [];
          // A command sent before a version was taken does not choose on that version. Behind the newest plan heard on the
          // same source, what it chose is recorded on the plan shown with the kinds that take.
          const recordOn = nextPlan;
          if (from.length) {
            const [base, other] = older ? [shown!, nextPlan] : [nextPlan, shown!];
            const joined = { ...base, ...(from.includes('audio') ? { selectedAudioTrackId: other.selectedAudioTrackId } : {}),
              ...(from.includes('subtitle') ? { selectedSubtitleTrackId: other.selectedSubtitleTrackId } : {}) };
            if (older) held = joined;
            else nextPlan = joined;
          }
          // A full reply includes selections outside the command. Keep a player
          // confirmation received after sending when it differs from the outgoing plan.
          if (!older && !took && this.stillOn(sent, nextPlan)) {
            if (command.audioTrackId === undefined && (number < this.applied.audio || number < this.trackReports.audio)
              && this.audio !== at?.selectedAudioTrackId && nextPlan.audioTracks.some(track => track.id === this.audio)) {
              nextPlan = { ...nextPlan, selectedAudioTrackId: this.audio };
            }
            if (command.subtitleTrackId === undefined && (number < this.applied.subtitle || number < this.trackReports.subtitle)
              && this.subtitle !== undefined && this.subtitle !== (at?.selectedSubtitleTrackId ?? null)
              && (this.subtitle === null || nextPlan.subtitleTracks.some(track => track.id === this.subtitle))) {
              nextPlan = { ...nextPlan, selectedSubtitleTrackId: this.subtitle };
            }
          }
          if (this.onVersion(sent, shown, nextPlan)) this.takeTracks(asked, older && from.length ? held! : recordOn, origin, number, before);
        }
        if (nextPlan.live && (command.kind === 'goLive' || command.kind === 'seek' || command.kind === 'pause')) {
          this.liveTransportIntent = { sessionId, atLive: command.kind === 'goLive' };
        }
        if (origin === 'viewer' && command.kind === 'goLive') this.resetRestartBudget(sessionId);
        // Behind the plan shown on its generations, the reply is not shown, but the kinds it brought in are.
        if (shown && olderPlan(plan, shown, false) && held === shown) return true;
        const behind = olderThanShown(plan, this.newestShown());
        const newer = behind ? held : undefined;
        // A reply naming the version a switch still waits for brings it, as a published plan would; one behind the
        // newest plan heard is not shown and brings nothing (that version's next plan still may).
        const tracksReopened = command.kind === 'tracks' && !!at && !!trackCursor && nextPlan.sourceGeneration > at.sourceGeneration;
        if (!behind && (took || this.tookVersion(nextPlan) || tracksReopened)) this.taken(nextPlan);
        this.expire(plan.sourceGeneration);
        nextPlan = this.withLocalTracks(nextPlan);
        const appliedCommand = tracks ?? command;
        const viewerChange = !behind && origin === 'viewer' && (appliedCommand.kind === 'tracks' || appliedCommand.kind === 'switch') &&
          shown?.sourceGeneration === appliedCommand.sourceGeneration && shown.seekGeneration === appliedCommand.seekGeneration;
        this.patch({ plan: newer ? this.withLocalTracks(newer) : nextPlan }, viewerChange);
        if (reused && retained && this.publishedSeekFence === retained && canRetry?.() === true &&
            retainedMediaUnchanged(retained.plan, nextPlan) && sameSeekMedia(retained.plan, this.box.get().playback.plan) &&
            Number.isFinite(nextPlan.positionSeconds)) {
          retained.position = nextPlan.positionSeconds;
          retained.commandId = applyPublishedSeek?.(nextPlan);
        }
        return true;
      }
      return false;
    } catch (error) {
      const stillRecovering = recovery && this.latestPathCommand === command ? recoveryPlan() : undefined;
      answered(null);
      if (recovery && !stillRecovering) return false;
      // A plan published at the target of a seek the server refused did not answer it (a track change at that
      // position), so it goes. A lost reply (no answer from the server) says nothing against that plan: it stays.
      const match = seek?.open.get(seek);
      if (seek && match) {
        seek.open.delete(seek);
        if (this.owns(seek) && !serverRefused(error)) this.offer(match);
        // Left with a report or the session's start, there is no followed position whose old clock to wait out.
        else if (this.owns(seek) && [REPORTED, UNPRESENTED, STARTED].includes(this.newest().rank)) this.settling = undefined;
      }
      if (command.kind !== 'stop' && this.failSessionRequest(sessionId, error)) return false;
      if (recovery && stillRecovering && sentToAdapter &&
          error instanceof VelaError && error.status >= 400 && !staleGeneration(error)) {
        recovery(command.kind === 'switch' && 'pathId' in command ? smallerTranscodes(stillRecovering.paths, command.pathId) : []);
      }
      const words = commandFailure(command, error, origin);
      if (words && this.box.get().playback.sessionId === sessionId) this.patch({ error: words });
      return false;
    } finally {
      if (retained && this.publishedSeekFence === retained && retained.position === undefined) this.publishedSeekFence = undefined;
      if (switching) {
        this.pathSwitches.delete(switching);
        this.finishDeferredRefusal(sessionId);
      }
      if (tracks) this.outstanding.delete(tracks);
      if (seek) {
        this.seeking.delete(seek);
        const notice = endedPlan && (!seek.terminalNotice || !olderThanShown(endedPlan, seek.terminalNotice))
          ? endedPlan : seek.terminalNotice;
        if (notice && this.owns(seek) && this.box.get().playback.phase === 'playing') {
          const shown = this.newestShown();
          const latest = shown?.state === 'ended' && olderThanShown(notice, shown) ? shown : notice;
          this.acceptServerEnd(latest);
        }
      }
    }
  }

  /** What the answer to track command `number` selected becomes the viewer's choice, for each kind no newer choice was recorded for. */
  private takeTracks(command: TracksCommand, plan: V.PlaybackPlan, origin: CommandOrigin, number: number, before?: Before): void {
    if (command.audioTrackId !== undefined && plan.selectedAudioTrackId && this.recordNewest('audio', number, plan, plan.selectedAudioTrackId, before)) {
      this.audio = plan.selectedAudioTrackId;
      this.audioChoice = trackChoice(plan, plan.audioTracks, this.audio);
    }
    if (command.subtitleTrackId !== undefined && this.recordNewest('subtitle', number, plan, plan.selectedSubtitleTrackId ?? null, before)) {
      this.subtitle = plan.selectedSubtitleTrackId;
      this.subtitleChoice = trackChoice(plan, plan.subtitleTracks, this.subtitle ?? undefined);
      // Subtitles off the viewer asked for are carried to a replacement; a subtitle asked for ends that.
      if (origin === 'viewer') this.subtitleOff = command.subtitleTrackId === null;
    }
  }

  /** Track command `number` is not older than the newest choice recorded for `kind`: it is recorded now. Recorded for the first
   * time, what was there before it (and before the commands recorded just ahead of it on this source) is not taken from a report
   * on the source generation it was sent from for a newer choice, until the player reports something else (`snapshot`); not
   * when the player already reported its choice while it was awaited. */
  private recordNewest(kind: 'audio' | 'subtitle', number: number, plan: V.PlaybackPlan, chosen: string | null, before?: Before): boolean {
    if (number < this.applied[kind]) return false;
    if (number > this.applied[kind]) {
      const earlier = this.echoes[kind] && this.echoedOn(this.echoes[kind], plan) ? this.echoes[kind] : undefined;
      const from = new Set([...earlier?.from ?? [], earlier && (kind === 'audio' ? this.audio : this.subtitle), ...before?.[kind] ?? []]
        .filter((id): id is string | null => id !== undefined && id !== chosen));
      this.echoes[kind] = from.size && before?.sourceGeneration !== undefined && !before.reported[kind]
        ? { from, to: chosen, sourceGeneration: before.sourceGeneration, file: fileOf(plan) } : undefined;
    }
    this.applied[kind] = number;
    return true;
  }

  /** No version came in since a track command was sent, or only the one it was sent on a usable plan of, on that file, taken on that
   * session and source generation (a version shown there before its switch reply) while `shown` is still that version and file: its
   * reply chooses on the plan shown. When the plans do not name their file, only a reply (`reply`) not older than the plan the version
   * was taken on, and only while each track it asked for is the same track on the plan shown as on the plan it was sent on. */
  private onVersion(sent: SentOn, shown: V.PlaybackPlan | null | undefined, reply?: V.PlaybackPlan): boolean {
    const last = this.versionTaken;
    const same = (plan: V.PlaybackPlan, id: string | null | undefined, from: V.Track[], to: V.Track[]) =>
      id === undefined || id === null || (!!sent.plan && carriedTrack(id, trackChoice(sent.plan, from, id), plan, to) === id);
    return sent.versions === this.versionsTaken || (sent.versions + 1 === this.versionsTaken && sent.version !== undefined
      && last?.sessionId === sent.sessionId && last.versionId === sent.version && last.sourceGeneration === sent.sourceGeneration
      && last.file === sent.file && shown?.sessionId === sent.sessionId && shown.selectedVersionId === sent.version && fileOf(shown) === sent.file
      && (sent.file !== undefined || ((!reply || !olderPlan(reply, last.plan))
        && same(shown, sent.tracks?.audioTrackId, sent.plan?.audioTracks ?? [], shown.audioTracks)
        && same(shown, sent.tracks?.subtitleTrackId, sent.plan?.subtitleTracks ?? [], shown.subtitleTracks))));
  }

  private echoedOn(echo: Echo, plan: V.PlaybackPlan | null | undefined): boolean {
    return !!plan && echo.sourceGeneration === plan.sourceGeneration && echo.file === fileOf(plan);
  }

  private resetTrackNumbers(): void {
    this.tracksSent = 0;
    this.applied = { audio: 0, subtitle: 0 };
    this.trackReports = { audio: 0, subtitle: 0 };
    this.chosen = { audio: new Set(), subtitle: new Set() };
    this.confirmedBy = {};
    this.echoes = {};
    this.picks = [];
    this.outstanding.clear();
    this.versionTaken = undefined;
  }

  /** `shown` still plays what a track command was sent on: the same session, no version taken in since, not an older
   * source generation, not another file, and the same source generation or the same file named by more than its
   * version row (track-match.ts `fileOf`). */
  private stillOn(sent: SentOn, shown: V.PlaybackPlan | null | undefined): boolean {
    const file = fileOf(shown);
    return !!shown && shown.sessionId === sent.sessionId && sent.versions === this.versionsTaken
      && (sent.sourceGeneration === undefined || shown.sourceGeneration >= sent.sourceGeneration)
      && !(sent.file && file && file !== sent.file)
      && (shown.sourceGeneration === sent.sourceGeneration || (!!sent.file && file === sent.file));
  }

  /** The session published a plan of the file a track command not yet answered was sent on, which moved since it was sent
   * and shows what it asked for. A selection already on the outgoing plan can also confirm a pick
   * that supersedes an outstanding command across a reopen. A plan confirms each kind once. */
  private takePick(plan: V.PlaybackPlan): void {
    if (this.recovering) return;
    const newer = (kind: 'audio' | 'subtitle') => {
      const by = this.confirmedBy[kind];
      return !by || plan.sourceGeneration > by.sourceGeneration || (plan.sourceGeneration === by.sourceGeneration && (plan.revision ?? 0) > (by.revision ?? 0));
    };
    for (const pick of [...this.picks].sort((a, b) => a.number - b.number)) {
      const moved = plan.sourceGeneration > pick.at.sourceGeneration || (plan.revision ?? 0) > (pick.at.revision ?? 0);
      const supersedes = (kind: 'audio' | 'subtitle') => this.picks.some(other =>
        other.number < pick.number && other.at.sourceGeneration < pick.at.sourceGeneration
        && this.stillOn(other.sent, plan) && (kind === 'audio' ? other.command.audioTrackId : other.command.subtitleTrackId) !== undefined
        && !showsKind(plan, other.command, kind));
      const kinds = moved && this.stillOn(pick.sent, plan)
        ? this.eligible(pick).filter(kind => newer(kind) && showsKind(plan, pick.command, kind) && (!showsKind(pick.at, pick.command, kind) || supersedes(kind))) : [];
      for (const kind of kinds) {
        this.confirmedBy[kind] = plan;
        pick.confirmed[kind] = plan.sourceGeneration;
      }
      if (kinds.length) this.takeTracks(without(pick.command, { audio: !kinds.includes('audio'), subtitle: !kinds.includes('subtitle') }),
        plan, pick.origin, pick.number, pick.before);
      // Awaiting its reply, it stays: the player may still show its choice and leave it.
      if (!pick.inFlight && !this.eligible(pick).length) this.dropPick(pick);
    }
  }

  /** The kinds of a pick a plan can still confirm: not those a later command or a player confirmation (of this command too)
   * recorded, nor those the player showed and then left, nor those a report recorded and the player then followed with another
   * selection on a later source (`passed`, `first`, also while it awaits the session): only an answer as new as that source records
   * those. */
  private eligible(pick: Pick): ('audio' | 'subtitle')[] {
    return (['audio', 'subtitle'] as const).filter(kind => (kind === 'audio' ? pick.command.audioTrackId : pick.command.subtitleTrackId) !== undefined
      && pick.number > this.applied[kind] && !pick.left[kind] && !reopenedOther(pick, kind)
      && !(pick.recorded[kind] !== undefined && (pick.passed[kind]?.sourceGeneration ?? -1) > pick.recorded[kind]!));
  }

  /** The newest number of `kind` sent or confirmed that the server has not refused, or recorded: a refusal does not undo a
   * confirmation. For a stale retry (`retry`), not that of a pick still awaiting the session whose choice no report recorded. */
  private latest(kind: 'audio' | 'subtitle', retry = false): number {
    const waiting = (number: number) => retry && this.picks.some(pick => pick.number === number && pick.waiting && pick.recorded[kind] === undefined);
    return Math.max(this.applied[kind], ...[...this.chosen[kind]].filter(number => !waiting(number)));
  }

  private dropPick(pick: Pick): void {
    this.picks = this.picks.filter(other => other !== pick);
  }

  holdVersionRecovery(sessionId: string, signal: AbortSignal, finishForHDRRefusal?: (plan: V.PlaybackPlan) => SDRRecovery | undefined): void {
    const hold = { sessionId, signal, finishForHDRRefusal };
    this.versionRecovery = hold;
    signal.addEventListener('abort', () => {
      if (this.versionRecovery !== hold) return;
      this.versionRecovery = undefined;
      if (this.box.get().playback.sessionId === sessionId) this.armWatchdog(sessionId);
    }, { once: true });
  }

  async switchVersion(sessionId: string, versionId: string, positionSeconds?: number, signal?: AbortSignal): Promise<V.PlaybackPlan> {
    const current = this.box.get().playback;
    const plan = current.sessionId === sessionId ? current.plan : null;
    if (!plan) throw new Error('Playback session is unavailable');
    const connection = await this.session.ready();
    signal?.throwIfAborted();
    if (!hasVersions(connection.adapter)) throw new Error('Versions are unavailable');
    // Until its version is taken, a published plan on this session that moves to this version is the one the viewer chose.
    // One whose request timed out or was lost may still have been taken: so it can until a later one takes effect.
    const switching: VersionSwitch = { sessionId, sourceGeneration: plan.sourceGeneration, versionId, number: ++this.switchesSent, inFlight: true };
    this.playbackSwitches.reset();
    this.switches = [...this.switches, switching];
    let next: V.PlaybackPlan;
    try {
      next = connection.plan(await connection.adapter.switchVersion(sessionId, {
        kind: 'version', versionId, ...(positionSeconds !== undefined ? { positionSeconds } : {}),
        sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration,
        idempotencyKey: this.session.key(),
      }, signal));
      signal?.throwIfAborted();
    } catch (error) {
      switching.inFlight = false;
      // A refusal ends this switch only. A lost reply says nothing against it: a plan naming the version still counts as it.
      if (signal?.aborted || serverRefused(error)) this.dropSwitch(switching);
      throw error;
    }
    switching.inFlight = false;
    // Neither a published plan nor a later switch has taken it yet: the reply does, also when its source is already
    // shown, but not when it shows this version unavailable, nor from behind a plan that does: its first usable plan
    // still takes it. Nor from an older source than a usable plan of another version a later switch still waiting asked for.
    const newest = this.newestShown();
    const unavailable = next.sourceFailure === 'version_unavailable';
    const unseen = !unavailable && this.switches.includes(switching) && !(olderThanShown(next, newest) &&
      newest?.selectedVersionId === switching.versionId && newest.sourceFailure === 'version_unavailable')
      && !(newest && newest.sourceFailure !== 'version_unavailable' && next.sourceGeneration < newest.sourceGeneration
        && this.switches.some(other => other.number > switching.number && other.versionId === newest.selectedVersionId && other.versionId !== switching.versionId));
    if (unseen) this.applySwitch(switching.number);
    const now = this.box.get().playback;
    // A restart (stall recovery) asks for the file now playing, not the one first asked for. Once a published plan
    // brought this version or a later switch was taken, a reply behind the plan shown (that later version's, a
    // seek's on this one) changes nothing, nor does a reply arriving while recovering, but for the version a later
    // recovery asks for (below). Any reply behind the newest plan heard (a seek, track change or pause on its version,
    // also one held back for moving only the clock) neither replaces the plan shown nor takes its tracks.
    const fresh = !olderThanShown(next, newest);
    const failed = this.newestShown(this.abandoned);
    if (now.sessionId === sessionId && !this.recovering && (unseen || fresh)) {
      // The version is taken once, with a fresh restart budget: here, unless a published plan already brought it.
      if (unseen) {
        this.resetRestartBudget(sessionId);
        // Its version already taken on this source, by a usable plan of it shown: the choices made on it stand.
        const last = this.versionTaken;
        const already = now.plan?.sessionId === sessionId && now.plan.sourceGeneration === next.sourceGeneration
          && now.plan.selectedVersionId === next.selectedVersionId && now.plan.sourceFailure !== 'version_unavailable'
          && last?.sessionId === sessionId && last.versionId === next.selectedVersionId && last.sourceGeneration === next.sourceGeneration;
        if (fresh && !already) this.takeVersion(next);
        // Behind a newer plan of another version, the reply's tracks are not the player's: the first usable plan of
        // its version brings them.
        else if (!fresh && newest?.selectedVersionId !== switching.versionId) this.owedTracks = { sessionId, versionId: switching.versionId };
        this.taken(next);
      }
      // A reply showing its version unavailable is shown, with the local choices, and changes nothing else.
      if (!unavailable) this.expire(next.sourceGeneration);
      const target = unseen && now.target?.kind === 'title' ? { target: { ...now.target, versionId: next.selectedVersionId ?? versionId } } : {};
      this.patch(fresh ? { plan: unavailable ? this.withLocalTracks(next) : next, error: '', ...target } : target);
    } else if (now.sessionId === sessionId && this.recovering && !unavailable && switching.number > this.appliedSwitch
      && !olderThanShown(next, failed) && !(failed?.selectedVersionId === switching.versionId && failed.sourceFailure === 'version_unavailable'
        && !olderThanShown(failed, next))) {
      // A reply that comes while the session is recovered changes neither the plan nor the choices; a later recovery asks for its
      // version, unless it is behind the failed session's last plan heard or, no newer than that plan, that plan shows its version
      // unavailable.
      this.applySwitch(switching.number);
      if (now.target?.kind === 'title') this.patch({ target: { ...now.target, versionId: next.selectedVersionId ?? versionId } });
    }
    return next;
  }

  private dropSwitch(switching: VersionSwitch): void {
    this.switches = this.switches.filter(other => other !== switching);
  }

  /** Switch `number` took effect: it and those sent before it are no longer awaited. */
  private applySwitch(number: number): void {
    this.appliedSwitch = number;
    this.switches = this.switches.filter(other => other.number > number);
    this.owedTracks = undefined;
  }

  /** A new version's plan: track IDs and local choices belong to the previous version. Keep the negotiated
   * selection through later snapshots and recovery, even when a track ID is reused. */
  private takeVersion(next: V.PlaybackPlan): void {
    this.owedTracks = undefined;
    this.versionsTaken++;
    // Numbered on from the commands sent before it: one sent on a plan of this version may still be answered (`onVersion`).
    const sent = this.tracksSent, picks = this.picks;
    this.resetTrackNumbers();
    this.tracksSent = sent;
    this.versionTaken = { sessionId: next.sessionId, versionId: next.selectedVersionId, sourceGeneration: next.sourceGeneration, file: fileOf(next), plan: next };
    // A pick sent on a plan of this version and file stays: the player's reports of its choice still count for it.
    this.picks = picks.filter(pick => this.onVersion(pick.sent, next));
    this.localTracks = false;
    this.audio = next.selectedAudioTrackId;
    this.subtitle = next.selectedSubtitleTrackId;
    this.audioChoice = trackChoice(next, next.audioTracks, this.audio);
    this.subtitleChoice = trackChoice(next, next.subtitleTracks, this.subtitle ?? undefined);
    // An Off chosen on the previous version is not the viewer's on this one; its reports start from its own selection.
    this.subtitleOff = false;
    this.subtitleReported = undefined;
  }

  private resetRestartBudget(sessionId: string): void {
    if (!this.stall || this.watch?.session !== sessionId) return;
    this.watch.restarts = 0;
    // A drop of the events stream still in progress outlives the new allowance.
    const { played, eventsLost: lost, eventsDown } = this.stall;
    this.stall = lost === null ? stallWatch(Date.now()) : { ...stallWatch(Date.now()), played, eventsLost: lost, eventsDown };
    this.armWatchdog(sessionId);
  }

  private async send(api: ServerAdapter, sessionId: string, command: V.SessionCommand, origin: CommandOrigin = 'viewer',
    options?: { canRetry?: () => boolean | Promise<boolean>; trackPlan?: V.PlaybackPlan; pickKinds?: (read: V.PlaybackPlan) => V.SessionCommand | undefined; onRetry?: (retry: V.SessionCommand) => void; trackCursor?: TrackCursor; seekRetry?: { issuedOn?: SeekSource } },
    stale?: VelaError): Promise<V.PlaybackPlan> {
    try {
      if (stale) throw stale;
      return await sendCommand(api, sessionId, command, options?.trackCursor);
    } catch (error) {
      // Absolute commands can race an authorized switch, Go live, or server-side recovery.
      // Each is retried once
      // when the server supplies the authoritative generations, with a new key because the
      // rejected precondition is itself idempotently recorded. The viewer's own quality pick is
      // still wanted after a version switch, so it is retried the same way while the session
      // still offers its path. A switch the engine sent on its own is tied to the source it was
      // planned against and is not: the engine plans again from the newer plan.
      const generations = staleGeneration(error) ? error.detail.currentGenerations : undefined;
      const absolute = ['stop', 'seek', 'pause', 'resume', 'tracks', 'goLive'].includes(command.kind);
      const wanted = command.kind === 'switch' && 'pathId' in command && origin === 'viewer' && this.offersPath(sessionId, command.pathId);
      if ((!absolute && !wanted) || !generations) throw error;
      const allowed = options?.canRetry?.();
      if (allowed === false || (allowed instanceof Promise && !(await allowed))) throw error;
      let retry: V.SessionCommand | undefined = { ...command, ...generations };
      if (command.kind === 'seek' && options?.seekRetry) {
        const { issuedOn } = options.seekRetry;
        if (!issuedOn || issuedOn.sessionId !== sessionId || generations.sourceGeneration < issuedOn.generation) throw error;
        if (generations.sourceGeneration !== issuedOn.generation) {
          // A conflict can reach us before the version switch's plan. Use the generations
          // of the plan that proves the file, so another intervening switch still gets a 409.
          const coversConflict = (plan: V.PlaybackPlan | null | undefined): plan is V.PlaybackPlan =>
            !!plan && plan.sessionId === sessionId && plan.sourceGeneration >= generations.sourceGeneration &&
            plan.seekGeneration >= generations.seekGeneration;
          const shown = this.box.get().playback.plan;
          const read = coversConflict(shown) ? shown : await api.sessionSnapshot(sessionId)
            .then(snapshot => withPlaying(snapshot.plan, snapshot)).catch(() => undefined);
          if (!coversConflict(read) || !sameSeekSource(issuedOn, seekSource(read)) || options.canRetry?.() === false) throw error;
          retry = { ...command, sourceGeneration: read.sourceGeneration, seekGeneration: read.seekGeneration };
        }
      }
      if (command.kind === 'tracks') {
        const at = options?.trackPlan;
        const file = fileOf(at);
        if (!at || !file) throw error;
        const read = await api.sessionSnapshot(sessionId)
          .then(snapshot => withPlaying(snapshot.plan, snapshot)).catch(() => undefined);
        if (!read || read.sessionId !== sessionId || fileOf(read) !== file || read.selectedVersionId !== at.selectedVersionId
          || read.sourceGeneration < generations.sourceGeneration || read.seekGeneration < generations.seekGeneration) throw error;
        // Decide which kinds are still wanted after the read, since another pick may have arrived meanwhile.
        retry = options?.pickKinds ? options.pickKinds(read)
          : { ...command, sourceGeneration: read.sourceGeneration, seekGeneration: read.seekGeneration };
        if (!retry) throw error;
      }
      options?.onRetry?.(retry);
      return sendCommand(api, sessionId, { ...retry, idempotencyKey: this.session.key() });
    }
  }

  /** A plan the server published on the session: the version a switch still waits for or else, when it is newer
   * than the plan shown, the answer of the oldest waiting seek at its target and past the seek generation that seek
   * was sent against (each seek and each plan once). A track change can also land at a waiting seek's target: the
   * plan counts until the seek's reply. It ends the matching of seeks sent on an older source. */
  private published(plan: V.PlaybackPlan): void {
    const shown = this.box.get().playback.plan;
    if (this.tookVersion(plan)) this.taken(plan);
    else if (!shown || plan.sourceGeneration > shown.sourceGeneration || plan.seekGeneration > shown.seekGeneration) {
      const seek = [...this.seeking].find(seek => !seek.matched && !seek.expired && seek.sessionId === plan.sessionId && plan.sourceGeneration >= seek.sourceGeneration &&
        plan.seekGeneration > seek.seekGeneration && Math.abs(seek.seconds - plan.positionSeconds) < 0.001);
      if (seek) {
        seek.matched = true;
        const entry = evidenceOf(plan, MATCHED);
        this.open.set(seek, entry);
        this.fence(entry);
      }
    }
    this.expire(plan.sourceGeneration);
  }

  /** A usable plan on the session that moves from the version shown to the version a switch still waits for, on a newer
   * source than that switch was sent against, is that version (the oldest such switch): recovery asks for it and its
   * tracks, as after the switch reply, with a fresh restart budget. One that moves to a version owed its tracks
   * (`owedTracks`) brings only those. */
  private tookVersion(plan: V.PlaybackPlan): boolean {
    // A version shown only as unavailable has not been brought yet: its first usable plan still is.
    if (plan.sourceFailure === 'version_unavailable') return false;
    const shown = this.box.get().playback.plan;
    if (plan.selectedVersionId === shown?.selectedVersionId && shown?.sourceFailure !== 'version_unavailable') return false;
    const switching = this.switches.find(other => other.sessionId === plan.sessionId && other.versionId === plan.selectedVersionId &&
      plan.sourceGeneration > other.sourceGeneration);
    if (!switching) {
      const owed = this.owedTracks;
      if (owed?.sessionId === plan.sessionId && owed.versionId === plan.selectedVersionId) this.takeVersion(plan);
      return false;
    }
    this.applySwitch(switching.number);
    this.resetRestartBudget(plan.sessionId);
    this.takeVersion(plan);
    const { target } = this.box.get().playback;
    if (target?.kind === 'title') this.patch({ target: { ...target, versionId: plan.selectedVersionId } });
    return true;
  }

  /** A version taken or an original reopened is where the viewer is, at its plan's position; seeks sent on the
   * older source no longer answer for it. */
  private taken(plan: V.PlaybackPlan): void {
    for (const seek of this.open.keys()) if (seek.sourceGeneration < plan.sourceGeneration) this.open.delete(seek);
    this.offer(evidenceOf(plan, CONFIRMED));
  }

  /** A plan on a newer source ends the matching of seeks sent on an older one; their replies and retries still count. */
  private expire(sourceGeneration: number): void {
    for (const seek of this.seeking) if (seek.sourceGeneration < sourceGeneration) seek.expired = true;
  }

  /** Settled evidence: it replaces the settled entry when it is at least as new. */
  private offer(entry: Evidence): void {
    if (compareEvidence(entry, this.settled) >= 0) this.settled = entry;
    this.fence(entry);
  }

  /** New evidence that is now the restart position: a report lifts the fence on old clocks; a followed seek,
   * version or reopen puts it at its generations, never back from newer ones it was put at. */
  private fence(entry: Evidence): void {
    if (this.newest() !== entry) return;
    if (entry.rank === REPORTED || entry.rank === UNPRESENTED) this.settling = undefined;
    else if (!this.settling || (entry.sourceGeneration - this.settling.sourceGeneration || entry.seekGeneration - this.settling.seekGeneration) >= 0) {
      this.settling = { sourceGeneration: entry.sourceGeneration, seekGeneration: entry.seekGeneration };
    }
  }

  /** A seek's reply is evidence only while its session is the one shown, in the same incarnation (its own `open`). */
  private owns(seek: WaitingSeek): boolean {
    return seek.open === this.open && seek.sessionId === this.box.get().playback.sessionId;
  }

  /** The newest evidence by source generation, seek generation and rank; a waiting seek's match wins a tie. */
  private newest(): Evidence {
    let newest = this.settled;
    for (const entry of this.open.values()) if (compareEvidence(entry, newest) >= 0) newest = entry;
    return newest;
  }

  /** Where a title restarts: the newest evidence's position. */
  private restartAt(): number {
    return this.newest().seconds;
  }

  /** The newest source and seek generations the session has shown or has evidence at. */
  private marks(): { sourceGeneration: number; seekGeneration: number } {
    const { plan } = this.box.get().playback;
    let sourceGeneration = Math.max(plan?.sourceGeneration ?? 0, this.settled.sourceGeneration);
    let seekGeneration = Math.max(plan?.seekGeneration ?? 0, this.settled.seekGeneration);
    for (const entry of this.open.values()) {
      sourceGeneration = Math.max(sourceGeneration, entry.sourceGeneration);
      seekGeneration = Math.max(seekGeneration, entry.seekGeneration);
    }
    return { sourceGeneration, seekGeneration };
  }

  /** A new session: its evidence starts at its plan. */
  private begin(plan: V.PlaybackPlan | undefined): void {
    this.queuedObservation = undefined;
    this.settled = startOf(plan);
    this.audioClock = undefined;
    this.audioPresented = false;
    this.lastPresentation = undefined;
    this.open = new Map();
    this.seekSources.clear();
    this.settling = undefined;
    this.owedTracks = undefined;
  }

  private offersPath(sessionId: string, pathId: string): boolean {
    const { plan } = this.box.get().playback;
    return plan?.sessionId === sessionId && plan.paths.some(path => path.id === pathId);
  }

  private audioClock?: AudioClock;
  private audioPresented = false;

  private get replacementPending(): boolean {
    return !!this.watch?.restarts && !this.watch.sessionPresented;
  }

  private pendingTerminalSeek(plan: V.PlaybackPlan): WaitingSeek | undefined {
    const duration = knownPlaybackDuration(plan.durationSeconds);
    const seek = [...this.seeking].findLast(seek => this.owns(seek));
    if (seek?.origin === 'viewer' && duration !== undefined && seek.seconds >= duration - terminalSeekTolerance(duration)) {
      return seek;
    }
  }

  private confirmsTerminalSeek(plan: V.PlaybackPlan): boolean {
    const duration = knownPlaybackDuration(plan.durationSeconds);
    const seek = this.pendingTerminalSeek(plan);
    if (!seek || duration === undefined) return false;
    const tolerance = terminalSeekTolerance(duration);
    // An ended plan can be the answer to End before any picture could arrive. Tie it to
    // the current viewer seek, rather than inferring intent from a terminal server cursor.
    return plan.sourceGeneration === seek.sourceGeneration
      && plan.seekGeneration === seek.seekGeneration + 1
      && Number.isFinite(plan.positionSeconds)
      && plan.positionSeconds >= duration - tolerance
      && plan.positionSeconds <= Math.max(seek.seconds, duration) + tolerance
      && !olderThanShown(plan, this.newestShown());
  }

  private serverEnd(plan: V.PlaybackPlan): ReturnType<typeof serverEnd> {
    const current = this.box.get().playback;
    const cursor = this.newest();
    const latest = this.lastPosition;
    const onCurrentTimeline = (sample: V.Generations) => sample.sourceGeneration === cursor.sourceGeneration
      && sample.seekGeneration === cursor.seekGeneration;
    const last = latest?.sessionId === plan.sessionId && (!latest.generations || onCurrentTimeline(latest.generations)) ? latest : undefined;
    const playerEnded = last?.ended === true;
    const serverPosition = onCurrentTimeline(plan) && Number.isFinite(plan.positionSeconds) ? plan.positionSeconds : cursor.seconds;
    const position = last?.ended ? last.seconds : Math.max(cursor.seconds, serverPosition);
    const presentation = this.lastPresentation;
    return serverEnd(current.target, plan, {
      presented: !!this.watch?.presented, playerEnded, position, discOwned: this.discOwned,
      viewerSeekToEnd: this.confirmsTerminalSeek(plan),
      replacementPending: this.replacementPending,
      audioHandover: this.audioHandover?.(plan.sessionId),
      // A seek can change generations before the player presents again. It preserves play/pause.
      paused: presentation?.sourceGeneration === cursor.sourceGeneration ? presentation.paused : current.plan?.state === 'paused',
      engineDuration: this.releaseDuration(plan),
    });
  }

  private acceptServerEnd(raw: V.PlaybackPlan): void {
    const { phase, target, plan: playing } = this.box.get().playback;
    if (phase !== 'playing') return;
    if (this.frozenReconnect) {
      if (this.recovering) return;
      if (sourceSilent(raw.cause)) this.continueFrozenPicture(raw);
      else this.giveUp(true, '', raw);
      return;
    }
    if (target?.kind === 'channel' && sourceSilent(raw.cause) && this.watch?.sessionPicture && !this.discOwned &&
        this.channelOnScreen(target.id) &&
        [playing, raw].every(p => p?.media !== 'audio' && p?.purpose !== 'preview' && !p?.catchUp && p?.live?.mode !== 'startOver')) {
      this.recoverSilentChannel(target, raw);
      return;
    }
    const result = this.serverEnd(raw);
    if (result === 'start-failed') {
      this.giveUp(true, '', raw);
      return;
    }
    if (result === 'stopped') {
      if (this.replacementPending || (target?.kind === 'title' && target.audio)) {
        this.recover(raw.sessionId, 'stopped by the server', undefined, false, raw);
        return;
      }
      this.warnPlayback(`Vela playback: session ${raw.sessionId} stopped by the server; giving up`);
      this.giveUp(true);
      return;
    }
    const shown = this.newestShown();
    const latest = shown?.sessionId === raw.sessionId && olderPlan(raw, shown, false)
      ? (shown.state === 'ended' ? shown : {
          ...shown, state: 'ended' as const,
          ...(raw.endReason !== undefined ? { endReason: raw.endReason } : {}),
          ...(raw.cause !== undefined ? { cause: raw.cause } : {}),
          ...(raw.sourceFailure !== undefined ? { sourceFailure: raw.sourceFailure } : {}),
        })
      : raw;
    if (!this.recovering) this.published(latest);
    const plan = this.withLocalTracks(latest);
    this.clockAhead = null;
    const held = this.held.get(plan.sessionId);
    if (held && result === 'owner') held.deferredWatch = true;
    this.patch({ plan, phase: 'ended' });
    if (result === 'finished') {
      this.afterWatching(plan, this.box.get().playback.target);
    }
  }

  /** Asks for a channel that played until it plays again. The error and its Try again stay up meanwhile. */
  private channelReturn({ run, target }: { run: Intent['run']; target: PlaybackTarget }, old: V.PlaybackPlan | null, first?: number): (() => void) | undefined {
    if (target.kind !== 'channel' || !this.watch?.presented || !this.channelOnScreen(target.id) ||
        old?.purpose === 'preview' || old?.catchUp || old?.live?.mode === 'startOver') return;
    return () => this.silentSource.start(silentSource =>
      this.request({ run, target, key: `server-away-${randomId()}`, silentSource }, 0, 0),
    () => {}, { away: true, first });
  }

  /** The player's restarts ran out and nobody ended the session: a channel that played is asked for again
   * behind the error, less often while it keeps failing. */
  private interrupt(): void {
    const { run } = this, { target, plan } = this.box.get().playback, now = Date.now();
    this.interrupted = { at: now, rest: now - this.interrupted.at > INTERRUPTED_FRESH_MS ? 10_000 : Math.min(this.interrupted.rest * 2, 120_000) };
    const returnLater = run && target ? this.channelReturn({ run, target }, plan ?? this.abandoned, this.interrupted.rest) : undefined;
    this.giveUp();
    returnLater?.();
  }

  /** The viewer is still on this channel's page, as far as a page has said so. */
  private channelOnScreen(channelId: string): boolean {
    return !this.channelView || this.channelView.id === channelId && this.channelView.open;
  }

  private recoverSilentChannel(target: Extract<PlaybackTarget, { kind: 'channel' }>, ended: V.PlaybackPlan): void {
    const run = {};
    this.run = run;
    this.follow?.abort();
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.held.delete(ended.sessionId);
    if (this.watch) this.watch.livePicture = undefined;
    this.abandoned = ended;
    this.recovering = true;
    const interrupted = () => this.giveUp(true);
    this.silentSource.start(silentSource =>
      this.request({ run, target, key: `silent-source-${randomId()}`, silentSource }, 0, 0),
    interrupted, { slow: interrupted });
    this.patch({ phase: 'preparing', plan: null, error: '', errorCode: '', errorClass: '',
      retryAfterSeconds: 0, retryAttempt: 0, versions: null });
  }

  /** A compatibility refusal or a confirmed loss before the session presented. */
  private failSessionRequest(sessionId: string, error: unknown, following = false): boolean {
    const { playback } = this.box.get();
    if (playback.sessionId !== sessionId || playback.phase !== 'playing' || this.recovering ||
        !(error instanceof VelaError)) return false;
    const gone = error.detail.code === 'session_not_found' || error.detail.code === 'session_ended';
    const refusedStart = !this.watch?.presented && (gone || following && serverRefused(error));
    if (error.detail.code !== 'unsupported_client_build' && !refusedStart) return false;
    this.giveUp(gone, '', undefined, startRefusal(error));
    return true;
  }

  /** Read the session's authoritative plan again (the player found its grant expired or a reply stale).
   * False when the session is gone (the server ended it, or it cannot be read): the caller starts over. `ended` is
   * called when the read says the session ended or is no longer known. A player that supplies a
   * refused revision also needs a restart when the authoritative plan cannot replace that revision. */
  async refresh(sessionId: string, ended?: () => void, refusedRevision?: number): Promise<boolean> {
    if (sessionId.startsWith('local-')) return this.box.get().playback.sessionId === sessionId;
    try {
      const connection = await this.session.ready();
      const snapshot = await connection.adapter.sessionSnapshot(sessionId);
      if (snapshot.plan.sessionId !== sessionId) throw new Error('Invalid session snapshot');
      if (snapshot.plan.state === 'ended') {
        ended?.();
        const current = this.box.get().playback;
        if (this.recovering || current.sessionId !== sessionId || current.phase !== 'playing') return false;
        this.acceptServerEnd(connection.plan(withPlaying(snapshot.plan, snapshot)));
        return true;
      }
      if (!this.recovering && this.box.get().playback.sessionId === sessionId) {
        const plan = connection.plan(snapshot.plan);
        // As on the event stream, a read from before a command the server has since accepted is not put back.
        if ((refusedRevision === undefined || plan.revision > refusedRevision) && !olderThanShown(plan, this.newestShown())) {
          this.published(plan);
          this.patch({ plan: this.withLocalTracks(plan) });
        }
        if (refusedRevision !== undefined) {
          return (this.box.get().playback.plan?.revision ?? -1) > refusedRevision;
        }
      }
      return true;
    } catch (error) {
      if (this.failSessionRequest(sessionId, error)) return true;
      // A session the server no longer knows has ended as well.
      if (error instanceof VelaError && error.detail.code === 'session_not_found') ended?.();
      // The caller starts over; the server's words are not the viewer's.
      return false;
    }
  }

  /** A direct original was conclusively lost or truncated. Read the current plan before an end
   * observation or a replacement session can mark the title watched. A newer source generation
   * reopens in the existing session; an explicit version remains pinned and lets the chrome offer
   * another version at the held position. */
  async originalLost(sessionId: string, positionSeconds: number, failedSourceGeneration?: number): Promise<OriginalLostResult> {
    if (sessionId.startsWith('local-')) {
      this.recover(sessionId);
      return 'superseded';
    }
    const run = this.run;
    const epoch = this.session.epoch;
    const current = this.box.get().playback;
    const before = current.plan;
    if (!run || this.recovering || !before || current.sessionId !== sessionId || current.phase !== 'playing') return 'superseded';
    const ownsRead = () => {
      const now = this.box.get().playback;
      return this.run === run && this.session.epoch === epoch && !this.recovering &&
        now.sessionId === sessionId && now.phase === 'playing' &&
        now.plan?.sourceGeneration === before.sourceGeneration && now.plan?.seekGeneration === before.seekGeneration;
    };
    try {
      const connection = await this.session.ready();
      if (!ownsRead()) return 'superseded';
      const snapshot = await connection.adapter.sessionSnapshot(sessionId);
      if (!ownsRead()) return 'superseded';
      if (snapshot.plan.sessionId !== sessionId) return 'gone';
      const raw = connection.plan(snapshot.plan);
      if (olderThanShown(raw, this.newestShown())) return 'superseded';
      let plan = this.withLocalTracks(raw);
      if (plan.state === 'ended' && !this.watch?.presented) {
        this.acceptServerEnd(raw);
        return 'superseded';
      }
      if (plan.sourceFailure === 'version_unavailable') {
        // The caller's position is where the viewer is, as a report there at the newest generations, the returned
        // plan's included; no published plan stands for a seek.
        const seconds = Math.max(0, positionSeconds);
        const shown = this.marks();
        const marks = { sourceGeneration: Math.max(shown.sourceGeneration, plan.sourceGeneration), seekGeneration: Math.max(shown.seekGeneration, plan.seekGeneration) };
        this.open.clear();
        this.offer({ ...marks, rank: REPORTED, seconds });
        this.lastPosition = { sessionId, seconds, ended: false };
        this.patch({ plan: { ...plan, positionSeconds: seconds }, phase: 'playing',
          versions: sessionVersionsOf(plan) ?? this.box.get().playback.versions });
        return 'version_unavailable';
      }
      if (plan.state === 'ended' || plan.sourceGeneration <= (failedSourceGeneration ?? before.sourceGeneration)) return 'gone';
      // A version taken (or owed its tracks) here brings its own tracks, not the previous version's local choices.
      plan = this.tookVersion(raw) ? raw : this.withLocalTracks(raw);
      // The reopened source is where playback is.
      this.taken(plan);
      this.expire(plan.sourceGeneration);
      this.lastPosition = { sessionId, seconds: plan.positionSeconds, ended: false };
      this.patch({ plan, phase: 'playing', error: '', errorCode: '', errorClass: '' });
      return 'reopened';
    } catch (error) {
      return ownsRead() && !this.failSessionRequest(sessionId, error) ? 'gone' : 'superseded';
    }
  }

  /**
   * Read the session's version list again (the viewer opened the quality menu). Only the list,
   * the current choice and the remembered choice change, in `versions`: never the plan, its
   * generations or the engine. One read at a time per session; a failed read keeps the list.
   */
  refreshVersions(sessionId: string): Promise<void> {
    const run = this.run;
    const current = this.box.get().playback;
    if (!run || this.recovering || !sessionId || current.sessionId !== sessionId || current.phase !== 'playing' || !current.plan?.versions?.length) return Promise.resolve();
    if (this.versionsRead?.run === run && this.versionsRead.sessionId === sessionId) return this.versionsRead.done;
    const read = { run, sessionId, done: Promise.resolve() };
    read.done = (async () => {
      try {
        const connection = await this.session.ready();
        const snapshot = await connection.adapter.sessionSnapshot(sessionId);
        if (this.run !== run || this.recovering || this.box.get().playback.sessionId !== sessionId) return;
        if (snapshot?.plan?.sessionId !== sessionId) return;
        const versions = sessionVersionsOf(snapshot.plan);
        if (versions) this.patch({ versions });
      } catch {
        // The menu keeps the list it has; the next open asks again.
      } finally {
        if (this.versionsRead === read) this.versionsRead = undefined;
      }
    })();
    this.versionsRead = read;
    return read.done;
  }

  /** An accepted retained seek could not be installed by the host. */
  publishedSeekRefused(sessionId: string, id: number): void {
    const fence = this.publishedSeekFence;
    if (fence?.plan.sessionId !== sessionId || fence.commandId !== id || fence.landed || fence.position === undefined) return;
    this.publishedSeekFence = undefined;
    const { plan } = this.box.get().playback;
    if (!plan || !sameSeekMedia(fence.plan, plan)) return;
    void this.command(sessionId, { kind: 'seek', positionSeconds: fence.position, sourceGeneration: plan.sourceGeneration,
      seekGeneration: plan.seekGeneration, idempotencyKey: this.session.key() });
  }

  /** The player's progress report. */
  async observe(sessionId: string, observation: V.PlayerObservation, clampedSeekId?: number): Promise<V.Ack> {
    if (sessionId.startsWith('local-')) {
      const { playback } = this.box.get();
      if (playback.sessionId === sessionId && !observation.error && observation.state !== 'buffering') {
        const ended = observation.state === 'ended';
        this.offer({ ...this.marks(), rank: REPORTED, seconds: observation.positionSeconds });
        this.lastPosition = { sessionId, seconds: observation.positionSeconds, ended };
        await this.checkpointDownload(observation.observedAt);
      }
      return { accepted: true };
    }
    const ended = observation.state === 'ended';
    const { plan } = this.box.get().playback;
    const fence = this.publishedSeekFence;
    if (fence?.plan.sessionId === sessionId) {
      if (sameSeekMedia(fence.plan, plan)) {
        if (fence.holds(observation, clampedSeekId)) return { accepted: true };
        if (observation.state !== 'buffering' || observation.error) fence.landed = true;
      } else this.publishedSeekFence = undefined;
    }
    if ((this.observationSequence?.sessionId === sessionId && this.observationSequence.final) ||
        (plan?.sessionId === sessionId && this.currentTailReport(plan)?.accepted)) return { accepted: true };
    // Disc playback and an authored menu can exchange the video surface.
    // A zero clock from that exchange is never a new resume position.
    if (this.discOwned && plan?.sessionId === sessionId && observation.positionSeconds === 0) return { accepted: true };
    // An early EOF can accompany a VM transition. If the server closes the feature, let the
    // disc owner probe VM state before treating it as a failure.
    if (ended && this.discOwned && (plan?.sessionId !== sessionId || !discReachedEnd(plan, observation, observation.positionSeconds))) return { accepted: true };
    if (plan?.sessionId === sessionId && (this.observationSequence?.sessionId !== sessionId ||
        observation.sequence > this.observationSequence.sequence)) {
      this.observationSequence = { sessionId, sequence: observation.sequence };
    }
    this.lastPosition = { sessionId, seconds: observation.positionSeconds, ended, generations: observation };
    const queue = () => {
      const active = this.box.get().playback.plan;
      if (active?.sessionId !== sessionId || !samePlaybackDelivery(active, observation) || ended || observation.error) return false;
      if (this.queuedObservation?.sessionId !== sessionId || observation.sequence >= this.queuedObservation.observation.sequence) {
        // A jump is told once: it must not go with a report that a newer one replaces.
        const seek = observation.seek ?? (this.queuedObservation?.sessionId === sessionId ? this.queuedObservation.observation.seek : undefined);
        this.queuedObservation = { sessionId, observation: seek ? { ...observation, seek } : observation };
      }
      return true;
    };
    if (this.bufferedRecovery && plan?.sessionId === sessionId && !ended && !observation.error) return { accepted: true };
    if (this.stall?.eventsDown && this.bufferedVod(sessionId) && queue()) return { accepted: true };
    // Known as in flight at once, so a stop issued right after (an advance, Stop) waits for it.
    const held = this.held.get(sessionId);
    const sent = (async () => {
      if (held?.owner && (await this.session.tokens(held.owner.connection))?.viewer.id !== held.owner.viewer) {
        throw new Error('Playback viewer changed');
      }
      const adapter = held?.adapter ?? (await this.session.ready()).adapter;
      try {
        const ack = await adapter.reportObservation(sessionId, observation);
        if (this.queuedObservation?.sessionId === sessionId && this.queuedObservation.observation.sequence <= observation.sequence) {
          this.queuedObservation = undefined;
        }
        return ack;
      } catch (error) {
        if (staleGeneration(error) && !ended && !observation.error) {
          const retry = await this.observationAfterTrackReload(sessionId, observation, error.detail.currentGenerations);
          if (retry) return adapter.reportObservation(sessionId, retry);
        }
        // Ether can retire the archive media before it publishes Go live's new generations.
        // An observation of that archive must not restart and stop the retuned session.
        if (error instanceof VelaError && (error.status === 404 || error.status === 410)) {
          const goLive = this.goLiveInFlight;
          if (goLive?.sessionId === sessionId && await goLive.result) return { accepted: true } as const;
          const current = this.box.get().playback.plan;
          if (current?.sessionId === sessionId && (current.sourceGeneration > observation.sourceGeneration
            || current.seekGeneration > observation.seekGeneration)) return { accepted: true } as const;
        }
        if (!serverAnswered(error) && this.bufferedVod(sessionId) && queue()) return { accepted: true } as const;
        // The control stream owns lost-session replacement. An observation returning 404 first
        // must not let the view tear down media that is still playing.
        if (sessionGone(error) && this.bufferedVod(sessionId)) return { accepted: true } as const;
        if (this.failSessionRequest(sessionId, error)) return { accepted: true } as const;
        throw error;
      }
    })();
    this.reporting = sent.catch(() => undefined);
    // A session may go on past the player's end (a multi-part title's next part): show its plan at once.
    if (ended) void sent.then(() => this.followNow?.(sessionId), () => undefined);
    return sent;
  }

  private async observationAfterTrackReload(sessionId: string, observation: V.PlayerObservation, current: V.Generations | undefined) {
    let from: V.Generations & { selectedPathId: string } = observation;
    for (const { before, command, reply } of this.observationReloads) {
      if (before.sessionId !== sessionId || from.selectedPathId !== before.selectedPathId ||
          from.sourceGeneration !== command.sourceGeneration || from.seekGeneration !== command.seekGeneration) continue;
      const after = await reply.catch(() => undefined);
      const file = fileOf(before);
      // A subtitle reload can replace the stream while keeping the source generation.
      if (!after || after.sessionId !== sessionId || !file || fileOf(after) !== file ||
          before.selectedVersionId !== after.selectedVersionId ||
          after.sourceGeneration < from.sourceGeneration || after.seekGeneration < from.seekGeneration ||
          (after.sourceGeneration === from.sourceGeneration && after.seekGeneration === from.seekGeneration)) continue;
      from = after;
      if (current && current.sourceGeneration === from.sourceGeneration && current.seekGeneration === from.seekGeneration) break;
    }
    const active = this.box.get().playback.plan;
    if (from === observation ||
        (current && (current.sourceGeneration !== from.sourceGeneration || current.seekGeneration !== from.seekGeneration)) ||
        (active && active.sessionId === sessionId && (active.sourceGeneration > from.sourceGeneration ||
          active.seekGeneration > from.seekGeneration))) return undefined;
    // Track IDs and playable ranges described the retired delivery. Keep the clock and sequence.
    return {
      positionSeconds: observation.positionSeconds, state: observation.state, sequence: observation.sequence,
      observedAt: observation.observedAt, playableRanges: [], idempotencyKey: this.session.key(),
      sourceGeneration: from.sourceGeneration, seekGeneration: from.seekGeneration, selectedPathId: from.selectedPathId,
    };
  }

  /** A disc transition can release the media session as soon as the VM receives its input. */
  async flushObservation(): Promise<void> {
    await this.reporting;
  }

  private reportStall(plan: V.PlaybackPlan, reason: string): Promise<V.Ack | undefined> {
    const { sessionId, sourceGeneration, seekGeneration, selectedPathId } = plan;
    const sequence = (this.observationSequence?.sessionId === sessionId ? this.observationSequence.sequence : 0) + 1;
    const sent = this.observe(sessionId, {
      idempotencyKey: `stall-${sessionId}-${sequence}`, sequence, observedAt: new Date().toISOString(),
      sourceGeneration, seekGeneration, selectedPathId, positionSeconds: plan.live
        ? this.stall?.marks?.position ?? plan.positionSeconds : this.restartAt(),
      state: 'buffering', playableRanges: [], error: { class: 'transient', message: reason },
    });
    this.observationSequence = { sessionId, sequence, final: true };
    // Give the observation a chance to reach the server before Stop, even if the request hangs.
    return this.reporting = new Promise(resolve => {
      const timer = setTimeout(resolve, 1000);
      void sent.catch(() => undefined).then(ack => { clearTimeout(timer); resolve(ack); });
    });
  }

  private clearLiveRecoveryNotice(sessionId: string, notice: string): void {
    setTimeout(() => {
      if (this.liveRecoveryNotice?.sessionId === sessionId) this.liveRecoveryNotice = undefined;
      const { playback } = this.box.get();
      if (playback.sessionId === sessionId && playback.error === notice) this.patch({ error: '' });
    }, 5000);
  }

  /** The plan on show (or `shown`, as the plan a recovery left), with the revision of a newer one of the same generations held
   * back for moving only the clock: later plans are ordered against what was heard, not what was drawn. */
  private newestShown(shown = this.box.get().playback.plan): V.PlaybackPlan | null {
    const ahead = this.clockAhead;
    if (!shown || !ahead || ahead.sessionId !== shown.sessionId || ahead.sourceGeneration !== shown.sourceGeneration
      || ahead.seekGeneration !== shown.seekGeneration || typeof ahead.revision !== 'number') return shown;
    return typeof shown.revision !== 'number' || ahead.revision > shown.revision ? { ...shown, revision: ahead.revision } : shown;
  }

  private outputNoted = '';
  /** Where the sound goes and what carries the film: once a session in the problem report's log, and at each change. */
  private noteOutput(sessionId: string, sound: string | undefined, connection: string | null | undefined): void {
    if (!sound && !connection) return;
    const next = `Sound output: ${sound ?? 'unknown'}, connection: ${connection ?? 'unknown'}`;
    if (sessionId + next === this.outputNoted) return;
    this.outputNoted = sessionId + next;
    this.diagnostics?.log('info', 'playback', next);
  }

  /** Records playback evidence and returns true when it starts a resolution fallback. */
  snapshot(snapshot: LiveObservation & StallSample & {
    duration?: number | null; audioTrackId?: string | null; subtitleTrackId?: string | null; timeshiftRecoveryEvicted?: boolean | null;
    backend?: string | null; droppedFrames?: number | null; totalFrames?: number | null; speed?: number; waiting?: boolean;
    directBody?: { bytes: number; bps: number; at: number };
    format?: { audioOut?: { route?: string } | null } | null;
    diagnostics?: { connection?: string | null };
    presentedFrames?: number;
    liveRecoverySeekable?: readonly { start: number; end: number }[];
  }, display?: { width?: number; height?: number }, livePictureBlocked = false): boolean | undefined {
    const current = this.box.get().playback;
    if (snapshot.sessionId !== current.sessionId || (this.recovering && !this.bufferedRecovery)) return;
    this.noteOutput(current.sessionId, snapshot.format?.audioOut?.route, snapshot.diagnostics?.connection);
    const presenting = snapshot.seekTarget == null && (snapshot.state === 'playing' || snapshot.state === 'paused');
    // A report is at the generations it gives, a missing one at the newest the session has. One behind those
    // (a late report from before an accepted seek or a version) is not the viewer's place; one ahead of the
    // plan is newer than a reply the store has heard.
    const plan = current.plan;
    const marks = this.marks();
    const at = { sourceGeneration: snapshot.sourceGeneration ?? marks.sourceGeneration, seekGeneration: snapshot.seekGeneration ?? marks.seekGeneration };
    const stale = at.sourceGeneration < marks.sourceGeneration || at.seekGeneration < marks.seekGeneration;
    // Readiness can precede the first frame. Keep the fact through reloads, seeks and reattaching the same session.
    const audioOutput = plan?.media === 'audio' || snapshot.audioOnlyOutput ||
      (current.target?.kind === 'title' && current.target.audio);
    if (!stale) {
      if (audioOutput) {
        const { clock, advanced } = audioClockProgress(this.audioClock, { ...snapshot, ...at });
        this.audioClock = clock;
        this.audioPresented ||= advanced;
        snapshot = { ...snapshot, audioPresented: snapshot.audioPresented === true || this.audioPresented };
      } else {
        this.audioClock = undefined;
      }
    }
    const hasPresented = mediaPresented(snapshot) === true;
    if (plan && !stale && this.watch?.session === snapshot.sessionId && hasPresented) {
      this.handoffUntil = 0;
      this.watch.presented = true;
      this.watch.sessionPresented = true;
      this.watch.sessionPicture ||= snapshot.videoPresented === true && !audioOutput;
      this.watch.presentedSource = at.sourceGeneration;
    }
    if (presenting && !stale) {
      this.lastPresentation = { sourceGeneration: at.sourceGeneration, paused: snapshot.state === 'paused' };
    }
    const seconds = knownPlaybackDuration(snapshot.duration ?? undefined);
    if (presenting && !stale && seconds !== undefined && plan && (plan.titleId || plan.extraId) && !plan.sourceFailure &&
        snapshot.sourceGeneration === plan.sourceGeneration && snapshot.seekGeneration === plan.seekGeneration) {
      const held = this.held.get(plan.sessionId);
      if (held) held.runtime = { sourceGeneration: plan.sourceGeneration, seconds };
    }
    // An engine (re)loading a source reports a reset clock of zero before it presents: not the viewer's place.
    // Nor, after the restart position followed a seek, a version or a reopen, is a report at its generations
    // before the engine presents it (an old clock while it loads, buffers or seeks).
    const settling = (!presenting || this.replacementPending) && this.settling?.sourceGeneration === at.sourceGeneration && this.settling.seekGeneration === at.seekGeneration;
    const awaitingPresentation = mediaPresented(snapshot) === false && !this.watch?.sessionPresented;
    // Some hosts publish the optimistic seek position until their renderer settles.
    if (snapshot.seekTarget == null && snapshot.position !== undefined && !stale && !settling && !awaitingPresentation && (snapshot.position > 0 || presenting)) {
      // Until the player presents at these generations, a report there that does not present ranks below a seek's
      // answer at them; once it has, later ones advance the clock as any report.
      const shown = presenting || (this.settled.rank === REPORTED &&
        this.settled.sourceGeneration === at.sourceGeneration && this.settled.seekGeneration === at.seekGeneration);
      this.offer({ ...at, rank: shown ? REPORTED : UNPRESENTED, seconds: snapshot.position });
    }
    if (snapshot.timeshiftRecoveryEvicted && plan?.live?.timeshift
      && current.timeshiftRecovery?.sessionId === plan.sessionId && current.timeshiftRecovery.seekGeneration === plan.seekGeneration
      && snapshot.sourceGeneration === plan.sourceGeneration && snapshot.seekGeneration === plan.seekGeneration) {
      const notice = msg('catchUp.recoveredLive');
      this.liveTransportIntent = { sessionId: plan.sessionId, atLive: true };
      this.liveRecoveryNotice = { sessionId: plan.sessionId, text: notice };
      this.pendingTimeshiftRecovery = undefined;
      this.patch({ error: notice, timeshiftRecovery: undefined });
      this.clearLiveRecoveryNotice(plan.sessionId, notice);
    }
    if ((plan?.catchUp || plan?.live?.timeshift) && snapshot.state !== 'loading' && snapshot.state !== 'idle' && snapshot.state !== 'failed'
      && snapshot.seekTarget == null && snapshot.position !== undefined && Number.isFinite(snapshot.position)
      && snapshot.sourceGeneration === plan.sourceGeneration && snapshot.seekGeneration === plan.seekGeneration) {
      this.liveCursor = { sessionId: plan.sessionId, sourceGeneration: plan.sourceGeneration,
        seekGeneration: plan.seekGeneration, seconds: snapshot.position };
    }
    // A report from the session's previous source (queued before the plan moved on) names that
    // source's tracks: the last choice made on the current one stands. So does one on this source that still
    // shows what was there before a command whose choice was recorded, until the player shows something else.
    const echo = (kind: 'audio' | 'subtitle', id: string | null) => {
      const before = this.echoes[kind];
      if (before && this.echoedOn(before, current.plan) && before.from.has(id)) return true;
      this.echoes[kind] = undefined;
      return false;
    };
    // A choice the player shows on the source a report recorded a pick's on, or on the source a plan that confirmed the pick moved
    // to, is no longer that pick's to record. A report that did not record it (one while buffering) only showed it. On a later source
    // than the one a report recorded it on (a reopen), the first selection shown is that file's own: only another one after it there
    // is the viewer's.
    const generation = snapshot.sourceGeneration ?? current.plan?.sourceGeneration;
    const leave = (kind: 'audio' | 'subtitle', id: string | null) => {
      for (const pick of this.picks) {
        const asked = kind === 'audio' ? pick.command.audioTrackId : pick.command.subtitleTrackId;
        const confirmed = pick.confirmed[kind], recorded = pick.recorded[kind], first = pick.first[kind];
        const later = recorded !== undefined && generation !== undefined && generation > recorded;
        if (later && !(first && first.sourceGeneration >= generation)) pick.first[kind] = { id, sourceGeneration: generation };
        const shown = (recorded !== undefined && (generation === undefined || generation <= recorded))
          || (later && first?.sourceGeneration === generation && first.id !== id)
          || (confirmed !== undefined && confirmed > pick.at.sourceGeneration && generation !== undefined && generation >= confirmed);
        if (shown && asked !== undefined && asked !== id) pick.left[kind] = true;
        // Shown, also while buffering, and then another selection on a plan newer than it was sent on (a reopen, a seek): that plan.
        const newer = !!current.plan && (current.plan.sourceGeneration > pick.at.sourceGeneration || current.plan.seekGeneration > pick.at.seekGeneration);
        if (pick.before.reported[kind] && !pick.waiting && newer && asked !== undefined && asked !== id) pick.passed[kind] = current.plan!;
      }
    };
    // A playing or paused report of a pick's choice records it for that pick, on the report's source (a buffering one only shows it).
    const record = (kind: 'audio' | 'subtitle', id: string | null) => {
      for (const pick of this.picks) {
        if ((kind === 'audio' ? pick.command.audioTrackId : pick.command.subtitleTrackId) === id) pick.recorded[kind] = generation ?? pick.at.sourceGeneration;
      }
    };
    // A report behind the newest generations the session has shown or has evidence at (an older source, or a seek
    // since accepted on the same one) names tracks the player has since left; one without generations is at the newest.
    const onSource = snapshot.sourceGeneration === undefined || snapshot.sourceGeneration === current.plan?.sourceGeneration;
    if (!this.localTracks && (snapshot.state === 'playing' || snapshot.state === 'paused' || snapshot.state === 'buffering') && onSource && !stale) {
      // The player showed a pending command's choice, also while buffering: once recorded, a report of what was there before it
      // is a newer change; shown once it was recorded, it ends the hold on such reports. Only a playing or paused report records
      // the choice itself (`record`).
      for (const pick of this.picks) {
        if (snapshot.audioTrackId && pick.command.audioTrackId === snapshot.audioTrackId) pick.before.reported.audio = true;
        if (snapshot.subtitleTrackId !== undefined && pick.command.subtitleTrackId === snapshot.subtitleTrackId) pick.before.reported.subtitle = true;
      }
      if (snapshot.audioTrackId && this.echoes.audio?.to === snapshot.audioTrackId && this.echoedOn(this.echoes.audio, current.plan)) this.echoes.audio = undefined;
      if (snapshot.subtitleTrackId !== undefined && this.echoes.subtitle?.to === snapshot.subtitleTrackId
        && this.echoedOn(this.echoes.subtitle, current.plan)) this.echoes.subtitle = undefined;
    }
    // Reports showing an outstanding older pick across a reopen can lag a
    // newer pick the session already confirmed. They carry the older order.
    const superseded = (kind: 'audio' | 'subtitle', id: string | null) => this.picks.some(pick =>
      pick.number < this.applied[kind] && generation !== undefined && generation > pick.at.sourceGeneration
      && this.stillOn(pick.sent, current.plan) && (kind === 'audio' ? pick.command.audioTrackId : pick.command.subtitleTrackId) === id);
    if (!this.localTracks && presenting && onSource && !stale) {
      if (snapshot.audioTrackId && !superseded('audio', snapshot.audioTrackId) && !echo('audio', snapshot.audioTrackId)) {
        this.trackReports.audio = ++this.tracksSent;
        leave('audio', snapshot.audioTrackId);
        record('audio', snapshot.audioTrackId);
        this.audio = snapshot.audioTrackId;
        this.audioChoice = trackChoice(current.plan, current.plan?.audioTracks, this.audio);
      }
      if (snapshot.subtitleTrackId !== undefined && !superseded('subtitle', snapshot.subtitleTrackId) && !echo('subtitle', snapshot.subtitleTrackId)) {
        this.trackReports.subtitle = ++this.tracksSent;
        leave('subtitle', snapshot.subtitleTrackId);
        // Off is the viewer's once a subtitle was on this source: reported, or before any report selected by the plan.
        // A report supersedes the choice; none on a source that selected none leaves no choice.
        const before = this.subtitleReported !== undefined ? this.subtitleReported : current.plan?.selectedSubtitleTrackId ?? null;
        this.subtitleOff = snapshot.subtitleTrackId === null && (this.subtitleOff || before !== null);
        // An Off that only repeats what was there is no report of a pick of Off.
        if (snapshot.subtitleTrackId !== null || before !== null) record('subtitle', snapshot.subtitleTrackId);
        this.subtitleReported = snapshot.subtitleTrackId;
        this.subtitle = snapshot.subtitleTrackId;
        this.subtitleChoice = trackChoice(current.plan, current.plan?.subtitleTracks, this.subtitle ?? undefined);
      }
    }
    const delivery = this.opening;
    if (!stale && plan && delivery?.direct && delivery.sessionId === plan.sessionId && directFile(plan) &&
        at.sourceGeneration === plan.sourceGeneration && at.seekGeneration === plan.seekGeneration) {
      const now = Date.now();
      if (delivery.sourceGeneration !== at.sourceGeneration || delivery.seekGeneration !== at.seekGeneration || snapshot.seekTarget != null) {
        delivery.sourceGeneration = at.sourceGeneration;
        delivery.seekGeneration = at.seekGeneration;
        delivery.direct = { watch: deliveryWatch(), since: now };
        delivery.observed = undefined;
      }
      const direct = delivery.direct;
      direct.watch = heardDelivery(direct.watch, { ...snapshot, ...at, loadProgress: snapshot.receivedMediaBytes }, now);
      const body = snapshot.directBody;
      const newBody = body && body.at >= direct.since && body.at <= now && now - body.at <= 15_000 &&
        body.at !== direct.lastBodyAt && snapshot.seekTarget == null &&
        (snapshot.state === 'playing' || snapshot.state === 'buffering') ? body : undefined;
      if (newBody) direct.lastBodyAt = newBody.at;
      const sample = newBody ?? measuredDeliveryBody(direct.watch, now);
      if (sample && sample.bytes >= adaptiveVod.firstUpgradeMinBodyBytes && Number.isFinite(sample.bps) &&
          sample.bps > 0 && sample.bps <= 10_000_000_000 &&
          (newBody || sample.bytes !== delivery.observed?.bytes || sample.bps !== delivery.observed.bps)) {
        direct.measured = { bps: sample.bps, at: now };
        this.saveDeliveryBody(delivery, sample);
      }
    }
    if (!stale && plan?.live && snapshot.sessionId && current.phase === 'playing' &&
        this.checkLivePicture(plan, snapshot, livePictureBlocked, at)) return;
    if (this.stall && !stale && snapshot.sessionId && current.phase === 'playing') {
      // A replacement's advancing startup clock cannot replenish its restart budget.
      const sample = this.replacementPending ? { ...snapshot, videoPresented: false, audioPresented: false } : snapshot;
      this.stall = heardEngine(this.stall, sample, Date.now());
      if (this.watch?.session === snapshot.sessionId) this.watch.restarts = this.stall.attempt;
      if (!this.bufferedRecovery) this.armWatchdog(snapshot.sessionId);
    }
    const live = liveStatus(snapshot);
    if (JSON.stringify(live) !== JSON.stringify(current.live)) this.patch({ live });

    if (stale || !plan || at.sourceGeneration !== plan.sourceGeneration || at.seekGeneration !== plan.seekGeneration) return;
    // MSE can present an older queued rendition while adaptive VOD is already
    // loading another. Frame counts alone must not restart it on a capped plan.
    const eligible = !this.resolutionFallback && !(snapshot.backend === 'mse' && adaptiveVodPolicy(plan)) &&
      snapshot.droppedFrames != null && snapshot.totalFrames != null && !audioOutput &&
      this.canReduceResolution(current, plan) && !this.replacementPending && !snapshot.waiting &&
      snapshot.state === 'playing' && snapshot.seekTarget == null && snapshot.videoPresented !== false &&
      (snapshot.speed === undefined || snapshot.speed === 1);
    if (eligible && (!display?.width || !display.height)) display = this.session.playbackScreenSize?.();
    const limit = this.frameDrops.observe(
      `${plan.sessionId}/${at.sourceGeneration}/${at.seekGeneration}/${display?.width}x${display?.height}/${snapshot.video?.width}x${snapshot.video?.height}`,
      display, snapshot.video ?? undefined, eligible, snapshot.position ?? NaN, snapshot.droppedFrames, snapshot.totalFrames, Date.now());
    return limit ? this.recover(plan.sessionId, `sustained dropped frames (${snapshot.droppedFrames} of ${snapshot.totalFrames}, ${snapshot.video?.width ?? '?'}x${snapshot.video?.height ?? '?'}, ${Math.round(snapshot.bufferAheadSeconds ?? 0)} s ready)`, undefined, false, undefined, undefined, false, limit) : undefined;
  }

  private canReduceResolution({ target, phase, versions }: PlaybackState, plan: V.PlaybackPlan): boolean {
    const remembered = plan.rememberedChoice?.active || (versions?.sessionId === plan.sessionId &&
      versions.sourceGeneration >= plan.sourceGeneration && versions.rememberedChoice?.active);
    return phase === 'playing' && this.held.has(plan.sessionId) && !this.externalId && !this.discOwned &&
      !plan.sessionId.startsWith('local-') && !plan.live && !plan.catchUp && !plan.sourceFailure &&
      plan.purpose !== 'preview' && plan.media !== 'audio' &&
      target?.kind === 'title' && !target.audio && !target.versionId && !target.mediaSourceId &&
      !this.explicitQuality && !this.fixedQuality && !remembered && !this.session.client.maxBitrate &&
      !this.viewerSwitchPending(plan.sessionId) && !this.versionSwitchPending(plan.sessionId) && this.seeking.size === 0;
  }

  private bufferedStall(current: PlaybackState): boolean {
    const { plan } = current;
    const stall = this.stall;
    const marks = stall?.marks;
    if (!plan || !stall || !marks || stall.eventsDown || marks.seekTarget !== null || marks.audioOnlyOutput ||
        (marks.sourceGeneration ?? plan.sourceGeneration) !== plan.sourceGeneration ||
        (marks.seekGeneration ?? plan.seekGeneration) !== plan.seekGeneration ||
        !this.canReduceResolution(current, plan)) return false;
    // Require a few seconds at the playhead, beyond a transient underflow. A restart of a
    // buffered stall can fail before demuxing enough to report any playable time.
    return (Number.isFinite(marks.ahead) && marks.ahead >= 3) ||
      (this.watch?.restartedBufferedStall === true && stall.unpresentedSince !== null &&
        !this.watch.sessionPresented && marks.mediaArrived === true);
  }

  /**
   * Gapless audio: ask for `target`'s plan ahead of time while the current session plays on. Nothing
   * in state changes and nothing follows it: the caller `adopt`s it when its engine moves on to it,
   * or `release`s it. Null when the server prepares rather than plans or the sign-in changed meanwhile.
   */
  async prepare(target: Extract<PlaybackTarget, { kind: 'title' }>): Promise<V.PlaybackPlan | null> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready();
    await this.session.negotiate(connection.adapter);
    const client = target.audio ? this.session.audioClient : this.session.client;
    const reply = await connection.adapter.startPlayback({
      titleId: target.id,
      ...(target.positionSeconds !== undefined ? { positionSeconds: target.positionSeconds } : {}),
      ...(target.context && this.session.features?.playContexts?.available ? { context: target.context } : {}),
      // A server with queued sessions keeps the playing one until this one is first observed playing.
      ...(this.queuedPlayback ? { queued: true } : {}),
      client,
      idempotencyKey: `prepare-title-${target.id}-${randomId()}`,
    });
    if (!('sessionId' in reply)) return null;
    const plan = connection.plan(reply as V.PlaybackPlan);
    if (this.deadSession(plan)) return null;
    this.hold(connection.adapter, plan, client);
    if (epoch !== this.session.epoch) { this.release(plan); return null; }
    return plan;
  }

  private reminderChannel?: { key: string; channelId: string; plan: V.PlaybackPlan; timer: ReturnType<typeof setTimeout> };

  /** Prepare one accepted reminder while leaving the current picture and its playhead in place. */
  async stageReminderChannel(channelId: string): Promise<string | undefined> {
    const epoch = this.session.epoch;
    const previous = this.box.get().playback.plan?.sessionId;
    const connection = await this.session.ready();
    await this.session.negotiate(connection.adapter);
    const tokens = await this.session.tokens(connection);
    if (!tokens || epoch !== this.session.epoch || !this.viewerVisible) return;
    const client = this.session.client;
    const reply = await connection.adapter.startPlayback({
      channelId, client, ...(this.queuedPlayback ? { queued: true } : {}),
      idempotencyKey: `reminder-channel-${randomId()}`,
    });
    if (!('sessionId' in reply)) return;
    const plan = connection.plan(reply as V.PlaybackPlan);
    if (this.deadSession(plan)) return;
    const target = { kind: 'channel', id: channelId } as const;
    this.hold(connection.adapter, plan, client, { connection, viewer: tokens.viewer.id });
    if (epoch !== this.session.epoch || !this.viewerVisible || previous !== this.box.get().playback.plan?.sessionId ||
        plan.sourceFailure || !plan.paths.some(path => path.id === plan.selectedPathId)) {
      void this.finish(plan, target, 'starting', undefined, Promise.resolve(undefined));
      return;
    }
    this.releaseReminderChannel();
    const key = randomId();
    this.reminderChannel = { key, channelId, plan, timer: setTimeout(() => this.releaseReminderChannel(), 10_000) };
    return key;
  }

  /** The destination takes the confirmed tune exactly once, using the ordinary watch handoff. */
  takeReminderChannel(channelId: string, key: string): boolean {
    const staged = this.reminderChannel;
    if (!staged || staged.key !== key || staged.channelId !== channelId) return false;
    this.reminderChannel = undefined;
    clearTimeout(staged.timer);
    this.adopt({ kind: 'channel', id: channelId }, staged.plan);
    return true;
  }

  private releaseReminderChannel(): void {
    const staged = this.reminderChannel;
    if (!staged) return;
    this.reminderChannel = undefined;
    clearTimeout(staged.timer);
    void this.finish(staged.plan, { kind: 'channel', id: staged.channelId }, 'starting', undefined, Promise.resolve(undefined));
  }

  /** Whether opening the next audio item may have retired the one still playing. */
  onAudioHandover(active: (sessionId: string) => boolean): void {
    this.audioHandover = active;
  }

  /** The server opens a prepared plan beside the playing session (features.queuedPlayback): asking for
   * it early ends nothing. Without it a server may end the device's playing session (Ether did). */
  get queuedPlayback(): boolean { return !!this.session.features?.queuedPlayback?.available; }
  /** Seconds a superseded queued session keeps serving after its successor takes over (0: none), so
   * two may overlap in a crossfade (features.queuedPlayback.handoverSeconds). */
  get handoverSeconds(): number {
    const seconds = this.session.features?.queuedPlayback?.handoverSeconds;
    return this.queuedPlayback && typeof seconds === 'number' && seconds > 0 ? seconds : 0;
  }

  /** Give back a prepared plan that will not play: the server releases its session. */
  release(plan: V.PlaybackPlan): void {
    this.stopped(plan.sessionId);
    void (async () => {
      const connection = await this.session.ready();
      await connection.adapter.command(plan.sessionId, { kind: 'stop', sourceGeneration: plan.sourceGeneration,
        seekGeneration: plan.seekGeneration, idempotencyKey: `release-${plan.sessionId}` });
    })().catch(() => undefined).finally(() => this.held.delete(plan.sessionId));
  }

  /**
   * Make a prepared plan the playing one (the engine moved on to it, or the viewer skipped to it).
   * An accepted end report retires the old audio session. A skip or an unreported end still
   * needs an explicit stop. For a crossfade, `finishAfterMs` lets the old session play out
   * within the server's handover before that stop.
   */
  adopt(target: PlaybackTarget, plan: V.PlaybackPlan, options: { finishAfterMs?: number } = {}): void {
    const previous = this.box.get().playback;
    const old = previous.plan ?? this.abandoned;
    const last = old && this.lastPosition?.sessionId === old.sessionId ? this.lastPosition : undefined;
    const reported = this.reporting;
    this.end();
    const run = {};
    this.run = run;
    this.sdrTitle = undefined;
    this.established = true;
    this.watch = { target: watchOf(target), session: plan.sessionId, restarts: 0 };
    this.begin(plan);
    this.patch({ ...initialPlayback, phase: 'playing', target, plan, sessionId: plan.sessionId });
    this.snapshot({ sessionId: plan.sessionId, live: null, position: plan.positionSeconds ?? 0, state: 'loading' });
    void this.session.ready().then(connection => { if (this.run === run) this.followSession(run, connection, plan.sessionId); }, () => undefined);
    if (old && old.sessionId !== plan.sessionId && (old.state !== 'ended' || this.held.get(old.sessionId)?.deferredWatch)) {
      const finish = () => void this.finish(old, previous.target, previous.phase, last, reported, true);
      if (options.finishAfterMs && options.finishAfterMs > 0) setTimeout(finish, options.finishAfterMs);
      else finish();
    }
  }

  /** Persist the latest local position before the app is suspended or the view closes. */
  checkpointDownload(observedAt?: string): Promise<void> | undefined {
    const { sessionId, plan } = this.box.get().playback;
    if (!sessionId.startsWith('local-') || !plan?.titleId || this.lastPosition?.sessionId !== sessionId) return;
    return this.downloads?.recordProgress({
      titleId: plan.titleId,
      positionSeconds: this.restartAt(),
      durationSeconds: plan.durationSeconds,
      completed: this.lastPosition.ended,
      observedAt,
    });
  }

  /** Stop playing: the server releases the session at the plan's generations. */
  async stop(options?: { completeEpisode: string }): Promise<void> {
    const { target, phase } = this.box.get().playback;
    const plan = this.box.get().playback.plan ?? this.abandoned;
    const last = plan && this.lastPosition?.sessionId === plan.sessionId ? this.lastPosition : undefined;
    const checkpoint = this.checkpointDownload()?.catch(() => {});
    this.end();
    this.watch = undefined;
    this.box.update('playback', () => initialPlayback);
    if (plan?.sessionId.startsWith('local-')) {
      await checkpoint;
      void this.downloads?.replayProgress();
      return;
    }
    if (!plan) return;
    const completed = !!options && !plan.extraId && target?.kind === 'title' && plan.titleId === options.completeEpisode;
    if (plan.state === 'ended' && !completed && !this.held.get(plan.sessionId)?.deferredWatch) {
      this.held.delete(plan.sessionId);
      await this.flushObservation();
      return;
    }
    await this.finish(plan, target, phase, last, this.reporting, false, completed);
  }

  /** The watch surface can seek and reopen the currently mounted player. */
  onLivePictureRecovery(sessionId: string, run: (action: LivePictureAction) => void): () => void {
    const host = { sessionId, run };
    this.livePictureHost = host;
    return () => {
      if (this.livePictureHost !== host) return;
      this.livePictureHost = undefined;
      this.watch?.livePicture?.suspend();
    };
  }

  private checkLivePicture(plan: V.PlaybackPlan, snapshot: Parameters<Playback['snapshot']>[0], blocked: boolean,
    at: V.Generations): boolean {
    const host = this.livePictureHost;
    if (!host || host.sessionId !== plan.sessionId || this.watch?.session !== plan.sessionId ||
        this.discOwned || snapshot.audioOnlyOutput || !hasLivePictureRecovery(plan)) return false;
    const picture = this.watch.livePicture ??= new FrozenLivePicture();
    const now = Date.now();
    this.livePictureReportedAt = now;
    const transport = this.liveTransportIntent;
    const action = picture.report({ ...plan, ...at }, snapshot, now, {
      blocked: blocked || !this.viewerVisible || this.recovering ||
        this.channelView?.id === plan.channelId && this.channelView?.open === false ||
        this.pendingLiveTransport?.sessionId === plan.sessionId || this.viewerSwitchPending(plan.sessionId),
      rewound: transport?.sessionId === plan.sessionId ? !transport.atLive : undefined,
    });
    if (this.frozenReconnect === picture) {
      const healthy = !picture.replacing && !picture.retrying && action?.step !== 'lost';
      if (healthy) {
        this.silentSource.cancel();
        this.frozenReconnect = undefined;
      }
      // The message covers the picture, so it goes as soon as that moves. The retry budget is kept until it is healthy.
      // A paused picture stands because the viewer stopped it: the player's own controls must stay in reach.
      const shown = !!this.box.get().playback.reconnectingPicture;
      const reconnectingPicture = !healthy && !picture.paused && (shown ? !picture.moving(now) : picture.standing(now));
      if (reconnectingPicture !== shown) this.patch({ reconnectingPicture });
    }
    return action ? this.applyLivePicture(plan, action) : false;
  }

  private applyLivePicture(plan: V.PlaybackPlan, action: LivePictureAction): boolean {
    const { step, position } = action;
    this.diagnostics?.log('warn', 'playback', livePictureDiagnostic(action));
    if ((step === 'replace' || step === 'lost') && this.startFrozenPicture(plan, action)) return true;
    if (step === 'lost') {
      this.interrupt();
      return true;
    }
    if (step === 'replace') {
      if (action.rewound) this.liveTransportIntent = { sessionId: plan.sessionId, atLive: false };
      this.recover(plan.sessionId, FROZEN_LIVE_REASON, position);
      return true;
    }
    this.livePictureHost?.run(action);
    return false;
  }

  private startFrozenPicture(plan: V.PlaybackPlan, action: LivePictureAction): boolean {
    const { target } = this.box.get().playback;
    const picture = this.watch?.livePicture;
    const run = this.run;
    if (target?.kind !== 'channel' && target?.kind !== 'programme' || !picture || !run || this.discOwned) return false;
    if (this.frozenReconnect === picture) {
      this.continueFrozenPicture(plan);
      return true;
    }
    this.frozenReconnect = picture;
    const restart = liveRestart(target, plan, action.position, !action.rewound);
    this.patch({ reconnectingPicture: true });
    this.silentSource.start(async silentSource => {
      const current = this.box.get().playback.plan ?? this.abandoned;
      if (!silentSource.canSend()) return;
      if (picture.paused || current?.state === 'paused' || current?.live?.interruption || picture.recoveringPresentation(Date.now())) {
        silentSource.defer(LIVE_PICTURE_REPORT_GRACE_MS);
        return;
      }
      this.recovering = true;
      this.follow?.abort();
      if (current && !await this.stopRecoveryPlan(run, current, undefined, () => silentSource.active() && silentSource.canSend())) {
        if (this.run === run) {
          this.recovering = false;
          void this.session.ready().then(connection => {
            if (silentSource.active() && this.box.get().playback.plan?.sessionId === current.sessionId) {
              this.followSession(run, connection, current.sessionId);
            }
          }).catch(() => {});
        }
        return;
      }
      if (!silentSource.active() || this.run !== run) return;
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
      this.abandoned = null;
      this.patch({ phase: 'preparing', plan: null, versions: null });
      await this.request({ run, target: restart?.target ?? target, liveResume: restart?.resume,
        key: `picture-reconnect-${randomId()}`, frozenLive: true, silentSource }, 0, 0);
    }, error => this.giveUp(false, '', undefined, error && startRefusal(error, '')), { bounded: true });
    return true;
  }

  private continueFrozenPicture(plan: V.PlaybackPlan): void {
    if (!this.viewerVisible && plan.state !== 'ended') return;
    this.frozenReconnect?.waitForRecovery();
    if (plan.state === 'ended') {
      this.held.delete(plan.sessionId);
      this.abandoned = plan;
      this.follow?.abort();
      this.patch({ phase: 'preparing', plan: null });
    }
    this.silentSource.retry();
  }

  /** Try again spends a viewer-requested tune, even after automatic replacements run out. */
  retryFrozenPicture(): boolean {
    if (!this.frozenReconnect) return false;
    this.frozenReconnect.suspend();
    this.frozenReconnect.paused = false;
    this.silentSource.retry(true);
    return true;
  }

  /** The current player can reopen its active source without asking for a new session. */
  onSourceRetry(sessionId: string, run: () => void): () => void {
    const retry = { sessionId, run };
    this.retrySource = retry;
    return () => { if (this.retrySource === retry) this.retrySource = undefined; };
  }

  private tailEndAt(watch: StallWatch, plan: V.PlaybackPlan | null): number | null {
    if (!plan?.titleId || plan.live || plan.catchUp || plan.extraId || plan.media === 'audio' || this.discOwned ||
        plan.state === 'ended' || plan.sourceFailure || [...this.seeking].some(seek => this.owns(seek)) ||
        watch.marks?.generations !== `${plan.sourceGeneration}:${plan.seekGeneration}`) return null;
    return tailDeadline(watch, knownPlaybackDuration(plan.durationSeconds) ?? this.releaseDuration(plan));
  }

  private currentTailReport(plan: V.PlaybackPlan | null) {
    const report = this.tailReport;
    return report && plan?.sessionId === report.plan.sessionId && plan.sourceGeneration === report.plan.sourceGeneration &&
      plan.seekGeneration === report.plan.seekGeneration ? report : undefined;
  }

  private reportTailEnd(plan: V.PlaybackPlan, positionSeconds: number): void {
    const { sessionId, sourceGeneration, seekGeneration, selectedPathId } = plan;
    const previous = this.currentTailReport(plan);
    const sequence = (this.observationSequence?.sessionId === sessionId ? this.observationSequence.sequence : 0) + 1;
    const observation: V.PlayerObservation = previous?.observation.sequence === sequence - 1 ? previous.observation : {
      idempotencyKey: `tail-${sessionId}-${sequence}`, sequence, observedAt: new Date().toISOString(),
      sourceGeneration, seekGeneration, selectedPathId, positionSeconds, state: 'ended', playableRanges: [],
    };
    const report: NonNullable<Playback['tailReport']> = { plan, observation, attempts: (previous?.attempts ?? 0) + 1 };
    this.tailReport = report;
    const last = this.lastPosition;
    const sent = this.observe(sessionId, observation);
    const attempted = this.lastPosition;
    void sent.then(() => {
      report.accepted = true;
    }, error => {
      if (this.lastPosition === attempted) this.lastPosition = last;
      report.retryAt = Date.now() + 1_000;
      console.warn(`Playback end observation not delivered: ${String(error)}`);
      this.diagnostics?.log('warn', 'playback', 'Playback end observation not delivered');
      if (this.currentTailReport(this.box.get().playback.plan) === report) this.armWatchdog(sessionId);
    });
  }

  private tailReportAt(watch: StallWatch, plan: V.PlaybackPlan | null): number | null {
    const tail = this.tailEndAt(watch, plan);
    if (tail === null) return null;
    const report = this.currentTailReport(plan);
    if (!report) return tail;
    if (report.retryAt === undefined) return Infinity;
    // One retry, then give the ordinary stall watchdog the session back.
    return report.attempts < 2 ? Math.max(tail, report.retryAt) : null;
  }

  /** What a video start declares: the player's capabilities, without HDR for the restarts of a title whose
   * HDR server stream did not start (an Apple TV output that may not take it). */
  private async videoClient(sampleOutput = true): Promise<V.ClientCapabilities> {
    const restartingInSDR = this.sdrTitle !== undefined && this.sdrTitle === this.watch?.target;
    const output = sampleOutput && !restartingInSDR ? await this.session.playbackHDROutput() : undefined;
    const client = this.session.client;
    return restartingInSDR || output === 'sdrRefused' ? withoutHDR(client) : client;
  }

  private canRecoverHDR(plan: V.PlaybackPlan): boolean {
    return this.session.reportsHDROutput && this.watch?.session === plan.sessionId &&
      this.sdrTitle === undefined && !this.sourcePresented(plan) && !this.discOwned &&
      this.goLiveInFlight?.sessionId !== plan.sessionId && !this.fixedQuality &&
      !!this.held.get(plan.sessionId)?.declaredHDR &&
      intendsHDRDelivery(plan.paths?.find(path => path.id === plan.selectedPathId));
  }

  private viewerSwitchPending(sessionId: string): boolean {
    return [...this.pathSwitches].some(switching => switching.sessionId === sessionId);
  }

  private canSampleHDR(plan: V.PlaybackPlan): boolean {
    const { target } = this.box.get().playback;
    return this.canRecoverHDR(plan) && !this.viewerSwitchPending(plan.sessionId) &&
      !this.versionSwitchPending(plan.sessionId) &&
      !(this.versionRecovery?.sessionId === plan.sessionId && !this.versionRecovery.signal.aborted) &&
      !(target?.kind === 'title' && (target.versionId || target.mediaSourceId));
  }

  private versionSwitchPending(sessionId: string): boolean {
    return this.switches.some(switching => switching.sessionId === sessionId && switching.inFlight);
  }

  private matchesRefusal(plan: V.PlaybackPlan, fact: DisplayRefusal): boolean {
    return fact.hasSource && fact.eligible && fact.switching === false &&
      (fact.code === -11868 || fact.code === -11848) && plan.sessionId === fact.sessionId &&
      plan.revision === fact.revision && plan.selectedPathId === fact.pathId &&
      plan.sourceGeneration === fact.sourceGeneration && plan.seekGeneration === fact.seekGeneration &&
      !this.sourcePresented(plan);
  }

  private finishDeferredRefusal(sessionId: string): void {
    const fact = this.deferredRefusals.get(sessionId);
    if (!fact || this.viewerSwitchPending(sessionId)) return;
    this.deferredRefusals.delete(sessionId);
    const { plan } = this.box.get().playback;
    if (plan && this.matchesRefusal(plan, fact) && !this.recoverDecoder(fact)) {
      this.recover(sessionId, 'playback failed during the quality change');
    }
  }

  /** Keep native path recovery. Only its terminal decoder error or an adaptive restart can use SDR. */
  recoverDecoder(fact: DisplayRefusal): boolean {
    const { phase, plan } = this.box.get().playback;
    if (phase !== 'playing' || !plan || this.recovering || !this.matchesRefusal(plan, fact)) return false;
    if (this.viewerSwitchPending(plan.sessionId)) {
      this.deferredRefusals.set(plan.sessionId, fact);
      return true;
    }
    if (!this.canRecoverHDR(plan) || this.versionSwitchPending(plan.sessionId) ||
        stallVerdict({ attempt: this.stall?.attempt ?? this.watch?.restarts ?? 0 }) === 'give-up') return false;
    const hold = this.versionRecovery;
    let recovery: SDRRecovery = {};
    if (hold?.sessionId === plan.sessionId && !hold.signal.aborted) {
      const handedOff = hold.finishForHDRRefusal?.(plan);
      if (!handedOff) return false;
      recovery = handedOff;
    }
    const title = this.watch!.target;
    this.sdrTitle = title;
    if (this.recover(plan.sessionId, 'display refused the HDR stream; restarting in SDR', undefined, false, undefined, recovery)) return true;
    this.sdrTitle = undefined;
    return false;
  }

  private sourcePresented(plan: V.PlaybackPlan): boolean {
    return this.watch?.presentedSource === (plan.sourceGeneration ?? 0);
  }

  private stallDeadlineFor(watch: StallWatch, plan: V.PlaybackPlan | null): number | null {
    const picture = this.watch?.livePicture;
    if (plan?.live && this.livePictureHost?.sessionId === plan.sessionId) {
      if (!this.viewerVisible || plan.live.interruption || plan.state === 'paused' ||
          this.pendingLiveTransport?.sessionId === plan.sessionId || this.viewerSwitchPending(plan.sessionId)) return null;
      const repair = picture?.repairDeadline();
      if (repair !== undefined) return Math.max(repair, this.livePictureReportedAt + LIVE_PICTURE_REPORT_GRACE_MS);
      // While this host still reports, the ladder owns a buffered stall. If
      // reporting stops altogether the ordinary lost-session watchdog takes over.
      if (picture?.owned && Date.now() - this.livePictureReportedAt < QUIET_SECONDS[0] * 1000) {
        return this.livePictureReportedAt + QUIET_SECONDS[0] * 1000;
      }
    }
    const deadline = stallDeadline(watch, !!plan?.live, !!adaptiveVodPolicy(plan) &&
      plan?.paths.find(path => path.id === plan.selectedPathId)?.kind === 'transcode');
    const drainedSince = plan?.live && Date.now() - this.livePictureReportedAt < QUIET_SECONDS[0] * 1000 ? picture?.drainedSince : undefined;
    return deadline === null ? null : Math.max(deadline, this.handoffUntil, drainedSince === undefined ? 0 : drainedSince + LIVE_DRAINED_MS);
  }

  /** The current session's stall deadline, armed again whenever it moves (stall.ts). */
  private armWatchdog(sessionId: string): void {
    const plan = this.box.get().playback.plan;
    const tail = this.stall ? this.tailReportAt(this.stall, plan) : null;
    const deadline = tail ?? (this.stall ? this.stallDeadlineFor(this.stall, plan) : null);
    if (this.watchdog && deadline === this.watchdogAt) return;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    if (deadline === null || deadline === Infinity) return;
    this.watchdogAt = deadline;
    const scheduledAt = Math.max(deadline, Date.now());
    const check = (allowObservationGrace: boolean) => {
      this.watchdog = undefined;
      const now = Date.now(), stall = this.stall;
      const plan = this.box.get().playback.plan;
      if (!stall || plan?.sessionId !== sessionId) return;
      if (this.versionRecovery?.sessionId === sessionId && !this.versionRecovery.signal.aborted) return;
      // A blocked JS thread can run this overdue timer before it delivers the
      // clock from a player that kept moving. Allow one sampling interval before
      // reopening or ending playback from the old observation.
      if (allowObservationGrace && now - scheduledAt >= 1_000) {
        this.watchdog = setTimeout(() => check(false), 1_250);
        return;
      }
      const endAt = this.tailReportAt(stall, plan);
      if (endAt !== null) {
        if (now < endAt) { this.armWatchdog(sessionId); return; }
        this.reportTailEnd(plan, stall.marks!.position!);
        return;
      }
      const due = this.stallDeadlineFor(stall, plan);
      if (due === null || now < due) { this.armWatchdog(sessionId); return; }
      if (this.livePictureHost?.sessionId === sessionId) {
        const expiredRepair = this.watch?.livePicture?.expireRepair(now);
        if (expiredRepair) {
          if (!this.applyLivePicture(plan, expiredRepair)) this.armWatchdog(sessionId);
          return;
        }
      }
      const retry = this.retrySource;
      const path = plan.paths?.find(path => path.id === plan.selectedPathId);
      const reopened = !plan.live && !this.discOwned && path?.original && path.transport === 'file' &&
        retry?.sessionId === sessionId && retryStalledSource(stall, now);
      if (reopened) {
        this.stall = reopened;
        retry.run();
        this.armWatchdog(sessionId);
        return;
      }
      const remux = path?.original && path.sourceId && path.transport === 'file' && stall.retriedSource && !stall.triedRemux &&
        stall.eventsLost === null && now < stall.moved + PATIENCE_SECONDS * 1000 && !playerAdapts(plan)
        ? plan.paths.find(candidate => candidate.kind === 'remux' && candidate.transport === 'hls' &&
          candidate.sourceId === path.sourceId &&
          (candidate.readiness === 'ready' || candidate.readiness === 'on-demand'))
        : undefined;
      if (remux) {
        this.stall = { ...stall, triedRemux: true, heard: now };
        this.armWatchdog(sessionId);
        const marks = this.marks();
        void this.command(sessionId, {
          kind: 'switch', pathId: remux.id, atSeconds: stall.marks?.seekTarget ?? this.restartAt(),
          sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration, idempotencyKey: this.session.key(),
        }, 'engine').then(accepted => {
          const active = this.box.get().playback.plan;
          const current = this.marks();
          if (!accepted && active?.sessionId === sessionId && current.sourceGeneration === marks.sourceGeneration &&
              current.seekGeneration === marks.seekGeneration) this.recover(sessionId, stallReason(stall, now), undefined, true);
        });
        return;
      }
      if (this.frozenReconnect) {
        if (this.frozenReconnect.replacing) this.continueFrozenPicture(plan);
      } else if (this.watch?.livePicture?.replacing) this.giveUp();
      else this.recover(sessionId, stallReason(stall, now), undefined, true, undefined, undefined, this.canSampleHDR(plan));
    };
    this.watchdog = setTimeout(() => check(true), Math.max(0, scheduledAt - Date.now()));
  }

  /**
   * The session stalled through its last restart: playback ends in the failed state (the
   * chrome's error with Try again, which starts afresh where the viewer was) and the server
   * releases the session, instead of the player being re-created forever. `serverEnded`: the
   * server itself stopped a session (serverEnd), so there is nothing left to release.
   */
  private giveUp(serverEnded = false, switchFailure = '', rejected?: V.PlaybackPlan, refusal?: StartRefusal): void {
    const current = this.box.get().playback;
    const interrupted = serverEnded && !!this.watch?.presented;
    if (this.frozenReconnect) this.silentSource.cancel();
    this.frozenReconnect = undefined;
    this.resumeFrozenLive = undefined;
    const plan = current.plan ?? this.abandoned;
    const last = plan && this.lastPosition?.sessionId === plan.sessionId ? this.lastPosition : undefined;
    this.follow?.abort();
    this.follow = undefined;
    this.followNow = undefined;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.stall = undefined;
    this.watch = undefined;
    this.recovering = false;
    this.bufferedRecovery = false;
    this.established = false;
    this.abandoned = null;
    const target = interrupted && hasResumePosition(current.target)
      ? { ...current.target, positionSeconds: this.restartAt() } : current.target;
    this.patch({ phase: 'failed', ...(current.reconnectingPicture && { reconnectingPicture: false }), plan: null, target, sessionId: this.discOwned ? current.sessionId : '', error: refusal?.message ?? (serverEnded && !interrupted ? serverEndMessage(rejected) : switchFailure),
      errorCode: refusal?.code ?? (switchFailure ? 'playback_switch_loop' : interrupted ? 'playback_interrupted' : serverEnded ? 'session_ended' : 'playback_stalled'),
      errorClass: refusal?.errorClass ?? 'transient',
      retryAfterSeconds: 0, retryAttempt: 0, versions: null, live: null });
    if (plan && (plan.state === 'ended' || serverEnded)) this.held.delete(plan.sessionId);
    else if (plan) void this.finish(rejected ?? plan, current.target, current.phase, last, this.reporting);
  }

  /** Release a session that played, then publish the resume state the server kept for it. */
  private async finish(plan: V.PlaybackPlan, target: PlaybackTarget | null, phase: PlaybackPhase, last: LastPosition | undefined, reported: Promise<V.Ack | undefined>, handedOver = false, completeEpisode = false): Promise<void> {
    const held = this.held.get(plan.sessionId);
    const runtime = this.releaseDuration(plan);
    const epoch = held?.epoch ?? this.session.epoch;
    const release = () => {
      if (this.held.get(plan.sessionId) === held) this.held.delete(plan.sessionId);
    };
    const owner = held?.owner;
    let viewerChanged = false;
    const canStop = owner && (async () => {
      if ((await this.session.tokens(owner.connection))?.viewer.id === owner.viewer) return true;
      viewerChanged = true;
      release();
      return false;
    });
    const titleId = plan.titleId ?? (target?.kind === 'title' ? target.id : '');
    const media = target?.kind === 'title' ? target.media : undefined;
    const publish = epoch === this.session.epoch && !!titleId && !plan.extraId &&
      target?.kind !== 'extra' && plan.purpose !== 'preview' &&
      (phase !== 'ended' || completeEpisode || held?.deferredWatch);
    const currentPosition = last && (!last.generations ||
      (last.generations.sourceGeneration ?? plan.sourceGeneration) === plan.sourceGeneration &&
      (last.generations.seekGeneration ?? plan.seekGeneration) === plan.seekGeneration) ? last : undefined;
    const local: Watched | undefined = publish && (last || completeEpisode) ? {
      titleId, positionSeconds: currentPosition?.seconds ?? 0, finished: completeEpisode || currentPosition?.ended === true,
      durationSeconds: runtime ?? (!plan.sourceFailure ? plan.durationSeconds : undefined),
      sequence: ++this.stops, pending: true,
    } : undefined;
    const completingEnded = completeEpisode && phase === 'ended' && !held?.deferredWatch;
    const canShowLocal = !!currentPosition || completeEpisode;
    const optimistic = canShowLocal && !completingEnded && media !== 'music' && media !== 'photo';
    if (local && optimistic) this.watched(local, media);
    let confirmedPosition: number | undefined;
    let confirmedDuration: number | undefined;
    let confirmedViewedAt: string | undefined;
    let confirmedPlayed: boolean | undefined;
    let markedComplete = false;
    try {
      const adapter = held?.adapter ?? (await this.session.ready()).adapter;
      const ack = await reported;
      if (canStop && !(await canStop())) return;
      const endedOnHandover = handedOver && last?.ended && ack?.accepted;
      if (plan.state !== 'ended' && !endedOnHandover) {
        this.stopped(plan.sessionId);
        await this.send(adapter, plan.sessionId, {
          kind: 'stop',
          sourceGeneration: plan.sourceGeneration,
          seekGeneration: plan.seekGeneration,
          idempotencyKey: `stop-${plan.sessionId}-${plan.sourceGeneration}-${plan.seekGeneration}`,
        }, 'viewer', { canRetry: canStop });
      }
      release();
      if (publish && epoch === this.session.epoch) {
        // Advancing from the end of the story lets the credits finish at the viewer's choice.
        // Persist completion after Stop, which itself can write a resume cursor.
        if (completeEpisode && hasTitleManagement(adapter) && (!canStop || await canStop())) {
          await adapter.setTitleWatch(titleId, { played: true, idempotencyKey: this.session.key() });
          markedComplete = true;
        }
        // The stop response can carry a raw cursor that the server's resume policy discards.
        // The detail response supplies the persisted position.
        const detail = await adapter.detail(titleId, true);
        confirmedPosition = detail.title.watch?.positionSeconds ?? 0;
        confirmedDuration = detail.title.watch?.durationSeconds;
        confirmedViewedAt = detail.title.watch?.lastViewedAt;
        confirmedPlayed = detail.title.watch?.played;
      }
    } catch {
      // Keep a failed stop eligible for pagehide cleanup.
    }
    if (viewerChanged || epoch !== this.session.epoch || !local) return;
    if (confirmedPosition === undefined && !markedComplete) {
      if (canShowLocal) this.reconcile(optimistic ? local : { ...local, pending: undefined }, media);
      return;
    }
    const saved: Watched = {
      ...local, pending: optimistic ? false : undefined,
      positionSeconds: markedComplete ? 0 : confirmedPosition ?? 0,
      finished: markedComplete || confirmedPosition === 0 && confirmedPlayed === true,
      durationSeconds: knownPlaybackDuration(confirmedDuration) ?? local.durationSeconds,
      viewedAt: confirmedViewedAt, played: markedComplete || confirmedPlayed,
    };
    this.watched(saved, media);
    this.reconcile(saved, media);
  }

  /** A server-ended session has already saved completion. */
  private afterWatching(plan: V.PlaybackPlan, target: PlaybackTarget | null): void {
    const titleId = plan.titleId ?? (target?.kind === 'title' ? target.id : '');
    if (!titleId || plan.extraId || target?.kind === 'extra' || plan.purpose === 'preview') return;
    const watched: Watched = { titleId, positionSeconds: plan.positionSeconds, finished: true,
      durationSeconds: this.releaseDuration(plan) ?? plan.durationSeconds, sequence: ++this.stops };
    const media = target?.kind === 'title' ? target.media : undefined;
    this.watched(watched, media);
    this.reconcile(watched, media);
  }

  private end(): void {
    this.resumeFrozenLive = undefined;
    this.silentSource.cancel();
    this.frozenReconnect = undefined;
    this.liveOwner = undefined;
    this.clearPressedStart();
    this.trickplay.clear();
    this.trickplayOffer = undefined;
    this.abandoned = null;
    this.recovering = false;
    this.bufferedRecovery = false;
    this.handoffUntil = 0;
    this.established = false;
    this.recoveryAttempt = 0;
    this.stall = undefined;
    this.tailReport = undefined;
    this.begin(undefined);
    this.seeking.clear();
    this.switches = [];
    this.liveCursor = undefined;
    this.liveTransportIntent = undefined;
    this.localTracks = false;
    this.fixedQuality = undefined;
    this.frameDrops = new FrameDropFallback();
    this.resolutionFallback = undefined;
    this.explicitQuality = false;
    this.pathSwitches.clear();
    this.deferredRefusals.clear();
    this.audio = undefined;
    this.subtitle = undefined;
    this.audioChoice = undefined;
    this.subtitleChoice = undefined;
    this.subtitleOff = false;
    this.subtitleReported = undefined;
    this.resetTrackNumbers();
    this.sessionContext = undefined;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.externalId = undefined;
    this.discOwned = false;
    this.run = undefined;
    this.follow?.abort();
    this.follow = undefined;
    this.followNow = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.versionsTimer) clearTimeout(this.versionsTimer);
    this.versionsTimer = undefined;
    this.versionsRead = undefined;
  }

  /**
   * The next playable title, shared by the player's Up Next preview and advance.
   */
  async nextTitle(title: EpisodeRef & { kind: 'movie' | 'episode' }): Promise<Card | null> {
    const connection = await this.session.ready();
    const next = await playbackSuccessor(title, connection.adapter);
    return next ? card(next, '', await connection.images()) : null;
  }

  async previousEpisode(episode: EpisodeRef): Promise<Card | null> {
    const connection = await this.session.ready();
    const previous = await episodeBefore(episode, id => connection.adapter.detail(id));
    return previous ? card(previous, '', await connection.images()) : null;
  }

  /**
   * Upcoming episodes after `title`, for the paused Play Queue rail.
   */
  async nextEpisodes(title: EpisodeRef & { kind: 'movie' | 'episode' }, limit = PLAY_QUEUE_LIMIT): Promise<Card[]> {
    const connection = await this.session.ready();
    const upcoming = await upcomingEpisodes(title, connection.adapter, limit);
    if (!upcoming.length) return [];
    const images = await connection.images();
    return upcoming.map(item => card(item, '', images));
  }

  /**
   * The scrub thumbnail at title time `seconds` of the playing session, or null: none offered, no
   * frame there yet, or its sheet still on its way (`onTrickplay` hears when it lands). The image
   * is a `data:` URI; the sheet was read with the session's credentials, which never leave core.
   */
  trickplayFrame(sessionId: string, seconds: number): TrickplayFrame | null {
    const at = this.trickplayAt(sessionId);
    return at && this.trickplay.frame(sessionId, at.sourceGeneration, at.offer, seconds, at.read);
  }

  /** The thumbnail of the very place of `seconds`, never an earlier one: null where there is none.
   * `read`: have its sheet read if that is needed. */
  ownTrickplay(sessionId: string, seconds: number, read: boolean): OwnThumbnail | null {
    const at = this.trickplayAt(sessionId);
    return at && this.trickplay.exact(sessionId, at.sourceGeneration, at.offer, seconds, read ? at.read : null);
  }

  /** The viewer rests at title time `seconds`: a server that makes thumbnails on demand is asked for
   * those around it when it has none of that very place. `onTrickplay` hears of them. The milliseconds after
   * which it may be asked, if that is too early now, else 0. */
  askTrickplay(sessionId: string, seconds: number): number {
    const at = this.trickplayAt(sessionId);
    return at ? this.trickplay.ask(sessionId, at.sourceGeneration, at.offer, seconds, at.read) : 0;
  }

  private trickplayAt(sessionId: string): { sourceGeneration: number; offer: V.TrickplayMetadata; read: SheetRead } | null {
    const { plan } = this.box.get().playback;
    if (!plan || sessionId.startsWith('local-') || plan.sessionId !== sessionId || plan.live || plan.channelId) return null;
    const offer = plan.trickplay ?? this.readTrickplayOffer(sessionId, plan.sourceGeneration);
    if (!offer) return null;
    return { sourceGeneration: plan.sourceGeneration, offer, read: async (index, etag, signal, made, slot) => {
      const connection = await this.session.ready();
      return hasTrickplaySheets(connection.adapter) ? connection.adapter.trickplaySheet(sessionId, offer, index, etag, signal, made, slot) : null;
    } };
  }

  /** Hear when a scrub thumbnail sheet arrives, or an offer with other thumbnails. */
  onTrickplay(listener: () => void): () => void {
    this.trickplayListeners.add(listener);
    return () => this.trickplayListeners.delete(listener);
  }

  private trickplayChanged(): void {
    for (const listener of [...this.trickplayListeners]) listener();
  }

  /** The offer of a server that tells it apart from the plan, read now and then while asked for; a
   * new source (a version switch) is read afresh. */
  private readTrickplayOffer(sessionId: string, sourceGeneration: number): V.TrickplayMetadata | null {
    const current = this.trickplayOffer;
    const held = current?.sessionId === sessionId && current.sourceGeneration === sourceGeneration ? current : undefined;
    if (held && (held.reading || Date.now() - held.at < TRICKPLAY_OFFER_MS)) return held.offer;
    const entry = { sessionId, sourceGeneration, offer: held?.offer ?? null, at: Date.now(), reading: true };
    this.trickplayOffer = entry;
    void (async () => {
      let asked = false;
      try {
        const connection = await this.session.ready();
        const adapter = connection.adapter;
        if (hasTrickplaySheets(adapter) && adapter.trickplayOffer) {
          asked = true;
          entry.offer = await adapter.trickplayOffer(sessionId);
        }
      } catch {
        // No thumbnails this time; the next scrub asks again.
      } finally {
        entry.reading = false;
        // A server with no such read is never asked again for this session.
        entry.at = asked ? Date.now() : Number.POSITIVE_INFINITY;
        if (this.trickplayOffer === entry && entry.offer) this.trickplayChanged();
      }
    })();
    return entry.offer;
  }

  /**
   * Keeps `install` holding the signed-in session's current grant: the one asked for now and, when a
   * rotated credential replaces it, the new one (only the newest answer is installed). Returns the
   * function that stops following; the caller clears what it installed.
   */
  followMediaAccess(install: (grant: MediaAccessGrant | null) => void): () => void {
    let asked = 0;
    let following = true;
    const ask = () => {
      const mine = ++asked;
      this.mediaAccess().then(grant => { if (following && mine === asked) install(grant); }, () => undefined);
    };
    this.mediaListeners.add(ask);
    ask();
    return () => {
      following = false;
      this.mediaListeners.delete(ask);
    };
  }

  /**
   * The selected server's media authorization for the trusted player host, or null for a server
   * whose plans carry their own authority (Ether's broker). Never part of state, a plan or a log.
   */
  async mediaAccess(): Promise<MediaAccessGrant | null> {
    const connection = await this.session.ready();
    const tokens = await this.session.tokens(connection);
    const media = connection.media;
    if (!media || !tokens) return null;
    const identity = JSON.stringify([connection.record.id, tokens.viewer.id, tokens.accessToken]);
    if (this.media?.identity !== identity) {
      const replaced = this.media !== undefined;
      this.media = { identity, handle: randomId() };
      // A rotated credential (an Ether token refresh) retires the grant the player host holds the
      // next time anyone asks for one (the audio queue asks for every item), so its owner is told.
      if (replaced) for (const listener of [...this.mediaListeners]) listener();
    }
    const handle = this.media.handle;
    const current = () => this.media?.handle === handle && this.session.selected() === connection;
    return {
      handle,
      origin: media.origin,
      pathPrefix: media.pathPrefix,
      headers: async () => {
        if (!current()) throw new Error('Media authorization was replaced');
        return media.headers();
      },
      nativeURL: async url => {
        if (!current()) throw new Error('Media authorization was replaced');
        return media.nativeURL(url);
      },
    };
  }

  private warnPlayback(message: string): void {
    console.warn(message);
    this.diagnostics?.log('warn', 'playback', message);
  }

  recordPlayerFailure(sessionId: string, kind: string): void {
    const context = this.diagnosticContext();
    if (!this.diagnostics || !sessionId || context.sessionId !== sessionId) return;
    const message = `Player failure (${kind})`;
    this.diagnostics.playback({ ...context, phase: 'failed', error: { class: kind, message } });
    this.diagnostics.log('error', 'player', message);
  }

  diagnosticContext(playback = this.box.get().playback) {
    const { plan, target } = playback;
    const path = plan?.paths?.find(path => path.id === plan.selectedPathId);
    return {
      sessionId: playback.sessionId || undefined,
      titleId: plan?.titleId ?? (target?.kind === 'title' ? target.id : undefined),
      pathKind: path?.kind,
      delivery: path?.transport,
    };
  }

  private patch(change: Partial<PlaybackState>, viewerChange = false): void {
    if (change.plan) {
      this.refreshHeld(change.plan);
      // A new source of the session (a version, a part): its own subtitle selection is what its reports are measured against.
      const before = this.box.get().playback.plan;
      if (before?.sessionId === change.plan.sessionId && before.sourceGeneration !== change.plan.sourceGeneration) this.subtitleReported = undefined;
      if (before?.sessionId === change.plan.sessionId && this.box.get().playback.target?.kind === 'title' &&
          !change.plan.live && !this.discOwned && change.plan.state !== 'ended') {
        const after = change.plan;
        const versionChanged = before.selectedVersionId !== after.selectedVersionId ||
          (before.playingVersionId ?? before.selectedVersionId) !== (after.playingVersionId ?? after.selectedVersionId);
        const reopened = !versionChanged && before.selectedPathId === after.selectedPathId &&
          after.sourceGeneration > before.sourceGeneration && after.seekGeneration === before.seekGeneration;
        if (!viewerChange && !this.playbackSwitches.allow(reopened ? 'reload' : 'plan', before, after, after.sessionId)) {
          const reason = versionChanged ? 'The server repeatedly switched playback versions.'
            : reopened ? 'The server repeatedly reopened the same playback source.'
            : 'The server repeatedly switched playback sources.';
          this.giveUp(false, reason, after);
          return;
        }
      }
      this.takePick(change.plan);
      if (!change.plan.live) this.seekSources.set(change.plan.sourceGeneration, seekSource(change.plan));
    }
    if (change.phase === 'failed' && this.diagnostics) {
      const before = this.box.get().playback;
      const context = this.diagnosticContext({ ...before, target: change.target ?? before.target, plan: change.plan ?? before.plan });
      // The viewer-facing message may be arbitrary server text, including release information.
      const code = change.errorCode || undefined;
      this.diagnostics.playback({ ...context, phase: 'failed', error: {
        class: change.errorClass || undefined, code, message: code ?? 'Playback failed',
      } });
      this.diagnostics.log('error', 'playback', code ? `Playback failed (${code})` : 'Playback failed');
    }
    const before = this.box.get().playback.plan;
    this.box.update('playback', playback => ({ ...playback, ...change }));
    if (change.plan === undefined) return;
    // A preview that is open follows the thumbnails as the server makes them. Those of another source
    // go, and so do those that are no longer offered.
    const over = before?.sessionId !== change.plan?.sessionId || before?.sourceGeneration !== change.plan?.sourceGeneration ||
      (!!before?.trickplay && !change.plan?.trickplay);
    if (over) this.trickplay.clear();
    if (over || !sameTrickplay(before?.trickplay, change.plan?.trickplay)) this.trickplayChanged();
  }

  /** A session this client opened, held until its stop is answered (`held`). */
  private hold(adapter: ServerAdapter, plan: V.PlaybackPlan, client: V.ClientCapabilities, owner?: { connection: Connection; viewer: string }, displayLimited?: boolean, stallLimited?: boolean): void {
    this.held.set(plan.sessionId, { adapter, plan, epoch: this.session.epoch, declaredHDR: declaresHDR(client), owner, displayLimited, stallLimited });
  }

  private releaseDuration(plan: V.PlaybackPlan): number | undefined {
    const runtime = this.held.get(plan.sessionId)?.runtime;
    return runtime && runtime.sourceGeneration === plan.sourceGeneration ? runtime.seconds : undefined;
  }

  /** A held session's newer plan (its generations, or the server ending it) replaces the one held. */
  private refreshHeld(plan: V.PlaybackPlan): void {
    const held = this.held.get(plan.sessionId);
    if (held) held.plan = plan;
  }

  /**
   * The page is going away (the web's pagehide: a tab closed or reloaded, or the page navigated
   * away): every session this client still holds, playing, prepared, being recovered or still
   * being stopped, is stopped best-effort, now. Nothing can be awaited by then, so each adapter
   * builds its stop requests synchronously and `send` fires them without waiting (fetch keepalive).
   * A session whose adapter cannot leaves it to the server's timeout. Returns the requests sent.
   */
  stopOnUnload(send: (request: UnloadRequest) => void): number {
    this.cancelSilentSource();
    let sent = 0;
    for (const [sessionId, { adapter, plan }] of [...this.held]) {
      this.held.delete(sessionId);
      if (plan.state === 'ended') continue;
      this.stopped(sessionId);
      let requests: UnloadRequest[] = [];
      try { requests = hasUnloadStop(adapter) ? adapter.unloadStop(sessionId, { sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration }) : []; }
      catch { /* Nothing to stop it with: the server's timeout ends it. */ }
      for (const request of requests) {
        try { send(request); sent++; } catch { /* Best-effort. */ }
      }
    }
    return sent;
  }
}

/** Server clamping, rounding, or container-vs-playlist drift near the end of a finite title. */
const TERMINAL_SEEK_TOLERANCE_SECONDS = 1;
const terminalSeekTolerance = (duration: number) => Math.min(TERMINAL_SEEK_TOLERANCE_SECONDS, duration * 0.05);

/** A seek sent and not yet answered, at the generations it was sent against, with the open evidence of its session. */
type WaitingSeek = {
  sessionId: string;
  seconds: number;
  sourceGeneration: number;
  seekGeneration: number;
  origin: CommandOrigin;
  open: Map<WaitingSeek, Evidence>;
  matched?: boolean;
  expired?: boolean;
  terminalNotice?: V.PlaybackPlan;
};

/** A position the viewer was at, with the generations it belongs to and its rank among evidence at those
 * generations: a report the player made, then an accepted seek reply, a taken version or a reopen, then a
 * published plan taken as a waiting seek's answer, then a report that does not present (loading, buffering)
 * made before the player presented at those generations, then the session's start. */
type Evidence = { sourceGeneration: number; seekGeneration: number; rank: number; seconds: number };
const STARTED = 0, UNPRESENTED = 1, MATCHED = 2, CONFIRMED = 3, REPORTED = 4;

const evidenceOf = (plan: V.PlaybackPlan, rank: number): Evidence =>
  ({ sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration, rank, seconds: plan.positionSeconds });

const startOf = (plan: V.PlaybackPlan | undefined): Evidence =>
  ({ sourceGeneration: plan?.sourceGeneration ?? 0, seekGeneration: plan?.seekGeneration ?? 0, rank: STARTED, seconds: plan?.positionSeconds ?? 0 });

const compareEvidence = (a: Evidence, b: Evidence) =>
  a.sourceGeneration - b.sourceGeneration || a.seekGeneration - b.seekGeneration || a.rank - b.rank;

/** A plan older than the one shown: behind on its source generation, then its seek generation, then (unless
 * `revision` is false) its revision when both carry one. */
function olderPlan(plan: V.PlaybackPlan, shown: V.PlaybackPlan, revision = true): boolean {
  if (plan.sourceGeneration !== shown.sourceGeneration) return plan.sourceGeneration < shown.sourceGeneration;
  if (plan.seekGeneration !== shown.seekGeneration) return plan.seekGeneration < shown.seekGeneration;
  return revision && typeof plan.revision === 'number' && typeof shown.revision === 'number' && plan.revision < shown.revision;
}

/** What a watch is of, whatever position or track a restart asks it again at. */
function watchOf(target: PlaybackTarget): string {
  return JSON.stringify([target.kind, target.id,
    target.kind === 'programme' ? [target.channelId, target.from ?? '', target.range?.startAt, target.range?.durationSeconds] : target.kind === 'library-live' ? [target.libraryId, target.tab ?? ''] : []]);
}

/** A follow refusal that requires reopening playback instead of reading the existing session again. */
function serverAnswered(error: unknown): boolean {
  if (!(error instanceof VelaError) || error.status >= 500 || error.status === 408 || error.status === 429) return false;
  // The error event arrived over HTTP 200. Use its retry semantics, and
  // resnapshot if the server says this session's generation has moved on.
  return error.detail.code !== 'stale_generation' && !(error.detail.class === 'transient' && error.detail.retry?.allowed);
}

function sessionGone(error: unknown): boolean {
  return error instanceof VelaError &&
    (error.detail.code === 'session_not_found' || error.detail.code === 'session_ended');
}

function samePlaybackDelivery(plan: V.PlaybackPlan, observation: V.PlayerObservation): boolean {
  return plan.sourceGeneration === observation.sourceGeneration &&
    plan.seekGeneration === observation.seekGeneration && plan.selectedPathId === observation.selectedPathId;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** The plan shows what a track command asked for of `kind`. */
function showsKind(plan: V.PlaybackPlan, command: TracksCommand, kind: 'audio' | 'subtitle'): boolean {
  return kind === 'audio' ? command.audioTrackId !== undefined && plan.selectedAudioTrackId === command.audioTrackId
    : command.subtitleTrackId !== undefined && (plan.selectedSubtitleTrackId ?? null) === command.subtitleTrackId &&
      (!command.burnImageSubtitles || plan.subtitleTracks.some(track => track.id === command.subtitleTrackId && track.delivery?.kind === 'burn-in'));
}

/** A report recorded `pick`'s choice of `kind`, and on a later source (a reopen) the player first showed another selection (`first`). */
function reopenedOther(pick: Pick, kind: 'audio' | 'subtitle'): boolean {
  const first = pick.first[kind], recorded = pick.recorded[kind];
  return !!first && recorded !== undefined && first.sourceGeneration > recorded
    && first.id !== (kind === 'audio' ? pick.command.audioTrackId : pick.command.subtitleTrackId);
}

/** The track command without the kinds `drop` names. */
function without(command: TracksCommand, drop: { audio?: boolean; subtitle?: boolean }): TracksCommand {
  return { ...command, ...(drop.audio ? { audioTrackId: undefined } : {}), ...(drop.subtitle ? { subtitleTrackId: undefined, burnImageSubtitles: undefined } : {}) };
}

/**
 * Whether `plan` is from an earlier source or seek generation of the session than the one shown, or, in the same
 * generations, from an earlier revision (a pause accepted since) when both carry one.
 */
function olderThanShown(plan: V.PlaybackPlan, shown: V.PlaybackPlan | null): boolean {
  if (!shown || shown.sessionId !== plan.sessionId) return false;
  if (plan.sourceGeneration !== shown.sourceGeneration) return plan.sourceGeneration < shown.sourceGeneration;
  if (plan.seekGeneration !== shown.seekGeneration) return plan.seekGeneration < shown.seekGeneration;
  return typeof plan.revision === 'number' && typeof shown.revision === 'number' && plan.revision < shown.revision;
}
