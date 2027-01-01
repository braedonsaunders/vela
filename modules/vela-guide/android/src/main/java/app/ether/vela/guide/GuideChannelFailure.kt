package app.ether.vela.guide

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface

internal data class GuideChannelFailure(
  val label: String, val text: String, val sign: String, val fill: Int, val ink: Int,
  val railInk: Int, val railOnInk: Int, val minSize: Float, val tileFraction: Float, val inset: Float,
  val pillSize: Float, val pillWeight: Int, val pillPaddingX: Float, val pillPaddingY: Float, val pillRadius: Float,
) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = Typeface.DEFAULT_BOLD
    textAlign = Paint.Align.CENTER
    strokeWidth = 1f
  }

  fun draw(canvas: Canvas, left: Float, top: Float, width: Float, height: Float, mirrored: Boolean) {
    val size = maxOf(minSize, height * tileFraction)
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
    paint.textSize = size * .75f
    canvas.drawText(sign, x, y - (paint.ascent() + paint.descent()) / 2f, paint)
    canvas.restoreToCount(save)
  }
}
