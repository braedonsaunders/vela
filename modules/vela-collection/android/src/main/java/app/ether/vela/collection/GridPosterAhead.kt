package app.ether.vela.collection

/** Complete rows ahead of the viewport, with a bounded horizon during a fling. */
internal fun gridPosterAhead(first: Int, end: Int, columns: Int, total: Int, direction: Int, travelRows: Int = 0): IntRange {
  val count = columns * travelRows.coerceIn(3, 8)
  if (direction < 0) {
    val edge = (first.coerceAtLeast(0) / columns * columns).coerceAtMost(total)
    return (edge - count).coerceAtLeast(0) until edge
  }
  val edge = (((end.coerceAtLeast(0) + columns - 1) / columns) * columns).coerceAtMost(total)
  return edge until (edge + count).coerceAtMost(total)
}
