package app.ether.vela.controls

import android.content.Context
import android.graphics.Canvas
import android.os.SystemClock
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import app.ether.vela.player.PlaybackControls
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher

internal class NativeControlsLayer(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), PlaybackControls.KeyObserver {
  private val onControlMove by EventDispatcher<Map<String, String>>()
  private val main = Handler(Looper.getMainLooper())
  private var currentFocus: String? = null
  private var reportedFocus: String? = null
  private var reportedAt = -100L
  private val flushFocus = Runnable {
    val previous = reportedFocus
    val current = currentFocus
    if (previous != current) {
      val event = HashMap<String, String>(2)
      if (previous != null) event["previous"] = previous
      if (current != null) event["id"] = current
      reportedFocus = current
      reportedAt = SystemClock.uptimeMillis()
      onControlMove(event)
    }
  }

  fun moved(id: String, focused: Boolean) {
    if (focused) currentFocus = id
    else if (currentFocus == id) currentFocus = null
    else return
    main.removeCallbacks(flushFocus)
    main.postAtTime(flushFocus, maxOf(reportedAt + 100, SystemClock.uptimeMillis()))
  }

  /** The timeline this layer shows, while it has one. */
  internal var timeline: View? = null

  /** The button the timeline was reached from. */
  private var left: java.lang.ref.WeakReference<View>? = null

  /** Android compares controls by their middles, and a timeline as wide as the screen has its middle far from
   * the button below it: the row above won, and the timeline was passed over. What lies between is met first.
   * The same middle puts Down from the timeline on whatever sits half way along: it goes back to the button
   * the timeline was reached from, and to Pause when it was reached another way. */
  override fun focusSearch(focused: View?, direction: Int): View? {
    val next = super.focusSearch(focused, direction)
    val bar = timeline ?: return next
    if (focused == null || direction != FOCUS_UP && direction != FOCUS_DOWN) return next
    if (focused === bar) {
      if (direction != FOCUS_DOWN || bar.nextFocusDownId != NO_ID) return next
      return listOf(left?.get(), tagged(this, "player-toggle"))
        .firstOrNull { it != null && it.isAttachedToWindow && it.isShown && it.isFocusable && middle(it) > middle(bar) } ?: next
    }
    if (next == null || !bar.isFocusable || !bar.isShown) return next
    val from = middle(focused); val at = middle(bar); val to = middle(next)
    val meets = next === bar || if (direction == FOCUS_UP) at in (to + 1) until from else at in (from + 1) until to
    if (!meets) return next
    if (direction == FOCUS_UP) left = java.lang.ref.WeakReference(focused)
    return bar
  }

  private fun middle(view: View): Int = IntArray(2).also(view::getLocationInWindow)[1] + view.height / 2

  private fun tagged(view: View, id: String): View? {
    if (view.getTag(com.facebook.react.R.id.react_test_id) == id) return view
    if (view is android.view.ViewGroup) for (i in 0 until view.childCount) tagged(view.getChildAt(i), id)?.let { return it }
    return null
  }

  private var shown = false
  private var armed = false
  private var keyTime = -1L
  var still = false
  var diagnostics = false

  init {
    clipChildren = false
    clipToPadding = false
  }

  fun show(value: Boolean) {
    shown = value
    paintVisibility(value, instant = value)
  }

  fun arm(value: Boolean) { armed = value }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    PlaybackControls.addKeyObserver(this)
    paintVisibility(shown, instant = true)
  }

  override fun onDetachedFromWindow() {
    PlaybackControls.removeKeyObserver(this)
    animate().cancel()
    main.removeCallbacks(flushFocus)
    currentFocus = null
    reportedFocus = null
    super.onDetachedFromWindow()
  }

  override fun key(root: View, event: KeyEvent) {
    if (!armed || rootView !== root || !hasWindowFocus() || event.action != KeyEvent.ACTION_DOWN ||
      event.keyCode == KeyEvent.KEYCODE_BACK || event.keyCode == KeyEvent.KEYCODE_MENU) return
    if (diagnostics && visibility != VISIBLE) keyTime = event.eventTime
    paintVisibility(true, instant = true)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean = false

  private fun paintVisibility(value: Boolean, instant: Boolean) {
    if (value && visibility == VISIBLE && alpha == 1f) return
    animate().cancel()
    if (value) {
      visibility = VISIBLE
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_AUTO
      descendantFocusability = FOCUS_AFTER_DESCENDANTS
    } else {
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    }
    if (instant || still) {
      alpha = if (value) 1f else 0f
      visibility = if (value) VISIBLE else INVISIBLE
    } else {
      animate().alpha(0f).setDuration(420).withEndAction { if (!shown) visibility = INVISIBLE }.start()
    }
  }

  companion object {
    fun containing(view: View): NativeControlsLayer? {
      var node = view.parent
      while (node is View) {
        if (node is NativeControlsLayer) return node
        node = node.parent
      }
      return null
    }
  }

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    if (keyTime >= 0) {
      Log.i("VelaControls", "Vela native controls key $keyTime drawn ${SystemClock.uptimeMillis()}")
      keyTime = -1
    }
  }
}
