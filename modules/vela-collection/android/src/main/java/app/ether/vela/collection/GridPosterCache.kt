package app.ether.vela.collection

import android.content.Context
import android.graphics.drawable.Drawable
import com.bumptech.glide.Glide
import com.bumptech.glide.Priority
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import kotlin.math.roundToInt

/** Keep references to decoded cards near the viewport, with no pending work behind the fling. */
internal class GridPosterCache(context: Context) {
  private val requests by lazy { Glide.with(context.applicationContext) }
  private data class Entry(val card: Card, val target: CustomTarget<Drawable>?, var ready: Boolean = false)
  private val entries = LinkedHashMap<Int, Entry>()

  fun ready(index: Int, card: Card) = entries[index]?.let { it.card === card && it.ready } == true

  fun update(ahead: IntRange, forward: Boolean, keep: Int, cardAt: (Int) -> Card?,
    artwork: (Int, Card) -> Array<CardDrawing.Layer>?, requestUri: (String, Int) -> String) {
    val iterator = entries.iterator()
    while (iterator.hasNext()) {
      val (index, entry) = iterator.next()
      if ((!entry.ready && index !in ahead) || (index in ahead && cardAt(index) !== entry.card)) {
        iterator.remove()
        entry.target?.let(requests::clear)
      }
    }
    for (index in if (forward) ahead else ahead.reversed()) {
      if (entries.containsKey(index)) continue
      val card = cardAt(index) ?: continue
      val images = artwork(index, card) ?: continue
      val image = images.firstOrNull { it.spec.uri.isNotEmpty() }
      if (image == null) {
        entries[index] = Entry(card, null, ready = true)
        continue
      }
      val width = image.imageBounds.width().roundToInt()
      val height = image.imageBounds.height().roundToInt()
      if (width <= 0 || height <= 0) continue
      val target = object : CustomTarget<Drawable>(width, height) {
        override fun onResourceReady(resource: Drawable, transition: Transition<in Drawable>?) {
          entries[index]?.takeIf { it.target === this }?.ready = true
        }

        override fun onLoadFailed(errorDrawable: Drawable?) {
          entries[index]?.takeIf { it.target === this }?.ready = true
        }

        override fun onLoadCleared(placeholder: Drawable?) = Unit
      }
      entries[index] = Entry(card, target)
      val draw = image.spec
      collectionArtworkRequest(requests, requestUri(draw.uri, width), draw.headers, width, height, draw.fit)
        .priority(Priority.LOW).into(target)
    }
    val retained = entries.iterator()
    while (entries.size > keep && retained.hasNext()) {
      val (index, entry) = retained.next()
      if (index in ahead) continue
      retained.remove()
      entry.target?.let(requests::clear)
    }
  }

  fun clear() {
    for (entry in entries.values) entry.target?.let(requests::clear)
    entries.clear()
  }
}
