package app.ether.vela.player

/** Media3 opens a channel again at its very end as ready and playing, although nothing is left to play. */
internal class LiveStandstill {
  private var positionMs: Long? = null
  private var since = 0L
  /** The playhead has moved since this channel was loaded. */
  var moved = false
    private set

  fun standing(nowMs: Long, positionMs: Long, bufferedMs: Long, playing: Boolean): Boolean {
    if (!playing || positionMs != this.positionMs) {
      if (playing && this.positionMs != null) moved = true
      this.positionMs = positionMs
      since = nowMs
    }
    return playing && bufferedMs < 1000 && nowMs - since >= 500
  }
}

/** One line a minute, and one for every speed change and stall: how far live playback trails the newest
 * published media and the broadcast clock. A support file then shows whether and why a channel fell back. */
internal class LiveDistanceLog(private val write: (String) -> Unit) {
  data class Reading(
    /** Newest published media less the playhead. */
    val edge: Double,
    /** The wall clock less the playhead's programme time, or null without PROGRAM-DATE-TIME. */
    val clock: Double?,
    val buffered: Double, val speed: Float, val waiting: Boolean,
  )

  private var nextAt = 0L
  private var speed = 1f
  private var stalledAt: Long? = null
  private var played = false
  private var stalls = 0
  private var stalledMs = 0L
  private var changes = 0

  /** Playback has run out of media since this channel's picture first moved. */
  val stalled: Boolean get() = stalledAt != null || stalls > 0

  fun sample(nowMs: Long, reading: Reading, playing: Boolean) {
    val since = stalledAt
    if (played && reading.waiting && since == null) stalledAt = nowMs
    else if (since != null && playing) {
      stalls++
      stalledMs += nowMs - since
      stalledAt = null
      write("live stall ${nowMs - since} ms; ${describe(reading)}")
    }
    if (playing) played = true
    if (reading.speed != speed) {
      changes++
      write("live speed $speed to ${reading.speed}; ${describe(reading)}")
      speed = reading.speed
    }
    if (!playing || nowMs < nextAt) return
    nextAt = nowMs + 60_000
    write("live distance ${describe(reading)} speed=$speed changes=$changes stalls=$stalls stalledMs=$stalledMs")
  }

  private fun describe(r: Reading) =
    "edge=%.1f clock=%s buffer=%.1f".format(java.util.Locale.ROOT, r.edge, r.clock?.let { "%.1f".format(java.util.Locale.ROOT, it) } ?: "none", r.buffered)
}
