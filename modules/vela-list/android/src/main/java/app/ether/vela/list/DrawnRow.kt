package app.ether.vela.list

import android.animation.AnimatorSet
import android.animation.ValueAnimator
import android.graphics.Canvas
import android.view.animation.PathInterpolator
import kotlin.math.ceil
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.util.LruCache
import android.view.MotionEvent
import android.text.Layout
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.TextUtils
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.core.graphics.PathParser
import com.bumptech.glide.Glide
import com.bumptech.glide.load.model.GlideUrl
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import org.json.JSONObject
import com.facebook.react.common.assets.ReactFontManager

internal data class ListPalette(
  val height: Float, val ink: Int, val secondary: Int, val accent: Int, val warning: Int, val focus: Int,
  val focusInk: Int?, val focusEdge: Int, val selected: Int, val background: Int,
  val separator: Int, val imageBackground: Int, val font: String, val titleSize: Float,
  val titleWeight: Int, val titleLines: Int, val detailSize: Float, val padding: Float, val gap: Float,
  val radius: Float, val inset: Float, val imageWidth: Float, val imageHeight: Float, val imageRadius: Float,
  val checkLeading: Boolean, val centred: Boolean, val nameMotion: JSONObject?, val logoStarData: JSONObject?,
) {
  constructor(raw: JSONObject) : this(
    raw.optDouble("height", 44.0).toFloat(), raw.optInt("ink"), raw.optInt("secondary"), raw.optInt("accent"), raw.optInt("warning", raw.optInt("ink")),
    raw.optInt("focus"), if (raw.has("focusInk")) raw.optInt("focusInk") else null, raw.optInt("focusEdge"),
    raw.optInt("selected"), raw.optInt("background"), raw.optInt("separator"), raw.optInt("imageBackground"),
    raw.optString("font"), raw.optDouble("titleSize", 14.0).toFloat(), raw.optString("titleWeight").toIntOrNull() ?: 400, raw.optInt("titleLines", 1),
    raw.optDouble("detailSize", 12.0).toFloat(), raw.optDouble("padding", 14.0).toFloat(),
    raw.optDouble("gap", 10.0).toFloat(), raw.optDouble("radius", 0.0).toFloat(),
    raw.optDouble("inset", 0.0).toFloat(), raw.optDouble("imageWidth", 0.0).toFloat(),
    raw.optDouble("imageHeight", 0.0).toFloat(), raw.optDouble("imageRadius", 0.0).toFloat(),
    raw.optString("check") == "leading", raw.optBoolean("centred"), raw.optJSONObject("nameMotion"), raw.optJSONObject("logoStar"),
  )

  val logoStar = logoStarData?.let(::ListLogoStar)
}

internal class ListLogoStar(raw: JSONObject) {
  private val size = raw.getDouble("size").toFloat()
  private val inset = raw.getDouble("inset").toFloat()
  private val edge = raw.getLong("edge").toInt()
  private val path = Path().apply {
    val points = raw.getJSONArray("points")
    moveTo(points.getDouble(0).toFloat(), points.getDouble(1).toFloat())
    for (i in 2 until points.length() step 2) lineTo(points.getDouble(i).toFloat(), points.getDouble(i + 1).toFloat())
    close()
  }
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    strokeJoin = Paint.Join.ROUND
    strokeWidth = raw.getDouble("stroke").toFloat()
  }

  fun draw(canvas: Canvas, tile: RectF, density: Float, accent: Int) {
    val saved = canvas.save()
    canvas.translate(tile.right - (inset + size) * density, tile.top + inset * density)
    canvas.scale(density, density)
    paint.color = edge
    paint.style = Paint.Style.STROKE
    canvas.drawPath(path, paint)
    paint.color = accent
    paint.style = Paint.Style.FILL
    canvas.drawPath(path, paint)
    canvas.restoreToCount(saved)
  }
}

internal class DrawnRow(private val owner: VelaListView) : View(owner.context) {
  private data class TextKey(val value: String, val width: Int, val size: Float, val font: String, val weight: Int, val maxLines: Int, val rtl: Boolean, val centred: Boolean)
  private companion object {
    val textCache = LruCache<TextKey, StaticLayout>(384)
    val iconCache = LruCache<RowIcon, List<Path>>(64)
    val actions = Accessory.entries
    val words = Regex("""\s+""")
  }
  enum class Accessory(val wireName: String, val accessibilityId: Int = View.generateViewId()) {
    MENU("menu"), ALBUM("album"), FAVORITE("favorite")
  }
  private data class Label(val layout: StaticLayout, val x: Float, val y: Float, val ink: Int, val contrast: Boolean)
  private var row: Row? = null
  private var lit = false
  private var chosen = false
  private val brush = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private var labels = emptyList<Label>()
  private val statusBox = RectF()
  private val statusSignPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = Typeface.DEFAULT_BOLD
    textAlign = Paint.Align.CENTER
  }
  private var statusSignRadius = 0f
  private var statusSignX = 0f
  private var statusSignY = 0f
  private var statusSignBaseline = 0f
  private var titleIndex = -1
  private var title = ""
  private var movingName: StaticLayout? = null
  private var nameShift = 0f
  private var nameAnimation: AnimatorSet? = null
  private val startName = Runnable(::animateName)
  private var iconPaths = emptyList<Path>()
  private var iconX = 0f
  private val imageBox = RectF()
  private val pictureBox = RectF()
  private val imageMask = Path()
  private var image: BitmapDrawable? = null
  private var target: CustomTarget<Drawable>? = null
  private val accessories = Array(Accessory.entries.size) { RectF() }
  internal var activateAccessory: ((Accessory) -> Unit)? = null
  private var touchAccessory: Accessory? = null
  private var imageKey: String? = null

  fun bind(value: Row, focused: Boolean) {
    stopName()
    row = value
    contentDescription = value.label.ifEmpty {
      listOf(value.leading, value.title, value.detail, value.extra, value.trailing).filter(String::isNotEmpty).joinToString(", ")
    }
    setTag(com.facebook.react.R.id.react_test_id, value.testId.ifEmpty { null })
    isEnabled = value.canSelect
    isClickable = value.canSelect
    isLongClickable = value.canSelect && owner.hasRowMenu
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    val extent = owner.rowHeight
    val params = layoutParams ?: ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, extent)
    if (params !== layoutParams || params.height != extent) {
      params.height = extent
      layoutParams = params
    }
    prepare()
    highlight(focused)
    if (isAttachedToWindow) loadImage()
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    val value = row ?: return
    if (value.testId.isNotEmpty()) info.viewIdResourceName = value.testId
    for (action in actions) {
      val label = accessoryLabel(value, action)
      if (label.isNotEmpty()) info.addAction(AccessibilityNodeInfo.AccessibilityAction(action.accessibilityId, label))
    }
    if (value.kind == "heading" && android.os.Build.VERSION.SDK_INT >= 28) info.isHeading = true
    if (value.kind == "choice") {
      info.className = android.widget.CheckedTextView::class.java.name
      info.isCheckable = true
      info.isChecked = chosen
    } else if (value.canSelect) info.className = android.widget.Button::class.java.name
  }

  private fun accessoryLabel(value: Row, action: Accessory): String = when (action) {
    Accessory.MENU -> value.accessory
    Accessory.ALBUM -> value.album
    Accessory.FAVORITE -> value.favoriteAction
  }

  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
    val accessory = actions.firstOrNull { it.accessibilityId == action }
    val value = row
    if (accessory != null && value != null && accessoryLabel(value, accessory).isNotEmpty()) {
      activateAccessory?.invoke(accessory)
      return true
    }
    return super.performAccessibilityAction(action, arguments)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      touchAccessory = actions.firstOrNull { accessories[it.ordinal].contains(event.x, event.y) }
    }
    val pressed = touchAccessory ?: return super.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP) {
      touchAccessory = null
      if (accessories[pressed.ordinal].contains(event.x, event.y)) activateAccessory?.invoke(pressed)
    }
    if (event.actionMasked == MotionEvent.ACTION_CANCEL) touchAccessory = null
    return true
  }

  fun highlight(focused: Boolean) {
    lit = focused
    val now = row?.let(owner::isChosen) ?: false
    if (now != chosen) {
      chosen = now
      isSelected = chosen
      prepare()
    }
    if (!focused) stopName()
    else restName()
    invalidate()
  }

  override fun onDetachedFromWindow() {
    stopName()
    super.onDetachedFromWindow()
  }

  private fun restName() {
    val motion = owner.palette.nameMotion ?: return
    if (!lit || owner.still || android.os.Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) return
    removeCallbacks(startName)
    if (movingName == null) postDelayed(startName, motion.optLong("rest"))
  }

  private fun stopName() {
    removeCallbacks(startName)
    nameAnimation?.removeAllListeners()
    nameAnimation?.cancel()
    nameAnimation = null
    movingName = null
  }

  private fun animateName() {
    val motion = owner.palette.nameMotion ?: return
    val slot = labels.getOrNull(titleIndex) ?: return
    if (!lit || owner.still || !isAttachedToWindow) return
    val measured = ceil(Layout.getDesiredWidth(title, slot.layout.paint)).toInt()
    val overflow = (measured - slot.layout.width).toFloat()
    if (overflow <= 0) return
    movingName = StaticLayout.Builder.obtain(title, 0, title.length, TextPaint(slot.layout.paint), measured + 1)
      .setIncludePad(false).setMaxLines(1).build()
    val first = if (owner.rtl) -overflow else 0f
    val last = if (owner.rtl) 0f else -overflow
    val travel = maxOf(motion.optLong("minimum"), (overflow / owner.px(motion.optDouble("speed").toFloat()) * 1000).toLong())
    fun shift(from: Float, to: Float) = ValueAnimator.ofFloat(from, to).apply {
      duration = travel
      interpolator = PathInterpolator(0.35f, 0f, 0.65f, 1f)
      addUpdateListener { nameShift = it.animatedValue as Float; invalidate() }
    }
    nameAnimation = AnimatorSet().apply {
      playSequentially(shift(first, last), shift(last, first).apply { startDelay = motion.optLong("pause") })
      addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) {
          movingName = null
          nameAnimation = null
          invalidate()
          if (lit) postDelayed(startName, motion.optLong("again", 3000))
        }
      })
      start()
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    stopName()
    prepare()
    restName()
    if (isAttachedToWindow) loadImage()
  }

  private fun start(x: Float, width: Float) = if (owner.rtl) this.width - x - width else x

  private fun prepare() {
    val value = row ?: return
    if (width == 0) return
    val p = owner.palette
    val padding = owner.px(p.padding)
    val gap = owner.px(p.gap)
    val rowHeight = owner.rowHeight.toFloat()
    var left = padding
    var right = width - padding
    val output = ArrayList<Label>(6)
    val titleSize = owner.px(p.titleSize * owner.fontScale)
    val detailSize = owner.px(p.detailSize * owner.fontScale)


    fun text(value: String, x: Float, w: Float, y: Float, size: Float, color: Int, weight: Int = 400, maxLines: Int = 1, contrast: Boolean = true) {
      if (value.isEmpty() || w < 1) return
      val key = TextKey(value, w.toInt(), size, p.font, weight, maxLines, owner.rtl, p.centred)
      val layout = textCache.get(key) ?: run {
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)
        paint.textSize = size
        paint.typeface = ReactFontManager.getInstance().getTypeface(p.font.ifEmpty { "sans-serif" }, weight, false, resources.assets)
        StaticLayout.Builder.obtain(value, 0, value.length, paint, key.width)
          .setAlignment(if (p.centred) Layout.Alignment.ALIGN_CENTER else Layout.Alignment.ALIGN_NORMAL)
          .setTextDirection(if (owner.rtl) TextDirectionHeuristics.RTL else TextDirectionHeuristics.LTR)
          .setIncludePad(false).setMaxLines(maxLines).setEllipsize(TextUtils.TruncateAt.END).build()
          .also { textCache.put(key, it) }
      }
      output.add(Label(layout, start(x, w), y - layout.height / 2f, color, contrast))
    }

    for (bounds in accessories) bounds.setEmpty()
    if (value.accessory.isNotEmpty()) {
      val w = owner.px(36f)
      right -= w
      val x = start(right, w)
      accessories[Accessory.MENU.ordinal].set(x, 0f, x + w, rowHeight)
      text("⋯", right + w * .25f, w * .75f, rowHeight / 2, titleSize, p.secondary, 600)
      right -= gap
    }
    val checkWidth = owner.px(maxOf(14f, p.titleSize))
    if (p.checkLeading && value.kind != "heading") {
      if (chosen || value.pending) text(if (value.pending) "◌" else "✓", left, checkWidth, rowHeight / 2, titleSize, p.accent)
      left += checkWidth + gap
    }
    val logoMarked = p.logoStar != null && value.kind == "channel"
    val tail = when {
      value.pending && !p.checkLeading -> "◌"
      chosen && !p.checkLeading && value.kind != "track" -> "✓"
      value.trailing.isNotEmpty() -> value.trailing
      value.marked && !logoMarked -> "★"
      else -> ""
    }
    if (value.marked && !logoMarked && value.trailing.isNotEmpty() && value.favoriteAction.isEmpty()) {
      val w = owner.px(14f)
      right -= w
      text(if (value.kind == "track") "♥" else "★", right, w, rowHeight / 2, detailSize, p.accent)
      right -= gap
    }
    if (tail.isNotEmpty() && !p.centred) {
      val w = owner.px(if (value.trailing.isNotEmpty()) 54f else maxOf(16f, p.titleSize))
      right -= w
      text(tail, right, w, rowHeight / 2, detailSize, if (value.trailing.isNotEmpty()) p.secondary else p.accent)
      right -= gap
    }
    if (value.favoriteAction.isNotEmpty()) {
      val w = owner.px(32f)
      right -= w
      val x = start(right, w)
      accessories[Accessory.FAVORITE.ordinal].set(x, 0f, x + w, rowHeight)
      text(if (value.marked) "♥" else "♡", right + w * .25f, w * .75f, rowHeight / 2, titleSize,
        if (value.marked) p.accent else p.secondary)
      right -= gap
    }
    if (value.album.isNotEmpty()) {
      val w = (right - left) * .34f
      right -= w
      val x = start(right, w)
      accessories[Accessory.ALBUM.ordinal].set(x, 0f, x + w, rowHeight)
      text(value.album, right, w, rowHeight / 2, detailSize, p.secondary)
      right -= gap
    }
    val icon = value.icon
    iconPaths = if (icon == null) emptyList() else iconCache.get(icon) ?: icon.paths
      .mapNotNull { runCatching { PathParser.createPathFromPathData(it) }.getOrNull() }
      .also { iconCache.put(icon, it) }
    if (iconPaths.isNotEmpty()) {
      val w = owner.px(22f)
      iconX = start(left, w) + owner.px(2f)
      left += w + gap
    }
    if (value.leading.isNotEmpty() && value.kind != "channel") {
      val w = owner.px(if (value.kind == "track") 28f else 24f)
      text(value.leading, left, w, rowHeight / 2, detailSize, p.secondary, 600)
      left += w + gap
    }
    imageBox.setEmpty()
    imageMask.rewind()
    if (p.imageWidth > 0 && (value.kind == "channel" || value.image.isNotEmpty())) {
      val w = owner.px(p.imageWidth)
      val h = minOf(rowHeight, owner.px(p.imageHeight))
      val x = start(left, w)
      imageBox.set(x, (rowHeight - h) / 2, x + w, (rowHeight + h) / 2)
      val radius = owner.px(p.imageRadius)
      imageMask.addRoundRect(imageBox, radius, radius, Path.Direction.CW)
      if (image == null) {
        val fallback = value.title.trim().split(words, limit = 3).take(2).mapNotNull { it.firstOrNull()?.uppercase() }.joinToString("")
        text(fallback, left + w * .27f, w * .7f, rowHeight / 2, detailSize, p.secondary, 600)
      }
      left += w + gap
    }
    statusBox.setEmpty()
    statusSignRadius = 0f
    value.status?.let { status ->
      val size = owner.px(status.pillSize) * owner.fontScale.coerceAtLeast(1f)
      val paddingX = owner.px(status.paddingX)
      val paint = TextPaint().apply {
        textSize = size
        typeface = ReactFontManager.getInstance().getTypeface(p.font.ifEmpty { "sans-serif" }, status.weight, false, resources.assets)
      }
      val room = right - left
      val w = minOf(room, room * .58f + gap, paddingX * 2 + paint.measureText(status.text))
      val x = right - w
      val middle = rowHeight / 2f
      val half = (paint.descent() - paint.ascent()) / 2f + owner.px(status.paddingY)
      val physical = start(x, w)
      statusBox.set(physical, middle - half, physical + w, middle + half)
      text(status.text, x + paddingX, w - paddingX * 2, middle, size, status.ink, status.weight, contrast = false)
      right = x - owner.px(6f)
      if (!imageBox.isEmpty) {
        val signSize = maxOf(owner.px(status.minSize), imageBox.height() * status.tileFraction)
        statusSignRadius = signSize / 2
        statusSignX = imageBox.left + owner.px(status.inset) + statusSignRadius
        statusSignY = imageBox.top + owner.px(status.inset) + statusSignRadius
        statusSignPaint.color = status.ink
        statusSignPaint.textSize = signSize * .75f
        statusSignBaseline = statusSignY - (statusSignPaint.ascent() + statusSignPaint.descent()) / 2
      }
    }
    val w = right - left
    val name = if (value.kind == "channel" && value.leading.isNotEmpty()) "${value.leading} · ${value.title}" else value.title
    val lines = 1 + (if (value.detail.isNotEmpty()) 1 else 0) + (if (value.extra.isNotEmpty()) 1 else 0)
    val step = maxOf(titleSize, detailSize) * 1.23f
    val y = rowHeight / 2 - (lines - 1) * step / 2
    title = name
    titleIndex = if (name.isNotEmpty() && w >= 1) output.size else -1
    text(name, left, w, y, titleSize, if (value.warning) p.warning else if (value.kind == "heading") p.secondary else p.ink, p.titleWeight, p.titleLines)
    text(value.detail, left, w, y + step, detailSize, p.secondary)
    text(value.extra, left, w, y + step * (lines - 1), detailSize, p.secondary)
    labels = output
    placeImage()
  }

  fun loadImage() {
    val uri = row?.image ?: return
    val width = imageBox.width().toInt()
    val height = imageBox.height().toInt()
    if (uri.isEmpty() || width <= 0 || height <= 0) {
      if (imageKey != null) clearImage()
      return
    }
    val key = "$uri|$width|$height"
    if (key == imageKey) return
    clearImage()
    imageKey = key
    val request = object : CustomTarget<Drawable>(width, height) {
      override fun onResourceReady(resource: Drawable, transition: Transition<in Drawable>?) {
        if (imageKey != key) return
        image = resource as? BitmapDrawable
        prepare()
        invalidate()
      }
      override fun onLoadCleared(placeholder: Drawable?) {}
    }
    target = request
    Glide.with(context.applicationContext).load(GlideUrl(uri)).fitCenter().into(request)
  }

  fun clearImage() {
    target?.let { Glide.with(context.applicationContext).clear(it) }
    target = null
    image = null
    imageKey = null
    prepare()
    invalidate()
  }

  private fun placeImage() {
    val bitmap = image?.bitmap ?: return
    val scale = minOf(imageBox.width() / bitmap.width, imageBox.height() / bitmap.height)
    val w = bitmap.width * scale / 2
    val h = bitmap.height * scale / 2
    pictureBox.set(imageBox.centerX() - w, imageBox.centerY() - h, imageBox.centerX() + w, imageBox.centerY() + h)
  }

  override fun onDraw(canvas: Canvas) {
    val value = row ?: return
    val p = owner.palette
    val inset = owner.px(p.inset)
    val radius = owner.px(p.radius)
    brush.color = when {
      lit || isPressed -> p.focus
      chosen && value.id == owner.selectedId -> p.selected
      else -> p.background
    }
    canvas.drawRoundRect(0f, inset, width.toFloat(), height - inset, radius, radius, brush)
    if (lit && p.focusEdge != 0) {
      brush.color = p.focusEdge
      brush.style = Paint.Style.STROKE
      brush.strokeWidth = owner.px(2f)
      canvas.drawRoundRect(brush.strokeWidth / 2, inset + brush.strokeWidth / 2, width - brush.strokeWidth / 2, height - inset - brush.strokeWidth / 2, radius, radius, brush)
      brush.style = Paint.Style.FILL
    }
    if (p.separator != 0) {
      brush.color = p.separator
      canvas.drawRect(0f, height - owner.px(1f), width.toFloat(), height.toFloat(), brush)
    }
    if (!imageBox.isEmpty) {
      brush.color = p.imageBackground
      val imageRadius = owner.px(p.imageRadius)
      canvas.drawRoundRect(imageBox, imageRadius, imageRadius, brush)
      brush.alpha = 255
      image?.bitmap?.let {
        canvas.save()
        canvas.clipPath(imageMask)
        canvas.drawBitmap(it, null, pictureBox, brush)
        canvas.restore()
      }
    }
    if (iconPaths.isNotEmpty()) {
      val size = owner.px(18f)
      canvas.save()
      canvas.translate(iconX, (height - size) / 2)
      canvas.scale(size / 24, size / 24)
      brush.color = if (value.warning) p.warning else if (lit) p.focusInk ?: p.ink else p.ink
      if (value.icon?.stroke == true) {
        brush.style = Paint.Style.STROKE
        brush.strokeWidth = 2f
        brush.strokeCap = Paint.Cap.ROUND
        brush.strokeJoin = Paint.Join.ROUND
      }
      for (index in iconPaths.indices) canvas.drawPath(iconPaths[index], brush)
      brush.style = Paint.Style.FILL
      canvas.restore()
    }
    if (!statusBox.isEmpty) {
      value.status?.let { status ->
        brush.color = status.fill
        val radius = owner.px(status.radius)
        canvas.drawRoundRect(statusBox, radius, radius, brush)
      }
    }
    for (index in labels.indices) {
      val text = labels[index]
      val motion = if (index == titleIndex && lit && !owner.still) movingName else null
      val layout = motion ?: text.layout
      layout.paint.color = if (lit && text.contrast) p.focusInk ?: text.ink else text.ink
      if (value.disabled) layout.paint.alpha = layout.paint.alpha * 135 / 255
      canvas.save()
      canvas.translate(text.x, text.y)
      if (motion != null) {
        canvas.clipRect(0, 0, text.layout.width, text.layout.height)
        canvas.translate(nameShift, 0f)
      }
      layout.draw(canvas)
      canvas.restore()
    }
    if (value.progress >= 0f) {
      val left = owner.px(p.padding + if (imageBox.isEmpty) 0f else p.imageWidth + p.gap)
      val w = (width - left - owner.px(p.padding)).coerceAtLeast(0f)
      val y = height - owner.px(p.inset + 5f)
      brush.color = p.separator
      canvas.drawRect(start(left, w), y, start(left, w) + w, y + owner.px(2f), brush)
      val elapsed = w * value.progress.coerceIn(0f, 1f)
      brush.color = p.accent
      canvas.drawRect(start(left, elapsed), y, start(left, elapsed) + elapsed, y + owner.px(2f), brush)
    }
    if (value.kind == "channel" && value.marked && !imageBox.isEmpty) {
      p.logoStar?.draw(canvas, imageBox, owner.px(1f), p.accent)
    }
    val status = value.status
    if (status != null && statusSignRadius > 0f) {
      brush.color = status.ink
      canvas.drawCircle(statusSignX, statusSignY, statusSignRadius, brush)
      brush.color = status.fill
      canvas.drawCircle(statusSignX, statusSignY, statusSignRadius - owner.px(1f), brush)
      canvas.drawText(status.sign, statusSignX, statusSignBaseline, statusSignPaint)
    }
  }
}
