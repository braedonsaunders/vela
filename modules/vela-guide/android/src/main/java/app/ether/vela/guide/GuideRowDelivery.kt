package app.ether.vela.guide

internal data class GuideRowDelta(val base: Int, val keep: Map<String, Int>)

/** Decode can drop any intermediate frame. A delta is applicable when every omitted row is
 * still present at the stated revision, even if the sender used an older acknowledgement. */
internal class GuideRowDelivery {
  private var latest = 0
  private val revisions = object : LinkedHashMap<String, Int>(256, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Int>?): Boolean = size > 256
  }

  enum class Decision { Apply, Skip, Full }

  fun accept(delivery: Int, delta: GuideRowDelta?, changed: List<String>, retained: (String) -> Boolean): Decision {
    if (delivery > 0 && delivery <= latest) return Decision.Skip
    if (delta == null || delta.base == 0) {
      if (delta?.keep?.isNotEmpty() == true) return Decision.Full
      revisions.clear()
    } else if (delta.base > latest || delta.keep.any { (id, revision) -> revisions[id] != revision || !retained(id) }) {
      return Decision.Full
    }
    latest = delivery
    for (id in changed) revisions[id] = delivery
    return Decision.Apply
  }
}

/** Lineups and frames decode independently. A future frame must never be trimmed or acknowledged
 * against an older lineup, and a staged lineup must not replace the visible one by itself. */
internal class GuideLineupDelivery<L, F> {
  private data class Versioned<T>(val generation: Long, val value: T)
  private var applied = 0L
  private var lineup: Versioned<L>? = null
  private var frame: Versioned<F>? = null

  fun lineup(generation: Long, value: L) {
    if (generation > applied && generation >= (lineup?.generation ?: 0L)) lineup = Versioned(generation, value)
  }

  fun frame(generation: Long, value: F) {
    if (generation >= applied && generation >= (frame?.generation ?: 0L)) frame = Versioned(generation, value)
  }

  fun take(allowReplacement: Boolean = true): Pair<L?, F>? {
    val next = frame ?: return null
    if (next.generation == applied) {
      frame = null
      return null to next.value
    }
    if (!allowReplacement) return null
    val replacement = lineup?.takeIf { it.generation == next.generation } ?: return null
    applied = replacement.generation
    lineup = null
    frame = null
    return replacement.value to next.value
  }
}
