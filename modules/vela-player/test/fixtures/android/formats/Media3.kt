package androidx.media3.common

// Values and fields read by the format report. No decoder is required for the JVM probe.
object C {
  const val LANGUAGE_UNDETERMINED = "und"
  const val ENCODING_PCM_8BIT = 3
  const val ENCODING_PCM_16BIT = 2
  const val ENCODING_PCM_16BIT_BIG_ENDIAN = 0x10000000
  const val ENCODING_PCM_24BIT = 21
  const val ENCODING_PCM_24BIT_BIG_ENDIAN = 0x50000000
  const val ENCODING_PCM_32BIT = 22
  const val ENCODING_PCM_32BIT_BIG_ENDIAN = 0x60000000
  const val ENCODING_PCM_FLOAT = 4
  const val COLOR_TRANSFER_LINEAR = 1
  const val COLOR_TRANSFER_SRGB = 2
  const val COLOR_TRANSFER_SDR = 3
  const val COLOR_TRANSFER_GAMMA_2_2 = 10
  const val COLOR_TRANSFER_ST2084 = 6
  const val COLOR_TRANSFER_HLG = 7
}

object MimeTypes {
  const val VIDEO_DOLBY_VISION = "video/dolby-vision"
  const val AUDIO_RAW = "audio/raw"
}

data class ColorInfo(val colorTransfer: Int, val lumaBitdepth: Int = Format.NO_VALUE)

data class Format(
  val sampleMimeType: String? = null,
  val colorInfo: ColorInfo? = null,
  val codecs: String? = null,
  val id: String? = null,
  val width: Int = NO_VALUE,
  val height: Int = NO_VALUE,
  val frameRate: Float = -1f,
  val channelCount: Int = NO_VALUE,
  val sampleRate: Int = NO_VALUE,
  val pcmEncoding: Int = NO_VALUE,
  val language: String? = null,
) {
  companion object { const val NO_VALUE = -1 }
}
