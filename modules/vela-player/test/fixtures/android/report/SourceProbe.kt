package app.ether.vela.player

private fun plan(path: String, generation: Int, seek: Int = 1, fileURL: String = "https://media.example/original", playing: String? = null) = checkNotNull(PlaybackPlan.from(mapOf(
  "sessionId" to "test", "revision" to generation + seek, "sourceGeneration" to generation, "seekGeneration" to seek,
  "selectedPathId" to path, "selectedVersionId" to "picked", "playingVersionId" to playing, "selectedAudioTrackId" to "english",
  "paths" to listOf(
    mapOf("id" to "file", "kind" to "direct", "transport" to "file", "readiness" to "ready", "url" to fileURL),
    mapOf("id" to "pending", "kind" to "transcode", "transport" to "hls", "readiness" to "preparing"),
    mapOf("id" to "hls", "kind" to "transcode", "transport" to "hls", "readiness" to "ready"),
  ),
)))

fun main() {
  var snapshot = emptyMap<String, Any?>()
  val observations = mutableListOf<Map<*, *>>()
  val errors = mutableListOf<String>()
  val report = PlayerReport({ snapshot = it }, { observations += it["observation"] as Map<*, *> },
    { errors += it["message"] as String }, {}, {})
  val file = plan("file", 1)
  report.adopt(file, newSession = true)
  report.bindSource(file, checkNotNull(file.selectedPath))
  // A channel whose first load fails before its window is known joins live again, not the window's start.
  val opening = PlayerState().apply { position = 7200.0; joiningLive = true }
  check(opening.place == null)
  check(opening.apply { joiningLive = false }.place == 7200.0)
  val old = PlayerState().apply {
    loaded = true
    hasFrame = true
    hasVideoTrack = true
    videoParams = mapOf("w" to 1920L, "h" to 1080L)
    format.delivery = "passthrough"
  }
  report.display = { mapOf("range" to "hdr10") }
  report.publish(old, null, force = true)
  check(snapshot["strategy"] == "direct" && snapshot["audioTrackId"] == "english")
  check(snapshot["video"] is Map<*, *> && snapshot["format"] is Map<*, *>)

  val changedURL = plan("file", 1, fileURL = "https://media.example/replacement")
  report.adopt(changedURL, newSession = false)
  check(!report.hasSource(changedURL) && report.hasSource(file))
  check(report.hasSource(plan("file", 1, seek = 2)))

  report.adopt(file, newSession = false)
  old.failure = "Previous decoder failed"
  report.publish(old, null, force = true)
  check(errors == listOf("Previous decoder failed"))

  report.adopt(plan("pending", 2), newSession = false)
  repeat(2) {
    report.publish(old, null, force = true)
    check(snapshot["sourceGeneration"] == 2 && snapshot["seekGeneration"] == 1)
    for (key in listOf("format", "sourceId", "strategy", "video", "audioTrackId", "currentBitrateBps")) {
      check(snapshot[key] == null) { "The previous source's ${key} was published under generation 2" }
    }
    check(snapshot["videoPresented"] == false)
    check(snapshot["state"] == "loading" && snapshot["failure"] == null)
    check(errors == listOf("Previous decoder failed"))
  }

  old.failure = "Server refused the new path"
  report.publish(old, null, force = true, planFailure = true)
  report.publish(old, null, force = true)
  check(snapshot["state"] == "failed")
  check(errors == listOf("Previous decoder failed", "Server refused the new path"))

  val hls = plan("hls", 2)
  report.adopt(hls, newSession = false)
  report.bindSource(hls, checkNotNull(hls.selectedPath))
  val replacement = PlayerState().apply {
    videoParams = mapOf("w" to 1280L, "h" to 720L)
    format.delivery = "decoded"
  }
  report.publish(replacement, null, force = true)
  check(snapshot["strategy"] == "transcode")
  check((snapshot["video"] as? Map<*, *>)?.get("height") == 720L)
  check(((snapshot["format"] as? Map<*, *>)?.get("audioOut") as? Map<*, *>)?.get("delivery") == "decoded")

  replacement.warmRung = mapOf("variant" to 2, "attempt" to 1)
  report.publish(replacement, null)
  check(snapshot["warmRung"] == replacement.warmRung)
  replacement.warmRung = mapOf("variant" to 3, "attempt" to 2)
  report.publish(replacement, null)
  check(snapshot["warmRung"] == replacement.warmRung)

  report.adopt(plan("hls", 2, seek = 2), newSession = false)
  report.publish(replacement, null, force = true)
  check(snapshot["video"] == null && snapshot["format"] == null && snapshot["warmRung"] == null)

  val current = plan("hls", 2, seek = 2)
  report.bindSource(current, checkNotNull(current.selectedPath))
  replacement.loaded = true
  replacement.position = 12.0
  replacement.cacheAhead = 5.0
  replacement.seeking = true
  replacement.publishedSeekPosition = 42.1234
  report.publish(replacement, 42.1234)
  check(observations.last()["positionSeconds"] == 42.1234)
  check(observations.last()["state"] == "buffering")
  check(observations.last()["seekGeneration"] == 2)
  check(observations.last()["playableRanges"] == emptyList<Any>())
  replacement.publishedSeekPosition = null
  replacement.seeking = false
  replacement.position = 42.3
  report.publish(replacement, null)
  check(observations.last()["positionSeconds"] == 42.3)
  check(observations.last()["state"] == "paused")

  // Another copy takes over under the same selection: its own tracks are reported, not the viewer's pick from the first file.
  report.adopt(plan("file", 3, playing = "picked"), newSession = true)
  report.audioTrackId = "spanish"
  report.audioClientOnly = true
  report.adopt(plan("file", 3, seek = 2, playing = "picked"), newSession = false)
  check(report.audioTrackId == "spanish")
  report.adopt(plan("file", 4, seek = 2, playing = "stand-in"), newSession = false)
  check(report.audioTrackId == "english")
}
