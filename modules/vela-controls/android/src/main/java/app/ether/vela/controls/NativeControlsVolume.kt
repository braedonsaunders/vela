package app.ether.vela.controls

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

internal class NativeControlsVolume(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onVolume by EventDispatcher<Map<String, Any>>()
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val density = resources.displayMetrics.density
  var track = 0f
  var knob = 0f
  var trackColor = 0
  var ink = 0
  private var level = 0f
  private var dragged = Float.NaN
  private var lastSent = 0L
  private val value get() = if (dragged.isFinite()) dragged else level

  init {
    setWillNotDraw(false)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
  }

  fun applyLevel(next: Float) {
    level = next.coerceIn(0f, 1f)
    if (!dragged.isFinite()) invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val half = track * density / 2
    val center = height / 2f
    val rtl = layoutDirection == LAYOUT_DIRECTION_RTL
    val x = width * if (rtl) 1f - value else value
    paint.color = trackColor
    canvas.drawRoundRect(0f, center - half, width.toFloat(), center + half, half, half, paint)
    paint.color = ink
    canvas.drawRect(if (rtl) x else 0f, center - half, if (rtl) width.toFloat() else x, center + half, paint)
    canvas.drawCircle(x, center, knob * density / 2, paint)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (width <= 0) return false
    val amount = (event.x / width).coerceIn(0f, 1f)
    val next = if (layoutDirection == LAYOUT_DIRECTION_RTL) 1f - amount else amount
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        dragged = next
        lastSent = event.eventTime
        emit(next, "begin")
      }
      MotionEvent.ACTION_MOVE -> {
        if (!dragged.isFinite()) return false
        dragged = next
        if (event.eventTime - lastSent >= 100) {
          lastSent = event.eventTime
          emit(next, "move")
        }
      }
      MotionEvent.ACTION_UP -> {
        if (!dragged.isFinite()) return false
        level = next
        dragged = Float.NaN
        emit(next, "end")
      }
      MotionEvent.ACTION_CANCEL -> {
        dragged = Float.NaN
        emit(level, "cancel")
      }
      else -> return false
    }
    invalidate()
    return true
  }

  private fun emit(value: Float, phase: String) { onVolume(mapOf("value" to value.toDouble(), "phase" to phase)) }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = "android.widget.SeekBar"
    info.rangeInfo = AccessibilityNodeInfo.RangeInfo.obtain(AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_FLOAT, 0f, 1f, value)
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
  }

  override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
    val delta = when (action) {
      AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> 0.1f
      AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> -0.1f
      else -> return super.performAccessibilityAction(action, arguments)
    }
    applyLevel(value + delta)
    emit(level, "end")
    return true
  }
}
