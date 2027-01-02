package app.ether.vela.player

/** UI-thread playback access for the controls. The caller reuses its clock storage. */
object PlaybackControls {
  interface KeyObserver {
    fun key(root: android.view.View, event: android.view.KeyEvent)
  }

  private val observers = LinkedHashSet<KeyObserver>()
  fun addKeyObserver(view: KeyObserver) { observers.add(view) }
  fun removeKeyObserver(view: KeyObserver) { observers.remove(view) }

  fun observeKey(root: android.view.View, event: android.view.KeyEvent) {
    if (observers.isEmpty()) return
    for (observer in observers) observer.key(root, event)
  }

  /** A control the player's own key handling leaves alone: arrows and Select are the system's while it has focus. */
  interface KeyOwner {
    val ownsKeys: Boolean get() = true
  }
  private var keyTime: Long? = null

  fun noteKey(uptime: Long) { keyTime = uptime }
  fun takeKeyTime(): Long? = keyTime.also { keyTime = null }


  class Clock {
    var position = 0.0
    var duration = 0.0
    var bufferStart = 0.0
    var bufferEnd = 0.0
    var liveStart = 0.0
    var liveEdge = 0.0
    var running = false
    var speed = 1.0
  }

  fun read(session: String, source: Int, clock: Clock): Boolean {
    for (view in VelaPlayerView.live) if (view.readControls(session, source, clock)) return true
    return false
  }

  fun perform(session: String, source: Int, action: String, seconds: Double = 0.0): Boolean {
    for (view in VelaPlayerView.live) if (view.performControls(session, source, action, seconds)) return true
    return false
  }
}
