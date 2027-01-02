package app.ether.vela.player

internal data class PlaybackBuffering(
  val minimumMs: Int, val maximumMs: Int, val startMs: Int, val resumeMs: Int, val prioritizeTime: Boolean,
  val automaticVod: Boolean = false,
) {
  /** The longest played media kept for a step back. */
  val historyMs: Int = if (automaticVod) 15_000 else 0

  /**
   * How much played media fits beside `minimumMs` of upcoming media. Both share one byte limit, so the
   * rate the held media really has (`allocatedBytes` over `heldMs`) says how many seconds fit in all.
   */
  fun historyMs(budgetBytes: Int, allocatedBytes: Int, heldMs: Long): Int {
    if (allocatedBytes <= 0 || heldMs <= 0) return historyMs
    return (budgetBytes.toLong() * heldMs / allocatedBytes - minimumMs).coerceIn(0, historyMs.toLong()).toInt()
  }

  fun maximumMs(budgetBytes: Int, bitrateBps: Int?): Int =
    if (automaticVod && bitrateBps != null && bitrateBps > 0)
      (8_000L * budgetBytes / bitrateBps).coerceIn(maximumMs.toLong(), 240_000L).toInt()
    else maximumMs

  fun continueVodLoading(
    bufferedUs: Long, speed: Float, allocatedBytes: Int, budgetBytes: Int, bitrateBps: Int?, wasLoading: Boolean,
  ): Boolean {
    val maximumUs = maximumMs(budgetBytes, bitrateBps) * 1000L
    // Match Media3's VOD hysteresis, including the faster-playback low watermark.
    val minimumUs = (minimumMs * 1000L * maxOf(1f, speed).toDouble()).toLong().coerceAtMost(maximumUs)
    return allocatedBytes < budgetBytes && bufferedUs < maximumUs && (bufferedUs < minimumUs || wasLoading)
  }
}

/** Live Wi-Fi needs enough media to bridge packet jitter before starting/resuming.
 * Trailer and VOD start latency stays unchanged. Only one live decoder is retained. */
internal fun playbackBuffering(
  preview: Boolean, live: Boolean, lowLatency: Boolean = false, fastLivePreview: Boolean = false,
): PlaybackBuffering {
  if (live && lowLatency) return PlaybackBuffering(minimumMs = 1000, maximumMs = 5000,
    startMs = 300, resumeMs = 600, prioritizeTime = true)
  return PlaybackBuffering(
    minimumMs = if (preview) { if (live) 8000 else 2000 } else 15000,
    maximumMs = if (preview) { if (live) 20000 else 5000 } else 50000,
    startMs = if (live && !fastLivePreview) 3000 else 500,
    resumeMs = if (live) 5000 else 1000,
    prioritizeTime = live,
    automaticVod = !preview && !live,
  )
}

internal fun playbackBufferBytes(
  preview: Boolean, shared: Boolean, memoryClassMb: Int?, availableMemoryBytes: Long? = null,
): Int {
  val mib = 1024 * 1024L
  if (preview) return (8 * mib).toInt()
  if (shared) return (16 * mib).toInt()
  val heapBudget = (memoryClassMb?.div(4) ?: 64) * mib
  val freeBudget = availableMemoryBytes?.div(4) ?: 64 * mib
  return minOf(heapBudget, freeBudget).coerceIn(16 * mib, 64 * mib).toInt()
}

internal data class VideoRung(val height: Int, val bitrate: Int)
internal data class AdaptiveContinuation(val rung: VideoRung?, val resumeLevel: Int)

internal fun resumeVideoRung(previous: VideoRung, available: List<VideoRung>): VideoRung? =
  available.filter { it.height in 1..previous.height && it.bitrate > 0 }
    .maxWithOrNull(compareBy<VideoRung> { it.height }.thenBy { -kotlin.math.abs(it.bitrate.toLong() - previous.bitrate) })
