package app.ether.vela.guide

import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

internal data class GuideChannel(
  val id: String,
  val name: String,
  val number: String,
  val logo: String,
  val group: String,
  val favourite: Boolean,
  val monogram: String,
  val failing: String,
)

internal class GuideLineup(val channels: List<GuideChannel>) {
  val index = HashMap<String, Int>(channels.size).apply {
    for (i in channels.indices) put(channels[i].id, i)
  }

  fun restoreRow(previous: GuideLineup, row: Int): Int {
    previous.channels.getOrNull(row)?.let { channel -> index[channel.id]?.let { return it } }
    if (row in previous.channels.indices) {
      for (distance in 1 until previous.channels.size) {
        previous.channels.getOrNull(row + distance)?.let { channel -> index[channel.id]?.let { return it } }
        previous.channels.getOrNull(row - distance)?.let { channel -> index[channel.id]?.let { return it } }
      }
    }
    return row.coerceIn(0, maxOf(0, channels.lastIndex))
  }
}

internal data class GuideCell(
  override val start: Double,
  override val end: Double,
  val title: String,
  val detail: String,
  val label: String,
  val tone: Int,
  val airing: Boolean,
  val replay: Boolean,
  val recording: String,
  val id: String = "",
  val clock: GuideCellClock? = null,
  val reminder: Boolean = false,
) : GuideInterval {
  fun accessibilityLabel(channel: String, reminderLabel: String): String {
    val parts = clock
    val spoken = if (parts == null) label.ifEmpty { if (title.isEmpty()) channel else "$channel, $title" }
      else listOf(channel, parts.name, parts.startLabel, parts.endLabel).filter { it.isNotEmpty() }.joinToString(". ")
    return if (reminder && reminderLabel.isNotEmpty()) "$spoken, $reminderLabel" else spoken
  }
}

internal data class GuideCellClock(val name: String, val startLabel: String, val endLabel: String, val episode: String,
  val replayUntil: Double?, val details: Boolean)

internal data class GuideClockCopy(val locale: String, val minutesLeft: String, val watchChannel: String) {
  fun watch(channel: String): String = watchChannel.replace("{channel}", channel)
}

internal data class GuideRow(
  val id: String,
  val startsAt: Long,
  val from: Double,
  val to: Double,
  val loaded: Boolean,
  val listed: Boolean,
  val unavailable: Boolean,
  val favourite: Boolean,
  val group: String,
  val progress: Float?,
  val intervals: GuideIntervals<GuideCell>,
  val coverage: List<GuideTimeRange> = emptyList(),
) {
  fun originIn(origin: Long): Double = (startsAt - origin) / 60_000.0
}

internal data class GuideTick(val minute: Double, val label: String, val hour: Boolean)

internal data class GuideColours(
  val background: Int = 0xff090b0e.toInt(),
  val surface: Int = 0xff15191e.toInt(),
  val rail: Int = background,
  val railOn: Int = surface,
  val hourLine: Int = 0x16ffffff,
  val halfLine: Int = 0x08ffffff,
  val separator: Int = 0x18ffffff,
  val logo: Int = 0x18ffffff,
  val ink: Int = -1,
  val secondary: Int = 0xffb3b7ba.toInt(),
  val accent: Int = -1,
  val now: Int = 0xffef4444.toInt(),
  val ruler: Int = background,
  val cell: Int = 0x18ffffff,
  val selected: Int = 0x32ffffff,
  val track: Int = separator,
  val nowPill: Int = now,
  val nowInk: Int = -1,
  val edge: Int = separator,
  val edgeStrong: Int = edge,
  val live: Int = cell,
  val fill: Int = 0x20ffffff,
  val programmeInk: Int = ink,
  val programmeLiveInk: Int = ink,
  val programmeSecondary: Int = secondary,
)

internal data class GuideChannelIdentity(
  val logoWidth: Float, val logoHeight: Float, val inset: Float, val gap: Float,
)
internal data class GuideStyle(
  val colours: GuideColours = GuideColours(),
  val small: Boolean = false,
  val radius: Float = 8f,
  val logoRadius: Float = 8f,
  val font: String = "",
  val mediumFont: String = "",
  val boldFont: String = "",
  val titleFont: String = mediumFont,
  val detailFont: String = font,
  val titleSize: Float = 18.2f,
  val detailSize: Float = 15.6f,
  val emptyLabel: String = "",
  val watch: String = "",
  val identity: GuideChannelIdentity? = null,
  val logoStar: GuideLogoStar? = null,
  val favouriteLabel: String = "",
  val reminderIcon: String = "",
  val reminderLabel: String = "",
  val landscapeRows: Boolean = false,
  val landscapeCell: GuideLandscapeCell? = null,
  val channelFailures: Map<String, GuideChannelFailure> = emptyMap(),
)

internal data class GuideLandscapeCell(
  val top: Float, val height: Float, val title: Float, val detail: Float, val gap: Float, val edge: Float,
)

internal data class GuideCalendarDay(val offset: Int, val at: Double, val label: String, val shortLabel: String)

internal data class GuideData(
  val rows: List<GuideRow>,
  val ticks: List<GuideTick>,
  val dayLabel: String,
  val nowLabel: String,
  val startsAt: Long,
  val minutes: Double,
  val scale: Float,
  val row: Float,
  val rail: Float,
  val ruler: Float,
  val now: Double,
  val style: GuideStyle,
  val loadedRanges: List<GuideTimeRange>?,
  val delivery: Int = 0,
  val delta: GuideRowDelta? = null,
  val clockCopy: GuideClockCopy? = null,
  val clockAt: Double? = null,
  val lineupGeneration: Long = 0,
  val travelStartAt: Long? = null,
  val travelEndAt: Long? = null,
  val days: List<GuideCalendarDay> = emptyList(),
  val nameMotion: Boolean = false,
) {
  /** The day at the left edge. A guide standing at now is on today, although shortly after
   * midnight its left edge is still yesterday (`guideViewportMinute` in viewport-day.ts). */
  fun dayAt(left: Double): GuideCalendarDay? {
    val at = startsAt + (if (now >= left && now <= left + 95) now else left) * 60_000
    for (i in days.lastIndex downTo 0) if (at >= days[i].at) return days[i]
    return null
  }
  val listingMinute get() = clockAt?.let { (it - startsAt) / 60_000.0 } ?: now
}

internal fun decodeLineup(json: String): GuideLineup = decodeLineup(JSONArray(json))

internal fun decodeLineup(raw: JSONArray): GuideLineup = GuideLineup(raw.objects().map {
  val name = it.text("name")
  GuideChannel(it.getString("id"), name, it.text("number"), it.text("logo"),
    it.text("group"), it.optBoolean("favourite"), name.take(2).uppercase(Locale.getDefault()), it.text("failing"))
})

internal fun decodeData(json: String): GuideData = decodeData(JSONObject(json))

internal fun decodeData(raw: JSONObject): GuideData {
  val startsAt = raw.getLong("startsAt")
  val scale = raw.dp("scale", 4f).coerceAtLeast(0.01f)
  val drawings = raw.optJSONArray("drawings").objects().associateBy { it.getString("channelId") }
  val chrome = raw.child("chrome")
  val options = raw.child("android")
  val extra = options.child("colours")
  val sample = raw.optJSONObject("drawingStyle") ?: drawings.values.firstOrNull() ?: JSONObject()
  val drawing = sample.child("colours")
  val colours = GuideColours(
    background = chrome.colour("background"), surface = chrome.colour("surface"),
    rail = chrome.colour("rail"), railOn = chrome.colour("railOn"), separator = chrome.colour("separator"),
    hourLine = extra.colour("hourLine"), halfLine = extra.colour("halfLine"),
    logo = chrome.colour("logo"), ink = chrome.colour("ink"), secondary = chrome.colour("secondary"),
    accent = chrome.colour("accent"), now = extra.colour("nowLine"), ruler = extra.colour("ruler"),
    cell = extra.colour("cell"), selected = extra.colour("selected"), track = extra.colour("track"),
    nowPill = extra.colour("nowPill"), nowInk = extra.colour("nowInk"), edge = extra.colour("edge"),
    edgeStrong = extra.colour("edgeStrong"), live = drawing.colour("live"), fill = drawing.colour("fill"),
    programmeInk = drawing.colour("ink", chrome.colour("ink")),
    programmeLiveInk = drawing.colour("accent", chrome.colour("ink")),
    programmeSecondary = drawing.colour("secondary", chrome.colour("secondary")),
  )
  val touch = raw.child("touch")
  val identity = touch.optJSONObject("identity")?.let {
    GuideChannelIdentity(it.dp("logoWidth", 58f), it.dp("logoHeight", 36f), it.dp("inset", 12f),
      it.dp("gap", 8f))
  }
  val landscapeCell = touch.optJSONObject("landscapeCell")?.let {
    GuideLandscapeCell(it.dp("top", 5f), it.dp("height", 0f), it.dp("title", 0f),
      it.dp("detail", 0f), it.dp("gap", 2f), it.dp("edge", 2f))
  }
  val failures = raw.child("channelFailures")
  val channelFailures = failures.keys().asSequence().associateWith { key ->
    val status = failures.child(key)
    val pill = status.child("pill")
    val label = status.text("label")
    val sign = status.text("sign")
    val fill = status.colour("fill")
    GuideChannelFailure(label, status.optString("text").ifEmpty { "$sign $label" }, sign, fill, status.colour("ink"),
      status.colour("railInk", fill), status.colour("railOnInk", fill),
      status.dp("minSize", 12f), status.dp("tileFraction", 1f / 3f), status.dp("inset", 3f),
      pill.dp("size", 9f), pill.optInt("weight", 750), pill.dp("paddingX", 7f), pill.dp("paddingY", 2f), pill.dp("radius", 6f))
  }
  val style = GuideStyle(colours, options.optBoolean("small"), options.dp("radius", 8f),
    options.dp("logoRadius", 8f), options.text("font"), options.text("mediumFont"), options.text("boldFont"),
    sample.text("font"), options.text("font"), sample.dp("titleSize", 18.2f), sample.dp("detailSize", 15.6f),
    raw.text("emptyLabel"), options.text("watch"), identity,
    raw.optJSONObject("logoStar")?.let(::guideLogoStar), raw.text("favouriteLabel"),
    sample.text("reminderIcon"), sample.text("reminderLabel"), touch.optBoolean("landscapeRows"), landscapeCell, channelFailures)
  val rows = raw.optJSONArray("rows").objects().map { row ->
    val id = row.getString("id")
    val rail = row.child("android")
    val drawingRow = drawings[id]
    val from = (drawingRow?.optDouble("originX", 0.0) ?: 0.0) / scale
    val to = from + (drawingRow?.optDouble("width", 0.0) ?: 0.0) / scale
    val labels = drawingRow?.optJSONArray("cells").objects().associateBy { it.getString("id") }
    val cells = row.optJSONArray("cells").objects().mapNotNull { cell ->
      val at = cell.getDouble("at")
      val span = cell.getDouble("span")
      if (!at.isFinite() || !span.isFinite() || span <= 0) return@mapNotNull null
      val label = labels[cell.getString("id")] ?: JSONObject()
      val flags = label.child("android")
      val tone = label.colour("tone")
      val opacity = if (flags.optBoolean("dimTone")) 0.5f else 0.9f
      val clock = label.optJSONObject("clock")?.let {
        GuideCellClock(it.text("name"), it.text("startLabel"), it.text("endLabel"), it.text("episode"),
          it.optDouble("replayUntil").takeIf(Double::isFinite), it.optBoolean("details"))
      }
      val dimmedTone = if (clock == null) (tone and 0xffffff) or (((tone ushr 24) * opacity).toInt() shl 24) else tone
      GuideCell(at, at + span, flags.optString("title", cell.text("name")), label.text("detail"), flags.text("label"),
        dimmedTone, label.optBoolean("airing"), flags.optBoolean("replay"),
        flags.optString("recording", cell.text("recording")), cell.getString("id"), clock,
        label.optBoolean("reminder", cell.optBoolean("reminder")))
    }.sortedBy { it.start }
    GuideRow(id, startsAt, from, to, row.optBoolean("loaded"), rail.optBoolean("listed"), rail.optBoolean("unavailable"),
      rail.optBoolean("favourite"), rail.text("group"), if (rail.isNull("progress")) null else rail.dp("progress", 0f),
      GuideIntervals(cells), row.optJSONArray("coverage").objects().map {
        GuideTimeRange(it.getDouble("from"), it.getDouble("to"))
      })
  }
  val naturalCorner = raw.optBoolean("naturalCorner")
  fun cornerLabel(value: String) = if (naturalCorner) value else value.uppercase(Locale.getDefault())
  return GuideData(rows, raw.optJSONArray("ticks").objects().map {
    GuideTick(it.getDouble("minute"), it.text("label"), it.optBoolean("hour"))
  }.sortedBy { it.minute }, cornerLabel(raw.text("dayLabel")), raw.text("nowLabel"), startsAt,
    raw.getDouble("minutes").coerceAtLeast(1.0), scale,
    raw.dp("row", 96f).coerceAtLeast(1f), raw.dp("rail", 320f), options.dp("ruler", 44f),
    raw.optDouble("now", -1.0), style, raw.optJSONArray("loadedRanges")?.objects()?.map {
      GuideTimeRange(it.getDouble("from"), it.getDouble("to"))
    }, raw.optInt("delivery"), raw.optJSONObject("rowDelta")?.let {
      val keep = it.getJSONObject("keep")
      GuideRowDelta(it.getInt("base"), keep.keys().asSequence().associateWith { id -> keep.getInt(id) })
    }, raw.optJSONObject("androidClock")?.let {
      GuideClockCopy(it.getString("locale"), it.getString("minutesLeft"), it.getString("watchChannel"))
    }, raw.optDouble("clockAt").takeIf(Double::isFinite), raw.optLong("lineup"),
    raw.optLong("travelStartAt").takeIf { it > 0L }, raw.optLong("travelEndAt").takeIf { it > 0L },
    raw.optJSONArray("days").objects().map {
      GuideCalendarDay(it.getInt("offset"), it.getDouble("at"), cornerLabel(it.text("label")),
        cornerLabel(it.optString("shortLabel", it.text("label"))))
    }, raw.optBoolean("nameMotion"))
}

/** Retain nearby rows for reversals without holding every channel previously visited. */
internal fun <T> trimGuideRows(rows: MutableMap<String, T>, value: GuideData, lineup: GuideLineup) {
  val delta = value.delta ?: return
  val positions = (delta.keep.keys.asSequence() + value.rows.asSequence().map { it.id }).mapNotNull(lineup.index::get)
  var first = Int.MAX_VALUE
  var last = -1
  for (at in positions) {
    first = minOf(first, at)
    last = maxOf(last, at)
  }
  if (last < 0) return
  rows.keys.retainAll { id -> lineup.index[id]?.let { it >= first - 72 && it <= last + 72 } == true }
}

private fun JSONArray?.objects(): List<JSONObject> =
  if (this == null) emptyList() else List(length()) { getJSONObject(it) }

private fun JSONObject.text(name: String): String = if (isNull(name)) "" else optString(name)
private fun JSONObject.child(name: String): JSONObject = optJSONObject(name) ?: JSONObject()
private fun JSONObject.dp(name: String, fallback: Float): Float = optDouble(name, fallback.toDouble()).toFloat()
private fun JSONObject.colour(name: String, fallback: Int = 0): Int = optLong(name, fallback.toLong()).toInt()

private val parser = Executors.newFixedThreadPool(2)
private val main = Handler(Looper.getMainLooper())

/** One running decode and one replaceable input per prop, independent of the bridge and UI. */
internal class GuideDecoder<T>(
  private val decode: (String) -> T,
  private val applyCompleted: Boolean,
  private val apply: (T) -> Unit,
) {
  constructor(decode: (String) -> T, apply: (T) -> Unit) : this(decode, false, apply)

  private data class Input(val generation: Long, val json: String)

  private var generation = 0L // UI thread only.
  private var cancelledThrough = 0L
  private val pending = AtomicReference<Input>()
  private val running = AtomicBoolean()

  fun submit(json: String) {
    pending.set(Input(++generation, json))
    schedule()
  }

  fun cancel() {
    cancelledThrough = ++generation
    pending.set(null)
  }

  private fun schedule() {
    if (!running.compareAndSet(false, true)) return
    parser.execute {
      try {
        while (true) {
          val input = pending.getAndSet(null) ?: break
          try {
            val value = decode(input.json)
            main.post {
              if (guideDecodeCanApply(input.generation, generation, cancelledThrough, applyCompleted)) apply(value)
            }
          } catch (error: Exception) {
            Log.w("VelaGuide", "Invalid guide JSON (${error.javaClass.simpleName})")
          }
        }
      } finally {
        running.set(false)
        if (pending.get() != null) schedule()
      }
    }
  }
}
