package app.ether.vela.player

internal data class TunneledAudio(val mime: String, val passthrough: Boolean) {
  val key get() = "$mime|${if (passthrough) "passthrough" else "decoded"}"

  companion object {
    fun fromKey(key: String): TunneledAudio? {
      val mime = key.substringBefore('|')
      return when (key.substringAfter('|', "")) {
        "passthrough" -> TunneledAudio(mime, true)
        "decoded" -> TunneledAudio(mime, false)
        else -> null
      }
    }
  }
}

/**
 * Android force-stop and process reclamation look like crashes. Require two interrupted
 * startups unless the audio matches the reported tunneled Dolby passthrough failure.
 * Non-tunneled starts leave no marker. Stable tunneled playback clears the count for its key.
 */
internal class TunneledStartupPolicy private constructor(val counts: Map<TunneledAudio, Int>) {
  fun count(audio: TunneledAudio) = counts[audio] ?: 0

  fun stable(audio: TunneledAudio) = TunneledStartupPolicy(counts - audio)

  fun canTunnel(audio: TunneledAudio) = count(audio) < audio.interruptionLimit

  fun preferPcm(mime: String): Boolean {
    val encoded = TunneledAudio(mime, passthrough = true)
    return encoded.interruptionLimit == 1 && !canTunnel(encoded)
  }

  companion object {
    fun restore(
      storedVersion: String?,
      currentVersion: String,
      counts: Map<TunneledAudio, Int>,
      interrupted: Collection<TunneledAudio>,
    ): TunneledStartupPolicy {
      if (storedVersion != currentVersion) return TunneledStartupPolicy(emptyMap())
      val restored = counts.toMutableMap()
      for (audio in interrupted.distinct()) {
        val prior = (restored[audio] ?: 0).coerceIn(0, audio.interruptionLimit)
        restored[audio] = minOf(prior + 1, audio.interruptionLimit)
      }
      return TunneledStartupPolicy(restored)
    }
  }
}

private val TunneledAudio.interruptionLimit: Int
  get() = if (passthrough && mime in dolbyPassthroughMimes) 1 else 2

private val dolbyPassthroughMimes = setOf("audio/ac3", "audio/eac3", "audio/eac3-joc")

/** One startup window per selection. The marker survives pauses, stalls and seeks during startup. */
internal class TunneledStartup(
  private val persist: (TunneledAudio?) -> Boolean,
  private val complete: (TunneledAudio) -> Boolean,
) {
  private var audio: TunneledAudio? = null
  private var armed = false
  private var sincePositionMs: Long? = null

  fun select(selected: TunneledAudio): Boolean {
    if (selected == audio) return true
    if (!persist(selected)) return false
    audio = selected
    armed = true
    sincePositionMs = null
    return true
  }

  fun sample(selected: TunneledAudio, hasFrame: Boolean, playing: Boolean, positionMs: Long): Boolean {
    if (!armed || selected != audio) return false
    if (!hasFrame || !playing) {
      interrupted()
      return false
    }
    val start = sincePositionMs
    if (start == null || positionMs < start) sincePositionMs = positionMs
    else if (positionMs - start >= STABLE_PLAYBACK_MS && complete(selected)) {
      armed = false
      return true
    }
    return false
  }

  fun interrupted() { sincePositionMs = null }

  fun finish() {
    if (armed) persist(null)
    audio = null
    armed = false
    interrupted()
  }

  companion object {
    // Measure from the first frame, so even the reported 21-second zero-frame startup stays armed.
    const val STABLE_PLAYBACK_MS = 10_000L
  }
}
