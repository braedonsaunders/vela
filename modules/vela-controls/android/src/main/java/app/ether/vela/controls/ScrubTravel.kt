package app.ether.vela.controls

/** Advance the thumb through seekable time, in proportion to the display-frame interval. */
internal fun scrubTravel(position: Double, start: Double, end: Double, step: Double,
                         heldMs: Long, elapsedMs: Long): Double {
  if (end <= start || step == 0.0) return position
  val acceleration = 2.0 + (heldMs.coerceAtLeast(0L) / 500.0).coerceAtMost(8.0)
  val perSecond = minOf(kotlin.math.abs(step) * acceleration, (end - start) * 0.18)
  val distance = perSecond * elapsedMs.coerceIn(0L, 40L) / 1000.0
  return (position + if (step < 0) -distance else distance).coerceIn(start, end)
}

/**
 * What becomes of the place the thumb was moved to. A hold moves it by itself, so it needs the finger: on a
 * channel a thumb that ran to the oldest moment stands there until Select, and a hold that did not end in
 * a release never moves the picture. The same rules as Apple's ScrubTravel.swift.
 */
internal class ScrubChoice {
  enum class End { COMMIT, WAIT, CANCEL }

  /** Only Select takes the picture there: grabbed with Select, or run to the oldest moment. */
  var needsSelect = false
    private set
  /** It stands there because it ran, not because the viewer grabbed it: it goes back by itself. */
  var fleeting = false
    private set
  var moved = false
    private set
  var ran = false
    private set

  fun grab() { needsSelect = true }
  fun step() { moved = true }
  fun clear() { needsSelect = false; fleeting = false; moved = false; ran = false }

  fun run(position: Double, start: Double, live: Boolean) {
    moved = true
    ran = true
    if (!live || position > start) return
    fleeting = fleeting || !needsSelect
    needsSelect = true
  }

  /** Select on a thumb that was grabbed and not moved lets go of it: the picture has played on meanwhile. */
  fun select(): End = if (needsSelect && !moved) End.CANCEL else End.COMMIT
  fun release(): End = if (needsSelect) End.WAIT else End.COMMIT
  /** The focus went elsewhere, with the key perhaps still down. */
  fun leave(holding: Boolean): End = if (needsSelect || holding && ran) End.CANCEL else End.COMMIT

  val reason: String get() = if (needsSelect) "timeline-select" else if (ran) "timeline-hold" else "timeline"

  companion object {
    /** How long a thumb that ran to the oldest moment waits for Select. */
    const val WAIT_MS = 10_000L
  }
}
