package app.ether.vela.guide

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

internal enum class GuideTouchAxis { Pending, Horizontal, Vertical, Groups }

internal fun guideTouchAxis(dx: Float, dy: Float, slop: Float, fromRail: Boolean, list: Boolean): GuideTouchAxis {
  if (maxOf(abs(dx), abs(dy)) < slop) return GuideTouchAxis.Pending
  if (fromRail && dx > slop && dx > abs(dy) * 1.5f) return GuideTouchAxis.Groups
  return if (list || abs(dy) >= abs(dx)) GuideTouchAxis.Vertical else GuideTouchAxis.Horizontal
}

internal fun guideTouchGroupsOpen(distance: Float, velocity: Float, width: Float): Boolean =
  velocity > -450 && (distance >= width * 0.35f || distance >= 12 && velocity >= 450)

internal fun guideTouchFoldProgress(offset: Double, phone: Boolean, reduceMotion: Boolean): Float {
  if (!phone) return 0f
  if (reduceMotion) return if (offset >= 48) 1f else 0f
  return (offset / 48).toFloat().coerceIn(0f, 1f)
}

internal fun guideTouchFolded(offset: Double, phone: Boolean, wasFolded: Boolean): Boolean =
  phone && if (wasFolded) offset > 2 else offset >= 48

/** Keep the viewport on the prepared drawing window while the next one arrives. A resize or
 * explicit day jump can already be outside that window, so allow movement back towards it. */
internal fun guideTouchCoveredOffset(current: Double, target: Double, from: Double, to: Double, width: Float): Double {
  val last = to - width
  if (last < from) return target
  return target.coerceIn(minOf(current, from), maxOf(current, last))
}

internal fun guideTouchListingRanges(ranges: List<GuideTimeRange>): List<GuideTimeRange> {
  val merged = mutableListOf<GuideTimeRange>()
  for (range in ranges.sortedBy { it.from }) {
    val previous = merged.lastOrNull()
    if (previous != null && range.from <= previous.to) {
      merged[merged.lastIndex] = GuideTimeRange(previous.from, maxOf(previous.to, range.to))
    } else merged.add(range)
  }
  return merged
}

/** A drawing can be wider than the listing answer used to build it. Cache only the confirmed part. */
internal fun guideTouchDrawingCoverage(drawing: GuideTimeRange, visible: GuideTimeRange,
  ranges: List<GuideTimeRange>?): GuideTimeRange? {
  if (ranges == null) return drawing
  var best: GuideTimeRange? = null
  var bestVisible = -1.0
  var bestExtent = 0.0
  for (range in ranges) {
    val from = maxOf(range.from, drawing.from)
    val to = minOf(range.to, drawing.to)
    if (to <= from) continue
    val overlap = maxOf(0.0, minOf(to, visible.to) - maxOf(from, visible.from))
    val extent = to - from
    if (overlap > bestVisible || overlap == bestVisible && extent > bestExtent) {
      best = GuideTimeRange(from, to)
      bestVisible = overlap
      bestExtent = extent
    }
  }
  return best
}

/** Keep the visible part of a confirmed listings window on screen while the next part loads. */
internal fun guideTouchListingOffset(current: Double, target: Double, width: Double,
  ranges: List<GuideTimeRange>?): Double {
  if (ranges == null || current == target) return target
  val right = current + width
  val range = ranges.maxByOrNull { minOf(it.to, right) - maxOf(it.from, current) } ?: return current
  if (range.from >= right || range.to <= current) return current
  val end = range.to - width
  return target.coerceIn(minOf(current, range.from, end), maxOf(current, range.from, end))
}

internal data class GuideTouchFlight(val distance: Int, val duration: Int)

/** Offset before the first uncovered row enters the leading edge. A partially
 * visible pending row may remain visible while moving away from it. */
internal fun guideTouchRowEdge(current: Double, target: Double, body: Double, row: Double, count: Int,
  covered: (Int) -> Boolean): Double {
  if (target > current) {
    val first = floor((current + body) / row).toInt()
    val last = ceil((target + body) / row).toInt().coerceAtMost(count)
    for (index in first until last) if (!covered(index)) return (index * row - body).coerceAtLeast(current)
  } else if (target < current) {
    val first = (ceil(current / row).toInt() - 1).coerceAtMost(count - 1)
    val last = floor(target / row).toInt().coerceAtLeast(0)
    for (index in first downTo last) if (!covered(index)) return ((index + 1) * row).coerceAtMost(current)
  }
  return target
}

/** Give the next drawing window time to arrive before a fast fling reaches its edge. */
internal fun guideTouchHorizontalFlight(distance: Int, viewport: Int): GuideTouchFlight {
  val extent = maxOf(1, viewport)
  val limit = extent + extent / 4
  val bounded = distance.coerceIn(-limit, limit)
  val duration = (abs(bounded) * (720.0 / limit)).roundToInt().coerceAtLeast(120)
  return GuideTouchFlight(bounded, duration)
}

/** Preserve confirmed columns next to the visible viewport while a new drawing is committed. */
internal fun guideTouchRetainedRange(drawing: GuideTimeRange, previous: GuideTimeRange,
  visible: GuideTimeRange): GuideTimeRange {
  val margin = 120.0
  if (previous.to < drawing.from || previous.from > drawing.to) {
    val previousContainsViewport = previous.from <= visible.from && previous.to >= visible.to
    return if (previousContainsViewport) previous else drawing
  }
  val keepFrom = minOf(visible.from, drawing.from) - margin
  val keepTo = maxOf(visible.to, drawing.to) + margin
  return GuideTimeRange(minOf(drawing.from, maxOf(previous.from, keepFrom)),
    maxOf(drawing.to, minOf(previous.to, keepTo)))
}

/** Keep cells beyond the replaced drawing window inside the confirmed retained extent. */
internal fun <T : GuideInterval> guideTouchRetainCells(previous: List<T>, incoming: List<T>,
  from: Double, to: Double, keepFrom: Double, keepTo: Double): List<T> = buildList {
  addAll(previous.filter { it.end > keepFrom && it.end <= from })
  addAll(incoming)
  addAll(previous.filter { it.start >= to && it.start < keepTo })
}

/** A rebase can arrive before the renderer receives drawings for the rebased viewport. */
internal fun guideTouchKeepRebasedWindow(previousFrom: Double, previousTo: Double, incomingFrom: Double,
  incomingTo: Double, visibleFrom: Double, visibleTo: Double): Boolean =
  previousFrom <= visibleFrom && previousTo >= visibleTo &&
    (incomingTo <= visibleFrom || incomingFrom >= visibleTo)

/** A fresh Guide opened just after midnight can receive yesterday after today. */
internal fun guideTouchOpeningBeforeOrigin(minute: Double, now: Double, left: Double?,
  phone: Boolean, visibleMinutes: Double): Double? {
  if (now < 0 || abs(minute - now) > 1 || (left != null && left != 0.0)) return null
  val requested = if (phone) minute - visibleMinutes / 3 else floor((minute - 30) / 30) * 30
  return requested.takeIf { it < 0 }
}

internal class GuideTouchGeometry {
  var width = 0f
  var height = 0f
  var rail = 0f
  var header = 0f
  var row = 1f
  var footer = 0f
  var count = 0
  var minutes = 1.0
  var scale = 1f
  var list = false
  var rtl = false

  val timeline get() = maxOf(0f, width - rail)
  val body get() = maxOf(0f, height - header)
  val maxX get() = if (list) 0.0 else maxOf(0.0, minutes * scale - timeline)
  val maxY get() = maxOf(0.0, rowTop(count) + footer - body)

  fun rowAt(offset: Double) = floor(offset / row).toInt()
  fun rowTop(index: Int) = index * row.toDouble()
  fun logicalX(x: Float) = if (rtl) width - x else x
  fun minute(x: Float, offset: Double) = (logicalX(x) - rail + offset) / scale
  fun requestedMinute(from: Double, target: Double): Int? = when {
    target > from -> minOf(ceil(minutes).toInt(), ceil((target + timeline) / scale / 30).toInt() * 30)
    target < from -> floor(target / scale / 30).toInt() * 30
    else -> null
  }

  fun window(x: Double, y: Double): GuideWindow {
    val first = rowAt(y).coerceIn(0, maxOf(0, count - 1)) / 4 * 4
    val last = minOf(count, (ceil((y + body) / row / 4).toInt()) * 4)
    return GuideWindow(first, last, if (list) 0 else floor(x / scale / 30).toInt() * 30,
      if (list) 0 else minOf(ceil(minutes).toInt(), ceil((x + timeline) / scale / 30).toInt() * 30))
  }
}
