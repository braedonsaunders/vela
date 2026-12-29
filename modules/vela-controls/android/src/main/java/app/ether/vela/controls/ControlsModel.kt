package app.ether.vela.controls

import org.json.JSONObject

internal data class ControlsModel(
  val generation: Int,
  val session: String,
  val source: Int,
  val label: String,
  val back: Double,
  val forward: Double,
  val marks: DoubleArray,
  val segments: Array<Segment>,
  val live: Boolean,
  val liveLabel: String,
  val livePrefix: String,
  val endsAt: String,
  val wallOffset: Double,
  val liveColor: Int,
  val barThickness: Float,
  val focusThickness: Float,
  val halo: Int,
  val previewWidth: Float,
  val popover: Int,
  val font: String,
  val fontSize: Float,
  val trackHeight: Float,
  val labelHeight: Float,
  val thumbRadius: Float,
  val strong: Int,
  val track: Int,
  val ink: Int,
  val secondary: Int,
  val accent: Int,
  val page: Int,
) {
  data class Segment(val start: Double, val end: Double, val color: Int)

  companion object {
    fun decode(payload: String): ControlsModel {
      val envelope = JSONObject(payload)
      val body = JSONObject(envelope.getString("body"))
      val marks = body.getJSONArray("marks")
      val segments = body.getJSONArray("segments")
      return ControlsModel(envelope.getInt("generation"), body.getString("session"), body.getInt("source"),
        body.getString("label"), body.getDouble("back"), body.getDouble("forward"),
        DoubleArray(marks.length()) { marks.getDouble(it) },
        Array(segments.length()) { index ->
          val segment = segments.getJSONArray(index)
          Segment(segment.getDouble(0), segment.getDouble(1), segment.getLong(2).toInt())
        }, body.getBoolean("live"), body.getString("liveLabel"), body.getString("livePrefix"),
        body.getString("endsAt"), body.getDouble("wallOffset"),
        body.getLong("liveColor").toInt(), body.getDouble("barThickness").toFloat(),
        body.getDouble("focusThickness").toFloat(), body.getLong("halo").toInt(),
        body.getDouble("previewWidth").toFloat(), body.getLong("popover").toInt(), body.optString("font"),
        body.getDouble("fontSize").toFloat(), body.getDouble("trackHeight").toFloat(),
        body.getDouble("labelHeight").toFloat(), body.getDouble("thumbRadius").toFloat(),
        body.getLong("strong").toInt(), body.getLong("track").toInt(), body.getLong("ink").toInt(),
        body.getLong("secondary").toInt(), body.getLong("accent").toInt(), body.getLong("page").toInt())
    }
  }
}
