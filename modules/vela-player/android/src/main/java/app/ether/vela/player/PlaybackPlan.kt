// The parts of a Vela v0 playback plan (packages/protocol/types.ts, PlaybackPlan) the player reads, from
// the `plan` prop (React Native passes JSON numbers as Double).
package app.ether.vela.player

import java.time.OffsetDateTime

internal data class AdaptiveVodPolicy(
  val resumeMs: List<Int>,
  val smoothPlaybackMs: Long,
  val upgradeDownloadMs: Long,
  val upgradeBufferMs: Long,
  val holdAfterStallMs: Long,
  val bandwidthFraction: Double,
  val abandonAfterDurationMultiple: Double,
  val minRungSpeed: Double,
  val bodySampleMinBytes: Long,
  val unopenedUpgradeBufferMs: Long,
  val legacyTranscodeBufferMs: Long,
  val warmTranscodeStartupMs: Long,
  val firstCopyRepairBufferMs: Long,
  val minTranscodeBufferGrowthMs: Long,
  val replaceMinRungs: Int,
  val retainBufferMs: Long,
  val openingAbandonMinMs: Long,
  val coldStartMinMs: Double,
  val coldStartTargetMultiple: Double,
  val minEncoderPaceSampleMs: Long = 1000,
  val minEncoderWaitSampleMs: Long = 100,
  val firstUpgradeMinBodyBytes: Long = 65_536,
  val transcodeStartBufferMs: Long = 2500,
  val upgradeRetryCooldownMs: Long = 3000,
  val legacyUhdMinHeight: Int = 2160,
  val legacyUhdMinFromHeight: Int = 1080,
  val openingRampMs: Long = 24_000,
  val defaultSegmentMs: Long = 4000,
  val openingQueueMarginMs: Long = 500,
  val legacyUhdBodySamples: Int = 3,
  val warmWindowMs: Long = 7000,
  val warmInitWaitMs: Long = 300,
  val openingBudget: Int = 0,
  val openingHeight: Int = 0,
) {
  fun mayAbandonOpeningLoad(played: Boolean, completed: Boolean, encoder: Boolean): Boolean =
    !completed && (!played || !encoder)

  fun firstUpgradeBudget(peakBodyBps: Double): Double = peakBodyBps * bandwidthFraction

  fun rungSwitchBufferMs(transcode: Boolean, speed: Double?, segmentMs: Long, height: Int = 0): Long = when {
    !transcode -> 0L
    speed == null && height >= legacyUhdMinHeight ->
      legacyTranscodeBufferMs + (segmentMs.takeIf { it > 0 } ?: defaultSegmentMs)
    speed == null -> legacyTranscodeBufferMs
    speed < minRungSpeed -> Long.MAX_VALUE / 1000
    else -> warmTranscodeStartupMs + segmentMs.coerceAtLeast(0)
  }

  fun canCommitUpgrade(bufferMs: Double, reserveMs: Long): Boolean = bufferMs >= reserveMs

  fun encoderReserveFits(bitrate: Int, reserveMs: Long, segmentMs: Long, byteLimit: Int): Boolean {
    val segment = segmentMs.takeIf { it > 0 } ?: defaultSegmentMs
    val segmentsNeeded = (reserveMs - 1).coerceAtLeast(0) / segment + 1
    val playableMs = byteLimit * 8000L / bitrate
    return segmentsNeeded <= playableMs / segment
  }

  fun openingTranscodeBufferMs(segmentMs: Long): Long {
    val segment = segmentMs.takeIf { it > 0 } ?: defaultSegmentMs
    return legacyTranscodeBufferMs + segment
  }

  fun openingTranscodeQueueFull(bufferMs: Double, segmentMs: Long, speed: Float): Boolean {
    val segment = segmentMs.takeIf { it > 0 } ?: defaultSegmentMs
    return (bufferMs + segment) / speed > openingTranscodeBufferMs(segment) + openingQueueMarginMs
  }

  fun canChangeRungHeight(encoder: Boolean, from: Int, to: Int): Boolean =
    !encoder || from <= 0 || to <= 0 || from != to

  fun canCommitFirstTarget(encoder: Boolean, height: Int, highestEligibleHeight: Int, usefulBodies: Int): Boolean =
    !encoder || height >= highestEligibleHeight || usefulBodies >= 2

  fun transcodeCanGrow(growthMs: Long, capped: Boolean, mediaMs: Long, loadMs: Long): Boolean =
    growthMs >= minTranscodeBufferGrowthMs ||
      (capped && loadMs > 0 && mediaMs - loadMs >= minTranscodeBufferGrowthMs)

  fun queuedRepairRetainMs(encoder: Boolean, firstUpgrade: Boolean): Long? =
    if (encoder) null else if (firstUpgrade) firstCopyRepairBufferMs else retainBufferMs

  fun shouldRetreatFromEncoderUpgrade(
    segmentsLoaded: Int, durationMs: Long, elapsedMs: Long, bufferMs: Long, previousSlow: Boolean,
  ): Boolean = bufferMs < unopenedUpgradeBufferMs ||
    (segmentsLoaded >= 2 && previousSlow && durationMs > 0 && elapsedMs > durationMs)

  fun encoderPace(mediaMs: Long, headersMs: Double?): Double? =
    if (mediaMs >= minEncoderPaceSampleMs && headersMs != null && headersMs >= minEncoderWaitSampleMs) mediaMs / headersMs else null

  fun encoderCanUpgrade(advertisedSpeed: Double?, observedSpeed: Double?, currentHeight: Int, targetHeight: Int): Boolean {
    if (advertisedSpeed != null) return advertisedSpeed >= minRungSpeed
    if (targetHeight >= legacyUhdMinHeight) {
      return observedSpeed != null && currentHeight >= legacyUhdMinFromHeight &&
        observedSpeed >= minRungSpeed * maxOf(1.0, targetHeight.toDouble() / currentHeight)
    }
    if (observedSpeed == null || currentHeight <= 0 || targetHeight <= 0) return true
    return observedSpeed >= minRungSpeed * kotlin.math.sqrt(maxOf(1.0, targetHeight.toDouble() / currentHeight))
  }

  companion object {
    fun from(plan: Map<String, Any?>): AdaptiveVodPolicy? {
      val policy = plan.map("adaptiveVod") ?: return null
      val resume = (policy["resumeMs"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() }
        ?.takeIf { it.isNotEmpty() } ?: return null
      return AdaptiveVodPolicy(
        resume, policy.number("smoothPlaybackMs")?.toLong() ?: return null,
        policy.number("upgradeDownloadMs")?.toLong() ?: return null,
        policy.number("upgradeBufferMs")?.toLong() ?: return null,
        policy.number("holdAfterStallMs")?.toLong() ?: return null,
        policy.number("bandwidthFraction") ?: return null,
        policy.number("abandonAfterDurationMultiple") ?: return null,
        policy.number("minRungSpeed")?.takeIf { it > 0 } ?: 1.2,
        policy.number("bodySampleMinBytes")?.toLong()?.takeIf { it > 0 } ?: 16_384L,
        policy.number("unopenedUpgradeBufferMs")?.toLong() ?: Long.MAX_VALUE / 1000,
        policy.number("legacyTranscodeBufferMs")?.toLong() ?: 6000L,
        policy.number("warmTranscodeStartupMs")?.toLong() ?: 3000L,
        policy.number("firstCopyRepairBufferMs")?.toLong() ?: 1000L,
        policy.number("minTranscodeBufferGrowthMs")?.toLong() ?: 0L,
        policy.number("replaceMinRungs")?.toInt() ?: Int.MAX_VALUE,
        policy.number("retainBufferMs")?.toLong() ?: Long.MAX_VALUE / 1000,
        policy.number("openingAbandonMinMs")?.toLong() ?: Long.MAX_VALUE / 1000,
        policy.number("coldStartMinMs")?.takeIf { it.isFinite() && it > 0 } ?: 0.0,
        policy.number("coldStartTargetMultiple")?.takeIf { it.isFinite() && it > 0 } ?: 0.0,
        policy.number("minEncoderPaceSampleMs")?.toLong() ?: 1000,
        policy.number("minEncoderWaitSampleMs")?.toLong() ?: 100,
        policy.number("firstUpgradeMinBodyBytes")?.toLong()?.takeIf { it > 0 } ?: 65_536,
        policy.number("transcodeStartBufferMs")?.toLong()?.takeIf { it >= 0 } ?: 2500,
        policy.number("upgradeRetryCooldownMs")?.toLong()?.takeIf { it > 0 } ?: 3000,
        policy.number("legacyUhdMinHeight")?.toInt()?.takeIf { it > 0 } ?: 2160,
        policy.number("legacyUhdMinFromHeight")?.toInt()?.takeIf { it > 0 } ?: 1080,
        policy.number("openingRampMs")?.toLong()?.takeIf { it > 0 } ?: 24_000,
        policy.number("defaultSegmentMs")?.toLong()?.takeIf { it > 0 } ?: 4000,
        policy.number("openingQueueMarginMs")?.toLong()?.takeIf { it >= 0 } ?: 500,
        policy.number("legacyUhdBodySamples")?.toInt()?.takeIf { it >= 2 } ?: 3,
        policy.number("warmWindowMs")?.toLong()?.takeIf { it > 0 } ?: 7000,
        policy.number("warmInitWaitMs")?.toLong()?.coerceIn(0, 300) ?: 300,
        policy.number("openingBudget")?.toInt() ?: 0,
        policy.number("openingHeight")?.toInt() ?: 0,
      )
    }
  }
}

internal class PlaybackPlan(
  val sessionId: String,
  val revision: Int,
  val sourceGeneration: Int,
  val seekGeneration: Int,
  val positionSeconds: Double,
  val durationSeconds: Double?,
  val paths: List<PlanPath>,
  val ladder: List<PlanAdaptiveRung> = emptyList(),
  val selectedPathId: String,
  val audioTracks: List<PlanTrack>,
  val subtitleTracks: List<PlanTrack>,
  val selectedAudioTrackId: String?,
  val selectedSubtitleTrackId: String?,
  val chapters: List<PlanChapter>,
  val fallbackState: String? = null,
  val live: Boolean = false,
  /** `live.mode`: adaptive, low-delay or startOver (a growing programme played from its start). */
  val liveMode: String? = null,
  val lowLatencySeconds: Double? = null,
  val selectedVersionId: String? = null,
  /** The release that plays; the server can go on with another copy while the selection stays. */
  val playingVersionId: String? = null,
  val timeshiftClock: TimeshiftClock? = null,
  val timeshiftRecoveryAtMs: Double? = null,
  val usesDefaultLiveStart: Boolean = false,
  val joinsLiveEdge: Boolean = false,
  val audioOnly: Boolean = false,
  val playActionId: String? = null,
  val adaptiveVod: AdaptiveVodPolicy? = null,
  val catchUp: Boolean = false,
  val ladderSize: Int = ladder.size,
) {
  /** Start over: a live (EVENT) playlist that begins at the programme's start; it is joined at the plan position. */
  val startOver: Boolean
    get() = live && liveMode == "startOver"

  /** Only the first load ignores the opening cursor of an untouched session. */
  fun positionForLoad(firstLiveLoad: Boolean): Double? =
    positionSeconds.takeUnless { joinsLiveEdge || (firstLiveLoad && usesDefaultLiveStart) }

  /** Whether another file than [previous] plays: the viewer's selection or the release behind it changed. */
  fun changesVersion(previous: PlaybackPlan?): Boolean =
    previous?.selectedVersionId != selectedVersionId ||
      (previous?.playingVersionId != null && playingVersionId != null && previous.playingVersionId != playingVersionId)

  val selectedPath: PlanPath?
    get() = paths.firstOrNull { it.id == selectedPathId }

  fun audioTrack(id: String?): PlanTrack? = audioTracks.firstOrNull { it.id == id }

  fun subtitleTrack(id: String?): PlanTrack? = subtitleTracks.firstOrNull { it.id == id }

  /** The sidecars Media3 is given when the item is prepared (PlaybackEngine.load). */
  fun renderableSidecarIds(): Set<String> =
    subtitleTracks.filter { it.canRenderExternal && it.externalUrl != null }.mapTo(mutableSetOf()) { it.id }

  /** The prepared item's identity: a plan with the same key plays on in the item already prepared. A server's
   * VOD HLS is replaced when a seek restarts its encoder, under the same URL and source generation: only the
   * seek generation (and the playlist's timeline origin) move, so they are part of its identity and the new
   * item is prepared once. An original file and a live window keep their item across seeks. */
  fun sourceKey(path: PlanPath): String {
    val key = "$sessionId:${path.id}:$sourceGeneration"
    return if (MediaTimeline.applies(this, path)) "$key:$seekGeneration:${MediaTimeline.of(this, path).origin}" else key
  }

  companion object {
    /** A plan, or null when a required field is missing. */
    fun from(value: Map<String, Any?>): PlaybackPlan? {
      val live = value.map("live")
      val lowLatencySeconds = value.map("livePolicy")?.takeIf {
        live?.text("mode") == "low-delay" && it.text("latencyProfile") == "low"
      }?.number("targetLatencySeconds")?.takeIf { it.isFinite() && it > 0 }
      return PlaybackPlan(
        audioOnly = value.text("media") == "audio",
        playActionId = PlayStartLog.id(value.text("playActionId")),
        adaptiveVod = AdaptiveVodPolicy.from(value),
        live = value.text("channelId") != null || live != null,
        liveMode = live?.text("mode"),
        catchUp = value.map("catchUp") != null,
        lowLatencySeconds = lowLatencySeconds,
        usesDefaultLiveStart = value["usesDefaultLiveStart"] == true,
        joinsLiveEdge = value["joinsLiveEdge"] == true,
        timeshiftClock = live?.timeshiftClock(),
        timeshiftRecoveryAtMs = value.number("timeshiftRecoveryAtMs")?.takeIf { it.isFinite() },
        sessionId = value.text("sessionId") ?: return null,
        revision = value.int("revision") ?: return null,
        sourceGeneration = value.int("sourceGeneration") ?: return null,
        seekGeneration = value.int("seekGeneration") ?: return null,
        positionSeconds = value.number("positionSeconds") ?: 0.0,
        durationSeconds = value.number("durationSeconds"),
        paths = value.objects("paths").mapNotNull(PlanPath::from),
        ladderSize = (value["ladder"] as? List<*>)?.size ?: 0,
        ladder = (value["ladder"] as? List<*>)?.mapIndexedNotNull(PlanAdaptiveRung::from).orEmpty(),
        selectedVersionId = value.text("selectedVersionId"),
        playingVersionId = value.text("playingVersionId"),
        selectedPathId = value.text("selectedPathId") ?: return null,
        audioTracks = value.objects("audioTracks").mapNotNull(PlanTrack::from),
        subtitleTracks = value.objects("subtitleTracks").mapNotNull(PlanTrack::from),
        selectedAudioTrackId = value.text("selectedAudioTrackId"),
        selectedSubtitleTrackId = value.text("selectedSubtitleTrackId"),
        fallbackState = value.map("fallback")?.text("state"),
        chapters = value.objects("chapters").mapNotNull(PlanChapter::from),
      )
    }
  }
}

internal data class PlanAdaptiveRung(
  val variant: Int, val height: Int, val bandwidth: Int, val copy: Boolean, val speed: Double?, val videoCodec: String? = null,
) {
  companion object {
    fun from(variant: Int, raw: Any?): PlanAdaptiveRung? {
      val value = raw as? Map<*, *> ?: return null
      val height = (value["height"] as? Number)?.toInt()?.takeIf { it > 0 } ?: return null
      val bandwidth = (value["bandwidth"] as? Number)?.toInt()?.takeIf { it > 0 } ?: return null
      val copy = value["copy"] as? Boolean ?: return null
      val speed = (value["speed"] as? Number)?.toDouble()?.takeIf { !copy && it.isFinite() && it > 0 }
      return PlanAdaptiveRung(variant, height, bandwidth, copy, speed, videoCodec(value))
    }
  }
}

internal class PlanPath(
  val id: String,
  val sourceId: String?,
  val timelineId: String?,
  val kind: String,
  val transport: String,
  val readiness: String,
  val url: String?,
  val original: Boolean,
  /** The original's verified frame rate (OriginalVideo), for display matching before the first frame. */
  val originalFrameRate: Double?,
  val qualityBitrate: Int? = null,
  val expectsVideo: Boolean = false,
  val timelineOriginSeconds: Double = 0.0,
  val originalVideoCodec: String? = null,
  val qualityVideoCodec: String? = null,
  val qualities: List<PlanQuality> = emptyList(),
  val adaptive: Boolean = false,
  val initialRenditionId: String? = null,
) {
  /** An original file the server serves by byte range: the native engine's input. */
  val isOriginalFile: Boolean
    get() = original && transport == "file"

  companion object {
    fun from(value: Map<String, Any?>): PlanPath? {
      return PlanPath(
        sourceId = value.text("sourceId"),
        timelineId = value.text("timelineId"),
        id = value.text("id") ?: return null,
        kind = value.text("kind") ?: return null,
        transport = value.text("transport") ?: return null,
        readiness = value.text("readiness") ?: return null,
        url = value.text("url"),
        original = value["original"] == true,
        originalFrameRate = value.map("originalVideo")?.number("frameRate"),
        qualityBitrate = value.map("quality")?.number("bitrate")?.takeIf { it in 1.0..Int.MAX_VALUE.toDouble() }?.toInt(),
        originalVideoCodec = value.map("originalVideo")?.text("codec"),
        qualityVideoCodec = value.map("quality")?.let(::videoCodec),
        qualities = (value["qualities"] as? List<*>)?.map { PlanQuality.from(it as? Map<*, *>) }.orEmpty(),
        adaptive = value["adaptive"] == true,
        initialRenditionId = value.text("initialRenditionId"),
        expectsVideo = value.map("originalVideo") != null,
        timelineOriginSeconds = value.number("timelineOriginSeconds")?.takeIf { it.isFinite() && it >= 0 } ?: 0.0,
      )
    }
  }
}

internal data class PlanQuality(val id: String?, val height: Int?, val bandwidth: Int?, val codec: String?, val url: String?) {
  companion object {
    fun from(value: Map<*, *>?) = PlanQuality(
      value?.get("id") as? String,
      (value?.get("height") as? Number)?.toInt(),
      (value?.get("bitrate") as? Number)?.toInt(),
      value?.let(::videoCodec),
      value?.get("url") as? String,
    )
  }
}

private fun videoCodec(value: Map<*, *>): String? =
  (value["videoCodec"] as? String)?.takeIf { it.isNotBlank() } ?: (value["codec"] as? String)

/** HLS prepared after a seek starts its local clock at zero, while the UI uses title time. */
internal class MediaTimeline(origin: Double = 0.0) {
  val origin = origin.takeIf { it.isFinite() && it >= 0 } ?: 0.0
  fun mediaTime(titleSeconds: Double) = (titleSeconds - origin).coerceAtLeast(0.0)
  fun titleTime(mediaSeconds: Double) = origin + mediaSeconds.coerceAtLeast(0.0)

  companion object {
    /** Whether the path plays on a playlist clock its timeline origin rebases: a server's VOD HLS. Live windows
     * have their own clock, and an original file is the title itself. */
    fun applies(plan: PlaybackPlan, path: PlanPath) = !plan.live && !path.isOriginalFile && path.transport == "hls"

    fun of(plan: PlaybackPlan?, path: PlanPath? = plan?.selectedPath) =
      if (plan != null && path != null && applies(plan, path)) MediaTimeline(path.timelineOriginSeconds) else MediaTimeline()
  }
}

/** Match a carried rendition without assuming its position in an HLS group is a source index. */
internal fun carriedTrack(tracks: List<PlanTrack>, formatId: String?, label: String?, language: String?): PlanTrack? {
  tracks.singleOrNull { it.id == formatId }?.let { return it }
  val named = label?.takeIf { it.isNotBlank() } ?: return null
  val renderedLanguage = renditionLanguage(language)
  return tracks.singleOrNull {
    val trackLanguage = renditionLanguage(it.language)
    (it.id == named || it.name.equals(named, ignoreCase = true)) &&
      (renderedLanguage == null || trackLanguage == null || renderedLanguage == trackLanguage)
  }
}

private fun renditionLanguage(value: String?): String? {
  val code = value?.lowercase(java.util.Locale.ROOT)?.substringBefore('-')?.takeIf { it.isNotBlank() && it != "und" } ?: return null
  return runCatching { java.util.Locale.forLanguageTag(code).isO3Language }.getOrNull()?.takeIf { it.isNotBlank() } ?: code
}

internal class PlanTrack(
  val id: String,
  val name: String,
  val language: String?,
  val codec: String?,
  val channels: Int?,
  val streamIndex: Int?,
  val forced: Boolean?,
  val hearingImpaired: Boolean?,
  val url: String?,
  val deliveryKind: String?,
  val deliveryUrl: String?,
  val deliveryFormat: String? = null,
) {
  val isExternal: Boolean
    get() = deliveryKind == "external"

  val externalUrl: String?
    get() = if (isExternal) deliveryUrl ?: url else null

  // The source codec may be bitmap/SRT while the server delivers converted WebVTT.
  val externalFormat: String?
    get() = deliveryFormat ?: codec

  val isWindowedSubtitle: Boolean get() = isExternal && externalFormat == "webvtt-window"

  val isImageWindow: Boolean get() = isExternal && deliveryFormat == "pgs"

  val canRenderExternal: Boolean
    get() = isExternal && externalFormat?.lowercase() !in listOf("vobsub", "dvdsub", "dvd_subtitle", "pgs", "hdmv_pgs_subtitle")

  /** MergingMediaPeriod prefixes each source's Format.id with its child index. External
   * subtitle sources start at 1; source 0 is the original file and must not match by suffix. */
  fun matchesExternalFormat(formatId: String?): Boolean {
    if (!isExternal || formatId == null) return false
    if (sidecarSubtitleTrackId(formatId) == id) return true
    val child = formatId.substringBefore(':').toIntOrNull() ?: return false
    return child > 0 && sidecarSubtitleTrackId(formatId.substringAfter(':')) == id
  }

  /** The model.ts Track a snapshot carries. */
  val snapshot: Map<String, Any?>
    get() {
      val out = mutableMapOf<String, Any?>("id" to id, "label" to name)
      language?.let { out["language"] = it }
      codec?.let { out["codec"] = it }
      channels?.let { out["channels"] = it }
      streamIndex?.let { out["streamIndex"] = it }
      forced?.let { out["forced"] = it }
      hearingImpaired?.let { out["hearingImpaired"] = it }
      deliveryKind?.let { kind ->
        out["delivery"] = buildMap { put("kind", kind); deliveryUrl?.let { put("url", it) }; deliveryFormat?.let { put("format", it) } }
      }
      return out
    }

  companion object {
    fun from(value: Map<String, Any?>): PlanTrack? {
      val delivery = value.map("delivery")
      return PlanTrack(
        id = value.text("id") ?: return null,
        name = value.text("name") ?: return null,
        language = value.text("language"),
        codec = value.text("codec"),
        channels = value.int("channels"),
        streamIndex = value.int("streamIndex"),
        forced = value["forced"] as? Boolean,
        hearingImpaired = value["hearingImpaired"] as? Boolean,
        url = value.text("url"),
        deliveryKind = delivery?.text("kind"),
        deliveryUrl = delivery?.text("url"),
        deliveryFormat = delivery?.text("format"),
      )
    }
  }
}

internal class PlanChapter(val id: String, val name: String, val startSeconds: Double, val endSeconds: Double?) {
  val snapshot: Map<String, Any?>
    get() = buildMap {
      put("id", id)
      put("name", name)
      put("startSeconds", startSeconds)
      endSeconds?.let { put("endSeconds", it) }
    }

  companion object {
    fun from(value: Map<String, Any?>): PlanChapter? {
      return PlanChapter(
        id = value.text("id") ?: return null,
        name = value.text("name") ?: return null,
        startSeconds = value.number("startSeconds") ?: return null,
        endSeconds = value.number("endSeconds"),
      )
    }
  }
}

private fun Map<String, Any?>.timeshiftClock(): TimeshiftClock? {
  if (map("timeshift") == null || text("mode") == "startOver") return null
  val edge = number("liveEdgeSeconds")?.takeIf { it.isFinite() } ?: return null
  val start = number("windowStartSeconds")?.takeIf { it.isFinite() } ?: return null
  val at = text("edgeAt") ?: return null
  // The desugared Instant parser only accepts Z. Parse the offset before converting to an instant.
  val atMs = runCatching { OffsetDateTime.parse(at).toInstant().toEpochMilli() }.getOrNull() ?: return null
  return TimeshiftClock(edge, atMs, start)
}

// Reading JSON-shaped maps.

internal fun Map<String, Any?>.text(key: String): String? = this[key] as? String

internal fun Map<String, Any?>.number(key: String): Double? = (this[key] as? Number)?.toDouble()

internal fun Map<String, Any?>.int(key: String): Int? = (this[key] as? Number)?.toInt()

@Suppress("UNCHECKED_CAST")
internal fun Map<String, Any?>.map(key: String): Map<String, Any?>? = this[key] as? Map<String, Any?>

@Suppress("UNCHECKED_CAST")
internal fun Map<String, Any?>.objects(key: String): List<Map<String, Any?>> =
  (this[key] as? List<*>)?.mapNotNull { it as? Map<String, Any?> } ?: emptyList()
