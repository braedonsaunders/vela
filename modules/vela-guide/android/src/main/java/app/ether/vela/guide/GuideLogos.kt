package app.ether.vela.guide

import android.content.Context
import android.graphics.Bitmap
import android.graphics.drawable.Drawable
import com.bumptech.glide.Glide
import com.bumptech.glide.RequestManager
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import kotlin.math.roundToInt

/** Targets live only while their channel is visible. Glide owns the decoded bitmap cache. */
internal class GuideLogos(private val context: Context, private val redraw: () -> Unit) {
  private val targets = HashMap<String, Logo>()
  private var manager: RequestManager? = null

  fun bitmap(channel: GuideChannel): Bitmap? =
    targets[channel.id]?.takeIf { it.url == channel.logo }?.bitmap

  fun recycle(channels: List<GuideChannel>, index: Map<String, Int>, first: Int, last: Int) {
    val requests = manager ?: return
    val iterator = targets.entries.iterator()
    while (iterator.hasNext()) {
      val entry = iterator.next()
      val position = index[entry.key]
      if (position == null || position < first || position >= last || channels[position].logo != entry.value.url) {
        requests.clear(entry.value)
        iterator.remove()
      }
    }
  }

  fun load(channels: List<GuideChannel>, first: Int, last: Int, density: Float, small: Boolean, nowList: Boolean = false) {
    val width = ((if (nowList) 64 else if (small) 52 else 46) * density).roundToInt().coerceIn(1, 256)
    val height = ((if (nowList) 36 else if (small) 28 else 24) * density).roundToInt().coerceIn(1, 256)
    for (index in first until minOf(last, first + 24)) {
      val channel = channels[index]
      if (channel.logo.isEmpty() || targets.containsKey(channel.id)) continue
      val requests = manager ?: Glide.with(context.applicationContext).also { manager = it }
      val target = Logo(channel.logo, width, height)
      targets[channel.id] = target
      requests.asBitmap().load(channel.logo).fitCenter().into(target)
    }
  }

  fun clear() {
    val requests = manager ?: return
    for (target in targets.values) requests.clear(target)
    targets.clear()
  }

  private inner class Logo(val url: String, width: Int, height: Int) : CustomTarget<Bitmap>(width, height) {
    var bitmap: Bitmap? = null
      private set

    override fun onResourceReady(resource: Bitmap, transition: Transition<in Bitmap>?) {
      bitmap = resource
      redraw()
    }

    override fun onLoadCleared(placeholder: Drawable?) {
      bitmap = null
    }
  }
}
