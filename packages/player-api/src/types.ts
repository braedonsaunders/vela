// The player view contract (docs/architecture.md). Every implementation
// (Apple AetherEngine, Android Media3 and the WebCodecs/WebGPU core) takes these props and emits
// these events.
import type { Command, Failure, PlaybackSession, RecoveryRefusal, SessionCommandEvent, Snapshot, WarmAdmission } from './model';
import type {
  AudioOutputFormat,
  AudioSourceFormat,
  ImmersiveFormat,
  MatchState,
  PlaybackFormat,
  RangeFormat,
  VideoOutputFormat,
  VideoSourceFormat,
} from './format-info';
import type {
  ClientCapabilities,
  PlaybackPlan,
  PlayerObservation,
  SessionCommand,
} from '@vela/protocol/types';

export type { RecoveryRefusal, SessionCommandEvent, Command, Failure, PlaybackSession, Snapshot, PlaybackPlan, PlayerObservation, SessionCommand, WarmAdmission };
export type {
  AudioOutputFormat,
  AudioSourceFormat,
  ImmersiveFormat,
  MatchState,
  PlaybackFormat,
  RangeFormat,
  VideoOutputFormat,
  VideoSourceFormat,
};

/** A short muted preview (a card or hero trailer) from the server's preview grant. */
export interface PreviewSource {
  /** Absolute, or relative to the media access origin. */
  url: string;
  mimeType: string;
  /** The grant's expiry (ISO 8601). The view stops then; the host asks for a new grant. */
  expiresAt: string;
  /** Start again from the beginning at the end. */
  loop?: boolean;
  /** Skip trailer preambles; clamped to a quarter of a known duration. */
  startSeconds?: number;
}

/** A full-screen watch's identity for the system's Now Playing. */
export interface PlayerMetadata {
  title: string;
  subtitle?: string;
  /** Absolute, or relative to the media access origin. */
  artworkUrl?: string;
}

/** Caption-only insets in view points (CSS pixels on web), measured from the player edges. */
export interface CaptionInsets {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Unobstructed plain text sizing override in view points for portrait Fill. */
  textHeight?: number;
  /** Minimum default-size text in view points on compact portrait phones. */
  textMinimum?: number;
  /** Proportional caption canvas centered on the player, in view points. */
  authoredWidth?: number;
  authoredHeight?: number;
}

export interface PlaybackSound {
  muted?: boolean;
  volume?: number;
}

/** Values mapped by core from the per-play controls. Omitted processing stages are bypassed. */
export interface AudioShapingDSP {
  dialogueGainDB: number;
  loudnessTargetLUFS?: number;
  loudnessGainDB?: number;
  loudnessMeter?: {
    targetLUFS: number;
    maxGainDB: number;
    adjustmentSeconds: number;
    absoluteGateLUFS: number;
    relativeGateDB: number;
    offsetLUFS: number;
    windowSeconds: number;
    stepSeconds: number;
    surroundWeight: number;
    coefficients: Record<string, number[][]>;
  };
  limiterDB: number;
  compressor?: {
    thresholdDB: number;
    ratio: number;
    makeupGainDB: number;
    attackMilliseconds: number;
    releaseMilliseconds: number;
    kneeDB: number;
  };
}

export interface VelaPlayerProps {
  audioShaping?: AudioShapingDSP;
  /** Viewer-owned sound settings, applied before starting each new player view. */
  sound?: PlaybackSound;
  captionInsets?: CaptionInsets;
  /** The session to play. A newer revision or generation of the same session replaces it. */
  session?: PlaybackSession;
  /** A server plan, translated by the implementation; used instead of `session`. */
  plan?: PlaybackPlan;
  /** This watch handles live stalls from the host’s snapshots. */
  livePictureRecovery?: boolean;
  /** Prepare one paused frame without claiming audio focus or the foreground picture. */
  preroll?: boolean;
  playActionId?: string;
  /** The latest command. Each id is consumed once; an id at or below the last consumed one is ignored. */
  command?: Command;
  warmAdmission?: WarmAdmission;
  /** A muted preview (hero or live tile): no observations, no fullscreen or picture-in-picture. */
  ambient?: boolean;
  /** False leaves transport input with the containing surface, for example a rendered disc menu. */
  systemMediaControls?: boolean;
  /** Video step intervals and localized labels supplied by the host. */
  seekSteps?: { back: number; forward: number; backLabel: string; forwardLabel: string };
  /** One tile (0-based) of a multiview grid: up to four live views playing side by side, each with its
   * own decoder and session. A tile starts muted and becomes the audible one only by a `mute` command;
   * it never claims the system's media controls or the display's mode, and the screen stays awake while
   * any tile plays. Fixed for the view's life: a different role mounts a new view. */
  tile?: number;
  /** A trailer preview instead of a session or plan. Implies ambient; commands are limited to play and
   * pause; onSnapshot reports only its state (loading, playing, ended, failed); no observations. */
  preview?: PreviewSource;
  /** False stops the preview and releases its decoder without unmounting (a card losing hover or focus). */
  active?: boolean;
  /** What the system's Now Playing shows (Control Center, the remote's info). Ambient and preview views never
   * claim the system's media controls; the remote's play, pause and skip take the command paths. */
  metadata?: PlayerMetadata;
  /** A failure the server reported for this session; the view stops and reports it as its own state. */
  serverError?: Failure | null;
  /** A full-screen watch's picture fills the view, cropping what falls outside, instead of fitting it
   * with bars; it changes while playing. Captions keep to the part that shows. Ambient views, previews
   * and tiles ignore it; so do implementations without the choice (the web). */
  videoFill?: boolean;
  /** Encoded PGS display sets on the title clock, for the host's existing bitmap decoder. */
  pgsWindow?: PgsPlaybackWindow;
  vobSubWindow?: VobSubPlaybackWindow;
  /** Emit position/state throughout playback, including buffering and pause. The shared host
   * watches progress for session recovery; paused/ended states disable its stall deadline. */
  onSnapshot?: (snapshot: Snapshot) => void;
  /** Network/source failures reach the host after engine-local read retries are exhausted.
   * The host replaces the server session; engines must accept a different sessionId in plan. */
  onError?: (failure: Failure & { displayRefusal?: DisplayRefusal }) => void;
  /** A clamped seek ID is local to the player and never sent to the broker. */
  onObservation?: (event: { sessionId: string; observation: PlayerObservation; clampedSeekId?: number }) => void;
  /** A command finished: done, or refused with the reason (unsupported, no user activation, stale). */
  onCommand?: (event: { id: number; ok: boolean; failure?: Failure }) => void;
  /** The engine needs the server to apply a session command (a seek, track change, path switch or
   * fallback it initiated): the controller sends it with the adapter and answers with a new plan. */
  recoveryRefusal?: RecoveryRefusal;
  onSessionCommand?: (event: SessionCommandEvent & { displayRefusal?: DisplayRefusal }) => void;
  /** The engine needs a fresh authoritative plan (a stale generation, an expired grant, or a
   * confirmed/truncated original). Original loss carries the last trustworthy title position so
   * the host can read the plan before treating the media as ended or starting a new session. */
  onSessionRefresh?: (event: { sessionId: string; reason?: 'original_lost'; positionSeconds?: number; sourceGeneration?: number; refusedRevision?: number }) => void;
  /** The activity's picture-in-picture window (Android phones and tablets) opened or closed; `closed` when the
   * viewer dismissed it, which pauses playback as leaving the app does. */
  onPictureInPicture?: (event: {
    active: boolean;
    closed: boolean;
    /** The app's own viewport becomes the PiP window, so its chrome must clear the picture. */
    resizesWindow?: boolean;
  }) => void;
}

export interface ImageSubtitleWindowScope {
  sessionId: string;
  sourceGeneration: number;
  trackId: string;
  startMs: number;
  endMs: number;
}

export interface PgsPlaybackWindow extends ImageSubtitleWindowScope {
  displays: { titleMs: number; segments: string }[];
}

export interface VobSubPlaybackWindow extends ImageSubtitleWindowScope {
  documents: { index: number; matroska: string; timestampOffsetMs: number }[];
}

/** Media credentials for one server. Only the trusted playback controller holds this; it never
 * reaches props, snapshots, errors, logs or skin documents. */
export interface MediaAccess {
  origin: string;
  pathPrefix: string;
  /** Headers attached only to requests inside origin + pathPrefix, never after a redirect leaves it. */
  headers(): Promise<Record<string, string>>;
  /** A credentialed URL for one native-element attachment, minted on request and confined to the native attachment. */
  nativeURL?(url: string): Promise<string>;
}

/** Apple TV reports this alongside a fallback command or terminal decoder error, never to the server. */
export interface DisplayRefusal {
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

/** Apple TV output behind a declaration: SDR, HDR proven by matching or EDR headroom, or HDR declared unproven. */
export type HDROutputState = 'sdr' | 'sdrRefused' | 'hdrProven' | 'hdrUnproven';

/** What this device plays through the player view, for the client's negotiation request. */
export type PlayerCapabilities = Omit<ClientCapabilities, 'device' | 'protocolVersions'> & {
  /** The host can measure real response-body delivery for direct files. */
  measuresDirectDelivery?: boolean;
};

/** The imperative side every implementation exports as `VelaPlayer`. */
export interface VelaPlayerModule {
  markPlayStart?(actionId: string, event: string): void;
  /** Synchronous host support, available before Watch receives a media snapshot. */
  pipSupported?(props: Pick<VelaPlayerProps, 'ambient' | 'tile' | 'systemMediaControls'>): boolean | undefined;
  setMediaAccess(access: MediaAccess | null): void;
  /** The host's current playback capabilities. The controller adds the device and protocol versions. */
  capabilities(): Promise<PlayerCapabilities>;
  /** What in-page playback surfaces play, when their engine differs from Watch. */
  embeddedCapabilities?(): Promise<PlayerCapabilities>;
  /** A host fact that can change while the app is running, such as HDR playback eligibility. */
  onCapabilitiesChanged?(listener: () => void): () => void;
  /** Live Apple TV output for recovery. Null while switching modes or without a key window. */
  hdrOutput?(): Promise<HDROutputState | null>;
  /** Active output in physical pixels. Null if the host cannot measure its HDR capability. */
  playbackDisplay?(): Promise<{ width: number; height: number; hdrSupported: boolean; hdrActive: boolean; matchDynamicRange: boolean } | null>;
  /** Device-local automatic PiP setting. Null input reads it. A null result means unsupported. */
  automaticPictureInPicturePreference?(enabled: boolean | null): Promise<boolean | null>;
  /** The current item's Apple scaler preference. Null means the item has no supported input. */
  videoUpscalingPreference?(enabled: boolean | null): Promise<boolean | null>;
  onVideoUpscalingChanged?(listener: () => void): () => void;
  /** What the app's audio engine plays (music, audiobooks, podcasts), for their playback requests: the
   * page's own engine in browsers and the desktop shells, the native audio player on devices. Never the
   * video player's list. */
  audioCapabilities(): Promise<PlayerCapabilities>;
}

/** The web implementation's seam: the browser host the playback lead extracts from
 * engine.ts/web-module.ts, mounted by VelaPlayerView.web.tsx into a react-native-web DOM node. */
export interface WebPlayerHost {
  update(props: VelaPlayerProps): void;
  dispose(): void;
}
export interface WebPlayerHostOptions {
  /** Where the player's static payload lives: `${baseUrl}/player/<digest>/` (decoder packages,
   * worklets, subtitle assets). Not a prop, so skins never see or set it. */
  assetBaseURL?: string;
  /** The trusted controller's current media access. */
  access(): MediaAccess | null;
}
export type CreateWebPlayerHost = (
  element: HTMLElement,
  props: VelaPlayerProps,
  options: WebPlayerHostOptions,
) => WebPlayerHost;
