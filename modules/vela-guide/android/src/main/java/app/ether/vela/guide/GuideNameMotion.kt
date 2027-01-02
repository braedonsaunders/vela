package app.ether.vela.guide

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.View
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import kotlin.math.ceil
import kotlin.math.roundToInt

internal data class GuideNameSlot(
  val name: String, val paint: TextPaint, val left: Float, val top: Float,
  val width: Float, val height: Float, val background: Int,
)

/** One reusable, clipped view. The parent canvas keeps its ordinary ellipsis underneath. */
internal class GuideNameMotion(private val host: ViewGroup, private val slot: () -> GuideNameSlot?) {
  private var candidate = -1
  private var animationSet: AnimatorSet? = null
  private var clip: FrameLayout? = null
  private var full: StaticLayout? = null
  private var caption: View? = null
  private var background = 0
  private var fadeLeft: Shader? = null
  private var fadeRight: Shader? = null
  private val fade = Paint()
  private val begin = Runnable(::start)

  fun rest(row: Int) {
    if (row == candidate) return
    stop()
    if (row < 0 || Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) return
    candidate = row
    host.postDelayed(begin, 1000)
  }

  fun stop() {
    if (candidate < 0) return
    candidate = -1
    host.removeCallbacks(begin)
    animationSet?.removeAllListeners()
    animationSet?.cancel()
    animationSet = null
    clip?.visibility = View.INVISIBLE
  }

  private fun start() {
    val target = slot() ?: return
    if (target.width <= 0 || target.height <= 0) return
    val contentWidth = Layout.getDesiredWidth(target.name, target.paint)
    if (contentWidth <= target.width) return
    val width = ceil(contentWidth).toInt()
    val window = clip ?: createLayer()
    val text = checkNotNull(caption)
    val left = target.left.roundToInt()
    val top = target.top.roundToInt()
    val visible = target.width.roundToInt().coerceAtLeast(1)
    val height = target.height.roundToInt().coerceAtLeast(1)
    val distance = (width - visible).toFloat().coerceAtLeast(1f)
    full = StaticLayout.Builder.obtain(target.name, 0, target.name.length, target.paint, width + 1)
      .setIncludePad(false).setAlignment(Layout.Alignment.ALIGN_NORMAL).setMaxLines(1).build()
    background = target.background
    val transparent = background and 0x00ffffff
    val edge = minOf(visible / 4f, 8 * host.resources.displayMetrics.density)
    fadeLeft = LinearGradient(0f, 0f, edge, 0f, background, transparent, Shader.TileMode.CLAMP)
    fadeRight = LinearGradient(visible - edge, 0f, visible.toFloat(), 0f, transparent, background, Shader.TileMode.CLAMP)
    window.setBackgroundColor(background)
    window.visibility = View.VISIBLE
    val heightSpec = View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY)
    window.measure(View.MeasureSpec.makeMeasureSpec(visible, View.MeasureSpec.EXACTLY), heightSpec)
    text.measure(View.MeasureSpec.makeMeasureSpec(width + 1, View.MeasureSpec.EXACTLY), heightSpec)
    window.layout(left, top, left + visible, top + height)
    text.layout(0, 0, width + 1, height)
    text.invalidate()
    window.invalidate()
    val rtl = full?.getParagraphDirection(0) == -1
    val from = if (rtl) -distance else 0f
    val to = if (rtl) 0f else -distance
    val travel = maxOf(750L, (distance / host.resources.displayMetrics.density / 32 * 1000).toLong())
    val pause = 850L
    val ease = PathInterpolator(0.35f, 0f, 0.65f, 1f)
    text.translationX = from
    // The keyframes animate only translation of the recorded caption view.
    val forward = ObjectAnimator.ofFloat(text, View.TRANSLATION_X, from, to).apply {
      duration = travel
      interpolator = ease
    }
    val back = ObjectAnimator.ofFloat(text, View.TRANSLATION_X, to, from).apply {
      duration = travel
      startDelay = pause
      interpolator = ease
    }
    animationSet = AnimatorSet().apply {
      playSequentially(forward, back)
      addListener(object : AnimatorListenerAdapter() {
        override fun onAnimationEnd(animator: Animator) {
          window.visibility = View.INVISIBLE
          animationSet = null
          // The name stays chosen: show it once more after a rest (GUIDE_NAME_AGAIN).
          host.postDelayed(begin, 3000)
        }
      })
      start()
    }
  }

  private fun createLayer(): FrameLayout {
    val window = object : FrameLayout(host.context) {
      // Size and place this overlay only when the chosen caption starts.
      override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit
      override fun dispatchDraw(canvas: Canvas) {
        super.dispatchDraw(canvas)
        fade.shader = fadeLeft
        canvas.drawRect(0f, 0f, width / 2f, height.toFloat(), fade)
        fade.shader = fadeRight
        canvas.drawRect(width / 2f, 0f, width.toFloat(), height.toFloat(), fade)
      }
    }
    val text = object : View(host.context) {
      override fun onDraw(canvas: Canvas) {
        val layout = full ?: return
        canvas.translate(0f, (height - layout.height) / 2f)
        layout.draw(canvas)
      }
    }
    window.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    window.addView(text)
    host.addView(window, ViewGroup.LayoutParams(0, 0))
    caption = text
    clip = window
    return window
  }
}
