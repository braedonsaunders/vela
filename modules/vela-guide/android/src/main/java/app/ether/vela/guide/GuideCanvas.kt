package app.ether.vela.guide

import android.annotation.TargetApi
import android.content.Context
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import androidx.core.graphics.PathParser
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderNode
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.LruCache
import com.facebook.react.common.assets.ReactFontManager
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor

/** A reusable draw list. Text shaping, allocations and cache lookups happen before traversal. */
internal class GuideCanvas(private val context: Context) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  /** Straight fills without smoothed edges: those are blended pixel by pixel over everything beneath them. */
  private val flat = Paint()
  private val dashed = DashPathEffect(floatArrayOf(5f, 4f), 0f)
  private val arrow = Path()
  private var reminderPath: Path? = null
  private val imageRect = RectF()
  private val rows = ArrayList<RowFrame>()
  private val ticks = ArrayList<TickFrame>()
  // Preserve the existing Fire OS draw path until the retained layers have been measured there.
  private val recordings = if (Build.VERSION.SDK_INT >= 29 && !Build.MANUFACTURER.equals("Amazon", ignoreCase = true)) {
    Recordings()
  } else null
  private var scroll = 0.0
  private var scrollingTime = false
  private var rulerKey: RulerKey? = null
  private var preparedGeneration = 0L
  private var preparedData: GuideData? = null
  private var preparedMinute = 0.0
  private val visibleIds = HashSet<String>()
  private val labels = LruCache<TextKey, Run>(768)
  private var style = GuideStyle()
  private var faces: Faces? = null
  private var rowCount = 0
  private var tickCount = 0
  private var width = 0f
  private var height = 0f
  private var rail = 0f
  private var ruler = 0f
  private var rowHeight = 0f
  private var density = 1f
  private var nowX = -1f
  private var pillX = 0f
  private var pillWidth = 0f
  private var day: Run? = null
  private var now: Run? = null
  private var empty: Run? = null
  private var watch: Run? = null
  private var clockCopy: GuideClockCopy? = null
  private var clockNumbers: NumberFormat? = null
  private val remainingLabels = LruCache<Int, String>(120)

  private fun remaining(minutes: Int): String {
    remainingLabels.get(minutes)?.let { return it }
    val copy = clockCopy ?: return ""
    val format = clockNumbers ?: NumberFormat.getIntegerInstance(Locale.forLanguageTag(copy.locale)).also { clockNumbers = it }
    return copy.minutesLeft.replace("{minutes}", format.format(minutes)).also { remainingLabels.put(minutes, it) }
  }

  /** Diagnostic builds: leave a part out to measure it. */
  var trial = ""
  private val useRecordings get() = trial.isEmpty() || trial == "none" || trial == "picture-off"
  var touch = false
  var touchFontScale = 1f
    set(value) {
      if (field != value) faces = null
      field = value
    }
  var rtl = false
    set(value) {
      if (field != value) preparedData = null
      field = value
    }

  var firstRow = 0
    private set
  val lastRow get() = firstRow + rowCount

  fun prepare(
    data: GuideData,
    channels: List<GuideChannel>,
    listings: Map<String, GuideRow>,
    logos: GuideLogos,
    width: Float,
    height: Float,
    density: Float,
    scrollX: Double,
    scrollY: Double,
    selected: Int,
    minute: Double,
    focused: Boolean,
  ) {
    preparedGeneration++
    val currentStyle = data.style
    if (clockCopy != data.clockCopy) {
      clockCopy = data.clockCopy
      clockNumbers = null
      remainingLabels.evictAll()
    }
    val listingMinute = data.listingMinute
    val listingTime = data.startsAt + listingMinute * 60_000.0
    if (faces == null || style != currentStyle) {
      preparedData = null
      if (currentStyle.reminderIcon != style.reminderIcon) {
        reminderPath = currentStyle.reminderIcon.takeIf(String::isNotEmpty)?.let(PathParser::createPathFromPathData)
      }
      style = currentStyle
      labels.evictAll()
      faces = Faces(currentStyle)
    }
    val fonts = checkNotNull(faces)
    // Vertical navigation can cross a row boundary without changing the time window.
    // Move the overlapping rows into place and rebuild only new or changed rows.
    val reuse = preparedData === data && preparedMinute == minute && this.width == width &&
      this.height == height && this.density == density && this.scroll == scrollX
    preparedData = data
    preparedMinute = minute
    this.width = width
    this.height = height
    this.density = density
    this.scrollingTime = this.scroll != scrollX
    this.scroll = scrollX
    rail = data.rail.coerceIn(0f, width)
    ruler = data.ruler.coerceIn(0f, height)
    rowHeight = data.row
    val last = ceil((scrollY + height - ruler) / rowHeight).toInt().coerceIn(0, channels.size)
    val previousFirst = firstRow
    firstRow = floor(scrollY / rowHeight).toInt().coerceIn(0, last)
    rowCount = last - firstRow
    if (reuse) guideRecycleVisibleRows(rows, previousFirst, firstRow)
    val reuseRows = reuse && rows.size >= rowCount
    while (rows.size < rowCount) rows.add(RowFrame())
    if (recordings != null) {
      visibleIds.clear()
      for (i in firstRow until lastRow) visibleIds.add(channels[i].id)
      recordings.retain(visibleIds)
    }
    val from = scrollX / data.scale
    val to = (scrollX + width - rail) / data.scale
    val coverage = if (touch) null else guidePaintCoverage(from, to, data.loadedRanges)
    val selectedX = x(minute, data.scale, scrollX)
    val cellHalfHeight = (rowHeight - 5f - 6f) / 2f
    empty = text(data.style.emptyLabel, fonts.empty, width - rail - 32f)
    watch = text(data.style.watch, fonts.watch, width - rail - 32f - (empty?.width ?: 0f) - 18f)
    for (i in 0 until rowCount) {
      val index = firstRow + i
      val channel = channels[index]
      val row = listings[channel.id]
      val frame = rows[i]
      frame.y = (index * rowHeight.toDouble() - scrollY).toFloat() + ruler
      val selectedRow = index == selected
      val bitmap = logos.bitmap(channel)
      if (reuseRows && frame.channel === channel && frame.listing === row && frame.bitmap === bitmap &&
        frame.selected == selectedRow && frame.outline == (selectedRow && focused)) continue
      frame.generation = preparedGeneration
      frame.channel = channel
      frame.failure = style.channelFailures[channel.failing]
      frame.id = channel.id
      frame.listing = row
      frame.selected = selectedRow
      frame.favourite = row?.favourite ?: channel.favourite
      val identity = style.identity
      val nameStart = identity?.let { it.inset + it.logoWidth + it.gap } ?: 140f
      val nameWidth = rail - nameStart - (identity?.inset ?: 14f)
      frame.fitLogo(bitmap, railTileWidth(), railTileHeight())
      val splitTile = !touch && style.small && frame.bitmap == null && channel.monogram.isNotEmpty() && channel.number.isNotEmpty()
      val numberWidth = if (splitTile) (railTileWidth(split = true) - 8f) / 2f else 42f
      val numberFace = when {
        splitTile -> fonts.splitNumber
        style.small -> fonts.smallNumber
        else -> fonts.number
      }
      frame.number = if (touch) null else text(channel.number, numberFace, numberWidth)
      frame.displayName = channel.name
      val slimName = touch && style.small && identity == null
      val nameLines = if (style.landscapeRows || slimName && rowHeight - railTileHeight() - 2f <
        2f * (fonts.name.descent() - fonts.name.ascent())) 1 else 2
      frame.name = if (style.small && !slimName && identity == null) null
        else text(channel.name, fonts.name, if (slimName) rail - 10f else nameWidth, nameLines)
      val rowOrigin = row?.originIn(data.startsAt) ?: 0.0
      val supportingLine = !(style.small && identity == null || style.landscapeRows)
      val progress = if (!supportingLine || frame.failure != null) null else if (data.clockCopy == null) row?.progress else row?.intervals?.let { intervals ->
        intervals.cells.getOrNull(intervals.at(listingMinute - rowOrigin))?.let { cell ->
          ((listingMinute - rowOrigin - cell.start) * 100 / (cell.end - cell.start)).toFloat()
        }
      }
      frame.progress = if (progress != null) (progress / 100f).coerceIn(0f, 1f) else -1f
      frame.monogram = if (frame.bitmap == null) {
        text(channel.monogram, fonts.monogram, if (splitTile) numberWidth else 46f)
      } else null
      frame.cellCount = 0
      frame.selectedDrawCell = -1
      frame.origin = rowOrigin
      val previousWindow = row == null || row.to + rowOrigin <= from || row.from + rowOrigin >= to
      val selectedTimeAvailable = touch || !previousWindow && row != null &&
        minute >= row.from + rowOrigin && minute < row.to + rowOrigin &&
        guideTimeAvailable(minute, data.minutes, data.loadedRanges)
      frame.empty = !previousWindow && row != null && (row.unavailable || row.loaded && !row.listed && selectedTimeAvailable)
      val subtitle = frame.failure?.label ?: if (row?.loaded == true && !row.listed && selectedTimeAvailable) data.style.emptyLabel
        else row?.group ?: channel.group
      frame.subtitle = if (!supportingLine || progress != null) null
        else text(subtitle, fonts.subtitle(channel.failing, selectedRow, subtitle, nameWidth), nameWidth)
      frame.unavailable = row?.unavailable == true
      frame.placeholder = previousWindow || row != null && !row.unavailable &&
        (!row.loaded || frame.selected && !selectedTimeAvailable || !touch && coverage == null)
      frame.pendingLeft = rail
      frame.pendingRight = width
      if (!touch && coverage != null && row != null && !frame.placeholder && !frame.empty) {
        val knownLeft = maxOf(coverage.from, row.from + rowOrigin)
        val knownRight = minOf(coverage.to, row.to + rowOrigin)
        if (knownLeft >= knownRight) frame.placeholder = true
        else {
          frame.pendingLeft = x(knownLeft, data.scale, scrollX).coerceIn(rail, width)
          frame.pendingRight = x(knownRight, data.scale, scrollX).coerceIn(rail, width)
        }
      }
      frame.gapLeft = 0f
      frame.gapRight = 0f
      val relativeMinute = minute - rowOrigin
      val intervals = row?.intervals
      val selectedCell = if (frame.selected && focused) intervals?.at(relativeMinute) ?: -1 else -1
      val cells = intervals?.cells
      if (intervals != null && cells != null) {
        var position = intervals.firstEndingAfter(from - rowOrigin)
        while (position < cells.size) {
          val cell = cells[position]
          val start = cell.start + rowOrigin
          if (start >= to) break
          val end = cell.end + rowOrigin
          if (end > from) {
            val item = frame.cell()
            item.left = maxOf(rail, x(start, data.scale, scrollX) + 2f)
            item.right = minOf(width, maxOf(x(start, data.scale, scrollX) + 4f, x(end, data.scale, scrollX) - 2f))
            val clock = cell.clock
            val airing = if (clock == null) cell.airing else listingMinute >= start && listingMinute < end
            val ended = clock != null && listingMinute >= end
            val replay = if (clock == null) cell.replay else ended && clock.replayUntil?.let { listingTime <= it } == true
            val opacity = if (ended && !replay) 0.5f else 0.9f
            item.elapsed = if (airing) x(listingMinute.coerceIn(start, end), data.scale, scrollX) else item.left
            item.airing = airing
            item.tone = if (clock == null) cell.tone else (cell.tone and 0xffffff) or (((cell.tone ushr 24) * opacity).toInt() shl 24)
            item.selected = position == selectedCell
            if (item.selected) frame.selectedDrawCell = frame.cellCount - 1
            val visibleWidth = item.right - item.left
            val compact = visibleWidth < 64f
            item.inset = if (compact) 5f else 12f
            val titleFace = if (airing) fonts.liveTitle else fonts.title
            val available = visibleWidth - item.inset * 2
            val titleFits = available >= 2.25f * titleFace.textSize
            item.replay = available - 17f >= 2.25f * titleFace.textSize && !compact && replay && cell.title.isNotEmpty()
            item.recording = if (available - (if (item.replay) 30f else 13f) < 2.25f * titleFace.textSize || compact || cell.title.isEmpty() || ended) "" else cell.recording
            item.reminder = !compact && titleFits && cell.title.isNotEmpty() && cell.reminder &&
              listingMinute < end && reminderPath != null
            val badges = (if (item.replay) 17f else 0f) + (if (item.recording.isNotEmpty()) 13f else 0f) +
              (if (item.reminder) 17f else 0f)
            val detail = if (clock?.details == true && airing) {
              val left = remaining(ceil(end - listingMinute).toInt().coerceAtLeast(1))
              if (clock.episode.isEmpty()) left else "$left · ${clock.episode}"
            } else cell.detail
            item.title = if (titleFits) text(cell.title, titleFace, available - badges) else null
            item.detail = if (titleFits && !compact) text(detail, if (airing) fonts.liveDetail else fonts.detail, available) else null
            val titleOffset = if (item.detail != null) -12f else 0f
            // Labels fully inside the cell only need the timeline clip.
            item.clipLabels = touch || rtl || item.reminder || item.inset != 12f || item.replay || item.recording.isNotEmpty() ||
              item.title?.fitsCell(item.right - item.left, cellHalfHeight, titleOffset) == false ||
              item.detail?.fitsCell(item.right - item.left, cellHalfHeight, 12f) == false
          }
          position++
        }
        if (frame.selected && selectedCell == -1 && !frame.empty && !frame.placeholder && row?.loaded == true) {
          val next = intervals.firstEndingAfter(relativeMinute)
          val before = cells.getOrNull(next - 1)
          val after = cells.getOrNull(next)
          frame.gapLeft = maxOf(rail + 2f, before?.let { x(it.end + rowOrigin, data.scale, scrollX) + 2f } ?: rail + 2f)
          frame.gapRight = minOf(width - 2f, after?.let { x(it.start + rowOrigin, data.scale, scrollX) - 2f } ?: width - 2f)
        }
      }
      if (frame.selected && selectedCell == -1 && !frame.empty && frame.gapRight <= frame.gapLeft) {
        val left = (selectedX - 12f).coerceIn(rail, maxOf(rail, width - 24f))
        frame.gapLeft = left
        frame.gapRight = minOf(width, left + 24f)
      }
      frame.outline = frame.selected && focused
    }
    for (i in rowCount until rows.size) {
      rows[i].bitmap = null
      rows[i].listing = null
      rows[i].channel = null
    }

    val visibleDay = data.dayAt(from)
    val dayLabel = (if (touch && style.small) visibleDay?.shortLabel else visibleDay?.label) ?: data.dayLabel
    val nextRulerKey = RulerKey(data.ticks, dayLabel, data.nowLabel, data.scale, data.now, listingMinute, scrollX,
      style, fonts, width, height, ruler, rail, density, rtl)
    if (rulerKey != nextRulerKey) rulerKey = nextRulerKey

    nowX = if (data.now < 0) -1f else x(data.now, data.scale, scrollX)
    now = text(data.nowLabel, fonts.now, width - rail - 16f)
    pillWidth = (now?.width ?: 0f) + 16f
    pillX = (nowX - pillWidth / 2f).coerceIn(rail, maxOf(rail, width - pillWidth))
    day = text(dayLabel, fonts.day, rail - if (touch && style.small) 20f else 40f)
    val start = data.ticks.binarySearchBy(from - 30.0) { it.minute }.let { if (it < 0) -it - 1 else it }
    tickCount = 0
    // A phone keeps the last time inside the edge, where the one before it may already stand.
    var taken = -Float.MAX_VALUE
    for (i in start until data.ticks.size) {
      val tick = data.ticks[i]
      if (tick.minute >= to) break
      if (ticks.size == tickCount) ticks.add(TickFrame())
      val item = ticks[tickCount++]
      item.x = x(tick.minute, data.scale, scrollX)
      item.hour = tick.hour
      val face = if (tick.hour) fonts.hour else fonts.secondary
      item.labelX = item.x + 10f
      fun fit(label: String): Run? {
        if (label.isEmpty() || item.x < rail || item.x >= width) return null
        val labelWidth = kotlin.math.ceil(face.measureText(label) / 8f) * 8f
        val labelX = if (touch && style.small) minOf(item.x + 10f, width - labelWidth) else item.x + 10f
        if (labelWidth > 82f * touchFontScale ||
          labelX < rail || labelX < taken + 6f || labelX + labelWidth > width || nowX in rail..width &&
          labelX + labelWidth + 4f > pillX && labelX < pillX + pillWidth + 4f) return null
        item.labelX = labelX
        return text(label, face, labelWidth)
      }
      item.text = (fit(tick.label) ?: shortClock.find(tick.label)?.value?.let(::fit))?.also { taken = item.labelX + it.width }
    }
  }

  fun clearFocusAndLogos() {
    preparedData = null
    recordings?.clear()
    for (row in rows) {
      row.bitmap = null
      row.outline = false
      row.selectedDrawCell = -1
      for (cell in row.cells) cell.selected = false
    }
  }

  fun draw(canvas: Canvas, record: Boolean = true) {
    if (trial.contains("empty")) return canvas.drawColor(style.colours.background)
    val prepared = recordings?.takeIf { record && canvas.isHardwareAccelerated && useRecordings }
    val cache = prepared?.takeUnless { scrollingTime }
    val railCache = if (touch) prepared else cache
    val colours = style.colours
    val saved = canvas.save()
    canvas.scale(density, density)
    // One plain colour first, before anything else: the graphics chip then drops every layer of the page
    // beneath the guide instead of painting it.
    if (!trial.contains("noclear")) canvas.drawColor(over(colours.surface, colours.background))
    if (!trial.contains("nozones")) {
      rect(canvas, 0f, 0f, width, ruler, over(colours.ruler, colours.background))
      rect(canvas, 0f, ruler, rail, height, over(colours.rail, colours.background))
    }
    val timeline = canvas.save()
    if (!trial.contains("noclip")) canvas.clipRect(rail, ruler, width, height)
    // Time ticks continue through the body behind the programme cells.
    var i = 0
    while (i < tickCount && !trial.contains("noticks")) {
      val tick = ticks[i++]
      rect(canvas, tick.x, ruler, tick.x + 1f, height, if (tick.hour) colours.hourLine else colours.halfLine)
    }
    i = 0
    while (i < rowCount) {
      val row = rows[i++]
      if (cache == null) drawTimeline(canvas, row) else cache.timeline(canvas, row)
    }
    if (cache != null) {
      i = 0
      while (i < rowCount) {
        val row = rows[i++]
        if (row.outline) cache.focus(canvas, row)
      }
    }
    if (nowX >= rail && nowX <= width) rect(canvas, nowX, ruler, nowX + 1f, height, colours.now)
    canvas.restoreToCount(timeline)
    val rails = canvas.save()
    canvas.clipRect(0f, ruler, rail, height)
    i = 0
    while (i < rowCount) {
      val row = rows[i++]
      if (railCache == null) drawRail(canvas, row) else railCache.rail(canvas, row)
    }
    canvas.restoreToCount(rails)
    if (cache == null) drawRuler(canvas) else cache.ruler(canvas)
    canvas.restoreToCount(saved)
  }

  /** A vertical animation can translate prepared rows until one enters or leaves. */
  fun shiftRows(scrollY: Double, channels: Int): Boolean {
    if (rowCount == 0) return false
    val last = ceil((scrollY + height - ruler) / rowHeight).toInt().coerceIn(0, channels)
    val first = floor(scrollY / rowHeight).toInt().coerceIn(0, last)
    if (first != firstRow || last - first != rowCount) return false
    for (i in 0 until rowCount) rows[i].y = ((first + i) * rowHeight.toDouble() - scrollY).toFloat() + ruler
    scrollingTime = false
    return true
  }

  private val cellTop get() = style.landscapeCell?.top ?: 5f
  private val cellBottom get() = style.landscapeCell?.let { it.top + it.height } ?: rowHeight - 6f

  private fun drawTimeline(canvas: Canvas, row: RowFrame) {
    if (trial.contains("norows")) return
    val top = row.y + cellTop
    val bottom = row.y + cellBottom
    drawTimelineBackground(canvas, row, top, bottom)
    var i = 0
    while (i < row.cellCount) drawCell(canvas, row.cells[i++], top, bottom)
    drawGapFocus(canvas, row, top, bottom)
    drawSeparator(canvas, row.y)
  }

  private fun drawTimelineBackground(canvas: Canvas, row: RowFrame, top: Float, bottom: Float) {
    val colours = style.colours
    val middle = (top + bottom) / 2
    if (row.placeholder) {
      round(canvas, rail + 6f, top, width - 6f, bottom, style.radius, colours.cell)
    } else {
      if (row.pendingLeft > rail + 8f) round(canvas, rail + 2f, top, row.pendingLeft - 2f, bottom, style.radius, colours.cell)
      if (row.pendingRight < width - 8f) round(canvas, row.pendingRight + 2f, top, width - 2f, bottom, style.radius, colours.cell)
    }
    if (row.empty) {
      outline(canvas, rail + 6f, top + 1f, width - 6f, bottom - 1f, if (row.outline) colours.accent else colours.edge,
        if (row.outline) 2f else 1f, true)
      var left = rail + 22f
      if (!row.unavailable) {
        empty?.draw(canvas, left, middle)
        left += (empty?.width ?: 0f) + 8f
        paint.color = colours.secondary
        canvas.drawCircle(left, middle, 1.3f, paint)
        left += 10f
      }
      watch?.draw(canvas, left, middle)
    }
  }

  private fun drawGapFocus(canvas: Canvas, row: RowFrame, top: Float, bottom: Float) {
    val colours = style.colours
    val middle = (top + bottom) / 2
    if (row.outline && !row.empty && row.gapRight > row.gapLeft) {
      val left = row.gapLeft
      val right = row.gapRight
      if (!row.placeholder) {
        round(canvas, left, top, right, bottom, style.radius, colours.cell)
        val clip = canvas.save()
        canvas.clipRect(left, top, right, bottom)
        empty?.draw(canvas, left + 16f, middle)
        canvas.restoreToCount(clip)
      }
      outline(canvas, left, top, right, bottom, colours.accent, 2f, !row.placeholder)
    }
  }

  private fun drawSeparator(canvas: Canvas, y: Float) {
    rect(canvas, rail, y + rowHeight - 1f, width, y + rowHeight, style.colours.separator)
  }

  private fun drawCell(canvas: Canvas, cell: CellFrame, top: Float, bottom: Float, drawFocus: Boolean = true) {
    val colours = style.colours
    val left = cell.left
    val right = cell.right
    if (right <= left) return
    val fill = if (cell.selected) colours.selected else if (cell.airing) colours.live else colours.cell
    round(canvas, left, top, right, bottom, style.radius, fill)
    val elapsed = cell.elapsed.coerceIn(left, right)
    if (cell.airing && elapsed > left) {
      val clip = canvas.save()
      canvas.clipRect(left, top, elapsed, bottom)
      round(canvas, left, top, right, bottom, style.radius, colours.fill)
      rect(canvas, left + 2f, bottom - 2f, right - 2f, bottom, colours.accent)
      canvas.restoreToCount(clip)
    }
    if (cell.tone != 0) round(canvas, left, top + 10f, left + 3f, bottom - 10f, 2f, cell.tone)
    val title = cell.title
    if (title != null) {
      val clip = if (cell.clipLabels) canvas.save().also { canvas.clipRect(left, top, right, bottom) } else -1
      var labelX = left + cell.inset
      val mid = (top + bottom) / 2f
      val copy = style.landscapeCell
      val gap = copy?.gap ?: 2f
      val titleHeight = maxOf(ceil(title.height), copy?.title ?: 0f)
      val detailHeight = maxOf(ceil(cell.detail?.height ?: 0f), copy?.detail ?: 0f)
      val detail = cell.detail?.takeIf { !style.landscapeRows ||
        titleHeight + gap + detailHeight + 2f * (copy?.edge ?: 0f) <= bottom - top }
      val titleY = if (detail == null) mid
        else if (style.landscapeRows) mid - (detailHeight + gap) / 2f else mid - 12f
      val detailY = if (style.landscapeRows) mid + (titleHeight + gap) / 2f else mid + 12f
      if (cell.replay) {
        replay(canvas, labelX + 6f, titleY)
        labelX += 17f
      }
      if (cell.recording.isNotEmpty()) {
        paint.color = if (cell.recording == "conflict") colours.secondary else colours.now
        canvas.drawCircle(labelX + 4f, titleY, if (style.small) 3.5f else 4f, paint)
        labelX += 13f
      }
      if (cell.reminder) {
        reminderPath?.let { path ->
          val saved = canvas.save()
          canvas.translate(labelX + if (rtl) 12f else 0f, titleY - 6f)
          canvas.scale(if (rtl) -0.5f else 0.5f, 0.5f)
          paint.color = colours.accent
          paint.style = Paint.Style.STROKE
          paint.strokeWidth = 1.8f
          paint.strokeCap = Paint.Cap.ROUND
          paint.strokeJoin = Paint.Join.ROUND
          canvas.drawPath(path, paint)
          paint.style = Paint.Style.FILL
          canvas.restoreToCount(saved)
        }
        labelX += 17f
      }
      title.draw(canvas, labelX, titleY)
      detail?.draw(canvas, left + cell.inset, detailY)
      if (clip >= 0) canvas.restoreToCount(clip)
    }
    if (cell.selected && drawFocus) outline(canvas, left, top, right, bottom, colours.accent, 2f, false)
  }

  fun nameSlot(index: Int, channel: GuideChannel, bodyTop: Float = 0f): GuideNameSlot? {
    if (index !in firstRow until lastRow || trial.contains("norail") || trial.contains("notext")) return null
    val frame = rows[index - firstRow]
    val name = frame.name ?: return null
    val font = faces?.name ?: return null
    if (!name.truncates(frame.displayName)) return null
    val identity = style.identity
    val compact = style.small && identity == null
    val width = if (compact) rail - 10f else name.layoutWidth
    val left = if (compact) 5f else identity?.let { it.inset + it.logoWidth + it.gap } ?: 140f
    val top = if (compact) compactRailTop(frame.y, name.height) + railTileHeight() + 2f
      else frame.y + (rowHeight - (if (style.landscapeRows) 0f else if (frame.progress >= 0f) 9f else 24f) - name.height) / 2f
    if (top < ruler || top + name.height > height) return null
    val colours = style.colours
    val railColour = over(colours.rail, colours.background)
    val background = if (frame.selected) over(colours.railOn, railColour) else railColour
    // Named in full: inside apply, `density` would be TextPaint's own field, which is always 1.
    return GuideNameSlot(frame.displayName, TextPaint(font).apply { textSize *= this@GuideCanvas.density },
      (if (rtl) this.width - left - width else left) * density, (top + bodyTop) * density,
      width * density, name.height * density, background)
  }

  private fun railTileWidth(split: Boolean = false): Float = when {
    style.identity != null -> style.identity!!.logoWidth
    split -> minOf(72f, rail - 10f)
    style.small && touch -> minOf(60f, rail - 10f)
    style.small -> 64f
    else -> 58f
  }

  private fun railTileHeight(): Float = style.identity?.logoHeight ?: if (style.small && touch) minOf(25f, rowHeight * 0.42f)
    else if (style.small) 40f else 36f

  private fun compactRailTop(y: Float, nameHeight: Float) =
    y + maxOf(0f, (rowHeight - railTileHeight() - 2f - nameHeight) / 2f)

  private fun drawRail(canvas: Canvas, row: RowFrame, y: Float = row.y, selected: Boolean = row.selected) {
    if (trial.contains("norail")) return
    val colours = style.colours
    val small = style.small
    val identity = style.identity
    val compactTouch = touch && small && identity == null
    val middle = y + rowHeight / 2f
    if (selected) rect(canvas, 0f, y, rail, y + rowHeight, colours.railOn)
    rect(canvas, 0f, y + rowHeight - 1f, rail, y + rowHeight, colours.separator)
    val bitmap = row.bitmap
    val number = row.number
    val monogram = row.monogram
    val splitTile = identity == null && small && monogram != null && number != null
    val tileWidth = railTileWidth(splitTile)
    val tileHeight = railTileHeight()
    val tileLeft = identity?.inset ?: if (small) (rail - tileWidth) / 2f else 70f
    val tileCentre = if (compactTouch) compactRailTop(y, row.name?.height ?: 0f) + tileHeight / 2f else middle
    val top = tileCentre - tileHeight / 2f
    round(canvas, tileLeft, top, tileLeft + tileWidth, top + tileHeight, style.logoRadius, colours.logo)
    outline(canvas, tileLeft, top, tileLeft + tileWidth, top + tileHeight, colours.separator, 1f, false, style.logoRadius)
    if (bitmap != null) {
      val halfWidth = row.logoHalfWidth
      val halfHeight = row.logoHalfHeight
      val centre = tileLeft + tileWidth / 2f
      imageRect.set(centre - halfWidth, tileCentre - halfHeight, centre + halfWidth, tileCentre + halfHeight)
      paint.color = -1
      val mirrored = if (rtl) canvas.save() else -1
      if (rtl) canvas.scale(-1f, 1f, centre, middle)
      canvas.drawBitmap(bitmap, null, imageRect, paint)
      if (mirrored >= 0) canvas.restoreToCount(mirrored)
    } else if (monogram != null) {
      val centre = tileLeft + tileWidth * (if (splitTile) 0.25f else 0.5f)
      monogram.draw(canvas, centre - monogram.width / 2f, tileCentre)
    }
    row.failure?.draw(canvas, tileLeft, top, tileWidth, tileHeight, rtl)
    if (row.favourite) style.logoStar?.draw(canvas, tileLeft, top, tileWidth, colours.accent, mirrored = rtl)
    if (number != null) {
      when {
        splitTile -> number.draw(canvas, tileLeft + tileWidth * 0.75f - number.width / 2f, tileCentre)
        small -> number.draw(canvas, tileLeft + tileWidth - number.width - 3f, top + tileHeight - 9f)
        else -> number.draw(canvas, 58f - number.width, middle)
      }
    }
    val name = row.name ?: return
    if (compactTouch) {
      name.draw(canvas, (rail - name.width) / 2f, top + tileHeight + 2f + name.height / 2f)
      return
    }
    val nameLeft = identity?.let { it.inset + it.logoWidth + it.gap } ?: 140f
    if (style.landscapeRows) {
      name.draw(canvas, nameLeft, middle)
      return
    }
    val endPadding = identity?.inset ?: 14f
    val supportingHeight = if (row.progress >= 0f) 9f else 24f
    val nameY = middle - supportingHeight / 2f
    name.draw(canvas, nameLeft, nameY)
    val under = nameY + name.height / 2f
    if (row.progress >= 0f) {
      val barWidth = maxOf(0f, rail - nameLeft - endPadding)
      round(canvas, nameLeft, under + 7f, nameLeft + barWidth, under + 9f, 1f, colours.track)
      round(canvas, nameLeft, under + 7f, nameLeft + barWidth * row.progress, under + 9f, 1f, colours.accent)
    } else {
      row.subtitle?.draw(canvas, nameLeft, under + 14f)
    }
  }

  private fun drawRuler(canvas: Canvas) {
    if (trial.contains("noruler")) return
    val colours = style.colours
    val saved = canvas.save()
    canvas.clipRect(rail, 0f, width, ruler)
    var i = 0
    while (i < tickCount) {
      val tick = ticks[i++]
      val tickHeight = if (tick.hour) 10f else 6f
      rect(canvas, tick.x, ruler - tickHeight, tick.x + 1f, ruler, if (tick.hour) colours.edgeStrong else colours.edge)
      tick.text?.draw(canvas, tick.labelX, ruler / 2f)
    }
    val clock = now
    if (clock != null && nowX >= rail && nowX <= width) {
      val bottom = ruler - 7f
      val top = bottom - clock.height - 6f
      round(canvas, pillX, top, pillX + pillWidth, bottom, 999f, colours.nowPill)
      clock.draw(canvas, pillX + 8f, (top + bottom) / 2f)
    }
    canvas.restoreToCount(saved)
    rect(canvas, 0f, 0f, rail, ruler, over(colours.rail, colours.background))
    day?.draw(canvas, if (style.small) 12f else 20f, ruler / 2f)
    rect(canvas, 0f, ruler - 1f, width, ruler, colours.edge)
    rect(canvas, rail - 1f, 0f, rail, height, colours.edge)
  }

  private fun replay(canvas: Canvas, x: Float, y: Float) {
    paint.color = style.colours.accent
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 1.5f
    canvas.drawArc(x - 4f, y - 4f, x + 4f, y + 4f, -136f, 288f, false, paint)
    arrow.rewind()
    arrow.moveTo(x - 5f, y - 4.5f)
    arrow.lineTo(x - 4f, y)
    arrow.lineTo(x, y - 1f)
    canvas.drawPath(arrow, paint)
    paint.style = Paint.Style.FILL
  }

  /** `colour` painted over an opaque `under`. */
  private fun over(colour: Int, under: Int): Int {
    val alpha = colour ushr 24
    if (alpha == 255) return colour
    fun mix(shift: Int) = ((colour ushr shift and 255) * alpha + (under ushr shift and 255) * (255 - alpha)) / 255 shl shift
    return (255 shl 24) or mix(16) or mix(8) or mix(0)
  }

  private fun rect(canvas: Canvas, left: Float, top: Float, right: Float, bottom: Float, colour: Int) {
    if (trial.contains("aa")) {
      paint.color = colour
      return canvas.drawRect(left, top, right, bottom, paint)
    }
    flat.color = colour
    canvas.drawRect(left, top, right, bottom, flat)
  }

  private fun round(canvas: Canvas, left: Float, top: Float, right: Float, bottom: Float, radius: Float, colour: Int) {
    paint.color = colour
    if (trial.contains("square")) return canvas.drawRect(left, top, right, bottom, paint)
    canvas.drawRoundRect(left, top, right, bottom, radius, radius, paint)
  }

  private fun outline(canvas: Canvas, left: Float, top: Float, right: Float, bottom: Float,
    colour: Int, stroke: Float, dash: Boolean, radius: Float = style.radius) {
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = stroke
    if (dash) paint.pathEffect = dashed
    val inset = stroke / 2
    round(canvas, left + inset, top + inset, right - inset, bottom - inset, maxOf(0f, radius - inset), colour)
    if (dash) paint.pathEffect = null
    paint.style = Paint.Style.FILL
  }

  private val shortClock = Regex("\\p{Nd}.*\\p{Nd}")

  private fun x(minute: Double, scale: Float, scroll: Double): Float = rail + (minute * scale - scroll).toFloat()

  private fun text(text: String, paint: TextPaint, available: Float, lines: Int = 1): Run? {
    if (text.isEmpty() || available < 8f) return null
    val width = if (lines == 1) maxOf(8, (available / 8f).toInt() * 8) else available.toInt()
    val key = TextKey(text, paint, width, lines)
    labels.get(key)?.let { return it }
    val firstWordEnd = if (lines > 1) text.indexOfFirst(Char::isWhitespace) else -1
    val firstWordWidth = if (lines > 1) paint.measureText(text, 0,
      if (firstWordEnd < 0) text.length else firstWordEnd) else 0f
    val run = if (lines == 1 || firstWordWidth > width) {
      Run(TextUtils.ellipsize(text, paint, width.toFloat(), TextUtils.TruncateAt.END).toString(), paint)
    } else {
      val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL).setIncludePad(false).setMaxLines(lines)
        .setEllipsize(TextUtils.TruncateAt.END).build()
      Run("", paint, layout)
    }
    return run.also { labels.put(key, it) }
  }

  private data class TextKey(val value: String, val paint: TextPaint, val width: Int, val lines: Int)

  private inner class Run(private val label: String, private val paint: TextPaint, private val layout: StaticLayout? = null) {
    val width = if (layout == null) paint.measureText(label) else (0 until layout.lineCount).maxOfOrNull(layout::getLineWidth) ?: 0f
    val height = layout?.height?.toFloat() ?: (paint.descent() - paint.ascent())
    val layoutWidth get() = layout?.width?.toFloat() ?: width

    fun truncates(fullName: String): Boolean {
      val block = layout ?: return label != fullName
      val last = block.lineCount - 1
      return last >= 0 && (block.getEllipsisCount(last) > 0 || block.getLineEnd(last) < fullName.length)
    }

    private val baseline = -(paint.ascent() + paint.descent()) / 2f
    private var inkBounds: Rect? = null

    fun fitsCell(cellWidth: Float, halfHeight: Float, centreOffset: Float): Boolean {
      if (layout != null) return false
      val ink = inkBounds ?: Rect().also {
        paint.getTextBounds(label, 0, label.length, it)
        inkBounds = it
      }
      val y = centreOffset + baseline
      // Match the 12 dp label inset and leave room for antialiasing and subpixel translation.
      val margin = maxOf(2f, 2f / density)
      return 12f + ink.left >= margin && 12f + ink.right <= cellWidth - margin &&
        y + ink.top >= -halfHeight + margin && y + ink.bottom <= halfHeight - margin
    }

    fun draw(canvas: Canvas, x: Float, centre: Float) {
      if (trial.contains("notext")) return
      val mirrored = if (rtl) canvas.save() else -1
      if (rtl) canvas.scale(-1f, 1f, x + width / 2, centre)
      if (layout == null) {
        canvas.drawText(label, x, centre + baseline, paint)
      } else {
        val saved = canvas.save()
        canvas.translate(x, centre - height / 2f)
        layout.draw(canvas)
        canvas.restoreToCount(saved)
      }
      if (mirrored >= 0) canvas.restoreToCount(mirrored)
    }
  }

  private inner class Faces(style: GuideStyle) {
    private val c = style.colours
    val title = face(style.titleFont, 600, style.titleSize, c.programmeInk)
    val liveTitle = face(style.boldFont, 680, style.titleSize, c.programmeInk)
    val detail = face(style.detailFont, 400, style.detailSize, c.programmeSecondary, true)
    val liveDetail = face(style.detailFont, 400, style.detailSize, c.programmeLiveInk, true)
    val name = face(style.mediumFont, 620, if (touch) (if (style.small) 11f else 14f) else 14f * 1.3f, c.ink, multiline = true)
    val monogram = face(style.boldFont, 750, 13f * 1.3f, c.secondary)
    val number = face(style.font, 400, 12f * 1.3f, c.secondary, true)
    val splitNumber = face(style.boldFont, 700, 12f, c.ink, true)
    val smallNumber = face(style.boldFont, 700, 12f * 1.3f, c.ink, true)
    val secondary = face(style.font, 400, 12f * 1.3f, c.secondary)
    private val failureFaces = style.channelFailures.mapValues { (_, status) ->
      TextPaint(secondary).apply { color = status.railInk } to TextPaint(secondary).apply { color = status.railOnInk }
    }
    private val fitted = HashMap<Triple<TextPaint, String, Int>, TextPaint>()
    /** A failure's words shrink a little to stay whole beside the logo. */
    fun subtitle(failing: String, selected: Boolean, label: String, width: Float): TextPaint {
      val pair = failureFaces[failing] ?: return secondary
      val paint = if (selected) pair.second else pair.first
      return fitted.getOrPut(Triple(paint, label, width.toInt())) {
        // One less step than the width, which text() rounds down to eight pixels.
        val scale = (width - 8f) / paint.measureText(label)
        if (scale >= 1f || width <= 8f) paint else TextPaint(paint).apply { textSize *= maxOf(scale, .75f) }
      }
    }
    val empty = face(style.font, 400, 13f * 1.3f, c.secondary)
    val watch = face(style.mediumFont, 600, 13f * 1.3f, c.secondary)
    val day = face(style.mediumFont, 650, 12f * 1.3f, c.secondary)
    val hour = face(style.mediumFont, 650, 12f * 1.3f, c.ink, true)
    val now = face(style.boldFont, 700, 12f * 1.3f, c.nowInk, true)

    private fun face(family: String, weight: Int, size: Float, ink: Int, tabular: Boolean = false,
      multiline: Boolean = false): TextPaint =
      TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        color = ink
        val display = context.resources.displayMetrics
        val fontScale = if (touch) touchFontScale else display.scaledDensity / display.density
        textSize = size * if (touch || multiline) fontScale else minOf(fontScale, 1.5f)
        typeface = ReactFontManager.getInstance().getTypeface(family.ifEmpty { "sans-serif" }, weight, false, context.assets)
        if (tabular) fontFeatureSettings = "tnum"
      }
  }

  private data class RailKey(
    val number: Run?, val name: Run?, val subtitle: Run?, val monogram: Run?,
    val bitmap: android.graphics.Bitmap?, val favourite: Boolean, val failing: String?,
    val progress: Float, val style: GuideStyle, val rail: Float, val rowHeight: Float,
    val density: Float, val rtl: Boolean, val touch: Boolean,
  )

  private data class FixedTimelineKey(
    val cells: List<GuideCell>?, val rowOrigin: Double, val ruler: RulerKey,
    val selected: Int, val placeholder: Boolean, val empty: Boolean, val unavailable: Boolean,
    val outline: Boolean, val pendingLeft: Float, val pendingRight: Float, val rowHeight: Float,
  )

  private data class RulerKey(
    val ticks: List<GuideTick>, val day: String, val clock: String, val scale: Float, val now: Double, val listingMinute: Double,
    val scroll: Double, val style: GuideStyle, val fonts: Faces, val width: Float, val height: Float, val ruler: Float,
    val rail: Float, val density: Float, val rtl: Boolean,
  )

  private data class FocusKey(
    val width: Float, val rowHeight: Float, val density: Float, val style: GuideStyle,
  )

  @TargetApi(29)
  private inner class Recordings {
    private val rows = HashMap<String, RecordedRow>()
    private val header = Picture<RulerKey>("Guide ruler")
    private val outline = Picture<FocusKey>("Guide focus")

    fun retain(visible: Set<String>) {
      val iter = rows.iterator()
      while (iter.hasNext()) {
        val entry = iter.next()
        if (entry.key !in visible) {
          entry.value.clear()
          iter.remove()
        }
      }
    }

    fun clear() {
      rows.values.forEach(RecordedRow::clear)
      rows.clear()
      header.clear()
      outline.clear()
    }

    fun rail(canvas: Canvas, row: RowFrame) {
      if (row.selected) rect(canvas, 0f, row.y, rail, row.y + rowHeight, style.colours.railOn)
      rows.getOrPut(row.id) { RecordedRow() }.rail.draw(canvas, 0f, row.y, rail, rowHeight, row.generation, keyFor = {
        RailKey(row.number, row.name, row.subtitle, row.monogram, row.bitmap, row.favourite, row.channel?.failing,
          row.progress, style, rail, rowHeight, density, rtl, touch)
      }) { target ->
        drawRail(target, row, 0f, selected = false)
      }
    }

    fun timeline(canvas: Canvas, row: RowFrame) {
      rows.getOrPut(row.id) { RecordedRow() }.timeline.draw(canvas, rail, row.y, width - rail, rowHeight, row.generation, keyFor = {
        FixedTimelineKey(row.listing?.intervals?.cells, row.origin, checkNotNull(rulerKey), row.selectedDrawCell,
          row.placeholder, row.empty, row.unavailable, row.empty && row.outline, row.pendingLeft, row.pendingRight, rowHeight)
      }) { target ->
        target.translate(-rail, 0f)
        drawTimelineBackground(target, row, cellTop, cellBottom)
        for (i in 0 until row.cellCount) drawCell(target, row.cells[i], cellTop, cellBottom, drawFocus = false)
        drawSeparator(target, 0f)
      }
    }

    fun focus(canvas: Canvas, row: RowFrame) {
      val cell = row.cells.getOrNull(row.selectedDrawCell)
      if (cell == null) {
        drawGapFocus(canvas, row, row.y + cellTop, row.y + cellBottom)
        return
      }
      val span = cell.right - cell.left
      outline.draw(canvas, cell.left, row.y, span, rowHeight, keyFor = {
        FocusKey(span, rowHeight, density, style)
      }) { target ->
        outline(target, 0f, cellTop, span, cellBottom, style.colours.accent, 2f, false)
      }
    }

    fun ruler(canvas: Canvas) {
      val key = rulerKey ?: return
      header.draw(canvas, 0f, 0f, width, height, keyFor = { key }, record = ::drawRuler)
    }

    private inner class RecordedRow {
      val rail = Picture<RailKey>("Guide channel")
      val timeline = Picture<FixedTimelineKey>("Guide programmes")

      fun clear() {
        rail.clear()
        timeline.clear()
      }
    }

    private inner class Picture<K>(name: String) {
      private val node = RenderNode(name)
      private var key: K? = null
      private var generation = -1L

      inline fun draw(
        canvas: Canvas, x: Float, y: Float, width: Float, height: Float,
        revision: Long = preparedGeneration, keyFor: () -> K, record: (Canvas) -> Unit,
      ) {
        if (width <= 0f || height <= 0f) return
        val recorded = node.hasDisplayList()
        // A vertical shift changes only translation. Skip constructing and comparing keys
        // until preparation changes a row or a display list has been discarded.
        if (generation != revision || !recorded) {
          val next = keyFor()
          if (key != next || !recorded) {
            node.setPosition(0, 0, ceil(width * density).toInt(), ceil(height * density).toInt())
            val target = node.beginRecording()
            try {
              target.scale(density, density)
              record(target)
            } finally {
              node.endRecording()
            }
            key = next
          }
          generation = revision
        }
        node.setTranslationX(x * density)
        node.setTranslationY(y * density)
        val saved = canvas.save()
        canvas.scale(1f / density, 1f / density)
        canvas.drawRenderNode(node)
        canvas.restoreToCount(saved)
      }

      fun clear() {
        key = null
        generation = -1L
        node.discardDisplayList()
      }
    }
  }

  private class CellFrame {
    var inset = 12f
    var left = 0f
    var right = 0f
    var elapsed = 0f
    var title: Run? = null
    var detail: Run? = null
    var airing = false
    var selected = false
    var tone = 0
    var recording = ""
    var reminder = false
    var replay = false
    var clipLabels = true
  }

  private class RowFrame {
    var generation = -1L
    var channel: GuideChannel? = null
    var id = ""
    var listing: GuideRow? = null
    var origin = 0.0
    var y = 0f
    var selected = false
    var favourite = false
    var progress = -1f
    var number: Run? = null
    var displayName = ""
    var name: Run? = null
    var subtitle: Run? = null
    var failure: GuideChannelFailure? = null
    var monogram: Run? = null
    var bitmap: android.graphics.Bitmap? = null
    private var logoWidth = 0f
    private var logoHeight = 0f
    var logoHalfWidth = 0f
      private set
    var logoHalfHeight = 0f
      private set

    fun fitLogo(value: android.graphics.Bitmap?, width: Float, height: Float) {
      if (value != null && (bitmap !== value || logoWidth != width || logoHeight != height)) {
        val scale = minOf((width - 12f) / value.width, (height - 12f) / value.height) / 2f
        logoHalfWidth = value.width * scale
        logoHalfHeight = value.height * scale
        logoWidth = width
        logoHeight = height
      }
      bitmap = value
    }

    var empty = false
    var unavailable = false
    var placeholder = false
    var pendingLeft = 0f
    var pendingRight = 0f
    var outline = false
    var gapLeft = 0f
    var gapRight = 0f
    val cells = ArrayList<CellFrame>()
    var cellCount = 0
    var selectedDrawCell = -1

    fun cell(): CellFrame {
      if (cells.size == cellCount) cells.add(CellFrame())
      return cells[cellCount++]
    }
  }

  private class TickFrame {
    var x = 0f
    var labelX = 0f
    var text: Run? = null
    var hour = false
  }
}
