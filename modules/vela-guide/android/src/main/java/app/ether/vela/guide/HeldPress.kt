package app.ether.vela.guide

/** A hold acts when its time is up, while the key is still down. What is left of that press, its repeats
 * and its release, belongs to nobody: the screen the hold opened must not read it as a press of its own. */
internal class HeldPress {
  private var spent: Int? = null

  fun spend(key: Int) { spent = key }

  fun takes(key: Int, down: Boolean, repeat: Int): Boolean {
    if (spent != key) return false
    val newPress = down && repeat == 0
    if (newPress || !down) spent = null
    return !newPress
  }

  companion object {
    const val HOLD_MS = 350L
  }
}
