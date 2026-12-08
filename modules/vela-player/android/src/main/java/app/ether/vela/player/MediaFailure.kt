package app.ether.vela.player

/** Same media read policy as web/engine/read-retry.ts and iOS ScopedMediaHTTP. */
internal fun transientMediaHttpStatus(code: Int) = code in 500..599 || code == 408 || code == 429
internal fun transientMediaFailure(code: Int) = transientMediaHttpStatus(code) || code in 2000..2002

internal fun mediaRetryWait(attempt: Int, elapsedMs: Long, retryAfterMs: Long?, live: Boolean): Long? {
  val delay = if (live) {
    if (attempt == 0) 1000L else 2000L
  } else longArrayOf(1000, 2000, 4000, 8000, 15000, 15000, 15000).getOrNull(attempt) ?: return null
  val wait = maxOf(delay, retryAfterMs ?: 0)
  return wait.takeIf { it <= 60000 - elapsedMs }
}

internal fun mediaRetryAfter(value: String?, nowMs: Long = System.currentTimeMillis()): Long? {
  val raw = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
  if (raw.all { it in '0'..'9' }) return (raw.toLongOrNull() ?: Long.MAX_VALUE).coerceAtMost(Long.MAX_VALUE / 1000) * 1000
  val date = java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss z", java.util.Locale.US).apply { isLenient = false }
  return runCatching { (date.parse(raw)!!.time - nowMs).coerceAtLeast(0) }.getOrNull()
}

internal fun mediaFailureMessage(code: Int) = if (transientMediaFailure(code)) {
  "The stream is temporarily unavailable. Please try again."
} else {
  "This media could not be played. Please try again."
}

internal fun originalLostResponse(status: Int, marker: String?) =
  status == 409 && marker == "original_lost"

internal fun originalEndedEarly(positionSeconds: Double, durationSeconds: Double?) =
  durationSeconds != null && durationSeconds.isFinite() && durationSeconds > 2 && positionSeconds < durationSeconds - 2


internal enum class VideoSupport { NONE, EXCEEDS_CAPABILITIES, HANDLED }

/**
 * Extractors can retain audio and omit unsupported video. A selected decoder can still render
 * video beyond its advertised capabilities. Let the renderer attempt playback and report any
 * actual decoding failure through the normal recovery path.
 */
internal fun missingPlayableVideo(hasTracks: Boolean, hasVideo: Boolean, selectedVideoSupport: VideoSupport, expectsVideo: Boolean) =
  hasTracks && (hasVideo || expectsVideo) && selectedVideoSupport == VideoSupport.NONE


/** External sidecars belong to the client even over a server-generated HLS/DASH path. */
internal fun localSubtitleSelection(original: Boolean, selected: PlanTrack?, clientOnly: Boolean) =
  original || clientOnly || selected?.canRenderExternal == true

/** Give a decoder that exceeds its advertised capabilities time to prove it can keep up. */
internal class VideoCapabilityTrial {
  private data class Sample(val timeMs: Long, val positionMs: Long, val rendered: Long, val dropped: Long)
  private var startup: Sample? = null
  private var dropWindow: Sample? = null
  private var heavyDrops = false
  private var hasRendered = false

  fun reset() {
    hasRendered = false
    pause()
  }

  fun pause() {
    startup = null
    dropWindow = null
    heavyDrops = false
  }

  fun renderedFirstFrame() {
    hasRendered = true
    startup = null
  }

  fun observe(nowMs: Long, windowPositionMs: Long, rendered: Long, dropped: Long,
              tunneling: Boolean = false, videoEnded: Boolean = false, windowOriginMs: Long = 0): Boolean {
    if (videoEnded) {
      pause()
      return false
    }
    val positionMs = windowOriginMs + windowPositionMs
    val sample = Sample(nowMs, positionMs, rendered, dropped)
    val previous = dropWindow
    if (previous == null || rendered < previous.rendered || dropped < previous.dropped || positionMs < previous.positionMs) {
      pause()
      dropWindow = sample
      if (!hasRendered) startup = sample
      return false
    }
    if (rendered > previous.rendered) renderedFirstFrame()
    val first = startup
    // Allow Media3's 5 s joining window, more for tunneled startup, and require a moving
    // media clock so a stalled passthrough sink can recover on its own.
    val startupLimitMs = if (tunneling) 15_000 else 10_000
    if (first != null && nowMs - first.timeMs >= startupLimitMs &&
        positionMs - first.positionMs >= startupLimitMs) return true
    if (nowMs - previous.timeMs < 5_000) return false
    val renderedFrames = rendered - previous.rendered
    val droppedFrames = dropped - previous.dropped
    dropWindow = sample
    // A hardware decoder can drop heavily as it starts a live stream. Reject sustained losses.
    val tooManyDrops = positionMs > previous.positionMs && droppedFrames >= 30 && droppedFrames >= 3 * renderedFrames
    val sustainedDrops = tooManyDrops && heavyDrops
    heavyDrops = tooManyDrops
    return sustainedDrops
  }
}
