package app.ether.vela.player

import androidx.media3.common.C
import androidx.media3.common.StreamKey
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator

/**
 * Keeps played media for a quick step back, but only in memory that upcoming media does not need.
 * Media3 counts both against one byte limit and fixes the history's length when the player is built,
 * so at a high bitrate the history alone could fill it and leave almost nothing ahead. The player
 * asks for the longest history and each discard is moved closer to the playhead here.
 */
internal class PlaybackHistory(private val buffering: PlaybackBuffering, private val budgetBytes: Int) {
  /** How much played media is kept now. */
  @Volatile var keptMs = buffering.historyMs
    private set

  fun wrap(source: MediaSource): MediaSource = if (buffering.historyMs == 0) source else Source(source)

  private inner class Source(source: MediaSource) : WrappingMediaSource(source) {
    override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
      Period(super.createPeriod(id, allocator, startPositionUs), allocator)

    override fun releasePeriod(mediaPeriod: MediaPeriod) = super.releasePeriod((mediaPeriod as Period).period)
  }

  private inner class Period(val period: MediaPeriod, private val allocator: Allocator) :
    MediaPeriod by period, MediaPeriod.Callback {
    private var callback: MediaPeriod.Callback? = null
    private var keptFromUs = 0L

    override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) {
      this.callback = callback
      keptFromUs = positionUs
      period.prepare(this, positionUs)
    }

    override fun onPrepared(mediaPeriod: MediaPeriod) { callback?.onPrepared(this) }
    override fun onContinueLoadingRequested(source: MediaPeriod) { callback?.onContinueLoadingRequested(this) }

    override fun discardBuffer(positionUs: Long, toKeyframe: Boolean) {
      val playheadUs = positionUs + buffering.historyMs * 1000L
      val bufferedUs = period.bufferedPositionUs
      if (bufferedUs != C.TIME_END_OF_SOURCE && bufferedUs > keptFromUs)
        keptMs = buffering.historyMs(budgetBytes, allocator.totalBytesAllocated, (bufferedUs - keptFromUs) / 1000)
      val fromUs = playheadUs - keptMs * 1000L
      keptFromUs = maxOf(keptFromUs, fromUs)
      // With no history left, a long group of pictures before the playhead is not worth its bytes either.
      period.discardBuffer(fromUs, toKeyframe && keptMs > 0)
    }

    override fun seekToUs(positionUs: Long): Long {
      val bufferedUs = period.bufferedPositionUs
      val landed = period.seekToUs(positionUs)
      if (landed < keptFromUs || bufferedUs != C.TIME_END_OF_SOURCE && landed > bufferedUs) keptFromUs = landed
      return landed
    }

    // Kotlin's delegation leaves a Java interface's default methods out.
    override fun getStreamKeys(trackSelections: List<ExoTrackSelection>): List<StreamKey> = period.getStreamKeys(trackSelections)
    override fun setUsesStreamPrerollFlags() = period.setUsesStreamPrerollFlags()
    override fun setEndPositionUs(endPositionUs: Long): Long = period.setEndPositionUs(endPositionUs)
  }
}
