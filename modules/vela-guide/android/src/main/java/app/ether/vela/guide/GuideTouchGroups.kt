package app.ether.vela.guide

import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import androidx.core.view.ViewCompat
import com.facebook.react.common.assets.ReactFontManager
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

internal data class GuideTouchChoice(val id: String, val label: String)

internal fun decodeTouchChoices(items: JSONArray): List<GuideTouchChoice> =
  List(items.length()) {
    val item = items.getJSONObject(it)
    GuideTouchChoice(item.getString("id"), item.getString("label"))
  }

internal data class GuideTouchGroups(
  val serial: Int,
  val selected: String,
  val title: String,
  val close: String,
  val choices: List<GuideTouchChoice>,
)

internal fun decodeTouchGroups(json: String): GuideTouchGroups {
  val raw = JSONObject(json)
  return GuideTouchGroups(raw.getInt("serial"), raw.getString("selected"), raw.getString("title"),
    raw.getString("close"), decodeTouchChoices(raw.getJSONArray("choices")))
}

internal class GuideTouchGroupPanel(
  context: Context,
  private val open: GuideTouchGroups,
  private val data: GuideTouchData,
  private val rtl: Boolean,
  private val screenWidth: Int,
  private val pick: (String) -> Unit,
) : Dialog(context) {
  private val density = context.resources.displayMetrics.density
  private val colours = data.grid.style.colours
  private val direction = if (rtl) -1 else 1
  private val font: Typeface = ReactFontManager.getInstance().getTypeface(
    data.grid.style.mediumFont.ifEmpty { "sans-serif" }, 620, false, context.assets)
  private val panel = PullPanel(context)

  override fun onCreate(state: android.os.Bundle?) {
    super.onCreate(state)
    window?.requestFeature(android.view.Window.FEATURE_NO_TITLE)
    panel.orientation = LinearLayout.VERTICAL
    panel.layoutDirection = if (rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
    panel.setBackgroundColor(data.popover)
    panel.setPadding(0, 0, 0, dp(data.bottom))
    val title = LinearLayout(context).apply {
      gravity = Gravity.CENTER_VERTICAL
      setPaddingRelative(dp(14f), dp(4f), dp(4f), dp(4f))
    }
    title.addView(text(open.title, 16f).apply {
      ViewCompat.setAccessibilityHeading(this, true)
    }, LinearLayout.LayoutParams(0, -2, 1f))
    title.addView(Button(context).apply {
      text = "×"
      textSize = 22f
      contentDescription = open.close
      setTextColor(colours.ink)
      setBackgroundColor(Color.TRANSPARENT)
      setOnClickListener { dismiss() }
    }, LinearLayout.LayoutParams(dp(48f), dp(48f)))
    panel.addView(title)
    val menu = ListView(context).apply {
      divider = ColorDrawable(colours.edge)
      dividerHeight = dp(1f)
      adapter = Choices()
      setOnItemClickListener { _, _, position, _ ->
        dismiss()
        pick(open.choices[position].id)
      }
      val selected = open.choices.indexOfFirst { it.id == open.selected }
      if (selected >= 0) setSelection(selected)
    }
    panel.addView(menu, LinearLayout.LayoutParams(-1, 0, 1f))
    setContentView(panel)
    setCanceledOnTouchOutside(true)
    window?.apply {
      setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
      addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
      setDimAmount(0.5f)
      setGravity((if (rtl) Gravity.RIGHT else Gravity.LEFT) or Gravity.TOP)
      setLayout(minOf(dp(420f), maxOf(dp(160f), screenWidth - dp(56f))), -1)
      if (data.reduceMotion) setWindowAnimations(0)
    }
  }

  private fun dp(dp: Float) = (dp * density).roundToInt()

  private fun text(label: String, size: Float) = TextView(context).apply {
    text = label
    textSize = size
    typeface = font
    setTextColor(colours.ink)
  }

  private inner class Choices : BaseAdapter() {
    override fun getCount() = open.choices.size
    override fun getItem(position: Int) = open.choices[position]
    override fun getItemId(position: Int) = position.toLong()
    override fun getView(position: Int, convertView: View?, parent: ViewGroup?): View {
      val choice = getItem(position)
      val selected = choice.id == open.selected
      return ((convertView as? TextView) ?: text("", 14f).apply {
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(48f)
        maxLines = 3
        setPaddingRelative(dp(14f), dp(6f), dp(14f), dp(6f))
      }).apply {
        text = choice.label
        isSelected = selected
        setTextColor(if (selected) colours.accent else colours.ink)
      }
    }
  }

  private inner class PullPanel(context: Context) : LinearLayout(context) {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
    private var initialX = 0f
    private var initialY = 0f
    private var horizontal = false
    private var vertical = false

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          initialX = event.rawX
          initialY = event.rawY
          horizontal = false
          vertical = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = -direction * (event.rawX - initialX)
          val dy = event.rawY - initialY
          if (!vertical) when (guideTouchAxis(dx, dy, slop, true, false)) {
            GuideTouchAxis.Groups -> { horizontal = true; return true }
            GuideTouchAxis.Vertical -> vertical = true
            else -> Unit
          }
        }
      }
      return super.onInterceptTouchEvent(event)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (!horizontal) return super.onTouchEvent(event)
      val distance = (-direction * (event.rawX - initialX)).coerceIn(0f, width.toFloat())
      when (event.actionMasked) {
        MotionEvent.ACTION_MOVE -> if (!data.reduceMotion) translationX = -direction * distance
        MotionEvent.ACTION_UP -> {
          if (distance >= width * 0.35f) dismiss() else restorePosition()
          horizontal = false
        }
        MotionEvent.ACTION_CANCEL -> { restorePosition(); horizontal = false }
      }
      return true
    }

    private fun restorePosition() {
      if (data.reduceMotion) translationX = 0f else animate().translationX(0f).setDuration(160).start()
    }
  }
}
