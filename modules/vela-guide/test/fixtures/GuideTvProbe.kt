package app.ether.vela.guide

private data class Sample(override val start: Double, override val end: Double, val title: String) : GuideInterval

fun main() {
  // A hold that acted at its time takes its repeats and its release along, and nothing of the next press.
  val held = HeldPress()
  check(!held.takes(4, down = false, repeat = 0))
  held.spend(4)
  check(!held.takes(23, down = true, repeat = 1))
  check(held.takes(4, down = true, repeat = 1))
  check(held.takes(4, down = false, repeat = 0))
  check(!held.takes(4, down = false, repeat = 0))
  held.spend(4)
  check(!held.takes(4, down = true, repeat = 0))
  check(!held.takes(4, down = false, repeat = 0))

  // Crossing a channel boundary moves the surviving prepared rows with their channels.
  val visible = mutableListOf("channel 8", "channel 9", "channel 10", "channel 11")
  guideRecycleVisibleRows(visible, previousFirst = 8, first = 9)
  check(visible.take(3) == listOf("channel 9", "channel 10", "channel 11"))
  visible[3] = "channel 12"
  guideRecycleVisibleRows(visible, previousFirst = 9, first = 8)
  check(visible.drop(1) == listOf("channel 9", "channel 10", "channel 11"))

  val join = GuideLineupDelivery<String, String>()
  join.frame(2, "new group rows")
  check(join.take() == null)
  join.lineup(1, "old group")
  check(join.take() == null)
  join.lineup(2, "new group")
  check(join.take() == ("new group" to "new group rows"))
  join.frame(1, "late old rows")
  check(join.take() == null)
  join.frame(2, "more new rows")
  check(join.take() == (null to "more new rows"))

  val delivery = GuideRowDelivery()
  val available = setOf("cached", "replaced")
  val apply = GuideRowDelivery.Decision.Apply
  check(delivery.accept(1, GuideRowDelta(0, emptyMap()), available.toList(), available::contains) == apply)
  check(delivery.accept(3, GuideRowDelta(1, mapOf("cached" to 1)), listOf("replaced"), available::contains) == apply)
  check(delivery.accept(2, GuideRowDelta(1, mapOf("cached" to 1)), emptyList(), available::contains) == GuideRowDelivery.Decision.Skip)
  check(delivery.accept(4, GuideRowDelta(2, mapOf("replaced" to 2)), emptyList(), available::contains) == GuideRowDelivery.Decision.Full)
  check(delivery.accept(5, GuideRowDelta(3, mapOf("cached" to 1)), emptyList()) { false } == GuideRowDelivery.Decision.Full)
  check(delivery.accept(6, GuideRowDelta(0, emptyMap()), available.toList(), available::contains) == apply)
  check(delivery.accept(7, GuideRowDelta(6, mapOf("cached" to 6, "replaced" to 6)), emptyList(), available::contains) == apply)
  val previous = GuideIntervals(listOf(Sample(0.0, 40.0, "previous"), Sample(40.0, 60.0, "stale")))
  val replacement = GuideIntervals(listOf(Sample(40.0, 80.0, "corrected"), Sample(90.0, 110.0, "new")))
  val merged = mergeGuideIntervals(previous, replacement)
  check(merged.cells.map { it.title } == listOf("previous", "corrected", "new"))
  check(mergeGuideIntervals(merged, GuideIntervals(emptyList())) === merged)
  check(merged.at(85.0) == -1)
  val confirmedEmpty = listOf(GuideTimeRange(40.0, 90.0))
  val afterCancellation = mergeGuideIntervals(merged, GuideIntervals(emptyList()), confirmedEmpty)
  check(afterCancellation.cells.map { it.title } == listOf("previous", "new"))
  val moved = GuideIntervals(listOf(Sample(120.0, 150.0, "previous")))
  check(mergeGuideIntervals(previous, moved, listOf(GuideTimeRange(110.0, 160.0)), Sample::title)
    .cells.map { it.start } == listOf(40.0, 120.0))
  val full = Sample(20.0, 50.0, "show")
  val clipped = Sample(30.0, 50.0, "show")
  check(guideClippedProgramme(full, clipped, "12:20", "12:50", "12:20", "12:50") == GuideTimeRange(20.0, 50.0))
  check(guideClippedProgramme(full, clipped, "12:20", "12:50", "12:30", "12:50") == null)
  check(guideClippedProgramme(Sample(1420.0, 1440.0, "show"), Sample(1440.0, 1450.0, "show"),
    "23:40", "00:10", "23:40", "00:10") == GuideTimeRange(1420.0, 1450.0))

  val coverage = listOf(GuideTimeRange(0.0, 180.0), GuideTimeRange(180.0, 360.0), GuideTimeRange(540.0, 720.0))
  val gate = GuideRunwayGate()
  gate.reset(100)
  check(gate.waiting(110, 150.0, true))
  check(gate.waiting(709, 150.0, true))
  check(!gate.waiting(710, 150.0, true))
  check(gate.takeUncoveredRow(710))
  check(!gate.takeUncoveredRow(1309))
  check(gate.takeUncoveredRow(1310))
  check(!gate.waiting(720, 160.0, false))
  check(gate.waiting(721, 180.0, true))
  // A full runway can take longer than the timeout to traverse. Its first
  // uncovered edge still gets a full wait, and healthy progress clears it.
  gate.reset(0)
  check(gate.waitingAtEdge(100, 80.0, true, blocked = false))
  check(gate.waitingAtEdge(2000, 80.0, true, blocked = false))
  check(gate.waitingAtEdge(2050, 80.0, true, blocked = true))
  check(!gate.waiting(2050, 80.0, true))
  check(gate.waitingAtEdge(2649, 80.0, true, blocked = true))
  check(!gate.waitingAtEdge(2650, 80.0, true, blocked = true))
  check(gate.waitingAtEdge(2700, 100.0, true, blocked = false))
  check(gate.waitingAtEdge(4000, 100.0, true, blocked = true))
  val wide = listOf(GuideTimeRange(120.0, 1560.0))
  val narrow = listOf(GuideTimeRange(180.0, 360.0), GuideTimeRange(1800.0, 1920.0))
  val union = mergeGuideCoverage(wide, narrow, 0.0)
  check(union == listOf(GuideTimeRange(120.0, 1560.0), GuideTimeRange(1800.0, 1920.0)))
  check(mergeGuideCoverage(wide, narrow, 1440.0).first() == GuideTimeRange(180.0, 360.0))
  check(guidePaintCoverage(360.0, 540.0, coverage) == null)
  check(guidePaintCoverage(350.0, 450.0, coverage) == GuideTimeRange(350.0, 360.0))
  check(guidePaintCoverage(460.0, 550.0, coverage) == GuideTimeRange(540.0, 550.0))
  check(guidePaintCoverage(360.0, 540.0, null) == GuideTimeRange(360.0, 540.0))
  val speed = guideTravelSpeed(50)
  check(speed == 120.0)
  check(guideTravelSpeed(90) < speed)
  var minute = 60.0
  repeat(60) { minute = guideTravelMinute(minute, speed, 1.0 / 60, 1440.0) }
  check(kotlin.math.abs(minute - 180.0) < 0.0001)
  // A known window ends at 360 and the next starts at 540. Input may cross
  // the whole hole at normal speed and the eventual paint does not own time.
  var acrossGap = 350.0
  repeat(120) { acrossGap = guideTravelMinute(acrossGap, speed, 1.0 / 60, 1440.0) }
  check(kotlin.math.abs(acrossGap - 590.0) < 0.0001)
  check(guideTravelMinute(3.0, -speed, 1.0, 1440.0) == 0.0)
  check(guideTravelMinute(1430.0, speed, 1.0, 1440.0) in 1439.0..<1440.0)
}
