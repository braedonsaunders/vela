package app.ether.vela.collection

fun main() {
  check(gridPreviewSize(400, 600) == (64 to 96))
  check(gridPreviewSize(400, 200) == (96 to 48))
  check(gridPreviewSize(64, 96) == null)
  check(gridPreviewSize(0, 900) == null)
  check(gridPreviewSize(1, 900) == (1 to 96))

  check(gridPosterAhead(4, 13, 2, 20163, 1).toList() == (14..19).toList())
  check(gridPosterAhead(5, 13, 2, 20163, -1).toList() == (0..3).toList())
  check(gridPosterAhead(12, 17, 3, 20, 1).toList() == listOf(18, 19))
  check(gridPosterAhead(0, 5, 3, 20, -1).isEmpty())
  check(gridPosterAhead(24, 38, 6, 20163, 1, 7) == (42..83))
  check(gridPosterAhead(100, 114, 6, 20163, -1, 70) == (48..95))
  check(gridPosterAhead(24, 38, 6, 45, 1, 7) == (42..44))
  check(gridVisibleEdge(800, 600, 24, forward = false) == 776)
  check(gridVisibleEdge(800, 600, 24, forward = true) == 1376)
  check(collectionReadyStep(20, 1000f, 0) == 0)
  check(collectionReadyStep(20, 1000f, 100) == 5)
  check(collectionReadyStep(20, 1000f, 400) == 20)
  check(collectionReadyStep(20, 1000f, 1) == 1)
  val started = mutableListOf<String>()
  val queue = GridArtworkQueue<String>(2)
  queue.enqueue("old", 1) { started += "old" }
  queue.enqueue("near-a", 2) { started += "near-a" }
  queue.enqueue("near-b", 2) { started += "near-b" }
  queue.enqueue("gone", 3) { started += "gone" }
  queue.finish("gone")
  queue.drain()
  check(started == listOf("near-a", "near-b"))
  queue.enqueue("next", 3) { started += "next" }
  queue.drain()
  check(started.size == 2)
  queue.finish("near-a")
  queue.drain()
  check(started.last() == "next")
  queue.finish("near-b")
  queue.drain()
  check(started.last() == "old")

  val artwork = "http://server:7867/vela/v0/images/poster?asset=one&w=600#card"
  check(gridArtworkURL(artwork, 238) == "http://server:7867/vela/v0/images/poster?asset=one&w=238#card")
  check(gridArtworkURL(artwork, 700) == artwork)
  check(gridArtworkURL("$artwork&w=400", 238) == "http://server:7867/vela/v0/images/poster?asset=one&w=238#card&w=400")
  val mock = "http://server:7865/vela/v0/artwork/poster?kind=poster&width=480"
  check(gridPreviewURL(mock, 64) == "http://server:7865/vela/v0/artwork/poster?kind=poster&width=64")
  check(gridPreviewURL(mock, 900) == mock)
  check(gridPreviewURL(artwork, 64) == "http://server:7867/vela/v0/images/poster?asset=one&w=64#card")
  val other = "http://server:7867/artwork/one?w=600"
  check(gridArtworkURL(other, 238) == other)
  check(gridPreviewURL(other, 64) == other)
  val ambiguous = "http://server:7867/vela/v0/images/poster?w=600&w=400"
  check(gridArtworkURL(ambiguous, 238) == ambiguous)

  check(sharesGridPosterTransfer(other, other))
  check(!sharesGridPosterTransfer(mock, gridPreviewURL(mock, 64)))
  val shown = mutableListOf<String>()
  var transfers = 0
  lateinit var bodyReady: (String?) -> Unit
  val stages = GridPosterStages<String>({ shown += "$it:96" }, { shown += "$it:600" })
  stages.request { ready -> transfers++; bodyReady = ready }
  stages.setSettled(true)
  stages.setSettled(false)
  stages.request { transfers++ }
  bodyReady("body")
  check(transfers == 1 && shown == listOf("body:96"))
  stages.setSettled(true)
  stages.setSettled(false)
  stages.setSettled(true)
  check(transfers == 1 && shown == listOf("body:96", "body:600"))

  val pressed = CardPressIdentity(1, Position("movies", 4), "A")
  check(pressed.heldAction(1, "A") == pressed)
  check(pressed.heldAction(1, "B") == null)
  check(pressed.heldAction(2, "A") == null)
  check(pressed.heldAction(1, null) == null)
  check(pressed.heldAction(null, "A") == null)

  val motion = CollectionHoldMotion(0)
  check(motion.pixels(10, 150f) == 1)
  check(motion.pixels(20, 150f) == 2)
  check(motion.pixels(120, 150f) == 6)
}
