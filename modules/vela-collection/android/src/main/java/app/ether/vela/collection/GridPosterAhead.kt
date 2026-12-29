package app.ether.vela.collection

/** The next three complete grid rows beyond the current viewport. */
internal fun gridPosterAhead(first: Int, end: Int, columns: Int, total: Int, direction: Int): IntRange {
  val count = columns * 3
  if (direction < 0) {
    val edge = (first.coerceAtLeast(0) / columns * columns).coerceAtMost(total)
    return (edge - count).coerceAtLeast(0) until edge
  }
  val edge = (((end.coerceAtLeast(0) + columns - 1) / columns) * columns).coerceAtMost(total)
  return edge until (edge + count).coerceAtMost(total)
}
