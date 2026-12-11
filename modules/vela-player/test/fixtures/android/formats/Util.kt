package androidx.media3.common.util

object Util {
  fun isEncodingLinearPcm(encoding: Int): Boolean = error("Audio was not configured in the format probe")
  fun getByteDepth(encoding: Int): Int = error("Audio was not configured in the format probe")
}
