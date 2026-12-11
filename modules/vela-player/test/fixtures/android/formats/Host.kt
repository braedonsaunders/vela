package app.ether.vela.player

internal object PlayerCapabilities {
  fun decoderKind(name: String?): Pair<Boolean, Boolean>? = null
}
internal data class AudioRouteFacts(val route: String, val maxChannels: Int, val maxSampleRate: Int?)
internal object AudioRoute {
  fun passthroughToken(encoding: Int): String? = error("Audio was not configured in the format probe")
}
