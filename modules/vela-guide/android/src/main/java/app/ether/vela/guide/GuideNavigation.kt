package app.ether.vela.guide

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.sqrt

internal interface GuideInterval {
  val start: Double
  val end: Double
}

/** Sorted starts and prefix ends support both overlaps and seeking to the first visible cell. */
internal class GuideIntervals<T : GuideInterval>(val cells: List<T>) {
  private val ends = DoubleArray(cells.size)
  init {
    var end = Double.NEGATIVE_INFINITY
    for (index in cells.indices) {
      end = maxOf(end, cells[index].end)
      ends[index] = end
    }
  }

  fun firstEndingAfter(minute: Double): Int {
    var low = 0
    var high = ends.size
    while (low < high) {
      val mid = (low + high) ushr 1
      if (ends[mid] <= minute) low = mid + 1 else high = mid
    }
    return low
  }

  fun at(minute: Double): Int {
    var index = firstEndingAfter(minute)
    while (index < cells.size) {
      val cell = cells[index]
      if (cell.start > minute) break
      if (cell.end > minute) return index
      index++
    }
    return -1
  }

  /** Contiguous covered time ahead of the edge, reserving the last complete cell. */
  fun runway(edge: Double, direction: Int, limit: Double): Double {
    val start = firstEndingAfter(edge - if (direction < 0) 0.01 else 0.0)
    var boundary = edge
    var reserve = edge
    var index = start
    while (index in cells.indices) {
      val cell = cells[index]
      if (cell.start > boundary + 0.01 || cell.end < boundary - 0.01) break
      val next = if (direction > 0) cell.end else cell.start
      if ((next - boundary) * direction > 0) {
        reserve = boundary
        boundary = next
        if ((reserve - edge) * direction >= limit) return limit
      }
      index += direction
    }
    return ((reserve - edge) * direction).coerceIn(0.0, limit)
  }
}

internal fun programmeMinute(cell: GuideInterval, minute: Double): Double =
  minute.coerceIn(cell.start, cell.end - minOf(0.01, (cell.end - cell.start) / 2))

internal fun guideTimeStep(intervals: GuideIntervals<*>?, minute: Double, direction: Int): Double {
  val selected = intervals?.at(minute) ?: -1
  if (selected < 0 || intervals == null) return minute + direction * 60
  val cell = intervals.cells[selected]
  val next = intervals.cells.getOrNull(selected + direction)
  if (next != null) {
    val target = if (direction > 0) next.start else programmeMinute(next, next.end)
    if ((target - minute) * direction > 0) return target
  }
  return if (direction > 0) cell.end else cell.start - 0.01
}

internal data class GuideTimeRange(val from: Double, val to: Double)

/** Union confirmed windows in the coordinates of the incoming row. */
internal fun mergeGuideCoverage(previous: List<GuideTimeRange>, current: List<GuideTimeRange>, offset: Double): List<GuideTimeRange> {
  if (previous.isEmpty()) return current
  if (offset == 0.0 && current.isEmpty()) return previous
  val merged = mutableListOf<GuideTimeRange>()
  val ranges = (previous.map { GuideTimeRange(it.from + offset, it.to + offset) } + current).sortedBy { it.from }
  for (range in ranges) {
    val last = merged.lastOrNull()
    if (last != null && range.from <= last.to + 0.01) {
      if (range.to > last.to) merged[merged.lastIndex] = last.copy(to = range.to)
    } else merged.add(range)
  }
  return merged
}

internal fun guideTimeAvailable(minute: Double, total: Double, ranges: List<GuideTimeRange>?): Boolean =
  minute >= 0 && minute < total && (ranges == null || ranges.any { minute >= it.from && minute < it.to })

/** Keep earlier windows outside the confirmed answer, including across pending deliveries. */
internal fun <T : GuideInterval> mergeGuideIntervals(previous: GuideIntervals<T>, current: GuideIntervals<T>,
  confirmed: List<GuideTimeRange> = emptyList(), key: ((T) -> String)? = null): GuideIntervals<T> {
  if (current.cells.isEmpty() && confirmed.isEmpty()) return previous
  val replaced = key?.let { current.cells.mapTo(hashSetOf(), it) }
  val old = previous.cells.filter { cell ->
    val next = current.cells.getOrNull(current.firstEndingAfter(cell.start))
    (replaced == null || key(cell) !in replaced) &&
      (next == null || next.start >= cell.end) && confirmed.none { it.from < cell.end && it.to > cell.start }
  }
  return if (old.isEmpty()) current else GuideIntervals((old + current.cells).sortedBy { it.start })
}

internal fun guideClippedProgramme(previous: GuideInterval, current: GuideInterval,
  previousStart: String?, previousEnd: String?, start: String?, end: String?): GuideTimeRange? =
  if (start != null && end != null && start == previousStart && end == previousEnd &&
    previous.start <= current.end + 0.01 && current.start <= previous.end + 0.01)
    GuideTimeRange(minOf(previous.start, current.start), maxOf(previous.end, current.end)) else null

internal fun guideTravelSpeed(repeatMs: Long, heldMs: Long = 0): Double {
  val speed = 6_000.0 / repeatMs.coerceIn(45L, 100L)
  return if (heldMs >= 1_000) maxOf(100.0, speed) else speed
}

/** The confirmed leading and trailing edges within the painted time range. */
internal fun guidePaintCoverage(from: Double, to: Double, ranges: List<GuideTimeRange>?): GuideTimeRange? {
  if (ranges == null) return GuideTimeRange(from, to)
  val first = ranges.firstOrNull { it.to > from && it.from < to } ?: return null
  val last = ranges.last { it.to > from && it.from < to }
  return GuideTimeRange(maxOf(from, first.from), minOf(to, last.to))
}

/** How much already-loaded time lies beyond the moving edge of the picture. */
internal fun guideTimeRunway(edge: Double, direction: Double, ranges: List<GuideTimeRange>?): Double {
  if (ranges == null) return Double.POSITIVE_INFINITY
  var limit = edge
  for (range in if (direction > 0) ranges else ranges.asReversed()) {
    if (direction > 0) {
      if (range.from <= limit + 0.01) limit = maxOf(limit, range.to)
    } else if (range.to >= limit - 0.01) limit = minOf(limit, range.from)
  }
  return abs(limit - edge)
}

internal fun guideTravelMinute(minute: Double, speed: Double, seconds: Double, total: Double): Double =
  (minute + speed * seconds).coerceIn(0.0, maxOf(0.0, total - 0.01))

/** Only growth of the covered frontier renews the wait, so repeated stale payloads cannot block input. */
internal class GuideRunwayGate {
  private var frontier = Double.NEGATIVE_INFINITY
  private var advancedAt = 0L
  private var nextUncoveredStep = 0L
  private var blockedAt: Long? = null

  fun reset(now: Long) {
    frontier = Double.NEGATIVE_INFINITY
    advancedAt = now
    nextUncoveredStep = now
    blockedAt = null
  }

  private fun observe(now: Long, covered: Double, hasCoverage: Boolean) {
    if (hasCoverage && covered > frontier + 0.01) {
      frontier = covered
      advancedAt = now
    }
  }

  fun waiting(now: Long, covered: Double, hasCoverage: Boolean): Boolean {
    observe(now, covered, hasCoverage)
    return now - advancedAt < 600
  }

  fun waitingAtEdge(now: Long, covered: Double, hasCoverage: Boolean, blocked: Boolean): Boolean {
    observe(now, covered, hasCoverage)
    if (!blocked) {
      blockedAt = null
      return true
    }
    val since = blockedAt ?: now.also { blockedAt = it }
    return now - maxOf(since, advancedAt) < 600
  }

  /** Probe one row at a time while the server catches up, including during a long hold. */
  fun takeUncoveredRow(now: Long): Boolean {
    if (now < nextUncoveredStep) return false
    nextUncoveredStep = now + 600
    return true
  }
}

/** Ease into a continuous crawl when the server runs out of confirmed time. */
internal class GuideHorizontalTravel {
  private var speed: Double? = null

  fun reset() { speed = null }

  fun step(requested: Double, runway: Double, seconds: Double): Double {
    val target = minOf(requested, maxOf(30.0, sqrt(2 * 480.0 * runway)))
    val previous = speed ?: requested
    val next = target + (previous - target) * exp(-12 * seconds)
    speed = next
    return next * seconds
  }
}

internal fun bandOffset(position: Double, size: Double, offset: Double, viewport: Double, total: Double): Double {
  val margin = minOf(maxOf(size, viewport * 0.18), viewport / 4)
  val extent = minOf(size, viewport - 2 * margin)
  val next = when {
    position < offset + margin -> position - margin
    position + extent > offset + viewport - margin -> position + extent - viewport + margin
    else -> offset
  }
  return next.coerceIn(0.0, maxOf(0.0, total - viewport))
}

internal fun guideTimeOffset(left: Double, scale: Float, viewport: Double, total: Double): Double =
  (left * scale).coerceIn(0.0, maxOf(0.0, total * scale - viewport))

/** Exact critically damped spring step, independent of frame interval. */
internal class GuideScroll {
  var position = 0.0
    private set
  var target = 0.0
    private set
  private var velocity = 0.0
  val moving get() = position != target

  fun snap(to: Double) {
    target = to
    position = to
    velocity = 0.0
  }

  fun follow(at: Double, size: Double, viewport: Double, total: Double) {
    val next = bandOffset(at, size, target, viewport, total)
    val limit = maxOf(0.0, total - viewport)
    if (position < 0 || position > limit || at < position || at + size > position + viewport) {
      // A page turn or a long programme can jump past the spring's viewport.
      // Put the selection on screen before easing into the band.
      snap(position.coerceIn(maxOf(0.0, minOf(limit, at + size - viewport)), minOf(limit, at)))
    }
    target = next
  }

  fun advance(seconds: Double) {
    if (!moving) return
    val displacement = position - target
    val slope = velocity + 36 * displacement
    val decay = exp(-36 * seconds)
    val remaining = (displacement + slope * seconds) * decay
    if (abs(remaining) < 0.35 || remaining * displacement <= 0) {
      snap(target)
    } else {
      velocity = (velocity - 36 * slope * seconds) * decay
      position = target + remaining
    }
  }
}

internal data class GuideWindow(val first: Int, val last: Int, val from: Int, val to: Int)

internal fun windowBucket(y: Double, height: Double, row: Float, count: Int, left: Double, right: Double): GuideWindow {
  val first = floor(y / row / 4).toInt() * 4
  val last = ceil((y + height) / row / 4).toInt() * 4
  return GuideWindow(first, minOf(count, last), floor(left / 30).toInt() * 30, ceil(right / 30).toInt() * 30)
}

internal class GuideEventGate(private val interval: Long) {
  private var last = -interval

  fun take(now: Long, trailing: Boolean = false): Boolean {
    if (!trailing && now - last < interval) return false
    last = now
    return true
  }

  fun reset() {
    last = -interval
  }
}

/** An ordered decoder can deliver completed snapshots while newer work is queued. */
internal fun guideDecodeCanApply(decoded: Long, latest: Long, cancelledThrough: Long, applyCompleted: Boolean): Boolean =
  decoded > cancelledThrough && (applyCompleted || decoded == latest)

/** Line up the overlapping slots before filling the rows that entered the viewport. */
internal fun <T> guideRecycleVisibleRows(slots: MutableList<T>, previousFirst: Int, first: Int) {
  val shift = previousFirst - first
  if (shift != 0 && shift > -slots.size && shift < slots.size) java.util.Collections.rotate(slots, shift)
}
