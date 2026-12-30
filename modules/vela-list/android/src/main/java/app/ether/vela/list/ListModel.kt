package app.ether.vela.list

internal data class Row(
  val id: String, val title: String, val kind: String,
  val detail: String, val extra: String, val leading: String, val trailing: String,
  val image: String, val checked: Boolean, val marked: Boolean, val disabled: Boolean,
  val icon: RowIcon?, val progress: Float, val label: String, val testId: String, val warning: Boolean, val pending: Boolean, val accessory: String, val album: String, val favoriteAction: String,
  val status: RowStatus? = null,
) {
  val canSelect get() = kind != "heading" && !disabled
}

internal data class Rows(
  val generation: Long, val values: List<Row>, val indices: Map<String, Int>, val selectable: IntArray,
) {
  fun next(from: Int, step: Int): Int {
    val match = selectable.binarySearch(from)
    val insertion = if (match < 0) -match - 1 else match
    val target = if (step > 0) insertion + if (match >= 0) 1 else 0 else insertion - 1
    return selectable.getOrElse(target) { -1 }
  }
}

internal data class RowPatch(val base: Long, val generation: Long, val updates: Map<Int, Row>)

internal data class RowStatus(
  val text: String, val sign: String, val fill: Int, val ink: Int,
  val pillSize: Float, val weight: Int, val paddingX: Float, val paddingY: Float, val radius: Float,
  val minSize: Float, val tileFraction: Float, val inset: Float,
)

internal data class RowIcon(val paths: List<String>, val stroke: Boolean)
