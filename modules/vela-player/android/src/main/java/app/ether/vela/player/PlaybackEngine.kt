package app.ether.vela.player

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import android.view.Surface
import androidx.media3.common.*
import androidx.media3.common.text.CueGroup
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.DefaultLivePlaybackSpeedControl
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.LivePlaybackSpeedControl
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.hls.HlsManifest
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.mediacodec.MediaCodecRenderer.DecoderInitializationException
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.mediacodec.MediaCodecUtil
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ExtractorsFactory

/** One engine per full-screen or preview session. No alternate local decoder engine. */
internal interface PlaybackEngine {
  val liveWindowSeconds: Double
  val state: PlayerState
  var onChange: () -> Unit
  var onFailure: (Int, Boolean, Boolean, Long?) -> Unit
  var onSubtitleCues: (CueGroup) -> Unit
  fun load(url: Uri, plan: PlaybackPlan?, position: Double?, loop: Boolean = false, recoveryAtMs: Double? = null, windowOffset: Boolean = false, keepAdaptive: Boolean = false)
  fun attach(surface: Surface?)
  fun play(playing: Boolean)
  fun setForeground(foreground: Boolean)
  fun stopPlayback()
  fun setAudioShaping(value: ShapingSettings?) {}
  fun warmAdmission(fields: Map<String, Any?>) {}
  fun volume(value: Float)
  fun seek(seconds: Double, preferSync: Boolean = false, publishedPosition: Double? = null)
  fun seekToDefaultPosition()
  fun windowedSubtitle(url: Uri?) {}
  fun imageSubtitle(selected: Boolean, window: PgsPlaybackWindow?) {}
  fun select(type: String, id: Long?)
  /** Subtitle delay in seconds: positive shows cues later (SubtitleDelay). */
  fun subtitleOffset(seconds: Double) {}
  /** Playback speed, pitch kept. The audio output reports the speed it achieved (PlayerState.speed). */
  fun speed(value: Double) {}
  fun livePace(value: Float) {}
  val assTrackSelected: Boolean
  fun resetBitstreamQuiet() {}
  /** Draws the selected ASS/SSA track at the playing position: -1 none selected, 0 unchanged, 1 drawn, 2 blank. */
  fun renderAss(bitmap: android.graphics.Bitmap, topEdge: Int, minimumTextPixels: Float, force: Boolean): Int
  fun release()
  /** Stops now and releases once the decoder has wound down, without holding the caller meanwhile. */
  fun releaseSoon() = release()
  /** The player the system's media session shows (MediaSessionHub), for a full-screen engine. */
  val sessionPlayer: Player? get() = null
  val preparingSource: Boolean get() = false
  /** A position on the engine's media clock as title time (a server HLS may start mid-title). */
  fun titleSeconds(mediaSeconds: Double): Double = mediaSeconds
}

/** `shared`: a multiview tile playing beside others. It never takes audio focus or a tunneled decoder
 * (most TVs have one), and buffers like a live preview so four fit in memory. */
internal class Media3Engine(
  private val context: Context,
  private val preview: Boolean,
  live: Boolean = false,
  private val shared: Boolean = false,
  output: OutputPreferences = OutputPreferences(),
  lowLatency: Boolean = false,
  private val displaySwitchActive: () -> Boolean = { false },
  private val tunneledPlayback: TunneledPlaybackRecovery = TunneledPlaybackRecovery(),
  private val canRejectVideoTrial: () -> Boolean = { false },
  initialShaping: ShapingSettings? = null,
  private var continuation: AdaptiveContinuation? = null,
  /** Opened as a preview, also when the same engine later carries full screen. */
  opensAsPreview: Boolean = preview,
) : PlaybackEngine {
  override val state = PlayerState().also {
    it.format.displayHdr = { if (preview) emptyList() else PlayerCapabilities.displayHdr(context, activeMode = true) }
  }
  override var onChange: () -> Unit = {}
  override var onFailure: (Int, Boolean, Boolean, Long?) -> Unit = { _, _, _, _ -> }
  override var onSubtitleCues: (CueGroup) -> Unit = {}
  var onNoisyPause: () -> Unit = {}
  private val main = Handler(Looper.getMainLooper())
  private val adaptiveVod = context.getSystemService(ActivityManager::class.java).let { manager ->
    val availableMemory = manager?.takeUnless { preview || shared }?.let { service ->
      ActivityManager.MemoryInfo().also(service::getMemoryInfo).availMem
    }
    AdaptiveVod(playbackBufferBytes(preview, shared, manager?.memoryClass, availableMemory))
  }
  private val selector = DefaultTrackSelector(context, adaptiveVod.tracks)
  private val grant = MediaAccessStore.current
  /** Media bytes this engine has received (the snapshot's loadProgress). */
  private val received = java.util.concurrent.atomic.AtomicLong()
  private val allocator = androidx.media3.exoplayer.upstream.DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE)
  private val memoryCallbacks = object : ComponentCallbacks2 {
    override fun onConfigurationChanged(newConfig: Configuration) = Unit
    override fun onLowMemory() = allocator.reset()
    override fun onTrimMemory(level: Int) {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) onLowMemory()
    }
  }
  private var bufferStart: Double? = null
  private val buffering = playbackBuffering(preview || shared, live, lowLatency, fastLivePreview = opensAsPreview)
  private val history = PlaybackHistory(buffering, adaptiveVod.targetBytes)
  private val subtitleDelay = SubtitleDelay()
  /** Only full-screen TV video is eligible. The codec decision is held for the loaded item. */
  private val tunnels = !preview && !shared && context.resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK == Configuration.UI_MODE_TYPE_TELEVISION
  init {
    if (tunnels) TunneledDecoders.warmLiveCodecs()
  }
  private var loadCanTunnel = false
  private val holdsTunnel: Boolean get() = !released && selector.parameters.tunnelingEnabled && player.playbackState != Player.STATE_IDLE
  private var pendingTunnelCheck: Any? = null
  override val preparingSource: Boolean get() = pendingTunnelCheck != null
  private val tunneledStore = if (tunnels) TunneledAttemptStore(context) else null
  private var audioSink: androidx.media3.exoplayer.audio.AudioSink? = null
  private val startupSelector = tunneledStore?.let { store ->
    TunneledTrackSelector(selector, store) { format ->
      format.sampleMimeType != MimeTypes.AUDIO_RAW && audioSink?.supportsFormat(format) == true
    }
  }
  private var startupHasFrame = false
  private var foreground = true
  /** libass for full-screen ASS/SSA; null keeps Media3's own SSA cues. */
  private val ass: AssSubtitles? = if (preview || shared) null else AssSubtitles.create()
  /** The original file being played, whose attached fonts libass may need. */
  @Volatile private var originalUri: Uri? = null
  private val fontLoader = if (ass != null) java.util.concurrent.Executors.newSingleThreadExecutor() else null
  /** Format id of the selected subtitle track when libass draws it. */
  private var assTrack: String? = null
  override val assTrackSelected get() = assTrack != null
  /** The last video frame sent to the display: its media time and system release time (nanoTime). */
  @Volatile private var framePts = -1L
  @Volatile private var frameRelease = 0L
  // Facts from the loading thread reach the state on the main thread.
  private val taps = TapPolicy(
    ass = ass,
    dolbyVisionDecoderProfiles = PlayerCapabilities.dolbyVisionDecoderProfiles(),
    convertsDolbyVision = DolbyVision.convertsProfile7,
    dolbyVisionBaseLayer = output.baseLayer,
    onTrueHd = { id, atmos ->
      Log.i("vela-media3", "truehd major sync: atmos $atmos")
      main.post { state.format.trueHdAtmos[id.orEmpty()] = atmos }
    },
    onDolbyVision = { id, profile, action ->
      Log.i("vela-media3", "dolby vision profile $profile: $action")
      main.post { state.format.dolbyVision[id.orEmpty()] = profile to action }
    },
  )
  private val extractors: ExtractorsFactory =
    if (preview) DefaultExtractorsFactory() else TappedExtractorsFactory(DefaultExtractorsFactory(), taps)
  private val displayHdr = PlayerCapabilities.displayHdr(context)
  /** Decoded PCM shaped for a low-RAM device or an unknown sink (PcmFit.kt). */
  private val pcmLimit = if (preview) null else runCatching { AudioRoute.pcmLimit(context) }.getOrNull()
  private val bitstreamStall = BitstreamStall()
  private val audioRecovery = AudioSinkRecovery()
  private val audioDecoderFallback = AudioDecoderFallback(FfmpegLibrary::supportsFormat)
  private val shaping = ShapingControl(initialShaping)
  private var audioFallbackPending = false
  private var released = false
  @Volatile private var videoEnded = false
  @Volatile private var previewStartup: PreviewStartup? = null
  private val sidecars = SidecarFiles { file -> main.post { sidecarFailed(file) } }
  private val mediaDataSource = ScopedMediaDataSource.Factory(grant, received,
    bodyTransfer = { spec ->
      val startup = previewStartup
      if (startup != null && !startup.segmentLogged) {
        MediaBodyTransfer(onFirstByte = {
          if (startup.firstBytes.size < 24) {
            startup.firstBytes.putIfAbsent(spec.uri to spec.position, SystemClock.elapsedRealtime())
          }
        }) { _, _, _, _ -> }
      } else adaptiveVod.item?.let {
        it.ladder.initRequested(spec.uri.path)
        it.throughput.open(spec)
      }
    },
    isOriginal = { it == originalUri },
    sidecars = sidecars,
  )
  private val subtitleParsers = SidecarSubtitleParsers(unreadable = { id -> main.post { subtitleUnavailable(id) } })
  private val mediaErrors = object : DefaultLoadErrorHandlingPolicy() {
    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
      if (sidecars.owns(info.loadEventInfo.dataSpec.uri.toString())) return SidecarFiles.retryDelayMs(info.errorCount)
      val refused = generateSequence(info.exception as Throwable?) { it.cause }.filterIsInstance<MediaHttpFailure>().firstOrNull()
      // The controller owns bounded retries for HTTP refusals, including Retry-After.
      return if (refused != null && transientMediaHttpStatus(refused.status)) C.TIME_UNSET else super.getRetryDelayMsFor(info)
    }
  }
  private val defaultMediaSources = DefaultMediaSourceFactory(mediaDataSource, extractors)
    .setSubtitleParserFactory(subtitleParsers)
    .setLoadErrorHandlingPolicy(mediaErrors)

  @Volatile private var liveCadence: LivePlaylistCadence? = null
  private var appliedLivePace = 1f
  /** What the live clock runs at; Media3 keeps its own live adjustment out of playbackParameters. */
  @Volatile private var liveClockSpeed = 1f
  private var liveDistance = LiveDistanceLog { Log.i("vela-live", it) }
  private var liveStandstill = LiveStandstill()
  private var hasManualSpeed = false
  /** Above 1 while the channel makes up time it lost (core live/pace.ts). */
  @Volatile private var catchUpPace = 1f
  /** Building the reserve goes first; making up lost time never runs a low buffer down. */
  private fun liveRate(bufferedUs: Long): Float {
    val building = liveCadence?.pace?.speed(bufferedUs) ?: 1f
    return if (building < 1f) building else if (bufferedUs < LIVE_START_BUFFER_US) 1f else catchUpPace
  }
  private val liveOffsetControl = DefaultLivePlaybackSpeedControl.Builder().build()
  private val liveSpeed = object : LivePlaybackSpeedControl by liveOffsetControl {
    override fun getTargetLiveOffsetUs(): Long =
      if (liveCadence?.pace != null) liveOffsetControl.targetLiveOffsetUs else C.TIME_UNSET

    override fun getAdjustedPlaybackSpeed(liveOffsetUs: Long, bufferedDurationUs: Long): Float =
      liveRate(bufferedDurationUs).also { liveClockSpeed = it }
  }

  private val mediaSources = object : MediaSource.Factory by defaultMediaSources {
    override fun createMediaSource(item: MediaItem): MediaSource {
      val config = item.localConfiguration
      // Media3's default factory attaches sidecar tracks and preserves their format ids.
      if (plan?.live != true || config?.mimeType != MimeTypes.APPLICATION_M3U8 ||
          config.subtitleConfigurations.isNotEmpty() ||
          plan?.lowLatencySeconds != null) {
        liveCadence = null
        return history.wrap(defaultMediaSources.createMediaSource(item))
      }
      val cadence = LivePlaylistCadence()
      liveCadence = cadence
      val pacedItem = item.buildUpon().setLiveConfiguration(
        item.liveConfiguration.buildUpon().setMinPlaybackSpeed(0.95f).build(),
      ).build()
      return HlsMediaSource.Factory(mediaDataSource)
        .setSubtitleParserFactory(subtitleParsers)
        .setLoadErrorHandlingPolicy(mediaErrors)
        .setPlaylistParserFactory(cadence)
        .createMediaSource(pacedItem)
    }
  }

  private val player = ExoPlayer.Builder(context,
    VelaRenderersFactory(context,
      preferDolbyVision = !preview && !output.baseLayer,
      // A preview's TextureView is always SDR; a full-screen surface is SDR where the display has no such HDR.
      wantsSdr = { format -> when (format.colorInfo?.colorTransfer) {
        C.COLOR_TRANSFER_ST2084 -> preview || "hdr10" !in displayHdr
        C.COLOR_TRANSFER_HLG -> preview || "hlg" !in displayHdr
        else -> false
      } },
      onVideoColor = { color ->
        if (!preview && color?.requestedSdr == true)
          Log.i("vela-media3", "hdr to sdr tone mapping requested; decoder output transfer=${color.transfer}")
        main.post { state.format.videoColor = color }
      },
      subtitleDelay = subtitleDelay.takeIf { !preview },
      decodeAll = output.decodeAll && !preview,
      shaping = shaping.takeUnless { preview },
      takesBitstream = { shaping.requested == null && !audioRecovery.decodeOnly && AudioRoute.takesBitstream(context) },
      preferPcm = { mime -> tunneledStore?.policy?.preferPcm(mime) == true },
      onAudioSinkBuilt = { audioSink = it },
      onEncodedSinkError = if (preview || shared) null else ::onEncodedSinkError,
      pcmLimit = pcmLimit,
      onVideoEnded = { videoEnded = it },
    ).setEnableDecoderFallback(true)
      // Float PCM keeps 24-bit lossless sources (FLAC, ALAC, FFmpeg-decoded TrueHD and DTS-HD MA) whole;
      // without it DefaultAudioSink truncates every high-resolution stream to 16 bits.
      .setEnableAudioFloatOutput(!preview && !shared)
      // Speed at the AudioTrack, which time-stretches float PCM (VelaRenderersFactory.buildAudioSink).
      .setEnableAudioOutputPlaybackParameters(!preview && !shared)
      .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
      .setMediaCodecSelector { mimeType, secure, tunneling ->
        if (audioDecoderFallback.excludes(mimeType, secure) ||
          usesFfmpegFlac(mimeType, secure, FfmpegLibrary::supportsFormat)) emptyList()
        else MediaCodecSelector.DEFAULT.getDecoderInfos(mimeType, secure, tunneling)
      })
    // Foreground streaming needs consistent Wi-Fi latency as well as an awake display.
    // Media3 releases both locks on pause, background pause and engine release.
    .setWakeMode(C.WAKE_MODE_NETWORK)
    .setTrackSelector(startupSelector ?: selector)
    .setMediaSourceFactory(mediaSources)
    .setLivePlaybackSpeedControl(liveSpeed)
    .setLoadControl(adaptiveVod.loadControl(buffering, allocator) {
      if (liveCadence?.pace != null) LIVE_START_BUFFER_US else 0L
    })
    .build()
  override val liveWindowSeconds: Double get() = player.duration.takeIf { it > 0 }?.div(1000.0) ?: Double.NaN
  override val sessionPlayer: Player get() = player
  fun setAudioFocus(ownsFocus: Boolean) {
    player.setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), ownsFocus)
    player.setHandleAudioBecomingNoisy(ownsFocus)
  }
  override fun titleSeconds(mediaSeconds: Double): Double =
    timeshiftStart()?.plus(mediaSeconds) ?: timeline.titleTime(mediaSeconds)
  private val playbackHandler by lazy { Handler(player.playbackLooper) }
  private var plan: PlaybackPlan? = null
  private var timeline = MediaTimeline()
  private var subtitleSeek: SubtitleSeek? = null
  private var redrawAss = false
  private var windowedTrack: Uri? = null
  private val windowed = WindowedSubtitles(main, grant,
    {
      val seek = subtitleSeek
      val positionMs = if (seek == null) player.currentPosition else seek.targetMs
      positionMs?.let { subtitleMicros(it, subtitleDelay.offsetUs) }
    },
    { subtitleSeek != null }, { onSubtitleCues(it) })
  private val imageWindow = ImageSubtitleWindow(main,
    { if (subtitleSeek != null) null
      else titleSeconds(player.currentPosition / 1000.0) * 1000 - subtitleDelay.offsetUs / 1000.0 },
    { onSubtitleCues(it) })
  private var imageSubtitleSelected = false
  override fun imageSubtitle(selected: Boolean, window: PgsPlaybackWindow?) {
    // Media3's deselection emits a clear we suppress while the external track owns the layer.
    if (selected && !imageSubtitleSelected) onSubtitleCues(CueGroup.EMPTY_TIME_ZERO)
    imageSubtitleSelected = selected
    imageWindow.set(window)
  }
  private var timeshiftSeek: Double? = null
  private var reportTimeshiftEviction = false
  private var refused = false
  private val videoTrial = VideoCapabilityTrial()
  private var selectedVideoSupport = VideoSupport.NONE
  private var remoteVideo = false
  private var videoSurface: Surface? = null
  private var loggedLiveWindow = false
  private val choices = mutableMapOf<Long, Pair<Tracks.Group, Int>>()
  private val liveWindow = Timeline.Window()
  private val tick = object : Runnable {
    override fun run() { update(); main.postDelayed(this, 250) }
  }

  private var tracedVideoLoad = false

  private class PreviewStartup(val actionId: String) {
    val firstBytes = ConcurrentHashMap<Pair<Uri, Long>, Long>()
    @Volatile var segmentLogged = false
  }

  private fun trace(event: String, vararg facts: Pair<String, Any?>, time: AnalyticsListener.EventTime? = null,
                    atMs: Long = time?.realtimeMs ?: SystemClock.elapsedRealtime()) {
    val source = plan ?: return
    val id = source.playActionId ?: return
    PlayStartLog.mark(id, event, atMs, "sourceGeneration" to source.sourceGeneration,
      "seekGeneration" to source.seekGeneration, "bufferMs" to (time?.totalBufferedDurationMs ?: player.totalBufferedDuration), *facts)
  }

  private fun traceFormat(event: String, format: Format?, time: AnalyticsListener.EventTime, reason: Int? = null,
                          estimateBps: Long? = null) {
    if (plan?.playActionId == null) return
    trace(event, "formatId" to format?.id, "mime" to format?.sampleMimeType, "codecs" to format?.codecs,
      "width" to format?.width, "height" to format?.height, "bitrateBps" to format?.bitrate,
      "sampleRate" to format?.sampleRate, "channels" to format?.channelCount, "reason" to reason,
      "estimateBps" to estimateBps, time = time)
  }

  private fun isVideoLoad(data: MediaLoadData): Boolean {
    if (data.trackType == C.TRACK_TYPE_VIDEO) return true
    val format = data.trackFormat ?: return false
    return data.trackType == C.TRACK_TYPE_DEFAULT &&
      (format.height > 0 || MimeTypes.isVideo(format.sampleMimeType) || MimeTypes.getVideoMediaMimeType(format.codecs) != null)
  }

  init {
    context.applicationContext.registerComponentCallbacks(memoryCallbacks)
    ass?.onFirstTrack = { main.post(::loadAttachedFonts) }
    if (!preview) Log.i("vela-media3", "dolby vision decoder profiles 0x${Integer.toHexString(taps.dolbyVisionDecoderProfiles.fold(0) { a, b -> a or b })}; " +
      "profile 7 conversion ${taps.convertsDolbyVision}; float output ${!shared && pcmLimit == null}; pcm limit $pcmLimit")
    setAudioFocus(!preview && !shared)
    // Media3's renderer handles Surface frame-rate hints. Never let previews write them.
    player.setVideoChangeFrameRateStrategy(C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_OFF)
    selector.parameters = selector.buildUponParameters()
      .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, preview)
      .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, preview)
      .setTunnelingEnabled(false)
      .build()
    // Subtitles drawn by libass follow the picture on screen, not the audio clock.
    if (ass != null) player.setVideoFrameMetadataListener { presentationTimeUs, releaseTimeNs, _, _ ->
      framePts = presentationTimeUs
      frameRelease = releaseTimeNs
    }
    player.addAnalyticsListener(object : AnalyticsListener {
      override fun onVideoDecoderReleased(eventTime: AnalyticsListener.EventTime, decoderName: String) {
        Log.i("vela-media3", "video decoder released decoder=$decoderName positionMs=${eventTime.eventPlaybackPositionMs}")
      }
    })
    if (preview) player.addAnalyticsListener(object : AnalyticsListener {
      override fun onRenderedFirstFrame(eventTime: AnalyticsListener.EventTime, output: Any, renderTimeMs: Long) {
        trace("rendered_first_frame", time = eventTime, atMs = renderTimeMs)
      }
      override fun onLoadCompleted(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo,
                                   mediaLoadData: MediaLoadData) {
        val startup = previewStartup ?: return
        if (startup.segmentLogged || mediaLoadData.dataType != C.DATA_TYPE_MEDIA || loadEventInfo.bytesLoaded <= 0) return
        val spec = loadEventInfo.dataSpec
        val firstByte = startup.firstBytes[spec.uri to spec.position]
        startup.segmentLogged = true
        startup.firstBytes.clear()
        PlayStartLog.mark(startup.actionId, "preview_first_media_loaded", eventTime.realtimeMs,
          "requestMs" to loadEventInfo.elapsedRealtimeMs - loadEventInfo.loadDurationMs,
          "firstByteMs" to firstByte, "bytes" to loadEventInfo.bytesLoaded)
      }
    })
    if (!preview) player.addAnalyticsListener(object : AnalyticsListener {
      override fun onRenderedFirstFrame(eventTime: AnalyticsListener.EventTime, output: Any, renderTimeMs: Long) {
        trace("rendered_first_frame", "positionMs" to eventTime.eventPlaybackPositionMs, time = eventTime, atMs = renderTimeMs)
      }
      override fun onAudioPositionAdvancing(eventTime: AnalyticsListener.EventTime, playoutStartSystemTimeMs: Long) {
        trace("audio_sink_advancing", time = eventTime)
      }
      override fun onDownstreamFormatChanged(eventTime: AnalyticsListener.EventTime, mediaLoadData: MediaLoadData) {
        if (isVideoLoad(mediaLoadData)) {
          traceFormat("video_rendition", mediaLoadData.trackFormat, eventTime, mediaLoadData.trackSelectionReason)
        }
      }
      override fun onLoadStarted(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo,
                                 mediaLoadData: MediaLoadData, retryCount: Int) {
        if (plan?.playActionId == null || tracedVideoLoad || mediaLoadData.dataType != C.DATA_TYPE_MEDIA ||
          !isVideoLoad(mediaLoadData)) return
        tracedVideoLoad = true
        traceFormat("first_video_load", mediaLoadData.trackFormat, eventTime, mediaLoadData.trackSelectionReason,
          DefaultBandwidthMeter.getSingletonInstance(context).bitrateEstimate)
      }
      override fun onBandwidthEstimate(eventTime: AnalyticsListener.EventTime, totalLoadTimeMs: Int, totalBytesLoaded: Long, bitrateEstimate: Long) {
        val source = plan ?: return
        Log.d("vela-media3", "bandwidth session=${source.sessionId} sourceGeneration=${source.sourceGeneration} " +
          "seekGeneration=${source.seekGeneration} estimateBps=$bitrateEstimate bytes=$totalBytesLoaded " +
          "sampleMs=$totalLoadTimeMs bufferMs=${eventTime.totalBufferedDurationMs}")
      }
      override fun onLoadCompleted(eventTime: AnalyticsListener.EventTime, loadEventInfo: androidx.media3.exoplayer.source.LoadEventInfo,
                                   mediaLoadData: androidx.media3.exoplayer.source.MediaLoadData) {
        if (!startupHasFrame && mediaLoadData.dataType == C.DATA_TYPE_MANIFEST && loadEventInfo.dataSpec.uri.isHierarchical) {
          val uri = loadEventInfo.dataSpec.uri
          trace("startup_playlist", "opening" to (uri.getQueryParameter("start") == "opening"),
            "cap" to uri.getQueryParameter("maxBitrate")?.toLongOrNull(), "bytes" to loadEventInfo.bytesLoaded,
            "loadMs" to loadEventInfo.loadDurationMs, time = eventTime)
        }
        if (mediaLoadData.dataType != C.DATA_TYPE_MEDIA) return
        val source = plan ?: return
        if (source.live && loadEventInfo.bytesLoaded > 0) state.liveMediaBytes += loadEventInfo.bytesLoaded
        val format = mediaLoadData.trackFormat
        val adaptive = adaptiveVod.item
        if (adaptive != null && isVideoLoad(mediaLoadData) && mediaLoadData.mediaStartTimeMs != C.TIME_UNSET &&
            mediaLoadData.mediaEndTimeMs > mediaLoadData.mediaStartTimeMs &&
            !eventTime.timeline.isEmpty && eventTime.timeline.getWindow(eventTime.windowIndex, Timeline.Window()).mediaItem.mediaId == adaptive.id) {
          adaptive.abandon.loaded(format?.id, loadEventInfo.bytesLoaded)
          val usefulBody = adaptive.loaded(loadEventInfo.dataSpec, loadEventInfo.elapsedRealtimeMs, format,
            eventTime.totalBufferedDurationMs, mediaLoadData.mediaEndTimeMs - mediaLoadData.mediaStartTimeMs,
            loadEventInfo.loadDurationMs)
          if (usefulBody && adaptive.policy.openingBudget == 0 && adaptive.ladder.hasWarmRung) {
            playbackHandler.post { adaptiveVod.warmAfterSample(adaptive) }
          }
        }
        if (source.playActionId != null && !startupHasFrame && isVideoLoad(mediaLoadData)) {
          trace("startup_video_loaded", "formatId" to format?.id, "loadMs" to loadEventInfo.loadDurationMs,
            "mediaEndMs" to mediaLoadData.mediaEndTimeMs, "bytes" to loadEventInfo.bytesLoaded, time = eventTime)
        }
        if (mediaLoadData.trackType != C.TRACK_TYPE_VIDEO) return
        Log.d("vela-media3", "video load session=${source.sessionId} sourceGeneration=${source.sourceGeneration} " +
          "seekGeneration=${source.seekGeneration} height=${format?.height} bitrate=${format?.bitrate} " +
          "selectionReason=${mediaLoadData.trackSelectionReason} mediaStartMs=${mediaLoadData.mediaStartTimeMs} " +
          "mediaEndMs=${mediaLoadData.mediaEndTimeMs} loadMs=${loadEventInfo.loadDurationMs} " +
          "bytes=${loadEventInfo.bytesLoaded} bufferMs=${eventTime.totalBufferedDurationMs}")
      }
      override fun onAudioDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
        trace("audio_decoder_init", "decoder" to decoderName, "initMs" to initializationDurationMs, time = eventTime, atMs = initializedTimestampMs)
        Log.i("vela-media3", "audio decoder $decoderName")
        state.format.audioDecoder = decoderName
      }
      override fun onVideoDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
        trace("video_decoder_init", "decoder" to decoderName, "initMs" to initializationDurationMs, time = eventTime, atMs = initializedTimestampMs)
        Log.i("vela-media3", "video decoder $decoderName")
        videoTrial.reset()
        state.format.videoDecoder = decoderName
        state.format.videoColor = null
      }
      override fun onVideoInputFormatChanged(eventTime: AnalyticsListener.EventTime, format: Format, decoderReuseEvaluation: androidx.media3.exoplayer.DecoderReuseEvaluation?) {
        traceFormat("video_input_format", format, eventTime)
        Log.i("vela-media3", "video input ${format.sampleMimeType} ${format.codecs} ${format.width}x${format.height}@${format.frameRate} ${format.colorInfo}")
        videoTrial.reset()
        state.format.video = format
      }
      override fun onAudioInputFormatChanged(eventTime: AnalyticsListener.EventTime, format: Format, decoderReuseEvaluation: androidx.media3.exoplayer.DecoderReuseEvaluation?) {
        traceFormat("audio_input_format", format, eventTime)
        Log.i("vela-media3", "audio input ${format.sampleMimeType} ${format.codecs} ${format.channelCount}ch ${format.sampleRate}Hz pcm ${format.pcmEncoding}")
        state.format.audio = format
      }
      override fun onAudioTrackInitialized(eventTime: AnalyticsListener.EventTime, audioTrackConfig: androidx.media3.exoplayer.audio.AudioSink.AudioTrackConfig) {
        trace("audio_sink_initialized", "encoding" to audioTrackConfig.encoding, "sampleRate" to audioTrackConfig.sampleRate,
          "tunneling" to audioTrackConfig.tunneling, "offload" to audioTrackConfig.offload, time = eventTime)
        val route = runCatching { AudioRoute.probe(context) }.getOrNull()
        Log.i("vela-media3", "audio output encoding ${audioTrackConfig.encoding} mask 0x${Integer.toHexString(audioTrackConfig.channelConfig)} " +
          "${audioTrackConfig.sampleRate}Hz tunneling ${audioTrackConfig.tunneling} offload ${audioTrackConfig.offload}; route ${route?.route} " +
          "${route?.deviceName} passthrough ${route?.passthrough} max ${route?.maxChannels}ch")
        state.format.audioTrack = audioTrackConfig
        state.format.route = route
      }
      override fun onAudioDisabled(eventTime: AnalyticsListener.EventTime, counters: androidx.media3.exoplayer.DecoderCounters) {
        state.format.audio = null; state.format.audioTrack = null; state.format.audioDecoder = null
      }
      override fun onVideoDisabled(eventTime: AnalyticsListener.EventTime, counters: androidx.media3.exoplayer.DecoderCounters) {
        state.format.video = null; state.format.videoDecoder = null; state.format.videoColor = null
        videoTrial.reset()
      }
    })
    player.addListener(object : Player.Listener {
      override fun onEvents(player: Player, events: Player.Events) { update() }
      override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (!isPlaying) adaptiveVod.item?.playback(null)
        trace("is_playing", "value" to isPlaying)
      }
      override fun onPlaybackStateChanged(playbackState: Int) {
        trace("playback_state", "value" to playbackState)
        if (playbackState == Player.STATE_ENDED) startupSelector?.finish()
        if (!preview && playbackState == Player.STATE_ENDED) {
          Log.i("vela-media3", "ended positionMs=${player.currentPosition} durationMs=${player.duration} tunneling=${player.isTunnelingEnabled}")
        }
      }
      override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) {
        trace("playback_suppression", "reason" to playbackSuppressionReason)
        updateStartupActivity(player.playWhenReady)
      }
      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        trace("play_when_ready", "value" to playWhenReady, "reason" to reason)
        updateStartupActivity(playWhenReady)
        if (playWhenReady) {
          audioRecovery.requestPlay(true)
          return
        }
        val noisy = reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY
        if (audioRecovery.onPlaybackStopped(noisy && displaySwitchActive())) {
          Log.i("vela-media3", "keeping play intent after noisy event during display switch")
          main.post {
            if (!released && player.playerError == null && audioRecovery.resumeAfterNoisy) player.play()
          }
        } else if (noisy) {
          Log.i("vela-media3", "pausing for noisy audio route")
          onNoisyPause()
        }
      }
      override fun onTimelineChanged(timeline: Timeline, reason: Int) {
        val adaptive = adaptiveVod.item
        if (adaptive != null && player.currentMediaItem?.mediaId == adaptive.id) {
          // Ether's renditions share a target duration. Publish it to the playback thread.
          val manifest = player.currentManifest as? HlsManifest
          adaptive.targetDurationUs = manifest?.mediaPlaylist?.targetDurationUs ?: 0
          adaptive.ladder.setManifest(manifest)
        }
        if (plan?.live != true || loggedLiveWindow || timeline.isEmpty) return
        val window = timeline.getWindow(player.currentMediaItemIndex, Timeline.Window())
        if (window.durationMs <= 0) return
        loggedLiveWindow = true
        Log.i("vela-media3", "live window ${window.durationMs / 1000.0}s; initial ${player.currentPosition / 1000.0}s; default ${window.defaultPositionMs / 1000.0}s; speed ${player.playbackParameters.speed}")
      }
      override fun onRenderedFirstFrame() {
        startupHasFrame = true
        videoTrial.renderedFirstFrame()
        state.hasFrame = true
        update()
      }
      // libass draws the selected ASS track; Media3's plainer cues for it would be a second copy.
      override fun onCues(cueGroup: CueGroup) {
        if (subtitleSeek == null && windowedTrack == null && !imageSubtitleSelected) {
          onSubtitleCues(if (assTrack != null) CueGroup.EMPTY_TIME_ZERO else cueGroup)
        }
      }
      override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
        val target = timeline.titleTime(newPosition.positionMs / 1000.0)
        val buffered = state.localSeekRange
        if (oldPosition.mediaItemIndex != newPosition.mediaItemIndex || buffered == null ||
            target < buffered.first || target >= buffered.second) bufferStart = null
        if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
          adaptiveVod.item?.let {
            it.playback(null)
            it.clearTransfers()
          }
        }
        when (reason) {
          Player.DISCONTINUITY_REASON_SEEK, Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT,
          Player.DISCONTINUITY_REASON_AUTO_TRANSITION -> {
            if (subtitleSeek == null) beginSubtitleSeek(newPosition.positionMs)
            videoTrial.pause()
          }
          Player.DISCONTINUITY_REASON_INTERNAL -> videoTrial.pause()
        }
      }
      override fun onTracksChanged(tracks: Tracks) {
        if (refused) return
        if (preview && tracks.isTypeSelected(C.TRACK_TYPE_AUDIO)) Log.i("vela-media3", "preview audio track selected")
        updateTracks(tracks)
        // ExoPlayer can otherwise play supported audio while silently omitting unsupported video.
        val video = tracks.groups.filter { it.type == C.TRACK_TYPE_VIDEO }
        state.hasVideoTrack = video.isNotEmpty()
        val selectedSupport = video.maxOfOrNull { group ->
          (0 until group.length).filter(group::isTrackSelected).maxOfOrNull(group::getTrackSupport) ?: C.FORMAT_UNSUPPORTED_TYPE
        }
        val support = when (selectedSupport) {
          C.FORMAT_HANDLED -> VideoSupport.HANDLED
          C.FORMAT_EXCEEDS_CAPABILITIES -> VideoSupport.EXCEEDS_CAPABILITIES
          else -> VideoSupport.NONE
        }
        if (selectedVideoSupport != support) videoTrial.reset()
        selectedVideoSupport = support
        if (missingPlayableVideo(tracks.groups.isNotEmpty(), video.isNotEmpty(), support,
            plan?.audioOnly != true && plan?.paths?.any { it.expectsVideo } == true)) {
          refuseVideo("missing supported video")
        } else update()
      }
      override fun onPlayerError(error: PlaybackException) {
        val tunneling = player.isTunnelingEnabled
        generateSequence(error as Throwable?) { it.cause }.filterIsInstance<DecoderInitializationException>()
          .firstOrNull()?.let { failure ->
            Log.w("vela-media3", "decoder init failed decoder=${failure.codecInfo?.name ?: "none"} " +
              "mime=${failure.mimeType} tunnelingRequired=$tunneling diagnosticInfo=${failure.diagnosticInfo}")
          }
        if (refused || preparingSource) return
        startupSelector?.finish()
        audioDecoderFallback.retryPosition(player, error)?.let { position ->
          main.post {
            if (!released && player.playerError === error) reprepareAt(position)
          }
          return
        }
        val audioOutputFailed = error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED ||
          error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED
        if (audioOutputFailed && audioFallbackPending) return
        val videoDecoderFailed = tunneling && error is ExoPlaybackException &&
          error.type == ExoPlaybackException.TYPE_RENDERER &&
          (error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ||
            error.errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED) &&
          error.rendererIndex in 0 until player.rendererCount && player.getRendererType(error.rendererIndex) == C.TRACK_TYPE_VIDEO
        // Some TV decoders fail to reconfigure a tunneled stream when a live segment changes format.
        if (tunneledPlayback.reject(tunneling, audioOutputFailed || videoDecoderFailed)) {
          val position = player.currentPosition
          Log.w("vela-media3", "tunneled renderer failed path=${plan?.selectedPathId} code=${error.errorCodeName}; retrying without tunneling at ${position} ms")
          main.post {
            if (!released && player.playerError === error) reprepareAt(position)
          }
          return
        }
        val refused = generateSequence(error as Throwable?) { it.cause }.filterIsInstance<MediaHttpFailure>().firstOrNull()
        val truncated = generateSequence(error as Throwable?) { it.cause }.any { it is OriginalLostFailure }
        Log.w("vela-media3", "playback failed path=${plan?.selectedPathId} code=${error.errorCodeName} " +
          "http=${refused?.status} tunneling=${player.isTunnelingEnabled}")
        onFailure(refused?.status ?: error.errorCode, refused?.status in listOf(401, 403), refused?.originalLost == true || truncated,
          refused?.retryAtMs?.let { (it - System.nanoTime() / 1_000_000).coerceAtLeast(0) })
      }
    })
    main.post(tick)
  }

  fun adaptiveContinuation(): AdaptiveContinuation? = adaptiveVod.item?.let { item ->
    val rung = player.videoFormat?.let { VideoRung(it.height, it.bitrate) }
      ?.takeIf { it.height > 0 && it.bitrate > 0 }
    AdaptiveContinuation(rung ?: item.currentRung, item.resumeLevel)
  }

  override fun load(url: Uri, plan: PlaybackPlan?, position: Double?, loop: Boolean, recoveryAtMs: Double?, windowOffset: Boolean, keepAdaptive: Boolean) {
    audioDecoderFallback.selectItem(plan?.sessionId?.takeIf { it.isNotEmpty() } ?: url.toString())
    windowedSubtitle(null)
    imageWindow.set(null)
    this.plan = plan
    liveCadence = null
    if (appliedLivePace != 1f) {
      appliedLivePace = 1f
      player.playbackParameters = PlaybackParameters.DEFAULT
    }
    tracedVideoLoad = false
    originalUri = url.takeIf { plan?.selectedPath?.isOriginalFile == true }
    timeline = MediaTimeline.of(plan)
    if (!preview) Log.i("vela-media3", "media timeline origin ${timeline.origin}s")
    val clock = plan?.timeshiftClock
    timeshiftSeek = if (clock != null && !windowOffset) {
      recoveryAtMs?.let(clock::broadcastSeconds) ?: position
    } else null
    reportTimeshiftEviction = recoveryAtMs != null
    state.live = null
    state.localSeekRange = null
    bufferStart = null
    state.format.videoColor = null
    state.joiningLive = position == null && plan?.live == true && !plan.startOver
    state.position = position ?: 0.0
    refused = false
    selectedVideoSupport = VideoSupport.NONE
    remoteVideo = url.scheme in listOf("http", "https")
    videoTrial.reset()
    loggedLiveWindow = false
    liveClockSpeed = 1f
    catchUpPace = 1f
    liveDistance = LiveDistanceLog { Log.i("vela-live", it) }
    liveStandstill = LiveStandstill()
    startupHasFrame = false
    previewStartup = if (preview) plan?.playActionId?.let(::PreviewStartup) else null
    val builder = MediaItem.Builder().setUri(url).setTag(plan?.selectedPath?.qualityBitrate)
    val adaptivePolicy = plan?.adaptiveVod?.takeUnless { preview || shared }
    val resume = continuation ?: adaptiveContinuation().takeIf { keepAdaptive }
    continuation = null
    adaptiveVod.item = null
    if (startupSelector != null || adaptivePolicy != null) {
      val id = UUID.randomUUID().toString()
      startupSelector?.start(id)
      adaptiveVod.item = adaptivePolicy?.let {
        val transcode = plan?.selectedPath?.kind == "transcode"
        val ladder = AdaptiveVodLadder(it, plan?.ladder.orEmpty()) { main.post(::update) }
        AdaptiveVod.Item(id, it, transcode, ladder, resume?.rung, resume?.resumeLevel ?: 0)
      }
      builder.setMediaId(id)
    }
    // Keep the normal live path at source speed. The HLS factory enables pacing for eligible sources.
    if (plan?.live == true) builder.setLiveConfiguration(
      MediaItem.LiveConfiguration.Builder()
        .setTargetOffsetMs(plan.lowLatencySeconds?.times(1000)?.toLong()?.coerceAtLeast(250) ?: 18_000)
        .setMinPlaybackSpeed(1f).setMaxPlaybackSpeed(1f).build())

    if (plan?.selectedPath?.transport == "hls") {
      builder.setMimeType(MimeTypes.APPLICATION_M3U8)
      if (plan.selectedSubtitleTrackId == null) select("sub", null)
    }
    if (plan?.selectedPath?.transport == "dash") builder.setMimeType(MimeTypes.APPLICATION_MPD)
    state.failedSubtitles = emptySet()
    sidecars.offer(plan?.subtitleTracks.orEmpty().mapNotNull { sidecarUri(it)?.toString() })
    builder.setSubtitleConfigurations(plan?.subtitleTracks.orEmpty().mapNotNull { track ->
      val uri = sidecarUri(track) ?: return@mapNotNull null
      val mime = when (track.externalFormat?.lowercase()) {
        "srt", "subrip" -> MimeTypes.APPLICATION_SUBRIP
        "ass", "ssa" -> MimeTypes.TEXT_SSA
        else -> MimeTypes.TEXT_VTT
      }
      MediaItem.SubtitleConfiguration.Builder(uri)
        .setId(sidecarSubtitleFormatId(track.id, (timeline.origin * 1_000_000).toLong())).setMimeType(mime)
        .setLanguage(track.language).setLabel(track.name).build()
    })
    player.repeatMode = if (loop) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
    val start = position.takeIf { timeshiftSeek == null }
    if (plan?.playActionId != null) {
      trace("media_prepare", "transport" to plan.selectedPath?.transport,
        "adaptiveVod" to (adaptivePolicy != null),
        "estimateBps" to DefaultBandwidthMeter.getSingletonInstance(context).bitrateEstimate,
        "maxVideoBitrateBps" to selector.parameters.maxVideoBitrate)
    }
    val startMs = start?.let { (timeline.mediaTime(it) * 1000).toLong() }
    beginSubtitleSeek(startMs)
    prepareLoad(builder.build(), startMs ?: C.TIME_UNSET, plan)
  }

  private fun sidecarUri(track: PlanTrack): Uri? =
    if (!track.canRenderExternal || track.isWindowedSubtitle) null else track.externalUrl?.let(MediaAccessStore::resolve)

  private fun sidecarFailed(file: String) {
    if (released) return
    plan?.subtitleTracks.orEmpty().firstOrNull { sidecarUri(it)?.toString() == file }?.let { subtitleUnavailable(it.id) }
  }

  private fun subtitleUnavailable(id: String) {
    if (released || id in state.failedSubtitles || plan?.subtitleTrack(id) == null) return
    Log.w("vela-media3", "subtitle file unavailable; playing on without it")
    state.failedSubtitles += id
    update()
  }

  private fun prepareLoad(item: MediaItem, startMs: Long, plan: PlaybackPlan?) {
    pendingTunnelCheck = null
    val required = if (tunnels) TunneledVideo.requiredMimes(plan) else null
    // A TV shows one tunneled picture. While another player still holds it (the guide keeps the last
    // channel standing under the next), a second one loses its picture when the first is released.
    fun tunnelFree() = tunnelOwner.let { it == null || it === this || !it.holdsTunnel }

    fun applyDecision(unsupported: Set<String>) {
      val free = tunnelFree()
      loadCanTunnel = required != null && unsupported.isEmpty() && free
      if (loadCanTunnel) tunnelOwner = this
      val speed = player.playbackParameters.speed
      val reason = when {
        !tunnels -> "ineligible-player"
        plan?.audioOnly == true -> "audio-only"
        required == null -> "unknown-video-codecs"
        unsupported.isNotEmpty() -> "no-tunneled-hardware-decoder:${unsupported.joinToString(",")}"
        !free -> "tunnel-in-use"
        !tunneledPlayback.enabled(true, 1f) -> "renderer-rejected-or-behind-live"
        speed != 1f -> "non-unit-speed"
        else -> "all-codecs-supported"
      }
      updateTunneling(speed)
      Log.i("vela-media3", "load tunneling=${selector.parameters.tunnelingEnabled} reason=$reason " +
        "required=${required?.joinToString(",") ?: "unknown"}")
    }

    if (required != null && required.any { it !in TunneledDecoders.support }) {
      // Keep the new item idle while scanning so it accepts seeks and play/pause without starting a decoder.
      state.loaded = false
      state.finished = false
      state.failure = null
      player.stop()
      loadCanTunnel = false
      updateTunneling(player.playbackParameters.speed)
      val check = Any()
      pendingTunnelCheck = check
      player.setMediaItem(item, startMs)
      TunneledDecoders.worker.execute {
        val unsupported = TunneledVideo.unsupported(required, TunneledDecoders::query)
        main.post {
          if (released || pendingTunnelCheck !== check) return@post
          pendingTunnelCheck = null
          applyDecision(unsupported)
          player.prepare()
        }
      }
      return
    }

    val unsupported = TunneledVideo.unsupported(required.orEmpty()) { TunneledDecoders.support[it] == true }
    val enabled = required != null && unsupported.isEmpty() && tunnelFree() &&
      tunneledPlayback.enabled(true, player.playbackParameters.speed)
    // Stop the outgoing item before changing its selector parameters.
    if (enabled != selector.parameters.tunnelingEnabled) player.stop()
    applyDecision(unsupported)
    player.setMediaItem(item, startMs)
    player.prepare()
  }

  private fun updateTracks(tracks: Tracks) {
    // Transcoded subtitle formats keep the source MIME type in codecs.
    assTrack = tracks.groups.firstNotNullOfOrNull { group ->
      if (group.type != C.TRACK_TYPE_TEXT) return@firstNotNullOfOrNull null
      (0 until group.length).firstOrNull { group.isTrackSelected(it) }?.let { group.getTrackFormat(it) }
        ?.takeIf { it.codecs == MimeTypes.TEXT_SSA || it.sampleMimeType == MimeTypes.TEXT_SSA }
        ?.id?.takeIf { ass?.has(it) == true }
    }
    choices.clear()
    state.audioId = null
    state.subtitleId = null
    val offsets = mutableMapOf<String, Int>()
    val embeddedSubtitles = plan?.subtitleTracks.orEmpty().filterNot { it.isExternal }.sortedBy { it.streamIndex ?: Int.MAX_VALUE }
    val originalSubtitleIds = mutableSetOf<String>()
    val hls = plan?.selectedPath?.transport == "hls"
    val captionIds = mutableSetOf<String>()
    state.tracks = tracks.groups.flatMap { group ->
      val type = when (group.type) { C.TRACK_TYPE_AUDIO -> "audio"; C.TRACK_TYPE_TEXT -> "sub"; else -> return@flatMap emptyList() }
      (0 until group.length).mapNotNull { index ->
        val format = group.getTrackFormat(index)
        val codec = if (format.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES) format.codecs else format.sampleMimeType
        val captionStandard = if (hls && type == "sub") when (codec) {
          MimeTypes.APPLICATION_CEA608, MimeTypes.APPLICATION_MP4CEA608 -> 608
          MimeTypes.APPLICATION_CEA708 -> 708
          else -> null
        } else null
        val captionService = captionStandard?.let { format.accessibilityChannel.takeIf { channel -> channel > 0 } }
        val captionId = captionStandard?.let { "hls-cc-$it-${captionService ?: 0}" }
        if (captionId != null && (!group.isTrackSupported(index) || !captionIds.add(captionId))) return@mapNotNull null
        if (type == "sub" && originalUri != null && format.id?.let { !originalSubtitleIds.add(it) } == true) {
          return@mapNotNull null
        }
        val id = (choices.size + 1).toLong()
        choices[id] = group to index
        val external = if (captionId == null) plan?.subtitleTracks?.firstOrNull { it.matchesExternalFormat(format.id) } else null
        val ordinal = offsets[type] ?: 0
        if (external == null && captionId == null) offsets[type] = ordinal + 1
        val planned = when {
          captionId != null -> null
          external != null -> external
          originalUri != null && type == "sub" -> embeddedSubtitles.getOrNull(ordinal)
          originalUri != null -> plan?.audioTracks.orEmpty().sortedBy { it.streamIndex ?: Int.MAX_VALUE }.getOrNull(ordinal)
          else -> carriedTrack(
            if (type == "sub") embeddedSubtitles else plan?.audioTracks.orEmpty(),
            format.id, format.label, format.language,
          )
        }
        if (group.isTrackSelected(index)) {
          if (type == "audio") state.audioId = id else state.subtitleId = id
        }
        mapOf("id" to id, "type" to type, "ff-index" to planned?.streamIndex?.toLong(), "external" to (external != null),
          "plan-id" to planned?.id, "supported" to group.isTrackSupported(index), "title" to format.label, "lang" to format.language, "codec" to codec,
          "caption-id" to captionId, "caption-service" to captionService)
      }
    }
  }

  private fun update() {
    if (refused || released) return
    startupSelector?.sample(state.format.audio?.sampleMimeType, startupHasFrame,
      player.isTunnelingEnabled && player.isPlaying)
    val adaptive = adaptiveVod.item?.takeIf { it.id == player.currentMediaItem?.mediaId }
    if (player.isPlaying) adaptive?.playback(player.currentPosition)
    state.adaptiveBody = adaptive?.throughput?.latestBody?.let { mapOf("bytes" to it.bytes, "bps" to it.rateBps) }
    state.warmRung = adaptive?.ladder?.warmHint?.let { mapOf("variant" to it.variant, "attempt" to it.attempt) }
    val window = if (plan?.live == true) currentWindow() else null
    // Media3 cannot invoke its live speed controller without PROGRAM-DATE-TIME.
    // The same buffer-based rule works without a wall clock on those playlists.
    if (!hasManualSpeed) {
      val speed = if (window?.isDynamic == true && window.windowStartTimeMs == C.TIME_UNSET) {
        if (player.isPlaying) liveRate(player.totalBufferedDuration * 1000L) else appliedLivePace
      } else 1f
      if (speed != appliedLivePace) {
        appliedLivePace = speed
        player.playbackParameters = PlaybackParameters(speed)
      }
    }
    val requested = timeshiftSeek
    if (requested != null) {
      if (window == null || window.durationMs <= 0) return
      val clock = plan?.timeshiftClock ?: return
      timeshiftSeek = null
      val placement = clock.placement(requested, window.broadcastStartMs(), window.durationMs / 1000.0)
      when (placement) {
        is TimeshiftPlacement.Seek -> {
          Log.i("vela-media3", "timeshift startup seek ${requested}s to window +${placement.windowSeconds}s")
          val targetMs = (placement.windowSeconds * 1000).toLong()
          beginSubtitleSeek(targetMs)
          player.seekTo(targetMs)
        }
        TimeshiftPlacement.Evicted -> {
          Log.i("vela-media3", "timeshift startup position ${requested}s expired; joining live")
          state.timeshiftRecoveryEvicted = reportTimeshiftEviction
          seekToDefaultPosition()
        }
        TimeshiftPlacement.Live -> seekToDefaultPosition()
      }
    }
    state.audioShapingState = when {
      preview -> null
      shaping.requested == null -> "off"
      shaping.applied == shaping.requested -> "applied"
      else -> "off"
    }
    state.audioWithoutSurface = player.isPlaying && state.audioId != null && videoSurface?.isValid != true
    state.loaded = player.playbackState in listOf(Player.STATE_READY, Player.STATE_ENDED) || state.loaded
    state.paused = !player.playWhenReady && !audioRecovery.resumeAfterNoisy
    val dry = plan?.live == true && liveStandstill.standing(android.os.SystemClock.elapsedRealtime(),
      player.currentPosition, player.totalBufferedDuration, player.isPlaying)
    val waiting = player.playbackState == Player.STATE_BUFFERING || dry
    state.pausedForCache = waiting
    state.finished = player.playbackState == Player.STATE_ENDED
    val windowStart = timeshiftStart(window)
    val positionMs = player.currentPosition
    val mediaPosition = positionMs / 1000.0
    state.livePosition = (windowStart ?: 0.0) + mediaPosition
    val position = mediaPosition.coerceAtLeast(0.0)
    if (window != null && window.durationMs > 0) state.joiningLive = false
    // Before the playlist has loaded, "0" would be the start of the rewind window, hours behind live.
    state.position = plan?.timeshiftClock?.edgeSeconds?.takeIf { state.joiningLive }
      ?: windowStart?.plus(position) ?: timeline.titleTime(position)
    val ready = player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_ENDED
    val seek = subtitleSeek
    if (seek != null && seek.landed(positionMs, ready, android.os.SystemClock.elapsedRealtime())) {
      subtitleSeek = null
      state.seeking = false
      state.publishedSeekPosition = null
      if (seek.needsWindowRefetch(positionMs)) windowed.seek()
      if (windowedTrack == null && !imageSubtitleSelected && assTrack == null) onSubtitleCues(player.currentCues)
    }
    state.live = window?.let { readLiveWindow(it, windowStart ?: 0.0) }
    if (window != null && window.durationMs > 0 && player.playWhenReady) liveDistance.sample(
      android.os.SystemClock.elapsedRealtime(), LiveDistanceLog.Reading(
        edge = (window.durationMs - positionMs) / 1000.0,
        clock = window.broadcastStartMs()?.let { (System.currentTimeMillis() - it - positionMs) / 1000.0 },
        buffered = player.totalBufferedDuration / 1000.0,
        speed = if (appliedLivePace != 1f) appliedLivePace else liveClockSpeed,
        waiting = waiting,
      ), player.isPlaying && !dry)
    // The picture stands already, so this is the moment to leave the tunnel: with the first media after the gap.
    if (liveDistance.stalled && player.isTunnelingEnabled && player.totalBufferedDuration >= LEAVE_TUNNEL_BUFFER_MS &&
        tunneledPlayback.leave()) {
      Log.i("vela-media3", "live stall; playing on without tunneling to catch up")
      updateTunneling(player.playbackParameters.speed)
    }
    if (player.playbackState == Player.STATE_READY && (plan?.live != true || !player.isPlaying || liveStandstill.moved)) {
      state.reconnecting = false
    }
    state.speed = player.playbackParameters.speed.toDouble()
    state.duration = player.duration.takeIf { it != C.TIME_UNSET && it >= 0 }?.div(1000.0)?.let { windowStart?.plus(it) ?: timeline.titleTime(it) }
    state.cacheAhead = (player.bufferedPosition - player.currentPosition).coerceAtLeast(0) / 1000.0
    val ahead = state.cacheAhead ?: 0.0
    state.localSeekRange = if (buffering.historyMs > 0 && player.isCurrentMediaItemSeekable &&
        player.playbackState == Player.STATE_READY && ahead > 0) {
      val start = maxOf(bufferStart ?: state.position, state.position - history.keptMs / 1000.0)
      bufferStart = start
      start to state.position + ahead
    } else null
    checkBitstreamStall()
    state.receivedBytes = received.get()
    val counters = player.videoDecoderCounters
    counters?.ensureUpdated()
    val rendered = counters?.renderedOutputBufferCount?.toLong() ?: 0L
    val dropped = counters?.droppedBufferCount?.toLong() ?: 0L
    if (counters != null) {
      state.droppedFrames = dropped
      state.totalFrames = rendered + dropped
    }
    if (!preview && remoteVideo && selectedVideoSupport == VideoSupport.EXCEEDS_CAPABILITIES &&
        player.isPlaying && videoSurface?.isValid == true && !displaySwitchActive() && canRejectVideoTrial()) {
      // With no broadcast timestamp, HLS keeps a single period whose origin survives playlist slides.
      val windowOriginMs = window?.broadcastStartMs() ?: window?.positionInFirstPeriodMs ?: 0L
      if (videoTrial.observe(android.os.SystemClock.elapsedRealtime(), player.currentPosition, rendered, dropped,
          tunneling = player.isTunnelingEnabled, videoEnded = videoEnded, windowOriginMs = windowOriginMs)) {
        refuseVideo("video decoder failed playback trial (rendered=$rendered dropped=$dropped)")
        return
      }
    } else videoTrial.pause()
    val videoFormat = player.videoFormat
    state.videoBitrate = videoFormat?.bitrate?.takeIf { it > 0 }
    videoFormat?.let { format ->
      state.videoCodec = format.sampleMimeType
      state.frameRate = format.frameRate.toDouble().takeIf { it > 0 }
      val gamma = when (format.colorInfo?.colorTransfer) { C.COLOR_TRANSFER_ST2084 -> "pq"; C.COLOR_TRANSFER_HLG -> "hlg"; else -> "sdr" }
      val size = player.videoSize
      val displaySizeKnown = preview && size.width > 0 && size.height > 0
      val width = if (displaySizeKnown) VideoShape.displayWidth(size.width.toLong(), size.pixelWidthHeightRatio) else format.width.toLong()
      val height = if (displaySizeKnown) size.height.toLong() else format.height.toLong()
      // "w" is the stored width that quality labels name; the picture is laid out at "dw".
      val shownWidth = if (displaySizeKnown) width else VideoShape.displayWidth(width, format.pixelWidthHeightRatio)
      state.videoParams = mapOf("w" to width, "dw" to shownWidth, "h" to height, "gamma" to gamma,
        "light" to if (format.sampleMimeType == MimeTypes.VIDEO_DOLBY_VISION) "dolby-vision" else "")
    }
    onChange()
  }

  private fun currentWindow(): Timeline.Window? {
    val timeline = player.currentTimeline
    if (timeline.isEmpty || player.currentMediaItemIndex >= timeline.windowCount) return null
    return timeline.getWindow(player.currentMediaItemIndex, liveWindow)
  }

  private fun Timeline.Window.broadcastStartMs(): Long? = windowStartTimeMs.takeIf { it != C.TIME_UNSET }

  private fun timeshiftStart(window: Timeline.Window? = currentWindow()): Double? =
    window?.let { plan?.timeshiftClock?.windowStartSeconds(it.broadcastStartMs()) }

  /** The live window uses the same clock as position. EVENT playlists grow from programme start. */
  private fun readLiveWindow(window: Timeline.Window, start: Double): LiveWindow? {
    val durationMs = window.durationMs
    if (durationMs == C.TIME_UNSET || durationMs <= 0) return null
    val target = window.liveConfiguration?.targetOffsetMs?.takeIf { it != C.TIME_UNSET && it > 0 }
    val playlist = (player.currentManifest as? HlsManifest)?.mediaPlaylist
    val segment = playlist?.targetDurationUs?.takeIf { it > 0 }?.div(1_000_000.0)
    return LiveWindow(start = start, edge = start + durationMs / 1000.0, latency = target?.div(1000.0) ?: 6.0,
      segment = segment ?: 2.0, source = if (playlist != null) "playlist" else "seekable")
  }

  override fun attach(surface: Surface?) {
    if (videoSurface !== surface) videoTrial.reset()
    videoSurface = surface
    player.setVideoSurface(surface)
  }

  private fun refuseVideo(reason: String) {
    refused = true
    Log.w("vela-media3", "$reason path=${plan?.selectedPathId} tunneling=${player.isTunnelingEnabled}")
    stopPlayback()
    onFailure(PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED, false, false, null)
  }

  override fun resetBitstreamQuiet() = bitstreamStall.resetQuiet()

  /** A passthrough track that never starts holds the picture still: decode instead, from where it stands. */
  private fun checkBitstreamStall() {
    if (preview || shared) return
    val track = state.format.audioTrack
    val bitstream = track != null && !androidx.media3.common.util.Util.isEncodingLinearPcm(track.encoding)
    val playing = player.playbackState == Player.STATE_READY && player.playWhenReady &&
      player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE
    if (!bitstreamStall.check(bitstream, playing, player.currentPosition, android.os.SystemClock.elapsedRealtime())) return
    Log.w("vela-media3", "bitstream output ${track?.encoding} never started; decoding from ${player.currentPosition} ms")
    AudioRoute.markBitstreamStalled(context)
    // A fresh preparation selects tracks again, and the sink now declines every bitstream.
    val position = player.currentPosition
    windowedSubtitle(null)
    reprepareAt(position)
  }

  private fun onEncodedSinkError() {
    if (!audioRecovery.rejectEncodedOutput()) return
    main.post {
      if (released) return@post
      audioFallbackPending = true
      // Let the in-flight renderer error reach the application before preparing the same item.
      main.post recover@{
        if (released) return@recover
        audioFallbackPending = false
        val position = player.currentPosition
        Log.w("vela-media3", "encoded audio sink failed; preparing PCM from ${position} ms (playWhenReady=${audioRecovery.wantsPlay})")
        reprepareAt(position)
      }
    }
  }

  override fun stopPlayback() {
    pendingTunnelCheck = null
    adaptiveVod.item?.ladder?.reset()
    stopPlayer()
  }

  private fun stopPlayer(): Long? {
    val generation = startupSelector?.finish()
    startupHasFrame = false
    player.stop()
    return generation
  }

  private fun reprepareAt(positionMs: Long) {
    if (pendingTunnelCheck != null) return
    // Reopen selection on Media3's playback thread, after its queued stop and before prepare.
    val id = player.currentMediaItem?.mediaId
    val startup = startupSelector
    val generation = stopPlayer()
    if (startup != null && generation != null && id != null) {
      player.createMessage { _, _ -> startup.restart(id, generation) }.send()
    }
    updateTunneling(player.playbackParameters.speed)
    beginSubtitleSeek(positionMs, publishedPosition = state.publishedSeekPosition)
    player.seekTo(positionMs)
    play(audioRecovery.wantsPlay)
    player.prepare()
  }

  private fun updateStartupActivity(playing: Boolean) {
    startupSelector?.setActive(foreground && playing &&
      player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE)
  }

  override fun setForeground(foreground: Boolean) {
    this.foreground = foreground
    updateStartupActivity(player.playWhenReady)
  }

  override fun play(playing: Boolean) {
    audioRecovery.requestPlay(playing)
    updateStartupActivity(playing)
    player.playWhenReady = playing
  }
  override fun volume(value: Float) {
    player.volume = value
    // Ambient views start with audio disabled. Enable the track when a viewer unmutes the preview.
    if (preview && value > 0f && selector.parameters.disabledTrackTypes.contains(C.TRACK_TYPE_AUDIO)) {
      selector.parameters = selector.buildUponParameters().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false).build()
    }
  }
  override fun subtitleOffset(seconds: Double) {
    subtitleDelay.set(seconds)
    windowed.seek()
  }
  private fun updateTunneling(speed: Float) {
    val enabled = tunneledPlayback.enabled(loadCanTunnel, speed)
    if (enabled != selector.parameters.tunnelingEnabled) {
      selector.parameters = selector.buildUponParameters().setTunnelingEnabled(enabled).build()
    }
  }

  override fun setAudioShaping(value: ShapingSettings?) {
    if (preview || shaping.requested == value) return
    val activeChanged = (shaping.requested == null) != (value == null)
    val format = state.format.audio?.takeUnless { it.sampleMimeType == MimeTypes.AUDIO_RAW }
    val previouslyDirect = activeChanged && format != null && audioSink?.supportsFormat(format) == true
    shaping.requested = value
    val nowDirect = activeChanged && format != null && audioSink?.supportsFormat(format) == true
    if (previouslyDirect != nowDirect && player.currentMediaItem != null) {
      // A retained encoded renderer cannot change its decoder by updating a PCM processor.
      // Prepare the same item at its playhead only when crossing the passthrough boundary.
      shaping.applied = null
      reprepareAt(player.currentPosition)
    }
    // PCM-only changes reach both processor paths on the next buffer, without a seek.
    update()
  }

  override fun speed(value: Double) {
    hasManualSpeed = value != 1.0
    appliedLivePace = 1f
    updateTunneling(value.toFloat())
    player.playbackParameters = PlaybackParameters(value.toFloat())
  }
  override fun livePace(value: Float) {
    // Neither a tunneled picture nor a bitstream to a receiver can change speed.
    catchUpPace = if (plan?.live != true || player.isTunnelingEnabled || state.format.passthrough) 1f else value
  }
  override fun warmAdmission(fields: Map<String, Any?>) {
    val active = plan ?: return
    if (fields["sessionId"] != active.sessionId || fields.int("sourceGeneration") != active.sourceGeneration ||
      fields.int("seekGeneration") != active.seekGeneration) return
    val variant = fields.int("variant") ?: return
    val attempt = fields.int("attempt") ?: return
    val admitted = fields["admitted"] as? Boolean ?: return
    adaptiveVod.item?.ladder?.resolveWarm(variant, attempt, admitted)
  }

  private fun beginSubtitleSeek(targetMs: Long?, preferSync: Boolean = false, publishedPosition: Double? = null) {
    subtitleSeek = SubtitleSeek(targetMs, preferSync)
    state.seeking = true
    state.publishedSeekPosition = publishedPosition
    framePts = -1
    redrawAss = true
    windowed.seek()
    imageWindow.seek()
    onSubtitleCues(CueGroup.EMPTY_TIME_ZERO)
  }

  override fun seek(seconds: Double, preferSync: Boolean, publishedPosition: Double?) {
    val target = timeshiftStart()?.let { (seconds - it).coerceAtLeast(0.0) } ?: timeline.mediaTime(seconds)
    val targetMs = (target * 1000).toLong()
    val range = state.localSeekRange
    if (!preferSync || range == null || seconds < range.first || seconds >= range.second) {
      beginSubtitleSeek(targetMs, publishedPosition = publishedPosition)
      player.seekTo(targetMs)
      return
    }
    // Stay in retained samples and within the session's 1.5-second landing tolerance.
    val before = ((seconds - range.first) * 1_000_000).toLong().coerceIn(0, 1_250_000)
    val after = ((range.second - seconds) * 1_000_000).toLong().minus(1_000).coerceIn(0, 1_250_000)
    val previous = player.seekParameters
    player.setSeekParameters(SeekParameters(before, after))
    try {
      beginSubtitleSeek(targetMs, preferSync = true)
      player.seekTo(targetMs)
    } finally {
      player.setSeekParameters(previous)
    }
  }
  override fun seekToDefaultPosition() {
    timeshiftSeek = null
    beginSubtitleSeek(null)
    player.seekToDefaultPosition()
  }

  override fun windowedSubtitle(url: Uri?) {
    if (windowedTrack == url) return
    windowedTrack = url
    if (url != null) select("sub", null)
    windowed.select(url, timeline.origin)
  }

  override fun select(type: String, id: Long?) {
    val trackType = if (type == "audio") C.TRACK_TYPE_AUDIO else C.TRACK_TYPE_TEXT
    // The controller reconciles tracks on each tick. A disabled track type already satisfies Off.
    if (id == null && trackType in selector.parameters.disabledTrackTypes) return
    val params = selector.buildUponParameters().clearOverridesOfType(trackType).setTrackTypeDisabled(trackType, id == null)
    if (type == "sub" && windowedTrack != null && id != null) windowedSubtitle(null)
    val choice = choices[id]
    if (choice != null) params.addOverride(TrackSelectionOverride(choice.first.mediaTrackGroup, choice.second))
    selector.parameters = params.build()
  }
  /** Reads the fonts attached to the original (Matroska attachments) for libass, once, off the main thread. */
  private fun loadAttachedFonts() {
    val ass = ass ?: return
    val uri = originalUri ?: return
    val source = ScopedMediaDataSource.Factory(grant)
    fontLoader?.execute {
      val fonts = runCatching { MatroskaAttachments.fonts { position, length -> readAttachmentRange(source, uri, position, length) } }
        .onFailure { Log.w("vela-media3", "attached fonts unreadable: ${it.javaClass.simpleName}") }.getOrDefault(emptyList())
      Log.i("vela-media3", "attached fonts: ${fonts.size}")
      ass.addFonts(fonts)
    }
  }

  override fun renderAss(bitmap: android.graphics.Bitmap, topEdge: Int, minimumTextPixels: Float, force: Boolean): Int {
    val track = assTrack ?: return -1
    if (subtitleSeek != null) return 2
    val width = (state.videoParams["w"] as? Long)?.toInt() ?: 0
    val height = (state.videoParams["h"] as? Long)?.toInt() ?: 0
    // While playing, the picture tracks the last released frame (whose release may be up to a frame ahead).
    val since = (System.nanoTime() - frameRelease) / 1_000_000
    val frameMs = framePts / 1000 + since
    val time = if (player.isPlaying && framePts >= 0 && since in -100..250 &&
      kotlin.math.abs(frameMs - player.currentPosition) < 1000) frameMs else player.currentPosition
    val render = ass?.render(track, subtitleMicros(time, subtitleDelay.offsetUs) / 1000, bitmap, width, height,
      topEdge, minimumTextPixels, force || redrawAss) ?: -1
    redrawAss = false
    return render
  }
  override fun release() {
    released = true
    context.applicationContext.unregisterComponentCallbacks(memoryCallbacks)
    imageWindow.release()
    main.removeCallbacks(tick)
    windowed.release()
    startupSelector?.finish()
    player.release()
    if (tunnelOwner === this) tunnelOwner = null
    allocator.trim()
    fontLoader?.shutdownNow()
    ass?.release()
  }

  // ExoPlayer.release() waits for its playback thread to release the decoder, tens of milliseconds
  // that held the main thread whenever a trailer preview stopped (its hero scrolled away while the
  // viewer was scrolling). stop() hands the decoder's release to that thread instead; the player
  // itself is released once that is done, when release() no longer waits.
  override fun releaseSoon() {
    released = true
    onChange = {}
    onFailure = { _, _, _, _ -> }
    imageSubtitle(false, null)
    onSubtitleCues = {}
    main.removeCallbacks(tick)
    windowedSubtitle(null)
    stopPlayback()
    main.postDelayed({ release() }, RELEASE_AFTER_STOP_MS)
  }
}

private const val RELEASE_AFTER_STOP_MS = 1_000L

private const val LEAVE_TUNNEL_BUFFER_MS = 250L

/** The player that last took the TV's tunneled video path. Main thread only. */
private var tunnelOwner: Media3Engine? = null

/** The codec list is process-wide. Only the worker fills missing entries, including negative results. */
private object TunneledDecoders {
  private val cached = ConcurrentHashMap<String, Boolean>()
  val support: Map<String, Boolean> = cached
  val worker = Executors.newSingleThreadExecutor()
  private val warming = AtomicBoolean()

  fun warmLiveCodecs() {
    if (!warming.compareAndSet(false, true)) return
    worker.execute {
      val startMs = SystemClock.elapsedRealtime()
      val avc = query(MimeTypes.VIDEO_H264)
      val hevc = query(MimeTypes.VIDEO_H265)
      Log.i("vela-media3", "tunneled decoder scan elapsedMs=${SystemClock.elapsedRealtime() - startMs} avc=$avc hevc=$hevc")
    }
  }

  fun query(mime: String): Boolean = cached.getOrPut(mime) {
    try {
      MediaCodecUtil.getDecoderInfos(mime, false, true).any { it.hardwareAccelerated }
    } catch (_: MediaCodecUtil.DecoderQueryException) {
      false
    }
  }
}
