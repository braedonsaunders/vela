package app.ether.vela.player

import kotlin.math.abs

/** Media3 exposes the requested position before its playback thread has finished the seek. */
internal class SubtitleSeek(val targetMs: Long?, private val preferSync: Boolean = false) {
  private var readySinceMs: Long? = null

  fun landed(positionMs: Long, ready: Boolean, nowMs: Long): Boolean {
    if (!ready) {
      readySinceMs = null
      return false
    }
    val toleranceMs = if (preferSync) 1500L else WINDOW_TOLERANCE_MS
    if (targetMs == null || abs(positionMs - targetMs) < toleranceMs) return true

    // A keyframe snap or a sliding window can leave the player ready outside the requested range.
    val since = readySinceMs ?: nowMs.also { readySinceMs = it }
    return nowMs - since >= SETTLED_MS
  }

  fun needsWindowRefetch(positionMs: Long): Boolean {
    val target = targetMs ?: return false
    // A request can omit cues that end before its cursor, even for a small backward adjustment.
    return positionMs < target || positionMs - target >= WINDOW_TOLERANCE_MS
  }

  private companion object {
    const val WINDOW_TOLERANCE_MS = 1_000L
    const val SETTLED_MS = 750L
  }
}

internal fun subtitleMicros(positionMs: Long, offsetUs: Long) = positionMs * 1000 - offsetUs

/** Ether windows and timestamps are on the title clock. The renderer uses the media clock. */
internal class SubtitleWindowClock(private val originUs: Long) {
  fun titleMillis(mediaUs: Long): Long = ((mediaUs + originUs) / 1000).coerceAtLeast(0)
  fun mediaMicros(titleUs: Long): Long = titleUs - originUs
  fun fromMillis(mediaUs: Long, previous: Long?): Long {
    val current = titleMillis(mediaUs)
    // Move the base before the end of the two-minute window, giving the next request time to land.
    return if (previous == null || current < previous || current - previous >= 100_000) current else previous
  }
}

// A SubtitleConfiguration's ID travels to the parser factory with the item that owns it.
// Carry the origin on that item, so a retiring extractor cannot read a replacement origin. Every
// sidecar is marked, at origin zero too: only a file of its own may read as empty when it is broken.
private const val SIDECAR_ORIGIN_PREFIX = "vela-sidecar@"
internal fun sidecarSubtitleFormatId(trackId: String, originUs: Long): String =
  "$SIDECAR_ORIGIN_PREFIX${originUs.coerceAtLeast(0)}:$trackId"

internal fun isSidecarSubtitle(formatId: String): Boolean = formatId.startsWith(SIDECAR_ORIGIN_PREFIX)

internal fun sidecarSubtitleOriginUs(formatId: String): Long =
  formatId.takeIf { it.startsWith(SIDECAR_ORIGIN_PREFIX) }
    ?.substringAfter(SIDECAR_ORIGIN_PREFIX)?.substringBefore(':')?.toLongOrNull() ?: 0

internal fun sidecarSubtitleTrackId(formatId: String): String =
  if (isSidecarSubtitle(formatId)) formatId.substringAfter(':') else formatId

/** Intersect a title cue with the item, preserving the end of a cue already active at item zero. */
internal fun rebaseSubtitleCue(startUs: Long, durationUs: Long, originUs: Long): Pair<Long, Long>? {
  val start = (startUs - originUs).coerceAtLeast(0)
  val end = startUs + durationUs - originUs
  return if (end > start) start to (end - start) else null
}
