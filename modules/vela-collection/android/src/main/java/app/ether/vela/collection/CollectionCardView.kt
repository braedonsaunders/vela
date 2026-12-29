package app.ether.vela.collection

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.view.KeyEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import com.bumptech.glide.Glide
import com.bumptech.glide.Priority
import com.bumptech.glide.load.resource.gif.GifDrawable
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import java.io.File
import kotlin.math.roundToInt

internal class CollectionCardView(private val collection: VelaCollectionView) : View(collection.context) {
  var position: Position? = null
    private set
  var card: Card? = null
    private set
  private var rest: CardDrawing.Scene? = null
  private var focus: CardDrawing.Scene? = null
  private var lift: CardDrawing.Lift? = null
  private val targets = mutableListOf<CustomTarget<*>>()
  private val images = mutableMapOf<ImageKey, MutableList<CardDrawing.Layer>>()
  private val undrawnArt = linkedMapOf<ImageKey, Pair<String, Boolean>>()
  private val sharedPosters = mutableListOf<GridPosterStages<File>>()
  private val upgrades = mutableListOf<() -> Unit>()
  private val pendingImages = mutableSetOf<ImageKey>()
  val pictureReady get() = rest != null && pendingImages.isEmpty()
  private val placeholder = Paint(Paint.ANTI_ALIAS_FLAG)
  private val shape = RectF()
  private var radius = 0f

  private data class ImageKey(val uri: String, val headers: String?, val width: Int, val height: Int, val fit: String)

  init {
    setTag(com.facebook.react.R.id.view_tag_native_id, "vela-native-collection-card")
    isFocusable = true
    isClickable = true
    isLongClickable = true
    defaultFocusHighlightEnabledCompat()
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    setOnClickListener { collection.press(this, false) }
    setOnLongClickListener { collection.press(this, true) }
  }

  private fun defaultFocusHighlightEnabledCompat() {
    if (android.os.Build.VERSION.SDK_INT >= 26) defaultFocusHighlightEnabled = false
  }

  fun bind(next: Position, item: Card?) {
    if (position == next && card === item) return
    position = next
    card = item
    contentDescription = item?.label
    importantForAccessibility = if (item == null) IMPORTANT_FOR_ACCESSIBILITY_NO else IMPORTANT_FOR_ACCESSIBILITY_YES
    setTag(com.facebook.react.R.id.react_test_id, item?.testId)
    rebuild()
    if (isFocused) collection.focused(this)
  }

  fun clear() {
    position = null
    card = null
    cancelImages()
    rest = null
    focus = null
    lift = null
    updatePose(false)
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = "android.widget.Button"
  }

  private fun rebuild() {
    cancelImages()
    shape.set(0f, 0f, width.toFloat(), height.toFloat())
    radius = collection.pixels(collection.placeholder.float("borderRadius")).toFloat()
    placeholder.color = collection.drawing.colour(collection.placeholder.optString("backgroundColor"))
    val item = card
    rest = if (item != null && width > 0 && height > 0)
      collection.drawing.scene(item.rest, shape.width(), shape.height(), collection.rtl) else null
    focus = if (width > 0 && height > 0) item?.focused?.let {
      collection.drawing.scene(it, shape.width(), shape.height(), collection.rtl)
    } else null
    lift = collection.drawing.lift(rest, focus)
    updatePose(isFocused)
    if (isAttachedToWindow) loadImages()
    invalidate()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) = rebuild()

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    loadImages()
  }

  override fun onDetachedFromWindow() {
    cancelImages()
    super.onDetachedFromWindow()
  }

  private fun cancelImages() {
    pendingImages.clear()
    undrawnArt.clear()
    upgrades.clear()
    sharedPosters.clear()
    if (targets.isEmpty()) return
    val requests = Glide.with(context.applicationContext)
    for (target in targets) {
      collection.finishGridArtwork(target)
      requests.clear(target)
    }
    targets.clear()
    images.clear()
  }

  private fun loadImages() {
    if (targets.isNotEmpty()) return
    fun collect(scene: CardDrawing.Scene?) {
      if (scene == null) return
      for (layer in scene.images) {
        val draw = layer.spec
        val width = layer.imageBounds.width().roundToInt()
        val height = layer.imageBounds.height().roundToInt()
        if (draw.uri.isNotEmpty() && width > 0 && height > 0) {
          val key = ImageKey(draw.uri, draw.headers?.toString(), width, height, draw.fit)
          images.getOrPut(key) { mutableListOf() }.add(layer)
        }
        collect(layer.fallback)
      }
    }
    collect(rest)
    collect(focus)
    if (images.isEmpty()) return
    pendingImages.addAll(images.keys)
    val requests = Glide.with(context.applicationContext)
    val gridRow = collection.gridArtworkRow(position)
    for ((key, layers) in images) {
      val headers = layers.first().spec.headers
      val uri = if (gridRow != null) gridArtworkURL(key.uri, key.width) else key.uri
      val fullLayers = mutableSetOf<CardDrawing.Layer>()
      fun startArtwork(width: Int, height: Int, preview: Boolean, encoded: File? = null) {
        val source = if (preview) gridPreviewURL(uri, width) else uri
        val target = object : CustomTarget<Drawable>(width, height) {
          private var appliedBitmap: Bitmap? = null
          override fun onResourceReady(resource: Drawable, transition: Transition<in Drawable>?) {
            if (!preview) pendingImages.remove(key)
            if (gridRow != null) collection.finishGridArtwork(this)
            val bitmap = when (resource) {
              is BitmapDrawable -> resource.bitmap
              is GifDrawable -> resource.firstFrame
              else -> return
            }
            if (collection.progressiveGrid) collection.posterPhase("decoded", source, preview)
            appliedBitmap = bitmap
            var applied = false
            for (layer in layers) {
              if (preview && layer in fullLayers) continue
              if (!preview) fullLayers.add(layer)
              layer.bitmap = bitmap
              applied = true
              layer.loaded = true
              val source = layer.imageSource
              source.set(0, 0, bitmap.width, bitmap.height)
              val bounds = layer.imageBounds
              // A thumbnail and the final image can both update the same layer.
              bounds.set(layer.bounds)
              val inset = collection.pixels(layer.spec.inset).toFloat()
              bounds.inset(minOf(inset, bounds.width() / 2), minOf(inset, bounds.height() / 2))
              val sx = bounds.width() / bitmap.width
              val sy = bounds.height() / bitmap.height
              if (key.fit == "cover") {
                val scale = maxOf(sx, sy)
                val cropX = ((bitmap.width - bounds.width() / scale) / 2).roundToInt()
                val cropY = ((bitmap.height - bounds.height() / scale) / 2).roundToInt()
                source.inset(cropX.coerceIn(0, (bitmap.width - 1) / 2), cropY.coerceIn(0, (bitmap.height - 1) / 2))
              } else if (key.fit == "contain" || key.fit == "scale-down" || key.fit == "none") {
                val scale = when (key.fit) {
                  "contain" -> minOf(sx, sy)
                  "scale-down" -> minOf(1f, sx, sy)
                  else -> 1f
                }
                bounds.inset((bounds.width() - bitmap.width * scale) / 2, (bounds.height() - bitmap.height * scale) / 2)
              }
            }
            if (applied && collection.progressiveGrid && collection.diagnostics) undrawnArt[key] = source to preview
            invalidate()
          }
          override fun onLoadFailed(errorDrawable: Drawable?) {
            if (!preview) pendingImages.remove(key)
            if (gridRow != null) collection.finishGridArtwork(this)
          }
          override fun onLoadCleared(placeholder: Drawable?) {
            for (layer in layers) {
              if (appliedBitmap == null || layer.bitmap !== appliedBitmap) continue
              fullLayers.remove(layer)
              layer.bitmap = null
              layer.loaded = false
              layer.imageBounds.set(layer.bounds)
              val inset = collection.pixels(layer.spec.inset).toFloat()
              layer.imageBounds.inset(minOf(inset, layer.bounds.width() / 2), minOf(inset, layer.bounds.height() / 2))
            }
            invalidate()
          }
        }
        targets.add(target)
        val start: () -> Unit = {
          if (collection.progressiveGrid) collection.posterPhase("request", source, preview)
          collectionArtworkRequest(requests, source, headers, width, height, key.fit, preview, encoded).into(target)
        }
        if (gridRow == null) start() else collection.startGridArtwork(target, gridRow, start)
      }
      val preview = if (collection.progressiveGrid) gridPreviewSize(key.width, key.height) else null
      if (preview != null) {
        val previewUri = gridPreviewURL(uri, preview.first)
        if (sharesGridPosterTransfer(uri, previewUri)) {
          val stages = GridPosterStages<File>(
            { file -> startArtwork(preview.first, preview.second, true, file) },
            { file -> startArtwork(key.width, key.height, false, file) },
          )
          sharedPosters.add(stages)
          stages.request { ready ->
            val target = object : CustomTarget<File>() {
              override fun onResourceReady(resource: File, transition: Transition<in File>?) = ready(resource)
              override fun onLoadFailed(errorDrawable: Drawable?) = ready(null)
              override fun onLoadCleared(placeholder: Drawable?) = Unit
            }
            targets.add(target)
            collectionArtworkDownload(requests, uri, headers).priority(Priority.HIGH).into(target)
          }
        } else {
          startArtwork(preview.first, preview.second, true)
          upgrades.add { startArtwork(key.width, key.height, false) }
        }
      } else startArtwork(key.width, key.height, false)
    }
    upgradeArtwork()
  }

  fun upgradeArtwork() {
    val settled = collection.canUpgradeGrid
    sharedPosters.forEach { it.setSettled(settled) }
    if (!settled || upgrades.isEmpty()) return
    val ready = upgrades.toList()
    upgrades.clear()
    ready.forEach { it() }
  }

  override fun onFocusChanged(gain: Boolean, direction: Int, previous: Rect?) {
    super.onFocusChanged(gain, direction, previous)
    updatePose(gain)
    if (gain) collection.focused(this)
    invalidate()
  }

  private fun updatePose(focused: Boolean) {
    val pose = lift.takeIf { focused }
    scaleX = pose?.scaleX ?: 1f
    scaleY = pose?.scaleY ?: 1f
    translationX = pose?.x ?: 0f
    translationY = pose?.y ?: 0f
    translationZ = if (focused) collection.pixels(8f).toFloat() else 0f
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean =
    collection.cardKey(this, event) || super.onKeyDown(keyCode, event)

  override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
    collection.cardKey(this, event) || super.onKeyUp(keyCode, event)

  override fun onDraw(canvas: Canvas) {
    val scene = if (isFocused) focus ?: rest else rest
    if (scene == null) canvas.drawRoundRect(shape, radius, radius, placeholder)
    else collection.drawing.paint(canvas, scene, if (collection.progressiveGrid) placeholder.color else null)
    for ((source, preview) in undrawnArt.values) collection.posterPhase("shown", source, preview)
    undrawnArt.clear()
    if (isFocused) collection.drawn()
  }
}
