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
