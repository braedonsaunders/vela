package app.ether.vela.player

/** Owns the temporary foreground start while a dispatched media key reaches the player. */
internal class MediaButtonStart {
  var holdingForeground = false
    private set

  fun <T> start(
    isForeground: Boolean,
    hasQueue: Boolean,
    promote: () -> Boolean,
    armDeadline: () -> Unit,
    dispatch: () -> T,
    stopIdle: (promoted: Boolean) -> T,
  ): T {
    if (isForeground && !holdingForeground) return dispatch()
    val promoted = isForeground || promote()
    if (!hasQueue) {
      holdingForeground = false
      return stopIdle(promoted)
    }
    holdingForeground = promoted
    if (promoted) armDeadline()
    return dispatch()
  }

  fun deferNotification(playbackEngaged: Boolean): Boolean = holdingForeground && !playbackEngaged

  /** Returns true when the host should demote its temporary promotion. */
  fun deadline(playbackEngaged: Boolean): Boolean {
    if (!holdingForeground || playbackEngaged) return false
    holdingForeground = false
    return true
  }

  /** Media3 has installed its own foreground notification, so the host can clear its temporary one. */
  fun handOff(): Boolean {
    if (!holdingForeground) return false
    holdingForeground = false
    return true
  }
}
