package app.ether.vela.collection

fun main() {
  val poster = CardShadow(312f, 467f, 10f, 24f, -12f, 0f, 10f, 0x71000000)
  check(hashMapOf(poster to "poster")[poster.copy()] == "poster")
  for (different in listOf(
    poster.copy(width = 300f), poster.copy(height = 480f), poster.copy(radius = 8f),
    poster.copy(blur = 20f), poster.copy(spread = 0f), poster.copy(dx = 2f),
    poster.copy(dy = -10f), poster.copy(color = 0x7f000000),
  )) check(different != poster)

  check(poster.raster() == CardShadow.Raster(-38, -28, 388, 543))
  check(poster.copy(dx = -0.5f, dy = -10.5f).raster() == CardShadow.Raster(-39, -49, 389, 544))
  check(poster.copy(width = 8_000f, height = 8_000f).raster() == null)
  check(poster.copy(spread = -300f).raster() == null)
}
