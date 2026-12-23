package app.ether.vela.player

import androidx.media3.common.MimeTypes

// Some platform FLAC decoders allocate fixed input buffers smaller than valid FLAC frames.
// FFmpeg grows its input buffers, so let its renderer handle FLAC when it is available.
internal fun usesFfmpegFlac(mimeType: String, secure: Boolean, supportsFormat: (String) -> Boolean): Boolean =
  mimeType == MimeTypes.AUDIO_FLAC && !secure && supportsFormat(mimeType)

// A live channel can change its AAC profile at an ad splice (LC to Main). Platform decoders take the
// first profile and fail on the next, and Media3 keeps the renderer it chose for a track, so the
// choice has to hold from the start. FFmpeg decodes every AAC profile.
internal fun usesFfmpegLiveAac(live: Boolean, mimeType: String, secure: Boolean, supportsFormat: (String) -> Boolean): Boolean =
  live && mimeType == MimeTypes.AUDIO_AAC && !secure && supportsFormat(mimeType)

/** The application thread records failures; Media3's playback thread reads the selector. */
internal class AudioDecoderFallback(private val supportsFormat: (String) -> Boolean) {
  @Volatile private var excluded = emptySet<String>()
  private var itemKey: String? = null

  fun selectItem(key: String?) {
    if (key == itemKey) return
    itemKey = key
    excluded = emptySet()
  }

  fun excludes(mimeType: String, secure: Boolean): Boolean = !secure && mimeType in excluded

  fun retry(mimeType: String): Boolean {
    if (mimeType in excluded || !supportsFormat(mimeType)) return false
    excluded = excluded + mimeType
    return true
  }
}
