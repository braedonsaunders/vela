package app.ether.vela.player

internal fun encoderPacedResponse(paced: String?, ranges: String?, contentLength: String?): Boolean =
  paced?.let { it.trim() == "1" } ?: (ranges?.trim().equals("none", ignoreCase = true) && contentLength == null)

/** Time positive reads through the last byte, excluding the request wait and EOF bookkeeping. */
internal class MediaBodyTransfer(
  private val onFirstByte: (() -> Unit)? = null,
  private val onComplete: (bytes: Long, bodyMs: Double, headersMs: Double?, paced: Boolean) -> Unit,
) {
  private val openedNs = System.nanoTime()
  private var headersMs: Double? = null
  private var paced = false
  private var firstNs = 0L
  private var lastNs = 0L
  private var bytes = 0L

  fun headers(paced: Boolean = false) {
    headersMs = (System.nanoTime() - openedNs) / 1_000_000.0
    this.paced = paced
  }

  fun read(count: Int, atNs: Long = System.nanoTime()) {
    if (count <= 0) return
    if (bytes == 0L) {
      firstNs = atNs
      onFirstByte?.invoke()
    }
    lastNs = atNs
    bytes += count
  }

  fun complete() {
    onComplete(bytes, (lastNs - firstNs) / 1_000_000.0, headersMs, paced)
  }
}
