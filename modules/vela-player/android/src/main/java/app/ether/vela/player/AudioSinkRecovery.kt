package app.ether.vela.player

/** One local PCM fallback per engine. Play intent survives renderer errors and mode switches. */
internal class AudioSinkRecovery {
  @Volatile var decodeOnly = false
    private set
  var wantsPlay = false
    private set
  var resumeAfterNoisy = false
    private set

  // Audio sink callbacks run on the playback thread, before Media3 retries the renderer.
  fun rejectEncodedOutput(): Boolean {
    if (decodeOnly) return false
    decodeOnly = true
    return true
  }

  fun requestPlay(playing: Boolean) {
    wantsPlay = playing
    resumeAfterNoisy = false
  }

  fun onPlaybackStopped(duringDisplaySwitch: Boolean): Boolean {
    if (duringDisplaySwitch && wantsPlay) {
      resumeAfterNoisy = true
      return true
    }
    requestPlay(false)
    return false
  }
}

/** A rejected tunneled renderer is bypassed for the rest of the playback session. */
internal class TunneledPlaybackRecovery {
  private var rejected = false

  fun enabled(eligible: Boolean, speed: Float) = eligible && !rejected && speed == 1f

  fun reject(tunneling: Boolean, rendererFailed: Boolean): Boolean {
    if (!tunneling || !rendererFailed || rejected) return false
    rejected = true
    return true
  }

  /** A live channel that fell back plays without a tunnel from here on: a tunneled picture cannot change speed. */
  fun leave(): Boolean = !rejected.also { rejected = true }
}

/** HDMI devices can briefly disappear after a window's display-mode request. */
internal class DisplayModeTransition {
  private var untilMs = Long.MIN_VALUE
  private var disconnected = false

  fun requested(nowMs: Long) {
    untilMs = nowMs + TIMEOUT_MS
    disconnected = false
  }

  fun active(nowMs: Long) = nowMs < untilMs

  fun hdmiRemoved(nowMs: Long) {
    if (active(nowMs)) disconnected = true
  }

  fun hdmiAdded(nowMs: Long) {
    if (!active(nowMs) || !disconnected) return
    // The noisy broadcast can be queued behind the reconnect notification.
    untilMs = minOf(untilMs, nowMs + 250)
    disconnected = false
  }

  fun clear() {
    untilMs = Long.MIN_VALUE
    disconnected = false
  }

  companion object {
    const val TIMEOUT_MS = 2_000L
  }
}
