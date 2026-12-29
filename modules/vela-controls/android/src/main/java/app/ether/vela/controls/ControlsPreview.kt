package app.ether.vela.controls

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.Drawable
import com.bumptech.glide.Glide
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import org.json.JSONObject

internal class ControlsPreview(private val context: Context, private val redraw: () -> Unit) {
  data class Frame(val request: Int, val session: String, val source: Int, val uri: String,
    val columns: Int, val rows: Int, val column: Int, val row: Int, val width: Int, val height: Int) {
    companion object {
      fun decode(payload: String): Frame {
        val data = JSONObject(payload)
        return Frame(data.getInt("request"), data.getString("session"), data.getInt("source"),
          data.getString("uri"), data.getInt("columns"), data.getInt("rows"), data.getInt("column"),
          data.getInt("row"), data.getInt("width"), data.getInt("height"))
      }
    }
  }

  private var request: CustomTarget<Bitmap>? = null
  private var bitmap: Bitmap? = null
  private var shown: Frame? = null
  private var drawWidth = 0f
  private var drawHeight = 0f

  fun show(frame: Frame, width: Int) {
    if (frame == shown || width <= 0 || frame.width <= 0 || frame.height <= 0 ||
      frame.columns !in 1..64 || frame.rows !in 1..64 || !frame.uri.startsWith("data:image/")) return
    clear()
    shown = frame
    drawWidth = width.toFloat()
    drawHeight = drawWidth * frame.height / frame.width
    val target = object : CustomTarget<Bitmap>(minOf(4096, width * frame.columns), minOf(4096, drawHeight.toInt() * frame.rows).coerceAtLeast(1)) {
      override fun onResourceReady(resource: Bitmap, transition: Transition<in Bitmap>?) {
        if (this@ControlsPreview.request === this) {
          bitmap = resource
          redraw()
        }
      }
      override fun onLoadCleared(placeholder: Drawable?) {
        if (this@ControlsPreview.request === this) bitmap = null
      }
    }
    request = target
    Glide.with(context).asBitmap().load(frame.uri).into(target)
  }

  fun clear() {
    request?.let { Glide.with(context).clear(it) }
    request = null
    bitmap = null
    shown = null
  }

  fun draw(canvas: Canvas, head: Float, bottom: Float, width: Float, source: Rect, dest: RectF, paint: Paint) {
    val picture = bitmap ?: return
    val frame = shown ?: return
    source.set(frame.column * picture.width / frame.columns, frame.row * picture.height / frame.rows,
      (frame.column + 1) * picture.width / frame.columns, (frame.row + 1) * picture.height / frame.rows)
    val scale = minOf(1f, width / drawWidth)
    val displayed = drawWidth * scale
    val left = (head - displayed / 2).coerceIn(0f, width - displayed)
    dest.set(left, bottom - drawHeight * scale, left + displayed, bottom)
    paint.isFilterBitmap = true
    canvas.drawBitmap(picture, source, dest, paint)
  }
}
