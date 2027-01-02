package app.ether.vela.player

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Surface
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal interface PlayerHost {
  /** The Surface engine draws into, when it exists. */
  val surface: Surface?
  fun videoSize(width: Int, height: Int)
  fun subtitles(cues: androidx.media3.common.text.CueGroup)
  fun assTrackSelected(selected: Boolean)
  /** Display mode matching for the window the view is in. */
  fun preferDisplay(facts: VideoFacts?, onModeSwitch: () -> Unit = {})
  fun describeDisplay(): String
  /** The display mode and frame-rate match state for the info card. */
  fun displayOutput(frameRate: Double?): Map<String, Any>
  fun keepScreenOn(on: Boolean)
  /** Draws text subtitles in the viewer's appearance, and keeps it for the next title. */
  fun subtitleLook(look: SubtitleLook, persist: Boolean)
  /** Picture-in-picture (phones and tablets): whether this full-screen view's video plays, null when it shows
   * none (stopped, a preview or a tile). */
  fun pictureInPicture(playing: Boolean?)
  /** Opens the picture-in-picture window: null when it opened, else why not. */
  fun enterPictureInPicture(): String?
  val pictureInPictureSupported: Boolean
}

internal class PlayerController(
  private val context: Context,
  private val host: PlayerHost,
  private val report: PlayerReport,
) : SessionOwner {
  private val main = Handler(Looper.getMainLooper())
  private val preferences = context.getSharedPreferences("vela.player", Context.MODE_PRIVATE)
  /** The viewer's delivery choices, kept per device (OutputPreferences). */
  private var output = OutputPreferences.from { preferences.getString("output.$it", null) }
  /** The viewer's playback speed for this view, applied to every engine it starts (live plays at 1×). */
  private var speed = 1.0
  init {
    report.display = { if (ownsDisplay) host.displayOutput(it) else emptyMap() }
    report.output = output
    report.television = context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_TYPE_MASK ==
      android.content.res.Configuration.UI_MODE_TYPE_TELEVISION
    report.pictureInPicture = { ownsDisplay && engine != null && state.loaded && host.pictureInPictureSupported }
  }
  private var engine: PlaybackEngine? = null
  private var audioShaping: ShapingSettings? = null

  fun setAudioShaping(value: ShapingSettings?) {
    audioShaping = value
    engine?.setAudioShaping(value)
  }
  private var foreground = true
  private val recovery = PathRecovery()
  private var tunneledPlayback = TunneledPlaybackRecovery()
  private var recovering = false
  private var readRetryStarted = 0L
  private var readRetryAttempt = 0
  private var readRetryPosition = 0.0
  private var readRetry: Runnable? = null
  private var state = PlayerState()
  private var plan: PlaybackPlan? = null
  private var trackContinuation: Pair<String, AdaptiveContinuation>? = null
  private var activeSource = ""
  private var startedLiveSession = ""
  private var lastCommand = -1
  private var pendingSeek: Double? = null
    set(value) {
      field = value
      if (value == null) report.seekReason = null
    }
  /** A seek the server applies (its HLS, an extra): sent as a session command, made when its plan arrives. */
  private var awaitedSeek: Double? = null
  /** A start-over plan's position, checked once its live window is known: live HLS may join at the edge. */
  private var pendingLiveStart: Double? = null
  private var wantsPlay = true
  private var guideMotion = false
  /** With or without sound: a TV preview is heard by default, and the box needs the bandwidth either way. */
  private val holdingGuidePicture get() = guideMotion && ambient && state.hasFrame
  private val playWhenAllowed get() = wantsPlay && !holdingGuidePicture
  val retainingGuideFrame get() = holdingGuidePicture
  private var preroll = false
  private var displayFacts: VideoFacts? = null
  private var awaitingDisplayFacts = false
  private val displaySwitch = DisplaySwitchAudioMonitor(context, main)
  private var loggedOutput = false
  var promotePreview = false

  /** A preview: no display matching, no screen-on, no observations. */
  var ambient = false
    set(value) {
      if (value && !field) clearPlaybackDisplay()
      if (value) MediaSessionHub.release(this)
      if (!value) guideMotion = false
      if (promotePreview && field != value) (engine as? Media3Engine)?.setAudioFocus(!value)
      field = value
      report.ambient = value
      updateDefaultMute()
      updateGuidePicture()
    }

  /** One tile of a multiview grid: muted until a mute command, never the display's mode. */
  var tile: Int? = null
    set(value) {
      if (value != null && field == null) clearPlaybackDisplay()
      if (value != null) MediaSessionHub.release(this)
      field = value
      updateDefaultMute()
    }
  private var muteCommanded = false

  private fun updateDefaultMute() {
    if (muteCommanded) return
    val muted = ambient || tile != null
    if (muted == report.muted) return
    report.muted = muted
    applyOutputVolume()
  }

  private fun applyOutputVolume() {
    engine?.volume(if (report.muted) 0f else report.volume.toFloat())
    updateGuidePicture()
  }

  fun setGuideMotion(hold: Boolean) {
    if (!ambient || guideMotion == hold) return
    guideMotion = hold
    updateGuidePicture()
  }

  private fun updateGuidePicture() {
    val hold = holdingGuidePicture
    if (report.holdingGuidePicture == hold) return
    report.holdingGuidePicture = hold
    engine?.play(playWhenAllowed)
  }

  private var previewPictureInPicture = false

  fun setPreviewPictureInPicture(enabled: Boolean) {
    previewPictureInPicture = enabled
    updatePictureInPicture()
  }

  private fun updatePictureInPicture() {
    val previewEligible = ambient && promotePreview && previewPictureInPicture
    if (engine == null || !ownsDisplay && !previewEligible) {
      host.pictureInPicture(null)
      return
    }
    host.pictureInPicture(!state.paused && state.failure == null && (ownsDisplay || state.hasFrame))
  }

  /** Whether this view may set the display's mode: full watch only, never a preview or a tile. */
  private val ownsDisplay: Boolean get() = !ambient && !preroll && tile == null

  fun setPreroll(enabled: Boolean) {
    if (preroll == enabled) return
    preroll = enabled
    wantsPlay = !enabled
    val current = engine as? Media3Engine ?: return
    current.setAudioFocus(ownsDisplay)
    current.play(playWhenAllowed)
    if (ownsDisplay) {
      preferPlaybackDisplay()
      if (systemMediaControls) MediaSessionHub.claim(context, this)
    }
  }

  // The system's media session (notification, lock screen, Bluetooth, Assistant): full watch only.
  var systemMediaControls = true
    set(value) {
      if (field == value) return
      field = value
      if (!value) MediaSessionHub.release(this)
      else if (ownsDisplay && engine != null) MediaSessionHub.claim(context, this)
    }

  private var info: SessionInfo? = null

  /** The title, subtitle and artwork the system shows (the contract's `metadata` prop). */
  fun setMetadata(value: Map<String, Any?>?) {
    val next = value?.let { map ->
      SessionInfo(map.text("title") ?: "", map.text("subtitle") ?: "", "", map.text("artworkUrl")?.let(MediaAccessStore::resolve))
    }
    if (info == next) return
    info = next
    MediaSessionHub.update(this)
  }

  override val sessionPlayer: androidx.media3.common.Player? get() = engine?.sessionPlayer
  override val sessionPreparingSource: Boolean get() = engine?.preparingSource == true
  override val sessionHasTitleTimeline: Boolean get() = plan?.let { !it.live || it.startOver } == true
  override val sessionPositionOffsetMs: Long get() = ((engine?.titleSeconds(0.0) ?: 0.0) * 1000).toLong()
  override var videoSeekSteps = SessionSeekSteps(10.0, 10.0)
    private set

  fun setSeekSteps(value: Map<String, Any?>?) {
    val next = SessionSeekSteps(
      (value?.get("back") as? Number)?.toDouble() ?: 10.0,
      (value?.get("forward") as? Number)?.toDouble() ?: 10.0,
      value?.get("backLabel") as? String,
      value?.get("forwardLabel") as? String,
    )
    if (videoSeekSteps == next) return
    videoSeekSteps = next
    MediaSessionHub.update(this)
  }

  override val sessionStyle: SessionStyle get() = SessionStyle.VIDEO
  override val sessionMetadata: androidx.media3.common.MediaMetadata? get() = (info ?: SessionInfo("", "", "", null)).metadata(spoken = false, video = true)

  /** A system command, through the same paths as the `command` prop. */
  override fun sessionCommand(command: String, seconds: Double?) {
    when (command) {
      "play" -> perform(mapOf("type" to "play"))
      "pause" -> perform(mapOf("type" to "pause"))
      "skip" -> systemSeek("seekBy", seconds)
      // A channel has no beginning to go to: a place before its window is not one the viewer saw.
      "seek" -> if (plan?.live != true || !LiveTimeline.isBefore(state.live, seconds)) systemSeek("seek", seconds)
      else -> return
    }
    report.publish(state, pendingSeek, force = true)
  }

  private fun systemSeek(type: String, seconds: Double?) {
    if (seconds == null) return
    report.seekReason = "system"
    if (perform(mapOf("type" to type, "seconds" to seconds)) != null) report.seekReason = null
  }

  /** Direct play: the playing source is an original file, so seeks and its tracks are the view's own. */
  private val playsOriginal: Boolean
    get() = plan?.selectedPath?.isOriginalFile == true

  // Props

  fun setPlan(value: Map<String, Any?>?) {
    if (value == null) {
      // The TV watch view can stay mounted between episode plans.
      stop()
      activeSource = ""
      return
    }
    val next = PlaybackPlan.from(value) ?: return
    val previous = plan
    if (previous != null && previous.sessionId == next.sessionId) {
      val stale = next.revision <= previous.revision ||
        next.sourceGeneration < previous.sourceGeneration ||
        next.seekGeneration < previous.seekGeneration
      if (stale) {
        return
      }
    }
    if (previous?.sessionId != next.sessionId) {
      stop()
      pendingSeek = null
      pendingLiveStart = null
      tunneledPlayback = TunneledPlaybackRecovery()
      recovering = false
      if (previous != null) wantsPlay = !preroll
    }
    plan = next
    report.adopt(next, newSession = previous?.sessionId != next.sessionId)
    if (recovering && recovery.preparing(next) && recovery.awaitsFallback(next)) {
      if (next.fallbackState in listOf("idle", "preparing")) return
      recovery.retire()
      val command = if (next.fallbackState == "ready") recovery.next(next, state.position) else null
      if (command != null) report.sessionCommand(command, recovery = true)
      else failPathRecovery()
      return
    }
    val path = next.selectedPath ?: return
    val source = next.sourceKey(path)
    val sameFile = previous != null && report.hasSource(previous) && path.isOriginalFile &&
      previous?.selectedPath?.isOriginalFile == true &&
      (previous?.selectedPath?.url == path.url || (path.sourceId != null && previous?.selectedPath?.sourceId == path.sourceId && previous?.selectedPath?.timelineId == path.timelineId)) && previous?.selectedPath?.id == path.id
    val tracksChanged = previous?.selectedAudioTrackId != next.selectedAudioTrackId || previous?.selectedSubtitleTrackId != next.selectedSubtitleTrackId
    // A fresh media URL can carry a replacement grant for the same source.
    val sameLoad = source == activeSource && report.hasSource(next)
    if (sameLoad || (activeSource.isNotEmpty() && sameFile && tracksChanged && previous?.seekGeneration == next.seekGeneration)) {
      activeSource = source
      report.bindSource(next, path)
      if (previous != null && next.seekGeneration != previous.seekGeneration) {
        seekConfirmed(next.positionSeconds, toLiveEdge = next.joinsLiveEdge)
      }
      // A subtitle the server just added (searched for and downloaded): Media3 takes a sidecar only
      // when the item is prepared, so the same media is prepared again where it plays, with it.
      val client = engine
      val reload = path.url?.let(MediaAccessStore::resolve)
      if (previous != null && !next.live && client != null && reload != null && path.readiness == "ready" &&
        (next.renderableSidecarIds() - previous.renderableSidecarIds()).isNotEmpty()) {
        client.load(reload, next, state.position, keepAdaptive = true)
        client.play(playWhenAllowed)
        report.publish(state, pendingSeek, force = true)
        return
      }
      applyTracks()
      return
    }
    val trackReload = previous != null && previous.sessionId == next.sessionId && !next.live && tracksChanged &&
      previous.selectedVersionId == next.selectedVersionId && previous.selectedPath?.id == path.id &&
      previous.selectedPath?.sourceId == path.sourceId
    if (trackReload) {
      (engine as? Media3Engine)?.adaptiveContinuation()?.let { trackContinuation = source to it }
    }
    val url = path.url?.let(MediaAccessStore::resolve)
    if (path.readiness != "ready" || url == null) {
      // Preparing or on demand: the chrome shows loading until a ready path arrives.
      report.publish(state, pendingSeek, force = true)
      return
    }
    val firstJoin = next.live && startedLiveSession != next.sessionId
    val position = next.positionForLoad(firstJoin)
    val recoveryAtMs = next.timeshiftRecoveryAtMs.takeIf { firstJoin && position != null }
    if (next.live) startedLiveSession = next.sessionId
    val continuation = trackContinuation?.takeIf { it.first == source }?.second
    start(next, path, url, source, position,
      recoveryAtMs = recoveryAtMs, continuation = continuation)
    if (firstJoin && next.startOver) pendingLiveStart = next.positionSeconds
  }

  fun setServerError(failure: Map<String, Any?>?) {
    val message = failure?.text("message") ?: return
    state.failure = message
    state.failureKind = failure.text("kind") ?: "source"
    activeSource = ""
    readRetry?.let { main.removeCallbacks(it) }
    readRetry = null
    engine?.play(false)
    engine?.stopPlayback()
    report.publish(state, null, force = true, planFailure = true)
  }

  fun warmAdmission(fields: Map<String, Any?>) { engine?.warmAdmission(fields) }

  fun setSound(sound: Map<String, Any?>) {
    val muted = sound["muted"] as? Boolean
    val volume = sound.number("volume")?.coerceIn(0.0, 1.0)
    if (muted != null) muteCommanded = true
    val nextMuted = muted ?: report.muted
    val nextVolume = volume ?: report.volume
    if (nextMuted == report.muted && nextVolume == report.volume) return
    report.muted = nextMuted
    report.volume = nextVolume
    applyOutputVolume()
    report.publish(state, pendingSeek, force = true)
  }

  fun bufferedSeek(request: Map<String, Any?>): Map<String, Any?>? {
    val active = plan ?: return null
    val id = request.int("id") ?: return null
    val after = request.int("afterId") ?: return null
    val seconds = request.number("seconds") ?: return null
    // Leave delivery to the prop if it has a preceding command to apply, or if
    // the target no longer belongs to the loaded buffer. The prop can fall back
    // to the server seek route, and the controller deduplicates it by command ID.
    if (id <= lastCommand || (after > 0 && lastCommand < after) ||
        request["sessionId"] != active.sessionId || request.int("sourceGeneration") != active.sourceGeneration ||
        request.int("seekGeneration") != active.seekGeneration || request["pathId"] != active.selectedPathId ||
        !canSeekBuffered(seconds)) return null
    return setCommand(mapOf("id" to id, "type" to "seek", "seconds" to seconds, "local" to true, "preferSync" to true))
  }

  /** Performs a command once; the result is the command event's payload. */
  fun setCommand(command: Map<String, Any?>?): Map<String, Any?>? {
    val id = command?.int("id") ?: return null
    if (id <= lastCommand) {
      return null
    }
    lastCommand = id
    report.seekReason = null
    val failure = perform(command)
    val result = mutableMapOf<String, Any?>("id" to id, "ok" to (failure == null))
    if (failure != null) {
      result["failure"] = mapOf("kind" to "action", "message" to failure, "recoverable" to true)
    }
    report.publish(state, pendingSeek, force = true)
    return result
  }

  // Surface

  fun surfaceCreated(surface: Surface) {
    engine?.attach(surface)
    if (ownsDisplay) {
      preferPlaybackDisplay()
    }
  }

  fun surfaceChanged(width: Int, height: Int) {
    // Surface geometry is owned by SurfaceView.
  }

  fun surfaceDestroyed() {
    engine?.attach(null)
  }

  /** Keep picture-in-picture running, but stop tracking its startup once the activity leaves. */
  fun enterBackground(keepPlaying: Boolean = false) {
    foreground = false
    engine?.setForeground(false)
    if (!keepPlaying && !ambient && engine != null) {
      wantsPlay = false
      engine?.play(false)
    }
  }

  fun enterForeground() {
    foreground = true
    engine?.setForeground(true)
    updatePictureInPicture()
  }

  fun release() {
    stop()
    clearPlaybackDisplay()
    report.publish(state, null, force = true)
  }

  /** Forget the previous plan when a preview takes over this view. */
  fun releaseForPreview() {
    release()
    plan = null
    activeSource = ""
  }

  // Playback

  private fun start(plan: PlaybackPlan, path: PlanPath, url: Uri, source: String, position: Double?,
                    recoveryAtMs: Double? = null, windowOffset: Boolean = false, continuation: AdaptiveContinuation? = null) {
    if (activeSource != source) { readRetryStarted = 0L; readRetryAttempt = 0 }
    stop()
    activeSource = source
    state = PlayerState()
    pendingSeek = null
    pendingLiveStart = null
    awaitSeek(null)
    loggedOutput = false
    report.bindSource(plan, path)
    report.backend = if (path.isOriginalFile) "media3-original" else "media3-${path.transport}"
    val client = Media3Engine(context, ambient && !promotePreview, plan.live, tile != null, output,
      lowLatency = plan.lowLatencySeconds != null, displaySwitchActive = displaySwitch::active,
      tunneledPlayback = tunneledPlayback, initialShaping = audioShaping, continuation = continuation, opensAsPreview = ambient, canRejectVideoTrial = {
        !recovering && readRetry == null && this.plan?.let(recovery::canRejectTrial) == true
      })
    if (preroll || ambient && promotePreview) client.setAudioFocus(false)
    client.onNoisyPause = { if (engine === client) wantsPlay = false }
    engine = client
    state = client.state
    client.subtitleOffset(report.subtitleLook.offsetSeconds)
    if (!plan.live && speed != 1.0) client.speed(speed)
    if (ownsDisplay) report.routePassthrough = runCatching { AudioRoute.probe(context).passthrough.isNotEmpty() }.getOrDefault(false)
    recovering = false
    client.onSubtitleCues = { host.subtitles(it) }
    client.onChange = change@{
      if (engine === client && !recovering) {
        if (guideMotion) updateGuidePicture()
        if (readRetryStarted != 0L && state.position > readRetryPosition + 10) { readRetryStarted = 0L; readRetryAttempt = 0 }
        applyTracks()
        host.assTrackSelected(client.assTrackSelected)
        videoChanged()
        host.keepScreenOn(!ambient && state.phase == PlayerState.Phase.PLAYING)
        updatePictureInPicture()
        if (!state.seeking && awaitedSeek == null) pendingSeek = null
        startOverPlacement()
        if (state.phase == PlayerState.Phase.ENDED && streamedOriginalEndedEarly(path, url, state.position, plan.durationSeconds)) {
          askForFreshPlan("original ended before its planned duration", true)
          return@change
        }
        report.publish(state, pendingSeek)
      }
    }
    client.onFailure = { code, unauthorized, originalLost, retryAfterMs ->
      // A rejected track and the decoder may both fail before the switch plan arrives.
      // The abandoned engine must not spend another path or race that in-flight command.
      if (engine === client && !recovering && readRetry == null) {
        if (originalLost) askForFreshPlan("original lost", true)
        else if (unauthorized) askForFreshPlan("media grant refused")
        else if (transientMediaFailure(code)) {
          val now = android.os.SystemClock.elapsedRealtime()
          if (readRetryStarted == 0L) readRetryStarted = now
          val wait = mediaRetryWait(readRetryAttempt++, now - readRetryStarted, retryAfterMs, plan.live)
          if (wait != null) {
            val position = state.place
            readRetryPosition = state.position
            state.failure = null
            state.loaded = false
            state.reconnecting = true
            report.publish(state, null, force = true)
            readRetry = Runnable {
              readRetry = null
              if (engine === client) {
                // Time was lost: only a picture outside the tunnel can make it up.
                if (plan.live && position != null) tunneledPlayback.leave()
                client.load(url, this.plan ?: plan, position)
                client.play(playWhenAllowed)
              }
            }.also { main.postDelayed(it, wait) }
          } else {
            state.reconnecting = false
            state.failure = mediaFailureMessage(code)
            state.failureKind = "network"
            report.publish(state, pendingSeek, force = true)
          }
        } else recover(code)
      }
    }
    val declaredFacts = if (path.isOriginalFile) DisplayMatching.facts(path.originalFrameRate) else null
    awaitingDisplayFacts = declaredFacts == null
    if (declaredFacts != null) displayFacts = declaredFacts
    host.surface?.let { client.attach(it) }
    if (path.isOriginalFile) client.state.format.declaredFrameRate = path.originalFrameRate
    if (ownsDisplay) preferPlaybackDisplay()
    applyOutputVolume()
    client.setForeground(foreground)
    client.play(playWhenAllowed)
    client.load(url, plan, position, recoveryAtMs = recoveryAtMs, windowOffset = windowOffset)
    if (ownsDisplay && systemMediaControls) MediaSessionHub.claim(context, this)
    report.publish(state, null, force = true)
  }

  private fun recover(code: Int) {
    val current = plan ?: return
    if (code == androidx.media3.common.PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
      val window = engine?.liveWindowSeconds ?: Double.NaN
      val position = recovery.liveWindowPosition(current, window, android.os.SystemClock.elapsedRealtime())
      val path = current.selectedPath
      val url = path?.url?.let(MediaAccessStore::resolve)
      if (position != null && path != null && url != null) {
        Log.w("vela-media3", "expired live window: resume at oldest + ${position}s of ${window}s, speed 1.0")
        start(current, path, url, activeSource, position, windowOffset = true)
        return
      }
    }
    if (recovery.waiting(current)) return
    val command = recovery.next(current, state.position)
    if (command != null) {
      recovering = true
      engine?.play(false)
      state.loaded = false
      host.keepScreenOn(false)
      report.sessionCommand(command, recovery = true)
    } else {
      state.failure = mediaFailureMessage(code)
      state.failureKind = "decoder"
    }
    report.publish(state, pendingSeek, force = true)
  }

  fun refuseRecovery(result: Map<String, Any?>) {
    val current = plan ?: return
    if (!recovering) return
    val preparing = recovery.preparing(current)
    val smaller = recovery.refuse(result, current) ?: return
    val command = if (preparing) null else recovery.next(current, state.position, smaller)
    if (command != null) report.sessionCommand(command, recovery = true)
    else failPathRecovery()
  }

  private fun failPathRecovery() {
    recovery.retire()
    recovering = false
    state.failure = "No playable server path is available"
    state.failureKind = "decoder"
    report.publish(state, null, force = true, planFailure = true)
  }

  private fun stop() {
    recovery.retire()
    trackContinuation = null
    report.clearSource()
    state = PlayerState()
    readRetry?.let { main.removeCallbacks(it) }
    readRetry = null
    awaitSeek(null)
    val client = engine ?: return
    // The session leaves the player before it is released.
    MediaSessionHub.release(this)
    engine = null
    host.assTrackSelected(false)
    client.release()
    host.keepScreenOn(false)
    host.pictureInPicture(null)
    host.subtitles(androidx.media3.common.text.CueGroup.EMPTY_TIME_ZERO)
  }

  private fun clearPlaybackDisplay() {
    if (ownsDisplay && !promotePreview && displayFacts != null) host.preferDisplay(null)
    displayFacts = null
    displaySwitch.clear()
  }

  private fun preferPlaybackDisplay() {
    // The guide and Watch share the display's current mode as well as the decoder.
    if (promotePreview) return
    host.preferDisplay(displayFacts, displaySwitch::requested)
  }

  private fun videoChanged() {
    val width = (state.videoParams["dw"] as? Long)?.toInt() ?: 0
    val height = (state.videoParams["h"] as? Long)?.toInt() ?: 0
    if (width > 0 && height > 0) host.videoSize(width, height)
    if (awaitingDisplayFacts && ownsDisplay) {
      // Keep the last request until a path without verified facts reports its decoded rate.
      DisplayMatching.facts(state.frameRate)?.let { facts ->
        displayFacts = facts
        awaitingDisplayFacts = false
        preferPlaybackDisplay()
      }
    }
    if (state.videoParams.isNotEmpty() && !loggedOutput) {
      loggedOutput = true
      logOutput()
    }
  }

  /** Retire the failed load while waiting for a newer plan. */
  private fun askForFreshPlan(reason: String, originalLost: Boolean = false) {
    if (plan == null || activeSource.isEmpty()) return
    activeSource = ""
    engine?.play(false)
    host.keepScreenOn(false)
    Log.i("vela-media3", "session refresh: $reason")
    report.sessionRefresh(originalLost, state.position)
  }

  /** What the video is and what the display is, for the console. */
  private fun logOutput() {
    val input = state.videoParams
    val video = "${input["w"]}x${input["h"]} ${input["gamma"]}/${input["primaries"]}"
    val codec = state.videoCodec ?: "?"
    Log.i("vela-media3", "video $video $codec range ${state.dynamicRange}; display ${host.describeDisplay()}")
  }

  private var pgsWindow: PgsPlaybackWindow? = null

  fun setPgsWindow(window: PgsPlaybackWindow?) {
    pgsWindow = window
    applyTracks()
  }

  /** Selects the plan's chosen audio and subtitle streams by their source stream index. */
  private fun applyTracks() {
    val plan = plan ?: return
    val subtitle = plan.subtitleTrack(report.subtitleTrackId)
    val window = subtitle?.takeIf { it.isWindowedSubtitle }?.externalUrl?.let(MediaAccessStore::resolve)
    engine?.windowedSubtitle(window)
    val image = pgsWindow?.takeIf {
      subtitle?.isImageWindow == true && it.trackId == subtitle.id &&
        it.sessionId == plan.sessionId && it.sourceGeneration == plan.sourceGeneration
    }
    engine?.imageSubtitle(subtitle?.isImageWindow == true, image)
    if (subtitle?.isImageWindow == true) engine?.select("sub", null)
    val audioId = state.carriedTrackId("audio", report.audioTrackId)
    if (audioId != null && state.audioId != audioId) {
      engine?.select("audio", audioId)
    }
    if (state.tracks.isEmpty() || window != null || subtitle?.isImageWindow == true || subtitle?.deliveryKind == "burn-in") return
    val subtitleId = report.subtitleTrackId?.let { id ->
      if (subtitle != null) localSubtitleId(id) else discoveredSubtitleEngineId(id)
    }
    if (subtitleId != null) {
      if (state.subtitleId != subtitleId) {
        engine?.select("sub", subtitleId)
      }
    } else if (report.subtitleTrackId == null) {
      engine?.select("sub", null)
    }
  }

  /** The plan moved the clock (a new seek generation). A seek engine already made locally needs no second one;
   * a seek the server applied is made now, at the plan's position. */
  private fun seekConfirmed(position: Double, toLiveEdge: Boolean) {
    val awaited = awaitedSeek
    awaitSeek(null)
    if (toLiveEdge) {
      pendingSeek = null
      engine?.seekToDefaultPosition()
      return
    }
    val target = pendingSeek
    if (awaited == null && target != null && abs(target - position) < 1.5) {
      return
    }
    seek(position)
  }

  /** While the server applies a seek, observations wait: one sent meanwhile carries the seek generation the
   * server is leaving, and is refused as stale. A seek the server never answers is dropped after 10 s. */
  private fun awaitSeek(target: Double?) {
    awaitedSeek = target
    report.awaitingSeek = target != null
    main.removeCallbacks(seekUnanswered)
    if (target != null) {
      main.postDelayed(seekUnanswered, SEEK_ANSWER_MS)
    }
  }

  private val seekUnanswered = Runnable {
    awaitSeek(null)
    pendingSeek = null
    report.publish(state, null, force = true)
  }

  private fun seek(seconds: Double, preferSync: Boolean = false, published: Boolean = false) {
    val target = if (published) seconds else if (plan?.live == true) {
      // A live stream has no duration; it seeks inside the window its playlist retains.
      LiveTimeline.clamp(seconds, state.live ?: return) ?: return
    } else {
      val end = (state.duration ?: Double.MAX_VALUE) - 1
      max(0.0, min(seconds, end))
    }
    pendingSeek = target
    engine?.seek(target, preferSync, publishedPosition = seconds.takeIf { published })
  }

  /** Start over, once the window is known: Media3 honours the plan position given at load, so this only
   * moves playback that joined the edge instead. */
  private fun startOverPlacement() {
    val target = pendingLiveStart ?: return
    if (state.live == null || !state.loaded) return
    pendingLiveStart = null
    if (pendingSeek == null && abs(state.position - target) > 5) seek(target)
  }

  // Commands

  private fun canSeekBuffered(seconds: Double): Boolean {
    val range = state.localSeekRange ?: return false
    return awaitedSeek == null && seconds.isFinite() && seconds >= range.first && seconds < range.second
  }

  private fun ownsControls(session: String, source: Int): Boolean =
    ownsDisplay && foreground && plan?.sessionId == session && plan?.sourceGeneration == source

  fun readControls(session: String, source: Int, clock: PlaybackControls.Clock): Boolean {
    if (!ownsControls(session, source)) return false
    val client = engine ?: return false
    val player = client.sessionPlayer ?: return false
    clock.position = pendingSeek ?: client.titleSeconds(player.currentPosition / 1000.0)
    clock.duration = plan?.durationSeconds ?: state.duration ?: 0.0
    clock.bufferStart = state.localSeekRange?.first ?: clock.position
    clock.bufferEnd = client.titleSeconds(player.bufferedPosition / 1000.0)
    clock.liveStart = state.live?.start ?: 0.0
    clock.liveEdge = state.live?.edge ?: 0.0
    clock.running = player.playWhenReady
    clock.speed = player.playbackParameters.speed.toDouble()
    return true
  }

  fun performControls(session: String, source: Int, action: String, seconds: Double): Boolean {
    if (!ownsControls(session, source) || engine == null) return false
    when (action) {
      "seek" -> if (!seconds.isFinite()) return false else if (canSeekBuffered(seconds)) seek(seconds, preferSync = true) else requestSeek(seconds)
      "toggle" -> perform(mapOf("type" to if (wantsPlay) "pause" else "play"))
      "play", "pause" -> perform(mapOf("type" to action))
      "live" -> catchUp()
      else -> return false
    }
    return true
  }

  /** Performs a command; a refusal's reason, or null when done. */
  private fun perform(command: Map<String, Any?>): String? {
    when (val type = command.text("type") ?: "") {
      "play" -> {
        wantsPlay = true
        // A long pause on live: the window may have slid past the position. Resume a little inside its
        // start, never at the edge. A window that expired under the pause and failed the player
        // (BehindLiveWindowException) already restarted near its start in recover(), still paused.
        val window = state.live
        if (plan?.live == true && pendingSeek == null && window != null) {
          LiveTimeline.resumeTarget(window, state.livePosition)?.let {
            report.seekReason = "window"
            seek(it)
          }
        }
        engine?.play(playWhenAllowed)
      }
      "pause" -> {
        wantsPlay = false
        engine?.play(false)
      }
      "seek" -> {
        val seconds = command.number("seconds") ?: return "seek needs seconds"
        // Give the watch's local recovery seek its window before the narrower
        // encoded-audio guard can also reprepare the player.
        if (command["liveRecovery"] == true) engine?.resetBitstreamQuiet()
        if (command["local"] != true || !canSeekBuffered(seconds)) return requestSeek(seconds)
        seek(seconds, preferSync = command["preferSync"] == true)
      }
      "seekBy" -> {
        val seconds = command.number("seconds") ?: return "seekBy needs seconds"
        return requestSeek((pendingSeek ?: state.position) + seconds)
      }
      "seekPublished" -> {
        val active = plan ?: return "Playback session unavailable"
        val seconds = command.number("seconds") ?: return "seek needs seconds"
        if (!seconds.isFinite() || command.int("sourceGeneration") != active.sourceGeneration ||
            command.int("seekGeneration") != active.seekGeneration || command["pathId"] != active.selectedPathId) {
          return "Playback source changed"
        }
        awaitSeek(null)
        seek(seconds, published = true)
      }
      "catchUp" -> return catchUp()
      "quality", "switchPath" -> return switchPath(command.text("renditionId") ?: command.text("pathId"))
      "volume" -> {
        val value = command.number("value") ?: return "volume needs a value"
        report.volume = max(0.0, min(1.0, value))
        applyOutputVolume()
      }
      "mute" -> {
        muteCommanded = true
        report.muted = command["muted"] as? Boolean ?: !report.muted
        applyOutputVolume()
      }
      "audio" -> return selectAudio(command.text("trackId"))
      "subtitle" -> return selectSubtitle(command.text("trackId"))
      "subtitleStyle" -> {
        val value = command.text("value") ?: ""
        val look = report.subtitleLook.updated(value)
          ?: return if (value.startsWith("subtitleOffset=")) "Invalid subtitle time offset" else "Invalid subtitle appearance preference"
        report.subtitleLook = look
        engine?.subtitleOffset(look.offsetSeconds)
        host.subtitleLook(look, persist = true)
      }
      "speed" -> {
        val value = command.number("value")
        PlaybackSpeed.refusal(value, plan?.live == true, state.format.passthrough)?.let { return it }
        speed = value!!
        engine?.speed(speed)
      }
      "livePace" -> engine?.livePace((command.number("value") ?: 1.0).coerceIn(1.0, 1.1).toFloat())
      "outputPreference" -> return outputPreference(command.text("value") ?: "")
      "pip" -> {
        if (!ownsDisplay || engine == null) return "Picture-in-picture is unavailable"
        return host.enterPictureInPicture()
      }
      "retry" -> retry(command.number("position"))
      else -> return "$type is not available in this player yet"
    }
    return null
  }

  /** A seek: local on an original file and inside a live window; on the server's HLS, a session command
   * whose plan moves the clock. */
  private fun requestSeek(seconds: Double): String? {
    if (plan?.live == true) {
      val window = state.live ?: return "The live window is not known yet"
      LiveTimeline.clamp(seconds, window) ?: return "seek needs a finite position"
      seek(seconds)
      return null
    }
    val end = (state.duration ?: Double.MAX_VALUE) - 1
    val target = max(0.0, min(seconds, end))
    if (playsOriginal) {
      seek(target)
      return null
    }
    pendingSeek = target
    awaitSeek(target)
    report.sessionCommand(mapOf("kind" to "seek", "positionSeconds" to target))
    return null
  }

  /** Back to live: the edge less the latency target, on the device. Playing or paused stays as it was. */
  private fun catchUp(): String? {
    if (plan?.live != true) return "Only a live stream can catch up to live"
    val window = state.live ?: return "The live window is not known yet"
    val target = LiveTimeline.catchUpTarget(window, pendingSeek ?: state.position) ?: return "No newer live media to catch up to"
    seek(target)
    return null
  }

  /** Another of the plan's paths: the server switches it and answers with a plan. */
  private fun switchPath(value: String?): String? {
    val pathId = value.orEmpty().removePrefix("path:")
    if (pathId.isEmpty()) {
      return "Automatic quality is the server's choice on this player"
    }
    if (pathId != report.pathId) {
      report.sessionCommand(mapOf("kind" to "switch", "pathId" to pathId, "atSeconds" to state.position))
    }
    return null
  }

  private fun selectAudio(id: String?): String? {
    if (id == report.audioTrackId) return null
    if (plan?.audioTrack(id ?: return "No such audio track") == null) return "No such audio track"
    val engineId = state.carriedTrackId("audio", id)
    if (engineId == null) {
      report.sessionCommand(mapOf("kind" to "tracks", "audioTrackId" to id))
      return null
    }
    report.audioTrackId = id
    report.audioClientOnly = true
    engine?.select("audio", engineId)
    return null
  }

  private fun localSubtitleId(id: String): Long? =
    state.carriedTrackId("sub", id)

  private fun discoveredSubtitleEngineId(id: String): Long? =
    state.tracks.firstOrNull { it.discoveredSubtitleId(playsOriginal) == id }?.get("id") as? Long

  private fun selectSubtitle(id: String?): String? {
    if (id == report.subtitleTrackId) return null
    if (!report.subtitleClientOnly && plan?.subtitleTrack(report.subtitleTrackId)?.deliveryKind == "burn-in") {
      report.sessionCommand(mapOf("kind" to "tracks", "subtitleTrackId" to id))
      return null
    }
    val local = id?.let(::discoveredSubtitleEngineId)
    if (local != null) {
      report.subtitleTrackId = id
      report.subtitleClientOnly = true
      engine?.imageSubtitle(false, null)
      engine?.windowedSubtitle(null)
      engine?.select("sub", local)
      report.publish(state, pendingSeek, force = true)
      return null
    }
    if (id == null) {
      val previous = plan?.subtitleTrack(report.subtitleTrackId)
      if (!localSubtitleSelection(playsOriginal, previous, report.subtitleClientOnly) &&
        previous?.isImageWindow != true && report.subtitleTrackId?.let(::localSubtitleId) == null) {
        report.sessionCommand(mapOf("kind" to "tracks", "subtitleTrackId" to null))
        return null
      }
      report.subtitleTrackId = null
      report.subtitleClientOnly = true
      engine?.imageSubtitle(false, null)
      engine?.windowedSubtitle(null)
      engine?.select("sub", null)
      return null
    }
    val track = plan?.subtitleTrack(id) ?: return "No such subtitle track"
    val external = track.externalUrl?.let(MediaAccessStore::resolve)
    if (external != null && !track.canRenderExternal) {
      // Raw bitmap sidecars need timing/palette metadata absent from a single URL.
      // Ask the server to deliver a supported subtitle or prepare its burn-in path.
      report.sessionCommand(mapOf("kind" to "tracks", "subtitleTrackId" to id))
      return null
    }
    if (external != null) {
      val localId = localSubtitleId(id)
      report.subtitleTrackId = id
      report.subtitleClientOnly = true
      // A sidecar the plan just added is still being prepared: applyTracks selects it when it appears.
      if (track.isWindowedSubtitle) {
        engine?.windowedSubtitle(external)
        report.publish(state, pendingSeek, force = true)
      } else {
        engine?.windowedSubtitle(null)
        if (localId != null) engine?.select("sub", localId)
        else report.publish(state, pendingSeek, force = true)
      }
      return null
    }
    val engineId = localSubtitleId(id)
    if (engineId == null) {
      report.sessionCommand(mapOf("kind" to "tracks", "subtitleTrackId" to id))
      return null
    }
    report.subtitleTrackId = id
    report.subtitleClientOnly = true
    engine?.select("sub", engineId)
    return null
  }

  /** A delivery choice: kept for the device, and the playing title reloads where it is to take it. */
  private fun outputPreference(value: String): String? {
    val next = output.updated(value) ?: return "Unknown output preference"
    if (next == output) return null
    output = next
    report.output = next
    preferences.edit().apply { next.values.forEach { (name, choice) -> putString("output.$name", choice) } }.apply()
    val plan = plan ?: return null
    val path = plan.selectedPath ?: return null
    val url = path.url?.let(MediaAccessStore::resolve) ?: return null
    if (engine != null && ownsDisplay && state.failure == null) start(plan, path, url, activeSource, pendingSeek ?: state.place)
    return null
  }

  /** The picture-in-picture window's play/pause action, through the command paths. */
  fun pictureInPictureControl(control: String) {
    if (control != "play" && control != "pause") return
    perform(mapOf("type" to control))
    report.publish(state, pendingSeek, force = true)
  }

  /** The selected ASS/SSA track drawn by libass at the playing position (PlaybackEngine.renderAss). */
  fun renderAss(bitmap: android.graphics.Bitmap, topEdge: Int, minimumTextPixels: Float, force: Boolean): Int = engine?.renderAss(bitmap, topEdge, minimumTextPixels, force) ?: -1

  /** Replays the plan as if it had just arrived. */
  private fun retry(position: Double? = null) {
    val plan = plan ?: return
    val path = plan.selectedPath ?: return
    val url = path.url?.let(MediaAccessStore::resolve) ?: return
    activeSource = ""
    state.failure = null
    start(plan, path, url, plan.sourceKey(path), position ?: pendingSeek ?: state.place)
  }

  private companion object {
    const val SEEK_ANSWER_MS = 10_000L
  }
}
