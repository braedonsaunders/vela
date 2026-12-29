package app.ether.vela.player

import android.os.SystemClock
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.Timeline
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.Clock
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.source.chunk.Chunk
import androidx.media3.exoplayer.source.chunk.MediaChunk
import androidx.media3.exoplayer.source.chunk.MediaChunkIterator
import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.BandwidthMeter
import androidx.media3.exoplayer.upstream.DefaultAllocator
import com.google.common.collect.ImmutableList

/** Bridges Media3's synchronous selection/load-control callbacks with the media load and clock facts. */
internal class AdaptiveVod(private val targetBytes: Int) {
  @Volatile var item: Item? = null
  private var videoSelection: VideoSelection? = null

  fun warmAfterSample(current: Item) {
    videoSelection?.firstUpgradeReserve(current, null, SystemClock.elapsedRealtime())
  }

  class Item(
    val id: String, val policy: AdaptiveVodPolicy, val transcode: Boolean, val ladder: AdaptiveVodLadder,
    val openingRung: VideoRung? = null, initialResumeLevel: Int = 0,
  ) {
    @Volatile var currentRung = openingRung
    val abandon = AdaptiveVodAbandon(policy)
    @Volatile var targetDurationUs = 0L
    @Volatile var observedSegmentMs = policy.defaultSegmentMs
      private set

    val throughput = AdaptiveVodThroughput(policy)
    val openingQueue = OpeningTranscodeQueue(policy)
    @Volatile var startedAtMs: Long? = null
    @Volatile var openingQueueLimited = false

    fun opening(nowMs: Long): Boolean = startedAtMs?.let { nowMs - it < policy.openingRampMs } ?: true
    @Volatile var resumeLevel = initialResumeLevel.coerceIn(policy.resumeMs.indices)
      private set
    @Volatile var lastRebufferMs = C.TIME_UNSET
      private set
    private var smoothFromMs: Long? = null

    private data class BufferObservation(val bitrate: Int, val bufferMs: Long, val growing: Boolean)
    private var lastLoadedBitrate = 0
    private var encoderUpgradeSegments = 0
    private var previousUpgradeSegmentSlow = false
    @Volatile private var encoderPace: Pair<Int, Double>? = null
    @Volatile var checkingEncoderBitrate = 0
      private set
    @Volatile var slowUpgrade: Pair<Long, Int>? = null
      private set
    @Volatile private var observation: BufferObservation? = null

    @Synchronized fun loaded(spec: DataSpec, completedMs: Long, format: Format?, bufferMs: Long, mediaMs: Long, elapsedMs: Long): Boolean {
      val bitrate = format?.bitrate ?: 0
      val body = throughput.loaded(spec, completedMs, bitrate)
      if (format != null && bitrate > 0) {
        if (mediaMs >= policy.defaultSegmentMs / 2) observedSegmentMs = mediaMs
        if (bitrate != lastLoadedBitrate) {
          encoderPace = null
          checkingEncoderBitrate = if (lastLoadedBitrate > 0 && bitrate > lastLoadedBitrate && usesEncoder(format)) bitrate else 0
          encoderUpgradeSegments = 0
          previousUpgradeSegmentSlow = false
        } else if (usesEncoder(format)) {
          val encoderWaitMs = if (body?.paced == true) elapsedMs.toDouble() else body?.headersMs
          policy.encoderPace(mediaMs, encoderWaitMs)?.let { encoderPace = bitrate to it }
        }
        if (checkingEncoderBitrate == bitrate) {
          encoderUpgradeSegments++
          val deliveryMs = if (encoderUpgradeSegments == 1) body?.durationMs?.toLong() ?: 0 else elapsedMs
          if (policy.shouldRetreatFromEncoderUpgrade(
              encoderUpgradeSegments, mediaMs, deliveryMs, bufferMs, previousUpgradeSegmentSlow,
            )) {
            slowUpgrade = completedMs to bitrate
            Log.d("vela-media3", "adaptive vod slow upgrade bitrate=$bitrate segment=$encoderUpgradeSegments mediaMs=$mediaMs loadMs=$deliveryMs bufferMs=$bufferMs")
            checkingEncoderBitrate = 0
          } else if (encoderUpgradeSegments >= 2) {
            checkingEncoderBitrate = 0
          }
          previousUpgradeSegmentSlow = mediaMs > 0 && deliveryMs > mediaMs
        }
        val estimate = throughput.snapshot(completedMs)
        val sampleLog = "adaptive vod segment bitrate=$bitrate bytes=${body?.bytes} bodyMs=${body?.durationMs} " +
          "bodyBps=${body?.rateBps?.toLong()} headersMs=${body?.headersMs} paced=${body?.paced} encoderPace=${encoderPace?.second} " +
          "firstBudgetBps=${policy.firstUpgradeBudget(estimate.peakBps).toLong()} " +
          "loadMs=$elapsedMs mediaMs=$mediaMs bufferMs=$bufferMs"
        if (usesEncoder(format) && opening(completedMs) && body != null && body.rateBps > 0) {
          Log.i("vela-media3", sampleLog)
        } else Log.d("vela-media3", sampleLog)
        lastLoadedBitrate = bitrate
        val previous = observation
        val growing = previous?.bitrate == bitrate && policy.transcodeCanGrow(
          bufferMs - previous.bufferMs, openingQueueLimited && opening(completedMs), mediaMs, elapsedMs,
        )
        observation = BufferObservation(bitrate, bufferMs, growing)
      }
      return body != null && !body.paced && body.rateBps > 0 && body.bytes >= policy.firstUpgradeMinBodyBytes
    }

    fun canGrowOn(format: Format?): Boolean =
      format == null || !usesEncoder(format) ||
        observation?.let { it.bitrate == format.bitrate && it.growing } == true

    fun usesEncoder(format: Format): Boolean = ladder.usesEncoder(format, transcode)
    fun canUpgrade(from: Format, to: Format): Boolean = !usesEncoder(to) ||
      policy.encoderCanUpgrade(ladder.speed(to), encoderPace?.takeIf { it.first == from.bitrate }?.second, from.height, to.height)
    fun needsStartup(format: Format): Boolean = usesEncoder(format) && !abandon.hasLoaded(format.id)

    @Synchronized fun rebuffer(atMs: Long) {
      if (atMs == C.TIME_UNSET || atMs == lastRebufferMs) return
      lastRebufferMs = atMs
      resumeLevel = (resumeLevel + 1).coerceAtMost(policy.resumeMs.lastIndex)
      smoothFromMs = null
      // Carry completed body observations through recovery. In-flight requests that
      // actually get abandoned are still reset by the chunk callback.
      observation = null
      encoderPace = null
      Log.d("vela-media3", "adaptive vod rebuffer resumeMs=${policy.resumeMs[resumeLevel]}")
    }

    @Synchronized fun playback(positionMs: Long?) {
      if (positionMs == null) {
        smoothFromMs = null
      } else {
        val start = smoothFromMs ?: positionMs.also { smoothFromMs = it }
        if (positionMs - start >= policy.smoothPlaybackMs) resumeLevel = 0
      }
    }

    @Synchronized fun clearTransfers() {
      observation = null
      ladder.reset()
      lastLoadedBitrate = 0
      checkingEncoderBitrate = 0
      encoderUpgradeSegments = 0
      previousUpgradeSegmentSlow = false
      encoderPace = null
      slowUpgrade = null
      throughput.clear()
    }
  }

  fun loadControl(
    buffering: PlaybackBuffering, allocator: DefaultAllocator, backBufferMs: Int,
    liveStartupReserveUs: () -> Long,
  ): LoadControl = object : DefaultLoadControl(
    allocator,
    buffering.minimumMs, buffering.minimumMs, buffering.maximumMs, buffering.maximumMs,
    buffering.startMs, buffering.startMs, buffering.resumeMs, buffering.resumeMs,
    targetBytes, buffering.prioritizeTime, buffering.prioritizeTime,
    backBufferMs, backBufferMs > 0,
    mapOf(PlayerId.PRELOAD.name to DefaultLoadControl.DEFAULT_TARGET_BUFFER_BYTES_FOR_PRELOAD),
  ) {
    private val period = Timeline.Period()
    private val window = Timeline.Window()
    private var vodSelection: ExoTrackSelection? = null
    private var vodQualityBitrate: Int? = null
    private var vodLoading = false

    override fun onPrepared(playerId: PlayerId) {
      super.onPrepared(playerId)
      vodSelection = null
      vodQualityBitrate = null
      vodLoading = false
    }

    override fun onTracksSelected(
      parameters: LoadControl.Parameters, trackGroups: TrackGroupArray, trackSelections: Array<out ExoTrackSelection?>,
    ) {
      super.onTracksSelected(parameters, trackGroups, trackSelections)
      if (buffering.automaticVod && parameters.playerId != PlayerId.PRELOAD) {
        // HLS video variants carry the advertised stream bitrate. Keep the selection
        // so the target follows the active rendition as it changes.
        vodSelection = trackSelections.firstOrNull { it?.trackGroup?.type == C.TRACK_TYPE_VIDEO }
          ?: trackSelections.firstOrNull { it?.trackGroup?.type == C.TRACK_TYPE_AUDIO }
        parameters.timeline.getPeriodByUid(parameters.mediaPeriodId.periodUid, period)
        parameters.timeline.getWindow(period.windowIndex, window)
        vodQualityBitrate = window.mediaItem.localConfiguration?.tag as? Int
      }
    }

    private fun active(parameters: LoadControl.Parameters): Item? {
      val current = item ?: return null
      parameters.timeline.getPeriodByUid(parameters.mediaPeriodId.periodUid, period)
      parameters.timeline.getWindow(period.windowIndex, window)
      return current.takeIf { window.mediaItem.mediaId == it.id }
    }

    override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean {
      val current = active(parameters)
      current?.rebuffer(parameters.lastRebufferRealtimeMs)
      if (current != null) {
        if (allocator.totalBytesAllocated >= targetBytes) {
          vodLoading = false
          return false
        }
        if (needsOpeningBuffer(parameters, current) ||
          ((parameters.rebuffering || current.resumeLevel > 0) && !ready(parameters, current))) return true
        if (current.policy.openingBudget > 0) return super.shouldContinueLoading(parameters)
        val now = SystemClock.elapsedRealtime()
        val bufferMs = parameters.bufferedDurationUs / 1000.0
        val playableMs = bufferMs / parameters.playbackSpeed
        if (current.ladder.hasWarmRung && videoSelection?.shouldWaitForWarm(current, playableMs, now) == true) return false
        if (current.transcode && current.opening(now)) {
          if (current.policy.openingTranscodeQueueFull(bufferMs, current.observedSegmentMs, parameters.playbackSpeed)) {
            if (!current.openingQueueLimited) {
              val cap = current.policy.openingTranscodeBufferMs(current.observedSegmentMs)
              Log.i("vela-media3", "adaptive vod opening queue bufferMs=${bufferMs.toLong()} capMs=$cap nextSegmentMs=${current.observedSegmentMs}")
            }
            current.openingQueueLimited = true
            if (current.openingQueue.allowUpgradeLoad(
                parameters.playbackPositionUs + parameters.bufferedDurationUs, playableMs,
                videoSelection?.firstUpgradeReserve(current, playableMs, now),
              )) return true
            return false
          }
          if (parameters.playWhenReady && current.openingRung == null && current.resumeLevel == 0) {
            val queue = current.openingQueue
            val alreadyPaused = queue.pauseStartedAtMs != null
            if (queue.pauseForSample(now, playableMs, current.throughput.snapshot(now).usefulBodies > 0)) {
              if (!alreadyPaused) Log.i("vela-media3", "adaptive vod opening sample pause bufferMs=${playableMs.toLong()}")
              return false
            }
          }
        }
      }
      if (buffering.automaticVod && parameters.playerId != PlayerId.PRELOAD) {
        vodLoading = buffering.continueVodLoading(
          parameters.bufferedDurationUs, parameters.playbackSpeed, allocator.totalBytesAllocated, targetBytes,
          vodSelection?.selectedFormat?.bitrate?.takeIf { it > 0 } ?: vodQualityBitrate, vodLoading,
        )
        return vodLoading
      }
      return super.shouldContinueLoading(parameters)
    }

    override fun shouldStartPlayback(parameters: LoadControl.Parameters): Boolean {
      val current = active(parameters)
      if (current == null) {
        if (!parameters.rebuffering && parameters.bufferedDurationUs < liveStartupReserveUs()) return false
        return super.shouldStartPlayback(parameters)
      }
      current.rebuffer(parameters.lastRebufferRealtimeMs)
      val start = when {
        allocator.totalBytesAllocated >= targetBytes && parameters.bufferedDurationUs > 0 -> true
        parameters.rebuffering || current.resumeLevel > 0 -> ready(parameters, current)
        needsOpeningBuffer(parameters, current) -> false
        else -> super.shouldStartPlayback(parameters)
      }
      if (start && current.startedAtMs == null) current.startedAtMs = SystemClock.elapsedRealtime()
      return start
    }

    // Start as soon as the opening rendition has a playable reserve.
    private fun needsOpeningBuffer(parameters: LoadControl.Parameters, current: Item): Boolean =
      current.startedAtMs == null && current.transcode &&
        parameters.bufferedDurationUs < current.policy.transcodeStartBufferMs * 1000L * parameters.playbackSpeed

    private fun ready(parameters: LoadControl.Parameters, current: Item): Boolean =
      parameters.bufferedDurationUs >= current.policy.resumeMs[current.resumeLevel] * 1000L * parameters.playbackSpeed
  }

  val tracks = object : AdaptiveTrackSelection.Factory() {
    override fun createAdaptiveTrackSelection(
      group: TrackGroup, tracks: IntArray, type: Int, meter: BandwidthMeter,
      checkpoints: ImmutableList<AdaptiveTrackSelection.AdaptationCheckpoint>,
    ): AdaptiveTrackSelection {
      val current = item
      return if (group.type == C.TRACK_TYPE_VIDEO && current != null) VideoSelection(group, tracks, type, meter, checkpoints, current)
      else super.createAdaptiveTrackSelection(group, tracks, type, meter, checkpoints)
    }
  }

  private inner class VideoSelection(
    group: TrackGroup, tracks: IntArray, type: Int, meter: BandwidthMeter,
    checkpoints: List<AdaptiveTrackSelection.AdaptationCheckpoint>,
    private val boundItem: Item,
  ) : AdaptiveTrackSelection(
    group, tracks, type, meter, 0L, Int.MAX_VALUE.toLong(), DEFAULT_MIN_DURATION_TO_RETAIN_AFTER_DISCARD_MS.toLong(),
    DEFAULT_MAX_WIDTH_TO_DISCARD, DEFAULT_MAX_HEIGHT_TO_DISCARD, DEFAULT_BANDWIDTH_FRACTION, 1f, checkpoints, Clock.DEFAULT,
  ) {
    private var bufferedUs = 0L
    private var previousFormat: Format? = null
    private var openingBitrate = 0
    private var steppedUp = boundItem.policy.openingBudget > 0
    private var upgradeTarget: Format? = null
    private var replaceTarget: Format? = null
    private var firstUpperBitrate = 0
    private val previousBitrate get() = previousFormat?.bitrate ?: 0
    private var speed = 1f

    override fun onPlaybackSpeed(playbackSpeed: Float) {
      super.onPlaybackSpeed(playbackSpeed)
      speed = playbackSpeed
    }
    private val retry = AdaptiveVodRetry(boundItem.policy)
    private var seenSlowUpgradeMs = C.TIME_UNSET
    private var seenRebufferMs = C.TIME_UNSET
    private var pendingChunk: Chunk? = null
    private var cancellingChunk: Chunk? = null
    private var pendingSinceMs = 0L
    private var lastDecision: String? = null

    override fun updateSelectedTrack(
      playbackPositionUs: Long, bufferedDurationUs: Long, availableDurationUs: Long,
      queue: List<MediaChunk>, mediaChunkIterators: Array<out MediaChunkIterator>,
    ) {
      videoSelection = this
      val now = SystemClock.elapsedRealtime()
      bufferedUs = bufferedDurationUs
      previousFormat = queue.lastOrNull()?.trackFormat
      item?.takeIf { it === boundItem }?.let { current ->
        val rebuffer = current.lastRebufferMs
        if (rebuffer != C.TIME_UNSET && rebuffer != seenRebufferMs) {
          seenRebufferMs = rebuffer
          replaceTarget = null
          holdLower(current, previousBitrate.takeIf { it > 0 } ?: selectedFormat.bitrate, now)
        }
        current.slowUpgrade?.let { (at, bitrate) ->
          if (at != seenSlowUpgradeMs) {
            seenSlowUpgradeMs = at
            replaceTarget = null
            holdLower(current, bitrate, now, adjacent = true)
          }
        }
        val bufferMs = bufferedUs / (1000.0 * speed)
        if (openingBitrate > 0 && previousBitrate > openingBitrate && !steppedUp &&
          retry.allowsUpgrade(now, previousBitrate)) {
          steppedUp = true
          firstUpperBitrate = previousBitrate
        }
        if (replaceTarget?.let { previousBitrate >= it.bitrate } == true) replaceTarget = null
        val priorTarget = upgradeTarget
        upgradeTarget = replaceTarget ?: previousFormat?.let { chooseUpgrade(current, it, bufferMs, now) }
        val candidate = upgradeTarget
        if (candidate != null && candidate != priorTarget) {
          val reserveMs = current.ladder.switchBufferMs(candidate, current.transcode, current.targetDurationUs / 1000L, now)
          Log.d("vela-media3", "adaptive vod target height=${candidate.height} bitrate=${candidate.bitrate} " +
            "bufferMs=${bufferMs.toLong()} reserveMs=$reserveMs")
        }
        if (current.policy.openingBudget == 0 && candidate != null && current.usesEncoder(candidate)) current.ladder.warm(candidate, now)
      }
      super.updateSelectedTrack(playbackPositionUs, bufferedDurationUs, availableDurationUs, queue, mediaChunkIterators)
      if (upgradeTarget == selectedFormat && selectedFormat.bitrate > previousBitrate) {
        val current = item?.takeIf { it === boundItem }
        if (!steppedUp) {
          firstUpperBitrate = selectedFormat.bitrate
          if (current?.usesEncoder(selectedFormat) == true) current.openingQueue.upgradeSelected()
        }
        current?.ladder?.selected(selectedFormat)
        Log.d("vela-media3", "adaptive vod selected height=${selectedFormat.height} bitrate=${selectedFormat.bitrate} " +
          "bufferMs=${bufferedUs / 1000} queueChunks=${queue.size}")
      }
      if (openingBitrate <= 0) {
        openingBitrate = selectedFormat.bitrate
        Log.i("vela-media3", "adaptive vod opening budget=${boundItem.policy.openingBudget} height=${selectedFormat.height} bitrate=$openingBitrate")
      }
      if (selectedFormat.bitrate > 0 && selectedFormat.height > 0) {
        item?.takeIf { it === boundItem }?.currentRung = VideoRung(selectedFormat.height, selectedFormat.bitrate)
      }
      // Keep the lowest rung actually chosen during the hold.
      retry.selected(now, selectedFormat.bitrate)
    }

    fun shouldWaitForWarm(current: Item, bufferMs: Double, now: Long): Boolean {
      val from = previousFormat ?: return false
      if (item !== boundItem || current !== boundItem) return false
      val target = chooseUpgrade(current, from, bufferMs, now) ?: return false
      if (!current.usesEncoder(target)) return false
      current.ladder.warm(target, now)
      val reserveMs = current.ladder.switchBufferMs(target, current.transcode, current.targetDurationUs / 1000L, now)
      return current.ladder.waitsForInit(target, now, bufferMs, reserveMs)
    }

    fun firstUpgradeReserve(current: Item, bufferMs: Double?, now: Long): Long? {
      val from = previousFormat ?: return null
      if (item !== current || current !== boundItem || steppedUp || from.bitrate != openingBitrate) return null
      val target = chooseUpgrade(current, from, bufferMs ?: bufferedUs / (1000.0 * speed), now) ?: return null
      current.ladder.warm(target, now)
      return current.ladder.switchBufferMs(target, current.transcode, current.targetDurationUs / 1000L, now)
    }

    override fun canSelectFormat(format: Format, trackBitrate: Int, effectiveBitrate: Long): Boolean {
      val current = item?.takeIf { it === boundItem } ?: return super.canSelectFormat(format, trackBitrate, effectiveBitrate)
      val now = SystemClock.elapsedRealtime()
      if (retry.holding(now)) {
        val capped = (0 until length()).firstOrNull { !isTrackExcluded(it, now) && getFormat(it).bitrate <= retry.lowerCap }
        return capped != null && format == getFormat(capped)
      }
      val estimate = current.throughput.snapshot(now)
      // Media3 iterates the playable formats from highest to lowest bitrate.
      if (previousBitrate <= 0) {
        if (openingBitrate > 0) return format == selectedFormat
        // Media3 format IDs are master indices. Core resolved Ether's ID to the offered height and peak.
        if (current.currentRung == null && current.policy.openingHeight > 0) {
          val preferred = (0 until length()).firstOrNull { i ->
            val f = getFormat(i)
            !isTrackExcluded(i, now) && f.height == current.policy.openingHeight &&
              (f.peakBitrate == current.policy.openingBudget || f.bitrate == current.policy.openingBudget) &&
              current.ladder.canKeepUp(f) && (!current.usesEncoder(f) ||
                current.policy.encoderReserveFits(current.policy.openingBudget, current.policy.legacyTranscodeBufferMs,
                  current.targetDurationUs / 1000L, targetBytes))
          }
          if (preferred != null) return format == getFormat(preferred)
        }
        val rung = current.currentRung ?: return format.bitrate in 1..current.policy.openingBudget &&
          current.ladder.canKeepUp(format) && (!current.usesEncoder(format) ||
            current.policy.encoderReserveFits(format.bitrate, current.policy.legacyTranscodeBufferMs,
              current.targetDurationUs / 1000L, targetBytes))
        val available = (0 until length()).filterNot { isTrackExcluded(it, now) }.map {
          getFormat(it).let { candidate -> VideoRung(candidate.height, candidate.bitrate) }
        }
        return VideoRung(format.height, format.bitrate) == resumeVideoRung(rung, available)
      }
      val bufferMs = bufferedUs / (1000.0 * speed)
      if (format.bitrate > previousBitrate) {
        if (format == replaceTarget) return true
        if (format != upgradeTarget) return false
        val reserveMs = current.ladder.switchBufferMs(format, current.transcode, current.targetDurationUs / 1000L, now)
        return current.policy.canCommitUpgrade(bufferMs, reserveMs) && !current.ladder.waitsForInit(format, now, bufferMs, reserveMs)
      }
      val risk = bufferMs < current.policy.unopenedUpgradeBufferMs
      if (!risk && previousBitrate == current.checkingEncoderBitrate) return format.bitrate == previousBitrate
      val currentEncoder = previousFormat?.let(current::usesEncoder) == true
      val confirmedBudget = (if (risk && !currentEncoder) estimate.latestBps else estimate.downgradeBps) * current.policy.bandwidthFraction
      if (confirmedBudget <= 0 || previousBitrate <= confirmedBudget) return format.bitrate == previousBitrate
      val lower = (0 until length()).filter { !isTrackExcluded(it, now) }.map(::getFormat).firstOrNull {
        it.bitrate in 1 until previousBitrate && it.bitrate <= confirmedBudget &&
          current.ladder.canKeepUp(it) && (!current.needsStartup(it) || risk) &&
          current.policy.canChangeRungHeight(current.usesEncoder(it), previousFormat?.height ?: 0, it.height)
      }
      return format.bitrate == (lower?.bitrate ?: previousBitrate)
    }

    private fun chooseUpgrade(current: Item, from: Format, bufferMs: Double, now: Long): Format? {
      val ramping = current.usesEncoder(from) && current.opening(now)
      val minimumMs = if (ramping) minOf(current.policy.upgradeBufferMs, current.policy.legacyTranscodeBufferMs)
        else current.policy.upgradeBufferMs
      if (retry.holding(now) || from.bitrate <= 0 || from.bitrate == current.checkingEncoderBitrate ||
        (steppedUp && (bufferMs < minimumMs || !current.canGrowOn(from)))) return null
      val estimate = current.throughput.snapshot(now)
      val budget = if (steppedUp) estimate.sustainedBps * current.policy.bandwidthFraction
        else current.policy.firstUpgradeBudget(estimate.peakBps)
      val segmentMs = current.targetDurationUs / 1000L
      val eligible = (0 until length()).filter { !isTrackExcluded(it, now) }.map(::getFormat).filter {
        val encoder = current.usesEncoder(it)
        it.bitrate > from.bitrate && retry.allowsUpgrade(now, it.bitrate) &&
          current.policy.canChangeRungHeight(encoder, from.height, it.height) && current.canUpgrade(from, it) &&
          (!encoder || current.policy.encoderReserveFits(it.bitrate,
            current.ladder.switchBufferMs(it, current.transcode, segmentMs, now), segmentMs, targetBytes))
      }
      val uhdBudget = current.throughput.legacyUhdBudget(now, from.bitrate)
      val target = eligible.firstOrNull {
        it.bitrate <= budget && (!current.usesEncoder(it) || it.height < current.policy.legacyUhdMinHeight ||
          current.ladder.speed(it) != null || it.bitrate <= uhdBudget)
      }?.takeIf {
        steppedUp || current.policy.canCommitFirstTarget(
          current.usesEncoder(it), it.height, eligible.maxOf { candidate -> candidate.height }, estimate.usefulBodies,
        )
      }
      val decision = "from=${from.height}/${from.bitrate} estimate=${estimate.peakBps.toLong()} " +
        "budget=${budget.toLong()} uhdBudget=${uhdBudget.toLong()} bodies=${estimate.usefulBodies} " +
        "candidates=${eligible.joinToString { "${it.height}/${it.bitrate}" }} target=${target?.height}/${target?.bitrate}"
      if (decision != lastDecision) {
        Log.i("vela-media3", "adaptive vod decision $decision bufferMs=${bufferMs.toLong()}")
        lastDecision = decision
      }
      return target
    }

    override fun evaluateQueueSize(playbackPositionUs: Long, queue: List<MediaChunk>): Int {
      val current = item?.takeIf { it === boundItem } ?: return queue.size
      val now = SystemClock.elapsedRealtime()
      if (retry.holding(now) || queue.size < 2) return queue.size
      val upper = queue.last()
      val target = upper.trackFormat ?: return queue.size
      val firstUpgrade = target.bitrate > openingBitrate && (!steppedUp || target.bitrate == firstUpperBitrate)
      // Encoder-backed changes must move forward. Going back for a chunk can start the new encoder again.
      val reserveMs = current.policy.queuedRepairRetainMs(current.usesEncoder(target), firstUpgrade) ?: return queue.size
      val estimate = current.throughput.snapshot(now)
      val budget = current.policy.firstUpgradeBudget(estimate.peakBps)
      val bitrates = (0 until length()).map { getFormat(it).bitrate }.filter { it > 0 }.distinct().sorted()
      val targetRank = bitrates.indexOf(target.bitrate)
      val ranks = if (firstUpgrade) 1 else current.policy.replaceMinRungs
      if (!upper.isLoadCompleted || (!firstUpgrade && !current.canGrowOn(target)) ||
        targetRank < ranks || bitrates[targetRank] > budget) return queue.size
      val selected = (0 until length()).firstOrNull {
        !isTrackExcluded(it, now) && getFormat(it).bitrate == target.bitrate && getFormat(it).height == target.height
      } ?: return queue.size
      val retainUs = reserveMs * 1000L * speed
      // The new rendition has delivered a segment. Refill an earlier boundary only while
      // enough playable lower-rung video remains and we can move the upgrade forward.
      val firstUpper = queue.indexOfFirst { (it.trackFormat?.bitrate ?: 0) >= bitrates[targetRank] }
      for (index in 1 until firstUpper) {
        val chunk = queue[index]
        val rank = bitrates.indexOf(chunk.trackFormat?.bitrate ?: 0)
        if (rank >= 0 && targetRank - rank >= ranks &&
          chunk.startTimeUs != C.TIME_UNSET && chunk.startTimeUs - playbackPositionUs >= retainUs) {
          replaceTarget = getFormat(selected)
          return index
        }
      }
      return queue.size
    }

    override fun shouldCancelChunkLoad(playbackPositionUs: Long, loadingChunk: Chunk, queue: List<MediaChunk>): Boolean {
      val current = item?.takeIf { it === boundItem } ?: return false
      if (loadingChunk !is MediaChunk || loadingChunk.startTimeUs == C.TIME_UNSET || loadingChunk.endTimeUs == C.TIME_UNSET) return false
      val now = SystemClock.elapsedRealtime()
      if (cancellingChunk === loadingChunk) return false
      if (pendingChunk !== loadingChunk) {
        cancellingChunk = null
        pendingChunk = loadingChunk
        pendingSinceMs = now
      }
      val durationUs = loadingChunk.endTimeUs - loadingChunk.startTimeUs
      val format = loadingChunk.trackFormat ?: return false
      // The playback queue can see a completion before its analytics event reaches the app thread.
      val previous = queue.lastOrNull { it !== loadingChunk && it.trackFormat?.id == format.id && it.isLoadCompleted }
      previous?.let { current.abandon.loaded(format.id, it.bytesLoaded()) }
      val elapsedMs = now - pendingSinceMs
      val completed = queue.any { it !== loadingChunk && it.isLoadCompleted }
      val openingSlow = current.policy.mayAbandonOpeningLoad(current.startedAtMs != null, completed, current.usesEncoder(format)) &&
        elapsedMs > maxOf(current.policy.openingAbandonMinMs.toDouble(), durationUs / 1000.0 * 1.5)
      if (!openingSlow && !current.abandon.shouldAbandon(format.id, durationUs, current.targetDurationUs, elapsedMs)) return false
      val bitrate = format.bitrate
      val lower = holdLower(current, bitrate, now)
      if (lower) {
        cancellingChunk = loadingChunk
        replaceTarget = null
        current.clearTransfers()
        Log.d("vela-media3", "adaptive vod cancel bitrate=$bitrate cap=${retry.lowerCap} loadMs=${now - pendingSinceMs} segmentMs=${durationUs / 1000}")
      }
      return lower
    }

    private fun holdLower(current: Item, bitrate: Int, now: Long, adjacent: Boolean = false): Boolean {
      val formats = (0 until length()).map(::getFormat)
      val fromHeight = formats.firstOrNull { it.bitrate == bitrate }?.height ?: 0
      val lowerFormats = formats.filterIndexed { index, it ->
        !isTrackExcluded(index, now) && it.bitrate in 1 until bitrate &&
          current.policy.canChangeRungHeight(current.usesEncoder(it), fromHeight, it.height)
      }
      val failedUpgrade = bitrate.takeIf { adjacent || it == current.checkingEncoderBitrate || it == firstUpperBitrate }
      val lower = (if (failedUpgrade != null) lowerFormats.firstOrNull()
        else lowerFormats.firstOrNull { !current.needsStartup(it) } ?: lowerFormats.firstOrNull())?.bitrate
      if (!retry.retreat(now, lower, failedUpgrade)) return false
      Log.d("vela-media3", "adaptive vod retreat bitrate=$bitrate cap=${retry.lowerCap} failedUpgrade=$failedUpgrade")
      if (failedUpgrade != null && failedUpgrade == firstUpperBitrate) {
        steppedUp = false
        firstUpperBitrate = 0
      }
      return true
    }
  }
}
