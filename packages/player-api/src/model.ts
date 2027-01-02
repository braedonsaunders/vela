import type { VideoInfo, DynamicRange } from './video-info';
import type { PlaybackFormat } from './format-info';
import type { Fallback, SessionCommand, AudioRendition, OriginalVideo, Chapter } from '@vela/protocol/types';
import type { SubtitleDelivery, SubtitlePreferences } from './subtitles';
/** Local engine input. protocol.ts translates the versioned server plan here. */
export interface Track {
  id: string;
  label: string;
  /** The plan marks this audio track as the default. */
  default?: boolean;
  language?: string;
  url?: string;
  codec?: string;
  channels?: number;
  streamIndex?: number;
  delivery?: SubtitleDelivery;
  forced?: boolean;
  hearingImpaired?: boolean;
  /** CEA-608 channel or CEA-708 service number, when known. */
  captionService?: number;
}
export interface Rendition {
  id: string;
  url: string;
  bandwidth: number;
  mime: string;
  height?: number;
  encodeSpeed?: number;
  copyRung?: boolean;
  adaptiveVariant?: number;
  width?: number;
  codec?: string;
  dynamicRange?: DynamicRange;
  averageBitrate?: number;
  audioGroupId?: string;
  codecStatus?: 'pending' | 'verified';
}
export interface Source {
  id: string;
  strategy: 'direct' | 'remux' | 'transcode';
  delivery: 'file' | 'hls';
  url: string;
  mime: string;
  timeline: string;
  edition: string;
  audioTrackId?: string;
  recoveryAllowed?: boolean;
  boundaries?: number[];
  original?: boolean;
  originalVideo?: OriginalVideo;
  quality?: { width: number; height: number; bitrate: number; codec?: string; dynamicRange?: DynamicRange };
  sourceRevision?: string;
  timelineOriginSeconds?: number;
  audioRenditions?: AudioRendition[];
  adaptive?: boolean;
  openingBudget?: number;
  /** A startup preference within the server's ladder. */
  initialRenditionId?: string;
  renditions?: Rendition[];
}
export interface OnDemandSource {
  id: string;
  onDemand: true;
  /** The path's delivery and type, so a page can tell it cannot play one before asking for it. */
  delivery?: Source['delivery'];
  mime?: string;
  original?: boolean;
}
export interface PlaybackSession {
  fallback?: Fallback;
  onDemandSources?: OnDemandSource[];
  startupFallbackSources?: OnDemandSource[];
  serverState?: 'ready' | 'playing' | 'paused' | 'recovering' | 'ended';
  id: string;
  mediaId: string;
  edition: string;
  selectedSourceId?: string;
  selectedVersionId?: string;
  serverControlled?: boolean;
  sources: Source[];
  position?: number;
  duration?: number;
  audioTracks: Track[];
  subtitleTracks: Track[];
  audioTrackId?: string;
  subtitleTrackId?: string;
  live?: boolean;
  livePictureRecovery?: boolean;
  startOver?: boolean;
  timeshift?: boolean;
  timeshiftRecoveryAtMs?: number;
  liveWindowStart?: number;
  liveEdge?: number;
  liveMaxDrift?: number;
  lowDelay?: boolean;
  sourceGeneration?: number;
  seekGeneration?: number;
  chapters?: Chapter[];
  livePolicy?: { latencyProfile: 'auto' | 'low' | 'stable'; targetLatencySeconds: number };
}
export type Command = { id: number } & (
  | { type: 'play' | 'pause' | 'pip' | 'fullscreen' | 'catchUp' }
  | { type: 'retry'; position?: number }
  | { type: 'seekBy'; seconds: number }
  | { type: 'switchPath'; pathId: string }
  | { type: 'seek'; seconds: number; local?: boolean; preferSync?: boolean; liveRecovery?: boolean }
  | { type: 'seekPublished'; seconds: number; sourceGeneration: number; seekGeneration: number; pathId: string }
  | { type: 'volume'; value: number }
  | { type: 'mute'; muted?: boolean }
  | { type: 'audio'; trackId: string }
  | { type: 'subtitle'; trackId: string | null }
  | { type: 'speed'; value: number }
  /** The live clock's rate while a channel makes up time it lost (1 = normal). Never the viewer's speed, never
   * shown as one; an engine that cannot change it here (a bitstream to a receiver) stays at normal speed. */
  | { type: 'livePace'; value: number }
  | { type: 'subtitleStyle'; value: string }
  /** A delivery choice, 'name=value' (surround=lossless, immersive=off, speakerLayout=7.1.4, dolbyVision=base-layer). */
  | { type: 'outputPreference'; value: string }
  | { type: 'quality'; renditionId: string | null }
  | { type: 'lowDelay'; enabled: boolean }
);
export type FailureKind = 'network' | 'source' | 'decoder' | 'unsupported' | 'action';
export interface Failure {
  kind: FailureKind;
  message: string;
  recoverable: boolean;
}
/** Session-local evidence survives a successful decoder/backend replacement. */
export interface RecoveryDiagnostic {
  atMilliseconds: number;
  sourceGeneration: number;
  seekGeneration: number;
  positionSeconds: number;
  delivery: Source['delivery'] | null;
  backend: Snapshot['backend'];
  kind: FailureKind;
  message: string;
  bufferAheadSeconds: number | null;
  readAheadSeconds: number | null;
}
export interface LiveSnapshot {
  edgeSeconds: number | null;
  windowStartSeconds: number | null;
  driftSeconds: number | null;
  edgeSource: 'playlist' | 'seekable' | 'server' | null;
  reconnecting: boolean;
  delivery: 'available' | 'waiting-for-publication' | 'segment-delayed' | 'upstream-gap' | 'unknown';
  canCatchUp: boolean;
}
export interface WarmAdmission {
  sessionId: string;
  sourceGeneration: number;
  seekGeneration: number;
  variant: number;
  attempt: number;
  admitted: boolean;
}
export interface Snapshot {
  /** Advisory target requested by the active adaptive VOD probe. */
  warmRung?: { variant: number; attempt: number };
  /** Rate of a completed, unpaced media body, scoped to this load. */
  adaptiveBody?: { bytes: number; bps: number };
  /** A completed direct-file transfer or a counter of actual response-body bytes for this load. */
  directBody?: { bytes: number; bps: number; at: number };
  receivedMediaBytes?: number | null;
  audioShapingState?: 'off' | 'applied' | 'unavailable';
  /** The current route can decode to PCM for shaping, even with the controls off. */
  audioShapingAvailable?: boolean;
  /** The platform joined live because the saved recovery position left the loaded window. */
  timeshiftRecoveryEvicted?: boolean | null;
  sessionId: string | null;
  sourceGeneration: number;
  seekGeneration: number;
  state: 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'recovering' | 'ended' | 'failed';
  sourceId: string | null;
  strategy: Source['strategy'] | null;
  backend: 'file' | 'native-hls' | 'mse' | 'webgpu' | 'aether-original' | 'aether-hls' | null;
  renditionId: string | null;
  qualityIds: string[];
  capabilities: {
    pip: boolean;
    /** Whether supported PiP can be entered with the current media. Defaults to host support. */
    pipReady?: boolean;
    fullscreen: boolean;
    audioSwitch: boolean;
    /** The host can seek within an existing published stream, beyond its local buffer. */
    publishedSeek?: boolean;
  };
  lockedQuality: string | null;
  audioTracks: Track[];
  subtitleTracks: Track[];
  renditions: (Omit<Rendition, 'url'> & { bitrateBps: number; requiredBandwidthBps: number })[];
  video: VideoInfo | null;
  /** Source → output video and audio facts for the info card; absent where the engine does not report them. */
  format?: PlaybackFormat | null;
  currentBitrateBps: number | null;
  requiredBandwidthBps: number | null;
  bufferAheadSeconds: number | null;
  /**
   * A count that grows while the engine gets somewhere with loading (media bytes received, packets
   * demuxed or decoded, startup steps passed), never on a timer; absent or null where the engine
   * cannot tell. Only its growth means anything: the host keeps waiting on a slow start while it grows.
   */
  loadProgress?: number | null;
  throughputHistory: number[];
  speed: number;
  speeds: number[];
  pendingSubtitleTrackId: string | null;
  chapters: Chapter[];
  subtitleError: string | null;
  subtitleStyle: SubtitlePreferences | null;
  subtitleStyleAvailable: boolean;
  subtitleReportingId?: string | null;
  subtitleClientOnly?: boolean;
  audioClientOnly?: boolean;
  /** The viewer's audio and picture delivery choices by name, and the names this engine honours, in menu order. */
  outputPreferences?: Record<string, string>;
  outputPreferencesAvailable?: string[];
  diagnostics?: {
    implementation?: 'vela-core' | 'upstream-controller' | 'vela-aether';
    metadataDiscrepancies: string[];
    subtitleFailures?: string[];
    recoveryHistory?: RecoveryDiagnostic[];
    /** What carries the traffic, where the host can tell: a kind, never a network's name. */
    connection?: 'cable' | 'wifi' | 'cellular' | 'other' | null;
  };
  live: LiveSnapshot | null;
  seekTarget: number | null;
  /** A seek the player began itself: for the system's media controls, or because the window slid past a pause. */
  seekReason?: 'system' | 'window' | null;
  waiting: boolean;
  /** Whether the host has presented video for this source, when it can report a first frame. */
  videoPresented?: boolean;
  /** Frames known to have reached video output on the active load. */
  presentedFrames?: number;
  /** An authoritative local seek range, including an empty range during media setup. */
  liveRecoverySeekable?: readonly { start: number; end: number }[];
  /** The host has selected audio and has no active video output. */
  audioOnlyOutput?: boolean;
  volume: number;
  muted: boolean;
  preparation: 'media-metadata' | 'initial-buffer' | 'starting' | null;
  position: number;
  duration: number | null;
  playable: { start: number; end: number }[];
  /** Title-time ranges the current engine can seek within without opening another source. */
  localSeekRanges?: readonly { start: number; end: number }[];
  throughputBps: number | null;
  droppedFrames: number | null;
  totalFrames: number | null;
  audioTrackIds: string[];
  audioTrackId: string | null;
  pendingAudioTrackId: string | null;
  subtitleTrackId: string | null;
  /** The plan's paths this engine cannot play here, with why (an original file on a plain-http
   * page, a file the browser has no player for); absent where the engine plays every path. */
  unplayablePaths?: { id: string; reason: 'insecure-page' | 'browser' }[];
  failure: Failure | null;
}
export type EngineEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | {
      type: 'error';
      failure: Failure;
      sessionId?: string | null;
      sourceGeneration?: number;
      seekGeneration?: number;
    }
  | ({ type: 'session-command' } & SessionCommandEvent)
  | { type: 'session-refresh'; sessionId: string; reason?: 'original_lost'; positionSeconds?: number; sourceGeneration?: number };

/** Only recovery commands need a refusal delivered back to the engine. */
export interface SessionCommandEvent {
  sessionId: string;
  command: SessionCommand;
  recovery?: boolean;
}

export interface RecoveryRefusal {
  sessionId: string;
  sourceGeneration: number;
  seekGeneration: number;
  idempotencyKey: string;
  smallerPathIds: string[];
}
