package app.ether.vela.controls

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.text.TextUtils
import android.widget.TextView
import com.facebook.react.common.assets.ReactFontManager
import android.view.accessibility.AccessibilityNodeInfo
import app.ether.vela.player.PlaybackControls
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject
import java.util.concurrent.Executors

internal class NativeControlsButton(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), PlaybackControls.KeyOwner {
  private val onControlFocus by EventDispatcher<Map<String, Boolean>>()
  private val onControlPress by EventDispatcher<Map<String, Any>>()
  private val main = Handler(Looper.getMainLooper())
  private val clock = PlaybackControls.Clock()
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val density = resources.displayMetrics.density
  private var generation = -1
  private var request = 0
  private var model: ButtonModel? = null
  private var preferred = false
  private var preferredPending = false
  private var focusLog = false
  private var tooltipLayer: NativeControlsLayer? = null
  private var tooltipView: TextView? = null
  private val buttonLocation = IntArray(2)
  private val layerLocation = IntArray(2)
  private val tooltipDelay = Runnable { showTooltip() }
  private var selectDown = -1L
  var diagnostics = false

  /** A card stands outside the bars, where the player gives keys a meaning of their own (Left on the first one). */
  override val ownsKeys: Boolean get() = model?.card == null

  init {
    setWillNotDraw(false)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    clipChildren = false
  }

  fun submit(payload: String) {
    val submitted = ++request
    decoder.execute {
      val next = runCatching { ButtonModel.decode(payload) }.getOrNull() ?: return@execute
      main.post {
        if (submitted != request || next.generation <= generation) return@post
        generation = next.generation
        model = next
        isEnabled = !next.disabled
        isClickable = isEnabled
        isFocusable = isEnabled
        isSelected = next.selected
        contentDescription = next.label
        // A remote press names the control it begins on by this tag.
        setTag(com.facebook.react.R.id.react_test_id, next.id)
        alpha = if (next.disabled) 0.35f else 1f
        if (!next.tv && android.os.Build.VERSION.SDK_INT >= 26) tooltipText = next.label
        paintFocus()
        claimPreferred()
      }
    }
  }

  fun prefer(value: Boolean) {
    if (preferred == value) return
    preferred = value
    preferredPending = value
    claimPreferred()
  }

  private fun claimPreferred() {
    if (preferredPending && isAttachedToWindow && isEnabled && requestFocus()) preferredPending = false
  }

  fun focusControl() {
    if (isAttachedToWindow && isEnabled) requestFocus()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    claimPreferred()
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    paintFocus()
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    paintFocus()
  }

  override fun onFocusChanged(focused: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
    super.onFocusChanged(focused, direction, previouslyFocusedRect)
    paintFocus()
    hideTooltip()
    if (focused && model?.tv == true && model?.tooltip == true) main.postDelayed(tooltipDelay, 600)
    val layer = NativeControlsLayer.containing(this)
    val id = model?.id
    if (layer != null && id != null) layer.moved(id, focused)
    else onControlFocus(mapOf("focused" to focused))
    focusLog = focused
  }

  override fun onDetachedFromWindow() {
    hideTooltip()
    super.onDetachedFromWindow()
  }

  private fun showTooltip() {
    val data = model ?: return
    val layer = NativeControlsLayer.containing(this) ?: return
    if (!isFocused || !isShown || layer.width <= 0) return
    val tip = TextView(context).apply {
      text = data.label
      setTextColor(data.ink)
      textSize = data.tooltipSize
      typeface = if (data.tooltipFont.isEmpty()) Typeface.DEFAULT
        else ReactFontManager.getInstance().getTypeface(data.tooltipFont, Typeface.NORMAL, context.assets)
      setSingleLine()
      ellipsize = TextUtils.TruncateAt.END
      val pad = (8 * density).toInt()
      setPadding(pad, pad / 2, pad, pad / 2)
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
      background = GradientDrawable().apply {
        setColor(data.popover)
        cornerRadius = data.radius * density
      }
    }
    getLocationInWindow(buttonLocation)
    layer.getLocationInWindow(layerLocation)
    val maxWidth = minOf(layer.width, (280 * density).toInt())
    tip.measure(MeasureSpec.makeMeasureSpec(maxWidth, MeasureSpec.AT_MOST),
      MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
    val tipWidth = tip.measuredWidth
    val x = (buttonLocation[0] - layerLocation[0] + (width - tipWidth) / 2).coerceIn(0, layer.width - tipWidth)
    val above = buttonLocation[1] - layerLocation[1] - tip.measuredHeight - (6 * density).toInt()
    val y = if (above >= 0) above else buttonLocation[1] - layerLocation[1] + height
    tip.layout(x, y, x + tipWidth, y + tip.measuredHeight)
    layer.overlay.add(tip)
    tooltipView = tip
    tooltipLayer = layer
  }

  private fun hideTooltip() {
    main.removeCallbacks(tooltipDelay)
    tooltipView?.let { tooltipLayer?.overlay?.remove(it) }
    tooltipView = null
    tooltipLayer = null
  }

  private fun paintFocus() {
    val data = model ?: return
    if (data.card != null) { invalidate(); return }
    val filled = data.filled || data.tv && isFocused
    val faces = if (childCount == 1) getChildAt(0) as? ViewGroup ?: this else this
    faces.getChildAt(0)?.alpha = if (filled) 0f else 1f
    faces.getChildAt(1)?.alpha = if (filled) 1f else 0f
    val scale = if (data.tv && isFocused && !data.still) 1.1f else 1f
    scaleX = scale
    scaleY = scale
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val data = model ?: return
    if (data.card != null) { drawCard(canvas, data, data.card); return }
    val face = data.face * density
    val left = if (width > height) 0f else (width - face) / 2
    val right = width - left
    val top = (height - face) / 2
    val bottom = height - top
    val radius = minOf(data.radius * density, face / 2)
    paint.style = Paint.Style.FILL
    if (data.filled || data.tv && isFocused) {
      paint.color = data.ink
      canvas.drawRoundRect(left, top, right, bottom, radius, radius, paint)
    } else if (data.selected || isHovered || isPressed) {
      paint.color = data.hover
      canvas.drawRoundRect(left, top, right, bottom, radius, radius, paint)
    }
    if (isFocused) {
      val inset = data.outlineOffset * density
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = data.outlineWidth * density
      paint.color = data.accent
      canvas.drawRoundRect(left - inset, top - inset, right + inset, bottom + inset, radius, radius, paint)
    }
    logFocus()
  }

  /** The whole box, with its contents as they are and the outline inside the edge. */
  private fun drawCard(canvas: Canvas, data: ButtonModel, card: ButtonModel.Card) {
    val radius = minOf(data.radius * density, height / 2f)
    paint.style = Paint.Style.FILL
    paint.color = if (isFocused) card.focus else card.fill
    canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, paint)
    if (isFocused) {
      val line = data.outlineWidth * density
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = line
      paint.color = data.accent
      canvas.drawRoundRect(line / 2, line / 2, width - line / 2, height - line / 2, radius - line / 2, radius - line / 2, paint)
    }
    logFocus()
  }

  private fun logFocus() {
    if (diagnostics && focusLog) {
      focusLog = false
      PlaybackControls.takeKeyTime()?.let {
        Log.i("VelaControls", "Vela native controls key $it drawn ${SystemClock.uptimeMillis()}")
      }
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (isEnabled && event.keyCode in selectKeys) {
      if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
        selectDown = event.downTime
        isPressed = true
      } else if (event.action == KeyEvent.ACTION_UP) {
        val beganHere = selectDown == event.downTime
        selectDown = -1L
        isPressed = false
        if (beganHere && !event.isCanceled) performClick()
      }
      return true
    }
    return super.dispatchKeyEvent(event)
  }

  override fun performClick(): Boolean {
    super.performClick()
    hideTooltip()
    if (!isEnabled) return false
    val data = model ?: return false
    val controls = data.toggle
    if (controls != null && PlaybackControls.read(controls.session, controls.source, clock)) {
      val pause = clock.running
      if (PlaybackControls.perform(controls.session, controls.source, if (pause) "pause" else "play")) {
        onControlPress(mapOf("id" to data.id, "paused" to pause))
        return true
      }
    }
    onControlPress(mapOf("id" to data.id))
    return true
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = "android.widget.Button"
  }

  private data class ButtonModel(
    val generation: Int, val id: String, val label: String, val toggle: Toggle?, val ink: Int, val accent: Int, val hover: Int, val popover: Int,
    val tooltip: Boolean, val tooltipFont: String, val tooltipSize: Float,
    val radius: Float, val face: Float, val outlineWidth: Float, val outlineOffset: Float,
    val filled: Boolean, val selected: Boolean, val disabled: Boolean, val tv: Boolean, val still: Boolean, val card: Card?,
  ) {
    data class Toggle(val session: String, val source: Int)
    data class Card(val fill: Int, val focus: Int)

    companion object {
      fun decode(payload: String): ButtonModel {
        val envelope = JSONObject(payload)
        val body = JSONObject(envelope.getString("body"))
        val toggle = body.optJSONObject("toggle")?.let { Toggle(it.getString("session"), it.getInt("source")) }
        return ButtonModel(envelope.getInt("generation"), body.getString("id"), body.getString("label"), toggle, body.getLong("ink").toInt(),
          body.getLong("accent").toInt(), body.getLong("hover").toInt(), body.getLong("popover").toInt(),
          body.getBoolean("tooltip"), body.optString("tooltipFont"), body.getDouble("tooltipSize").toFloat(),
          body.getDouble("radius").toFloat(),
          body.getDouble("face").toFloat(), body.getDouble("outlineWidth").toFloat(),
          body.getDouble("outlineOffset").toFloat(), body.getBoolean("filled"), body.getBoolean("selected"),
          body.getBoolean("disabled"), body.getBoolean("tv"), body.getBoolean("still"),
          body.optJSONObject("card")?.let { Card(it.getLong("fill").toInt(), it.getLong("focus").toInt()) })
      }
    }
  }

  companion object {
    private val decoder = Executors.newSingleThreadExecutor()
    private val selectKeys = setOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER)
  }
}
