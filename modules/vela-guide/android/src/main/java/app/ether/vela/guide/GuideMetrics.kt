package app.ether.vela.guide

import android.util.Log

/** Capture timestamps during canvas drawing and log them outside traversal. */
internal class GuideMetrics(private val prefix: String = "Vela guide") {
  private val keys = LongArray(64)
  private var keyCount = 0
  private var drawnCount = 0
  private var drawnAt = 0L
  private var frames = 0
  private var startedAt = 0L
  private var previousFrame = 0L
  private var worst = 0L

  fun key(time: Long) {
    if (keyCount < keys.size) keys[keyCount++] = time
  }

  fun awaitingDraw() = keyCount != 0

  fun drawn(time: Long, sampling: Boolean) {
    drawnAt = time
    drawnCount = keyCount
    if (previousFrame == 0L) {
      startedAt = time
      frames = 0
      worst = 0
    } else {
      worst = maxOf(worst, time - previousFrame)
    }
    previousFrame = if (sampling) time else 0L
    frames++
  }

  fun flush() {
    for (index in 0 until drawnCount) Log.i("VelaGuide", "$prefix key ${keys[index]} drawn $drawnAt")
    if (drawnCount != 0) {
      keys.copyInto(keys, 0, drawnCount, keyCount)
      keyCount -= drawnCount
      drawnCount = 0
    }
    if (drawnAt - startedAt >= 1000) {
      Log.i("VelaGuide", "$prefix frames $frames worst ${worst}ms")
      startedAt = drawnAt
      frames = 0
      worst = 0
    }
  }

  fun reset() {
    keyCount = 0
    drawnCount = 0
    drawnAt = 0
    startedAt = 0
    previousFrame = 0
    frames = 0
    worst = 0
  }
}
