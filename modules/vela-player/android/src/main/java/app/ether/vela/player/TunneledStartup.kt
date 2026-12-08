package app.ether.vela.player

private fun normalizeAudioMime(mime: String) = if (mime == "audio/eac3-joc") "audio/eac3" else mime

internal data class TunneledAudio(val mime: String, val passthrough: Boolean) {
  fun normalized(): TunneledAudio {
    val family = normalizeAudioMime(mime)
    return if (family == mime) this else copy(mime = family)
  }

  fun matches(sampleMime: String?) = mime == sampleMime?.let(::normalizeAudioMime)

  val key get() = "$mime|${if (passthrough) "passthrough" else "decoded"}"

  companion object {
    fun fromKey(key: String): TunneledAudio? {
      val mime = key.substringBefore('|')
      return when (key.substringAfter('|', "")) {
        "passthrough" -> TunneledAudio(mime, true)
        "decoded" -> TunneledAudio(mime, false)
        else -> null
      }?.normalized()
    }
  }
}

/**
 * Android force-stop and process reclamation look like crashes. Require two interrupted
 * startups unless the audio matches the reported tunneled Dolby passthrough failure.
 * Non-tunneled starts leave no marker. Stable tunneled playback clears the count for its key.
 */
internal class TunneledStartupPolicy private constructor(val counts: Map<TunneledAudio, Int>) {
  fun count(audio: TunneledAudio) = counts[audio.normalized()] ?: 0

  fun stable(audio: TunneledAudio) = TunneledStartupPolicy(counts - audio.normalized())

  fun canTunnel(audio: TunneledAudio) = count(audio) < audio.interruptionLimit

  fun preferPcm(mime: String): Boolean {
    val encoded = TunneledAudio(mime, passthrough = true).normalized()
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
      val restored = mutableMapOf<TunneledAudio, Int>()
      for ((key, count) in counts) {
        val audio = key.normalized()
        restored[audio] = maxOf(restored[audio] ?: 0, count)
      }
      for (audio in interrupted.map(TunneledAudio::normalized).distinct()) {
        val prior = (restored[audio] ?: 0).coerceIn(0, audio.interruptionLimit)
        restored[audio] = minOf(prior + 1, audio.interruptionLimit)
      }
      return TunneledStartupPolicy(restored)
    }
  }
}

private val TunneledAudio.interruptionLimit: Int
  get() = if (passthrough && normalized().mime in dolbyPassthroughMimes) 1 else 2

private val dolbyPassthroughMimes = setOf("audio/ac3", "audio/eac3")

/** Mark a foreground start while it can reach the renderers and time only playing intervals. */
internal class TunneledStartup(
  private val persist: (TunneledAudio?) -> Boolean,
  private val complete: (TunneledAudio) -> Boolean,
) {
  var audio: TunneledAudio? = null
    private set
  private var active = false
  private var armed = false
  private var stable = false
  private var playingSinceMs: Long? = null
  private var playedMs = 0L

  fun active(value: Boolean, nowMs: Long): Boolean {
    active = value
    if (!value) {
      advance(nowMs, playing = false)
      return disarm()
    }
    return arm()
  }

  fun select(selected: TunneledAudio): Boolean {
    val key = selected.normalized()
    if (key != audio) {
      finish()
      audio = key
    }
    return arm()
  }

  fun sample(mime: String?, hasFrame: Boolean, playing: Boolean, nowMs: Long): Boolean {
    val selected = audio ?: return false
    if (!armed) return false
    val matching = selected.matches(mime)
    advance(nowMs, playing && hasFrame && matching)
    if (matching && playedMs >= STABLE_PLAYBACK_MS && complete(selected)) {
      armed = false
      stable = true
      return true
    }
    return false
  }

  private fun advance(nowMs: Long, playing: Boolean) {
    playingSinceMs?.let { playedMs += (nowMs - it).coerceAtLeast(0) }
    playingSinceMs = nowMs.takeIf { playing }
  }

  private fun arm(): Boolean {
    val selected = audio ?: return true
    if (!active || armed || stable) return true
    armed = persist(selected)
    return armed
  }

  private fun disarm(): Boolean {
    if (armed && !persist(null)) return false
    armed = false
    return true
  }

  fun finish() {
    disarm()
    audio = null
    stable = false
    playingSinceMs = null
    playedMs = 0L
  }

  companion object {
    // Measure from the first frame, so even the reported 21-second zero-frame startup stays armed.
    const val STABLE_PLAYBACK_MS = 10_000L
  }
}
