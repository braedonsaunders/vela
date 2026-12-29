package app.ether.vela.player

// Ether's mpegts family includes both 188-byte TS and Blu-ray M2TS.
// Media3 handles TS in HLS. Keep the combined family out of the original-file demux list.
internal val originalDemuxContainers = listOf("mkv", "webm", "mp4", "mov", "avi", "ogg", "flv", "mpegps")
internal val imageSubtitleWindowFormats = listOf("pgs")

/** Device facts, kept separate from Android's codec APIs so declaration policy can be tested. */
internal data class VideoDecoderFacts(
  val name: String,
  val codec: String,
  val mime: String,
  val width: Int,
  val height: Int,
  val frameRate: Double?,
  val profiles: List<Pair<Int, Int>>,
  val hdr: Set<String>,
  val hardware: Boolean = true,
) {
  val snapshot: Map<String, Any>
    get() = buildMap {
      put("name", name); put("codec", codec); put("mimeType", mime)
      put("hardware", hardware); put("maxWidth", width); put("maxHeight", height)
      frameRate?.let { put("maxFrameRateAtMaxSize", it) }
      put("profiles", profiles.map { mapOf("profile" to it.first, "level" to it.second) })
      put("hdr", hdr.toList())
    }
}

internal fun playableHdr(displayModes: List<String>, decoders: List<VideoDecoderFacts>): List<String> =
  displayModes.distinct().filter { mode -> decoders.any { it.hardware && it.hdr.contains(mode) } }

internal fun maximumVideoSize(decoders: List<VideoDecoderFacts>): Pair<Int, Int>? =
  decoders.filter { it.width > 0 && it.height > 0 }
    .maxByOrNull { it.width.toLong() * it.height }?.let { it.width to it.height }
