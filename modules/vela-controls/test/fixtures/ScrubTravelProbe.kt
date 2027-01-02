package app.ether.vela.controls

import kotlin.math.abs

fun main() {
  val first = scrubTravel(60.0, 0.0, 180.0, 10.0, 500, 16)
  check(first > 60 && first < 61)
  check(scrubTravel(first, 0.0, 180.0, 10.0, 500, 16) > first)
  check(scrubTravel(179.9, 0.0, 180.0, 30.0, 3_000, 16) == 180.0)
  check(scrubTravel(200.1, 200.0, 380.0, -10.0, 500, 16) == 200.0)
  val forward = scrubTravel(60.0, 0.0, 180.0, 30.0, 3_000, 100)
  check(abs(forward - 61.296) < 0.0001)
  check(scrubTravel(0.0, 0.0, 0.0, 10.0, 500, 16) == 0.0)
  check(scrubTravel(60.0, 0.0, 180.0, 0.0, 500, 16) == 60.0)

  // A channel: a run to the oldest moment never takes the picture there by itself.
  val lost = ScrubChoice()
  lost.step()
  check(lost.release() == ScrubChoice.End.COMMIT && lost.reason == "timeline")
  lost.run(50.0, 0.0, true)
  check(lost.release() == ScrubChoice.End.COMMIT && lost.reason == "timeline-hold")
  check(lost.leave(holding = true) == ScrubChoice.End.CANCEL && lost.leave(holding = false) == ScrubChoice.End.COMMIT)
  lost.run(0.0, 0.0, true)
  check(lost.fleeting && lost.release() == ScrubChoice.End.WAIT && lost.leave(holding = false) == ScrubChoice.End.CANCEL)
  check(lost.select() == ScrubChoice.End.COMMIT && lost.reason == "timeline-select")
  lost.clear()
  lost.run(0.0, 0.0, false)
  check(lost.release() == ScrubChoice.End.COMMIT)
  // Select twice on a thumb that was not moved leaves the picture where it is.
  val grabbed = ScrubChoice()
  grabbed.grab()
  check(grabbed.select() == ScrubChoice.End.CANCEL)
  grabbed.step()
  check(grabbed.select() == ScrubChoice.End.COMMIT && !grabbed.fleeting)
  grabbed.run(0.0, 0.0, true)
  check(!grabbed.fleeting)
}
