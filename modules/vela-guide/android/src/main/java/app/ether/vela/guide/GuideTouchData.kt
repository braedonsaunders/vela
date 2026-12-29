package app.ether.vela.guide

import org.json.JSONObject

internal data class GuideTouchLineup(val generation: Long, val value: GuideLineup)

internal data class GuideTouchFacts(
  val now: String,
  val next: String,
  val remaining: String,
  val watch: String,
  val progress: Float,
  val airing: Boolean,
  val favourite: Boolean,
)

internal data class GuideTouchData(
  val generation: Long,
  val lineup: Long,
  val grid: GuideData,
  val list: Boolean,
  val phone: Boolean,
  val fixedPreview: Boolean,
  val topInToolbar: Boolean,
  val compactHeader: Boolean,
  val compactRows: Boolean,
  val earlier: String,
  val later: String,
  val previewAction: String,
  val watchAction: String,
  val previewPlaying: String,
  val previewReserve: Float,
  val wideRunway: Boolean,
  val groupSwipe: Boolean,
  val reduceMotion: Boolean,
  val fontScale: Float,
  val bottom: Float,
  val left: Float,
  val right: Float,
  val controlRadius: Float,
  val popover: Int,
  val top: String,
  val details: String,
  val guide: String,
  val count: String,
  val facts: Map<String, GuideTouchFacts>,
)

internal fun decodeTouchLineup(json: String): GuideTouchLineup {
  val raw = JSONObject(json)
  return GuideTouchLineup(raw.getLong("generation"), decodeLineup(raw.getJSONArray("channels")))
}

internal fun decodeTouchData(json: String): GuideTouchData {
  val raw = JSONObject(json)
  val touch = raw.getJSONObject("touch")
  val labels = touch.getJSONObject("labels")
  val colours = touch.getJSONObject("colours")
  val fontScale = touch.optDouble("fontScale", 1.0).toFloat()
  val list = touch.optBoolean("nowList")
  val compactRows = touch.optBoolean("compactRows")
  val activation = touch.optJSONObject("activation")
  val facts = HashMap<String, GuideTouchFacts>()
  val items = touch.getJSONArray("rows")
  for (i in 0 until items.length()) {
    val item = items.getJSONObject(i)
    facts[item.getString("id")] = GuideTouchFacts(item.optString("now"), item.optString("next"),
      item.optString("remaining"), item.optString("watch"), item.optDouble("progress", 0.0).toFloat(),
      item.optBoolean("airing"), item.optBoolean("favourite"))
  }
  val grid = decodeData(raw)
  return GuideTouchData(raw.getLong("generation"), raw.getLong("lineup"),
    grid.copy(loadedRanges = grid.loadedRanges?.let(::guideTouchListingRanges),
      row = if (list && !compactRows) grid.row + maxOf(0f, fontScale - 1f) * 52 else grid.row,
      ruler = if (list) 0f else grid.ruler + maxOf(0f, fontScale - 1f) * 14),
    list, touch.optBoolean("phone"), touch.optBoolean("fixedPreview"),
    touch.optBoolean("topInToolbar"), touch.optBoolean("compactHeader"), compactRows,
    labels.optString("earlier"), labels.optString("later"),
    activation?.optString("preview").orEmpty(), activation?.optString("watch").orEmpty(),
    activation?.optString("playing").orEmpty(), touch.optDouble("reserve", 0.0).toFloat(), !list && !touch.optBoolean("small", true),
    touch.optBoolean("groupSwipe"), touch.optBoolean("reduceMotion"),
    fontScale, touch.optDouble("bottom", 0.0).toFloat(), touch.optDouble("leading", 0.0).toFloat(),
    touch.optDouble("trailing", 0.0).toFloat(), touch.optDouble("controlRadius", 8.0).toFloat(),
    colours.optLong("popover").toInt(), labels.optString("top"), labels.optString("details"),
    labels.optString("guide"), touch.optString("count"), facts)
}
