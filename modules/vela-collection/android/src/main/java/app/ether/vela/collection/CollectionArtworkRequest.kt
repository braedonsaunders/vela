package app.ether.vela.collection

import android.graphics.drawable.Drawable
import com.bumptech.glide.Priority
import com.bumptech.glide.RequestBuilder
import com.bumptech.glide.RequestManager
import com.bumptech.glide.load.model.GlideUrl
import com.bumptech.glide.load.model.LazyHeaders
import com.bumptech.glide.load.resource.bitmap.DownsampleStrategy
import org.json.JSONObject

/** Use the same engine key for a prepared poster and the card that displays it. */
internal fun collectionArtworkRequest(manager: RequestManager, uri: String, headers: JSONObject?,
  width: Int, height: Int, fit: String, preview: Boolean = false): RequestBuilder<Drawable> {
  val source = if (headers != null && (uri.startsWith("https://") || uri.startsWith("http://"))) {
    val builder = LazyHeaders.Builder()
    for (name in headers.keys()) builder.addHeader(name, headers.getString(name))
    GlideUrl(uri, builder.build())
  } else uri
  val request = manager.asDrawable().load(source).override(width, height)
    .downsample(if (fit == "cover") DownsampleStrategy.CENTER_OUTSIDE else DownsampleStrategy.FIT_CENTER)
    .dontTransform()
  // Glide already owns network coalescing, decoded caches and bounded executors.
  return if (preview) request.useAnimationPool(true).priority(Priority.HIGH) else request
}
