package app.ether.vela.collection

internal data class Position(val lane: String, val index: Int)

internal fun gridDestination(index: Int, total: Int, columns: Int, across: Int, vertical: Int): Int? {
  if (across != 0) return (index + across).takeIf { it in 0 until total && it / columns == index / columns }
  val start = (index / columns + vertical) * columns
  return if (start in 0 until total) minOf(start + index % columns, total - 1) else null
}

/** Row coordinates for the visible edge when the RecyclerView draws through its padding. */
internal fun gridVisibleEdge(scrolledIntoRows: Int, viewportHeight: Int, paddingTop: Int, forward: Boolean): Int {
  val top = scrolledIntoRows - paddingTop
  return if (forward) top + viewportHeight else top
}

/** Keep 350 ms of braking distance before the first unpainted row. */
internal fun collectionReadyStep(step: Int, speed: Float, remaining: Int): Int {
  if (step <= 0 || remaining <= 0) return 0
  val pace = (remaining / (speed * .35f).coerceAtLeast(1f)).coerceAtMost(1f)
  return (step * pace).toInt().coerceIn(1, remaining)
}

/** Carry subpixel movement between display frames and bound recovery after a dropped frame. */
internal class CollectionHoldMotion(start: Long) {
  private var lastFrame = start
  private var remainder = 0f

  fun pixels(now: Long, pixelsPerSecond: Float): Int {
    val distance = remainder + (now - lastFrame).coerceIn(0L, 40L) * pixelsPerSecond / 1000f
    val whole = distance.toInt()
    remainder = distance - whole
    lastFrame = now
    return whole
  }
}

internal data class CardPressIdentity(val generation: Int, val position: Position, val id: String) {
  fun heldAction(currentGeneration: Int?, currentId: String?): CardPressIdentity? =
    takeIf { it.generation == currentGeneration && it.id == currentId }
}
