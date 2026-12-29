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
}
