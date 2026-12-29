import type { AudioShapingDSP, CaptionInsets, PgsPlaybackWindow, PlaybackSound, RecoveryRefusal, VobSubPlaybackWindow, WarmAdmission } from '@vela/player-api';
import type { BrowserRuntimeServices } from './host/services';
import type { Command, EngineEvent, PlaybackSession, Snapshot } from './model';
import type { BrowserMediaAccess } from './media-auth';
import type { HostContext, ExtendedVideo } from './host/state';
import { retireMediaAuthorization, loadSession, updateSession } from './host/session';
import { observationAllowed, snapshotHost } from './host/telemetry';
import { publishHostState } from './host/events';
import { refuseRecovery } from './host/recovery';
import { rejectCommand } from './host/authorizations';
import { executeCommand, applyPlaybackSound, setSoundPersistence } from './host/commands';
import { disposeHost } from './host/lifecycle';
import { createHostContext } from './host/context';
/** Framework-independent browser host facade; React and native-view adapters share this seam. */
export class PlaybackEngine {
  private readonly context: HostContext;
  constructor(
    video: ExtendedVideo,
    deliver: (event: EngineEvent) => void,
    fullscreenContainer: HTMLElement = video,
    ambient = false,
    mediaAccess: BrowserMediaAccess | undefined,
    runtimes: BrowserRuntimeServices,
    shared = false,
    persistSound = true,
  ) {
    this.context = createHostContext(video, deliver, fullscreenContainer, ambient, mediaAccess, runtimes, shared, persistSound);
  }
  setWarmAdmission(result: WarmAdmission) {
    const current = this.snapshot();
    if (result.sessionId === current.sessionId && result.sourceGeneration === current.sourceGeneration &&
      result.seekGeneration === current.seekGeneration) {
      this.context.media.pipeline?.resolveWarm(result.variant, result.attempt, result.admitted);
    }
  }
  setCaptionInsets(insets: CaptionInsets | undefined) {
    this.context.surface.captionInsets = insets;
  }
  setImageSubtitleWindows(pgsWindow?: PgsPlaybackWindow, vobSubWindow?: VobSubPlaybackWindow) {
    this.context.surface.pgsWindow = pgsWindow;
    this.context.surface.vobSubWindow = vobSubWindow;
  }
  setAmbient(ambient: boolean) {
    this.context.surface.ambient = ambient;
  }
  setSoundPersistence(persist: boolean) {
    setSoundPersistence(this.context, persist);
  }
  setSound(sound: PlaybackSound) {
    applyPlaybackSound(this.context, sound);
    publishHostState(this.context);
  }
  setAudioShaping(settings: AudioShapingDSP | undefined) {
    this.context.surface.audioShaping = settings;
    this.context.media.runtime?.setAudioShaping?.(settings);
    publishHostState(this.context, true);
  }
  get video() {
    return this.context.surface.video;
  }
  get controller() {
    return this.context.session.controller;
  }
  /** A server/principal/credential switch retires every old private reader. */
  retireMediaAuthorization() {
    return retireMediaAuthorization(this.context);
  }
  get observationAllowed() {
    return observationAllowed(this.context);
  }
  get clampedSeekId() {
    return this.context.session.clampedSeekId;
  }
  get publishedSeekPosition() {
    const seek = this.context.session.pendingSeek;
    return seek?.published ? seek.position : undefined;
  }
  snapshot(): Snapshot {
    return snapshotHost(this.context);
  }
  load(session: PlaybackSession) {
    return loadSession(this.context, session);
  }
  /** A server readiness/observation revision is not a new playback attempt. */
  updateSession(session: PlaybackSession) {
    return updateSession(this.context, session);
  }
  refuseRecovery(result: RecoveryRefusal) { refuseRecovery(this.context, result); }
  rejectCommand(message: string) {
    return rejectCommand(this.context, message);
  }
  command(command: Command) {
    return executeCommand(this.context, command);
  }
  dispose() {
    return disposeHost(this.context);
  }
}
