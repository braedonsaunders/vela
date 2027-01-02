package app.ether.vela.collection

import android.graphics.drawable.Drawable
import com.bumptech.glide.Priority
import com.bumptech.glide.RequestBuilder
import com.bumptech.glide.RequestManager
import com.bumptech.glide.load.model.GlideUrl
import com.bumptech.glide.load.model.LazyHeaders
import com.bumptech.glide.load.resource.bitmap.DownsampleStrategy
import org.json.JSONObject
import java.io.File

/** Use the same engine key for a prepared poster and the card that displays it. */
internal fun collectionArtworkRequest(manager: RequestManager, uri: String, headers: JSONObject?,
  width: Int, height: Int, fit: String, preview: Boolean = false, encoded: File? = null): RequestBuilder<Drawable> {
  val request = manager.asDrawable().load(encoded ?: artworkModel(uri, headers)).override(width, height)
    .downsample(if (fit == "cover") DownsampleStrategy.CENTER_OUTSIDE else DownsampleStrategy.FIT_CENTER)
    .dontTransform()
  // Glide already owns network coalescing, decoded caches and bounded executors. A preview keeps clear of the
  // full pictures' threads, on a pool that may read the network: the animation pool may not, and a preview that
  // did not arrive in one piece failed there and left its connection open.
  return if (preview) request.useUnlimitedSourceGeneratorsPool(true).priority(Priority.HIGH) else request
}

// Both the warmer and the mounted card use the same DATA-only Glide job.
// The returned file is then the common input to each distinct decode size.
internal fun collectionArtworkDownload(manager: RequestManager, uri: String, headers: JSONObject?): RequestBuilder<File> =
  manager.downloadOnly().load(artworkModel(uri, headers))

private fun artworkModel(uri: String, headers: JSONObject?): Any =
  if (headers != null && (uri.startsWith("https://") || uri.startsWith("http://"))) {
    val builder = LazyHeaders.Builder()
    for (name in headers.keys()) builder.addHeader(name, headers.getString(name))
    GlideUrl(uri, builder.build())
  } else uri
