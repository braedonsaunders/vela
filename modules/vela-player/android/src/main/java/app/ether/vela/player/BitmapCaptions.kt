package app.ether.vela.player

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.view.View
import androidx.media3.common.text.Cue

internal object BitmapCaptionLift {
  val available: Boolean by lazy {
    try {
      System.loadLibrary("vela_caption_lift")
      true
    } catch (_: UnsatisfiedLinkError) {
      false
    }
  }
  @JvmStatic external fun apply(bounds: IntArray, width: Int, height: Int, edge: Int)
}

/** Media3 bitmap cue coordinates are fractions of the authored picture. */
internal class BitmapCaptions(context: Context) : View(context) {
  var cues: List<Cue> = emptyList()
    set(value) {
      field = value
      invalidate()
    }
  /** Surface Y where the reserved bottom band begins, expressed relative to this view. */
  var edge: Int = Int.MAX_VALUE
    set(value) {
      if (field == value) return
      field = value
      if (cues.isNotEmpty()) invalidate()
    }

  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val target = Rect()

  override fun onDraw(canvas: Canvas) {
    if (cues.isEmpty() || width <= 0 || height <= 0) return
    val bounds = IntArray(cues.size * 4)
    cues.forEachIndexed { index, cue ->
      val bitmap = requireNotNull(cue.bitmap)
      // Match Media3 SubtitlePainter's anchor offsets and pixel rounding.
      val w = Math.round(width * cue.size)
      val h = if (cue.bitmapHeight == Cue.DIMEN_UNSET) {
        Math.round(w * (bitmap.height.toFloat() / bitmap.width))
      } else {
        Math.round(height * cue.bitmapHeight)
      }
      val left = Math.round(width * cue.position - anchorOffset(cue.positionAnchor, w))
      val top = Math.round(height * cue.line - anchorOffset(cue.lineAnchor, h))
      val i = index * 4
      bounds[i] = left
      bounds[i + 1] = top
      bounds[i + 2] = left + w
      bounds[i + 3] = top + h
    }
    if (edge < height && BitmapCaptionLift.available) BitmapCaptionLift.apply(bounds, width, height, edge)
    // Preserve the bitmap's dimensions even when its authored position leaves too little
    // clearance to lift it intact.
    val save = canvas.save()
    canvas.clipRect(0, 0, width, minOf(height, edge))
    cues.forEachIndexed { index, cue ->
      val i = index * 4
      target.set(bounds[i], bounds[i + 1], bounds[i + 2], bounds[i + 3])
      canvas.drawBitmap(requireNotNull(cue.bitmap), null, target, paint)
    }
    canvas.restoreToCount(save)
  }

  private fun anchorOffset(anchor: Int, size: Int): Int = when (anchor) {
    Cue.ANCHOR_TYPE_END -> size
    Cue.ANCHOR_TYPE_MIDDLE -> size / 2
    else -> 0
  }
}
