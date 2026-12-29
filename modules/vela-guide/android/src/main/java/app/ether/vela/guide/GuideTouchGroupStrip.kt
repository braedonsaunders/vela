package app.ether.vela.guide

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.ViewGroup
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject
import kotlin.math.roundToInt

/** Sources are focusable native tabs and the strip scrolls independently of the JS thread. */
class GuideTouchGroupStrip(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onPick by EventDispatcher<Map<String, String>>()
  private val decoder = GuideDecoder(::decode, ::applyData)
  private var json: String? = null
  private var data = StripData()
  private var selected = ""
  private val tabs = Tabs()
  private val strip = RecyclerView(context).apply {
    layoutManager = LinearLayoutManager(context, RecyclerView.HORIZONTAL, false)
    adapter = tabs
    itemAnimator = null
    overScrollMode = OVER_SCROLL_NEVER
    clipToPadding = false
  }

  init {
    addView(strip, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun setTabs(raw: String) {
    json = raw
    if (isAttachedToWindow) decoder.submit(raw)
  }

  fun setSelected(id: String) {
    if (id == selected) return
    val old = data.index[selected]
    selected = id
    old?.let(tabs::notifyItemChanged)
    data.index[selected]?.let(tabs::notifyItemChanged)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    json?.let(decoder::submit)
  }

  override fun onDetachedFromWindow() {
    decoder.cancel()
    super.onDetachedFromWindow()
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    strip.layout(0, 0, right - left, bottom - top)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    strip.measure(MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY))
  }

  private fun applyData(next: StripData) {
    val initial = data.choices.isEmpty()
    val gutterChanged = next.side != data.side
    data = next
    strip.contentDescription = next.label
    strip.setPaddingRelative(dp(next.side), 0, dp(next.side), 0)
    tabs.notifyDataSetChanged()
    if (initial || gutterChanged) {
      strip.stopScroll()
      (strip.layoutManager as LinearLayoutManager).scrollToPositionWithOffset(next.index[selected] ?: 0, 0)
    }
  }

  private fun dp(value: Float) = (value * resources.displayMetrics.density).roundToInt()

  private class Holder(val tab: Tab) : RecyclerView.ViewHolder(tab)

  private inner class Tabs : RecyclerView.Adapter<Holder>() {
    override fun getItemCount(): Int = data.choices.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
      val tab = Tab(context).apply {
        layoutParams = RecyclerView.LayoutParams(-2, -1)
        gravity = Gravity.CENTER_VERTICAL
        isFocusable = true
        isClickable = true
        minWidth = dp(44f)
        maxWidth = dp(420f)
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
      }
      val holder = Holder(tab)
      tab.setOnClickListener {
        val choice = data.choices.getOrNull(holder.bindingAdapterPosition) ?: return@setOnClickListener
        setSelected(choice.id)
        onPick(mapOf("id" to choice.id))
      }
      return holder
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
      val item = data.choices[position]
      val tab = holder.tab
      val active = item.id == selected
      tab.text = item.label
      tab.isSelected = active
      tab.setTextColor(if (active) data.ink else data.quiet)
      tab.typeface = ReactFontManager.getInstance().getTypeface(
        (if (active) data.bold else data.font).ifEmpty { "sans-serif" }, if (active) 650 else 550, false, context.assets)
      tab.textSize = 14f
      tab.setPaddingRelative(dp(2f), 0, dp(2f), 0)
      val params = tab.layoutParams as RecyclerView.LayoutParams
      params.marginEnd = if (position == data.choices.lastIndex) 0 else dp(data.gap)
      tab.layoutParams = params
      tab.background = RippleDrawable(ColorStateList.valueOf(data.accent and 0x00ffffff or 0x22000000),
        null, ColorDrawable(-1))
    }
  }

  private inner class Tab(context: Context) : TextView(context) {
    private val line = Paint()

    init {
      ViewCompat.setAccessibilityDelegate(this, object : androidx.core.view.AccessibilityDelegateCompat() {
        override fun onInitializeAccessibilityNodeInfo(host: android.view.View, info: AccessibilityNodeInfoCompat) {
          super.onInitializeAccessibilityNodeInfo(host, info)
          info.roleDescription = data.role
          info.isSelected = isSelected
        }
      })
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      if (isSelected || isFocused) {
        line.color = data.accent
        canvas.drawRect(0f, height - dp(2f).toFloat(), width.toFloat(), height.toFloat(), line)
      }
    }

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: android.graphics.Rect?) {
      super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
      invalidate()
    }
  }

  private data class StripData(
    val choices: List<GuideTouchChoice> = emptyList(),
    val index: Map<String, Int> = emptyMap(),
    val label: String = "",
    val role: String = "",
    val ink: Int = -1,
    val quiet: Int = -1,
    val accent: Int = -1,
    val font: String = "",
    val bold: String = "",
    val side: Float = 0f,
    val gap: Float = 0f,
  )

  private fun decode(json: String): StripData {
    val raw = JSONObject(json)
    val choices = decodeTouchChoices(raw.getJSONArray("choices"))
    return StripData(choices, choices.withIndex().associate { it.value.id to it.index },
      raw.getString("label"), raw.getString("role"), raw.optLong("ink").toInt(),
      raw.optLong("quiet").toInt(), raw.optLong("accent").toInt(), raw.getString("font"),
      raw.getString("bold"), raw.getDouble("side").toFloat(), raw.getDouble("gap").toFloat())
  }
}
