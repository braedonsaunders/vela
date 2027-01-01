package app.ether.vela.guide

import android.content.Context
import android.graphics.Canvas
import android.graphics.Rect
import android.view.KeyEvent
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat as Node
import android.os.Build
import android.os.SystemClock
import android.view.Choreographer
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.view.animation.DecelerateInterpolator
import android.widget.OverScroller
import android.app.AlertDialog
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt

/** The scroll position, gesture ownership and displayed selection live on the UI thread. */
class VelaGuideTouchView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onWindow by EventDispatcher<Map<String, Any?>>()
  private val onProgramme by EventDispatcher<Map<String, Any?>>()
  private val onFoldProgress by EventDispatcher<Map<String, Any?>>(coalescingKey = { 0 })
  private val onDataApplied by EventDispatcher<Map<String, Any>>()

  private val renderer = GuideCanvas(context).apply { touch = true }
  private val nameMotion = GuideNameMotion(this) {
    val index = lineup.value.index[selectedChannel] ?: -1
    channels.getOrNull(index)?.let { renderer.nameSlot(index, it, countHeight) }
  }
  private var directionKey = KeyEvent.KEYCODE_UNKNOWN
  private val chrome = GuideTouchChrome(context)
  private val g = GuideTouchGeometry()
  private val accessibility = GuideTouchAccessibility(this, ::accessibilityTargets, ::accessibilityScroll) {
    data?.takeUnless { it.list }?.let { it.earlier to it.later } ?: ("" to "")
  }
  private var announceAccessibility = true
  private val scroller = OverScroller(context, DecelerateInterpolator())
  private val config = ViewConfiguration.get(context)
  private var gridDirty = true
  private var preparedX = Double.NaN
  private var chromeAtTop = false
  private var logoWindow: LogoWindow? = null
  private val logos = GuideLogos(context) {
    gridDirty = true
    requestFrame()
  }
  private val clock = Choreographer.getInstance()
  private val frame = Choreographer.FrameCallback { advance() }
  private val holdGesture = Runnable(::longPress)
  private val metrics = GuideMetrics("Vela native guide")
  private val windowGate = GuideEventGate(100)
  private val runwayGate = GuideRunwayGate()
  private var flingTarget: Double? = null
  private var runwayDirection = 0
  private val lineupDecoder = GuideDecoder(::decodeTouchLineup) { pendingLineup = it; applyPending() }
  // A slow decoder may always have a newer viewport queued. Apply each completed generation
  // in order so the rows it prepared can be retained before the finger reaches them.
  private val dataDecoder = GuideDecoder(::decodeTouchData, applyCompleted = true) { pendingData = it; applyPending() }
  private val deliveries = GuideRowDelivery()
  private val groupsDecoder = GuideDecoder(::decodeTouchGroups, ::applyGroups)
  private var groupChoices: GuideTouchGroups? = null
  private var groupJson: String? = null
  private var groupPanel: GuideTouchGroupPanel? = null
  private var openGroupsOnReady = false
  private val rows = Retained<GuideRow>()
  private val clippedRows = Retained<GuideRow>()
  private val facts = Retained<GuideTouchFacts>()
  private var lineup = GuideTouchLineup(-1, GuideLineup(emptyList()))
  private var data: GuideTouchData? = null
  private var pendingLineup: GuideTouchLineup? = null
  private var pendingData: GuideTouchData? = null
  private var lineupJson: String? = null
  private var dataJson: String? = null
  private var command: Command? = null
  private var serial = Long.MIN_VALUE
  private var pendingOpeningLeft: Double? = null
  /** The channel to open at, until the lineup reaches far enough to stand there. A viewer who moves is left alone. */
  private var awaitedChannel: String? = null
  private var lastWindow: GuideWindow? = null
  private var lastLanding: GuideTouchLanding? = null
  private var lastDrive: String? = null
  private var verticalDrive = "down"
  private var requestedMinute: Int? = null
  private var horizontalDrive: String? = null
  private var lastRequestedMinute: Int? = null
  private var folded = false
  private var reportedFold = false
  private var foldProgress = 0f
  private var layoutFold = 0f
  private var selectedChannel = ""
  private var selectedProgramme = ""
  private var selectedMinute = 0.0
  private var active = true
  private var scheduled = false
  private var drawing = false
  private var savedTimelineLeft: Double? = null
  private var resting = true
  private var highRefresh = false
  private var x = 0.0
  private var y = 0.0
  private var countHeight = 0f
  private var pointer = -1
  private var axis = GuideTouchAxis.Pending
  private var tracker: VelocityTracker? = null
  private val rootPosition = IntArray(2)
  private var downX = 0f
  private var downY = 0f
  private var downRawX = 0f
  private var downRawY = 0f
  private var lastRawX = 0f
  private var lastRawY = 0f
  private var fromRail = false
  private var held = false
  private var interruptedFling = false
  private var popup: AlertDialog? = null

  var diagnostics = false
  private val density get() = resources.displayMetrics.density
  private val ready get() = active && data != null && width > 0 && height > 0
  private val channels get() = lineup.value.channels
  private val direction get() = if (g.rtl) -1 else 1

  init {
    setWillNotDraw(false)
    ViewCompat.setAccessibilityDelegate(this, accessibility)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
  }

  fun setLineup(json: String) {
    lineupJson = json
    if (active && isAttachedToWindow) lineupDecoder.submit(json)
  }

  fun setData(json: String) {
    dataJson = json
    if (active && isAttachedToWindow) dataDecoder.submit(json)
  }

  fun setGroups(json: String) {
    groupJson = json
    if (active && isAttachedToWindow) groupsDecoder.submit(json)
  }

  private fun applyGroups(value: GuideTouchGroups) {
    val previous = groupChoices
    groupChoices = value
    if (previous != null && value.serial > previous.serial) openGroupsOnReady = true
    if (openGroupsOnReady) openGroups()
  }

  private fun openGroups() {
    val current = data ?: return
    val choices = groupChoices ?: return
    if (!active || groupPanel != null || choices.choices.isEmpty() || !isAttachedToWindow) return
    openGroupsOnReady = false
    val activity = appContext.currentActivity ?: return
    val panel = GuideTouchGroupPanel(activity, choices, current, g.rtl, rootView.width) {
      onProgramme(mapOf("channel" to "", "minute" to 0, "press" to false, "action" to "filter", "filter" to it))
    }
    panel.setOnDismissListener { groupPanel = null }
    groupPanel = panel
    panel.show()
  }

  fun setSelection(value: Map<String, String>?) {
    val channel = value?.get("channel").orEmpty()
    if (channel != selectedChannel) nameMotion.stop()
    selectedChannel = channel
    selectedProgramme = value?.get("programme").orEmpty()
    gridDirty = true
    requestFrame()
  }

  fun setActive(value: Boolean) {
    if (active == value) return
    active = value
    importantForAccessibility = if (value) IMPORTANT_FOR_ACCESSIBILITY_YES else IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    if (value && isAttachedToWindow) {
      submitLatest()
      lastWindow = null
      requestFrame()
    } else stop()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (active) {
      submitLatest()
      requestFrame()
    }
  }

  override fun onDetachedFromWindow() {
    stop()
    super.onDetachedFromWindow()
  }

  private fun submitLatest() {
    lineupJson?.let(lineupDecoder::submit)
    dataJson?.let(dataDecoder::submit)
    groupJson?.let(groupsDecoder::submit)
  }

  private fun stop() {
    nameMotion.stop()
    directionKey = KeyEvent.KEYCODE_UNKNOWN
    lineupDecoder.cancel()
    dataDecoder.cancel()
    groupsDecoder.cancel()
    groupPanel?.dismiss()
    groupPanel = null
    openGroupsOnReady = false
    endTouch()
    popup?.dismiss()
    popup = null
    scroller.forceFinished(true)
    flingTarget = null
    requestedMinute = null
    pendingOpeningLeft = null
    preferHighRefresh(false)
    removeCallbacks(trailingWindow)
    windowReportScheduled = false
    clock.removeFrameCallback(frame)
    scheduled = false
    gridDirty = true
    logoWindow = null
    renderer.clearFocusAndLogos()
    chrome.clear()
    logos.clear()
    metrics.reset()
  }

  private fun applyPending() {
    val next = pendingData ?: return
    val incoming = pendingLineup
    if (next.generation <= (data?.generation ?: -1) || next.lineup < lineup.generation) {
      pendingData = null
      return
    }
    val replacement = incoming?.takeIf { it.generation == next.lineup && it.generation > lineup.generation }
    if (next.lineup != lineup.generation && replacement == null) return
    pendingData = null
    val frameData = next.grid
    when (deliveries.accept(frameData.delivery, frameData.delta, frameData.rows.map { it.id }, rows::containsKey)) {
      GuideRowDelivery.Decision.Skip -> return
      GuideRowDelivery.Decision.Full -> {
        onDataApplied(mapOf("delivery" to frameData.delivery, "needsFull" to true))
        return
      }
      GuideRowDelivery.Decision.Apply -> Unit
    }
    val old = data
    val switchesMode = old != null && old.list != next.list
    if (switchesMode && next.list && old != null) {
      savedTimelineLeft = old.grid.startsAt + x / g.scale * 60_000.0
    }
    val previous = lineup.value
    val delta = if (old == null) 0.0 else (old.grid.startsAt - next.grid.startsAt) / 60_000.0
    val rebase = switchesMode || replacement != null || old?.grid?.scale != frameData.scale || old?.grid?.row != frameData.row || delta != 0.0
    val opening = pendingOpeningLeft?.plus(delta)
    val selected = if (replacement != null) previous.index[selectedChannel] else null
    val oldIndex = if (rebase || opening != null) {
      val first = g.rowAt(y).coerceIn(0, maxOf(0, channels.lastIndex))
      selected?.takeIf { g.rowTop(it + 1) > y && g.rowTop(it) < y + g.body } ?: first
    } else -1
    val anchor = channels.getOrNull(oldIndex)?.id
    val inset = if (oldIndex >= 0) y - g.rowTop(oldIndex) else 0.0
    val visibleFrom = x / g.scale + delta
    val visibleTo = visibleFrom + g.timeline / g.scale
    if (replacement != null) {
      lineup = replacement
      pendingLineup = null
      lastWindow = null
      if (selected != null && !replacement.value.index.containsKey(selectedChannel)) {
        selectedChannel = replacement.value.channels.getOrNull(replacement.value.restoreRow(previous, selected))?.id.orEmpty()
        selectedProgramme = ""
      }
    }
    if (replacement != null || !frameData.nameMotion || old?.grid?.style != frameData.style ||
      old?.grid?.rail != frameData.rail || old?.grid?.row != frameData.row) nameMotion.stop()
    data = next
    if (openGroupsOnReady) openGroups()
    announceAccessibility = true
    contentDescription = next.guide
    val visible = GuideTimeRange(visibleFrom, visibleTo)
    val coverage = frameData.loadedRanges
    for (row in frameData.rows) applyDrawing(row, visible, coverage, next.wideRunway)
    if (next.wideRunway && coverage != old?.grid?.loadedRanges) {
      // A packet can confirm more minutes without changing any programme.
      // Reuse the already decoded drawings that were clipped at the old edge.
      for (id in frameData.delta?.keep?.keys.orEmpty()) {
        val row = clippedRows[id] ?: continue
        if (row.startsAt == frameData.startsAt) applyDrawing(row, visible, coverage, true)
      }
    }
    trimGuideRows(rows, frameData, lineup.value)
    if (next.wideRunway) trimGuideRows(clippedRows, frameData, lineup.value)
    else if (old?.wideRunway == true) clippedRows.clear()
    if (frameData.delivery > 0) onDataApplied(mapOf("delivery" to frameData.delivery))
    if (old?.list != next.list) facts.clear()
    facts.putAll(next.facts)
    updateGeometry()
    val openingReady = opening != null && opening >= 0 && openingCovered(frameData, opening)
    pendingOpeningLeft = opening.takeUnless { openingReady }
    if (switchesMode) {
      lastWindow = null
      scroller.forceFinished(true)
      flingTarget = null
      pendingOpeningLeft = null
      val left = if (next.list) 0.0 else savedTimelineLeft?.let { (it - frameData.startsAt) / 60_000.0 }
        ?.takeIf { it in 0.0..<frameData.minutes }
        ?: (frameData.now - g.timeline / g.scale / 3)
      val row = lineup.value.index[selectedChannel] ?: oldIndex.coerceAtLeast(0)
      move(left * g.scale, g.rowTop(maxOf(0, row - if (next.list) 0 else 1)))
    } else if (openingReady || rebase) {
      val target = anchor?.let(lineup.value.index::get) ?: lineup.value.restoreRow(previous, oldIndex)
      // Lineup or row-height updates may relocate the rail while time is in flight.
      if (openingReady || axis != GuideTouchAxis.Horizontal || delta != 0.0 || old?.grid?.scale != frameData.scale) {
        scroller.forceFinished(true)
        flingTarget = null
      }
      val left = if (openingReady && opening != null) opening else (x / (old?.grid?.scale ?: g.scale) + delta)
      move(left * g.scale, g.rowTop(target) + inset)
      selectedMinute += delta
    } else move(x, y)
    if (replacement != null) reachAwaitedChannel()
    applyCommand()
    requestFrame()
  }

  private fun openingCovered(frame: GuideData, opening: Double): Boolean {
    val prepared = (frame.rows.asSequence().map { it.id } + frame.delta?.keep?.keys.orEmpty().asSequence())
      .firstNotNullOfOrNull { id -> rows[id]?.takeIf { it.loaded && it.listed && it.startsAt == frame.startsAt } }
      ?: return false
    val end = opening + g.timeline.toDouble() / g.scale
    return opening >= prepared.from && end <= prepared.to &&
      frame.loadedRanges?.any { opening >= it.from && end <= it.to } != false
  }

  private fun applyDrawing(incoming: GuideRow, visible: GuideTimeRange, coverage: List<GuideTimeRange>?, retainCoverage: Boolean) {
    val row = confirmDrawing(incoming, visible, coverage)
    if (retainCoverage) {
      if (row === incoming) clippedRows.remove(row.id) else clippedRows[row.id] = incoming
    }
    val previous = rows[row.id]
    val oldWindow = previous?.takeIf { it.loaded && it.startsAt != row.startsAt }?.let {
      val shift = it.originIn(row.startsAt)
      guideTouchKeepRebasedWindow(it.from + shift, it.to + shift, row.from, row.to, visible.from, visible.to)
    } == true
    rows[row.id] = if (!row.unavailable && previous?.loaded == true &&
      (oldWindow || !row.loaded && row.intervals.cells.isEmpty()))
      previous.copy(favourite = row.favourite, group = row.group, progress = row.progress)
    else retainDrawing(row, previous, visible)
  }

  private fun confirmDrawing(row: GuideRow, visible: GuideTimeRange, ranges: List<GuideTimeRange>?): GuideRow {
    if (ranges == null || !row.loaded || row.unavailable) return row
    val drawing = GuideTimeRange(row.from, row.to)
    val coverage = guideTouchDrawingCoverage(drawing, visible, ranges)
    if (coverage == drawing) return row
    if (coverage == null) return row.copy(loaded = false, intervals = GuideIntervals(emptyList()))
    return row.copy(from = coverage.from, to = coverage.to, intervals = GuideIntervals(
      row.intervals.cells.filter { it.end > coverage.from && it.start < coverage.to }))
  }

  private fun retainDrawing(row: GuideRow, previous: GuideRow?, visible: GuideTimeRange): GuideRow {
    if (!row.loaded || row.unavailable || previous?.loaded != true || previous.startsAt != row.startsAt) return row
    val drawing = GuideTimeRange(row.from, row.to)
    val old = GuideTimeRange(previous.from, previous.to)
    val retained = guideTouchRetainedRange(drawing, old, visible)
    if (retained == drawing) return row
    if (old.to < drawing.from || old.from > drawing.to) {
      return previous.copy(favourite = row.favourite, group = row.group, progress = row.progress)
    }
    return row.copy(from = retained.from, to = retained.to, intervals = GuideIntervals(
      guideTouchRetainCells(previous.intervals.cells, row.intervals.cells, row.from, row.to, retained.from, retained.to)))
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val foldingDuringFling = w == oldw && h != oldh && layoutFold != foldProgress &&
      data?.phone == true && axis == GuideTouchAxis.Vertical && !g.list && flingTarget != null
    if (h != oldh) layoutFold = foldProgress
    nameMotion.stop()
    updateGeometry()
    if (foldingDuringFling) {
      // Preview resizing changes the lower bound for the same vertical flight.
      flingTarget = flingTarget?.coerceIn(0.0, g.maxY)
    } else {
      scroller.forceFinished(true)
      flingTarget = null
    }
    move(x, y)
    applyCommand()
    requestFrame()
  }

  override fun onRtlPropertiesChanged(layoutDirection: Int) {
    super.onRtlPropertiesChanged(layoutDirection)
    if (isAttachedToWindow) {
      updateGeometry()
      requestFrame()
    }
  }

  private fun updateGeometry() {
    val current = data ?: return
    gridDirty = true
    g.width = width / density
    countHeight = if (current.count.isEmpty()) 0f else 24f * current.fontScale
    g.height = maxOf(0f, height / density - countHeight)
    g.rail = current.grid.rail.coerceIn(0f, g.width)
    g.header = current.grid.ruler.coerceIn(0f, g.height)
    g.row = current.grid.row
    g.footer = current.bottom + if (current.list) 24f else 60f
    g.count = channels.size
    g.minutes = current.grid.minutes
    g.scale = current.grid.scale
    g.list = current.list
    g.rtl = layoutDirection == LAYOUT_DIRECTION_RTL
  }

  fun navigate(raw: Map<String, Any?>) {
    val next = (raw["serial"] as? Number)?.toLong() ?: return
    if (next <= serial) return
    serial = next
    pendingOpeningLeft = null
    command = Command(raw["channel"] as? String ?: "", (raw["minute"] as? Number)?.toDouble() ?: 0.0,
      (raw["left"] as? Number)?.toDouble(), (raw["startsAt"] as? Number)?.toLong())
    applyCommand()
    requestFrame()
  }

  private fun applyCommand() {
    val next = command ?: return
    val current = data?.grid ?: return
    if (!ready || channels.isEmpty()) return
    val delta = ((next.startsAt ?: current.startsAt) - current.startsAt) / 60_000.0
    val minute = next.minute + delta
    if (g.list || minute in 0.0..<current.minutes) command = null
    val row = lineup.value.index[next.channel]
    if (serial == 0L && !g.list) {
      pendingOpeningLeft = guideTouchOpeningBeforeOrigin(minute, current.now, next.left,
        data?.phone == true, g.timeline.toDouble() / g.scale)
    }
    val left = (next.left?.plus(delta) ?: (minute - g.timeline / g.scale / 3)) * g.scale
    scroller.forceFinished(true)
    flingTarget = null
    requestedMinute = null
    move(left, if (row == null) y else landingTop(row))
    awaitedChannel = next.channel.takeIf { it.isNotEmpty() && (row == null || y < landingTop(row)) }
  }

  private fun landingTop(row: Int): Double = g.rowTop(maxOf(0, row - if (g.list) 0 else 1))

  /** The rest of a large lineup arrives after the guide opened. */
  private fun reachAwaitedChannel() {
    val row = awaitedChannel?.let(lineup.value.index::get) ?: return
    move(x, landingTop(row))
    if (y >= landingTop(row)) awaitedChannel = null
  }

  private fun move(nextX: Double, nextY: Double) {
    val left = g.timeOffset(nextX)
    val offset = nextY.coerceIn(0.0, g.maxY)
    if (left != x || offset != y) nameMotion.stop()
    x = left
    if (axis == GuideTouchAxis.Vertical && offset != y) verticalDrive = if (offset < y) "up" else "down"
    y = offset
    val current = data ?: return
    if (current.fixedPreview) return
    val progress = guideTouchFoldProgress(y, current.phone, current.reduceMotion)
    folded = guideTouchFolded(y, current.phone, folded)
    if (progress != foldProgress && isAttachedToWindow) {
      foldProgress = progress
      onFoldProgress(mapOf("progress" to progress))
    }
  }

  private fun coveredAt(channel: GuideChannel, left: Double, right: Double, origin: Long): Boolean {
    val row = rows[channel.id] ?: return false
    if (row.unavailable) return true
    val shift = row.originIn(origin)
    return row.loaded && left >= row.from + shift - 0.01 && right <= row.to + shift + 0.01
  }

  private fun moveAcrossRows(nextY: Double, gliding: Boolean) {
    val grid = data?.grid ?: return
    if (g.list) { move(x, nextY); return }
    val target = nextY.coerceIn(0.0, g.maxY)
    if (target == y) return
    val forward = target > y
    verticalDrive = if (forward) "down" else "up"
    val left = x / g.scale
    val right = (x + g.timeline) / g.scale
    val limit = guideTouchRowEdge(y, target, g.body.toDouble(), g.row.toDouble(), channels.size) {
      coveredAt(channels[it], left, right, grid.startsAt)
    }
    move(x, runwayOffset(y, target, limit, g.row / 5.0, gliding))
  }

  private fun runwayOffset(current: Double, target: Double, covered: Double, step: Double, gliding: Boolean): Double {
    val direction = if (target > current) 1 else -1
    val now = SystemClock.uptimeMillis()
    if (direction != runwayDirection) {
      runwayDirection = direction
      runwayGate.reset(now)
    }
    val waiting = runwayGate.waiting(now, covered * direction, covered != current)
    if (covered == target || waiting || !gliding) return covered
    return current + direction * minOf(kotlin.math.abs(target - current), step)
  }

  private fun moveAcrossTime(nextX: Double) {
    val target = g.timeOffset(nextX)
    if (target != x) {
      horizontalDrive = if (target > x) "right" else "left"
      if (pointer >= 0) {
        val ahead = if (target > x) g.timeline else -g.timeline
        requestedMinute = g.requestedMinute(x, g.timeOffset(target + ahead))
      }
    }
    move(target, y)
  }

  private fun requestFrame() {
    if (!active || scheduled || !isAttachedToWindow) return
    scheduled = true
    clock.postFrameCallback(frame)
  }

  private fun advance() {
    scheduled = false
    if (diagnostics) metrics.flush()
    val current = data ?: return
    if (!ready) return
    val moving = scroller.computeScrollOffset()
    val goal = flingTarget
    if (goal != null) {
      val horizontal = axis == GuideTouchAxis.Horizontal
      val desired = if (!moving) goal else (if (horizontal) scroller.currX else scroller.currY) / density.toDouble()
      val currentOffset = if (horizontal) x else y
      val limit = if (horizontal) g.timeline / 10.0 else g.row * 2.0
      val target = desired.coerceIn(currentOffset - limit, currentOffset + limit)
      if (horizontal) moveAcrossTime(target) else moveAcrossRows(target, gliding = true)
      if (!moving && kotlin.math.abs((if (horizontal) x else y) - goal) < 0.05) flingTarget = null
    } else if (moving) {
      move(x, scroller.currY / density.toDouble())
    }
    val first = g.rowAt(y).coerceIn(0, channels.size)
    val last = (g.rowAt(y + g.body) + 1).coerceIn(first, channels.size)
    val prefetchFirst = maxOf(0, first - 2)
    val prefetchLast = minOf(channels.size, last + 2)
    val previousLogos = logoWindow
    if (previousLogos == null || previousLogos.first != prefetchFirst || previousLogos.last != prefetchLast ||
      previousLogos.lineup != lineup.generation || previousLogos.list != g.list || previousLogos.density != density) {
      logoWindow = LogoWindow(prefetchFirst, prefetchLast, lineup.generation, g.list, density)
      logos.recycle(channels, lineup.value.index, prefetchFirst, prefetchLast)
      logos.load(channels, prefetchFirst, prefetchLast, density, small = true, nowList = g.list)
    }
    val prepareGrid = !g.list && (gridDirty || preparedX != x || !renderer.shiftRows(y, channels.size))
    if (prepareGrid) {
      val selected = lineup.value.index[selectedChannel] ?: -1
      val row = rows[selectedChannel]
      val cell = row?.intervals?.cells?.firstOrNull { it.id == selectedProgramme }
      val minute = if (cell != null) cell.start + row.originIn(current.grid.startsAt) else selectedMinute
      renderer.rtl = g.rtl
      renderer.touchFontScale = current.fontScale
      renderer.prepare(current.grid, channels, rows, logos, g.width, g.height, density, x, y, selected, minute, cell != null)
      preparedX = x
      gridDirty = false
    }
    val atTop = y <= 2
    if (g.list || prepareGrid || chromeAtTop != atTop) {
      chrome.prepare(current, g, channels, facts, logos, y, density, selectedChannel)
      chromeAtTop = atTop
    }
    drawing = true
    invalidate()
    val wasResting = resting
    resting = pointer == -1 && scroller.isFinished && flingTarget == null
    preferHighRefresh(!resting)
    if (!resting || g.list || !current.grid.nameMotion || directionKey != KeyEvent.KEYCODE_UNKNOWN) nameMotion.stop()
    else nameMotion.rest(lineup.value.index[selectedChannel] ?: -1)
    accessibility.changed(resting && (!wasResting || announceAccessibility))
    if (resting) announceAccessibility = false
    reportWindow(resting)
    if (!scroller.isFinished || flingTarget != null || diagnostics && metrics.awaitingDraw()) requestFrame()
  }

  private fun preferHighRefresh(enabled: Boolean) {
    if (Build.VERSION.SDK_INT >= 35 && enabled != highRefresh) {
      highRefresh = enabled
      setRequestedFrameRate(if (enabled) REQUESTED_FRAME_RATE_CATEGORY_HIGH else REQUESTED_FRAME_RATE_CATEGORY_NO_PREFERENCE)
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (!drawing) return
    val save = canvas.save()
    // React Native can disable child clipping. Keep either renderer's opaque fill inside the guide body.
    val bodyTop = countHeight * density
    canvas.clipRect(0f, bodyTop, width.toFloat(), height.toFloat())
    canvas.translate(0f, bodyTop)
    if (g.list) chrome.drawList(canvas) else {
      val grid = canvas.save()
      if (g.rtl) canvas.scale(-1f, 1f, width / 2f, 0f)
      renderer.draw(canvas)
      canvas.restoreToCount(grid)
    }
    canvas.restoreToCount(save)
    chrome.drawControls(canvas, countHeight, countHeight)
    if (diagnostics) metrics.drawn(SystemClock.uptimeMillis(), !resting)
  }

  private fun reportWindow(rest: Boolean, driveOverride: String? = null) {
    if (!ready || channels.isEmpty()) return
    val window = g.window(x, y)
    val current = data ?: return
    val goal = flingTarget?.takeIf { axis == GuideTouchAxis.Vertical }
    val landing = goal?.let {
      g.landingRows(y, it, if (current.phone) current.previewReserve else 0f, layoutFold)
    }
    // Prepare rows before a touch starts. Once it moves, the same bounded batch follows the fling.
    val drive = driveOverride ?: when {
      g.list -> null
      landing != null && goal != null -> if (goal > y) "down" else "up"
      resting -> "rest"
      axis == GuideTouchAxis.Vertical -> verticalDrive
      axis == GuideTouchAxis.Horizontal -> horizontalDrive
      else -> null
    }
    val day = if (g.list) null else data?.grid?.dayAt(x / g.scale)?.offset
    if (day == reportedDay && window == lastWindow && landing == lastLanding && drive == lastDrive &&
      folded == reportedFold && requestedMinute == lastRequestedMinute) return
    if (!windowGate.take(SystemClock.uptimeMillis(), rest)) {
      if (!windowReportScheduled) {
        windowReportScheduled = true
        postDelayed(trailingWindow, 100)
      }
      return
    }
    removeCallbacks(trailingWindow)
    windowReportScheduled = false
    lastWindow = window
    lastLanding = landing
    reportedDay = day
    lastDrive = drive
    reportedFold = folded
    lastRequestedMinute = requestedMinute
    val event = mutableMapOf<String, Any?>("first" to window.first, "last" to window.last, "from" to window.from, "to" to window.to,
      "channel" to channels[window.first].id, "nowList" to g.list, "folded" to folded, "requestedMinute" to requestedMinute, "drive" to drive, "day" to day)
    if (landing != null) {
      event["landingFirst"] = landing.first
      event["landingLast"] = landing.last
    }
    onWindow(event)
  }

  private var reportedDay: Int? = null
  private var windowReportScheduled = false
  private val trailingWindow = Runnable { windowReportScheduled = false; reportWindow(true) }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!ready) return false
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        if (systemEdge(event)) return false
        parent?.requestDisallowInterceptTouchEvent(true)
        nameMotion.stop()
        pointer = event.getPointerId(0)
        preferHighRefresh(true)
        downX = event.x / density
        downY = event.y / density
        downRawX = event.rawX
        downRawY = event.rawY
        lastRawX = downRawX
        lastRawY = downRawY
        axis = GuideTouchAxis.Pending
        horizontalDrive = null
        requestedMinute = null
        pendingOpeningLeft = null
        awaitedChannel = null
        held = false
        interruptedFling = !scroller.isFinished || flingTarget != null
        scroller.forceFinished(true)
        flingTarget = null
        runwayDirection = 0
        fromRail = data?.groupSwipe == true && downY >= countHeight + g.header && g.logicalX(downX) < if (g.list) 84f else g.rail
        tracker = VelocityTracker.obtain().also { it.addMovement(event) }
        if (!interruptedFling) postDelayed(holdGesture, ViewConfiguration.getLongPressTimeout().toLong())
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        if (pointer < 0 || event.getPointerId(0) != pointer) return true
        tracker?.addMovement(event)
        if (axis == GuideTouchAxis.Pending) {
          axis = guideTouchAxis(direction * (event.rawX - downRawX), event.rawY - downRawY,
            config.scaledTouchSlop.toFloat(), fromRail, g.list)
          if (axis != GuideTouchAxis.Pending) {
            removeCallbacks(holdGesture)
            command = null
            pendingOpeningLeft = null
          }
        }
        if (!held) when (axis) {
          GuideTouchAxis.Horizontal -> {
            val previousDrive = horizontalDrive
            moveAcrossTime(x - direction * (event.rawX - lastRawX) / density)
            lastRawX = event.rawX
            if (data?.wideRunway == true && horizontalDrive != previousDrive) reportWindow(true, horizontalDrive)
          }
          GuideTouchAxis.Vertical -> { moveAcrossRows(y - (event.rawY - lastRawY) / density, gliding = false); lastRawY = event.rawY }
          else -> Unit
        }
        requestFrame()
        return true
      }
      MotionEvent.ACTION_UP -> {
        if (pointer < 0) return true
        tracker?.addMovement(event)
        tracker?.computeCurrentVelocity(1000, config.scaledMaximumFlingVelocity.toFloat())
        if (!held) when (axis) {
          GuideTouchAxis.Pending -> if (!interruptedFling) {
            if (diagnostics) metrics.key(event.eventTime)
            tap(event.x / density, event.y / density)
          }
          GuideTouchAxis.Groups -> {
            val travel = direction * (event.rawX - downRawX) / density
            val speed = direction * (tracker?.getXVelocity(pointer) ?: 0f) / density
            if (guideTouchGroupsOpen(travel, speed, minOf(420f, maxOf(48f, g.width - 56)))) openGroups()
          }
          else -> fling()
        }
        endTouch()
        // The phone preview can resize the grid before its next animation frame.
        if (axis == GuideTouchAxis.Vertical && flingTarget != null && !g.list) reportWindow(true)
        requestFrame()
        return true
      }
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> {
        endTouch()
        requestFrame()
        return true
      }
    }
    return pointer >= 0
  }

  private fun systemEdge(event: MotionEvent): Boolean {
    if (android.os.Build.VERSION.SDK_INT < 29) return false
    val window = rootWindowInsets ?: return false
    val insets = androidx.core.view.WindowInsetsCompat.toWindowInsetsCompat(window, this)
      .getInsets(androidx.core.view.WindowInsetsCompat.Type.systemGestures())
    val decor = rootView
    decor.getLocationOnScreen(rootPosition)
    val left = event.rawX - rootPosition[0]
    return left < insets.left || left >= decor.width - insets.right
  }

  private fun fling() {
    if (data?.reduceMotion == true) return
    val vx = if (axis == GuideTouchAxis.Horizontal) -direction * (tracker?.getXVelocity(pointer) ?: 0f) else 0f
    val vy = if (axis == GuideTouchAxis.Vertical) -(tracker?.getYVelocity(pointer) ?: 0f) else 0f
    if (maxOf(kotlin.math.abs(vx), kotlin.math.abs(vy)) < config.scaledMinimumFlingVelocity) return
    val startX = (x * density).roundToInt()
    val startY = (y * density).roundToInt()
    scroller.fling(startX, startY, vx.roundToInt(), vy.roundToInt(),
      0, (g.maxX * density).roundToInt(), 0, (g.maxY * density).roundToInt())
    if (axis == GuideTouchAxis.Horizontal) {
      val flight = guideTouchHorizontalFlight(scroller.finalX - startX, (g.timeline * density).roundToInt())
      scroller.startScroll(startX, startY, flight.distance, 0, flight.duration)
      // Ask for the kinetic destination before the viewport reaches the edge of the drawing.
      requestedMinute = g.requestedMinute(x, scroller.finalX / density.toDouble())
    }
    val horizontal = axis == GuideTouchAxis.Horizontal
    flingTarget = if (horizontal) (scroller.finalX / density.toDouble()).coerceIn(0.0, g.maxX)
      else (scroller.finalY / density.toDouble()).coerceIn(0.0, g.maxY)
  }

  private fun endTouch() {
    removeCallbacks(holdGesture)
    tracker?.recycle()
    tracker = null
    if (pointer >= 0) parent?.requestDisallowInterceptTouchEvent(false)
    pointer = -1
  }

  private fun hit(px: Float, py: Float): Hit? {
    val current = data?.grid ?: return null
    val contentY = py - countHeight - g.header + y
    if (py < countHeight + g.header || px !in 0f..g.width) return null
    val index = g.rowAt(contentY)
    val channel = channels.getOrNull(index) ?: return null
    if (g.list || g.logicalX(px) < g.rail) return Hit(channel.id, current.now, current.startsAt)
    val within = contentY - g.rowTop(index)
    if (within < 5 || within >= g.row - 6) return null
    val row = rows[channel.id] ?: return null
    val minute = g.minute(px, x)
    val relative = minute - row.originIn(current.startsAt)
    val cell = row.intervals.cells.getOrNull(row.intervals.at(relative))
    if (cell == null && !row.unavailable && (!row.loaded || row.listed)) return null
    return Hit(channel.id, minute, current.startsAt, cell)
  }

  private fun tap(px: Float, py: Float) {
    when {
      chrome.top.contains(px, py - countHeight) -> goToTop()
      !g.list && py >= countHeight && py < countHeight + g.header && g.logicalX(px) >= g.rail -> action("now")
      else -> hit(px, py)?.let(::activate)
    }
  }

  private fun goToTop() {
    val current = data ?: return
    command = null
    awaitedChannel = null
    scroller.forceFinished(true)
    flingTarget = null
    if (g.list && !current.reduceMotion) {
      scroller.startScroll(0, (y * density).roundToInt(), 0, -(y * density).roundToInt(), 220)
    } else move(maxOf(0.0, current.grid.now * g.scale - g.timeline / 3), 0.0)
    if (!g.list) action("top")
    requestFrame()
  }

  private fun activate(hit: Hit) {
    command = null
    awaitedChannel = null
    if (selectedChannel != hit.channel) nameMotion.stop()
    selectedChannel = hit.channel
    selectedProgramme = hit.cell?.id.orEmpty()
    selectedMinute = hit.minute
    gridDirty = true
    send(hit, true, if (hit.cell != null) null else if (data?.fixedPreview == true) "channelTap" else "watch")
    announceAccessibility = true
    requestFrame()
  }

  private fun longPress() {
    if (pointer < 0 || axis != GuideTouchAxis.Pending) return
    val hit = hit(downX, downY) ?: return
    held = true
    showContext(hit)
  }

  private fun showContext(hit: Hit) {
    val current = data ?: return
    performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
    val activity = appContext.currentActivity ?: return
    val options = if (hit.cell == null) arrayOf(current.grid.style.watch)
      else arrayOf(current.details, current.grid.style.watch)
    popup?.dismiss()
    val menu = AlertDialog.Builder(activity).setItems(options) { _, index ->
      if (hit.cell != null && index == 0) {
        selectedChannel = hit.channel
        selectedProgramme = hit.cell.id
        selectedMinute = hit.minute
        gridDirty = true
        send(hit, false, "details")
        announceAccessibility = true
        requestFrame()
      } else send(hit, true, "watch")
    }.create()
    menu.setOnDismissListener { popup = null }
    popup = menu
    menu.show()
  }

  override fun dispatchHoverEvent(event: MotionEvent): Boolean =
    if (active && accessibility.dispatchHoverEvent(event)) true else super.dispatchHoverEvent(event)

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.keyCode in KeyEvent.KEYCODE_DPAD_UP..KeyEvent.KEYCODE_DPAD_RIGHT) {
      if (event.action == KeyEvent.ACTION_DOWN && directionKey != event.keyCode) {
        directionKey = event.keyCode
        nameMotion.stop()
      } else if (event.action == KeyEvent.ACTION_UP && directionKey == event.keyCode) {
        directionKey = KeyEvent.KEYCODE_UNKNOWN
        requestFrame()
      }
    }
    if (ready && event.action == KeyEvent.ACTION_DOWN && diagnostics) metrics.key(event.eventTime)
    if (ready && accessibility.dispatchKeyEvent(event)) {
      if (diagnostics) requestFrame()
      return true
    }
    if (ready && event.action == KeyEvent.ACTION_DOWN) {
      val action = when (event.keyCode) {
        KeyEvent.KEYCODE_DPAD_UP -> Node.AccessibilityActionCompat.ACTION_SCROLL_UP.id
        KeyEvent.KEYCODE_DPAD_DOWN -> Node.AccessibilityActionCompat.ACTION_SCROLL_DOWN.id
        KeyEvent.KEYCODE_DPAD_LEFT -> Node.AccessibilityActionCompat.ACTION_SCROLL_LEFT.id
        KeyEvent.KEYCODE_DPAD_RIGHT -> Node.AccessibilityActionCompat.ACTION_SCROLL_RIGHT.id
        else -> 0
      }
      if (action != 0 && accessibilityScroll(action)) return true
    }
    return super.dispatchKeyEvent(event)
  }

  override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
    super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
    accessibility.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
    if (!gainFocus) { directionKey = KeyEvent.KEYCODE_UNKNOWN; nameMotion.stop() }
  }

  private fun accessibilityScroll(action: Int): Boolean {
    if (!ready) return false
    awaitedChannel = null
    if (!g.list && (action == GuideTouchAccessibility.EARLIER || action == GuideTouchAccessibility.LATER)) {
      this.action(if (action == GuideTouchAccessibility.EARLIER) "earlier" else "later")
      return true
    }
    var nextX = x
    var nextY = y
    when (action) {
      Node.ACTION_SCROLL_FORWARD, Node.AccessibilityActionCompat.ACTION_SCROLL_DOWN.id -> nextY += maxOf(g.row, g.body - g.row)
      Node.ACTION_SCROLL_BACKWARD, Node.AccessibilityActionCompat.ACTION_SCROLL_UP.id -> nextY -= maxOf(g.row, g.body - g.row)
      Node.AccessibilityActionCompat.ACTION_SCROLL_LEFT.id -> nextX -= direction * g.timeline
      Node.AccessibilityActionCompat.ACTION_SCROLL_RIGHT.id -> nextX += direction * g.timeline
      else -> return false
    }
    val previousX = x
    val previousY = y
    move(nextX, nextY)
    if (previousX == x && previousY == y) return false
    announceAccessibility = true
    requestFrame()
    return true
  }

  private fun accessibilityTargets(): List<GuideTouchAccessibility.Target> {
    val current = data ?: return emptyList()
    if (!ready) return emptyList()
    val targets = ArrayList<GuideTouchAccessibility.Target>()
    val bodyTop = countHeight + g.header
    fun bounds(left: Float, top: Float, right: Float, bottom: Float): Rect {
      val physicalLeft = if (g.rtl) g.width - right else left
      val physicalRight = if (g.rtl) g.width - left else right
      return Rect((physicalLeft * density).roundToInt(), (top * density).roundToInt(),
        (physicalRight * density).roundToInt(), (bottom * density).roundToInt())
    }
    if (current.count.isNotEmpty()) targets.add(GuideTouchAccessibility.Target("", "count", current.count,
      bounds(0f, 0f, g.width, countHeight)))
    val first = g.rowAt(y).coerceIn(0, channels.size)
    val last = (g.rowAt(y + g.body) + 1).coerceIn(first, channels.size)
    for (index in first until last) {
      val channel = channels[index]
      val rowY = (g.rowTop(index) - y).toFloat() + bodyTop
      val top = maxOf(bodyTop, rowY)
      val bottom = minOf(height / density, rowY + g.row)
      if (bottom <= top) continue
      val fact = facts[channel.id]
      val watch = Hit(channel.id, current.grid.now, current.grid.startsAt)
      val action = if (current.previewPlaying == channel.id) current.watchAction else current.previewAction
      val spokenChannel = if (channel.number.isEmpty()) channel.name else "${channel.number}, ${channel.name}"
      val channelLabel = if (action.isEmpty()) null else "$spokenChannel, $action"
      val favourite = if (g.list) fact?.favourite ?: channel.favourite else rows[channel.id]?.favourite ?: channel.favourite
      val favouriteLabel = current.grid.style.favouriteLabel.takeIf { favourite && it.isNotEmpty() }
      val failure = current.grid.style.channelFailures[channel.failing]?.label
      val label = if (g.list) listOf(channelLabel ?: spokenChannel, favouriteLabel, failure, fact?.now, fact?.remaining, fact?.next)
        .filterNot { it.isNullOrEmpty() }.joinToString(", ")
      else listOfNotNull(channelLabel ?: current.grid.clockCopy?.watch(spokenChannel) ?: spokenChannel, favouriteLabel, failure)
        .joinToString(", ")
      targets.add(GuideTouchAccessibility.Target(channel.id, "rail", label,
        bounds(0f, top, if (g.list) g.width else g.rail, bottom), selectedChannel == channel.id && selectedProgramme.isEmpty(),
        { activate(watch) }, { showContext(watch) }))
      if (g.list) continue
      val row = rows[channel.id] ?: continue
      val offset = row.originIn(current.grid.startsAt)
      val from = x / g.scale - offset
      val to = (x + g.timeline) / g.scale - offset
      var position = row.intervals.firstEndingAfter(from)
      val cellTop = maxOf(top, rowY + 5)
      val cellBottom = minOf(bottom, rowY + g.row - 6)
      if (cellBottom <= cellTop) continue
      if (row.unavailable || row.loaded && !row.listed) {
        targets.add(GuideTouchAccessibility.Target(channel.id, "empty", label,
          bounds(g.rail, cellTop, g.width, cellBottom), click = { activate(watch) }, hold = { showContext(watch) }))
      }
      while (position < row.intervals.cells.size) {
        val cell = row.intervals.cells[position++]
        if (cell.start >= to) break
        val left = maxOf(g.rail, g.rail + ((cell.start + offset) * g.scale - x).toFloat() + 2)
        val right = minOf(g.width, g.rail + ((cell.end + offset) * g.scale - x).toFloat() - 2)
        if (right <= left) continue
        val hit = Hit(channel.id, maxOf(cell.start, from) + offset, current.grid.startsAt, cell)
        val cellLabel = cell.accessibilityLabel(channel.name, current.grid.style.reminderLabel)
        val airing = current.grid.now >= cell.start + offset && current.grid.now < cell.end + offset
        targets.add(GuideTouchAccessibility.Target(channel.id, "programme:${cell.id}",
          if (airing && action.isNotEmpty()) "$cellLabel, $action" else cellLabel, bounds(left, cellTop, right, cellBottom),
          selectedChannel == channel.id && selectedProgramme == cell.id, { activate(hit) }, { showContext(hit) }))
      }
    }
    if (!chrome.top.isEmpty) {
      val top = chrome.top
      val rect = Rect((top.left * density).roundToInt(), ((top.top + countHeight) * density).roundToInt(),
        (top.right * density).roundToInt(), ((top.bottom + countHeight) * density).roundToInt())
      targets.add(GuideTouchAccessibility.Target("", "top", current.top, rect, click = ::goToTop))
    }
    return targets
  }

  private fun send(hit: Hit, press: Boolean, action: String?) {
    onProgramme(mapOf("channel" to hit.channel, "minute" to hit.minute, "startsAt" to hit.startsAt,
      "id" to hit.cell?.id.orEmpty(), "press" to press, "action" to action))
  }

  private fun action(action: String) {
    onProgramme(mapOf("channel" to "", "minute" to 0, "press" to false, "action" to action))
  }

  private data class LogoWindow(val first: Int, val last: Int, val lineup: Long, val list: Boolean, val density: Float)
  private data class Hit(val channel: String, val minute: Double, val startsAt: Long, val cell: GuideCell? = null)
  private data class Command(val channel: String, val minute: Double, val left: Double?, val startsAt: Long?)
  private class Retained<T> : LinkedHashMap<String, T>(256, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, T>?) = size > 256
  }
}
