// The contract's events in modules/vela-player/web/engine/model.ts shapes: snapshots, observations (at most one
// a second), errors, session commands and session
// refreshes. The same shapes as the Apple implementation (ios/PlayerReport.swift).
package app.ether.vela.player

import android.os.SystemClock
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

internal fun Map<String, Any?>.discoveredSubtitleId(original: Boolean): String? {
  if (this["type"] != "sub" || this["external"] == true || this["plan-id"] != null) return null
  val id = this["id"] as? Long ?: return null
  return this["caption-id"] as? String ?: if (original) "mpv-sub-$id" else null
}

internal class PlayerReport(
  private val emitSnapshot: (Map<String, Any?>) -> Unit,
  private val emitObservation: (Map<String, Any?>) -> Unit,
  private val emitError: (Map<String, Any?>) -> Unit,
  private val emitSessionCommand: (Map<String, Any?>) -> Unit,
  private val emitSessionRefresh: (Map<String, Any?>) -> Unit,
) {
  var pathId = ""
    private set
  private var source: Pair<String, String?>? = null
  var audioTrackId: String? = null
  var subtitleTrackId: String? = null
  var audioClientOnly = false
  var subtitleClientOnly = false
  var backend: String? = null
  var volume = 1.0
  var muted = false
  /** A muted preview reports its state but sends the server no observations. */
  var ambient = false
  var holdingGuidePicture = false
  /** The viewer's text subtitle appearance; a preview offers none. */
  var subtitleLook = SubtitleLook()
  /** The display mode and frame-rate match for a video frame rate (PlayerHost). */
  var display: (Double?) -> Map<String, Any> = { emptyMap() }
  /** The server is applying a seek: observations wait for the plan that answers it. */
  var awaitingSeek = false
  /** Why the seek under way was made, when the command prop did not ask for it: "system" or "window". */
  var seekReason: String? = null
  /** The viewer's delivery choices (OutputPreferences), and whether the route takes any encoded format. */
  var output = OutputPreferences()
  var routePassthrough = false
  var television = false
  /** Whether this view can open the picture-in-picture window now. */
  var pictureInPicture: () -> Boolean = { false }

  private var plan: PlaybackPlan? = null
  private var previewing = false
  private var sequence = 0
  private var lastSnapshot = 0L
  private var lastAdaptiveBody: Map<String, Number>? = null
  private var lastWarmRung: Map<String, Int>? = null
  private var lastPhase = ""
  private var lastVideoPresented = false
  private var lastObservation = 0L
  private var lastPublishedSeekPosition: Double? = null
  private var endedReported = ""
  private var planFailureKey: String? = null
  private var failureReported = ""
  /** Playback is behind live enough to tell the viewer (LiveTimeline.behind), held between snapshots. */
  private var liveBehind = false
  private val isoTime = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
    timeZone = TimeZone.getTimeZone("UTC")
  }

  /** Asks the playback controller to apply a session command (packages/protocol SessionCommand) for the
   * current generations; it answers with a newer plan. */
  fun sessionCommand(fields: Map<String, Any?>, recovery: Boolean = false) {
    val plan = plan ?: return
    val command = fields + mapOf(
      "sourceGeneration" to plan.sourceGeneration,
      "seekGeneration" to plan.seekGeneration,
      "idempotencyKey" to (fields["idempotencyKey"] ?: UUID.randomUUID().toString()),
    )
    emitSessionCommand(mapOf("sessionId" to plan.sessionId, "command" to command, "recovery" to recovery))
  }

  /** Asks for a fresh plan: the grant behind the media URL has expired or was revoked. */
  fun sessionRefresh(originalLost: Boolean = false, positionSeconds: Double? = null) {
    val plan = plan ?: return
    emitSessionRefresh(mapOf("sessionId" to plan.sessionId) +
      if (originalLost) mapOf("reason" to "original_lost", "positionSeconds" to (positionSeconds ?: plan.positionSeconds),
        "sourceGeneration" to plan.sourceGeneration) else mapOf("refusedRevision" to plan.revision))
  }

  /** A preview plays: snapshots and errors without a session, and no observations. */
  fun adoptPreview() {
    plan = null
    previewing = true
    clearSource()
    backend = "media3-preview"
    audioTrackId = null
    subtitleTrackId = null
  }

  /** The decoder can keep reporting the previous load while the next plan prepares. */
  fun bindSource(plan: PlaybackPlan, path: PlanPath) {
    pathId = path.id
    source = plan.sourceKey(path) to path.url
  }

  fun clearSource() {
    pathId = ""
    source = null
    planFailureKey = null
    lastPublishedSeekPosition = null
  }

  fun hasSource(plan: PlaybackPlan): Boolean =
    plan.selectedPath?.let { source == (plan.sourceKey(it) to it.url) } == true

  /** A newer plan: the server's track choices, unless the viewer made their own on the device. */
  fun adopt(plan: PlaybackPlan, newSession: Boolean) {
    val versionChanged = plan.changesVersion(this.plan)
    this.plan = plan
    previewing = false
    if (newSession || versionChanged) {
      audioClientOnly = false
      subtitleClientOnly = false
    }
    if (newSession) {
      sequence = 0
      liveBehind = false
    }
    if (!audioClientOnly) {
      audioTrackId = plan.selectedAudioTrackId
    }
    if (!subtitleClientOnly) {
      subtitleTrackId = plan.selectedSubtitleTrackId
    }
  }

  /** Reports the state: a snapshot when due or when the phase changed, an observation when due. */
  fun publish(state: PlayerState, seekTarget: Double?, force: Boolean = false, previewFramePresented: Boolean = true, planFailure: Boolean = false) {
    val plan = plan
    if (plan == null && !previewing) {
      return
    }
    val current = previewing || plan?.let(::hasSource) == true
    val failureKey = state.failure?.let { "${plan?.let(::generation) ?: "preview"}:$it" }
    if (planFailure) planFailureKey = failureKey
    val failure = state.failure?.takeIf { current || failureKey == planFailureKey }
    val playbackPhase = if (!current && failure == null) "loading" else phase(state, seekTarget)
    val videoPresented = current && state.hasFrame
    val phase = if (previewing && playbackPhase == "playing" && !previewFramePresented) "loading" else playbackPhase
    val now = SystemClock.elapsedRealtime()
    // During settled playback the clock displays whole seconds. Send phase changes, seeks and
    // explicit command results promptly without serializing the full track list four times a second.
    val snapshotInterval = if (phase == "playing" && videoPresented && seekTarget == null) 1_000L else 250L
    val warmRung = state.warmRung.takeIf { current }
    val adaptiveBody = state.adaptiveBody.takeIf { current }
    val firstBody = lastAdaptiveBody == null && adaptiveBody != null
    // A new warm hint must reach the controller before the rendition's first network requests.
    if (force || firstBody || (warmRung != null && warmRung != lastWarmRung) || state.timeshiftRecoveryEvicted || phase != lastPhase || videoPresented != lastVideoPresented ||
      now - lastSnapshot >= snapshotInterval) {
      if (ambient && videoPresented && (phase != lastPhase || !lastVideoPresented)) {
        plan?.playActionId?.let { PlayStartLog.mark(it, "preview_snapshot", now, "phase" to phase) }
      }
      lastSnapshot = now
      lastWarmRung = warmRung
      lastAdaptiveBody = adaptiveBody
      lastPhase = phase
      lastVideoPresented = videoPresented
      val payload = snapshot(plan, state, phase, seekTarget, current, failure)
      state.timeshiftRecoveryEvicted = false
      emitSnapshot(payload)
    }
    if (failure != null && failureKey != null && failureKey != failureReported) {
      failureReported = failureKey
      emitError(mapOf("kind" to state.failureKind, "message" to failure, "recoverable" to false))
      plan?.let { observe(it, state, force = true) }
      return
    }
    plan?.let { observe(it, state, force = false) }
  }

  private fun audioOnlyOutput(plan: PlaybackPlan?, state: PlayerState): Boolean =
    plan?.audioOnly == true || state.audioWithoutSurface || (state.audioId != null &&
      !state.hasVideoTrack && state.format.video == null && plan?.selectedPath?.expectsVideo != true)

  /** The snapshot's state; a preview reports only loading, playing, paused, ended or failed. */
  private fun phase(state: PlayerState, seekTarget: Double?): String {
    val phase = state.phase
    if (holdingGuidePicture && state.hasFrame && phase == PlayerState.Phase.PAUSED) return "playing"
    if (ambient && !audioOnlyOutput(plan, state) && phase == PlayerState.Phase.PLAYING && !state.hasFrame) return "loading"
    if (phase == PlayerState.Phase.LOADING && seekTarget != null && !previewing) {
      return "buffering"
    }
    if (phase == PlayerState.Phase.BUFFERING && previewing) {
      return "loading"
    }
    return phase.wire
  }

  // Snapshot

  private fun snapshot(plan: PlaybackPlan?, state: PlayerState, phase: String, seekTarget: Double?, current: Boolean, failure: String?): Map<String, Any?> {
    val waiting = phase == "loading" || phase == "buffering"
    return mapOf(
      "sessionId" to (plan?.sessionId ?: ""),
      "warmRung" to state.warmRung.takeIf { current },
      "adaptiveBody" to state.adaptiveBody.takeIf { current },
      "sourceGeneration" to (plan?.sourceGeneration ?: 0),
      "seekGeneration" to (plan?.seekGeneration ?: 0),
      "timeshiftRecoveryEvicted" to state.timeshiftRecoveryEvicted.takeIf { it },
      "state" to phase,
      "audioShapingState" to state.audioShapingState.takeIf { current && !previewing },
      "capabilities" to mapOf("pip" to (!previewing && pictureInPicture()), "fullscreen" to false,
        "audioSwitch" to !previewing, "publishedSeek" to (!previewing && current)),
      "qualityIds" to emptyList<String>(),
      "renditions" to emptyList<Any>(),
      "audioTracks" to plan?.audioTracks.orEmpty().map { it.snapshot },
      "subtitleTracks" to (plan?.subtitleTracks.orEmpty().map { it.snapshot } + state.tracks.mapNotNull { track ->
        if (!current) return@mapNotNull null
        val id = track.discoveredSubtitleId(plan?.selectedPath?.isOriginalFile == true) ?: return@mapNotNull null
        val caption = track["caption-id"] != null
        val label = track["title"] ?: if (caption) "" else track["lang"] ?: "Subtitle ${track["id"]}"
        buildMap<String, Any?> {
          put("id", id)
          put("label", label)
          put("language", track["lang"] ?: "und")
          put("codec", track["codec"] ?: "")
          track["caption-service"]?.let { put("captionService", it) }
        }
      }),
      "audioTrackIds" to plan?.audioTracks.orEmpty().map { it.id },
      "chapters" to plan?.chapters.orEmpty().map { it.snapshot },
      "throughputHistory" to listOfNotNull(throughput(state)),
      "speed" to if (previewing || plan?.live == true) 1.0 else state.speed,
      "speeds" to if (previewing) listOf(1.0) else PlaybackSpeed.offered(plan?.live == true, current && state.format.passthrough),
      "outputPreferences" to if (previewing) null else output.values,
      "outputPreferencesAvailable" to if (previewing) emptyList() else
        output.available(state.format.route?.passthrough?.isNotEmpty() ?: routePassthrough, television),
      "subtitleStyleAvailable" to !previewing,
      "subtitleClientOnly" to subtitleClientOnly,
      "audioClientOnly" to audioClientOnly,
      "diagnostics" to mapOf("implementation" to "vela-media3", "metadataDiscrepancies" to emptyList<String>(),
        "connection" to NetworkMetering.connection),
      "waiting" to waiting,
      "volume" to volume,
      "muted" to muted,
      "position" to (seekTarget ?: state.position),
      "localSeekRanges" to state.localSeekRange?.takeIf { current && !previewing }?.let {
        listOf(mapOf("start" to it.first, "end" to it.second))
      },
      "playable" to playable(state).map { mapOf("start" to it.first, "end" to it.second) },
      "sourceId" to pathId.takeIf { current && it.isNotEmpty() },
      "strategy" to plan?.selectedPath?.kind?.takeIf { current },
      "backend" to backend?.takeIf { current },
      "renditionId" to null,
      "lockedQuality" to null,
      "video" to if (current) video(state) else null,
      "videoPresented" to (current && state.hasFrame),
      "audioOnlyOutput" to (current && audioOnlyOutput(plan, state)),
      "format" to if (current && !previewing) format(state) else null,
      "currentBitrateBps" to state.videoBitrate?.takeIf { current },
      "requiredBandwidthBps" to null,
      "bufferAheadSeconds" to state.cacheAhead,
      "loadProgress" to state.receivedBytes,
      "receivedMediaBytes" to (if (plan?.live == true) state.liveMediaBytes else state.receivedBytes).takeIf { current },
      "presentedFrames" to state.totalFrames?.let { it - (state.droppedFrames ?: 0L) }?.takeIf { current && !previewing },
      "pendingSubtitleTrackId" to null,
      // The film plays on without a subtitle whose file can't be read; the menu says why none shows.
      "subtitleError" to if (current && subtitleFailed(state)) "Subtitle could not be loaded" else null,
      "subtitleStyle" to if (previewing) null else subtitleLook.snapshot,
      "live" to if (plan?.live == true) live(state, seekTarget) else null,
      "seekTarget" to seekTarget,
      "seekReason" to seekReason.takeIf { seekTarget != null },
      "preparation" to preparation(state, phase),
      "duration" to if (plan?.live == true) null else state.duration,
      "throughputBps" to throughput(state),
      "droppedFrames" to state.droppedFrames,
      "totalFrames" to state.totalFrames,
      "audioTrackId" to if (current) (audioTrackId ?: plan?.audioTracks?.firstOrNull { track ->
        state.audioId != null && state.carriedTrackId("audio", track.id) == state.audioId
      }?.id) else null,
      "pendingAudioTrackId" to null,
      "subtitleTrackId" to subtitleTrackId.takeUnless { current && subtitleFailed(state) },
      "failure" to failure?.let { mapOf("kind" to state.failureKind, "message" to it, "recoverable" to false) },
    )
  }

  private fun subtitleFailed(state: PlayerState) = subtitleTrackId != null && subtitleTrackId in state.failedSubtitles

  private var loggedFormat: Map<String, Any?>? = null

  /** Snapshot.format, logged when it changes so a device's logcat shows what the info card shows. */
  private fun format(state: PlayerState): Map<String, Any?> {
    val format = state.format.snapshot(display(state.format.frameRate ?: state.frameRate))
    if (format != loggedFormat) {
      loggedFormat = format
      android.util.Log.i("vela-media3", "format $format")
    }
    return format
  }

  private fun preparation(state: PlayerState, phase: String): String? {
    if (phase != "loading") {
      return null
    }
    return if (state.tracks.isEmpty()) "media-metadata" else "initial-buffer"
  }

  /** The model.ts LiveSnapshot: window bounds in the same clock as position, and the live lag. */
  private fun live(state: PlayerState, seekTarget: Double?): Map<String, Any?> {
    val position = seekTarget ?: state.position
    val window = state.live
    val lag = window?.let { LiveTimeline.lag(it, position) }
    liveBehind = window != null && LiveTimeline.behind(lag, liveBehind, window.segment) &&
      LiveTimeline.catchUpTarget(window, position) != null
    // Waiting for data is `waiting`, never a reconnect: a live start runs through its first pieces.
    val reconnecting = state.reconnecting
    return mapOf(
      "edgeSeconds" to window?.edge,
      "windowStartSeconds" to window?.start,
      "driftSeconds" to if (liveBehind) lag else 0.0,
      "edgeSource" to window?.source,
      "reconnecting" to reconnecting,
      "delivery" to if (window != null && !reconnecting) "available" else "unknown",
      "canCatchUp" to liveBehind,
    )
  }

  private fun video(state: PlayerState): Map<String, Any?>? {
    val width = state.videoParams["w"] as? Long ?: return null
    val height = state.videoParams["h"] as? Long ?: return null
    return mapOf(
      "width" to width,
      "height" to height,
      "codec" to (state.videoCodec ?: ""),
      "dynamicRange" to state.dynamicRange,
    )
  }

  private fun throughput(state: PlayerState): Double? = state.cacheSpeed?.let { it * 8.0 }

  private fun playable(state: PlayerState): List<Pair<Double, Double>> {
    val ahead = state.cacheAhead ?: return emptyList()
    return listOf(state.position to state.position + ahead)
  }

  // Observation

  private fun observe(plan: PlaybackPlan, state: PlayerState, force: Boolean) {
    if (ambient || !hasSource(plan) || (awaitingSeek && !force)) {
      return
    }
    val publishedPosition = state.publishedSeekPosition
    val publishedSeekChanged = publishedPosition != lastPublishedSeekPosition
    val ended = publishedPosition == null && state.phase == PlayerState.Phase.ENDED
    val generation = generation(plan)
    if (ended && endedReported == generation) {
      return
    }
    val now = SystemClock.elapsedRealtime()
    val due = now - lastObservation >= 1000 && state.phase != PlayerState.Phase.LOADING
    if (!force && !ended && !due && !publishedSeekChanged) {
      return
    }
    lastObservation = now
    lastPublishedSeekPosition = publishedPosition
    if (ended) {
      endedReported = generation
    }
    sequence += 1
    val observation = mutableMapOf<String, Any?>(
      "idempotencyKey" to "$generation:$sequence",
      "sourceGeneration" to plan.sourceGeneration,
      "seekGeneration" to plan.seekGeneration,
      "sequence" to sequence,
      "observedAt" to isoTime.format(Date()),
      "positionSeconds" to (publishedPosition ?: state.position),
      "state" to if (publishedPosition != null) "buffering" else observedState(state.phase),
      "playableRanges" to if (publishedPosition != null) emptyList() else
        playable(state).map { mapOf("startSeconds" to it.first, "endSeconds" to it.second) },
      "selectedPathId" to pathId,
    )
    state.droppedFrames?.let { observation["droppedFrames"] = it }
    if (!audioClientOnly) {
      audioTrackId?.let { observation["audioTrackId"] = it }
    }
    if (!subtitleClientOnly && !subtitleFailed(state)) {
      observation["subtitleTrackId"] = subtitleTrackId
    }
    state.failure?.let { observation["error"] = mapOf("class" to errorClass(state.failureKind), "message" to it) }
    emitObservation(mapOf("sessionId" to plan.sessionId, "observation" to observation))
  }

  private fun generation(plan: PlaybackPlan) = "${plan.sessionId}:${plan.sourceGeneration}:${plan.seekGeneration}"

  private fun observedState(phase: PlayerState.Phase): String = when (phase) {
    PlayerState.Phase.PLAYING -> "playing"
    PlayerState.Phase.PAUSED -> "paused"
    PlayerState.Phase.ENDED -> "ended"
    else -> "buffering"
  }

  private fun errorClass(kind: String): String = when (kind) {
    "decoder" -> "decoder"
    "network" -> "transient"
    else -> "source"
  }
}
