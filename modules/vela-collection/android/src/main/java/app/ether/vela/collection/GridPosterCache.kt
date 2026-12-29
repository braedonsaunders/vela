package app.ether.vela.collection

import android.content.Context
import android.graphics.drawable.Drawable
import com.bumptech.glide.Glide
import com.bumptech.glide.Priority
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import java.io.File
import kotlin.math.roundToInt

/** Keep references to decoded cards near the viewport, with no pending work behind the fling. */
internal class GridPosterCache(context: Context) {
  private val requests by lazy { Glide.with(context.applicationContext) }
  private data class Entry(val card: Card, val target: CustomTarget<Drawable>?, var ready: Boolean = false,
    var download: CustomTarget<File>? = null)
  private val entries = LinkedHashMap<Int, Entry>()

  fun ready(index: Int, card: Card) = entries[index]?.let { it.card === card && it.ready } == true

  fun update(ahead: IntRange, visible: IntRange, forward: Boolean, keep: Int, progressive: Boolean, cardAt: (Int) -> Card?,
    artwork: (Int, Card) -> Array<CardDrawing.Layer>?, requestUri: (String, Int) -> String,
    onSlot: () -> Unit) {
    val iterator = entries.iterator()
    while (iterator.hasNext()) {
      val (index, entry) = iterator.next()
      val wanted = index in ahead || index in visible
      if ((!entry.ready && !wanted) || (wanted && cardAt(index) !== entry.card)) {
        iterator.remove()
        clear(entry)
      }
    }
    var slots = (if (progressive) 8 else 4) - entries.values.count { !it.ready }
    for (index in if (forward) ahead else ahead.reversed()) {
      if (slots <= 0) break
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
      val (decodeWidth, decodeHeight) = (if (progressive) gridPreviewSize(width, height) else null) ?: (width to height)
      val target = object : CustomTarget<Drawable>(decodeWidth, decodeHeight) {
        override fun onResourceReady(resource: Drawable, transition: Transition<in Drawable>?) {
          finish()
        }

        override fun onLoadFailed(errorDrawable: Drawable?) {
          finish()
        }

        private fun finish() {
          val entry = entries[index]?.takeIf { it.target === this } ?: return
          entry.ready = true
          onSlot()
        }

        override fun onLoadCleared(placeholder: Drawable?) = Unit
      }
      val entry = Entry(card, target)
      entries[index] = entry
      slots--
      val draw = image.spec
      val uri = if (progressive) gridPreviewURL(draw.uri, decodeWidth) else requestUri(draw.uri, width)
      fun decode(file: File? = null) {
        collectionArtworkRequest(requests, uri, draw.headers, decodeWidth, decodeHeight, draw.fit, preview = progressive, encoded = file)
          .priority(if (progressive) Priority.NORMAL else Priority.LOW).into(target)
      }
      if (progressive && (decodeWidth != width || decodeHeight != height) && sharesGridPosterTransfer(draw.uri, uri)) {
        val download = object : CustomTarget<File>() {
          override fun onResourceReady(resource: File, transition: Transition<in File>?) {
            if (entries[index] === entry) decode(resource)
          }

          override fun onLoadFailed(errorDrawable: Drawable?) {
            if (entries[index] !== entry) return
            entry.ready = true
            onSlot()
          }

          override fun onLoadCleared(placeholder: Drawable?) = Unit
        }
        entry.download = download
        collectionArtworkDownload(requests, uri, draw.headers).priority(Priority.NORMAL).into(download)
      } else decode()
    }
    val retained = entries.iterator()
    while (entries.size > keep && retained.hasNext()) {
      val (index, entry) = retained.next()
      if (index in ahead) continue
      retained.remove()
      clear(entry)
    }
  }

  private fun clear(entry: Entry) {
    entry.target?.let(requests::clear)
    entry.download?.let(requests::clear)
  }

  fun clear() {
    for (entry in entries.values) clear(entry)
    entries.clear()
  }
}
