// The parts of Media3's subtitle parsing that SidecarSubtitleParsers wraps.
package androidx.media3.extractor.text

import androidx.media3.common.Format
import androidx.media3.common.util.Consumer

class CuesWithTiming(val cues: List<String>, val startTimeUs: Long, val durationUs: Long)

interface SubtitleParser {
  class OutputOptions(val startTimeUs: Long, val outputAllCues: Boolean) {
    companion object {
      fun onlyCuesAfter(startTimeUs: Long) = OutputOptions(startTimeUs, false)
      fun cuesAfterThenRemainingCuesBefore(startTimeUs: Long) = OutputOptions(startTimeUs, true)
    }
  }
  fun interface Factory { fun create(format: Format): SubtitleParser }
  fun parse(data: ByteArray, offset: Int, length: Int, options: OutputOptions, output: Consumer<CuesWithTiming>)
}

/** WebVTT as Media3 1.11.1 reads it: a file that does not start with its name throws, an empty one too. */
class DefaultSubtitleParserFactory : SubtitleParser.Factory {
  override fun create(format: Format) = object : SubtitleParser {
    override fun parse(data: ByteArray, offset: Int, length: Int, options: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
      val text = String(data, offset, length)
      require(text.startsWith("WEBVTT")) { "Expected WEBVTT" }
      if ("Hello" in text) output.accept(CuesWithTiming(listOf("Hello"), 65_000_000, 2_000_000))
      require("STYLE" !in text) { "A style block was found after the first cue." }
    }
  }
}
