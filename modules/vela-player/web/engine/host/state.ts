import type { SeekLanding } from '../seek-landing';
import type { HlsVariantReference } from '../hls';
import type { AudioShapingDSP, CaptionInsets, PgsPlaybackWindow, VobSubPlaybackWindow } from '@vela/player-api';
import type { BrowserRuntimeServices } from './services';
import { CoreQuality } from '../core/quality';
import { type OriginalBackend } from '../universal/loader';
import type { SubtitleSession } from '../universal/subtitles/session';
import { readSubtitlePreferences } from '../universal/subtitles/preferences';
import type { EngineEvent, Failure, PlaybackSession, Snapshot, Source } from '../model';
import { SessionController, type Generation } from '../session';
import { SegmentPipeline } from '../pipeline';
import { LiveLatency } from '../live-latency';
import type { BrowserMediaAccess } from '../media-auth';
import { RecoveryHistory } from '../recovery-history';
import type { EncodedCaptions } from './encoded-captions';
export interface NativeAudioTrack {
  id: string;
  language: string;
  enabled: boolean;
}
export type ExtendedVideo = HTMLVideoElement & {
  audioTracks?: ArrayLike<NativeAudioTrack>;
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitSupportsFullscreen?: boolean;
  webkitDisplayingFullscreen?: boolean;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
};
export interface PendingSwitch {
  idempotencyKey: string;
  preparing?: boolean;
  startedAt: number;
  sessionId: string;
  sourceId: string;
  source: number;
  seek: number;
  position: number;
  recovery: boolean;
}
export interface HostSessionState {
  readonly controller: SessionController;
  current?: PlaybackSession;
  /** Remains set through source reloads. An opening retry before playback has no observed cursor. */
  presentedLiveSession?: string;
  pendingSwitch?: PendingSwitch;
  /** A switch given up while its media played on (switch-wait.ts): no longer awaited, but the
   * server may still answer it, and that answer is handed off where the media then is. */
  droppedSwitch?: PendingSwitch;
  clampedSeekId?: number;
  pendingSeek?: {
    position: number;
    startedAt: number;
    authorized: boolean;
    /** The broker accepted this position without replacing the output generations. */
    published?: boolean;
    commandId?: number;
    placed?: boolean;
    landing?: SeekLanding;
    /** A later target, asked for while the server had yet to answer the seek before it. */
    queued?: boolean;
  };
}
export interface HostMediaState {
  source?: Source;
  masterVariants?: HlsVariantReference[];
  pipeline?: SegmentPipeline;
  encodedCaptions?: EncodedCaptions;
  runtime?: OriginalBackend;
  runtimeJob?: AbortController;
  runtimeGeneration?: Generation;
  closingRuntime: Promise<void>;
  backend: Snapshot['backend'];
  nativeOrigin: number;
  nativeFileStartedAt?: number;
  nativeDolbyVision?: boolean;
  nativeObjectURL?: string;
}
export interface HostWatchdogState {
  frameSeen: boolean;
  samplePresentedFrames?: () => number | undefined;
  startTimer?: ReturnType<typeof setTimeout>;
  startupDeadlineMs: number;
  waitSince: number;
  everPlayed: boolean;
  lastPosition: number;
  lastAdvance: number;
  /** The media element's `progress` events: the browser is still fetching (Snapshot.loadProgress). */
  loadEvents: number;
}
export interface HostQualityState {
  readonly automatic: CoreQuality;
  manual: string | null;
}
export interface HostTracksState {
  deferredPath: string | null;
  deferredPosition: number;
  overlay?: SubtitleSession;
  overlayJob?: AbortController;
  overlayLoading?: Promise<SubtitleSession>;
  overlayEpoch: number;
  subtitleStyle: ReturnType<typeof readSubtitlePreferences>;
  subtitleFailures: Set<string>;
  subtitleFailureNotes: string[];
  audioPreference?: string;
  subtitlePreference?: string | null;
  audio: string | null;
  subtitle: string | null;
  pendingTracks?: {
    audio?: string;
    subtitle?: string | null;
    previousSubtitlePreference?: string | null;
    startedAt: number;
  };
  nativeTrack?: HTMLTrackElement;
}
export interface HostRecoveryState {
  /** Routes whose packet runtime failed (they move to the segment pipeline or the browser's HLS). */
  readonly browserFallbacks: Set<string>;
  /** Routes whose segment pipeline could not play the stream (they move to the browser's HLS). */
  readonly segmentFallbacks: Set<string>;
  localDecoderRetries: Set<string>;
  readonly history: RecoveryHistory;
  attempted: Set<string>;
  attemptedSession?: string;
  prepared?: boolean;
  active: boolean;
}
export interface HostPlaybackState {
  status: Snapshot['state'];
  failure: Failure | null;
  resumePosition: number;
  terminalMedia?: {
    position: number;
    duration: number | null;
    frames?: number | null;
    dropped?: number | null;
  };
  localIntent: 'playing' | 'paused' | undefined;
  wantsPlay: boolean;
  speed: number;
}
export interface HostLifecycleState {
  timer: ReturnType<typeof setInterval> | undefined;
  listeners: (() => void)[];
  disposed: boolean;
}
export interface HostLiveState {
  readonly latency: LiveLatency;
  /** The live clock's rate: above 1 while the channel makes up time it lost (core live/pace.ts). */
  pace: number;
  targetSeconds: number;
  networkRetries: number;
  /** Whether the viewer is shown as behind live (held with hysteresis, see behindLive). */
  behind: boolean;
}
export interface HostTelemetryState {
  lastObservation: number;
}
export interface HostSurfaceState {
  audioShaping?: AudioShapingDSP;
  shapingGraph?: import('../audio-shaping').ElementAudioShaping;
  video: ExtendedVideo;
  captionInsets?: CaptionInsets;
  pgsWindow?: PgsPlaybackWindow;
  vobSubWindow?: VobSubPlaybackWindow;
  fullscreenContainer: HTMLElement;
  ambient: boolean;
  /** One tile of a multiview grid: starts muted and never reads or writes the viewer's volume. */
  shared: boolean;
  /** A live channel keeps its sound in the watch without replacing the saved on-demand sound. */
  persistSound: boolean;
  mediaAccess?: BrowserMediaAccess;
}
export interface HostEventsState {
  deliver: (event: EngineEvent) => void;
}
export interface HostContext {
  readonly runtimes: BrowserRuntimeServices;
  readonly session: HostSessionState;
  readonly media: HostMediaState;
  readonly watchdog: HostWatchdogState;
  readonly quality: HostQualityState;
  readonly tracks: HostTracksState;
  readonly recovery: HostRecoveryState;
  readonly playback: HostPlaybackState;
  readonly lifecycle: HostLifecycleState;
  readonly live: HostLiveState;
  readonly telemetry: HostTelemetryState;
  readonly surface: HostSurfaceState;
  readonly events: HostEventsState;
}
