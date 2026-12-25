package app.ether.vela.player

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.util.Consumer
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser

/**
 * Rebase static sidecars before Media3 indexes their cue samples, including subsequent seeks. A
 * sidecar that cannot be parsed has no lines, and [unreadable] hears of its track: Media3 treats a
 * parser's failure as a failed load and stops the film for it. An empty file is one (WebVTT must
 * start with its name).
 */
internal class SidecarSubtitleParsers(
  private val delegate: SubtitleParser.Factory = DefaultSubtitleParserFactory(),
  private val unreadable: (trackId: String) -> Unit = {},
) : SubtitleParser.Factory by delegate {
  override fun create(format: Format): SubtitleParser {
    val parser = delegate.create(format)
    val id = format.id?.takeIf(::isSidecarSubtitle) ?: return parser
    val originUs = sidecarSubtitleOriginUs(id)
    return object : SubtitleParser by parser {
      override fun parse(
        data: ByteArray, offset: Int, length: Int, options: SubtitleParser.OutputOptions,
        output: Consumer<CuesWithTiming>,
      ) {
        try {
          if (originUs > 0) rebased(parser, data, offset, length, options, output, originUs)
          else parser.parse(data, offset, length, options, output)
        } catch (_: RuntimeException) {
          unreadable(sidecarSubtitleTrackId(id))
        }
      }
    }
  }

  private fun rebased(
    parser: SubtitleParser, data: ByteArray, offset: Int, length: Int, options: SubtitleParser.OutputOptions,
    output: Consumer<CuesWithTiming>, originUs: Long,
  ) {
    val titleOptions = when {
      options.startTimeUs == C.TIME_UNSET -> options
      options.outputAllCues -> SubtitleParser.OutputOptions.cuesAfterThenRemainingCuesBefore(options.startTimeUs + originUs)
      else -> SubtitleParser.OutputOptions.onlyCuesAfter(options.startTimeUs + originUs)
    }
    parser.parse(data, offset, length, titleOptions) { cue ->
      if (cue.startTimeUs == C.TIME_UNSET) output.accept(cue)
      else if (cue.durationUs == C.TIME_UNSET) {
        output.accept(CuesWithTiming(cue.cues, (cue.startTimeUs - originUs).coerceAtLeast(0), C.TIME_UNSET))
      } else {
        rebaseSubtitleCue(cue.startTimeUs, cue.durationUs, originUs)?.let { (start, duration) ->
          output.accept(CuesWithTiming(cue.cues, start, duration))
        }
      }
    }
  }
}
