package app.ether.vela.player

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.DataSpec
import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.net.InetSocketAddress

private fun plan(selected: String = "original", session: String = "one", fallback: String = "idle", alternate: Boolean = true, alternateKind: String = "transcode") = PlaybackPlan.from(mapOf(
  "sessionId" to session, "revision" to 1, "sourceGeneration" to 2, "seekGeneration" to 3,
  "selectedPathId" to selected, "fallback" to mapOf("state" to fallback),
  "paths" to (listOf(mapOf("id" to "original", "kind" to "direct", "transport" to "file", "readiness" to "ready")) +
    if (alternate) listOf(mapOf("id" to "converted", "kind" to alternateKind, "transport" to "hls", "readiness" to "on-demand")) else emptyList())
))!!

fun main(args: Array<String>) {
  if (args.isNotEmpty()) {
    args.forEach { row ->
      val (hasTracks, hasVideo, support, expectsVideo) = row.split(',')
      println(missingPlayableVideo(hasTracks.toBooleanStrict(), hasVideo.toBooleanStrict(),
        VideoSupport.valueOf(support), expectsVideo.toBooleanStrict()))
    }
    return
  }
  mediaButtonStarts()

  check(usesFfmpegFlac("audio/flac", false) { it == "audio/flac" })
  check(!usesFfmpegFlac("audio/flac", false) { false })
  check(!usesFfmpegFlac("audio/flac", true) { error("Secure decoders stay with MediaCodec") })
  check(!usesFfmpegFlac("audio/mp4a-latm", false) { error("AAC stays with MediaCodec") })

  videoCapabilityRecovery()
  rollingLiveVideoTrial()
  softwareVideoTrial()
  audioSinkRecovery()
  tunneledPlaybackRecovery()
  tunneledStartupRecovery()

  val subtitle = SubtitleWindowClock(60_500_000)
  check(subtitle.fromMillis(2_500_700, null) == 63_000L)
  check(subtitle.mediaMicros(60_000_000) == -500_000L)
  check(subtitle.mediaMicros(63_250_000) == 2_750_000L)
  check(subtitle.fromMillis(102_499_000, 63_000) == 63_000L)
  check(subtitle.fromMillis(102_500_000, 63_000) == 163_000L)
  check(subtitle.fromMillis(44_000_000, null) == 104_500L) // first request after a seek
  check(subtitle.fromMillis(1_000_000, 163_000) == 61_500L)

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
  val defaultStart = lowDelayPlan + ("usesDefaultLiveStart" to true)
  val initial = PlaybackPlan.from(defaultStart)!!
  check(initial.usesDefaultLiveStart)
  check(!PlaybackPlan.from(lowDelayPlan)!!.usesDefaultLiveStart)
  check(!PlaybackPlan.from(lowDelayPlan + ("usesDefaultLiveStart" to "true"))!!.usesDefaultLiveStart)
  check(initial.positionForLoad(firstLiveLoad = true) == null)
  check(initial.positionForLoad(firstLiveLoad = false) == 1200.0)
  val startOver = PlaybackPlan.from(lowDelayPlan + ("live" to mapOf("mode" to "startOver")) +
    ("positionSeconds" to 0.0))!!
  check(startOver.positionForLoad(firstLiveLoad = true) == 0.0)
  val goLive = PlaybackPlan.from(defaultStart + ("joinsLiveEdge" to true) +
    ("sourceGeneration" to 2) + ("seekGeneration" to 2))!!
  check(goLive.sessionId == startOver.sessionId)
  check(goLive.positionForLoad(firstLiveLoad = false) == null)

  for (preview in listOf(false, true)) for (live in listOf(false, true)) {
    val policy = playbackBuffering(preview, live)
    check(policy.maximumMs >= policy.minimumMs)
    check(policy.minimumMs >= policy.startMs && policy.minimumMs >= policy.resumeMs)
    check(policy.startMs == if (live) 3000 else 500)
    check(policy.resumeMs == if (live) 5000 else 1000)
    check(policy.prioritizeTime == live)
  }
  check(playbackBuffering(true, true).maximumMs == 20000)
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
  check(originalEndedEarly(120.0, 300.0))
  check(!originalEndedEarly(299.5, 300.0))
  check(!originalEndedEarly(120.0, null))
  check(PlanPath.from(mapOf("id" to "file", "kind" to "direct", "transport" to "file", "readiness" to "ready", "originalVideo" to mapOf("codec" to "ffv1")))!!.expectsVideo)
  val vp9Path = mapOf("id" to "file", "kind" to "direct", "transport" to "file", "readiness" to "ready",
    "original" to true, "originalVideo" to mapOf("codec" to "vp9", "bitDepth" to 10.0))
  check(PlanPath.from(vp9Path)?.originalBitDepth == 10)
  check(PlanPath.from(vp9Path - "originalVideo")?.originalBitDepth == null)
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
  check(recovery.next(plan(), 123.0) == mapOf("kind" to "switch", "pathId" to "converted", "atSeconds" to 123.0))
  check(recovery.next(plan(selected = "converted", fallback = "unsupported"), 123.0) == null)
  check(recovery.next(plan(session = "two"), -2.0)?.get("atSeconds") == 0.0)
  val lazy = PathRecovery()
  check(lazy.next(plan(alternate = false), 5.0)?.get("kind") == "prepare-fallback")
  check(lazy.next(plan(alternate = false), 5.0) == null)
  check(lazy.awaitsFallback(plan(fallback = "preparing")))
  check(lazy.next(plan(fallback = "ready"), 5.0)?.get("pathId") == "converted")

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
}

private fun tunneledStartupRecovery() {
  val ac3 = TunneledAudio("audio/ac3", passthrough = true)
  val ac3Pcm = ac3.copy(passthrough = false)
  val eac3 = TunneledAudio("audio/eac3", passthrough = false)
  val aac = TunneledAudio("audio/mp4a-latm", passthrough = false)
  val initial = TunneledStartupPolicy.restore(null, "v1", emptyMap(), emptyList())
  fun next(policy: TunneledStartupPolicy, vararg interrupted: TunneledAudio) =
    TunneledStartupPolicy.restore("v1", "v1", policy.counts, interrupted.toList())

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
  check(command == mapOf("kind" to "switch", "pathId" to "converted", "atSeconds" to 45.0)) {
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
