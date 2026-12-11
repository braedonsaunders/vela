// React Native's bridgeless Android surface does not reliably forward hardware presses to
// useTVEventHandler. Capture at the activity, before native focus consumes the arrows, and
// leave normal dispatch intact for navigation and unclaimed media keys. Phone remote apps send
// the same D-pad and media keys as the remote; Enter, the numeric pad's Enter and the headset
// hook stand for select and play/pause, the skip keys for the ten-second steps.
const { withMainActivity } = require('expo/config-plugins');

module.exports = function withAndroidTVKeys(config) {
  return withMainActivity(config, mod => {
    if (mod.modResults.language !== 'kt') throw new Error('Android TV keys require a Kotlin MainActivity');
    const marker = '  // Vela Android TV hardware events';
    if (mod.modResults.contents.includes(marker)) return mod;
    const traceNavigation = process.env.VELA_PERF_NAVIGATION === '1';
    const navigationTrace = traceNavigation ? `
  // Measurement builds collect the OS events before dispatch. Dump after the input and settle window.
  private val velaNavSamples = mutableListOf<String>()
  private val velaNavFlush = Runnable {
    velaNavSamples.forEach { android.util.Log.i("VelaNavigation", it) }
    velaNavSamples.clear()
  }

  private fun velaRecordNavigation(event: android.view.KeyEvent, type: String) {
    val dispatched = android.os.SystemClock.uptimeMillis()
    val root = window.decorView
    root.removeCallbacks(velaNavFlush)
    velaNavSamples.add("key=" + type + " action=" + event.action + " repeat=" + event.repeatCount +
      " event=" + event.eventTime + " down=" + event.downTime + " dispatch=" + dispatched)
    root.postDelayed(velaNavFlush, 1000)
  }
` : '';
    const code = `${marker}
${navigationTrace}
  private fun isVelaHeroButton(view: android.view.View?): Boolean {
    val id = view?.getTag(com.facebook.react.R.id.view_tag_native_id) as? String
    return id?.startsWith("vela-hero-action:") == true
  }

  // A grid's track carries "vela-grid", or "vela-grid-open" while rows are left to draw
  // (packages/skin/src/grid-focus.ts): the track around the view.
  private fun velaGrid(view: android.view.View?): android.view.View? {
    var parent = view?.parent
    while (parent is android.view.View) {
      val id = parent.getTag(com.facebook.react.R.id.view_tag_native_id) as? String
      if (id == "vela-grid-open" || id == "vela-grid" || id?.startsWith("vela-grid-intent:") == true ||
        id?.startsWith("vela-rail-position:") == true) return parent
      parent = parent.parent
    }
    return null
  }

  // A grid card focused from JavaScript as its row is drawn can take focus before it is laid out: the
  // scroll then brings an empty box at the grid's top into view, and the card is left off screen, where
  // the next press makes the scroll take focus itself. Before the next frame is drawn with the card laid
  // out, the card is brought on screen.
  private fun velaRevealGridCard(card: android.view.View?) {
    if (card == null || velaGrid(card) == null) return
    var frames = 0
    val observer = card.viewTreeObserver
    observer.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        if (!card.isFocused || frames++ > 60) {
          card.viewTreeObserver.removeOnPreDrawListener(this)
          return true
        }
        if (card.width == 0 || card.height == 0) return true
        card.viewTreeObserver.removeOnPreDrawListener(this)
        return !card.requestRectangleOnScreen(android.graphics.Rect(0, 0, card.width, card.height), true)
      }
    })
  }

  // The control focus was last on. A press that finds a scroll around that control holding focus
  // (Android's scroll takes focus when a press scrolls the focused control away, or finds nothing to
  // move to) puts it back on the control. Focus on nothing is left alone: the player wants that.
  private var velaLastControl: java.lang.ref.WeakReference<android.view.View>? = null

  private fun velaNoControl(view: android.view.View?): Boolean =
    view == null || view is android.widget.ScrollView || view is com.facebook.react.ReactRootView

  private fun velaContains(ancestor: android.view.View, view: android.view.View): Boolean {
    var parent = view.parent
    while (parent is android.view.View) {
      if (parent === ancestor) return true
      parent = parent.parent
    }
    return false
  }

  private fun velaNoteFocus(view: android.view.View?) {
    if (!velaNoControl(view)) velaLastControl = java.lang.ref.WeakReference(view!!)
  }

  private data class VelaFocusIntent(val from: android.view.View, val direction: String)
  private var velaFocusIntent: VelaFocusIntent? = null

  private fun velaArmFocusMove(from: android.view.View, direction: String) {
    val intent = VelaFocusIntent(from, direction)
    velaFocusIntent = intent
    // ViewRoot can move focus after Activity dispatch returns. Post at the tail
    // so work already queued on the main thread can report the move first.
    window.decorView.post { if (velaFocusIntent === intent) velaFocusIntent = null }
  }

  private fun velaFocusId(view: android.view.View?): String? {
    var target = view
    while (target != null) {
      val id = target.getTag(com.facebook.react.R.id.react_test_id) as? String
      if (!id.isNullOrEmpty()) return id
      target = target.parent as? android.view.View
    }
    return null
  }

  private fun velaReportFocusMove(previous: android.view.View?, focused: android.view.View?) {
    val intent = velaFocusIntent ?: return
    velaFocusIntent = null
    if (previous !== intent.from) return
    val from = velaFocusId(previous) ?: return
    val to = velaFocusId(focused).orEmpty()
    if (from == to) return
    val data = com.facebook.react.bridge.Arguments.createMap().apply {
      putString("direction", intent.direction)
      putString("from", from)
      putString("to", to)
    }
    reactHost?.currentReactContext?.emitDeviceEvent("velaAndroidTVFocusMove", data)
  }

  private fun velaRestoreFocus(focused: android.view.View?): Boolean {
    if (focused !is android.widget.ScrollView && focused !is android.widget.HorizontalScrollView) return false
    val control = velaLastControl?.get() ?: return false
    if (!velaContains(focused, control)) return false
    if (!control.isAttachedToWindow || !control.isShown || !control.isFocusable) return false
    return control.requestFocus()
  }

  // Lazily drawn rows, and a row's cards, are held by a spacer until drawn (LazyRepeat in
  // packages/skin/src/render.tsx), with the native ID vela-lazy-rest-y or -x. Android finds only drawn
  // controls: a Down (or Right) press before the next row (or card) is drawn finds nothing, and the
  // scroll jumps and takes focus. Such a press waits, on the control it was made on, and is made again
  // once a layout has drawn what it moves to; presses made meanwhile add up, a few at most.
  private var velaHeldPresses = 0
  private var velaHeldDirection = android.view.View.FOCUS_DOWN
  private var velaHeldOn: java.lang.ref.WeakReference<android.view.View>? = null

  private fun velaScrollAround(view: android.view.View, direction: Int): android.view.View? {
    var parent = view.parent
    while (parent is android.view.View) {
      if (direction == android.view.View.FOCUS_DOWN && parent is android.widget.ScrollView) return parent
      if (direction == android.view.View.FOCUS_RIGHT && parent is android.widget.HorizontalScrollView) return parent
      parent = parent.parent
    }
    return null
  }

  // The start (top, or left) of each shown spacer with this native ID in the scroll, in its coordinates.
  private fun velaSpacers(scroll: android.view.ViewGroup, id: String, view: android.view.View, y: Boolean, out: MutableList<Int>) {
    if (view !== scroll && view.getTag(com.facebook.react.R.id.view_tag_native_id) == id && view.isShown) {
      val rect = android.graphics.Rect()
      view.getDrawingRect(rect)
      scroll.offsetDescendantRectToMyCoords(view, rect)
      out.add(if (y) rect.top else rect.left)
    }
    if (view is android.view.ViewGroup && (view === scroll || !(y && view is android.widget.HorizontalScrollView))) {
      for (i in 0 until view.childCount) velaSpacers(scroll, id, view.getChildAt(i), y, out)
    }
  }

  private fun velaLazyWaits(focused: android.view.View?, direction: Int): Boolean {
    if (focused == null) return false
    val scroll = velaScrollAround(focused, direction) as? android.view.ViewGroup ?: return false
    val y = direction == android.view.View.FOCUS_DOWN
    val starts = mutableListOf<Int>()
    velaSpacers(scroll, if (y) "vela-lazy-rest-y" else "vela-lazy-rest-x", scroll, y, starts)
    if (starts.isEmpty()) return false
    val from = android.graphics.Rect()
    focused.getDrawingRect(from)
    scroll.offsetDescendantRectToMyCoords(focused, from)
    // Only a spacer past the focused control holds what a press from it moves to.
    val spacer = starts.filter { it >= (if (y) from.bottom else from.right) }.minOrNull() ?: return false
    // As the scroll's own arrow handling finds it: within the scroll.
    val next = android.view.FocusFinder.getInstance().findNextFocus(scroll, focused, direction)
    if (next == null || next === scroll) return true
    val at = android.graphics.Rect()
    next.getDrawingRect(at)
    scroll.offsetDescendantRectToMyCoords(next, at)
    return (if (y) at.top else at.left) >= spacer
  }

  // Drawing ahead follows the scroll, which a waiting press keeps still: the page is asked to draw on.
  private fun velaAskToDraw(direction: Int) {
    val data = com.facebook.react.bridge.Arguments.createMap().apply {
      putString("axis", if (direction == android.view.View.FOCUS_DOWN) "y" else "x")
    }
    reactHost?.currentReactContext?.emitDeviceEvent("velaLazyHeld", data)
  }

  private var velaAskedOn: java.lang.ref.WeakReference<android.view.View>? = null
  private var velaReplayPosted = false

  private fun velaReplayHeld() {
    if (velaHeldPresses == 0) return
    val focused = currentFocus
    if (focused == null || focused !== velaHeldOn?.get()) {
      velaHeldPresses = 0
      return
    }
    if (velaLazyWaits(focused, velaHeldDirection)) {
      // Once per control focus waits on: a replayed press that lands where the next row is not drawn either.
      if (velaAskedOn?.get() !== focused) {
        velaAskedOn = java.lang.ref.WeakReference(focused)
        velaAskToDraw(velaHeldDirection)
      }
      // Looked at again after each layout, and meanwhile every few frames.
      if (!velaReplayPosted) {
        velaReplayPosted = true
        window.decorView.postDelayed({ velaReplayPosted = false; velaReplayHeld() }, 100)
      }
      return
    }
    val scroll = velaScrollAround(focused, velaHeldDirection) as? android.view.ViewGroup
    val next = (if (scroll != null) android.view.FocusFinder.getInstance().findNextFocus(scroll, focused, velaHeldDirection) else null)
      ?: run { velaHeldPresses = 0; return }
    velaHeldPresses--
    velaArmFocusMove(focused, if (velaHeldDirection == android.view.View.FOCUS_DOWN) "down" else "right")
    if (!next.requestFocus(velaHeldDirection)) {
      velaFocusIntent = null
      velaHeldPresses = 0
      return
    }
    velaHeldOn = java.lang.ref.WeakReference(currentFocus ?: next)
    if (velaHeldPresses > 0) window.decorView.post { velaReplayHeld() }
  }

  // Down from a card of such a grid whose next card down is not drawn yet: Android would take focus out
  // of the grid (to what lies past it, or to the scroll itself), so the press stays on the card and the
  // grid moves focus once the row is drawn.
  private fun isVelaGridHeld(focused: android.view.View?, grid: android.view.View): Boolean {
    if (grid.getTag(com.facebook.react.R.id.view_tag_native_id) != "vela-grid-open") return false
    var next: Any? = focused?.focusSearch(android.view.View.FOCUS_DOWN)
    while (next is android.view.View) {
      if (next === grid) return false
      next = next.parent
    }
    return true
  }

  // The shared grid encodes its bounds in the mounted views. Reserve directionals within
  // those bounds, along with reversals while the anchor still waits for its requested focus.
  private var velaIntentAnchor: java.lang.ref.WeakReference<android.view.View>? = null

  private fun isVelaIntentKey(focused: android.view.View, grid: android.view.View, type: String): Boolean {
    val bounds = (grid.getTag(com.facebook.react.R.id.view_tag_native_id) as? String)?.split(":") ?: return false
    if (bounds.size == 3 && bounds[0] == "vela-rail-position") {
      val index = bounds[1].toIntOrNull() ?: return false
      val count = bounds[2].toIntOrNull() ?: return false
      val within = when (type) {
        "left" -> index > 0
        "right" -> index + 1 < count
        else -> return false
      }
      return within || velaIntentAnchor?.get() === focused
    }
    if (bounds.size !in 4..5 || bounds[0] != "vela-grid-intent") return false
    val columns = bounds[1].toIntOrNull() ?: return false
    val total = bounds[2].toIntOrNull() ?: return false
    val more = bounds[3] == "1"
    if (columns <= 0 || total <= 0) return false
    val index = velaIntentIndex(focused, grid) ?: return false
    val within = when (type) {
      "up" -> index >= columns
      "down" -> more || index / columns < (total - 1) / columns
      "left" -> index % columns > 0
      "right" -> index + 1 < total && (index + 1) % columns != 0
      else -> return false
    }
    return within || velaIntentAnchor?.get() === focused
  }

  // The position of the intent grid's card that holds the focused view.
  private fun velaIntentIndex(focused: android.view.View, grid: android.view.View): Int? {
    var ancestor = focused.parent
    while (ancestor is android.view.View && ancestor !== grid) {
      val id = ancestor.getTag(com.facebook.react.R.id.view_tag_native_id) as? String
      if (id?.startsWith("vela-grid-position:") == true) return id.substringAfter(":").toIntOrNull()
      ancestor = ancestor.parent
    }
    return null
  }

  // Right from a row's last card (or the last card) of an intent grid whose letters can take focus
  // (a fifth bound of 1, packages/skin/src/render-repeat.tsx). The grid reports a fresh press as its
  // exit and the letters take focus; a key repeat stays on the card, so holding Right along a row
  // stops at its end. Without the bound, or in a right-to-left layout (the grid's columns above count
  // left to right), Android searches on as before.
  private fun isVelaIntentEnd(focused: android.view.View, grid: android.view.View, type: String): Boolean {
    if (type != "right" || grid.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL) return false
    val bounds = (grid.getTag(com.facebook.react.R.id.view_tag_native_id) as? String)?.split(":") ?: return false
    if (bounds.size != 5 || bounds[0] != "vela-grid-intent" || bounds[4] != "1") return false
    val columns = bounds[1].toIntOrNull() ?: return false
    val total = bounds[2].toIntOrNull() ?: return false
    if (columns <= 0 || total <= 0) return false
    val index = velaIntentIndex(focused, grid) ?: return false
    return index + 1 >= total || (index + 1) % columns == 0
  }

  // Report quiet on the input thread, where an expensive React commit cannot
  // turn delayed delivery of the next JS key event into an artificial pause.
  private var velaDirectionSequence = 0
  private val velaDirectionQuiet = Runnable {${traceNavigation ? `
    android.util.Log.i("VelaNavigation", "quiet sequence=" + velaDirectionSequence + " at=" + android.os.SystemClock.uptimeMillis())` : ''}
    val data = com.facebook.react.bridge.Arguments.createMap().apply {
      putInt("sequence", velaDirectionSequence)
    }
    reactHost?.currentReactContext?.emitDeviceEvent("velaAndroidTVDirectionQuiet", data)
  }

  private fun isVelaTelevision(): Boolean =
     (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_TYPE_MASK) ==
      android.content.res.Configuration.UI_MODE_TYPE_TELEVISION
  private val velaJsMediaPresses = android.util.SparseLongArray()
  private val velaMediaSeekRepeats = android.util.SparseLongArray()

  private fun dispatchVelaMediaKey(event: android.view.KeyEvent, type: String): Boolean {
    val context = reactHost?.currentReactContext
    val key = event.keyCode
    val down = event.action == android.view.KeyEvent.ACTION_DOWN
    val finder = com.facebook.react.uimanager.util.ReactFindViewUtil
    val root = window.decorView
    if (down && event.repeatCount == 0) {
      velaJsMediaPresses.delete(key)
      velaMediaSeekRepeats.delete(key)
      if (context != null && hasWindowFocus()) {
        val player = finder.findView(root, "vela-player-transport") != null
        val disc = !player && finder.findView(root, "vela-disc-transport") != null
        if (player || disc || (type == "playPause" && finder.findView(root, "vela-alert-transport") != null)) {
          velaJsMediaPresses.put(key, event.downTime)
        }
        // Skip keys and disc/alert handlers keep their single completed-press behavior.
        if (player && (key == android.view.KeyEvent.KEYCODE_MEDIA_REWIND ||
            key == android.view.KeyEvent.KEYCODE_MEDIA_FAST_FORWARD)) {
          velaMediaSeekRepeats.put(key, 0L)
        }
      }
    }

    if (velaJsMediaPresses.get(key, -1L) != event.downTime) return false
    val lastRepeat = velaMediaSeekRepeats.get(key, -1L)
    if (!down) {
      velaJsMediaPresses.delete(key)
      velaMediaSeekRepeats.delete(key)
    }
    val repeat = down && event.repeatCount > 0 && lastRepeat >= 0L &&
      (lastRepeat == 0L || event.eventTime - lastRepeat >= 150L) &&
      finder.findView(root, "vela-player-transport") != null
    // Once the held key has stepped, its release only ends the hold.
    if (!event.isCanceled && hasWindowFocus() && (repeat || (!down && lastRepeat <= 0L))) {
      val data = com.facebook.react.bridge.Arguments.createMap().apply {
        putString("eventType", type)
        putInt("eventKeyAction", event.action)
        putInt("repeatCount", event.repeatCount)
        if (repeat) putBoolean("mediaSeekRepeat", true)
      }
      if (context != null) {
        if (repeat) velaMediaSeekRepeats.put(key, event.eventTime)
        context.emitDeviceEvent("velaAndroidTVKey", data)
      }
    }
    return true
  }

  private val velaNavigationPresses = android.util.SparseLongArray()

  private fun dispatchVelaNavigationKey(event: android.view.KeyEvent, type: String): Boolean {
    val context = reactHost?.currentReactContext ?: return false
    val key = event.keyCode
    val finder = com.facebook.react.uimanager.util.ReactFindViewUtil
    val captures = hasWindowFocus() && finder.findView(window.decorView, "vela-disc-transport") != null
    val down = event.action == android.view.KeyEvent.ACTION_DOWN
    if (down && event.repeatCount == 0) {
      velaNavigationPresses.delete(key)
      if (captures) velaNavigationPresses.put(key, event.downTime)
    }
    val consumed = velaNavigationPresses.get(key, -1L) == event.downTime
    if (!down) velaNavigationPresses.delete(key)
    // A route that became active halfway through a press must not receive its release.
    if (!event.isCanceled && hasWindowFocus() && (!captures || consumed)) {
      val data = com.facebook.react.bridge.Arguments.createMap().apply {
        putString("eventType", type)
        putInt("eventKeyAction", event.action)
        putInt("repeatCount", event.repeatCount)
        val focused = currentFocus
        putString("focus", if (focused == null) "none" else (focused.getTag(com.facebook.react.R.id.react_test_id) as? String) ?: "")
      }
      context.emitDeviceEvent("velaAndroidTVKey", data)
    }
    return consumed
  }

  private fun isVelaSearchKey(keyCode: Int): Boolean = when (keyCode) {
    android.view.KeyEvent.KEYCODE_SEARCH, android.view.KeyEvent.KEYCODE_VOICE_ASSIST,
    android.view.KeyEvent.KEYCODE_ASSIST -> true
    else -> false
  }

  private fun dispatchVelaSearchKey(event: android.view.KeyEvent): Boolean {
    if (!isVelaSearchKey(event.keyCode) || !isVelaTelevision()) return false
    val context = reactHost?.currentReactContext ?: return false
    if (event.action == android.view.KeyEvent.ACTION_UP && !event.isCanceled) {
      val payload = com.facebook.react.bridge.Arguments.createMap().apply {
        putString("eventType", "search")
        putInt("eventKeyAction", event.action)
      }
      context.emitDeviceEvent("velaAndroidTVKey", payload)
    }
    return true
  }

  // A React Native Modal owns its own window and can outlive a route change.
  // Consume the whole Search press while the dialog owns focus.
  private fun consumesDialogKey(keyCode: Int): Boolean =
    isVelaSearchKey(keyCode) && isVelaTelevision()

  override fun onDialogKeyDown(keyCode: Int, event: android.view.KeyEvent): Boolean =
    consumesDialogKey(keyCode) || super.onDialogKeyDown(keyCode, event)

  override fun onDialogKeyUp(keyCode: Int, event: android.view.KeyEvent): Boolean =
    consumesDialogKey(keyCode) || super.onDialogKeyUp(keyCode, event)

  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    if (event.action == android.view.KeyEvent.ACTION_DOWN || event.action == android.view.KeyEvent.ACTION_UP) {
      if (dispatchVelaSearchKey(event)) return true
      val type = when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_DPAD_UP -> "up"
        android.view.KeyEvent.KEYCODE_DPAD_DOWN -> "down"
        android.view.KeyEvent.KEYCODE_DPAD_LEFT -> "left"
        android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
        android.view.KeyEvent.KEYCODE_DPAD_CENTER, android.view.KeyEvent.KEYCODE_ENTER,
        android.view.KeyEvent.KEYCODE_NUMPAD_ENTER -> "select"
        android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, android.view.KeyEvent.KEYCODE_HEADSETHOOK -> "playPause"
        android.view.KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
        android.view.KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
        android.view.KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
        android.view.KeyEvent.KEYCODE_MENU -> "discMenu"
        android.view.KeyEvent.KEYCODE_MEDIA_TOP_MENU -> "topMenu"
        android.view.KeyEvent.KEYCODE_PROG_RED -> "red"
        android.view.KeyEvent.KEYCODE_PROG_GREEN -> "green"
        android.view.KeyEvent.KEYCODE_PROG_YELLOW -> "yellow"
        android.view.KeyEvent.KEYCODE_PROG_BLUE -> "blue"
        in android.view.KeyEvent.KEYCODE_0..android.view.KeyEvent.KEYCODE_9 ->
          (event.keyCode - android.view.KeyEvent.KEYCODE_0).toString()
        in android.view.KeyEvent.KEYCODE_NUMPAD_0..android.view.KeyEvent.KEYCODE_NUMPAD_9 ->
          (event.keyCode - android.view.KeyEvent.KEYCODE_NUMPAD_0).toString()
        android.view.KeyEvent.KEYCODE_MEDIA_REWIND, android.view.KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD -> "rewind"
        android.view.KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, android.view.KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD -> "fastForward"
        android.view.KeyEvent.KEYCODE_CHANNEL_UP -> "channelUp"
        android.view.KeyEvent.KEYCODE_CHANNEL_DOWN -> "channelDown"
        else -> null
      }
      if (!isVelaTelevision()) {
        when (type) {
          "up", "down", "left", "right", "select" ->
            return dispatchVelaNavigationKey(event, type) || super.dispatchKeyEvent(event)
        }
        return super.dispatchKeyEvent(event)
      }
      if (type != null) {${traceNavigation ? `
        if (type == "up" || type == "down" || type == "left" || type == "right") velaRecordNavigation(event, type)` : ''}
        // Next/Previous stay with the session's track controls.
        when (type) {
          "playPause", "play", "pause", "stop", "rewind", "fastForward" ->
            return dispatchVelaMediaKey(event, type) || super.dispatchKeyEvent(event)
        }
        val focused = currentFocus
        // Keep Vela's directional navigation out of the input method's key path.
        if (type in listOf("up", "down", "left", "right", "select") && velaIsKeyboardVisible())
          return super.dispatchKeyEvent(event)
        // D-pad focus is distinct from editing. Enter from a physical keyboard still submits.
        if (event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_CENTER
          && focused is com.facebook.react.views.textinput.ReactEditText
          && focused.isEnabled && focused.showSoftInputOnFocus) {
          if (event.action == android.view.KeyEvent.ACTION_UP) focused.showKeyboard()
          return true
        }
        if (event.action == android.view.KeyEvent.ACTION_DOWN && velaRestoreFocus(focused)) return true
        // A press moves from where focus is on screen: a control focused as its row was drawn may not be
        // there yet (it is brought on screen before the next frame), and the scroll would jump past it.
        if (event.action == android.view.KeyEvent.ACTION_DOWN && (type == "up" || type == "down") && focused != null
          && velaScrollAround(focused, android.view.View.FOCUS_DOWN) != null && focused.width > 0 && focused.height > 0) {
          focused.requestRectangleOnScreen(android.graphics.Rect(0, 0, focused.width, focused.height), true)
        }
        val lazyDirection = when (type) {
          "down" -> android.view.View.FOCUS_DOWN
          "right" -> android.view.View.FOCUS_RIGHT
          else -> null
        }
        if (event.action == android.view.KeyEvent.ACTION_DOWN && (lazyDirection == null || lazyDirection != velaHeldDirection)) velaHeldPresses = 0
        val heroDirection = when (type) {
          "left" -> android.view.View.FOCUS_LEFT
          "right" -> android.view.View.FOCUS_RIGHT
          else -> null
        }
        val hero = heroDirection != null && isVelaHeroButton(focused)
        val next = if (hero && event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          focused?.focusSearch(heroDirection!!)
        } else null
        val withinHero = next !== focused && isVelaHeroButton(next)
        val keyDown = event.action == android.view.KeyEvent.ACTION_DOWN
        val directional = type == "up" || type == "down" || type == "left" || type == "right"
        val observesQuiet = directional &&
          focused?.getTag(com.facebook.react.R.id.view_tag_native_id) == "vela-direction-quiet"
        val directionSequence = if (observesQuiet && keyDown) {
          window.decorView.removeCallbacks(velaDirectionQuiet)
          ++velaDirectionSequence
        } else null
        if (observesQuiet && !keyDown) {
          window.decorView.removeCallbacks(velaDirectionQuiet)
          val held = event.eventTime - event.downTime >= 300
          window.decorView.postDelayed(velaDirectionQuiet, if (held) 0L else 160L)
        }
        val grid = if (keyDown) velaGrid(focused) else null
        val gridIntent = grid != null && focused != null && isVelaIntentKey(focused, grid, type)
        if (keyDown) velaIntentAnchor = if (gridIntent && focused != null) java.lang.ref.WeakReference(focused) else null
        val gridEnd = !gridIntent && grid != null && focused != null && isVelaIntentEnd(focused, grid, type)
        val gridHeld = type == "down" && grid != null && isVelaGridHeld(focused, grid)
        val data = com.facebook.react.bridge.Arguments.createMap().apply {
          putString("eventType", type)
          putInt("eventKeyAction", event.action)
          // What has native focus as the press arrives: the testID of the focused view, "" for a
          // view without one, "none" when nothing is focused. The player acts on presses that no
          // control will take (the picture is focused) without trusting a re-rendered flag.
          putInt("repeatCount", event.repeatCount)
          if (directionSequence != null) putInt("directionSequence", directionSequence)
          if (hero && focused != null) putInt("heroTag", focused.id)
          putBoolean("withinHero", withinHero)
          // A Down can move natively as a batch mounts while the grid still owes earlier presses.
          // Report its source so the shared queue can advance the eventual destination as well.
          if (grid != null && focused != null) putInt("focusTag", focused.id)
          if (gridHeld) putBoolean("gridHeld", true)
          if (gridIntent) putBoolean("gridIntent", true)
          if (gridEnd && event.repeatCount == 0) putBoolean("gridExit", true)
          putString("focus", if (focused == null) "none" else (focused.getTag(com.facebook.react.R.id.react_test_id) as? String) ?: "")
        }
        reactHost?.currentReactContext?.emitDeviceEvent("velaAndroidTVKey", data)
        if (hero) {
          if (withinHero && focused != null) {
            velaArmFocusMove(focused, type)
            next?.requestFocus(heroDirection!!)
          }
          return true
        }
        if (gridHeld || gridIntent || gridEnd) return true
        if (lazyDirection != null && event.action == android.view.KeyEvent.ACTION_DOWN) {
          if (velaHeldPresses > 0 && focused === velaHeldOn?.get()) {
            velaHeldPresses = minOf(velaHeldPresses + 1, 3)
            velaReplayHeld()
            return true
          }
          if (velaLazyWaits(focused, lazyDirection)) {
            velaHeldPresses = 1
            velaHeldDirection = lazyDirection
            velaHeldOn = java.lang.ref.WeakReference(focused!!)
            velaAskedOn = velaHeldOn
            velaAskToDraw(lazyDirection)
            velaReplayHeld()
            return true
          }
          velaHeldPresses = 0
        }
        if (directional && keyDown && focused != null) velaArmFocusMove(focused, type)
      }
    }
    return super.dispatchKeyEvent(event)
  }
`;
    mod.modResults.contents = mod.modResults.contents.replace('class MainActivity : ReactActivity() {', 'class MainActivity : ReactActivity() {\n' + code);
    const superCreate = /^(\s*)super\.onCreate\([^)]*\)\s*$/m;
    if (!superCreate.test(mod.modResults.contents)) throw new Error('MainActivity.onCreate has no super.onCreate call');
    const openingFocus = `    if (isVelaTelevision()) {
      window.decorView.viewTreeObserver.addOnGlobalFocusChangeListener { previous, focused ->
        velaReportFocusMove(previous, focused)
        velaNoteFocus(focused)
        if (focused !== velaIntentAnchor?.get()) velaIntentAnchor = null
        velaRevealGridCard(focused)
      }
      window.decorView.viewTreeObserver.addOnGlobalLayoutListener { velaReplayHeld() }
    }
    // A physical keyboard can make Android focus the first button as the tree mounts.
    if (!isVelaTelevision()) {
      findViewById<android.view.ViewGroup>(android.R.id.content)?.apply {
        isFocusableInTouchMode = true
        requestFocus()
      }
    }`;
    mod.modResults.contents = mod.modResults.contents.replace(superCreate, match => `${match}\n${openingFocus}`);
    return mod;
  });
};
