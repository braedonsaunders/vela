package app.ether.vela.collection

import kotlin.math.ceil
import kotlin.math.floor

internal const val CARD_SHADOW_CACHE_BYTES = 8 * 1024 * 1024

/** All dimensions are physical pixels. Include the paint and geometry in the shared bitmap key. */
internal data class CardShadow(
  val width: Float, val height: Float, val radius: Float, val blur: Float,
  val spread: Float, val dx: Float, val dy: Float, val color: Int,
) {
  data class Raster(val left: Int, val top: Int, val width: Int, val height: Int)

  fun raster(): Raster? {
    if (width + 2 * spread <= 0f || height + 2 * spread <= 0f) return null
    // Leave room for the whole blur, including off-centre and negative-spread shadows.
    val pad = 2.0 * blur + 2
    val left = floor(dx - spread - pad)
    val top = floor(dy - spread - pad)
    val w = ceil(width + spread + dx + pad) - left
    val h = ceil(height + spread + dy + pad) - top
    if (left !in Int.MIN_VALUE.toDouble()..Int.MAX_VALUE.toDouble() ||
      top !in Int.MIN_VALUE.toDouble()..Int.MAX_VALUE.toDouble() || w < 1 || h < 1 ||
      !(w * h * 4 <= CARD_SHADOW_CACHE_BYTES)) return null
    return Raster(left.toInt(), top.toInt(), w.toInt(), h.toInt())
  }
}
