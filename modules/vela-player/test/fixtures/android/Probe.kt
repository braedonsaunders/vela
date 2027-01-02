package app.ether.vela.player

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.DataSpec
import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.net.InetSocketAddress

private fun plan(selected: String = "original", session: String = "one", fallback: String = "idle", alternate: Boolean = true, alternateKind: String = "transcode", extra: List<String> = emptyList()) = PlaybackPlan.from(mapOf(
  "sessionId" to session, "revision" to 1, "sourceGeneration" to 2, "seekGeneration" to 3,
  "selectedPathId" to selected, "fallback" to mapOf("state" to fallback),
  "paths" to (listOf(mapOf("id" to "original", "kind" to "direct", "transport" to "file", "readiness" to "ready")) +
    (if (alternate) listOf(mapOf("id" to "converted", "kind" to alternateKind, "transport" to "hls", "readiness" to "on-demand")) else emptyList()) +
    extra.map { mapOf("id" to it, "kind" to "transcode", "transport" to "hls", "readiness" to "on-demand") })
))!!

fun main(args: Array<String>) {
  if (args.contentEquals(arrayOf("imageSubtitleWindowFormats"))) {
    imageSubtitleWindowFormats.forEach(::println)
    return
  }
  if (args.isNotEmpty()) {
    args.forEach { row ->
      val (hasTracks, hasVideo, support, expectsVideo) = row.split(',')
      println(missingPlayableVideo(hasTracks.toBooleanStrict(), hasVideo.toBooleanStrict(),
        VideoSupport.valueOf(support), expectsVideo.toBooleanStrict()))
    }
    return
  }
  // The TX1's built-in IR driver advertises an alphabetic keyboard, and so does Android's virtual one.
  check(!isHardwareKeyboard(virtual = false, alphabetic = true, external = false, hasHardwareId = false, directional = true))
  check(!isHardwareKeyboard(virtual = true, alphabetic = true, external = false, hasHardwareId = false, directional = true))
  check(!isHardwareKeyboard(virtual = false, alphabetic = false, external = true, hasHardwareId = true, directional = false))
  check(isHardwareKeyboard(virtual = false, alphabetic = true, external = true, hasHardwareId = true, directional = true))
  // API 25 has no external flag. Require device IDs and leave D-pad devices on the on-screen default.
  check(isHardwareKeyboard(virtual = false, alphabetic = true, external = null, hasHardwareId = true, directional = false))
  check(!isHardwareKeyboard(virtual = false, alphabetic = true, external = null, hasHardwareId = true, directional = true))
  check(!isHardwareKeyboard(virtual = false, alphabetic = true, external = null, hasHardwareId = false, directional = false))
  mediaButtonStarts()
  adaptiveVodAbandon()
  adaptiveVodThroughput()
  check(originalDemuxContainers.containsAll(listOf("mkv", "mp4")))
  check(originalDemuxContainers.none { it in setOf("mpegts", "m2ts") })

  check(usesFfmpegFlac("audio/flac", false) { it == "audio/flac" })
  check(!usesFfmpegFlac("audio/flac", false) { false })
  check(!usesFfmpegFlac("audio/flac", true) { error("Secure decoders stay with MediaCodec") })
  check(!usesFfmpegFlac("audio/mp4a-latm", false) { error("AAC stays with MediaCodec") })
  val aac = "audio/mp4a-latm"
  val ac3 = "audio/ac3"
  val fallback = AudioDecoderFallback { it == aac || it == ac3 }
  fallback.selectItem("live")
  check(!fallback.excludes(aac, secure = false))
  check(fallback.retry(aac))
  check(fallback.excludes(aac, secure = false))
  check(!fallback.excludes(aac, secure = true))
  check(!fallback.excludes(ac3, secure = false))
  check(!fallback.retry(aac))
  check(fallback.retry(ac3))
  check(!fallback.retry("audio/unknown"))
  fallback.selectItem("live")
  check(fallback.excludes(aac, secure = false))
  check(!fallback.retry(aac))
  fallback.selectItem("another item")
  check(!fallback.excludes(aac, secure = false))
  check(!fallback.excludes(ac3, secure = false))
  check(fallback.retry(aac))

  videoCapabilityRecovery()
  rollingLiveVideoTrial()
  softwareVideoTrial()
  audioSinkRecovery()
  tunneledPlaybackRecovery()
  tunneledVideoDecisions()
  tunneledStartupRecovery()

  val sidecarOriginUs = 60_000_000L
  val sidecarFormat = sidecarSubtitleFormatId("downloaded:en", sidecarOriginUs)
  check(sidecarSubtitleTrackId(sidecarFormat) == "downloaded:en")
  check(sidecarSubtitleOriginUs(sidecarFormat) == sidecarOriginUs)
  check(sidecarSubtitleOriginUs("embedded") == 0L)
  check(rebaseSubtitleCue(194_000_000, 4_000_000, sidecarOriginUs) == (134_000_000L to 4_000_000L))
  check(rebaseSubtitleCue(89_000_000, 6_000_000, sidecarOriginUs) == (29_000_000L to 6_000_000L))
  check(rebaseSubtitleCue(58_000_000, 5_000_000, sidecarOriginUs) == (0L to 3_000_000L))
  check(rebaseSubtitleCue(58_000_000, 2_000_000, sidecarOriginUs) == null)
  val subtitle = SubtitleWindowClock(60_500_000)
  check(subtitle.fromMillis(2_500_700, null) == 63_000L)
  check(subtitle.mediaMicros(60_000_000) == -500_000L)
  check(subtitle.mediaMicros(63_250_000) == 2_750_000L)
  check(subtitle.fromMillis(102_499_000, 63_000) == 63_000L)
  check(subtitle.fromMillis(102_500_000, 63_000) == 163_000L)
  check(subtitle.fromMillis(44_000_000, null) == 104_500L) // first request after a seek
  check(subtitle.fromMillis(1_000_000, 163_000) == 61_500L)
  val published = SubtitleSeek(44_000)
  check(!published.landed(2_500, ready = true, nowMs = 0)) // previous clock, even if the old buffer was ready
  check(!published.landed(44_000, ready = false, nowMs = 50)) // Media3's masked seek position
  check(!published.landed(45_000, ready = true, nowMs = 100))
  check(published.landed(44_999, ready = true, nowMs = 200))
  check(published.landed(44_000, ready = true, nowMs = 200)) // paused seeks can also land in READY
  check(SubtitleSeek(44_000, preferSync = true).landed(42_750, ready = true, nowMs = 200))
  check(!SubtitleSeek(null).landed(0, ready = false, nowMs = 0)) // default live position
  check(SubtitleSeek(null).landed(85_000, ready = true, nowMs = 200))
  val snapped = SubtitleSeek(100_000, preferSync = true)
  check(!snapped.landed(100_000, ready = false, nowMs = 0))
  check(!snapped.landed(96_000, ready = true, nowMs = 1_000))
  check(!snapped.landed(96_000, ready = true, nowMs = 1_749))
  check(snapped.landed(96_000, ready = true, nowMs = 1_750))
  check(snapped.needsWindowRefetch(96_000))

  // The live window starts six seconds later by the time the same title position lands.
  val liveSlide = SubtitleSeek(30_000)
  check(!liveSlide.landed(24_000, ready = true, nowMs = 100))
  check(!liveSlide.landed(24_000, ready = false, nowMs = 500))
  check(!liveSlide.landed(24_000, ready = true, nowMs = 900))
  check(!liveSlide.landed(24_000, ready = true, nowMs = 1_649))
  check(liveSlide.landed(24_000, ready = true, nowMs = 1_650))
  check(liveSlide.needsWindowRefetch(24_000))
  check(liveSlide.needsWindowRefetch(34_000)) // forward adjustment also refetches
  check(!liveSlide.needsWindowRefetch(30_999))
  val delayedSeekClock = subtitleMicros(checkNotNull(published.targetMs), 250_000)
  check(subtitle.fromMillis(delayedSeekClock, null) == 104_250L)
  check(subtitle.mediaMicros(104_250_000L) == delayedSeekClock) // title origin and delay each applied once

  val clock = TimeshiftClock(edgeSeconds = 1200.0, edgeAtMs = 1_800_000_000_000, plannedStartSeconds = 1080.0)
  val loadedStart = clock.edgeAtMs - 100_000
  check(clock.windowStartSeconds(loadedStart) == 1100.0)
  check(clock.broadcastSeconds(loadedStart + 42_500.0) == 1142.5)
  check(clock.placement(1142.5, loadedStart, 104.0) == TimeshiftPlacement.Seek(42.5))
  check(clock.placement(1100.0, loadedStart, 104.0) == TimeshiftPlacement.Seek(0.0))
  check(clock.placement(1099.5, loadedStart, 104.0) == TimeshiftPlacement.Evicted)
  check(clock.placement(1200.0, loadedStart, 104.0) == TimeshiftPlacement.Seek(100.0))
  check(clock.placement(1196.0, loadedStart, 90.0) == TimeshiftPlacement.Live)
  check(clock.placement(1085.0, null, 120.0) == TimeshiftPlacement.Seek(5.0))
  val liveClockPlan = mapOf("sessionId" to "clock", "revision" to 1, "sourceGeneration" to 1,
    "seekGeneration" to 1, "selectedPathId" to "live")
  val clockFields = mapOf("timeshift" to mapOf("maxMinutes" to 2), "liveEdgeSeconds" to 1200, "windowStartSeconds" to 1080,
    "edgeAt" to java.time.Instant.ofEpochMilli(clock.edgeAtMs).toString())
  check(PlaybackPlan.from(liveClockPlan + ("live" to clockFields))?.timeshiftClock == clock)
  check(PlaybackPlan.from(liveClockPlan + ("live" to (clockFields + ("mode" to "startOver"))))?.timeshiftClock == null)
  for ((timestamp, expectedMs) in listOf(
    "1970-01-01T00:00:00Z" to 0L,
    "1970-01-01T00:00:00.123456789Z" to 123L,
    "1969-12-31T23:30:00.123456789-00:30" to 123L,
    "1970-01-01T05:30:00.123456789+05:30" to 123L,
    "1969-12-31T19:59:59.999999999-04:00" to -1L,
    "1969-12-31T23:59:59.1Z" to -900L,
    "2025-02-29T00:00:00Z" to null,
    "2024-02-29T00:00:00" to null,
    "2024-02-29T00:00:00+19:00" to null,
  )) {
    val parsed = PlaybackPlan.from(liveClockPlan + ("live" to (clockFields + ("edgeAt" to timestamp))))?.timeshiftClock
    check(parsed?.edgeAtMs == expectedMs) { "Unexpected live edge for $timestamp: $parsed" }
  }
  val lowDelayPlan = liveClockPlan + mapOf(
    "live" to mapOf("mode" to "low-delay", "liveEdgeSeconds" to 1200.0),
    "livePolicy" to mapOf("latencyProfile" to "low", "targetLatencySeconds" to 0.5),
    "positionSeconds" to 1200.0,
  )
  check(PlaybackPlan.from(lowDelayPlan)?.lowLatencySeconds == 0.5)
  check(PlaybackPlan.from(lowDelayPlan - "livePolicy")?.lowLatencySeconds == null)
  val defaultStart = lowDelayPlan + mapOf("usesDefaultLiveStart" to true, "positionSeconds" to 1100.0)
  val initial = PlaybackPlan.from(defaultStart)!!
  check(initial.usesDefaultLiveStart)
  check(!PlaybackPlan.from(lowDelayPlan)!!.usesDefaultLiveStart)
  check(!PlaybackPlan.from(lowDelayPlan + ("usesDefaultLiveStart" to "true"))!!.usesDefaultLiveStart)
  check(initial.positionForLoad(firstLiveLoad = true) == null)
  check(initial.positionForLoad(firstLiveLoad = false) == 1100.0)
  val recoveredPlan = PlaybackPlan.from(lowDelayPlan + mapOf("positionSeconds" to 1080.0, "timeshiftRecoveryAtMs" to 1000.0))!!
  check(recoveredPlan.positionForLoad(firstLiveLoad = true) == 1080.0 && recoveredPlan.timeshiftRecoveryAtMs == 1000.0)
  val quality = PlaybackPlan.from(lowDelayPlan + mapOf("positionSeconds" to 1080.0, "sourceGeneration" to 2))!!
  check(quality.positionForLoad(firstLiveLoad = false) == 1080.0)
  check(PlaybackPlan.from(lowDelayPlan + mapOf("seekGeneration" to 2, "positionSeconds" to 1100.0))!!.positionForLoad(firstLiveLoad = true) == 1100.0)
  val startOver = PlaybackPlan.from(lowDelayPlan + ("live" to mapOf("mode" to "startOver")) +
    ("positionSeconds" to 0.0))!!
  check(startOver.positionForLoad(firstLiveLoad = true) == 0.0)
  val goLive = PlaybackPlan.from(defaultStart + ("joinsLiveEdge" to true) +
    ("sourceGeneration" to 2) + ("seekGeneration" to 2) + ("positionSeconds" to 1210.0))!!
  check(goLive.sessionId == startOver.sessionId)
  check(goLive.positionForLoad(firstLiveLoad = true) == null)

  for (preview in listOf(false, true)) for (live in listOf(false, true)) {
    val policy = playbackBuffering(preview, live)
    check(policy.maximumMs >= policy.minimumMs)
    check(policy.minimumMs >= policy.startMs && policy.minimumMs >= policy.resumeMs)
    check(policy.startMs == if (live) 3000 else 500)
    check(policy.resumeMs == if (live) 5000 else 1000)
    check(policy.prioritizeTime == live)
  }
  check(playbackBufferBytes(preview = false, shared = false, memoryClassMb = 128) == 32 * 1024 * 1024)
  check(playbackBufferBytes(preview = false, shared = false, memoryClassMb = 512) == 64 * 1024 * 1024)
  check(playbackBufferBytes(preview = true, shared = false, memoryClassMb = null) == 8 * 1024 * 1024)
  val mib = 1024 * 1024
  check(playbackBufferBytes(false, false, 256, 96L * mib + 4) == 24 * mib + 1)
  check(playbackBufferBytes(false, false, 128, 512L * mib) == 32 * mib)
  check(playbackBufferBytes(false, false, 256, 20L * mib) == 16 * mib)
  check(playbackBufferBytes(false, false, 63, 80L * mib) == 16 * mib)
  check(playbackBufferBytes(false, false, null, 80L * mib) == 20 * mib)
  check(playbackBufferBytes(false, true, 512, 512L * mib) == 16 * mib)
  val vod = playbackBuffering(preview = false, live = false)
  val budget = 64 * mib
  // Played media keeps only what fifteen seconds of upcoming media leave of the byte limit.
  check(vod.historyMs(budget, 0, 0) == 15_000)
  check(vod.historyMs(budget, 20 * mib, 20_000) == 15_000)
  check(vod.historyMs(budget, 64 * mib, 20_000) == 5_000)
  check(vod.historyMs(budget, 64 * mib, 15_000) == 0)
  check(vod.historyMs(16 * mib, 16 * mib, 4_000) == 0)
  for (other in listOf(playbackBuffering(true, false), playbackBuffering(false, true))) check(other.historyMs(budget, mib, 60_000) == 0)
  check(vod.maximumMs(budget, 4_000_000) == 134_217)
  check(vod.maximumMs(budget, 50_000_000) == 50_000)
  check(vod.maximumMs(budget, 500_000) == 240_000)
  val fixedPath = mapOf("id" to "fixed", "kind" to "transcode", "transport" to "hls", "readiness" to "ready")
  check(PlanPath.from(fixedPath + ("quality" to mapOf("bitrate" to 4_000_000)))?.qualityBitrate == 4_000_000)
  check(PlanPath.from(fixedPath + ("quality" to mapOf("bitrate" to 0)))?.qualityBitrate == null)
  check(PlanPath.from(fixedPath)?.qualityBitrate == null)
  for (unknown in listOf(null, 0, -1)) check(vod.maximumMs(budget, unknown) == 50_000)
  check(playbackBuffering(false, true).maximumMs(budget, 4_000_000) == 50_000)
  check(playbackBuffering(true, false).maximumMs(budget, 4_000_000) == 5_000)
  check(vod.continueVodLoading(60_000_000, 1f, 30 * mib, budget, 4_000_000, true))
  check(!vod.continueVodLoading(134_217_000, 1f, 30 * mib, budget, 4_000_000, true))
  check(!vod.continueVodLoading(60_000_000, 1f, 30 * mib, budget, 4_000_000, false))
  check(!vod.continueVodLoading(60_000_000, 1f, 30 * mib, budget, 0, true))
  check(vod.continueVodLoading(20_000_000, 2f, 10 * mib, budget, 4_000_000, false))
  check(!vod.continueVodLoading(1_000_000, 1f, budget, budget, 4_000_000, true))
  val low = VideoRung(176, 400_000)
  val medium = VideoRung(720, 3_000_000)
  val high = VideoRung(1080, 6_000_000)
  check(resumeVideoRung(medium, listOf(low, high, medium)) == medium)
  check(resumeVideoRung(medium, listOf(low, high)) == low)
  check(resumeVideoRung(medium, listOf(high)) == null)
  val english = PlanTrack("a1", "English", "en", null, null, null, null, null, null, null, null)
  val commentary = PlanTrack("a2", "Commentary", "en", null, null, null, null, null, null, null, null)
  check(carriedTrack(listOf(english, commentary), null, "Commentary", "eng") == commentary)
  check(carriedTrack(listOf(english, commentary), "hls:English", "English", "fr") == null)
  check(carriedTrack(listOf(english, commentary), "hls:a2", "a2", "en") == commentary)
  check(carriedTrack(listOf(english, commentary), "a1", null, null) == english)
  check(carriedTrack(listOf(english, commentary), null, null, "en") == null)
  check(carriedTrack(listOf(english, english), null, "English", "en") == null)
  check(playbackBuffering(true, true).maximumMs == 20000)
  val livePreview = playbackBuffering(true, true, fastLivePreview = true)
  check(livePreview.startMs == 500)
  check(livePlaylistTargetUs(5_000_000, 980_000) == 1_000_000L)
  check(livePlaylistTargetUs(6_000_000, 5_900_000) == 6_000_000L)
  check(livePlaylistTargetUs(10_000_000, 9_200_000) == 10_000_000L)
  check(livePlaylistTargetUs(5_000_000, 5_200_000) == 5_000_000L)
  check(buildsLiveReserve(5_000_000, 1_000_000))
  check(buildsLiveReserve(5_000_000, 3_000_000))
  check(!buildsLiveReserve(5_000_000, 5_000_000))
  check(!buildsLiveReserve(10_000_000, 6_000_000))
  val livePace = LiveBufferPace()
  check(livePace.speed(LIVE_START_BUFFER_US) == 0.95f)
  check(livePace.speed(7_499_999) == 0.95f)
  check(livePace.speed(7_500_000) == 1f)
  check(livePace.speed(5_000_000) == 1f)
  check(livePace.speed(LIVE_START_BUFFER_US - 1) == 0.95f)
  check(LiveBufferPace().speed(8_000_000) == 1f)
  var liveClock = 0L
  val shortWindow = LiveBufferPace { liveClock }
  check(shortWindow.speed(4_000_000) == 0.95f)
  liveClock += 90_000_000_000L
  check(shortWindow.speed(6_000_000) == 1f)
  check(shortWindow.speed(3_000_000) == 1f)
  check(shortWindow.speed(8_000_000) == 1f)
  check(shortWindow.speed(3_000_000) == 0.95f)
  check(livePreview.resumeMs == 5000)
  check(playbackBuffering(true, false).maximumMs == 5000)

  // A subtitle downloaded mid-session is a new renderable sidecar: the prepared item is rebuilt with it.
  val sidecar = { id: String, format: String -> mapOf("id" to id, "name" to id, "kind" to "subtitle", "delivery" to mapOf("kind" to "external", "format" to format, "url" to "https://media.example/$id")) }
  val withSidecars = { tracks: List<Map<String, Any?>> -> PlaybackPlan.from(mapOf("sessionId" to "s", "revision" to 2, "sourceGeneration" to 1, "seekGeneration" to 1, "selectedPathId" to "original", "paths" to emptyList<Any>(), "subtitleTracks" to tracks))!! }
  val before = withSidecars(listOf(sidecar("sub-en", "webvtt"), mapOf("id" to "embedded", "name" to "embedded", "streamIndex" to 3)))
  val after = withSidecars(listOf(sidecar("sub-en", "webvtt"), sidecar("found-nl", "webvtt"), sidecar("found-pgs", "pgs")))
  check(after.renderableSidecarIds() - before.renderableSidecarIds() == setOf("found-nl"))
  check((before.renderableSidecarIds() - before.renderableSidecarIds()).isEmpty())

  val livePlan = PlaybackPlan.from(mapOf("sessionId" to "live-window", "revision" to 1, "sourceGeneration" to 1, "seekGeneration" to 1, "selectedPathId" to "live", "channelId" to "channel", "paths" to emptyList<Any>()))!!
  val windowRecovery = PathRecovery()
  check(windowRecovery.liveWindowPosition(livePlan, 60.0, 0) == 6.0)
  check(windowRecovery.liveWindowPosition(livePlan, 60.0, 4999) == null)
  check(windowRecovery.liveWindowPosition(livePlan, 12.0, 5000) == 3.0)
  check(windowRecovery.liveWindowPosition(livePlan, 2.0, 10000) == 0.5)
  check(windowRecovery.liveWindowPosition(livePlan, Double.NaN, 15000) == null)
  check(windowRecovery.liveWindowPosition(livePlan, 0.0, 15000) == null)
  check(windowRecovery.liveWindowPosition(plan(), 60.0, 15000) == null)

  val shifted = PlanPath.from(mapOf("id" to "converted", "kind" to "transcode", "transport" to "hls", "readiness" to "ready", "timelineOriginSeconds" to 74.0))!!
  val timeline = MediaTimeline(shifted.timelineOriginSeconds)
  check(timeline.mediaTime(74.0) == 0.0) // switching audio must not seek a second 74 seconds
  check(timeline.mediaTime(104.0) == 30.0)
  check(timeline.mediaTime(10.0) == 0.0)
  check(timeline.titleTime(30.0) == 104.0)
  check(timeline.titleTime(6369.0) == 6443.0) // preserve the full title's duration
  check(MediaTimeline().mediaTime(104.0) == 104.0)
  check(MediaTimeline().titleTime(104.0) == 104.0)
  check(MediaTimeline(Double.NaN).origin == 0.0)
  check(MediaTimeline(-1.0).origin == 0.0)
  // Issue #62: a seek that restarts the server's encoder keeps the URL and source generation; the item is new.
  fun vod(seek: Int, origin: Double, transport: String = "hls", original: Boolean = false, live: Boolean = false) = PlaybackPlan.from(mapOf(
    "sessionId" to "s", "revision" to 1, "sourceGeneration" to 2, "seekGeneration" to seek, "positionSeconds" to origin + 5,
    "selectedPathId" to "converted", "live" to if (live) mapOf("mode" to "adaptive") else null,
    "paths" to listOf(mapOf("id" to "converted", "kind" to "transcode", "transport" to transport, "readiness" to "ready",
      "original" to original, "url" to "/v1/media/s/index.m3u8", "timelineOriginSeconds" to origin))))!!
  fun key(plan: PlaybackPlan) = plan.sourceKey(plan.selectedPath!!)
  check(key(vod(3, 90.0)) != key(vod(4, 2000.0)))
  check(key(vod(3, 90.0)) == key(vod(3, 90.0)))
  check(key(vod(3, 90.0)) != key(vod(3, 88.0))) // a measured origin in a same-generation plan is a new clock
  check(MediaTimeline.of(vod(4, 2000.0)).mediaTime(2005.0) == 5.0)
  check(key(vod(3, 0.0, "file", original = true)) == key(vod(4, 0.0, "file", original = true)))
  check(key(vod(3, 0.0, "file", original = true)) == "s:converted:2")
  check(key(vod(3, 90.0, live = true)) == key(vod(4, 90.0, live = true)))
  check(MediaTimeline.of(vod(3, 90.0, live = true)).origin == 0.0)
  check(MediaTimeline.of(vod(3, 90.0, "file", original = true)).origin == 0.0)
  val sdrDecoder = VideoDecoderFacts("avc", "h264", "video/avc", 1920, 1080, 60.0, listOf(8 to 4096), emptySet())
  val hdrDecoder = VideoDecoderFacts("hevc", "hevc", "video/hevc", 3840, 2160, 30.0, listOf(2 to 16384), setOf("hdr10", "hlg"))
  check(playableHdr(listOf("hdr10", "hlg", "dv"), listOf(sdrDecoder)).isEmpty())
  val dvDecoder = VideoDecoderFacts("dvhe", "dv", "video/dolby-vision", 3840, 2160, 60.0, listOf(0x100 to 256), setOf("dv"))
  val fullTier = listOf(sdrDecoder, hdrDecoder, dvDecoder)
  check(playableHdr(emptyList(), fullTier).isEmpty())
  check(playableHdr(listOf("hdr10"), fullTier) == listOf("hdr10"))
  check(playableHdr(listOf("hdr10", "dv"), fullTier) == listOf("hdr10", "dv"))
  check(maximumVideoSize(fullTier) == (3840 to 2160))
  check(playableHdr(listOf("hdr10"), listOf(hdrDecoder.copy(hardware = false))).isEmpty())
  check(sdrDecoder.copy(hardware = false).snapshot["hardware"] == false)
  check(playableHdr(listOf("hdr10", "dv", "hlg"), listOf(hdrDecoder)) == listOf("hdr10", "hlg"))
  check(maximumVideoSize(listOf(sdrDecoder, hdrDecoder)) == (3840 to 2160))
  check(maximumVideoSize(emptyList()) == null)
  check((hdrDecoder.snapshot["profiles"] as List<*>).isNotEmpty())
  check(!missingPlayableVideo(true, true, VideoSupport.EXCEEDS_CAPABILITIES, true))
  check(originalLostResponse(409, "original_lost"))
  check(!originalLostResponse(409, "other"))
  check(!originalLostResponse(410, "original_lost"))
  val originalPath = vod(3, 0.0, "file", original = true).selectedPath!!
  val download = Uri.parse("file:///downloads/short.mp4")
  val stream = Uri.parse("https://example.test/media/short.mp4")
  check(!streamedOriginalEndedEarly(originalPath, download, 169.0, 180.0))
  check(streamedOriginalEndedEarly(originalPath, stream, 169.0, 180.0))
  check(!streamedOriginalEndedEarly(originalPath, stream, 179.5, 180.0))
  check(!streamedOriginalEndedEarly(originalPath, stream, 169.0, null))
  check(!streamedOriginalEndedEarly(vod(3, 0.0).selectedPath!!, stream, 169.0, 180.0))
  check(PlanPath.from(mapOf("id" to "file", "kind" to "direct", "transport" to "file", "readiness" to "ready", "originalVideo" to mapOf("codec" to "ffv1")))!!.expectsVideo)
  listOf(503, 429, 2000, 2001, 2002).forEach { check(transientMediaFailure(it)) }
  listOf(3001, 4005, 403).forEach { check(!transientMediaFailure(it)) }
  check(mediaFailureMessage(503).contains("temporarily unavailable"))
  check(!mediaFailureMessage(4005).contains("4005"))
  fun delivered(codec: String, format: String? = null) = PlanTrack.from(mapOf("id" to "captions", "name" to "Captions", "codec" to codec,
    "delivery" to mapOf("kind" to "external", "url" to "/captions", "format" to format)))!!
  check(localSubtitleSelection(false, delivered("srt", "webvtt"), false))
  check(localSubtitleSelection(false, null, true))
  check(localSubtitleSelection(true, null, false))
  check(!localSubtitleSelection(false, delivered("vobsub"), false))
  check(!localSubtitleSelection(false, null, false))
  check(!delivered("vobsub").canRenderExternal)
  check(!delivered("hdmv_pgs_subtitle").canRenderExternal)
  check(delivered("vobsub", "webvtt").canRenderExternal)
  check(delivered("srt", "webvtt").externalFormat == "webvtt")
  check(delivered("srt").externalFormat == "srt")
  check((delivered("srt", "webvtt").snapshot["delivery"] as Map<*, *>)["format"] == "webvtt")
  val external = PlanTrack.from(mapOf("id" to "captions:en", "name" to "English", "delivery" to mapOf("kind" to "external")))!!
  check(external.matchesExternalFormat("captions:en"))
  check(external.matchesExternalFormat("1:captions:en"))
  check(external.matchesExternalFormat("12:captions:en"))
  check(!external.matchesExternalFormat("0:captions:en"))
  check(!external.matchesExternalFormat("1:other"))
  check(!external.matchesExternalFormat(null))
  check(!PlanTrack.from(mapOf("id" to "captions:en", "name" to "Embedded"))!!.matchesExternalFormat("1:captions:en"))
  val recovery = PathRecovery()
  check(recovery.next(plan(), 123.0)?.minus("idempotencyKey") == mapOf("kind" to "switch", "pathId" to "converted", "atSeconds" to 123.0))
  check(recovery.next(plan(selected = "converted", fallback = "unsupported"), 123.0) == null)
  check(recovery.next(plan(session = "two"), -2.0)?.get("atSeconds") == 0.0)
  val lazy = PathRecovery()
  check(lazy.next(plan(alternate = false), 5.0)?.get("kind") == "prepare-fallback")
  check(lazy.next(plan(alternate = false), 5.0) == null)
  check(lazy.awaitsFallback(plan(fallback = "preparing")))
  check(lazy.next(plan(fallback = "ready"), 5.0)?.get("pathId") == "converted")

  val offered = plan(extra = listOf("larger", "720p", "1080p"))
  val refusedSwitch = PathRecovery()
  val first = refusedSwitch.next(offered, 42.0)!!
  check(first["pathId"] == "converted")
  fun result(command: Map<String, Any?>, smaller: List<String>, session: String = "one") =
    mapOf("idempotencyKey" to command["idempotencyKey"], "sessionId" to session,
      "sourceGeneration" to 2, "seekGeneration" to 3, "smallerPathIds" to smaller)
  check(refusedSwitch.refuse(result(first, listOf("1080p"), "old"), offered) == null)
  val preferred = refusedSwitch.refuse(result(first, listOf("1080p", "720p")), offered)!!
  val second = refusedSwitch.next(offered, 42.0, preferred)!!
  check(second["pathId"] == "1080p")
  check(refusedSwitch.refuse(result(first, listOf("720p")), offered) == null)
  val remaining = refusedSwitch.refuse(result(second, listOf("720p")), offered)!!
  check(refusedSwitch.next(offered, 42.0, remaining)?.get("pathId") == "720p")
  check(refusedSwitch.next(offered, 42.0)?.get("pathId") == "larger")
  val prepare = refusedSwitch.next(offered, 42.0)!!
  check(prepare["kind"] == "prepare-fallback" && refusedSwitch.preparing(offered))
  check(refusedSwitch.refuse(result(prepare, emptyList()), offered) == emptyList<String>())
  check(refusedSwitch.next(offered, 42.0) == null)

  val scope = MediaScope("http://example.com", "/media")
  check(scope.contains("http://example.com:80/media/file"))
  check(MediaScope("http://example.com", "/media%20folder").contains("http://example.com/media%20folder/file"))
  check(MediaScope("http://example.com", "/media folder").contains("http://example.com/media%20folder/file"))
  check(!scope.contains("http://example.com/media/%252e%252e/private"))
  check(!scope.contains("http://example.com/media/%25%32%65%25%32%65/private"))
  check(!scope.contains("http://example.com/media/%00/private"))
  check(runCatching { MediaScope("http://example.com", "/media?scope") }.isFailure)
  listOf("http://evil.com/media/file", "http://example.com/medial/file", "https://example.com/media/file",
    "http://example.com/media/%2e%2e/private", "http://user@example.com/media/file").forEach { check(!scope.contains(it)) }
  // A host java.net.URI cannot parse (an underscore) is compared by its exact name and port, never as "no host".
  val underscore = MediaScope("http://media_server:8096", "/")
  check(underscore.contains("http://media_server:8096/media/x"))
  check(underscore.contains("http://MEDIA_SERVER:8096/media/x"))
  check(MediaScope("http://media_server", "/").contains("http://media_server:80/media/x"))
  listOf("http://other_host.example:9999/media/x", "http://other_host:8096/media/x", "http://media_server:8097/media/x",
    "http://media_server/media/x", "https://media_server:8096/media/x", "http://media_server:8096@other_host/media/x",
    "http://user@media_server:8096/media/x", "http://media_server:8096:8096/media/x", "http://media_server:0x1f90/media/x",
    "http://media_server.:8096/media/x", "http://example.com:8096/media/x").forEach { check(!underscore.contains(it)) { it } }
  listOf("http://media_server/media/file", "http://other_host/media/file").forEach { check(!scope.contains(it)) { it } }

  val seen = mutableListOf<Pair<String, String?>>()
  val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
  val origin = "http://127.0.0.1:${server.address.port}"
  val outside = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
  outside.createContext("/") { request ->
    synchronized(seen) { seen += "other-origin" to request.requestHeaders.getFirst("Authorization") }
    request.responseHeaders.add("Location", origin + "/media/file")
    request.sendResponseHeaders(302, -1)
    request.close()
  }
  outside.start()
  server.createContext("/") { request ->
    synchronized(seen) { seen += request.requestURI.path to request.requestHeaders.getFirst("Authorization") }
    val next = when(request.requestURI.path) {
      "/media/cross-origin" -> "http://127.0.0.1:${outside.address.port}/redirect"
      "/media/start" -> "/media/file"
      "/media/escape" -> "/outside"
      "/outside" -> "/media/file"
      "/media/loop" -> "/media/loop"
      else -> null
    }
    if (request.requestURI.path == "/media/refused") {
      request.sendResponseHeaders(403, -1)
    } else if (request.requestURI.path in listOf("/media/subtitle-gone", "/media/subtitle-other")) {
      request.sendResponseHeaders(404, -1)
    } else if (request.requestURI.path == "/media/subtitle-away") {
      request.sendResponseHeaders(503, -1)
    } else if (request.requestURI.path == "/media/original-lost") {
      request.responseHeaders.add("X-Ether-Playback-Error", "original_lost")
      request.sendResponseHeaders(409, -1)
    } else if (request.requestURI.path == "/media/truncated") {
      request.sendResponseHeaders(200, 10)
      request.responseBody.write("01234".toByteArray())
      // HttpServer can buffer headers and body until a successful close.
      request.responseBody.flush()
    } else if (request.requestURI.path == "/media/attachment") {
      val bounded = request.requestHeaders.getFirst("Range") == "bytes=6-13"
      val bytes = "6789".toByteArray()
      if (bounded) request.responseHeaders.add("Content-Range", "bytes 6-9/10")
      request.sendResponseHeaders(if (bounded) 206 else 400, bytes.size.toLong())
      request.responseBody.write(bytes)
    } else if (request.requestURI.path == "/media/range") {
      val bytes = "3456".toByteArray()
      request.responseHeaders.add("Content-Range", "bytes 3-6/10")
      request.sendResponseHeaders(206, bytes.size.toLong())
      request.responseBody.write(bytes)
    } else if (request.requestURI.path == "/media/bad-range") {
      request.responseHeaders.add("Content-Range", "bytes 0-3/10")
      request.sendResponseHeaders(206, 4)
      request.responseBody.write("0123".toByteArray())
    } else if (request.requestURI.path in listOf("/media/paced", "/media/legacy-paced")) {
      val legacy = request.requestURI.path == "/media/legacy-paced"
      if (legacy) request.responseHeaders.add("Accept-Ranges", "none")
      else request.responseHeaders.add("X-Ether-Paced", "1")
      request.sendResponseHeaders(200, if (legacy) 0 else 10)
      request.responseBody.write("0123456789".toByteArray())
    } else if (next != null) {
      request.responseHeaders.add("Location", next)
      request.sendResponseHeaders(302, -1)
    } else {
      val bytes = "0123456789".toByteArray()
      request.sendResponseHeaders(200, bytes.size.toLong())
      request.responseBody.write(bytes)
    }
    request.close()
  }
  server.start()
  try {
    val grant = MediaAccess.from(mapOf("origin" to origin, "pathPrefix" to "/media", "headers" to mapOf("Authorization" to "fixture")))
    fun read(path: String, position: Long = 0, length: Long = -1): String {
      val source = ScopedMediaDataSource(grant)
      try {
        source.open(DataSpec(Uri.parse(origin + path), position, length))
        val bytes = ByteArray(20)
        val count = source.read(bytes, 0, bytes.size)
        return String(bytes, 0, count)
      } finally { source.close() }
    }
    val attachment = readAttachmentRange(ScopedMediaDataSource.Factory(null), Uri.parse("$origin/media/attachment"), 6, 8)
    check(attachment.decodeToString() == "6789")
    val capturedFactory = ScopedMediaDataSource.Factory(grant)
    MediaAccessStore.current = MediaAccess.from(mapOf("origin" to origin, "pathPrefix" to "/outside", "headers" to mapOf("Authorization" to "replacement")))
    val captured = capturedFactory.createDataSource()
    try {
      captured.open(DataSpec(Uri.parse(origin + "/media/file")))
      check(seen.last().second == "fixture")
    } finally { captured.close() }
    check(read("/media/start") == "0123456789")
    check(seen.takeLast(2).all { it.second == "fixture" })
    check(read("/media/escape") == "0123456789")
    check(seen.takeLast(3).map { it.second } == listOf("fixture", null, null))
    check(read("/media/cross-origin") == "0123456789")
    check(seen.takeLast(3).map { it.second } == listOf("fixture", null, null))
    check(read("/media/file", 3, 4) == "3456")
    check(read("/media/range", 3, 4) == "3456")
    val observed = mutableListOf<Triple<DataSpec, Long, Boolean>>()
    val measured = ScopedMediaDataSource(grant, bodyTransfer = { spec ->
      MediaBodyTransfer { bytes, _, _, paced -> observed.add(Triple(spec, bytes, paced)) }
    })
    val segment = DataSpec(Uri.parse("$origin/media/file"))
    val buffer = ByteArray(5)
    try {
      measured.open(segment)
      check(measured.read(buffer, 0, buffer.size) > 0)
    } finally { measured.close() }
    check(observed.isEmpty())
    try {
      measured.open(segment)
      while (measured.read(buffer, 0, buffer.size) != C.RESULT_END_OF_INPUT) {}
    } finally { measured.close() }
    check(observed.single() == Triple(segment, 10L, false))
    for (path in listOf("/media/paced", "/media/legacy-paced")) {
      val pacedSegment = DataSpec(Uri.parse(origin + path))
      try {
        measured.open(pacedSegment)
        while (measured.read(buffer, 0, buffer.size) != C.RESULT_END_OF_INPUT) {}
      } finally { measured.close() }
      check(observed.last() == Triple(pacedSegment, 10L, true))
    }
    run {
      // An outside subtitle file must never stop the film: a refusal reads as an empty file at once,
      // a source that is away only after four tries, and the film's own files still fail.
      val gone = origin + "/media/subtitle-gone"
      val away = origin + "/media/subtitle-away"
      val failed = mutableListOf<String>()
      val files = SidecarFiles { failed += it }.apply { offer(listOf(gone, away)) }
      fun open(url: String): Long {
        val source = ScopedMediaDataSource(grant, sidecars = files)
        try {
          val length = source.open(DataSpec(Uri.parse(url)))
          check(length != 0L || source.read(buffer, 0, buffer.size) == C.RESULT_END_OF_INPUT)
          return length
        } finally { source.close() }
      }
      check(open(gone) == 0L && failed == listOf(gone))
      repeat(3) { check(runCatching { open(away) }.exceptionOrNull() is MediaHttpFailure) }
      check(open(away) == 0L && failed == listOf(gone, away))
      check(runCatching { open(origin + "/media/subtitle-other") }.exceptionOrNull() is MediaHttpFailure)
      check((1..4).map(SidecarFiles::retryDelayMs) == listOf(1000L, 2000L, 4000L, 4000L))
      files.offer(listOf(away))
      check(runCatching { open(away) }.exceptionOrNull() is MediaHttpFailure) { "A new title starts afresh" }
    }
    for (path in listOf("/media/attachment", "/media/file")) {
      val source = ScopedMediaDataSource(grant, isOriginal = { true })
      try {
        check(source.open(DataSpec(Uri.parse(origin + path), 6, 8)) == 4L) { "Wrong available length for $path" }
        val bytes = ByteArray(8)
        check(source.read(bytes, 0, bytes.size) == 4)
        check(String(bytes, 0, 4) == "6789")
        check(source.read(bytes, 0, bytes.size) == C.RESULT_END_OF_INPUT)
      } finally { source.close() }
    }
    check(runCatching { read("/media/bad-range", 3, 4) }.exceptionOrNull()?.message == "Media request failed")
    check((runCatching { read("/media/refused") }.exceptionOrNull() as MediaHttpFailure).status == 403)
    check((runCatching { read("/media/original-lost") }.exceptionOrNull() as MediaHttpFailure).originalLost)
    for (original in listOf(true, false)) {
      val source = ScopedMediaDataSource(grant, isOriginal = { original })
      try {
        check(source.open(DataSpec(Uri.parse(origin + "/media/truncated"))) == 10L)
        val bytes = ByteArray(20)
        var delivered = 0
        val failure = runCatching {
          while (true) {
            val count = source.read(bytes, 0, bytes.size)
            if (count < 0) break
            delivered += count
          }
        }.exceptionOrNull()
        check(delivered == 5) { "Truncation fixture delivered $delivered of 10 bytes" }
        check(failure is IOException && (failure is OriginalLostFailure) == original) {
          "Unexpected truncation failure for original=$original: $failure"
        }
      } finally { source.close() }
    }
    val beforeLoop = seen.size
    check(runCatching { read("/media/loop") }.isFailure)
    check(seen.size - beforeLoop == 9)
    check(read("/outside") == "0123456789")
    check(seen.takeLast(2).all { it.second == null })
  } finally { server.stop(0); outside.stop(0) }
  localDownloads()
  println("Android recovery and scoped HTTP passed")
}

/** The one local allowance: a file: URL inside the canonical downloads root, never with credentials. */
private fun localDownloads() {
  val scratch = java.nio.file.Files.createTempDirectory("vela-local-scope").toFile().canonicalFile
  try {
    val root = java.io.File(scratch, "no_backup/vela-downloads").apply { mkdirs() }
    val title = java.io.File(root, "server/viewer/title").apply { mkdirs() }
    java.io.File(title, "media.mkv").writeText("0123456789")
    java.io.File(title, "sidecars").mkdirs()
    java.io.File(title, "sidecars/en.srt").writeText("1\n")
    val sibling = java.io.File(scratch, "no_backup/vela-downloads-evil").apply { mkdirs() }
    java.io.File(sibling, "media.mkv").writeText("secret")
    java.io.File(scratch, "outside.txt").writeText("secret")
    java.nio.file.Files.createSymbolicLink(java.io.File(title, "escape.mkv").toPath(), java.io.File(scratch, "outside.txt").toPath())
    // Android's /data/user/0 is a link to /data/data: a root named through a link still holds its files.
    val linked = java.io.File(scratch, "user0")
    java.nio.file.Files.createSymbolicLink(linked.toPath(), java.io.File(scratch, "no_backup").toPath())
    val scope = LocalMediaScope(java.io.File(linked, "vela-downloads"))
    val base = "file://" + root.path
    check(scope.file("$base/server/viewer/title/media.mkv")?.readText() == "0123456789")
    check(scope.file("file:" + root.path + "/server/viewer/title/media.mkv") != null)
    check(scope.file("file://" + linked.path + "/vela-downloads/server/viewer/title/sidecars/en.srt") != null)
    check(scope.file("$base/server/viewer/title/media%2Emkv") != null) // an encoded dot inside a name is a name
    listOf(
      "$base/server/viewer/title/../../../../outside.txt",
      "$base/server/viewer/title/%2e%2e/%2e%2e/%2e%2e/%2e%2e/outside.txt",
      "$base/server/viewer/title/./media.mkv",
      "$base/server/viewer//title/media.mkv",
      "$base/server/viewer/title%2fmedia.mkv",
      "$base/server/viewer/title%2Fmedia.mkv",
      "$base/server/viewer/title%5cmedia.mkv",
      "$base/server/viewer/title/media.mkv%00",
      "$base/server/viewer/title/media.mkv%0a",
      "$base/server/viewer/title/escape.mkv", // a symlink out of the root
      "$base/server/viewer/title", // a directory, not a file
      "$base", "$base/",
      "file://" + sibling.path + "/media.mkv", // a sibling sharing the root's prefix
      "file://" + scratch.path + "/no_backup/vela-downloads-evil/media.mkv",
      "file://" + scratch.path + "/outside.txt",
      "file://evil.example" + root.path + "/server/viewer/title/media.mkv", // a file: URL with a host
      "file://localhost" + root.path + "/server/viewer/title/media.mkv",
      "file://user@" + root.path.removePrefix("/") + "/server/viewer/title/media.mkv",
      "$base/server/viewer/title/media.mkv?x=1",
      "$base/server/viewer/title/media.mkv#x",
      "file:server/viewer/title/media.mkv",
      "http://example.com" + root.path + "/server/viewer/title/media.mkv", // an http URL that mimics the path
      "https://example.com" + root.path + "/server/viewer/title/media.mkv",
      "content://downloads" + root.path + "/server/viewer/title/media.mkv",
      "$base/server/viewer/title/c:/media.mkv",
      "$base/server/viewer/title/a\\b.mkv",
    ).forEach { check(scope.file(it) == null) { it } }

    // The player's data source reads an allowed file with no grant at all, and with a grant attaches nothing.
    LocalMedia.scope = scope
    val grant = MediaAccess.from(mapOf("origin" to "http://example.com", "pathPrefix" to "/", "headers" to mapOf("Authorization" to "fixture")))
    for (access in listOf(null, grant)) {
      val source = ScopedMediaDataSource(access)
      try {
        check(source.open(DataSpec(Uri.parse("$base/server/viewer/title/media.mkv"), 3, 4)) == 4L)
        val bytes = ByteArray(20)
        val count = source.read(bytes, 0, bytes.size)
        check(String(bytes, 0, count) == "3456")
        check(source.read(bytes, 0, bytes.size) == -1)
        check(source.getUri().toString() == "$base/server/viewer/title/media.mkv")
      } finally { source.close() }
      val whole = ScopedMediaDataSource(access)
      try { check(whole.open(DataSpec(Uri.parse("$base/server/viewer/title/media.mkv"))) == 10L) } finally { whole.close() }
    }
    // Outside the root, or before the engine set a root: refused as any other scheme is.
    for (url in listOf("$base/server/viewer/title/escape.mkv", "file://" + sibling.path + "/media.mkv", "$base/server/viewer/title/../../../../outside.txt")) {
      check(runCatching { ScopedMediaDataSource(grant).open(DataSpec(Uri.parse(url))) }.exceptionOrNull()?.message == "Media request failed") { url }
    }
    check(runCatching { ScopedMediaDataSource(null).open(DataSpec(Uri.parse("$base/server/viewer/title/media.mkv"), 11)) }.isFailure)
    LocalMedia.scope = null
    check(runCatching { ScopedMediaDataSource(null).open(DataSpec(Uri.parse("$base/server/viewer/title/media.mkv"))) }.isFailure)
  } finally { scratch.deleteRecursively() }
}

private fun audioSinkRecovery() {
  val recovery = AudioSinkRecovery()
  val window = DisplayModeTransition()
  check(!window.active(0))
  window.requested(10)
  window.hdmiAdded(11) // Initial device enumeration isn't a reconnect.
  check(window.active(1_500))
  check(!window.active(2_010))
  window.requested(3_000)
  window.hdmiRemoved(3_100)
  window.hdmiAdded(3_110)
  check(window.active(3_120)) // Android may deliver becoming-noisy after reconnecting.
  check(!window.active(3_360))
  window.requested(4_000)
  window.clear()
  check(!window.active(4_001))

  recovery.requestPlay(true)
  check(recovery.onPlaybackStopped(duringDisplaySwitch = true))
  check(recovery.resumeAfterNoisy && recovery.wantsPlay) // PCM re-prepare should play.
  recovery.requestPlay(false)
  check(!recovery.resumeAfterNoisy && !recovery.wantsPlay)
  check(!recovery.onPlaybackStopped(duringDisplaySwitch = true)) // An explicit pause wins.
  recovery.requestPlay(true)
  check(!recovery.onPlaybackStopped(duringDisplaySwitch = false))
  check(!recovery.wantsPlay) // A real unplug remains paused through PCM re-prepare.
  recovery.requestPlay(true)
  check(recovery.wantsPlay && !recovery.resumeAfterNoisy) // Autoplay can recover before READY.

  check(!recovery.decodeOnly)
  check(recovery.rejectEncodedOutput())
  check(recovery.decodeOnly)
  check(!recovery.rejectEncodedOutput())
}

private fun tunneledVideoDecisions() {
  val avc = "video/avc"
  val hevc = "video/hevc"
  val vp9 = "video/x-vnd.on2.vp9"
  val session = mapOf("sessionId" to "one", "revision" to 1, "sourceGeneration" to 2,
    "seekGeneration" to 3, "selectedPathId" to "selected")
  val path = mapOf("id" to "selected", "kind" to "direct", "transport" to "file", "readiness" to "ready",
    "originalVideo" to mapOf("codec" to "hvc1.2.4.L153.B0"))
  fun read(path: Map<String, Any?>, vararg facts: Pair<String, Any?>): PlaybackPlan =
    PlaybackPlan.from(session + ("paths" to listOf(path)) + facts)!!
  fun missing(plan: PlaybackPlan, vararg supported: String): Set<String>? =
    TunneledVideo.requiredMimes(plan)?.let { TunneledVideo.unsupported(it) { mime -> mime in supported } }

  val livePlans = listOf(
    read(path, "channelId" to "live"),
    read(path, "catchUp" to mapOf("channelId" to "live")),
    read(path, "live" to mapOf("mode" to "startOver", "timeshift" to mapOf("maxMinutes" to 120))),
  )
  for (live in livePlans) {
    check(missing(live, hevc) == setOf(avc))
    check(missing(live, avc) == setOf(hevc))
    check(missing(live, hevc, avc) == emptySet<String>())
  }

  check(missing(read(path), hevc) == emptySet<String>())
  check(missing(read(path), avc) == setOf(hevc))
  check(missing(read(path, "media" to "audio"), hevc) == null)
  check(TunneledVideo.requiredMimes(null) == null)
  check(missing(read(path + ("originalVideo" to mapOf("codec" to "unknown"))), hevc) == null)

  val hd = mapOf("id" to "hd", "height" to 1080, "bitrate" to 6_000_000, "videoCodec" to "avc1.640028")
  val uhd = mapOf("id" to "uhd", "height" to 2160, "bitrate" to 12_000_000, "videoCodec" to "", "codec" to "hevc")
  val hls = path + mapOf("kind" to "transcode", "transport" to "hls", "qualities" to listOf(uhd, hd),
    "initialRenditionId" to "uhd")
  val ladder = listOf(
    mapOf("height" to 1080, "bandwidth" to 6_000_000, "copy" to false),
    mapOf("height" to 2160, "bandwidth" to 12_000_000, "copy" to true),
  )
  check(missing(read(hls), hevc) == emptySet<String>()) // A fixed rendition ignores alternate qualities.
  check(missing(read(hls + ("qualities" to listOf(hd))), hevc, avc) == null)
  check(missing(read(hls + ("initialRenditionId" to "hd")), hevc) == setOf(avc))
  val adaptive = hls + ("adaptive" to true)
  check(missing(read(adaptive, "ladder" to ladder), hevc) == setOf(avc))
  check(missing(read(adaptive, "ladder" to ladder), hevc, avc) == emptySet<String>())
  check(missing(read(adaptive, "ladder" to (ladder + mapOf("height" to 720, "bandwidth" to 2_000_000,
    "copy" to false, "videoCodec" to "vp09.00.41.08"))), hevc, avc) == setOf(vp9))
  check(missing(read(adaptive, "ladder" to (ladder + mapOf("height" to 720, "bandwidth" to 2_000_000,
    "copy" to false))), hevc, avc) == null)
  check(missing(read(adaptive, "ladder" to (ladder + emptyMap<String, Any?>())), hevc, avc) == null)
  check(missing(read(adaptive + ("qualities" to listOf(uhd, hd - "videoCodec"))), hevc, avc) == null)
  check(missing(read(hls - setOf("qualities", "initialRenditionId")), hevc, avc) == null)
}

private fun tunneledPlaybackRecovery() {
  val recovery = TunneledPlaybackRecovery()

  // Mock the HDMI sink refusing tunneled PCM on both the original and its HLS copy.
  fun opensAudioTrack(tunneled: Boolean) = !tunneled

  check(!recovery.enabled(eligible = false, speed = 1f))
  check(!recovery.enabled(eligible = true, speed = 1.25f))
  check(!recovery.reject(tunneling = false, rendererFailed = true))
  check(!recovery.reject(tunneling = true, rendererFailed = false))
  val tunneled = recovery.enabled(eligible = true, speed = 1f)
  check(!opensAudioTrack(tunneled))
  check(recovery.reject(tunneled, rendererFailed = true))
  check(opensAudioTrack(recovery.enabled(eligible = true, speed = 1f)))
  check(!recovery.reject(tunneling = true, rendererFailed = true))
  // The same session stays untunneled when a seek or a source change creates a new engine.
  check(!recovery.enabled(eligible = true, speed = 1f))
  check(TunneledPlaybackRecovery().enabled(eligible = true, speed = 1f))

  // A live channel that stalled leaves the tunnel once, whatever its next load would choose.
  val live = TunneledPlaybackRecovery()
  check(live.leave())
  check(!live.leave())
  check(!live.enabled(eligible = true, speed = 1f))
  val log = LiveDistanceLog {}
  val reading = LiveDistanceLog.Reading(edge = 12.0, clock = null, buffered = 12.0, speed = 1f, waiting = false)
  log.sample(0, reading.copy(waiting = true), playing = false)
  check(!log.stalled)
  log.sample(1000, reading, playing = true)
  check(!log.stalled)
  log.sample(2000, reading.copy(waiting = true), playing = false)
  check(log.stalled)
  log.sample(3000, reading, playing = true)
  check(log.stalled)

  // Ready and playing at the very end of a channel is waiting, until the playhead moves.
  val stand = LiveStandstill()
  check(!stand.standing(0, 100, 200, playing = true))
  check(stand.standing(600, 100, 200, playing = true))
  check(!stand.moved)
  check(!stand.standing(800, 100, 9000, playing = true))
  check(!stand.standing(1000, 300, 9000, playing = true))
  check(stand.moved)
  check(!stand.standing(9000, 300, 200, playing = false))
  check(!stand.standing(9100, 300, 200, playing = true))
}

private fun tunneledStartupRecovery() {
  val ac3 = TunneledAudio("audio/ac3", passthrough = true)
  val ac3Pcm = ac3.copy(passthrough = false)
  val eac3 = TunneledAudio("audio/eac3", passthrough = false)
  val aac = TunneledAudio("audio/mp4a-latm", passthrough = false)
  val initial = TunneledStartupPolicy.restore(null, "v1", emptyMap(), emptyList())
  fun next(policy: TunneledStartupPolicy, vararg interrupted: TunneledAudio) =
    TunneledStartupPolicy.restore("v1", "v1", policy.counts, interrupted.toList())

  check(!initial.canTunnel(aac, 6))
  check(initial.canTunnel(aac, 2))
  check(initial.canTunnel(aac.copy(passthrough = true), 6))
  check(initial.canTunnel(eac3, 6))
  val oneAac = next(initial, aac, aac) // Multiple markers left by one process death count once.
  check(oneAac.canTunnel(aac) && oneAac.count(aac) == 1)
  val twoAac = next(oneAac, aac)
  check(!twoAac.canTunnel(aac) && twoAac.count(aac) == 2)
  check(twoAac.canTunnel(aac.copy(passthrough = true)))
  check(twoAac.canTunnel(eac3))
  check(next(twoAac).count(aac) == 2)
  val upgraded = TunneledStartupPolicy.restore("v1", "v2", twoAac.counts, listOf(aac))
  check(upgraded.count(aac) == 0 && upgraded.canTunnel(aac))

  var recovery = oneAac
  var marker: TunneledAudio? = null
  val startup = TunneledStartup(
    persist = { marker = it; true },
    complete = { audio -> marker = null; recovery = recovery.stable(audio); true },
  )
  check(startup.active(true, 0))
  check(startup.select(ac3))
  check(!startup.sample(ac3.mime, hasFrame = false, playing = true, nowMs = 25_000))
  check(marker == ac3)
  val restarted = next(initial, checkNotNull(marker))
  check(!restarted.canTunnel(ac3) && restarted.count(ac3) == 1 && restarted.preferPcm(ac3.mime))
  check(restarted.canTunnel(ac3Pcm))
  check(restarted.canTunnel(eac3) && restarted.canTunnel(aac))
  check(TunneledAudio.fromKey(ac3.key) == ac3)

  // Native pause or background clears the persisted marker before a process can be reclaimed.
  check(startup.active(false, 26_000) && marker == null)
  check(next(initial, *listOfNotNull(marker).toTypedArray()).canTunnel(ac3))
  check(startup.select(ac3) && marker == null) // A late track selection while paused stays disarmed.
  check(startup.active(true, 40_000) && marker == ac3)
  startup.finish() // A server/video refusal stops the engine.
  check(marker == null)
  check(startup.active(true, 41_000) && marker == null)
  check(recovery.count(aac) == 1)
  check(!next(initial, eac3).preferPcm(eac3.mime))

  // The window-relative position repeatedly jumps backwards as segments expire. The startup
  // samples have only the monotonic clock, so those jumps cannot reset the progress.
  check(startup.select(aac))
  val liveSamples = listOf(45_000L to 7_000L, 49_000L to 6_000L, 53_000L to 8_000L, 57_000L to 5_000L)
  check(liveSamples.last().second < liveSamples.first().second)
  for ((index, sample) in liveSamples.withIndex()) {
    check(startup.sample(aac.mime, hasFrame = true, playing = true, nowMs = sample.first) ==
      (index == liveSamples.lastIndex))
  }
  check(marker == null && recovery.count(aac) == 0)
  check(next(recovery, aac).canTunnel(aac))
  check(startup.active(false, 58_000) && startup.active(true, 59_000) && marker == null)

  // Chunkless HLS selects EAC3, but its demuxed samples can report JOC later.
  val joc = TunneledAudio("audio/eac3-joc", passthrough = true)
  val encodedEac3 = eac3.copy(passthrough = true)
  check(next(initial, joc).preferPcm(eac3.mime))
  check(next(initial, encodedEac3).preferPcm(joc.mime))
  check(TunneledAudio.fromKey(joc.key) == encodedEac3)
  check(startup.select(encodedEac3) && marker == encodedEac3)
  check(!startup.sample(joc.mime, hasFrame = true, playing = true, nowMs = 60_000))
  check(!startup.sample(joc.mime, hasFrame = true, playing = false, nowMs = 63_000))
  check(!startup.sample(joc.mime, hasFrame = true, playing = true, nowMs = 90_000))
  check(!startup.sample(joc.mime, hasFrame = true, playing = true, nowMs = 96_999))
  check(startup.sample(joc.mime, hasFrame = true, playing = true, nowMs = 97_000) && marker == null)

  val unwritable = TunneledStartup({ false }, { true })
  check(unwritable.active(true, 0) && !unwritable.select(ac3))
}

private fun videoCapabilityRecovery() {
  val recovery = PathRecovery()
  check(!recovery.canRejectTrial(plan(alternate = false))) { "a sole path must keep playing" }
  check(!recovery.canRejectTrial(plan(selected = "converted"))) { "a converted path must keep playing" }
  for (kind in listOf("direct", "remux")) {
    val sameVideo = plan(alternateKind = kind)
    check(!recovery.canRejectTrial(sameVideo)) { "a $kind alternate cannot fix a failed decoder trial" }
    check(PathRecovery().next(sameVideo, 45.0)?.get("pathId") == "converted") {
      "ordinary error recovery can still try an alternate $kind transport"
    }
  }
  check(recovery.canRejectTrial(plan()))
  check(recovery.canRejectTrial(plan())) { "checking must not spend the alternate" }

  val blackScreen = VideoCapabilityTrial()
  check(!blackScreen.observe(0, 0, 0, 0))
  check(!blackScreen.observe(5_000, 5_000, 0, 0)) { "allow Media3's joining window" }
  check(blackScreen.observe(10_000, 10_000, 0, 0)) { "reject playback with an advancing clock and no video" }

  val stalledAudio = VideoCapabilityTrial()
  check(!stalledAudio.observe(0, 500, 0, 0))
  check(!stalledAudio.observe(8_000, 500, 0, 0)) { "give BitstreamStall time to recover" }
  check(!stalledAudio.observe(15_000, 500, 0, 0)) { "a frozen clock is insufficient evidence" }
  check(!stalledAudio.observe(20_000, 5_500, 0, 0)) { "stalled time does not count as advancing playback" }

  val tunneled = VideoCapabilityTrial()
  check(!tunneled.observe(0, 0, 0, 0, tunneling = true))
  check(!tunneled.observe(10_000, 10_000, 0, 0, tunneling = true))
  check(tunneled.observe(15_000, 15_000, 0, 0, tunneling = true))

  val slideshow = VideoCapabilityTrial()
  check(!slideshow.observe(0, 0, 10, 1))
  check(!slideshow.observe(5_000, 5_000, 20, 101)) { "a single bad window should not fail playback" }
  val command = if (slideshow.observe(10_000, 10_000, 30, 201)) recovery.next(plan(), 45.0) else null
  check(command?.minus("idempotencyKey") == mapOf("kind" to "switch", "pathId" to "converted", "atSeconds" to 45.0)) {
    "sustained frame drops should switch to the converted path at the current position"
  }
  check(!recovery.canRejectTrial(plan())) { "a requested alternate is no longer available" }
  check(recovery.canRejectTrial(plan(session = "another-session")))

  val hardware = VideoCapabilityTrial()
  check(!hardware.observe(0, 0, 0, 0))
  check(!hardware.observe(5_000, 5_000, 119, 1))
  hardware.pause()
  check(!hardware.observe(10_000, 10_000, 119, 1))
  check(!hardware.observe(30_000, 30_000, 119, 1)) { "a gap after rendered video is not a startup failure" }
  hardware.reset()
  check(!hardware.observe(40_000, 40_000, 0, 0))
  check(!hardware.observe(50_000, 50_000, 0, 0, videoEnded = true)) { "video EOS can precede audio EOS" }

  val tx1 = VideoCapabilityTrial()
  check(!tx1.observe(0, 0, 0, 0))
  check(!tx1.observe(5_000, 5_000, 109, 148)) { "TX1 startup drops while the hardware decoder still renders video" }
  check(!tx1.observe(10_000, 10_000, 229, 148))

  val displaySwitch = VideoCapabilityTrial()
  check(!displaySwitch.observe(0, 0, 0, 0))
  check(!displaySwitch.observe(9_000, 9_000, 0, 0))
  displaySwitch.pause()
  check(!displaySwitch.observe(11_000, 11_000, 0, 0))
  check(!displaySwitch.observe(19_000, 19_000, 0, 0))
  displaySwitch.reset()
  check(!displaySwitch.observe(22_000, 22_000, 0, 0)) { "a new decoder starts a fresh trial" }
  check(!displaySwitch.observe(27_000, 27_000, 120, 0))
}


private fun rollingLiveVideoTrial() {
  for (origin in listOf(0L, 1_800_000_000_000L)) {
    val startup = VideoCapabilityTrial()
    val seek = VideoCapabilityTrial()
    val drops = VideoCapabilityTrial()
    for (second in 0L..17L) {
      val elapsed = second * 1_000
      val windowOrigin = origin + (second / 4) * 4_000
      val position = 20_000 + (second % 4) * 1_000
      if (second == 7L) seek.pause() // Media3 position discontinuity
      if (second <= 10L) {
        check(startup.observe(elapsed, position, 0, 0, windowOriginMs = windowOrigin) == (second == 10L)) {
          "a rolling live window must accumulate ten seconds of advancing media time"
        }
        check(drops.observe(elapsed, position, 10 * second, 90 * second,
          windowOriginMs = windowOrigin) == (second == 10L)) {
          "rolling live windows must retain both sustained-drop samples"
        }
      }
      check(seek.observe(elapsed, position + if (second >= 7L) 4_000 else 0, 0, 0,
        windowOriginMs = windowOrigin) == (second == 17L)) {
        "a forward seek must restart the trial even though the absolute media clock advances"
      }
    }
  }
}

private fun softwareVideoTrial() {
  // The host supplies the same counters for hardware and software decoders.
  val healthy = VideoCapabilityTrial()
  val blackScreen = VideoCapabilityTrial()
  val heavyDrops = VideoCapabilityTrial()
  for (second in 0L..15L) {
    val elapsed = second * 1_000
    check(!healthy.observe(elapsed, elapsed, 24 * second, second))
    if (second <= 10L) {
      check(blackScreen.observe(elapsed, elapsed, 0, 0) == (second == 10L))
      check(heavyDrops.observe(elapsed, elapsed, 4 * second, 20 * second) == (second == 10L))
    }
  }
}


private fun mediaButtonStarts() {
  val start = MediaButtonStart()
  val events = mutableListOf<String>()
  fun press(foreground: Boolean, queued: Boolean, allowed: Boolean = true) {
    start.start(
      isForeground = foreground,
      hasQueue = queued,
      promote = { events += "promote"; allowed },
      armDeadline = { events += "arm deadline" },
      dispatch = { events += "dispatch" },
      stopIdle = { promoted -> events += "clear stale notification and stop (promoted=$promoted)" },
    )
  }

  press(foreground = false, queued = false)
  check(events == listOf("promote", "clear stale notification and stop (promoted=true)"))
  check(!start.holdingForeground)
  events.clear()

  press(foreground = false, queued = true)
  check(events == listOf("promote", "arm deadline", "dispatch"))
  check(start.deferNotification(playbackEngaged = false))
  check(!start.deferNotification(playbackEngaged = true))
  check(!start.deadline(playbackEngaged = true))
  check(start.handOff())
  check(!start.deadline(playbackEngaged = false))
  events.clear()

  press(foreground = false, queued = true)
  press(foreground = true, queued = true)
  check(events == listOf("promote", "arm deadline", "dispatch", "arm deadline", "dispatch"))
  check(start.deadline(playbackEngaged = false))
  check(!start.deferNotification(playbackEngaged = false))
  check(!start.handOff())
  events.clear()

  press(foreground = false, queued = true, allowed = false)
  check(events == listOf("promote", "dispatch"))
  check(!start.holdingForeground)
  events.clear()

  press(foreground = true, queued = false)
  check(events == listOf("dispatch"))
}

private fun adaptiveVodAbandon() {
  val legacy = mapOf(
    "resumeMs" to listOf(1000.0), "smoothPlaybackMs" to 60000.0,
    "upgradeDownloadMs" to 12000.0, "upgradeBufferMs" to 15000.0,
    "holdAfterStallMs" to 30000.0, "bandwidthFraction" to 0.75, "abandonAfterDurationMultiple" to 2.0,
  )
  val policy = AdaptiveVodPolicy.from(mapOf("adaptiveVod" to
    legacy + mapOf("coldStartMinMs" to 10000.0, "coldStartTargetMultiple" to 3.0)))!!
  val current = AdaptiveVodAbandon(policy)
  fun expired(atMs: Long, id: String = "high", targetUs: Long = 10_000_000, durationUs: Long = 1_000_000) =
    current.shouldAbandon(id, durationUs, targetUs, atMs)

  current.loaded("low", 1024)
  current.loaded("high", 0)
  check(!expired(2_201))
  check(!expired(30_000))
  check(expired(30_001))
  check(!expired(10_000, targetUs = 2_000_000))
  check(expired(10_001, targetUs = 2_000_000))
  check(!expired(10_000, targetUs = -1))
  check(!expired(32_000, durationUs = 16_000_000))
  check(expired(32_001, durationUs = 16_000_000))
  check(!expired(60_000, durationUs = 0))

  current.loaded("high", 1024)
  check(!expired(2_000))
  check(expired(2_001))
  check(!expired(2_001, id = "other"))
  check(!AdaptiveVodAbandon(policy).shouldAbandon("high", 1_000_000, 10_000_000, 2_001))

  val opened = AdaptiveVodPolicy.from(mapOf("adaptiveVod" to
    legacy + mapOf("openingBudget" to 7507000.0, "openingHeight" to 532.0)))!!
  check(opened.openingBudget == 7507000 && opened.openingHeight == 532)
  val older = AdaptiveVodPolicy.from(mapOf("adaptiveVod" to legacy))!!
  check(older.openingHeight == 0 && older.openingBudget == 0)
  check(AdaptiveVodAbandon(older).shouldAbandon("high", 1_000_000, 10_000_000, 2_001))
}

private fun adaptiveVodThroughput() {
  val policy = AdaptiveVodPolicy(listOf(1000), 60_000, 12_000, 15_000, 30_000, 0.65, 2.0, 1.2, 4096, 3_500, 6_000, 3_000, 1_000, 150, 2, 6_000, 4_000, 10_000.0, 3.0)
  check(policy.mayAbandonOpeningLoad(false, false, true))
  check(!policy.mayAbandonOpeningLoad(true, false, true))
  check(!policy.mayAbandonOpeningLoad(false, true, true))
  check(policy.firstUpgradeBudget(10_000_000.0) == 6_500_000.0)
  check(policy.encoderPace(500, 125.0) == null)
  check(policy.encoderPace(4000, 20.0) == null)
  check(policy.encoderPace(4000, 1600.0) == 2.5)
  check(!policy.encoderCanUpgrade(null, 2.5, 240, 1080))
  check(policy.encoderCanUpgrade(null, 2.5, 240, 720))
  check(policy.encoderCanUpgrade(2.0, 1.0, 240, 1080))
  check(!policy.encoderCanUpgrade(1.1, 5.0, 240, 1080))
  // Lab.21 Fire TV: 240p segments 3–4 looked fast over the wire but only the
  // latter measured live encoder pace. The 2160p encoder then stalled playback.
  val fireBodyRate = maxOf(177_470 * 8000.0 / (15.8 - 0.19), 201_484 * 8000.0 / (906.9 - 902.9))
  val fireEncoderPace = policy.encoderPace(4000, 902.9)
  check(policy.firstUpgradeBudget(fireBodyRate) > 29_260_000)
  check(!policy.encoderCanUpgrade(null, fireEncoderPace, 240, 2160))
  check(policy.encoderCanUpgrade(null, fireEncoderPace, 240, 1080))
  check(!policy.encoderCanUpgrade(null, null, 1080, 2160))
  check(!policy.encoderCanUpgrade(null, 2.0, 1080, 2160))
  check(policy.encoderCanUpgrade(null, 2.5, 1080, 2160))
  check(policy.encoderCanUpgrade(1.3, null, 240, 2160))
  check(PlanAdaptiveRung.from(3, mapOf("height" to 1080, "bandwidth" to 8_000_000, "copy" to true, "speed" to 1.1)) ==
    PlanAdaptiveRung(3, 1080, 8_000_000, true, null))
  check(policy.rungSwitchBufferMs(false, null, 4000) == 0L)
  check(policy.rungSwitchBufferMs(true, null, 4000) == 6000L)
  val legacyReserve = policy.rungSwitchBufferMs(true, null, 4000)
  val legacyUhdReserve = policy.rungSwitchBufferMs(true, null, 4000, 2160)
  // A 6.5 s HD queue drained on the first cold UHD fragment on Google TV.
  check(policy.rungSwitchBufferMs(true, null, 4000, 1080) == legacyReserve)
  check(!policy.canCommitUpgrade(6499.0, legacyUhdReserve))
  check(policy.canCommitUpgrade(10_036.0, legacyUhdReserve))
  check(legacyUhdReserve == policy.rungSwitchBufferMs(true, null, 0, 2160))
  check(policy.rungSwitchBufferMs(true, 1.2, 4000, 2160) == 7000L)
  check(!policy.canCommitUpgrade(2000.0, legacyReserve))
  check(!policy.canCommitUpgrade(5999.9, legacyReserve))
  check(policy.canCommitUpgrade(6000.0, legacyReserve))
  check(policy.openingTranscodeBufferMs(4000) == 10_000L)
  check(policy.openingTranscodeBufferMs(0) == 10_000L)
  check(!policy.openingTranscodeQueueFull(6100.0, 4000, 1f))
  check(policy.openingTranscodeQueueFull(6600.0, 4000, 1f))
  check(policy.openingTranscodeQueueFull(15_997.0, 4000, 1f))
  val warm = AdaptiveWarmGate(policy)
  check(warm.hint(1, null, 1000) == null)
  check(warm.hint(1, 1.19, 1000) == null)
  val refused = checkNotNull(warm.hint(1, 1.2, 1000))
  check(warm.waitForInitMs(1, 1000, 8000.0, 6000) == 300.0)
  check(warm.waitForInitMs(1, 1000, 6000.0, 6000) == 0.0)
  check(warm.waitForInitMs(1, 1000, 6075.0, 6000) == 75.0)
  warm.resolve(1, refused.attempt, false)
  check(warm.waitForInitMs(1, 1001, 8000.0, 6000) == 0.0)
  val afterRefusal = warm.switchBufferMs(1, 1.2, 4000, 1080, 1001)
  check(afterRefusal == legacyReserve)
  check(!policy.canCommitUpgrade(5999.9, afterRefusal))
  check(policy.canCommitUpgrade(6000.0, afterRefusal))
  val unanswered = checkNotNull(warm.hint(2, 1.5, 2000))
  check(warm.waitForInitMs(2, 2299, 12_000.0, 10_000) == 1.0)
  check(warm.waitForInitMs(2, 2300, 12_000.0, 10_000) == 0.0)
  check(warm.hint(1, 1.2, 4000) == null)
  check(warm.switchBufferMs(2, 1.5, 4000, 2160, 2001) == legacyUhdReserve)
  check(warm.switchBufferMs(2, 1.5, 4000, 2160, 9000) == legacyUhdReserve)
  check(warm.hint(2, 1.5, 9000) == null)
  warm.resolve(2, unanswered.attempt, true)
  check(warm.switchBufferMs(2, 1.5, 4000, 2160, 9001) == legacyUhdReserve)
  val admitted = checkNotNull(warm.hint(3, 1.5, 1000))
  check(warm.waitForInitMs(3, 1001, 12_000.0, 10_000) == 299.0)
  warm.resolve(3, admitted.attempt, true)
  check(warm.waitForInitMs(3, 1002, 12_000.0, 10_000) == 0.0)
  check(warm.switchBufferMs(3, 1.5, 4000, 2160, 7999) == 7000L)
  check(warm.switchBufferMs(3, 1.5, 4000, 1080, 7999) == legacyReserve)
  warm.reset()
  check(warm.hint(1, 1.2, 10_000) != null)

  val wireLadder = listOf(
    mapOf("height" to 240, "bandwidth" to 464_000, "copy" to true),
    mapOf("height" to 1080, "bandwidth" to 7_660_000, "copy" to false, "speed" to 1.8),
  )
  val adaptivePlan = PlaybackPlan.from(mapOf("sessionId" to "s", "revision" to 1, "sourceGeneration" to 1,
    "seekGeneration" to 1, "selectedPathId" to "primary",
    "paths" to listOf(mapOf("id" to "primary", "kind" to "transcode", "transport" to "hls", "readiness" to "ready")),
    "ladder" to wireLadder))!!
  check(adaptivePlan.ladder == listOf(PlanAdaptiveRung(0, 240, 464_000, true, null),
    PlanAdaptiveRung(1, 1080, 7_660_000, false, 1.8)))

  val openingQueue = OpeningTranscodeQueue(policy)
  // Google TV was capped at 10.4 s when the first useful sample arrived.
  check(!openingQueue.allowUpgradeLoad(14_000_000L, 10_414.0, null))
  check(!openingQueue.allowUpgradeLoad(14_000_000L, 5_999.0, legacyReserve))
  check(openingQueue.allowUpgradeLoad(14_000_000L, 10_414.0, legacyReserve))
  check(openingQueue.allowUpgradeLoad(14_000_000L, 7_200.0, legacyReserve))
  // A lower-rung load can win the first boundary while the warm reply is pending.
  check(openingQueue.allowUpgradeLoad(18_000_000L, 11_200.0, legacyReserve))
  openingQueue.upgradeSelected()
  check(openingQueue.allowUpgradeLoad(18_000_000L, 10_000.0, legacyReserve))
  check(!openingQueue.allowUpgradeLoad(22_000_000L, 11_200.0, legacyReserve))
  val openingPause = OpeningTranscodeQueue(policy)
  check(!openingPause.pauseForSample(2_000, 2_000.0, false))
  check(!openingPause.pauseForSample(2_500, 6_000.0, true))
  check(!openingPause.pauseForSample(3_000, 8_500.0, false))
  check(openingPause.pauseForSample(4_290, 6_000.0, false))
  check(openingPause.pauseForSample(4_639, 5_651.0, false))
  check(!openingPause.pauseForSample(4_639, 5_651.0, true))
  check(!openingPause.pauseForSample(4_639, 3_499.0, false))
  check(!openingPause.pauseForSample(4_640, 5_650.0, false))
  check(!openingPause.pauseForSample(8_000, 6_000.0, false))
  // The Fire TV UHD offer is 29.26 Mbit/s. Six seconds require two whole 4 s pieces.
  check(!policy.encoderReserveFits(29_260_000, legacyReserve, 4000, 16 * 1024 * 1024))
  check(!policy.encoderReserveFits(29_260_000, legacyReserve, 4000, 24 * 1024 * 1024))
  check(policy.encoderReserveFits(29_260_000, legacyReserve, 4000, 32 * 1024 * 1024))
  check(policy.encoderReserveFits(7_660_000, legacyReserve, 4000, 16 * 1024 * 1024))

  // Google TV's 1080p rewind to its retained boundary cold-started two encoders.
  check(policy.queuedRepairRetainMs(true, true) == null)
  check(policy.queuedRepairRetainMs(true, false) == null)
  check(policy.queuedRepairRetainMs(false, true) == 1000L)
  check(policy.queuedRepairRetainMs(false, false) == 6000L)

  check(!policy.canCommitFirstTarget(true, 720, 1080, 1))
  check(policy.canCommitFirstTarget(true, 1080, 1080, 1))
  check(policy.canCommitFirstTarget(true, 720, 1080, 2))
  check(policy.canCommitFirstTarget(false, 720, 1080, 1))
  check(!policy.canChangeRungHeight(true, 1080, 1080))
  check(policy.canChangeRungHeight(true, 720, 1080))
  check(policy.canChangeRungHeight(false, 1080, 1080))
  check(policy.transcodeCanGrow(0, true, 4000, 1750))
  check(!policy.transcodeCanGrow(0, true, 4000, 4300))
  check(!policy.transcodeCanGrow(0, false, 4000, 1750))
  check(policy.rungSwitchBufferMs(true, 1.2, 4000) == 7000L)
  check(policy.rungSwitchBufferMs(true, 1.1, 4000) > 7000L)
  check(!policy.shouldRetreatFromEncoderUpgrade(1, 4000, 4883, 6000, false))
  check(policy.shouldRetreatFromEncoderUpgrade(1, 4000, 1000, 3499, false))
  check(!policy.shouldRetreatFromEncoderUpgrade(2, 4000, 5200, 6000, false))
  check(policy.shouldRetreatFromEncoderUpgrade(2, 4000, 4001, 6000, true))
  check(!policy.shouldRetreatFromEncoderUpgrade(2, 4000, 4000, 6000, true))
  val throughput = AdaptiveVodThroughput(policy)
  val uri = Uri.parse("https://example.test/segment")
  fun transfer(bodyMs: Long, chunkBytes: Int = 40_000, paced: Boolean = false): DataSpec {
    val spec = DataSpec(uri)
    throughput.open(spec).apply {
      headers(paced)
      read(0, 0)
      read(chunkBytes, 8_000_000_000)
      if (bodyMs > 0) read(chunkBytes, 8_000_000_000 + bodyMs * 1_000_000)
      complete()
    }
    return spec
  }
  fun segment(completedMs: Long, bodyMs: Long, chunkBytes: Int = 40_000, paced: Boolean = false, bitrate: Int = 0) =
    throughput.loaded(transfer(bodyMs, chunkBytes, paced), completedMs, bitrate)

  // Google TV opened with two sub-second cuts. They cannot establish a downgrade.
  segment(100, 6, 3_142)
  segment(200, 4, 5_126)
  check(throughput.snapshot(200).downgradeBps == 0.0)
  check(throughput.latestBody == null)
  throughput.clear()
  segment(500, 13, 18_020)
  check(throughput.snapshot(500).latestBps > 21_000_000.0)
  check(throughput.snapshot(500).peakBps == 0.0)
  check(throughput.snapshot(500).usefulBodies == 0)
  throughput.clear()

  // Google TV's two early 240p bodies started with keepalive padding,
  // followed by a complete unpadded body late enough for a real network sample.
  check(segment(1000, 155, 88_743, paced = true)?.paced == true)
  check(segment(2600, 394, 100_750, paced = true)?.paced == true)
  check(throughput.snapshot(2600).peakBps == 0.0)
  segment(3600, 15, 52_161, bitrate = 464_000)
  segment(4200, 13, 53_948, bitrate = 464_000)
  check(throughput.snapshot(4200).peakBps > 65_000_000.0)
  segment(5000, 12, 60_000, bitrate = 7_660_000)
  segment(6000, 13, 60_000, bitrate = 7_660_000)
  segment(7000, 12, 60_000, paced = true, bitrate = 7_660_000)
  check(throughput.legacyUhdBudget(7000, 7_660_000) == 0.0)
  segment(8000, 14, 60_000, bitrate = 7_660_000)
  check(throughput.legacyUhdBudget(8000, 7_660_000) > 29_260_000.0)
  check(throughput.legacyUhdBudget(17_001, 7_660_000) == 0.0)
  throughput.clear()

  segment(1_000, 80)
  check(throughput.snapshot(1_000).peakBps == 8_000_000.0)
  check(throughput.snapshot(1_000).downgradeBps == 0.0)
  transfer(500) // An init load has no matching video segment completion.
  segment(7_000, 20)
  check(throughput.snapshot(7_000).peakBps == 32_000_000.0)
  check(throughput.snapshot(7_000).usefulBodies == 2)
  check(throughput.snapshot(7_000).downgradeBps == 32_000_000.0)
  check(throughput.snapshot(19_001).peakBps == 0.0)
  segment(8_000, 5, 500)
  segment(9_000, 0)
  check(throughput.upgradeBudgetBps == 0.0)
  segment(13_000, 40)
  check(throughput.snapshot(13_000).peakBps == 32_000_000.0)
  check(throughput.upgradeBudgetBps == 5_200_000.0)
  segment(14_000, 20)
  check(throughput.upgradeBudgetBps == 10_400_000.0)

  val stale = DataSpec(uri)
  val oldTransfer = throughput.open(stale)
  throughput.clear()
  oldTransfer.apply { read(32_000, 1); read(32_000, 20_000_001); complete() }
  throughput.loaded(stale, 15_000)
  segment(27_000, 40)
  check(throughput.upgradeBudgetBps == 0.0)

  val retry = AdaptiveVodRetry(policy)
  val failed = 7_660_000
  val belowFailed = 6_260_000
  check(!retry.retreat(1_000, null))
  check(retry.allowsUpgrade(1_000, failed))
  check(retry.retreat(2_000, belowFailed, failed))
  check(retry.lowerCap == belowFailed)
  check(!retry.allowsUpgrade(4_999, belowFailed))
  throughput.clear()
  segment(5_000, 14, 52_161)
  check(policy.firstUpgradeBudget(throughput.snapshot(5_000).peakBps) > failed)
  check(retry.allowsUpgrade(5_000, belowFailed))
  check(!retry.allowsUpgrade(5_000, failed))
  check(retry.allowsUpgrade(17_000, failed))
}
