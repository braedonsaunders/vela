package app.ether.vela.collection

/** Limit outstanding grid image work, prioritising the rows most recently attached. */
internal class GridArtworkQueue<T : Any>(private val limit: Int = 4) {
  private data class Request(val row: Int, val start: () -> Unit)
  private val pending = LinkedHashMap<T, Request>()
  private val active = mutableSetOf<T>()

  fun enqueue(target: T, row: Int, start: () -> Unit) {
    pending[target] = Request(row, start)
  }

  fun finish(target: T): Boolean = pending.remove(target) != null || active.remove(target)

  fun drain() {
    while (active.size < limit) {
      val newestRow = pending.values.lastOrNull()?.row ?: return
      val (target, request) = pending.entries.first { it.value.row == newestRow }
      pending.remove(target)
      active.add(target)
      request.start()
    }
  }
}

private val etherImage = Regex("^https?://[^/?#]+/vela/v0/images/")
private val imageWidth = Regex("([?&]w=)([0-9]+)(?=&|#|$)")

/** Ether's image proxy accepts a smaller width without changing its artwork identity. */
internal fun gridArtworkURL(uri: String, pixels: Int): String {
  if (pixels <= 0 || !etherImage.containsMatchIn(uri)) return uri
  val query = uri.substringBefore('#')
  val width = imageWidth.findAll(query).toList().singleOrNull()?.groups?.get(2) ?: return uri
  val original = width.value.toIntOrNull() ?: return uri
  return if (pixels < original) uri.replaceRange(width.range, pixels.toString()) else uri
}


/** Share one small decoded size between the lookahead and the visible poster. */
internal fun gridPreviewSize(width: Int, height: Int): Pair<Int, Int>? {
  val edge = maxOf(width, height)
  if (minOf(width, height) <= 0 || edge <= 96) return null
  return maxOf(1, ((width.toLong() * 96 + edge / 2) / edge).toInt()) to
    maxOf(1, ((height.toLong() * 96 + edge / 2) / edge).toInt())
}


private val mockArtwork = Regex("^https?://[^/?#]+/vela/v0/artwork/")
private val artworkWidth = Regex("([?&]width=)([0-9]+)(?=&|#|$)")

internal fun gridPreviewURL(uri: String, pixels: Int): String {
  if (!mockArtwork.containsMatchIn(uri)) return gridArtworkURL(uri, pixels)
  val width = artworkWidth.findAll(uri.substringBefore('#')).singleOrNull()?.groups?.get(2) ?: return uri
  val original = width.value.toIntOrNull() ?: return uri
  return if (pixels in 1 until original) uri.replaceRange(width.range, pixels.toString()) else uri
}


/** The viewport and the encoded response each release a different stage. */
internal class GridPosterStages<T : Any>(private val preview: (T) -> Unit, private val full: (T) -> Unit) {
  private var requested = false
  private var settled = false
  private var source: T? = null
  private var upgraded = false

  fun request(fetch: ((T?) -> Unit) -> Unit) {
    if (requested) return
    requested = true
    fetch { value ->
      if (value != null) {
        source = value
        preview(value)
        upgrade()
      }
    }
  }

  fun setSettled(value: Boolean) {
    settled = value
    upgrade()
  }

  private fun upgrade() {
    val encoded = source ?: return
    if (!settled || upgraded) return
    upgraded = true
    full(encoded)
  }
}

internal fun sharesGridPosterTransfer(uri: String, previewUri: String): Boolean =
  uri == previewUri && (uri.startsWith("http://") || uri.startsWith("https://"))
