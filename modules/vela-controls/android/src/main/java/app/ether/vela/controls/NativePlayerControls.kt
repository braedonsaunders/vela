package app.ether.vela.controls

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.Rect
import android.graphics.RectF
import android.text.format.DateFormat
import java.util.Date
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import app.ether.vela.player.PlaybackControls
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.Executors
import kotlin.math.abs

internal class NativePlayerControls(context: Context, appContext: AppContext) : ExpoView(context, appContext), PlaybackControls.KeyOwner {
  private val onCommit by EventDispatcher<Map<String, Any>>()
  private val onPreview by EventDispatcher<Map<String, Any>>()
  private val onTimelineFocus by EventDispatcher<Map<String, Boolean>>()
  private val main = Handler(Looper.getMainLooper())
  private val clock = PlaybackControls.Clock()
  private val chapterPath = Path()
  private var segmentPaths: Array<Pair<Int, Path>> = emptyArray()
  private var marksWidth = -1
  private var marksStart = Double.NaN
  private var marksEnd = Double.NaN
  private var marksHalf = Float.NaN
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val text = Paint(Paint.ANTI_ALIAS_FLAG)
  private val density = resources.displayMetrics.density
  private var model: ControlsModel? = null
  private var request = 0
  private var active = false
  private var ticking = false
  private var preferred = false
  private var preferredPending = false
  private var available = false
  private var target = Double.NaN
  private val choice = ScrubChoice()
  private var dragging = false
  private var steeringKey = false
  private var steerDirection = 0
  private var steerDown = 0L
  private var steerRepeat = 0L
  private var steerFrame = 0L
  private val steer = Runnable { advanceSteer() }
  private var lastPositionSecond = -1L
  private var lastDurationSecond = -1L
  private var positionText = ""
  private var durationText = ""
  private var durationWidth = 0f
  private var positionWidth = 0f
  private var finishText = ""
  private var finishWidth = 0f
  private var finishMinute = Long.MIN_VALUE
  private var previewText = ""
  private var previewTextWidth = 0f
  private var previewRequest = 0
  private var soughtPreview = false
  private val wallClock = DateFormat.getTimeFormat(context)
  private val preview = ControlsPreview(context) { invalidate() }
  private val spriteSource = Rect()
  private val spriteTarget = RectF()
  private val previewLater = Runnable {
    val data = model ?: return@Runnable
    if (!target.isFinite()) return@Runnable
    soughtPreview = true
    onPreview(mapOf("request" to previewRequest, "seconds" to target, "session" to data.session, "source" to data.source))
  }

  private val start: Double get() = if (model?.live == true) clock.liveStart else 0.0
  private val end: Double get() = (if (model?.live == true) clock.liveEdge else clock.duration).coerceAtLeast(start)
  private val length: Double get() = end - start
  private var baseline = 0f
  private var frameStart = 0L
  private var firstKey = -1L
  private var frameCount = 0
  private var worstFrame = 0L
  private var lastFrame = 0L
  var diagnostics = false
    set(value) { field = value; scheduleDiagnostics() }

  private val tick = object : Runnable {
    override fun run() {
      if (!ticking || !isAttachedToWindow) return
      refresh()
      main.postDelayed(this, 100)
    }
  }
  private val rest = Runnable { if (choice.release() == ScrubChoice.End.COMMIT && !dragging) commit() }
  private val letGo = Runnable { cancel(); refresh() }

  init {
    setWillNotDraw(false)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    setTag(com.facebook.react.R.id.react_test_id, "player-scrub")
  }

  fun submit(payload: String) {
    val submitted = ++request
    decoder.execute {
      val next = runCatching { ControlsModel.decode(payload) }.getOrNull() ?: return@execute
      main.post {
        if (request != submitted || next.generation <= (model?.generation ?: -1)) return@post
        val previous = model
        if (previous?.session != next.session || previous.source != next.source) cancel()
        model = next
        contentDescription = next.label
        text.typeface = if (next.font.isEmpty()) Typeface.DEFAULT else ReactFontManager.getInstance().getTypeface(next.font, Typeface.NORMAL, context.assets)
        text.textSize = android.util.TypedValue.applyDimension(android.util.TypedValue.COMPLEX_UNIT_SP,
          next.fontSize, resources.displayMetrics)
        baseline = -text.ascent()
        marksWidth = -1
        lastDurationSecond = Long.MIN_VALUE
        lastPositionSecond = Long.MIN_VALUE
        finishMinute = Long.MIN_VALUE
        refresh()
        claimFocus()
      }
    }
  }

  fun setControlsEnabled(enabled: Boolean) {
    if (active == enabled) return
    active = enabled
    isFocusable = enabled
    if (!enabled) {
      cancel()
      clearFocus()
    }
    schedule()
    scheduleDiagnostics()
    claimFocus()
  }

  /** The clock runs while the timeline is on screen, also under an open menu that takes its input. */
  fun setTicking(value: Boolean) {
    if (ticking == value) return
    ticking = value
    schedule()
    invalidate()
  }

  fun preferTimeline(value: Boolean) {
    if (preferred == value) return
    preferred = value
    preferredPending = value
    claimFocus()
  }

  private fun claimFocus() {
    if (active && preferredPending && model != null && isAttachedToWindow && requestFocus()) preferredPending = false
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    NativeControlsLayer.containing(this)?.timeline = this
    schedule()
    scheduleDiagnostics()
    claimFocus()
  }

  override fun onDetachedFromWindow() {
    main.removeCallbacks(tick)
    android.view.Choreographer.getInstance().removeFrameCallback(frames)
    cancel()
    super.onDetachedFromWindow()
  }

  private fun schedule() {
    main.removeCallbacks(tick)
    if (ticking && isAttachedToWindow) main.post(tick)
  }

  fun submitPreview(payload: String) {
    val request = previewRequest
    val data = model ?: return
    decoder.execute {
      val frame = runCatching { ControlsPreview.Frame.decode(payload) }.getOrNull() ?: return@execute
      main.post {
        if (request == previewRequest && frame.request == request && frame.session == data.session &&
          frame.source == data.source && target.isFinite() && isAttachedToWindow) {
          preview.show(frame, (data.previewWidth * density).toInt())
        }
      }
    }
  }

  private fun showTarget(seconds: Double) {
    target = seconds
    previewRequest++
    main.removeCallbacks(previewLater)
    preview.clear()
    updateTargetLabel()
    schedulePreview()
  }

  private fun updateTargetLabel() {
    val formatted = label(target, model?.live == true)
    if (previewText == formatted) return
    previewText = formatted
    previewTextWidth = text.measureText(formatted)
  }

  private fun schedulePreview() {
    if (model?.live == false && !steeringKey && target.isFinite()) {
      main.removeCallbacks(previewLater)
      main.postDelayed(previewLater, 120)
    }
  }

  private fun label(seconds: Double, live: Boolean): String =
    if (live) wallClock.format(Date(((model?.wallOffset ?: 0.0) + seconds).toLong() * 1000)) else time(seconds.toLong())

  private fun refresh() {
    val data = model ?: return
    available = PlaybackControls.read(data.session, data.source, clock)
    val position = (if (data.live) start else shown()).toLong()
    val remaining = (if (data.live) end else (end - shown()).coerceAtLeast(0.0)).toLong()
    if (position != lastPositionSecond) {
      lastPositionSecond = position
      positionText = (if (data.live) data.livePrefix else "") + label(position.toDouble(), data.live)
      positionWidth = text.measureText(positionText)
    }
    if (remaining != lastDurationSecond) {
      lastDurationSecond = remaining
      durationText = if (data.live) "${label(end, true)} · ${data.liveLabel}" else if (end > 0) "-${time(remaining)}" else ""
      durationWidth = text.measureText(durationText)
    }
    val minute = if (!data.live && end > 0 && clock.speed > 0)
      (System.currentTimeMillis() + ((end - shown()).coerceAtLeast(0.0) / clock.speed * 1000).toLong()) / 60_000 else -1
    if (minute != finishMinute) {
      finishMinute = minute
      finishText = if (minute < 0) "" else data.endsAt.replace("{time}", wallClock.format(Date(minute * 60_000)))
      finishWidth = text.measureText(finishText)
    }
    prepareMarks()
    invalidate()
  }

  private fun shown(): Double = if (target.isFinite()) target else clock.position

  private fun endpoint(seconds: Double): Float {
    val fraction = if (length > 0) ((seconds - start) / length).coerceIn(0.0, 1.0) else 0.0
    return (width * if (layoutDirection == LAYOUT_DIRECTION_RTL) 1.0 - fraction else fraction).toFloat()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    prepareMarks()
  }

  override fun onRtlPropertiesChanged(layoutDirection: Int) {
    super.onRtlPropertiesChanged(layoutDirection)
    marksWidth = -1
    prepareMarks()
  }

  private fun trackHalf(data: ControlsModel): Float =
    (if (isFocused || target.isFinite()) data.focusThickness else data.barThickness) * density / 2

  private fun prepareMarks() {
    val data = model ?: return
    val half = trackHalf(data)
    if (marksWidth == width && marksStart == start && marksEnd == end && marksHalf == half) return
    marksWidth = width
    marksStart = start
    marksEnd = end
    marksHalf = half
    val center = data.trackHeight * density / 2
    chapterPath.rewind()
    for (mark in data.marks) {
      val x = endpoint(mark)
      chapterPath.addRect(x, center - half, x + density, center + half, Path.Direction.CW)
    }
    val lanes = LinkedHashMap<Int, Path>()
    for (segment in data.segments) {
      val left = endpoint(segment.start)
      val right = endpoint(segment.end)
      lanes.getOrPut(segment.color) { Path() }.addRect(minOf(left, right), center + half,
        maxOf(left, right), center + half + density, Path.Direction.CW)
    }
    segmentPaths = lanes.map { (color, path) -> color to path }.toTypedArray()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val data = model ?: return
    // An open menu takes the input, not the picture of where the film is.
    if (!active && !ticking || !available) return
    val center = data.trackHeight * density / 2
    val half = trackHalf(data)
    paint.color = data.track
    canvas.drawRoundRect(0f, center - half, width.toFloat(), center + half, half, half, paint)
    paint.color = data.strong
    val start = endpoint(clock.bufferStart)
    val end = endpoint(clock.bufferEnd)
    canvas.drawRect(minOf(start, end), center - half, maxOf(start, end), center + half, paint)
    paint.color = if (data.live || isFocused || target.isFinite()) data.accent else data.ink
    val origin = endpoint(this.start)
    val head = endpoint(shown())
    canvas.drawRect(minOf(origin, head), center - half, maxOf(origin, head), center + half, paint)
    for (lane in segmentPaths) {
      paint.color = lane.first
      canvas.drawPath(lane.second, paint)
    }
    paint.color = data.page
    canvas.drawPath(chapterPath, paint)
    if (data.live) {
      paint.color = data.liveColor
      canvas.drawCircle(endpoint(this.end), center, data.thumbRadius * density * 0.6f, paint)
    }
    if (isFocused || target.isFinite()) {
      paint.color = data.halo
      canvas.drawCircle(head, center, (data.thumbRadius + data.focusThickness) * density, paint)
    }
    paint.color = data.ink
    canvas.drawCircle(head, center, data.thumbRadius * density, paint)
    text.color = data.secondary
    val y = data.trackHeight * density + baseline
    val rtl = layoutDirection == LAYOUT_DIRECTION_RTL
    canvas.drawText(positionText, if (rtl) width - positionWidth else 0f, y, text)
    canvas.drawText(durationText, if (rtl) 0f else width - durationWidth, y, text)
    val gap = 4 * density
    if (finishWidth > 0 && positionWidth + durationWidth + finishWidth + 3 * gap <= width) {
      canvas.drawText(finishText, if (rtl) durationWidth + gap else width - durationWidth - finishWidth - gap, y, text)
    }
    if (target.isFinite()) {
      val halfLabel = previewTextWidth / 2 + 6 * density
      val bubbleX = head.coerceIn(minOf(halfLabel, width / 2f), maxOf(width - halfLabel, width / 2f))
      paint.color = data.popover
      val lower = center - (data.thumbRadius + 4) * density
      val upper = lower - data.labelHeight * density
      canvas.drawRoundRect(bubbleX - halfLabel, upper, bubbleX + halfLabel, lower, 4 * density, 4 * density, paint)
      text.color = data.ink
      canvas.drawText(previewText, bubbleX - previewTextWidth / 2, upper + baseline, text)
      preview.draw(canvas, head, upper, width.toFloat(), spriteSource, spriteTarget, paint)
    }
    if (diagnostics) recordDraw()
  }

  override fun onFocusChanged(focused: Boolean, direction: Int, previouslyFocusedRect: android.graphics.Rect?) {
    super.onFocusChanged(focused, direction, previouslyFocusedRect)
    if (!focused) {
      if (choice.leave(steerDirection != 0) == ScrubChoice.End.CANCEL) cancel() else if (target.isFinite()) commit()
    }
    val layer = NativeControlsLayer.containing(this)
    if (layer != null) layer.moved("player-scrub", focused)
    else onTimelineFocus(mapOf("focused" to focused))
    prepareMarks()
    invalidate()
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (!active) return super.dispatchKeyEvent(event)
    val direction = when (event.keyCode) {
      KeyEvent.KEYCODE_DPAD_LEFT -> -1
      KeyEvent.KEYCODE_DPAD_RIGHT -> 1
      else -> 0
    }
    if (direction != 0) {
      if (event.action == KeyEvent.ACTION_UP) {
        if (event.isCanceled) cancel() else releaseSteer()
        return true
      }
      if (event.action == KeyEvent.ACTION_DOWN && !event.isCanceled) {
        steeringKey = true
        val logicalDirection = if (layoutDirection == LAYOUT_DIRECTION_RTL) -direction else direction
        if (diagnostics) firstKey = event.eventTime
        if (event.repeatCount == 0) {
          steerDirection = 0
          removeCallbacks(steer)
          step(logicalDirection)
        } else {
          steerRepeat = SystemClock.uptimeMillis()
          if (steerDirection != logicalDirection || steerDown != event.downTime) {
            steerDirection = logicalDirection
            steerDown = event.downTime
            steerFrame = steerRepeat
            main.removeCallbacks(rest)
            postOnAnimation(steer)
          }
        }
      }
      return true
    }
    when (event.keyCode) {
      KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
        if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) {
          if (diagnostics) firstKey = event.eventTime
          if (target.isFinite()) {
            if (choice.select() == ScrubChoice.End.CANCEL) { cancel(); refresh() } else commit()
          } else {
            choice.grab()
            showTarget(clock.position)
            refresh()
          }
        }
        return true
      }
      KeyEvent.KEYCODE_BACK -> if (target.isFinite()) {
        if (event.action == KeyEvent.ACTION_UP) { if (choice.needsSelect) cancel() else commit(); refresh() }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }

  private fun advanceSteer() {
    val data = model ?: return
    val now = SystemClock.uptimeMillis()
    if (steerDirection == 0) return
    if (!isFocused || !active || now - steerRepeat > 250) {
      releaseSteer()
      return
    }
    val delta = if (steerDirection < 0) -data.back else data.forward
    val previous = shown()
    val next = scrubTravel(previous, start, end, delta, now - steerDown, now - steerFrame)
    if (next != previous) {
      target = next
      choice.run(next, start, data.live)
      if (next.toLong() != previous.toLong()) updateTargetLabel()
      invalidate()
    }
    steerFrame = now
    postOnAnimation(steer)
  }

  private fun releaseSteer() {
    steeringKey = false
    steerDirection = 0
    removeCallbacks(steer)
    schedulePreview()
    if (target.isFinite()) settle()
  }

  private fun settle() {
    main.removeCallbacks(rest)
    main.removeCallbacks(letGo)
    if (choice.release() == ScrubChoice.End.COMMIT) main.postDelayed(rest, 650)
    else if (choice.fleeting) main.postDelayed(letGo, ScrubChoice.WAIT_MS)
  }

  private fun step(direction: Int) {
    val data = model ?: return
    val delta = if (direction < 0) -data.back else data.forward
    if (length <= 0) return
    choice.step()
    showTarget((shown() + delta).coerceIn(start, end))
    main.removeCallbacks(rest)
    settle()
    refresh()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!active || !available || width == 0 || length <= 0) return super.onTouchEvent(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        dragging = true
        choice.step()
        parent?.requestDisallowInterceptTouchEvent(true)
      }
      MotionEvent.ACTION_CANCEL -> { cancel(); refresh(); return true }
      MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP -> if (!dragging) return false
      else -> return false
    }
    val ratio = (event.x / width).coerceIn(0f, 1f)
    showTarget(start + length * if (layoutDirection == LAYOUT_DIRECTION_RTL) 1f - ratio else ratio)
    if (event.actionMasked == MotionEvent.ACTION_UP) commit() else refresh()
    return true
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = "android.widget.SeekBar"
    info.rangeInfo = AccessibilityNodeInfo.RangeInfo.obtain(AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_FLOAT,
      start.toFloat(), end.toFloat(), shown().coerceIn(start, end).toFloat())
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
  }

  override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
    if (active && (action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD || action == AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)) {
      step(if (action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) 1 else -1)
      commit()
      return true
    }
    return super.performAccessibilityAction(action, arguments)
  }

  private fun commit() {
    val data = model ?: return
    val seconds = target
    val reason = choice.reason
    cancel()
    if (seconds.isFinite() && abs(seconds - clock.position) > 0.01) {
      val handled = !data.live && PlaybackControls.perform(data.session, data.source, "seek", seconds)
      onCommit(mapOf("session" to data.session, "source" to data.source, "seconds" to seconds, "handled" to handled, "reason" to reason))
    }
    refresh()
  }

  private fun cancel() {
    target = Double.NaN
    preview.clear()
    main.removeCallbacks(previewLater)
    if (soughtPreview) {
      soughtPreview = false
      val data = model
      if (data != null) onPreview(mapOf("request" to ++previewRequest, "session" to data.session, "source" to data.source))
    }
    choice.clear()
    main.removeCallbacks(letGo)
    dragging = false
    steeringKey = false
    steerDirection = 0
    removeCallbacks(steer)
    main.removeCallbacks(rest)
  }

  private fun recordDraw() {
    if (firstKey < 0) return
    Log.i("VelaControls", "Vela native controls key $firstKey drawn ${SystemClock.uptimeMillis()}")
    firstKey = -1
  }

  private val frames = object : android.view.Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!diagnostics || !isAttachedToWindow || !active) return
      val now = frameTimeNanos / 1_000_000
      if (frameStart == 0L) frameStart = now
      if (lastFrame != 0L) worstFrame = maxOf(worstFrame, now - lastFrame)
      lastFrame = now
      frameCount++
      if (now - frameStart >= 1000) {
        Log.i("VelaControls", "Vela native controls frames $frameCount worst ${worstFrame}ms")
        frameStart = now
        frameCount = 0
        worstFrame = 0
      }
      android.view.Choreographer.getInstance().postFrameCallback(this)
    }
  }

  private fun scheduleDiagnostics() {
    val choreographer = android.view.Choreographer.getInstance()
    choreographer.removeFrameCallback(frames)
    frameStart = 0L
    lastFrame = 0L
    frameCount = 0
    worstFrame = 0L
    if (diagnostics && isAttachedToWindow && active) choreographer.postFrameCallback(frames)
  }

  companion object {
    private val decoder = Executors.newSingleThreadExecutor()

    private fun time(total: Long): String {
      val seconds = total.coerceAtLeast(0)
      val minutes = seconds / 60
      val tail = (seconds % 60).toString().padStart(2, '0')
      return if (minutes < 60) "$minutes:$tail" else "${minutes / 60}:${(minutes % 60).toString().padStart(2, '0')}:$tail"
    }
  }
}
