package app.ether.vela.guide

import android.content.Context
import android.graphics.Canvas
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import app.ether.vela.player.GuidePreviewMotion
import com.facebook.react.uimanager.util.ReactFindViewUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference
import kotlin.math.ceil
import kotlin.math.floor

/** Focus, motion and painting all belong to this one Android view. Expo supplies facts and commands. */
class VelaGuideView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onProgramme by EventDispatcher<Map<String, Any?>>()
  private val onWindow by EventDispatcher<Map<String, Any?>>()
  private val onExit by EventDispatcher<Map<String, Any?>>()
  private val onDataApplied by EventDispatcher<Map<String, Any>>()

  private val renderer = GuideCanvas(context)
  private val nameMotion = GuideNameMotion(this) {
    lineup.channels.getOrNull(selected)?.let { renderer.nameSlot(selected, it) }
  }
  private val logos = GuideLogos(context, ::requestFrame)
  private val accessibility = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
  private val clock = Choreographer.getInstance()
  private val holdPreview = GuidePreviewMotion.appliesTo(context)
  private var previewHeld = false
  private var previewReleaseQueued = false
  private var previewReleaseAt = 0L
  // Pausing the player takes a frame or two on these boxes. A single tap moves first and leaves the preview
  // running. A key that stays down, or one press after another, pauses it: decoding and moving together
  // need more than the four cores have.
  private var browsing = false
  private val holdPreviewForTravel = Runnable {
    if (heldKey != KeyEvent.KEYCODE_UNKNOWN || browsing) {
      setPreviewHeld(true)
      requestFrame()
    }
  }
  private val releasePreview = Runnable {
    previewReleaseQueued = false
    if (!horizontal.moving && !vertical.moving && heldKey == KeyEvent.KEYCODE_UNKNOWN) setPreviewHeld(false)
  }

  private fun setPreviewHeld(hold: Boolean) {
    if (!holdPreview || previewHeld == hold) return
    previewHeld = hold
    GuidePreviewMotion.hold(rootView, hold)
  }
  private val lineupDelivery = GuideLineupDelivery<GuideLineup, GuideData>()
  private val railCache = GuideTVRailCache()
  private val lineupDecoder = GuideDecoder(railCache::decode) { value ->
    pendingLineup = null
    lineupDelivery.lineup(value.generation, value.value)
    applyPending()
  }
  private val dataDecoder = GuideDecoder(::decodeData) { value ->
    lineupDelivery.frame(value.lineupGeneration, value)
    applyPending()
  }
  private val deliveries = GuideRowDelivery()
  private var lineup = GuideLineup(emptyList())
  private val rows = object : LinkedHashMap<String, GuideRow>(256, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, GuideRow>?): Boolean = size > 256
  }
  private var data: GuideData? = null
  private var pendingLineup: String? = null
  private var pendingData: String? = null
  private var active = true
  private var selected = 0
  private var minute = 0.0
  private var positioned = false
  private var lineupAnchored = false
  private var travelSpeed = 0.0
  private var travelAnchor = 0.0
  private var timeKeyAt = 0L
  private var command: Command? = null
  private var serial = Long.MIN_VALUE
  private var pendingFocus = false

  private val horizontal = GuideScroll()
  private val vertical = GuideScroll()
  private val runwayGate = GuideRunwayGate()
  private var scheduled = false
  private var needsPrepare = true
  private var lastFrame = 0L
  private var windowAtRest = false
  private var hasDrawing = false
  private val frame = Choreographer.FrameCallback(::advance)
  private val logoQuiet = Runnable(::loadVisibleLogos)
  private var pendingGroupLeft = false
  private val startHeldTime = Runnable {
    pendingGroupLeft = false
    if (heldKey == KeyEvent.KEYCODE_DPAD_LEFT || heldKey == KeyEvent.KEYCODE_DPAD_RIGHT) {
      data?.let { beginTimeTravel(heldKey, it) }
    }
  }

  private val windowGate = GuideEventGate(150)
  private var lastRequestedEdge: Double? = null
  private var lastDrive = ""
  private var reportedDay: Int? = null
  private var lastWindow: GuideWindow? = null
  private var heldKey = KeyEvent.KEYCODE_UNKNOWN
  private var heldAt = 0L
  private var movedAt = 0L
  private var heldMeasured = false
  private var refocusPending = false

  var diagnostics = false
  private val metrics = GuideMetrics()
  private val density get() = resources.displayMetrics.density
  private val panelWidth get() = width / density
  private val panelHeight get() = height / density
  private val ready get() = active && data != null && lineup.channels.isNotEmpty() && width > 0 && height > 0

  init {
    setWillNotDraw(false)
    isFocusable = true
    isFocusableInTouchMode = true
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    if (Build.VERSION.SDK_INT >= 26) defaultFocusHighlightEnabled = false
  }

  /** Called by the Activity before its React remote pipeline. Back stays with the page. */
  internal var holdBack = false

  fun handleGuideBack(event: KeyEvent): Boolean {
    if (!holdBack || !hasGuideFocus()) return false
    awaitHold(event, backHeld)
    if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) {
      val held = event.eventTime - event.downTime >= HeldPress.HOLD_MS
      onExit(mapOf("toolbar" to false, "escape" to !held, "heldBack" to held))
    }
    return true
  }

  private val backHeld = Runnable {
    if (holdBack && hasGuideFocus() || ownsBackOutside()) {
      heldPress.spend(holdKey)
      onExit(mapOf("toolbar" to false, "escape" to false, "heldBack" to true))
    }
  }
  private val selectHeld = Runnable {
    if (hasGuideFocus() && ready) {
      heldPress.spend(holdKey)
      emitProgramme(false, true, "options")
    }
  }
  private var holdKey = KeyEvent.KEYCODE_UNKNOWN

  /** Starts the hold with the press and drops it with the release. */
  private fun awaitHold(event: KeyEvent, act: Runnable) {
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount > 0) return
    removeCallbacks(act)
    if (event.action != KeyEvent.ACTION_DOWN || event.isCanceled) return
    holdKey = event.keyCode
    postDelayed(act, (HeldPress.HOLD_MS - (SystemClock.uptimeMillis() - event.eventTime)).coerceAtLeast(0L))
  }

  /** While the preview plays, a long Back from the page's other controls is the guide's too. */
  internal var holdBackOutside = false
    set(value) {
      field = value
      if (value) outside = WeakReference(this) else if (outside?.get() === this) outside = null
    }

  private fun ownsBackOutside() = holdBackOutside && active && !coveredByPanel && isAttachedToWindow && isShown && hasWindowFocus()

  private fun takesBackOutside(event: KeyEvent): Boolean {
    awaitHold(event, backHeld)
    if (!ownsBackOutside()) return false
    if (event.action != KeyEvent.ACTION_UP || event.isCanceled || event.eventTime - event.downTime < HeldPress.HOLD_MS) return false
    onExit(mapOf("toolbar" to false, "escape" to false, "heldBack" to true))
    return true
  }

  companion object {
    /** Presses closer together than this are one walk through the guide. */
    private const val BROWSING_MS = 1_200L

    private var outside: WeakReference<VelaGuideView>? = null
    private val heldPress = HeldPress()

    /** What is left of a press whose hold has acted, before anything else on screen reads it. */
    @JvmStatic fun takesSpentPress(event: KeyEvent): Boolean =
      heldPress.takes(event.keyCode, event.action == KeyEvent.ACTION_DOWN, event.repeatCount)

    /** A short Back, and the press until its hold is up, keep their own way through the page. */
    @JvmStatic fun handleHeldBack(event: KeyEvent): Boolean = outside?.get()?.takesBackOutside(event) == true
  }

  private var coveredByPanel = false

  fun setPanelOpen(value: Boolean) {
    if (coveredByPanel == value) return
    coveredByPanel = value
    updateFocusability()
    if (value) {
      nameMotion.stop()
      if (isFocused) clearFocus()
    } else {
      fulfillFocus()
    }
    requestFrame()
  }

  private fun updateFocusability() {
    val acceptsFocus = active && !coveredByPanel
    isFocusableInTouchMode = acceptsFocus
    isFocusable = acceptsFocus
  }

  fun hasGuideFocus(): Boolean = active && !coveredByPanel && isFocused

  /** Diagnostic builds: what the page behind the guide paints, and switches to measure each part's cost. */
  private fun measureLayers() {
    val mode = runCatching {
      Class.forName("android.os.SystemProperties").getMethod("get", String::class.java).invoke(null, "debug.vela.guide") as String
    }.getOrDefault("")
    renderer.trial = mode
    val hidden = when (mode) {
      "hero-off" -> "vela-guide-hero"
      "picture-off" -> "vela-guide-picture"
      else -> null
    }
    if (hidden != null) post {
      val layer = ReactFindViewUtil.findView(rootView, hidden)
      layer?.visibility = View.INVISIBLE
      Log.i("VelaGuide", "diagnostic $mode applied=${layer != null}")
    }
    if (mode in setOf("scrims-off", "scrims-cache", "scrims-no-dither", "art-off")) post {
      val hero = ReactFindViewUtil.findView(rootView, "vela-guide-hero") as? ViewGroup ?: return@post
      val targets = if (mode == "art-off") {
        List(hero.childCount, hero::getChildAt)
          .filter { it.getTag(com.facebook.react.R.id.react_test_id) == "guide-programme-art" }
      } else {
        List(hero.childCount, hero::getChildAt).filterIsInstance<ViewGroup>()
          .mapNotNull { if (it.childCount == 1) it.getChildAt(0) else null }
          .filter { it.javaClass.simpleName == "LinearGradientView" }
      }
      targets.forEach { layer ->
        when (mode) {
          "scrims-cache" -> layer.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
          "scrims-no-dither" -> runCatching { layer.javaClass.getMethod("setDither", Boolean::class.javaPrimitiveType).invoke(layer, false) }
          else -> layer.visibility = View.INVISIBLE
        }
      }
      Log.i("VelaGuide", "diagnostic $mode applied=${targets.size}")
    }
    var view: android.view.View? = parent as? android.view.View
    while (view != null) {
      Log.i("VelaGuide", "layer ${view.javaClass.simpleName} ${view.width}x${view.height} bg=${view.background?.javaClass?.simpleName} " +
        "alpha=${view.alpha} layer=${view.layerType} clip=${view.clipToOutline} scale=${view.scaleX}")
      if (mode.contains("nobg")) view.background = null
      view = view.parent as? android.view.View
    }
  }

  fun setLineup(json: String) {
    pendingLineup = json
    if (active) lineupDecoder.submit(json)
  }

  fun setData(json: String) {
    pendingData = json
    if (active) dataDecoder.submit(json)
  }

  private fun applyPending() {
    val canReplace = heldKey == KeyEvent.KEYCODE_UNKNOWN && !horizontal.moving && !vertical.moving
    val (replacement, frame) = lineupDelivery.take(canReplace) ?: return
    replacement?.let(::applyLineup)
    applyData(frame)
  }

  private fun applyLineup(value: GuideLineup) {
    nameMotion.stop()
    if (diagnostics && lineup.channels.size != value.channels.size) {
      Log.i("VelaGuide", "diagnostic lineup channels=${value.channels.size}")
    }
    val previous = lineup
    val oldRow = selected
    val channel = previous.channels.getOrNull(oldRow)?.id
    lineup = value
    selected = value.restoreRow(previous, oldRow)
    lastWindow = null
    windowAtRest = true
    if (!applyCommand()) {
      val current = data
      if (positioned && current != null && channel != null) {
        val row = current.row.toDouble()
        lineupAnchored = true
        vertical.snap((vertical.position + (selected - oldRow) * row)
          .coerceIn(0.0, maxOf(0.0, value.channels.size * row - bodyHeight(current))))
      } else align()
      if (isFocused && channel != lineup.channels.getOrNull(selected)?.id) selectionChanged()
    }
    requestFrame()
  }

  private fun applyData(incoming: GuideData) {
    val old = data
    val start = incoming.travelStartAt ?: old?.travelStartAt
    val end = incoming.travelEndAt ?: old?.travelEndAt
    val origin = start ?: incoming.startsAt
    val shift = (incoming.startsAt - origin) / 60_000.0
    val previousShift = old?.let { (it.startsAt - origin) / 60_000.0 } ?: 0.0
    val confirmed = incoming.loadedRanges?.map { GuideTimeRange(it.from + shift, it.to + shift) }
    val ticks = incoming.ticks.map { if (shift == 0.0) it else it.copy(minute = it.minute + shift) }
    val value = incoming.copy(
      startsAt = origin,
      travelStartAt = start,
      travelEndAt = end,
      minutes = end?.let { (it - origin) / 60_000.0 } ?: maxOf(incoming.minutes + shift, (old?.minutes ?: 0.0) + previousShift),
      now = if (incoming.now < 0) incoming.now else incoming.now + shift,
      loadedRanges = confirmed?.let { mergeGuideCoverage(old?.loadedRanges.orEmpty(), it, previousShift) },
      ticks = if (old == null || !positioned) ticks else
        (old.ticks.map { if (previousShift == 0.0) it else it.copy(minute = it.minute + previousShift) } + ticks)
          .associateBy { it.minute }.values.sortedBy { it.minute },
    )
    pendingData = null
    when (deliveries.accept(value.delivery, value.delta, value.rows.map { it.id }, rows::containsKey)) {
      GuideRowDelivery.Decision.Skip -> return
      GuideRowDelivery.Decision.Full -> {
        onDataApplied(mapOf("delivery" to value.delivery, "needsFull" to true))
        return
      }
      GuideRowDelivery.Decision.Apply -> Unit
    }
    if (!value.nameMotion || old?.row != value.row || old?.rail != value.rail || old?.style != value.style) nameMotion.stop()
    val oldCell = selectedCell(old)
    data = value
    if (old != null) {
      val delta = (old.startsAt - value.startsAt) / 60_000.0
      if (delta != 0.0 || value.scale != old.scale) {
        minute += delta
        horizontal.snap(guideTimeOffset(horizontal.position / old.scale + delta, value.scale, timelineWidth(value), value.minutes))
      }
    }
    for (row in value.rows) {
      val previous = rows[row.id]
      if (previous == null) {
        rows[row.id] = row
        continue
      }
      // Cache prepared programmes by channel and absolute time across pending and overlapping windows.
      val offset = previous.originIn(row.startsAt)
      val saved = previous.intervals.cells
      val coverage = mergeGuideCoverage(previous.coverage, row.coverage, offset)
      val keepFrom = if (heldKey == KeyEvent.KEYCODE_DPAD_LEFT || heldKey == KeyEvent.KEYCODE_DPAD_RIGHT)
        Double.NEGATIVE_INFINITY else minOf(row.from - 1440, coverage.firstOrNull()?.from ?: row.from)
      val keepTo = if (heldKey == KeyEvent.KEYCODE_DPAD_LEFT || heldKey == KeyEvent.KEYCODE_DPAD_RIGHT)
        Double.POSITIVE_INFINITY else maxOf(row.to + 1440, coverage.lastOrNull()?.to ?: row.to)
      val first = previous.intervals.firstEndingAfter(keepFrom - offset)
      val kept = saved.asSequence().drop(first).takeWhile { it.start + offset < keepTo }
        .map { if (offset == 0.0) it else it.copy(start = it.start + offset, end = it.end + offset) }.toList()
      // A narrow refresh may clip a cell at its delivery boundary. Keep the
      // wider stored cell when both answers describe the same programme.
      val byId = kept.associateBy { it.id }
      val refreshed = row.intervals.cells.map { cell ->
        val prior = byId[cell.id]
        val bounds = prior?.let { guideClippedProgramme(it, cell, it.clock?.startLabel, it.clock?.endLabel,
          cell.clock?.startLabel, cell.clock?.endLabel) }
        bounds?.let { cell.copy(start = it.from, end = it.to) } ?: cell
      }
      val intervals = mergeGuideIntervals(GuideIntervals(kept), GuideIntervals(refreshed), row.coverage, GuideCell::id)
      rows[row.id] = row.copy(
        from = minOf(row.from, intervals.cells.firstOrNull()?.start ?: row.from, coverage.firstOrNull()?.from ?: row.from),
        to = maxOf(row.to, intervals.cells.lastOrNull()?.end ?: row.to, coverage.lastOrNull()?.to ?: row.to),
        loaded = row.loaded || coverage.isNotEmpty() || previous.loaded && intervals.cells.isNotEmpty(),
        listed = row.listed || intervals.cells.isNotEmpty(),
        intervals = intervals,
        coverage = coverage,
      )
    }
    trimGuideRows(rows, value, lineup)
    if (value.delivery > 0) onDataApplied(mapOf("delivery" to value.delivery))
    if (diagnostics && heldKey != KeyEvent.KEYCODE_UNKNOWN) {
      Log.i("VelaGuide", "diagnostic listings delivery=${value.delivery} start=${value.startsAt} ranges=${value.loadedRanges}")
      val first = value.rows.firstOrNull()?.let { lineup.index[it.id] } ?: -1
      val last = value.rows.lastOrNull()?.let { lineup.index[it.id] } ?: -1
      val supplied = value.rows.count { it.intervals.cells.isNotEmpty() }
      val start = (vertical.position / value.row).toInt().coerceIn(0, lineup.channels.size)
      val end = ceil((vertical.position + bodyHeight(value)) / value.row).toInt().coerceIn(start, lineup.channels.size)
      val left = horizontal.position / value.scale
      val right = left + timelineWidth(value) / value.scale
      val cached = (start until end).count { at ->
        val row = rows[lineup.channels[at].id] ?: return@count false
        val offset = row.originIn(value.startsAt)
        val cell = row.intervals.cells.getOrNull(row.intervals.firstEndingAfter(left - offset))
        cell != null && cell.start + offset < right
      }
      Log.i("VelaGuide", "diagnostic held listings selected=$selected suppliedRows=$first..$last rowsWithCells=$supplied cachedVisible=$cached/${end - start}")
    }
    if (!applyCommand()) {
      align(followRow = !lineupAnchored || old == null || old.row != value.row)
      val cell = selectedCell(value)
      if (isFocused && positioned && (oldCell?.id != cell?.id ||
          oldCell?.clock?.name != cell?.clock?.name || oldCell?.label != cell?.label)) selectionChanged()
    }
    if (isFocused) updateAccessibility(announce = false)
    requestFrame()
  }

  fun navigate(raw: Map<String, Any?>) {
    val next = (raw["serial"] as? Number)?.toLong() ?: return
    if (next <= serial) return
    serial = next
    pendingFocus = false
    command = Command(raw["channel"] as? String ?: "", (raw["minute"] as? Number)?.toDouble() ?: 0.0,
      (raw["startsAt"] as? Number)?.toLong(), raw["focus"] as? Boolean == true,
      (raw["left"] as? Number)?.toDouble(), raw["retainPosition"] == true,
      (raw["topRow"] as? Number)?.toInt(), raw["awaitChannel"] == true, raw["restoreSelection"] == true)
    applyCommand()
  }

  private fun applyCommand(): Boolean {
    val next = command ?: return false
    val current = data ?: return false
    if (!ready || next.awaitChannel && !lineup.index.containsKey(next.channel)) return false
    if (next.retainPosition && positioned) {
      command = null
      if (next.restoreSelection) {
        lineup.index[next.channel]?.let { selected = it }
        val delta = ((next.startsAt ?: current.startsAt) - current.startsAt) / 60_000.0
        minute = clampMinute(next.minute + delta, current.minutes)
        selectionChanged()
        requestFrame()
      }
      pendingFocus = next.focus && !isFocused
      fulfillFocus()
      return true
    }
    val delta = ((next.startsAt ?: current.startsAt) - current.startsAt) / 60_000.0
    nameMotion.stop()
    val target = next.minute + delta
    selected = lineup.index[next.channel] ?: 0
    minute = clampMinute(target, current.minutes)
    if (target != minute && target != next.appliedMinute) {
      // Keep an absolute command across an asynchronous prepend/append. The
      // clamped position requests its edge without repeatedly stealing focus.
      next.appliedMinute = target
      command = next.copy(focus = false, appliedMinute = target)
    } else if (target == minute) {
      command = null
    } else {
      return false
    }
    val timelineWidth = timelineWidth(current)
    val bodyHeight = bodyHeight(current)
    val left = next.left?.plus(delta) ?: (minute - timelineWidth / current.scale / 3)
    horizontal.snap(guideTimeOffset(left, current.scale, timelineWidth, current.minutes))
    lineupAnchored = false
    vertical.snap(((next.topRow ?: selected - 1).coerceAtLeast(0) * current.row.toDouble()).coerceIn(0.0,
      maxOf(0.0, lineup.channels.size * current.row.toDouble() - bodyHeight)))
    positioned = true
    val wasFocused = isFocused
    pendingFocus = next.focus && !wasFocused
    fulfillFocus()
    if (wasFocused || !isFocused) selectionChanged()
    windowAtRest = true
    requestFrame()
    return true
  }

  private fun fulfillFocus() {
    if (active && !coveredByPanel && pendingFocus && ready && isAttachedToWindow && requestFocus()) pendingFocus = false
  }

  fun setActive(value: Boolean) {
    if (active == value) return
    active = value
    updateFocusability()
    importantForAccessibility = if (value) IMPORTANT_FOR_ACCESSIBILITY_YES else IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    if (value) {
      windowGate.reset()
      lastWindow = null
      pendingLineup?.let(lineupDecoder::submit)
      pendingData?.let(dataDecoder::submit)
      applyCommand()
      fulfillFocus()
      requestFrame()
      invalidate()
    } else {
      lineupDecoder.cancel()
      dataDecoder.cancel()
      pendingFocus = false
      command = command?.copy(focus = false)
      if (isFocused) clearFocus()
      stopWork()
      invalidate()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    // The launch theme paints the whole window under the app's own page, on every frame.
    appContext.currentActivity?.window?.setBackgroundDrawable(null)
    applyCommand()
    fulfillFocus()
    requestFrame()
  }

  override fun onDetachedFromWindow() {
    stopWork()
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    nameMotion.stop()
    if (!applyCommand()) align()
    windowAtRest = true
    requestFrame()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus) {
      nameMotion.stop()
      endDirection()
      removeCallbacks(logoQuiet)
    } else {
      fulfillFocus()
      requestFrame()
    }
  }

  override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
    super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
    if (!active) return
    if (gainFocus) {
      if (diagnostics) measureLayers()
      refocusPending = true
      if (ready) selectionChanged()
    } else {
      nameMotion.stop()
      if (heldKey != KeyEvent.KEYCODE_UNKNOWN) endDirection(wasFocused = true)
      refocusPending = false
      onExit(mapOf("toolbar" to false))
    }
    requestFrame()
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (!hasGuideFocus() || !isGuideKey(keyCode)) return super.onKeyDown(keyCode, event)
    if (!ready || event.isCanceled) return true
    if (diagnostics) metrics.key(event.eventTime)
    when (keyCode) {
      KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_MENU -> {
        browsing = false
        removeCallbacks(holdPreviewForTravel)
        setPreviewHeld(false)
        if (keyCode != KeyEvent.KEYCODE_MENU) awaitHold(event, selectHeld)
      }
      else -> {
        if (heldKey == KeyEvent.KEYCODE_UNKNOWN) windowGate.reset()
        val began = heldKey != keyCode
        heldKey = keyCode
        if (began) {
          nameMotion.stop()
          removeCallbacks(startHeldTime)
          if (holdPreview) {
            removeCallbacks(releasePreview)
            previewReleaseQueued = false
            removeCallbacks(holdPreviewForTravel)
            if (!previewHeld) postDelayed(holdPreviewForTravel, 150L)
          }
          travelSpeed = 0.0
          val pressedAt = SystemClock.uptimeMillis()
          browsing = pressedAt - movedAt < BROWSING_MS
          heldAt = pressedAt
          movedAt = pressedAt
          heldMeasured = false
          runwayGate.reset(heldAt)
          if (diagnostics) logTravel(current = data, elapsed = 0L)
        }
        val current = data ?: return true
        if (keyCode == KeyEvent.KEYCODE_DPAD_UP && selected == 0) {
          if (event.repeatCount == 0) {
            endDirection()
            onExit(mapOf("toolbar" to false, "navigation" to true))
          }
        } else if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
          if (began && keyCode == KeyEvent.KEYCODE_DPAD_LEFT && current.listingMinute >= 0 &&
              (minute <= current.listingMinute || selectedCell(current)?.let { current.listingMinute >= it.start && current.listingMinute < it.end } == true)) {
            pendingGroupLeft = true
            postDelayed(startHeldTime, HeldPress.HOLD_MS)
            return true
          }
          if (pendingGroupLeft) return true
          if (event.repeatCount > 0) {
            beginTimeTravel(keyCode, current)
            val repeatMs = event.eventTime - timeKeyAt
            if (repeatMs < 200L) travelSpeed = timeDirection(keyCode) * guideTravelSpeed(repeatMs, SystemClock.uptimeMillis() - heldAt)
          } else {
            step(keyCode, current)
            reportWindow(current, trailing = true)
            // A tap keeps its usual single step. Once the key stays down,
            // continue that motion without waiting for Android's first repeat.
            postDelayed(startHeldTime, 100L)
          }
          timeKeyAt = event.eventTime
        } else {
          step(keyCode, current, event.repeatCount > 0)
          if (began && (keyCode == KeyEvent.KEYCODE_PAGE_UP || keyCode == KeyEvent.KEYCODE_PAGE_DOWN)) {
            reportWindow(current, trailing = true)
          }
        }
      }
    }
    requestFrame()
    return true
  }

  override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
    if (!isGuideKey(keyCode) || !active) return super.onKeyUp(keyCode, event)
    removeCallbacks(selectHeld)
    if (!event.isCanceled && hasGuideFocus()) {
      when (keyCode) {
        KeyEvent.KEYCODE_MENU -> emitProgramme(false, true, "options")
        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
          if (event.eventTime - event.downTime >= HeldPress.HOLD_MS) emitProgramme(false, true, "options")
          else performClick()
        }
      }
    }
    if (heldKey == keyCode) {
      if (diagnostics) Log.i("VelaGuide", "preview key-up ${event.eventTime} received ${SystemClock.uptimeMillis()}")
      val groups = pendingGroupLeft && !event.isCanceled && isFocused
      endDirection()
      if (groups) onExit(mapOf("toolbar" to false, "groups" to true))
    }
    return true
  }

  private fun isGuideKey(key: Int): Boolean = when (key) {
    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
    KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_PAGE_DOWN, KeyEvent.KEYCODE_MENU -> true
    else -> false
  }

  private fun timeDirection(key: Int) = if (key == KeyEvent.KEYCODE_DPAD_RIGHT) 1 else -1

  private fun beginTimeTravel(key: Int, current: GuideData) {
    if (travelSpeed != 0.0) return
    travelAnchor = (minute * current.scale - horizontal.position).coerceIn(0.0, timelineWidth(current))
    travelSpeed = timeDirection(key) * guideTravelSpeed(55)
    requestFrame()
  }

  private fun step(key: Int, current: GuideData, repeat: Boolean = false) {
    val oldRow = selected
    val oldMinute = minute
    command = null
    when (key) {
      KeyEvent.KEYCODE_DPAD_UP -> selected--
      KeyEvent.KEYCODE_DPAD_DOWN -> selected++
      KeyEvent.KEYCODE_PAGE_UP -> selected -= pageRows(current)
      KeyEvent.KEYCODE_PAGE_DOWN -> selected += pageRows(current)
      KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> {
        val direction = timeDirection(key)
        val row = rows[lineup.channels[selected].id]
        val offset = row?.originIn(current.startsAt) ?: 0.0
        val step = guideTimeStep(row?.intervals, minute - offset, direction) + offset
        minute = guideTravelMinute(minute, step - minute, 1.0, current.minutes)
      }
    }
    selected = selected.coerceIn(0, lineup.channels.lastIndex)
    if (repeat && selected != oldRow && !allowRowTravel(selected, selected.compareTo(oldRow), current)) selected = oldRow
    if (selected != oldRow || minute != oldMinute) {
      positioned = true
      align(followTime = minute != oldMinute)
      selectionChanged()
    }
  }

  private fun allowRowTravel(next: Int, direction: Int, current: GuideData): Boolean {
    val height = bodyHeight(current)
    val rowSize = current.row.toDouble()
    val count = lineup.channels.size
    val top = bandOffset(next * rowSize, rowSize, vertical.target, height, count * rowSize)
    val wanted = if (direction > 0) ceil((top + height) / rowSize).toInt().coerceIn(1, count) - 1
      else floor(top / rowSize).toInt().coerceIn(0, count - 1)
    val edge = if (direction > 0) ceil((vertical.position + height) / rowSize).toInt().coerceIn(1, count) - 1
      else floor(vertical.position / rowSize).toInt().coerceIn(0, count - 1)
    if ((wanted - edge) * direction < 0) return true
    val left = horizontal.position / current.scale
    val right = left + timelineWidth(current) / current.scale
    val coverage = guidePaintCoverage(left, right, current.loadedRanges)
    if (top == vertical.target && rowPainted(next, current, coverage)) return true
    var position = edge
    while (position in 0 until count && (position - edge) * direction <= 8) {
      if (!rowPainted(position, current, coverage)) break
      position += direction
    }
    val now = SystemClock.uptimeMillis()
    val room = position !in 0 until count || (position - wanted) * direction >= 2
    val waiting = runwayGate.waitingAtEdge(now, (position - direction).toDouble() * direction, position != edge, blocked = !room)
    if (room) return true
    return !waiting && runwayGate.takeUncoveredRow(now)
  }

  private fun rowPainted(position: Int, current: GuideData, coverage: GuideTimeRange?): Boolean {
    val row = rows[lineup.channels[position].id] ?: return false
    val known = coverage ?: return false
    val origin = row.originIn(current.startsAt)
    val from = maxOf(known.from - origin, row.from)
    val to = minOf(known.to - origin, row.to)
    if (from >= to) return false
    if (row.unavailable) return true
    if (!row.loaded || minute < row.from + origin || minute >= row.to + origin) return false
    if (!row.listed) return guideTimeAvailable(minute, current.minutes, current.loadedRanges)
    val cell = row.intervals.cells.getOrNull(row.intervals.firstEndingAfter(from)) ?: return false
    return cell.start < to
  }

  private fun pageRows(current: GuideData) = maxOf(1, floor(bodyHeight(current) / current.row).toInt())

  private fun endDirection(wasFocused: Boolean = isFocused) {
    removeCallbacks(startHeldTime)
    pendingGroupLeft = false
    if (!browsing) removeCallbacks(holdPreviewForTravel)
    val hadInput = heldKey != KeyEvent.KEYCODE_UNKNOWN
    heldKey = KeyEvent.KEYCODE_UNKNOWN
    travelSpeed = 0.0
    if (hadInput) {
      movedAt = SystemClock.uptimeMillis()
      previewReleaseAt = movedAt + BROWSING_MS
    }
    if (hadInput) selectionChanged(focused = wasFocused)
    windowAtRest = windowAtRest || hadInput
    requestFrame()
  }

  override fun performClick(): Boolean {
    if (!ready) return false
    super.performClick()
    emitProgramme(press = true, focused = isFocused)
    return true
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    if (!ready) return
    info.className = "android.widget.Button"
    info.isClickable = true
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
    info.isScrollable = true
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
  }

  override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
    val current = data
    if (ready && current != null) {
      when (action) {
        AccessibilityNodeInfo.ACTION_CLICK -> return performClick()
        AccessibilityNodeInfo.ACTION_SCROLL_FORWARD, AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> {
          step(if (action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) KeyEvent.KEYCODE_DPAD_DOWN else KeyEvent.KEYCODE_DPAD_UP, current)
          updateAccessibility(announce = true)
          requestFrame()
          return true
        }
      }
    }
    return super.performAccessibilityAction(action, arguments)
  }

  private fun selectedCell(current: GuideData?): GuideCell? {
    val channel = lineup.channels.getOrNull(selected) ?: return null
    val row = rows[channel.id] ?: return null
    if (current == null) return null
    val index = row.intervals.at(minute - row.originIn(current.startsAt))
    return row.intervals.cells.getOrNull(index)
  }

  private fun selectedLabel(current: GuideData?): String {
    val channel = lineup.channels.getOrNull(selected) ?: return ""
    val label = selectedCell(current)?.accessibilityLabel(channel.name, current?.style?.reminderLabel.orEmpty()) ?: channel.name
    val favourite = rows[channel.id]?.favourite ?: channel.favourite
    val marker = current?.style?.favouriteLabel.orEmpty()
    val failure = current?.style?.channelFailures?.get(channel.failing)?.label
    return listOfNotNull(label, marker.takeIf { favourite && it.isNotEmpty() }, failure).joinToString(", ")
  }

  private fun updateAccessibility(announce: Boolean) {
    if (!accessibility.isEnabled) return
    val label = selectedLabel(data)
    if (label == contentDescription) return
    contentDescription = label
    if (announce && accessibility.isEnabled) sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_SELECTED)
  }

  private fun selectionChanged(focused: Boolean = isFocused) {
    // The grid draws and prefetches while the key is held. Publish the selection on release
    // so the programme header and preview never chase intermediate rows.
    if (!ready || !isAttachedToWindow || heldKey != KeyEvent.KEYCODE_UNKNOWN) return
    emitProgramme(press = false, focused = focused)
    updateAccessibility(announce = true)
  }

  private fun emitProgramme(press: Boolean, focused: Boolean, action: String? = null) {
    val channel = lineup.channels.getOrNull(selected) ?: return
    refocusPending = false
    onProgramme(mapOf("channel" to channel.id, "minute" to minute, "startsAt" to data?.startsAt,
      "press" to press, "focused" to focused, "action" to action))
  }

  private fun align(followTime: Boolean = false, followRow: Boolean = true) {
    val current = data ?: return
    if (!ready) return
    if (!positioned) {
      minute = clampMinute(current.now, current.minutes)
      horizontal.snap(guideTimeOffset(floor((minute - 30) / 30) * 30, current.scale, timelineWidth(current), current.minutes))
      positioned = true
    } else {
      minute = clampMinute(minute, current.minutes)
    }
    if (followTime) horizontal.follow(minute * current.scale, 1.0, timelineWidth(current), current.minutes * current.scale)
    else {
      val limit = maxOf(0.0, current.minutes * current.scale - timelineWidth(current))
      if (horizontal.position > limit || horizontal.target > limit) horizontal.snap(minOf(horizontal.position, limit))
    }
    if (followRow) {
      lineupAnchored = false
      vertical.follow(selected * current.row.toDouble(), current.row.toDouble(), bodyHeight(current),
        lineup.channels.size * current.row.toDouble())
    }
  }

  private fun timelineWidth(current: GuideData) = maxOf(1.0, (panelWidth - current.rail).toDouble())
  private fun bodyHeight(current: GuideData) = maxOf(1.0, (panelHeight - current.ruler).toDouble())

  private fun requestFrame() {
    needsPrepare = true
    scheduleFrame()
  }

  private fun scheduleFrame() {
    if (!active || !isAttachedToWindow || scheduled) return
    scheduled = true
    clock.postFrameCallback(frame)
  }

  private fun advance(frameTime: Long) {
    scheduled = false
    metrics.flush()
    val current = data
    if (!ready || current == null) {
      hasDrawing = false
      invalidate()
      return
    }
    val movingBefore = horizontal.moving || vertical.moving
    val previousX = horizontal.position
    val elapsed = if (lastFrame == 0L) 1.0 / 60 else ((frameTime - lastFrame) / 1e9).coerceIn(0.0, 0.05)
    lastFrame = frameTime
    if (travelSpeed != 0.0) {
      val next = guideTravelMinute(minute, travelSpeed, elapsed, current.minutes)
      if (next != minute) {
        minute = next
        horizontal.snap(guideTimeOffset(minute - travelAnchor / current.scale, current.scale,
          timelineWidth(current), current.minutes))
        needsPrepare = true
      }
    } else horizontal.advance(elapsed)
    vertical.advance(elapsed)
    if (diagnostics && heldKey != KeyEvent.KEYCODE_UNKNOWN && !heldMeasured) {
      val sincePress = SystemClock.uptimeMillis() - heldAt
      if (sincePress >= 5_000) {
        heldMeasured = true
        logTravel(current, sincePress)
      }
    }
    if (needsPrepare || movingBefore) {
      val shift = !needsPrepare && previousX == horizontal.position && renderer.shiftRows(vertical.position, lineup.channels.size)
      if (!shift) {
        prepareDrawing(current)
      }
      needsPrepare = false
      hasDrawing = true
    }
    invalidate()

    val moving = horizontal.moving || vertical.moving
    val held = heldKey != KeyEvent.KEYCODE_UNKNOWN
    if (refocusPending && isFocused && !held) selectionChanged()
    if (movingBefore && !moving) windowAtRest = true
    if (!moving && !held && windowAtRest) applyPending()
    if (previewHeld && !held && !moving && !previewReleaseQueued) {
      previewReleaseQueued = true
      postDelayed(releasePreview, (previewReleaseAt - SystemClock.uptimeMillis()).coerceAtLeast(0L))
    }
    reportWindow(data ?: current, windowAtRest && !moving && !held)
    removeCallbacks(logoQuiet)
    if (!moving && !held) postDelayed(logoQuiet, 110)
    if (moving || held || !hasGuideFocus() || !hasWindowFocus() || !current.nameMotion) nameMotion.stop()
    else nameMotion.rest(selected)
    if (moving || travelSpeed != 0.0 || diagnostics && (held || metrics.awaitingDraw())) scheduleFrame()
    else lastFrame = 0L
  }

  private fun logTravel(current: GuideData?, elapsed: Long) {
    if (current == null) return
    Log.i("VelaGuide", "diagnostic held distance key=$heldKey elapsed=$elapsed row=${vertical.position / current.row} left=${horizontal.position / current.scale}")
  }

  private fun reportWindow(current: GuideData, trailing: Boolean) {
    // Fetch in the direction of the spring while painting its actual position.
    val x = horizontal.target
    val window = windowBucket(vertical.target, bodyHeight(current), current.row, lineup.channels.size,
      x / current.scale, (x + timelineWidth(current)) / current.scale)
    val edge = if (travelSpeed != 0.0) {
      val lead = (travelSpeed * 2).coerceIn(-720.0, 720.0)
      floor((minute + lead) / 180) * 180
    } else null
    val drive = when (heldKey) {
      KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> "down"
      KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_PAGE_UP -> "up"
      KeyEvent.KEYCODE_DPAD_LEFT -> "left"
      KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
      else -> "rest"
    }
    val day = current.dayAt(horizontal.position / current.scale)?.offset
    if ((day != reportedDay || window != lastWindow || edge != lastRequestedEdge || drive != lastDrive || trailing) && windowGate.take(SystemClock.uptimeMillis(), trailing)) {
      windowAtRest = false
      lastWindow = window
      lastRequestedEdge = edge
      lastDrive = drive
      reportedDay = day
      val first = floor(vertical.target / current.row).toInt().coerceIn(0, lineup.channels.size)
      val last = ceil((vertical.target + bodyHeight(current)) / current.row).toInt().coerceIn(first, lineup.channels.size)
      onWindow(mapOf("first" to window.first, "last" to window.last, "from" to window.from, "to" to window.to,
        "pageTurn" to (heldKey == KeyEvent.KEYCODE_PAGE_UP || heldKey == KeyEvent.KEYCODE_PAGE_DOWN),
        "visibleFirst" to first, "visibleLast" to last, "minute" to minute, "startsAt" to current.startsAt,
        "moving" to (heldKey != KeyEvent.KEYCODE_UNKNOWN || horizontal.moving || vertical.moving),
        "requestedMinute" to edge, "drive" to drive, "day" to day))
    }
  }

  private fun loadVisibleLogos() {
    val current = data ?: return
    if (!ready || !hasWindowFocus() || heldKey != KeyEvent.KEYCODE_UNKNOWN) return
    logos.load(lineup.channels, renderer.firstRow, renderer.lastRow, density, current.style.small)
  }

  private fun prepareDrawing(current: GuideData) {
    renderer.prepare(current, lineup.channels, rows, logos, panelWidth, panelHeight, density,
      horizontal.position, vertical.position, selected, minute, hasGuideFocus())
    logos.recycle(lineup.channels, lineup.index, renderer.firstRow, renderer.lastRow)
  }

  override fun onDraw(canvas: Canvas) {
    // Visibility can commit after the last choreographer callback for this frame.
    val current = data
    if (ready && needsPrepare && current != null) {
      prepareDrawing(current)
      needsPrepare = false
      hasDrawing = true
    }
    // React Native turns child clipping off, so a plain fill would otherwise cover the page around the guide.
    val saved = canvas.save()
    canvas.clipRect(0, 0, width, height)
    if (hasDrawing) renderer.draw(canvas, record = active)
    else canvas.drawColor(0xff090b0e.toInt())
    canvas.restoreToCount(saved)
    if (active && diagnostics && hasDrawing) {
      metrics.drawn(SystemClock.uptimeMillis(), heldKey != KeyEvent.KEYCODE_UNKNOWN || horizontal.moving || vertical.moving)
    }
  }

  private fun stopWork() {
    nameMotion.stop()
    removeCallbacks(startHeldTime)
    removeCallbacks(backHeld)
    removeCallbacks(selectHeld)
    travelSpeed = 0.0
    clock.removeFrameCallback(frame)
    removeCallbacks(releasePreview)
    removeCallbacks(holdPreviewForTravel)
    previewReleaseQueued = false
    browsing = false
    setPreviewHeld(false)
    scheduled = false
    lastFrame = 0L
    removeCallbacks(logoQuiet)
    heldKey = KeyEvent.KEYCODE_UNKNOWN
    refocusPending = false
    metrics.reset()
    renderer.clearFocusAndLogos()
    logos.clear()
  }

  private data class Command(val channel: String, val minute: Double, val startsAt: Long?, val focus: Boolean,
    val left: Double?, val retainPosition: Boolean, val topRow: Int?, val awaitChannel: Boolean, val restoreSelection: Boolean, var appliedMinute: Double? = null)

  private fun clampMinute(value: Double, minutes: Double) = value.coerceIn(0.0, minutes - 0.01)
}

/** Revisit a group using its decoded immutable rail. A new generation still pairs with fresh listings. */
private class GuideTVRailCache {
  private val large = android.util.LruCache<Long, GuideLineup>(4)
  private val small = android.util.LruCache<Long, GuideLineup>(16)

  fun decode(wire: String): GuideTouchLineup {
    if (wire.startsWith("{")) return decodeTouchLineup(wire)
    val first = wire.indexOf(':')
    val second = wire.indexOf(':', first + 1)
    val generation = wire.substring(0, first).toLong()
    val id = wire.substring(first + 1, second).toLong()
    val lineup = large.get(id) ?: small.get(id) ?: decodeLineup(wire.substring(second + 1)).also {
      (if (it.channels.size > 1000) large else small).put(id, it)
    }
    return GuideTouchLineup(generation, lineup)
  }
}
