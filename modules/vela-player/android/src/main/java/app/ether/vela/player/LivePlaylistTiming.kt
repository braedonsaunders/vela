package app.ether.vela.player

internal fun livePlaylistTargetUs(advertisedUs: Long, longestUs: Long): Long {
  if (advertisedUs <= 0 || longestUs <= 0) return advertisedUs
  val rounded = ((longestUs - 1) / 1_000_000 + 1) * 1_000_000
  return minOf(advertisedUs, rounded)
}

internal const val LIVE_START_BUFFER_US = 3_500_000L

internal fun buildsLiveReserve(advertisedUs: Long, targetUs: Long): Boolean =
  targetUs in 1..3_000_000 && targetUs < advertisedUs

/** Let a paced relay build reserve during playback. Once filled, tolerate the ordinary
 * segment-to-segment drop without changing speed again at every playlist refresh. */
internal class LiveBufferPace(private val nowNanos: () -> Long = System::nanoTime) {
  private var building = true
  private var startedAt: Long? = null

  @Synchronized fun speed(bufferedUs: Long): Float {
    if (bufferedUs >= 7_500_000L) {
      building = false
      startedAt = null
      return 1f
    }
    if (bufferedUs < LIVE_START_BUFFER_US && startedAt == null) building = true
    if (!building) return 1f
    val now = nowNanos()
    val start = startedAt ?: now.also { startedAt = it }
    // At 0.95x the intended four-second gain takes about 80 seconds. A short
    // rolling window may never reach the target, even on a healthy connection.
    if (now - start >= 90_000_000_000L) building = false
    return if (building) 0.95f else 1f
  }
}
