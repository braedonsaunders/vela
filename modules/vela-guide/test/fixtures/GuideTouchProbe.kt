package app.ether.vela.guide

private data class TouchCell(override val start: Double, override val end: Double) : GuideInterval

fun main() {
  val slots = mutableListOf("10", "11", "12", "13")
  guideRecycleVisibleRows(slots, 10, 12)
  check(slots.take(2) == listOf("12", "13"))
  slots[2] = "14"
  slots[3] = "15"
  guideRecycleVisibleRows(slots, 12, 11)
  check(slots.drop(1) == listOf("12", "13", "14"))
  guideRecycleVisibleRows(slots, 11, 100)
  check(slots.drop(1) == listOf("12", "13", "14"))

  check(!guideDecodeCanApply(1, 2, 0, applyCompleted = false))
  check(guideDecodeCanApply(1, 2, 0, applyCompleted = true))
  check(!guideDecodeCanApply(1, 3, 2, applyCompleted = true))
  check(guideDecodeCanApply(3, 3, 2, applyCompleted = true))

  // A prepended day or different surface scale must keep the same wall-clock time at the left.
  val openingX = guideTimeOffset(1080.0, 6f, 1080.0, 1440.0)
  check(openingX == 6480.0)
  check(guideTimeOffset(openingX / 6 + 1440, 5f, 900.0, 2880.0) / 5 - 1440 == 1080.0)
  check(guideTimeOffset(openingX / 6 + 120 + 1440, 6f, 1080.0, 2880.0) / 6 - 1440 == 1200.0)
  check(guideTimeOffset(1430.0, 6f, 1080.0, 1440.0) == 7560.0)
  check(windowBucket(96.0, 480.0, 96f, 100, 1080.0, 1260.0).last >= 6)
  val loaded = listOf(GuideTimeRange(1080.0, 1260.0), GuideTimeRange(1440.0, 1620.0))
  check(guideTimeAvailable(1259.0, 2880.0, loaded))
  check(!guideTimeAvailable(1260.0, 2880.0, loaded))
  check(guideTimeAvailable(1440.0, 2880.0, loaded))
  check(!guideTimeAvailable(2880.0, 2880.0, null))
  check(guideTimeAvailable(1260.0, 2880.0, null))

  check(guideTouchAxis(4f, 5f, 8f, false, false) == GuideTouchAxis.Pending)
  check(guideTouchAxis(16f, 4f, 8f, false, false) == GuideTouchAxis.Horizontal)
  check(guideTouchAxis(12f, 12f, 8f, true, false) == GuideTouchAxis.Vertical)
  check(guideTouchAxis(16f, 4f, 8f, true, false) == GuideTouchAxis.Groups)
  check(guideTouchAxis(-16f, 4f, 8f, true, false) == GuideTouchAxis.Horizontal)
  check(guideTouchAxis(16f, 4f, 8f, false, true) == GuideTouchAxis.Vertical)
  check(guideTouchGroupsOpen(150f, 0f, 350f))
  check(!guideTouchGroupsOpen(150f, -500f, 350f))
  check(guideTouchGroupsOpen(12f, 500f, 350f))
  check(!guideTouchGroupsOpen(11f, 500f, 350f))

  check(guideTouchFoldProgress(24.0, true, false) == 0.5f)
  check(guideTouchFoldProgress(24.0, true, true) == 0f)
  check(guideTouchFoldProgress(49.0, true, true) == 1f)
  check(guideTouchFoldProgress(49.0, false, false) == 0f)
  check(guideTouchFolded(24.0, true, true))
  check(!guideTouchFolded(24.0, true, false))
  check(!guideTouchFolded(2.0, true, true))

  check(guideTouchRetainedRange(GuideTimeRange(0.0, 180.0), GuideTimeRange(150.0, 450.0),
    GuideTimeRange(235.0, 415.0)) == GuideTimeRange(0.0, 450.0))
  check(guideTouchRetainedRange(GuideTimeRange(270.0, 600.0), GuideTimeRange(0.0, 300.0),
    GuideTimeRange(30.0, 210.0)) == GuideTimeRange(0.0, 600.0))
  check(guideTouchRetainedRange(GuideTimeRange(600.0, 900.0), GuideTimeRange(0.0, 300.0),
    GuideTimeRange(80.0, 260.0)) == GuideTimeRange(0.0, 300.0))
  check(guideTouchRetainedRange(GuideTimeRange(600.0, 900.0), GuideTimeRange(0.0, 300.0),
    GuideTimeRange(660.0, 860.0)) == GuideTimeRange(600.0, 900.0))
  check(guideTouchCoveredOffset(300.0, 570.0, 240.0, 540.0, 120f) == 420.0)
  check(guideTouchCoveredOffset(300.0, 100.0, 240.0, 540.0, 120f) == 240.0)
  check(guideTouchCoveredOffset(300.0, 360.0, 240.0, 540.0, 120f) == 360.0)
  // A jump beyond the current drawing can still pan back towards it.
  check(guideTouchCoveredOffset(600.0, 540.0, 240.0, 540.0, 120f) == 540.0)
  check(guideTouchCoveredOffset(600.0, 660.0, 240.0, 540.0, 120f) == 600.0)
  check(guideTouchCoveredOffset(600.0, 660.0, 240.0, 300.0, 120f) == 660.0)
  val ranges = guideTouchListingRanges(listOf(GuideTimeRange(300.0, 360.0),
    GuideTimeRange(0.0, 120.0), GuideTimeRange(110.0, 150.0), GuideTimeRange(150.0, 180.0)))
  check(ranges == listOf(GuideTimeRange(0.0, 180.0), GuideTimeRange(300.0, 360.0)))
  check(guideTouchListingOffset(90.0, 170.0, 60.0, ranges) == 120.0)
  check(guideTouchListingOffset(90.0, -10.0, 60.0, ranges) == 0.0)
  check(guideTouchListingOffset(120.0, 200.0, 60.0, listOf(GuideTimeRange(0.0, 360.0))) == 200.0)
  check(guideTouchListingOffset(190.0, 250.0, 60.0, ranges) == 190.0)
  check(guideTouchListingOffset(265.0, 320.0, 90.0, ranges) == 300.0)
  check(guideTouchListingOffset(190.0, 250.0, 60.0, null) == 250.0)
  check(guideTouchListingOffset(90.0, 110.0, 60.0, emptyList()) == 90.0)
  // After a time change, rows without coverage at the new time must stop the glide.
  check(guideTouchRowEdge(100.0, 480.0, 200.0, 100.0, 20) { it < 5 } == 300.0)
  check(guideTouchRowEdge(100.0, 480.0, 200.0, 100.0, 20) { it < 8 } == 480.0)
  check(guideTouchRowEdge(500.0, 100.0, 200.0, 100.0, 20) { it > 2 } == 300.0)
  check(guideTouchRowEdge(150.0, 320.0, 200.0, 100.0, 20) { it != 3 } == 150.0)
  check(guideTouchDrawingCoverage(GuideTimeRange(140.0, 330.0), GuideTimeRange(160.0, 220.0), ranges) ==
    GuideTimeRange(140.0, 180.0))
  check(guideTouchDrawingCoverage(GuideTimeRange(140.0, 330.0), GuideTimeRange(280.0, 350.0), ranges) ==
    GuideTimeRange(300.0, 330.0))
  check(guideTouchDrawingCoverage(GuideTimeRange(190.0, 285.0), GuideTimeRange(200.0, 260.0), ranges) == null)
  check(guideTouchDrawingCoverage(GuideTimeRange(140.0, 330.0), GuideTimeRange(230.0, 270.0), null) ==
    GuideTimeRange(140.0, 330.0))
  check(guideTouchHorizontalFlight(1200, 400) == GuideTouchFlight(500, 720))
  check(guideTouchHorizontalFlight(-1200, 400) == GuideTouchFlight(-500, 720))
  check(guideTouchHorizontalFlight(250, 400) == GuideTouchFlight(250, 360))
  check(guideTouchHorizontalFlight(1, 400) == GuideTouchFlight(1, 120))

  val before = TouchCell(30.0, 60.0)
  val replacement = TouchCell(75.0, 120.0)
  val after = TouchCell(120.0, 150.0)
  val previous = listOf(TouchCell(0.0, 30.0), before, TouchCell(60.0, 90.0), after, TouchCell(150.0, 180.0))
  check(guideTouchRetainCells(previous, listOf(replacement), 60.0, 120.0, 30.0, 150.0) ==
    listOf(before, replacement, after))
  check(guideTouchKeepRebasedWindow(1440.0, 1680.0, 0.0, 240.0, 1440.0, 1620.0))
  check(!guideTouchKeepRebasedWindow(1440.0, 1680.0, 1380.0, 1740.0, 1440.0, 1620.0))
  check(!guideTouchKeepRebasedWindow(1500.0, 1680.0, 0.0, 240.0, 1440.0, 1620.0))
  check(guideTouchOpeningBeforeOrigin(4.0, 4.0, 0.0, false, 180.0) == -30.0)
  check(guideTouchOpeningBeforeOrigin(4.0, 4.0, null, true, 72.0) == -20.0)
  check(guideTouchOpeningBeforeOrigin(34.0, 34.0, null, true, 72.0) == null)
  check(guideTouchOpeningBeforeOrigin(4.0, 28.0, null, true, 72.0) == null)
  check(guideTouchOpeningBeforeOrigin(4.0, 4.0, 3.0, false, 180.0) == null)

  val layout = GuideTouchGeometry().apply {
    width = 360f
    height = 540f
    rail = 84f
    header = 40f
    row = 58f
    count = 20_000
    minutes = 1440.0
    scale = 4f
    footer = 60f
  }
  check(layout.timeline == 276f)
  check(layout.maxX == 5484.0)
  check(layout.requestedMinute(120.0, 480.0) == 210)
  check(layout.requestedMinute(480.0, 120.0) == 30)
  check(layout.requestedMinute(480.0, 480.0) == null)
  check(layout.requestedMinute(480.0, layout.maxX) == 1440)
  check(layout.rowAt(layout.rowTop(19_998) + 1) == 19_998)
  val nearEnd = layout.window(layout.maxX, layout.maxY)
  check(nearEnd == GuideWindow(19_992, 20_000, 1350, 1440))
  val minute = layout.minute(124f, 120.0)
  layout.rtl = true
  check(layout.minute(236f, 120.0) == minute)

  layout.list = true
  layout.rail = 0f
  layout.header = 0f
  check(layout.maxX == 0.0)
  check(layout.window(0.0, 0.0) == GuideWindow(0, 12, 0, 0))
}
