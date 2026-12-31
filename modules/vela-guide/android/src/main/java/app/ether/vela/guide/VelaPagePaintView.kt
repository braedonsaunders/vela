package app.ether.vela.guide

import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Compose one opaque image off the UI thread from an Expo Image reference. */
class VelaPagePaintView(context: Context, private val contextScope: AppContext) : ExpoView(context, contextScope) {
  private val imagePaint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val fillPaint = Paint()
  private val destination = RectF()
  private var spec: ArtworkPaint? = null
  private var submitted: Input? = null
  private var pending: Job? = null
  private var bitmap: Bitmap? = null
  var artwork: Drawable? = null

  private data class Input(val spec: ArtworkPaint, val source: Drawable, val width: Int, val height: Int)

  init { setWillNotDraw(false) }

  fun setPaint(json: String) {
    if (spec?.key == json) return
    spec = runCatching { ArtworkPaint(json, JSONObject(json), resources.displayMetrics.density) }.getOrNull()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    refresh()
  }

  override fun onDetachedFromWindow() {
    pending?.cancel()
    pending = null
    submitted = null
    bitmap = null
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    destination.set(0f, 0f, w.toFloat(), h.toFloat())
    refresh()
  }

  fun refresh() {
    val paint = spec
    val source = artwork
    val next = if (paint != null && source != null && width > 0 && height > 0 && isAttachedToWindow) {
      Input(paint, source, max(1, width / 2), max(1, height / 2))
    } else null
    if (submitted == next) {
      if (next == null) invalidate()
      return
    }
    submitted = next
    pending?.cancel()
    bitmap = null
    invalidate()
    if (next == null) return
    pending = contextScope.backgroundCoroutineScope.launch(Dispatchers.Default) {
      val result = runCatching { next.spec.render(next.source, next.width, next.height) }.getOrNull()
      withContext(Dispatchers.Main) {
        bitmap = result
        invalidate()
      }
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val image = bitmap
    if (image == null || !canvas.isHardwareAccelerated && Build.VERSION.SDK_INT >= 26 && image.config == Bitmap.Config.HARDWARE) {
      fillPaint.color = spec?.fill ?: Color.BLACK
      canvas.drawRect(destination, fillPaint)
    } else {
      canvas.drawBitmap(image, null, destination, imagePaint)
    }
  }
}

private class ArtworkPaint(val key: String, private val configuration: JSONObject, private val density: Float) {
  val fill: Int = configuration.getInt("fill") or Color.BLACK

  fun render(source: Drawable, width: Int, height: Int): Bitmap {
    val result = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    result.eraseColor(fill)
    val canvas = Canvas(result)
    val paint = Paint(Paint.DITHER_FLAG or Paint.FILTER_BITMAP_FLAG)
    val layers = configuration.getJSONArray("layers")
    for (index in 0 until layers.length()) {
      val layer = layers.getJSONObject(index)
      val bounds = layer.optJSONArray("bounds")?.rect(width, height) ?: RectF(0f, 0f, width.toFloat(), height.toFloat())
      if (layer.optBoolean("image")) {
        drawArtwork(canvas, paint, layer, bounds, source)
      } else {
        paint.shader = shader(layer, width, height)
        canvas.drawRect(bounds, paint)
        paint.shader = null
      }
    }
    result.setHasAlpha(false)
    // Uploaded to the GPU here, off the UI and render threads: drawing the software copy uploads it
    // in the middle of a frame, once for every programme a held key passes.
    val uploaded = if (Build.VERSION.SDK_INT >= 28) runCatching { result.copy(Bitmap.Config.HARDWARE, false) }.getOrNull() else null
    if (uploaded == null) return result
    result.recycle()
    return uploaded
  }

  private fun drawArtwork(canvas: Canvas, paint: Paint, layer: JSONObject, bounds: RectF, source: Drawable) {
    val inset = (layer.optDouble("inset", 0.0) * density / 2).toFloat()
    bounds.inset(inset, inset)
    if (bounds.isEmpty) return
    val decoded = (source as? BitmapDrawable)?.bitmap
    val original = if (Build.VERSION.SDK_INT >= 26 && decoded?.config == Bitmap.Config.HARDWARE) {
      decoded.copy(Bitmap.Config.ARGB_8888, false)
    } else decoded
    val frame = if (original == null) source.constantState?.newDrawable()?.mutate() ?: return else null
    val sourceWidth = original?.width ?: frame?.intrinsicWidth?.takeIf { it > 0 } ?: bounds.width().roundToInt().coerceAtLeast(1)
    val sourceHeight = original?.height ?: frame?.intrinsicHeight?.takeIf { it > 0 } ?: bounds.height().roundToInt().coerceAtLeast(1)
    val xScale = bounds.width() / sourceWidth
    val yScale = bounds.height() / sourceHeight
    val scale = if (layer.optString("fit") == "contain") min(xScale, yScale) else max(xScale, yScale)
    val halfWidth = sourceWidth * scale / 2
    val halfHeight = sourceHeight * scale / 2
    val box = RectF(bounds.centerX() - halfWidth, bounds.centerY() - halfHeight,
      bounds.centerX() + halfWidth, bounds.centerY() + halfHeight)
    val opacity = (255 * layer.optDouble("opacity", 1.0)).roundToInt().coerceIn(0, 255)
    canvas.save()
    canvas.clipRect(bounds)
    if (original != null) {
      paint.alpha = opacity
      canvas.drawBitmap(original, null, box, paint)
      paint.alpha = 255
    } else if (frame != null) {
      frame.alpha = opacity
      frame.setBounds(box.left.roundToInt(), box.top.roundToInt(), box.right.roundToInt(), box.bottom.roundToInt())
      frame.draw(canvas)
    }
    canvas.restore()
  }

  private fun shader(layer: JSONObject, width: Int, height: Int): Shader {
    val colors = layer.getJSONArray("colors")
    val stops = layer.getJSONArray("stops")
    val palette = IntArray(colors.length(), colors::getInt)
    val offsets = FloatArray(stops.length()) { stops.getDouble(it).toFloat() }
    val center = layer.optJSONArray("center")
    if (center != null) {
      val radius = layer.getJSONArray("radius")
      val transform = Matrix().apply {
        setScale(radius.x(width), radius.y(height))
        postTranslate(center.x(width), center.y(height))
      }
      return RadialGradient(0f, 0f, 1f, palette, offsets, Shader.TileMode.CLAMP).apply { setLocalMatrix(transform) }
    }
    val from = layer.getJSONArray("from")
    val to = layer.getJSONArray("to")
    return LinearGradient(from.x(width), from.y(height), to.x(width), to.y(height), palette, offsets, Shader.TileMode.CLAMP)
  }

}

private fun JSONArray.x(width: Int) = (getDouble(0) * width).toFloat()
private fun JSONArray.y(height: Int) = (getDouble(1) * height).toFloat()
private fun JSONArray.rect(width: Int, height: Int) = RectF(x(width), y(height),
  (getDouble(2) * width).toFloat(), (getDouble(3) * height).toFloat())
