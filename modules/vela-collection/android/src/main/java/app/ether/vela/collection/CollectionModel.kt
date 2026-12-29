package app.ether.vela.collection

import org.json.JSONArray
import org.json.JSONObject

internal inline fun <T> JSONArray.mapEntries(transform: (Int) -> T): List<T> =
  List(length(), transform)

internal data class Draw(
  val parent: Int, val kind: String, val style: JSONObject, val text: String,
  val lines: Int, val uri: String, val fit: String, val inset: Float, val headers: JSONObject?,
  val fallback: List<Draw>, val paths: List<String>, val viewBox: String, val stroke: Boolean,
  val evenOdd: Boolean,
) {
  companion object {
    fun read(list: JSONArray?): List<Draw> = list?.mapEntries { index ->
      val item = list.getJSONObject(index)
      Draw(item.getInt("parent"), item.getString("kind"), item.getJSONObject("style"),
        item.optString("text"), item.optInt("lines", Int.MAX_VALUE).coerceAtLeast(1),
        item.optString("uri"), item.optString("fit", "cover"), item.optDouble("inset", 0.0).toFloat(),
        item.optJSONObject("headers"), read(item.optJSONArray("fallback")),
        item.optJSONArray("paths")?.let { paths -> paths.mapEntries(paths::getString) }.orEmpty(),
        item.optString("viewBox", "0 0 24 24"), item.optBoolean("stroke"), item.optString("fillRule") == "evenodd")
    }.orEmpty()
  }
}

internal data class Card(
  val id: String, val label: String, val testId: String, val rest: List<Draw>, val focused: List<Draw>?,
) {
  constructor(value: JSONObject) : this(value.getString("id"), value.getString("label"), value.optString("testId"),
    Draw.read(value.getJSONArray("rest")), value.optJSONArray("focused")?.let { Draw.read(it) })
}

internal fun JSONObject.float(key: String, fallback: Float = 0f): Float = optDouble(key, fallback.toDouble()).toFloat()

internal data class Track(val width: Float, val height: Float)

internal data class Lane(
  val id: String, val total: Int, val cardWidth: Float, val cardHeight: Float,
  val columnGap: Float, val rowGap: Float, val columns: Int, val leading: Float, val trailing: Float,
  val heading: JSONObject?, val tracks: List<Track>?, val align: String, val available: Int?,
) {
  val itemCount get() = available?.coerceIn(0, total) ?: total

  constructor(value: JSONObject) : this(value.getString("id"), value.getInt("total").coerceAtLeast(0),
    value.float("cardWidth"), value.float("cardHeight"), value.float("columnGap"), value.float("rowGap"),
    value.optInt("columns", 1).coerceAtLeast(1), value.float("leading"), value.float("trailing"),
    value.optJSONObject("heading"), value.optJSONArray("tracks")?.let { tracks ->
      tracks.mapEntries { index ->
        val track = tracks.getJSONObject(index)
        Track(track.float("width"), track.float("height"))
      }
    }, value.optString("align"), if (value.has("available")) value.optInt("available") else null)
}

internal data class CollectionLayout(
  val generation: Int, val rows: Boolean, val horizontal: Boolean, val pager: Boolean, val lanes: List<Lane>, val placeholder: JSONObject,
  val rtl: Boolean, val reduceMotion: Boolean, val insetTop: Float, val insetBottom: Float, val letterExit: Boolean,
) {
  constructor(value: JSONObject) : this(value.getInt("generation"), value.getString("mode") == "rows",
    value.optBoolean("horizontal"), value.optBoolean("pager"), value.getJSONArray("lanes").let { list -> list.mapEntries { Lane(list.getJSONObject(it)) } },
    value.getJSONObject("placeholder"), value.optBoolean("rtl"), value.optBoolean("reduceMotion"), value.float("insetTop"), value.float("insetBottom"), value.optBoolean("letterExit"))
}

internal data class Page(val lane: String, val start: Int, val cards: List<Card?>) {
  constructor(value: JSONObject) : this(value.getString("lane"), value.getInt("start"), value.getJSONArray("cards")
    .let { list -> list.mapEntries { list.optJSONObject(it)?.let(::Card) } })
}

internal data class Patch(val generation: Int, val sequence: Int, val pages: List<Page>) {
  constructor(value: JSONObject) : this(value.getInt("generation"), value.getInt("sequence"),
    value.getJSONArray("pages").let { list -> list.mapEntries { Page(list.getJSONObject(it)) } })
}
