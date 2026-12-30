package app.ether.vela.guide

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface

internal data class GuideChannelFailure(
  val label: String, val sign: String, val fill: Int, val ink: Int,
  val size: Float, val inset: Float,
) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = Typeface.DEFAULT_BOLD
    textSize = 9f
    textAlign = Paint.Align.CENTER
    strokeWidth = 1f
  }

  fun draw(canvas: Canvas, left: Float, top: Float, width: Float, mirrored: Boolean) {
    val radius = size / 2f
    val x = left + if (mirrored) width - inset - radius else inset + radius
    val y = top + inset + radius
    paint.color = fill
    canvas.drawCircle(x, y, radius - .5f, paint)
    paint.color = ink
    paint.style = Paint.Style.STROKE
    canvas.drawCircle(x, y, radius - .5f, paint)
    paint.style = Paint.Style.FILL
    val save = canvas.save()
    if (mirrored) canvas.scale(-1f, 1f, x, y)
    canvas.drawText(sign, x, y - (paint.ascent() + paint.descent()) / 2f, paint)
    canvas.restoreToCount(save)
  }
}
