package app.ether.vela.player

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.extractor.text.SubtitleParser

fun main() {
  val failed = mutableListOf<String>()
  val parsers = SidecarSubtitleParsers(unreadable = { failed += it })
  fun parse(id: String?, text: String): List<Long> {
    val starts = mutableListOf<Long>()
    val bytes = text.toByteArray()
    parsers.create(Format(id)).parse(bytes, 0, bytes.size, SubtitleParser.OutputOptions(C.TIME_UNSET, true)) { starts += it.startTimeUs }
    return starts
  }
  val plain = sidecarSubtitleFormatId("en", 0)
  val offset = sidecarSubtitleFormatId("de", 60_000_000)
  check(sidecarSubtitleTrackId(plain) == "en" && sidecarSubtitleOriginUs(plain) == 0L)
  check(parse(plain, "WEBVTT\n\nHello") == listOf(65_000_000L) && failed.isEmpty())
  check(parse(offset, "WEBVTT\n\nHello") == listOf(5_000_000L) && failed.isEmpty())
  // A refused file is handed on empty; it must not stop the film, wherever the title starts.
  check(parse(plain, "").isEmpty() && failed == listOf("en"))
  check(parse(offset, "").isEmpty() && failed == listOf("en", "de"))
  check(parse(plain, "<html>not found</html>").isEmpty() && failed.size == 3)
  check(parse(plain, "WEBVTT\n\nHello\n\nSTYLE") == listOf(65_000_000L) && failed.size == 4) { "Lines before the damage stay" }
  // Subtitles inside the film keep Media3's own handling.
  check(runCatching { parse("embedded", "") }.exceptionOrNull() is IllegalArgumentException && failed.size == 4)
}
