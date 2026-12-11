package app.ether.vela.player

// Supply engine facts without constructing an Android AudioTrack or Media3 decoder.
internal class PlaybackFormatFacts {
  val video: Map<String, Any>? = null
  val frameRate: Double? = null
  val route: Route? = null
  val passthrough = false
  var delivery: String? = null

  class Route(val passthrough: List<String>)
  fun snapshot(display: Map<String, Any>): Map<String, Any?> =
    mapOf("videoOut" to display, "audioOut" to delivery?.let { mapOf("delivery" to it) })
}
