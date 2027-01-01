package app.ether.vela.guide

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.LruCache
import com.facebook.react.common.assets.ReactFontManager

/** Prepared labels and visible rows for the list and the controls around the shared canvas. */
internal class GuideTouchChrome(private val context: Context) {
  private val labels = LruCache<LabelKey, Label>(512)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val image = RectF()
  val top = RectF()
  private val listRows = ArrayList<ListRow>()
  private var visible = 0
  private var density = 1f
  private var width = 0f
  private var height = 0f
  private var ruler = 0f
  private var rowHeight = 0f
  private var logoHalfHeight = 24f
  private var titleY = 0.40f
  private var headerY = 0.17f
  private var rtl = false
  private var guideStyle: GuideStyle? = null
  private var scale = 0f
  private var colours = GuideColours()
  private var popover = 0
  private var radius = 0f
  private var topLabel: Label? = null
  private var count: Label? = null
  private var identity: GuideChannelIdentity? = null

  fun prepare(data: GuideTouchData, g: GuideTouchGeometry, channels: List<GuideChannel>,
    facts: Map<String, GuideTouchFacts>, logos: GuideLogos, y: Double, density: Float, selected: String) {
    val current = data.grid.style
    if (guideStyle != current || scale != data.fontScale) {
      labels.evictAll()
      guideStyle = current
      scale = data.fontScale
    }
    colours = current.colours
    identity = current.identity
    popover = data.popover
    radius = if (data.phone) 22f else data.controlRadius
    this.density = density
    width = g.width
    height = g.height
    ruler = g.header
    rtl = g.rtl
    rowHeight = g.row
    logoHalfHeight = identity?.logoHeight?.div(2f) ?: if (data.compactRows) 14f else 24f
    titleY = if (data.compactRows) 0.77f else 0.40f
    headerY = if (data.compactRows && identity != null) 0.26f else 0.17f
    count = label(data.count, 12f, colours.secondary, width - 24f)
    topLabel = label(if (data.phone) "↑" else data.top, if (data.phone) 20f else 14f, colours.ink, width - 40f)
    val topWidth = if (data.phone) 44f else maxOf(44f, (topLabel?.width ?: 0f) + 24f)
    val end = if (rtl) data.left + 8 else width - data.right - 8
    val bottom = g.height - data.bottom - 8
    top.set(if (rtl) end else end - topWidth, bottom - 44, if (rtl) end + topWidth else end, bottom)
    if (data.topInToolbar || y <= 2 && (data.compactHeader || data.list || data.grid.now < 0)) top.setEmpty()
    visible = 0
    if (data.list) {
      val first = g.rowAt(y).coerceIn(0, channels.size)
      val last = (g.rowAt(y + g.body) + 1).coerceIn(first, channels.size)
      for (index in first until last) {
        val channel = channels[index]
        val info = facts[channel.id]
        if (visible == listRows.size) listRows.add(ListRow())
        val item = listRows[visible++]
        item.y = (g.rowTop(index) - y).toFloat() + ruler
        item.selected = selected == channel.id
        val layout = identity
        val textWidth = width - (layout?.let { it.inset * 2f + it.logoWidth + it.gap } ?: 122f)
        item.number = if (layout == null) label(channel.number, 12f, colours.secondary, minOf(60f, textWidth / 3)) else null
        val name = if (layout != null && channel.number.isNotEmpty()) "${
          channel.number} · ${channel.name}" else channel.name
        val nameWidth = textWidth - (if (layout == null) item.number?.width ?: 0f else 0f) - 6f
        item.name = label(name, if (data.compactRows && layout != null) 11f else 12f, colours.secondary, nameWidth, true, if (layout != null && data.compactRows) 2 else 1)
        val status = current.channelFailures[channel.failing]
        item.status = status
        item.failure = status?.let { label(it.text, it.pillSize, it.ink, textWidth * .56f, weight = it.pillWeight) }
        val badgeWidth = if (status != null) item.failure?.let { it.width + status.pillPaddingX * 2 + 6f } ?: 0f else 0f
        item.title = label(info?.now.orEmpty(), if (data.compactRows && layout != null) 13f else 16f, colours.ink, textWidth - badgeWidth, info?.airing == true)
        item.remaining = label(if (data.compactRows) "" else info?.remaining.orEmpty(), 12f, colours.secondary, textWidth / 2)
        item.next = label(if (data.compactRows) "" else info?.next.orEmpty(), 12f, colours.secondary, textWidth)
        item.progress = (info?.progress ?: 0f).coerceIn(0f, 100f) / 100f
        item.bitmap = logos.bitmap(channel)
        item.monogram = label(channel.monogram, 12f, colours.secondary, 40f, true)
        item.favourite = info?.favourite ?: channel.favourite
      }
    }
    for (i in visible until listRows.size) listRows[i].bitmap = null
  }

  fun drawList(canvas: Canvas) {
    canvas.drawColor(colours.background)
    val save = canvas.save()
    canvas.scale(density, density)
    canvas.clipRect(0f, ruler, width, height)
    var i = 0
    while (i < visible) {
      val item = listRows[i++]
      val y = item.y
      if (item.selected) block(canvas, 0f, y, width, y + rowHeight, 0f, colours.railOn)
      val centreY = y + rowHeight / 2
      val layout = identity
      val logoX = layout?.inset ?: 16f
      val logoWidth = layout?.logoWidth ?: 76f
      val textX = if (layout == null) 106f else logoX + logoWidth + layout.gap
      val logoCentre = logoX + logoWidth / 2f
      block(canvas, logoX, centreY - logoHalfHeight, logoX + logoWidth, centreY + logoHalfHeight, 7f, colours.logo)
      val bitmap = item.bitmap
      if (bitmap != null) {
        val fit = minOf((logoWidth - 12f) / bitmap.width, (logoHalfHeight * 1.5f) / bitmap.height)
        val halfW = bitmap.width * fit / 2
        val halfH = bitmap.height * fit / 2
        val centre = if (rtl) width - logoCentre else logoCentre
        image.set(centre - halfW, centreY - halfH, centre + halfW, centreY + halfH)
        paint.color = -1
        canvas.drawBitmap(bitmap, null, image, paint)
      } else item.monogram?.let { draw(canvas, it, logoCentre - it.width / 2, centreY) }
      if (item.favourite) guideStyle?.logoStar?.draw(canvas,
        if (rtl) width - logoX - logoWidth else logoX, centreY - logoHalfHeight, logoWidth, colours.accent)
      val status = item.status
      status?.draw(canvas, if (rtl) width - logoX - logoWidth else logoX, centreY - logoHalfHeight,
        logoWidth, logoHalfHeight * 2, mirrored = false)
      val nameX = textX + (if (layout == null) item.number?.let { it.width + 6f } ?: 0f else 0f)
      val nameY = y + rowHeight * headerY
      if (layout == null) draw(canvas, item.number, textX, nameY)
      draw(canvas, item.name, nameX, nameY)
      val titleMid = y + rowHeight * titleY
      draw(canvas, item.title, textX, titleMid)
      val failure = item.failure
      if (status != null && failure != null) {
        val end = width - (layout?.inset ?: 16f)
        val half = failure.halfHeight + status.pillPaddingY
        block(canvas, end - failure.width - status.pillPaddingX * 2, titleMid - half, end, titleMid + half, status.pillRadius, status.fill)
        draw(canvas, failure, end - failure.width - status.pillPaddingX, titleMid)
      }
      val remaining = item.remaining
      if (remaining != null) {
        val trackY = y + rowHeight * 0.65f
        val right = maxOf(textX, width - 24f - remaining.width)
        block(canvas, textX, trackY - 1f, right, trackY + 1f, 1f, colours.track)
        block(canvas, textX, trackY - 1f, textX + (right - textX) * item.progress,
          trackY + 1f, 1f, colours.accent)
        draw(canvas, remaining, width - 16f - remaining.width, trackY)
      }
      draw(canvas, item.next, textX, y + rowHeight * 0.84f)
      block(canvas, 0f, y + rowHeight - 1, width, y + rowHeight, 0f, colours.separator)
    }
    canvas.restoreToCount(save)
  }

  fun drawControls(canvas: Canvas, offset: Float, countHeight: Float) {
    val save = canvas.save()
    canvas.scale(density, density)
    if (countHeight > 0) {
      block(canvas, 0f, 0f, width, countHeight, 0f, colours.background)
      block(canvas, 0f, countHeight - 1, width, countHeight, 0f, colours.separator)
      draw(canvas, count, 12f, countHeight / 2)
    }
    if (!top.isEmpty) {
      paint.color = popover
      canvas.drawRoundRect(top.left, top.top + offset, top.right, top.bottom + offset, radius, radius, paint)
      topLabel?.let { it.draw(canvas, top.centerX() - it.width / 2, top.centerY() + offset) }
    }
    canvas.restoreToCount(save)
  }

  fun clear() {
    for (row in listRows) row.bitmap = null
  }

  private fun draw(canvas: Canvas, label: Label?, x: Float, y: Float) {
    if (label != null) label.draw(canvas, if (rtl) width - x - label.width else x, y)
  }

  private fun block(canvas: Canvas, left: Float, top: Float, right: Float, bottom: Float, r: Float, ink: Int) {
    paint.color = ink
    canvas.drawRoundRect(if (rtl) width - right else left, top, if (rtl) width - left else right, bottom, r, r, paint)
  }

  private fun label(value: String, size: Float, ink: Int, maxWidth: Float, bold: Boolean = false, lines: Int = 1,
    weight: Int = if (bold) 620 else 400): Label? {
    if (value.isEmpty() || maxWidth < 8) return null
    val key = LabelKey(value, size, ink, maxWidth.toInt(), weight, lines)
    labels.get(key)?.let { return it }
    val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
      color = ink
      textSize = size * scale
      val family = when {
        weight >= 700 -> guideStyle?.boldFont
        weight > 400 -> guideStyle?.mediumFont
        else -> guideStyle?.font
      }
      typeface = ReactFontManager.getInstance().getTypeface(family.orEmpty().ifEmpty { "sans-serif" }, weight, false, context.assets)
    }
    val layout = if (lines > 1) StaticLayout.Builder.obtain(value, 0, value.length, textPaint, maxWidth.toInt())
      .setIncludePad(false).setAlignment(Layout.Alignment.ALIGN_NORMAL).setMaxLines(lines)
      .setEllipsize(TextUtils.TruncateAt.END).build() else null
    return Label(if (layout == null) TextUtils.ellipsize(value, textPaint, maxWidth, TextUtils.TruncateAt.END).toString() else value,
      textPaint, layout)
      .also { labels.put(key, it) }
  }

  private data class LabelKey(val text: String, val size: Float, val ink: Int, val width: Int, val weight: Int, val lines: Int)
  private class Label(val text: String, val paint: TextPaint, val layout: StaticLayout?) {
    val width = layout?.let { (0 until it.lineCount).maxOfOrNull(it::getLineWidth) } ?: paint.measureText(text)
    private val baseline = -(paint.ascent() + paint.descent()) / 2
    val halfHeight = (paint.descent() - paint.ascent()) / 2
    fun draw(canvas: Canvas, x: Float, y: Float) {
      if (layout == null) canvas.drawText(text, x, y + baseline, paint)
      else {
        val save = canvas.save()
        canvas.translate(x, y - layout.height / 2f)
        layout.draw(canvas)
        canvas.restoreToCount(save)
      }
    }
  }

  private class ListRow {
    var y = 0f
    var selected = false
    var progress = 0f
    var bitmap: Bitmap? = null
    var name: Label? = null
    var number: Label? = null
    var title: Label? = null
    var remaining: Label? = null
    var next: Label? = null
    var monogram: Label? = null
    var favourite = false
    var failure: Label? = null
    var status: GuideChannelFailure? = null
  }
}
