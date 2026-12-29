package app.ether.vela.player

import androidx.media3.common.C
import androidx.media3.exoplayer.hls.playlist.DefaultHlsPlaylistParserFactory
import androidx.media3.exoplayer.hls.playlist.HlsMediaPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsMultivariantPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParserFactory
import androidx.media3.exoplayer.upstream.ParsingLoadable
import java.util.concurrent.ConcurrentHashMap

/** Preserve the longest complete segment observed for each rendition over rolling reloads. */
internal class LivePlaylistCadence : HlsPlaylistParserFactory {
  private val delegate = DefaultHlsPlaylistParserFactory()
  private val longest = ConcurrentHashMap<String, Long>()
  @Volatile var pace: LiveBufferPace? = null
    private set

  override fun createPlaylistParser(): ParsingLoadable.Parser<HlsPlaylist> =
    wrap(delegate.createPlaylistParser())

  override fun createPlaylistParser(
    multivariantPlaylist: HlsMultivariantPlaylist,
    previousMediaPlaylist: HlsMediaPlaylist?,
  ): ParsingLoadable.Parser<HlsPlaylist> =
    wrap(delegate.createPlaylistParser(multivariantPlaylist, previousMediaPlaylist))

  private fun wrap(parser: ParsingLoadable.Parser<HlsPlaylist>) =
    ParsingLoadable.Parser<HlsPlaylist> { uri, input ->
      val playlist = parser.parse(uri, input)
      if (playlist is HlsMediaPlaylist) normalize(playlist) else playlist
    }

  private fun normalize(p: HlsMediaPlaylist): HlsMediaPlaylist {
    // Leave VOD, low-latency parts and explicit positive start positions to Media3.
    if (p.hasEndTag || p.partTargetDurationUs != C.TIME_UNSET || (p.startOffsetUs != C.TIME_UNSET && p.hasPositiveStartOffset) ||
        p.playlistType == HlsMediaPlaylist.PLAYLIST_TYPE_EVENT) return p
    val observed = p.segments.maxOfOrNull { it.durationUs } ?: return p
    val peak = longest.merge(p.baseUri, observed) { before, current -> maxOf(before, current) } ?: observed
    val target = livePlaylistTargetUs(p.targetDurationUs, peak)
    if (pace == null && buildsLiveReserve(p.targetDurationUs, target)) pace = LiveBufferPace()
    if (target >= p.targetDurationUs) return p
    // The initial join starts at least three complete segments behind, or at
    // the beginning of a shorter window.
    val behind = maxOf(3 * target, p.segments.takeLast(3).sumOf { it.durationUs })
    return HlsMediaPlaylist(p.playlistType, p.baseUri, p.tags, -behind, false,
      p.startTimeUs, p.hasDiscontinuitySequence, p.discontinuitySequence, p.mediaSequence,
      p.version, target, p.partTargetDurationUs, p.hasIndependentSegments, p.hasEndTag,
      p.hasProgramDateTime, p.protectionSchemes, p.segments, p.trailingParts, p.serverControl,
      p.renditionReports, p.interstitials, p.lastSeenInitSegment)
  }
}
