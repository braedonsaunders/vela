// VelaPlayerView on Android and Android TV: Media3 drawing into a SurfaceView or preview TextureView, driven by the
// contract's props: a plan through PlayerController, or a trailer preview through PreviewPlayback.
// Chrome is drawn by JavaScript above it.
package app.ether.vela.player

import android.content.Context
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

internal class VelaPlayerView(context: Context, appContext: AppContext) : ExpoView(context, appContext), PlayerHost {
  private val onSnapshot by EventDispatcher<Map<String, Any?>>()
  private val onError by EventDispatcher<Map<String, Any?>>()
  private val onObservation by EventDispatcher<Map<String, Any?>>()
  private val onCommand by EventDispatcher<Map<String, Any?>>()
  private val onSessionCommand by EventDispatcher<Map<String, Any?>>()
  private val onSessionRefresh by EventDispatcher<Map<String, Any?>>()
  private val onPictureInPicture by EventDispatcher<Map<String, Any?>>()

  /** The video and its subtitle layers stay together through activity resizes. */
  private val content = object : FrameLayout(context) {
    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
      super.onLayout(changed, left, top, right, bottom)
      placeVideo(right - left, bottom - top)
    }
  }
  private val video = SurfaceView(context)
  private val subtitleLayer = androidx.media3.ui.SubtitleView(context)
  private val bitmapLayer = BitmapCaptions(context)
  private var captionInsets = Rect()
  private var captionTextHeight = 0
  private var authoredCaptionWidth = 0
  private var authoredCaptionHeight = 0
  private val captionPicture = Rect()
  private var captionTextMinimum = 0
  private var captionSizeFactor = SubtitleLook().sizeFactor
  private var captionTextFraction = SubtitleLook().textFraction
  private val assLayer = AssOverlay(context)
  private val previewVideo = TextureView(context)
  private val previewPaint = Paint()
  private val previewTransform = Matrix()
  private var previewRatio = 16f / 9f
  private var previewAlpha = -1
  private var videoSurface: Surface? = null
  private var previewMode = false
  private var videoRatio = 0f
  private var videoWidth = 0
  private var videoHeight = 0
  /** A null playing state means this view has no picture to offer to PiP. */
  private var pipPlaying: Boolean? = null
  private var pipShape = 0 to 0
  private var pipActive = false
  private var pipHint: Rect? = null
  private var pipTree: ViewTreeObserver? = null
  private val pipLayout = ViewTreeObserver.OnGlobalLayoutListener { refreshPictureInPicture(force = false) }
  private var pendingAmbient = false
  private var pendingTile: Int? = null
  var pendingRecoveryRefusal: Map<String, Any?>? = null
  private var pendingCommand: Map<String, Any?>? = null
  private var pendingPreview: Map<String, Any?>? = null
  private var previewDirty = false
  private var pendingPlan: Map<String, Any?>? = null
  private var planDirty = false
  private var pendingPreroll = false
  private var previewHasPts = false
  private var previewHasFrame = false
  private val report = PlayerReport(
    emitSnapshot = { onSnapshot(it) },
    emitObservation = { onObservation(it) },
    emitError = { onError(it) },
    emitSessionCommand = { onSessionCommand(it) },
    emitSessionRefresh = { onSessionRefresh(it) },
  )
  private val controller = PlayerController(context, this, report)
  private val preview = PreviewPlayback(context, this, report) { visible, ratio ->
    if (previewRatio != ratio) {
      previewRatio = ratio
      content.requestLayout()
    }
    previewHasPts = visible
    if (!visible) {
      previewHasFrame = false
    }
    updatePreviewVisibility()
  }

  override val shouldUseAndroidLayout = true

  init {
    // This view draws the picture. React owns the guide and watch controls above it.
    isFocusable = false
    descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
    setBackgroundColor(Color.BLACK)
    video.holder.addCallback(object : SurfaceHolder.Callback {
      override fun surfaceCreated(holder: SurfaceHolder) {
        controller.surfaceCreated(holder.surface)
      }

      override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        controller.surfaceChanged(width, height)
      }

      override fun surfaceDestroyed(holder: SurfaceHolder) {
        controller.surfaceDestroyed()
      }
    })
    previewVideo.isOpaque = false
    updatePreviewVisibility()
    previewVideo.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
        videoSurface = Surface(texture)
        preview.surfaceCreated()
        preview.surfaceChanged(width, height)
      }

      override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {
        preview.surfaceChanged(width, height)
      }

      override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        preview.surfaceDestroyed()
        previewHasFrame = false
        updatePreviewVisibility()
        videoSurface?.release()
        videoSurface = null
        return true
      }

      override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {
        if (previewHasPts && !previewHasFrame) {
          previewHasFrame = true
          updatePreviewVisibility()
          preview.framePresented()
        }
      }
    }
    content.addView(video, videoLayout())
    content.addView(subtitleLayer, videoLayout())
    content.addView(bitmapLayer, videoLayout())
    content.addView(assLayer, videoLayout())
    assLayer.source = { bitmap, topEdge, minimum, force -> controller.renderAss(bitmap, topEdge, minimum, force) }
    report.subtitleLook = SubtitleLook.from { lookStore.getString(it, null) }
    subtitleLook(report.subtitleLook, persist = false)
    addView(content, videoLayout())
  }

  private fun videoLayout() = LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)

  private fun updatePreviewVisibility() {
    val alpha = if (previewHasPts && previewHasFrame) 255 else 0
    if (previewAlpha == alpha) return
    previewAlpha = alpha
    previewPaint.alpha = alpha
    previewVideo.setLayerPaint(previewPaint)
  }

  private fun usePreview(enabled: Boolean) {
    if (previewMode == enabled) return
    if (enabled) {
      controller.releaseForPreview()
      content.removeView(video)
      previewMode = true
      setBackgroundColor(Color.TRANSPARENT)
      content.addView(previewVideo, 0, videoLayout())
    } else {
      preview.release()
      content.removeView(previewVideo)
      previewMode = false
      setBackgroundColor(Color.BLACK)
      content.addView(video, 0, videoLayout())
    }
  }

  // Props (VelaPlayerModule)

  var promotePreview = false
  var previewPictureInPicture = false

  fun setAmbient(value: Boolean) {
    pendingAmbient = value
  }

  fun setTile(value: Int?) {
    pendingTile = value
  }

  /** The viewer fills the screen with a full watch's picture (cropping) instead of fitting it. */
  fun setVideoFill(value: Boolean) {
    if (videoFill == value) return
    videoFill = value
    content.requestLayout(); requestLayout()
  }
  private var videoFill = false

  /** What the system's media session shows for this player (full watch only). */
  fun setSeekSteps(value: Map<String, Any?>?) = controller.setSeekSteps(value)
  fun setMetadata(value: Map<String, Any?>?) = controller.setMetadata(value)
  fun setSystemMediaControls(value: Boolean) { controller.systemMediaControls = value }

  fun setPlan(plan: Map<String, Any?>?) {
    pendingPlan = plan
    planDirty = true
  }

  fun setPreview(value: Map<String, Any?>?) {
    pendingPreview = value
    previewDirty = true
  }

  private var pendingPgsWindow: Map<String, Any?>? = null
  private var pgsWindowDirty = false

  fun setPgsWindow(value: Map<String, Any?>?) {
    pendingPgsWindow = value
    pgsWindowDirty = true
  }

  private var pendingShaping: ShapingSettings? = null
  private var shapingDirty = false

  fun setAudioShaping(fields: Map<String, Any?>?) {
    pendingShaping = ShapingSettings.from(fields)
    shapingDirty = true
  }

  private var pendingSound: Map<String, Any?>? = null

  fun setSound(sound: Map<String, Any?>?) { pendingSound = sound }

  fun setPreroll(enabled: Boolean) { pendingPreroll = enabled }

  var pendingWarmAdmission: Map<String, Any?>? = null

  fun applyProps() {
    controller.promotePreview = promotePreview
    controller.ambient = pendingAmbient
    controller.setPreviewPictureInPicture(previewPictureInPicture)
    if (pendingAmbient) controller.setGuideMotion(GuidePreviewMotion.isHeld(rootView))
    controller.tile = pendingTile
    if (previewDirty) {
      previewDirty = false
      if (pendingPreview != null) {
        usePreview(true)
        preview.setPreview(pendingPreview)
      } else if (previewMode) {
        usePreview(false)
        planDirty = true
      }
    }
    if (!previewMode) {
      controller.setPreroll(pendingPreroll)
      if (android.os.Build.VERSION.SDK_INT >= 34) {
        // Separate the surfaces while both decoders run. Transparent, overlapping
        // SurfaceViews beneath the window can expose the wrong buffer.
        video.setSurfaceLifecycle(if (pendingPreroll || promotePreview || pictureInPictureSupported) SurfaceView.SURFACE_LIFECYCLE_FOLLOWS_ATTACHMENT
          else SurfaceView.SURFACE_LIFECYCLE_DEFAULT)
        video.translationX = if (pendingPreroll) 32_768f else 0f
      }
      pendingSound?.let(controller::setSound)
      if (shapingDirty) {
        shapingDirty = false
        controller.setAudioShaping(pendingShaping)
      }
      // Caption and command props can arrive without a plan change.
      if (planDirty && (pendingPlan == null || !controller.retainingGuideFrame)) {
        planDirty = false
        controller.setPlan(pendingPlan)
      }
      if (pgsWindowDirty) {
        pgsWindowDirty = false
        controller.setPgsWindow(PgsPlaybackWindow.from(pendingPgsWindow))
        pendingPgsWindow = null
      }
    }
    pendingWarmAdmission?.let(controller::warmAdmission)
    pendingWarmAdmission = null
    pendingSound = null
    pendingCommand?.let { performCommand(it) }
    pendingCommand = null
    if (!previewMode) pendingRecoveryRefusal?.let(controller::refuseRecovery)
    pendingRecoveryRefusal = null
  }

  fun setActive(value: Boolean) = preview.setActive(value)

  fun setServerError(failure: Map<String, Any?>?) = controller.setServerError(failure)

  fun setCommand(command: Map<String, Any?>?) { pendingCommand = command }

  fun bufferedSeek(seek: Map<String, Any?>) {
    if (isAttachedToWindow && !preview.isSet) controller.bufferedSeek(seek)?.let { onCommand(it) }
  }

  private fun performCommand(command: Map<String, Any?>?) {
    if (!preview.isSet) {
      controller.setCommand(command)?.let { onCommand(it) }
      return
    }
    val id = command?.int("id") ?: return
    val failure = preview.command(command.text("type") ?: "")
    val result = mutableMapOf<String, Any?>("id" to id, "ok" to (failure == null))
    failure?.let { result["failure"] = mapOf("kind" to "action", "message" to it, "recoverable" to true) }
    onCommand(result)
  }

  fun enterBackground() {
    preview.setOnScreen(false)
    // The activity pauses as it enters picture-in-picture: the window goes on playing.
    controller.enterBackground(keepPlaying = PictureInPicture.showing(this, appContext.currentActivity))
  }

  fun enterForeground() {
    controller.enterForeground()
    refreshPictureInPicture()
    preview.setOnScreen(windowVisibility == View.VISIBLE && isAttachedToWindow)
  }

  fun release() {
    WindowFocus.relinquish(this)
    live.remove(this)
    stopTrackingPictureBounds()
    PictureInPicture.release(this, appContext.currentActivity)
    preview.release()
    controller.release()
    content.removeView(if (previewMode) previewVideo else video)
  }

  // A preview plays only while its view is on screen.

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    preview.setOnScreen(visibility == View.VISIBLE && isAttachedToWindow)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    live.add(this)
    applyProps()
    if (pipPlaying != null) trackPictureBounds()
    preview.setOnScreen(windowVisibility == View.VISIBLE)
  }

  override fun onDetachedFromWindow() {
    WindowFocus.relinquish(this)
    live.remove(this)
    stopTrackingPictureBounds()
    preview.setOnScreen(false)
    preview.release()
    // A guide/watch surface can be temporarily detached by a display change.
    // The Expo view's destroy callback releases its engine when this view actually leaves.
    if (!promotePreview && !pipActive) {
      controller.releaseForPreview()
      planDirty = pendingPlan != null
      previewDirty = pendingPreview != null
    }
    super.onDetachedFromWindow()
  }

  fun readControls(session: String, source: Int, clock: PlaybackControls.Clock): Boolean =
    !previewMode && controller.readControls(session, source, clock)

  fun performControls(session: String, source: Int, action: String, seconds: Double): Boolean =
    !previewMode && controller.performControls(session, source, action, seconds)

  // PlayerHost

  override val surface
    get() = if (previewMode) {
      videoSurface?.takeIf { it.isValid }
    } else {
      video.holder.surface?.takeIf { it.isValid }
    }

  override fun videoSize(width: Int, height: Int) {
    videoWidth = width
    videoHeight = height
    val ratio = width.toFloat() / height
    if (videoRatio != ratio) { videoRatio = ratio; content.requestLayout(); requestLayout() }
  }

  /** Letterboxes the video (or, filling, covers the picture and crops), and lays the subtitle layers over
   * the part of it that shows, in the picture's `width`×`height`. */
  private fun placeVideo(width: Int, height: Int) {
    if (previewMode && width > 0 && height > 0) {
      val relativeAspect = previewRatio / (width.toFloat() / height)
      previewTransform.setScale(maxOf(1f, relativeAspect), maxOf(1f, 1f / relativeAspect), width / 2f, height / 2f)
      previewVideo.setTransform(previewTransform)
      captionPicture.set(0, 0, width, height)
    } else if (!previewMode && videoRatio > 0 && width > 0 && height > 0) {
      val fill = videoFill && pendingTile == null && !pendingAmbient && !pipActive
      val videoWidth = if (fill) maxOf(width, (height * videoRatio).toInt()) else minOf(width, (height * videoRatio).toInt())
      val videoHeight = if (fill) maxOf(height, (width / videoRatio).toInt()) else minOf(height, (width / videoRatio).toInt())
      val x = (width - videoWidth) / 2
      val y = (height - videoHeight) / 2
      video.layout(x, y, x + videoWidth, y + videoHeight)
      val shownX = maxOf(0, x)
      val shownY = maxOf(0, y)
      val shownWidth = minOf(width, videoWidth)
      val shownHeight = minOf(height, videoHeight)
      captionPicture.set(shownX, shownY, shownX + shownWidth, shownY + shownHeight)
    } else {
      captionPicture.set(0, 0, width, height)
    }
    placeCaptions(width, height)
  }

  fun setCaptionInsets(fields: Map<String, Double>?) {
    fun pixels(key: String): Int {
      val points = fields?.get(key) ?: 0.0
      return if (points.isFinite()) kotlin.math.ceil(points.coerceAtLeast(0.0) * resources.displayMetrics.density).toInt() else 0
    }
    val insets = Rect(pixels("left"), pixels("top"), pixels("right"), pixels("bottom"))
    val textHeight = pixels("textHeight")
    val textMinimum = pixels("textMinimum")
    val authoredWidth = pixels("authoredWidth")
    val authoredHeight = pixels("authoredHeight")
    if (captionInsets == insets && captionTextHeight == textHeight && captionTextMinimum == textMinimum &&
      authoredCaptionWidth == authoredWidth && authoredCaptionHeight == authoredHeight) return
    authoredCaptionWidth = authoredWidth
    authoredCaptionHeight = authoredHeight
    captionTextHeight = textHeight
    captionTextMinimum = textMinimum
    captionInsets = insets
    placeCaptions(content.width, content.height)
  }

  private fun placeCaptions(width: Int, height: Int) {
    val insets = if (!pipActive) captionInsets else Rect()
    val x = maxOf(captionPicture.left, insets.left)
    val y = maxOf(captionPicture.top, insets.top)
    val w = maxOf(0, minOf(captionPicture.right, width - insets.right) - x)
    val h = maxOf(0, minOf(captionPicture.bottom, height - insets.bottom) - y)
    val textHeight = if (!pipActive && captionTextHeight > 0) captionTextHeight else captionPicture.height()
    val minimum = if (!pipActive) captionTextMinimum * captionSizeFactor else 0f
    val textSize = minOf(maxOf(textHeight * captionTextFraction, minimum), h * 0.42f)
    subtitleLayer.setFixedTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, textSize)
    layoutCaptions(subtitleLayer, x, y, w, h)

    // Styled and bitmap cue coordinates belong to the full picture. The chrome
    // is an obstacle for bitmap cues, independent of the dimensions of their canvas.
    val authoredWidth = if (!pipActive && authoredCaptionWidth > 0) minOf(authoredCaptionWidth, captionPicture.width()) else captionPicture.width()
    val authoredHeight = if (!pipActive && authoredCaptionHeight > 0) minOf(authoredCaptionHeight, captionPicture.height()) else captionPicture.height()
    val authoredX = captionPicture.centerX() - authoredWidth / 2
    val authoredY = captionPicture.centerY() - authoredHeight / 2
    // A fitted caption canvas can end above the cast. Pass the actual band in player coordinates.
    bitmapLayer.topEdge = insets.top - authoredY
    assLayer.topEdge = bitmapLayer.topEdge
    assLayer.minimumTextPixels = minimum
    bitmapLayer.edge = height - insets.bottom - authoredY
    layoutCaptions(bitmapLayer, authoredX, authoredY, authoredWidth, authoredHeight)
    layoutCaptions(assLayer, authoredX, authoredY, authoredWidth, authoredHeight)
  }

  private fun layoutCaptions(layer: View, x: Int, y: Int, width: Int, height: Int) {
    layer.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    layer.layout(x, y, x + width, y + height)
  }

  // Picture-in-picture (PictureInPicture)

  override val pictureInPictureSupported: Boolean
    get() = !previewMode && PictureInPicture.supported(appContext.currentActivity)

  override fun pictureInPicture(playing: Boolean?) {
    val activity = appContext.currentActivity
    if (playing == null) {
      if (pipPlaying != null) {
        pipPlaying = null
        stopTrackingPictureBounds()
        PictureInPicture.release(this, activity)
      }
      return
    }
    if (pipPlaying == null) {
      if (!PictureInPicture.supported(activity)) return
      PictureInPicture.claim(this, activity)
      trackPictureBounds()
    }
    val shape = videoWidth to videoHeight
    if (pipPlaying == playing && pipShape == shape) return
    pipPlaying = playing
    pipShape = shape
    refreshPictureInPicture()
  }

  fun refreshPictureInPicture(force: Boolean = true) {
    val playing = pipPlaying ?: return
    val bounds = videoRect()
    if (!force && bounds == pipHint) return
    pipHint = bounds
    PictureInPicture.update(this, appContext.currentActivity, playing, videoWidth, videoHeight, bounds)
  }

  private fun trackPictureBounds() {
    if (!isAttachedToWindow || pipTree != null) return
    pipTree = viewTreeObserver.also { it.addOnGlobalLayoutListener(pipLayout) }
  }

  private fun stopTrackingPictureBounds() {
    pipTree?.takeIf { it.isAlive }?.removeOnGlobalLayoutListener(pipLayout)
    pipTree = null
    pipHint = null
  }

  override fun enterPictureInPicture(): String? =
    PictureInPicture.enter(this, appContext.currentActivity, videoWidth, videoHeight, videoRect())

  /** The window's play/pause action. */
  fun pictureInPictureControl(control: String) = controller.pictureInPictureControl(control)

  /** Keep the SurfaceView in its parent while the activity takes the picture's shape. */
  fun pictureInPictureChanged(active: Boolean, closed: Boolean) {
    pipActive = active
    requestLayout()
    // A dismissed window stops the watch as leaving the app does.
    if (closed) controller.enterBackground()
    onPictureInPicture(mapOf("active" to active, "closed" to closed, "resizesWindow" to true))
  }

  /** The visible video bounds, including clipping when the viewer opts to fill the picture. */
  private fun videoRect(): Rect? = Rect().takeIf { video.isAttachedToWindow && video.getGlobalVisibleRect(it) }

  override fun assTrackSelected(selected: Boolean) {
    assLayer.trackSelected = selected
  }

  override fun subtitles(cues: androidx.media3.common.text.CueGroup) {
    val (images, text) = cues.cues.partition { it.bitmap != null }
    bitmapLayer.cues = images
    subtitleLayer.setCues(text)
  }

  override fun preferDisplay(facts: VideoFacts?, onModeSwitch: () -> Unit) =
    DisplayMatching.prefer(facts, surface, appContext.currentActivity, onModeSwitch)

  override fun describeDisplay() = DisplayMatching.describe(appContext.currentActivity)

  override fun displayOutput(frameRate: Double?) = DisplayMatching.output(appContext.currentActivity, frameRate)

  private val lookStore get() = context.getSharedPreferences("vela.player", Context.MODE_PRIVATE)

  override fun subtitleLook(look: SubtitleLook, persist: Boolean) {
    val text = if (look.color == "yellow") Color.rgb(255, 214, 10) else Color.WHITE
    val box = if (look.background == "box") Color.argb(184, 0, 0, 0) else Color.TRANSPARENT
    val edge = if (look.background == "shadow") androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW else androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_NONE
    subtitleLayer.setStyle(androidx.media3.ui.CaptionStyleCompat(text, box, Color.TRANSPARENT, edge, Color.BLACK, null))
    // The viewer's size wins over a track's own font sizes; its colours, italics and placement stay.
    subtitleLayer.setApplyEmbeddedFontSizes(false)
    captionSizeFactor = look.sizeFactor
    captionTextFraction = look.textFraction
    placeCaptions(content.width, content.height)
    subtitleLayer.setBottomPaddingFraction(look.bottomFraction)
    if (persist) lookStore.edit().apply { look.stored.forEach { (key, value) -> putString(key, value) } }.apply()
  }

  override fun keepScreenOn(on: Boolean) {
    video.keepScreenOn = on
  }

  companion object {
    /** The views alive now, so the module can pause them when the app goes to the background. */
    val live = mutableSetOf<VelaPlayerView>()

    fun holdGuidePreview(root: View, hold: Boolean) {
      for (view in live) {
        if (view.rootView !== root) continue
        view.controller.setGuideMotion(hold)
        if (!hold && view.pendingAmbient && view.planDirty) view.applyProps()
      }
    }
  }
}

object GuidePreviewMotion {
  private val heldRoots = java.util.WeakHashMap<View, Boolean>()

  /** Legacy 32-bit Allwinner TVs share GPU bandwidth with the live preview. */
  fun appliesTo(context: Context): Boolean =
    android.os.Build.SUPPORTED_64_BIT_ABIS.isEmpty() &&
      android.os.Build.HARDWARE.startsWith("sun50i") &&
      DeviceProfile.read(context)["totalMemoryMiB"].let { it is Int && it in 1..2048 }

  internal fun isHeld(root: View): Boolean = heldRoots[root] == true

  fun hold(root: View, hold: Boolean) {
    if (hold) heldRoots[root] = true else heldRoots.remove(root)
    VelaPlayerView.holdGuidePreview(root, hold)
  }
}
