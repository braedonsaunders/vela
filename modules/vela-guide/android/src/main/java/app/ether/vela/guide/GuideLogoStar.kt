package app.ether.vela.guide

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import org.json.JSONObject

internal data class GuideLogoStar(
  val size: Float, val inset: Float, val stroke: Float, val edge: Int, val points: List<Float>,
) {
  private val path = Path().apply {
    moveTo(points[0], points[1])
    for (i in 2 until points.size step 2) lineTo(points[i], points[i + 1])
    close()
  }
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    strokeWidth = stroke
    strokeJoin = Paint.Join.ROUND
  }

  fun draw(canvas: Canvas, left: Float, top: Float, width: Float, accent: Int, mirrored: Boolean = false) {
    val saved = canvas.save()
    canvas.translate(left + if (mirrored) inset + size else width - inset - size, top + inset)
    if (mirrored) canvas.scale(-1f, 1f)
    paint.color = edge
    paint.style = Paint.Style.STROKE
    canvas.drawPath(path, paint)
    paint.color = accent
    paint.style = Paint.Style.FILL
    canvas.drawPath(path, paint)
    canvas.restoreToCount(saved)
  }
}

internal fun guideLogoStar(raw: JSONObject): GuideLogoStar? {
  val points = raw.optJSONArray("points") ?: return null
  if (points.length() < 6 || points.length() % 2 != 0) return null
  val coordinates = List(points.length()) { points.getDouble(it).toFloat() }
  return GuideLogoStar(raw.getDouble("size").toFloat(), raw.getDouble("inset").toFloat(),
    raw.getDouble("stroke").toFloat(), raw.getLong("edge").toInt(), coordinates)
}
