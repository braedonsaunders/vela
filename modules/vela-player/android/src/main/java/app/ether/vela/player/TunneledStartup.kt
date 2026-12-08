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
 * An interrupted startup is evidence against tunneling for that MIME. For AC3/EAC3, an interrupted
 * encoded attempt also warrants PCM. Non-tunneled attempts leave no marker and receive no further
 * crash recovery here. Android force-stop and OS process reclamation are indistinguishable from a crash.
 */
internal class TunneledStartupPolicy(failed: Set<TunneledAudio>, interrupted: Collection<TunneledAudio>) {
  val failures = failed + interrupted
  private val failedMimes = failures.map { it.mime }.toSet()

  fun canTunnel(mime: String) = mime !in failedMimes

  fun preferPcm(mime: String) =
    (mime == "audio/ac3" || mime == "audio/eac3" || mime == "audio/eac3-joc") &&
      TunneledAudio(mime, true) in failures
}

/** One startup window per selection. The marker survives pauses, stalls and seeks during startup. */
internal class TunneledStartup(private val persist: (TunneledAudio?) -> Boolean) {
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
    else if (positionMs - start >= STABLE_PLAYBACK_MS && persist(null)) {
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
