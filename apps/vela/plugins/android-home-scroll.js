// Glide the Home route's native scroll view during remote repeats. The
// existing skin owns shelf layout and focus, including the hero and its pager.
module.exports = `
  private class VelaHomeScrollHold(
    val scroll: com.facebook.react.views.scroll.ReactScrollView,
    val downTime: Long,
    var lastRepeat: Long,
    var lastFrame: Long,
  ) {
    var remainder = 0f
    var focused: android.view.View? = null
    var next: android.view.View? = null
    var findAfter = 0L
    val bounds = android.graphics.Rect()
  }

  private var velaHomeHold: VelaHomeScrollHold? = null
  private val velaHomeFrame = Runnable { velaAdvanceHomeScroll() }

  private fun velaDispatchHomeScroll(event: android.view.KeyEvent): Boolean {
    val hold = velaHomeHold
    val down = event.action == android.view.KeyEvent.ACTION_DOWN
    val downKey = event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_DOWN
    if (hold != null) {
      if (downKey && event.downTime == hold.downTime) {
        if (down && !event.isCanceled) hold.lastRepeat = android.os.SystemClock.uptimeMillis()
        else velaFinishHomeScroll()
        noteVelaNativeRemoteActivity(event)
        return true
      }
      if (down) velaFinishHomeScroll()
    }
    if (!downKey || !down || event.isCanceled || event.repeatCount == 0 || !isVelaTelevision()) return false
    if (android.os.Build.VERSION.SDK_INT >= 26 && !android.animation.ValueAnimator.areAnimatorsEnabled()) return false
    val focus = currentFocus ?: return false
    val scroll = velaScrollAround(focus, android.view.View.FOCUS_DOWN)
      as? com.facebook.react.views.scroll.ReactScrollView ?: return false
    if (!velaHomeScroll(scroll) || !scroll.canScrollVertically(1)) return false
    val now = android.os.SystemClock.uptimeMillis()
    velaHomeHold = VelaHomeScrollHold(scroll, event.downTime, now, now)
    velaHeldPresses = 0
    scroll.abortAnimation()
    scroll.setScrollsChildToFocus(false)
    scroll.postOnAnimation(velaHomeFrame)
    return true
  }

  private fun velaAdvanceHomeScroll() {
    val hold = velaHomeHold ?: return
    val scroll = hold.scroll
    val focus = currentFocus
    val now = android.os.SystemClock.uptimeMillis()
    if (!scroll.isShown || !scroll.hasWindowFocus() || focus == null || !velaContains(scroll, focus) ||
      now - hold.lastRepeat > 240L) {
      velaFinishHomeScroll()
      return
    }
    val distance = hold.remainder + scroll.height * .0011f * (now - hold.lastFrame).coerceIn(0L, 40L)
    val pixels = distance.toInt()
    hold.lastFrame = now
    hold.remainder = distance - pixels
    if (pixels > 0 && scroll.canScrollVertically(1)) scroll.scrollBy(0, pixels)

    if (hold.focused !== focus || (hold.next == null && now >= hold.findAfter)) {
      hold.focused = focus
      hold.findAfter = now + 100L
      hold.next = android.view.FocusFinder.getInstance().findNextFocus(scroll, focus, android.view.View.FOCUS_DOWN)
        ?.takeIf { it !== scroll && it !== focus }
    }
    hold.next?.let { next ->
      if (!next.isShown || !velaContains(scroll, next)) hold.next = null
      else {
        next.getDrawingRect(hold.bounds)
        scroll.offsetDescendantRectToMyCoords(next, hold.bounds)
        val focusLine = if (scroll.canScrollVertically(1)) .75f else 1f
        if (hold.bounds.centerY() <= scroll.scrollY + scroll.height * focusLine) {
          velaArmFocusMove(focus, "down")
          if (!app.ether.vela.player.WindowFocus.move(focus, next, android.view.View.FOCUS_DOWN)) hold.next = null
        }
      }
    }
    if (velaHomeHold === hold) scroll.postOnAnimation(velaHomeFrame)
  }

  private fun velaFinishHomeScroll() {
    val hold = velaHomeHold ?: return
    velaHomeHold = null
    hold.scroll.removeCallbacks(velaHomeFrame)
    hold.scroll.setScrollsChildToFocus(true)
  }
`;
