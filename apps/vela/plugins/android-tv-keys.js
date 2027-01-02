// React Native's bridgeless Android surface does not reliably forward hardware presses to
// useTVEventHandler. Capture at the activity, before native focus consumes the arrows, and
// leave normal dispatch intact for navigation and unclaimed media keys. Phone remote apps send
// the same D-pad and media keys as the remote; Enter, the numeric pad's Enter and the headset
// hook stand for select and play/pause, the skip keys for the ten-second steps.
const { withMainActivity } = require('expo/config-plugins');
const nativeFocusOutline = require('./android-native-focus-outline');
const focusAwareClipping = require('./android-focus-aware-clipping');
const homeScroll = require('./android-home-scroll');

module.exports = function withAndroidTVKeys(config) {
  return withMainActivity(config, mod => {
    if (mod.modResults.language !== 'kt') throw new Error('Android TV keys require a Kotlin MainActivity');
    const marker = '  // Vela Android TV hardware events';
    if (mod.modResults.contents.includes(marker)) return mod;
    const traceNavigation = process.env.VELA_PERF_NAVIGATION === '1';
    const previewHttpTrace = process.env.VELA_PREVIEW_HTTP_TRACE === '1' && process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'
      ? require('./android-playback-http-trace') : '';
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
${nativeFocusOutline}
${focusAwareClipping}
${homeScroll}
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

  // A view that becomes focusable while nothing has focus is offered up to the window, which focuses it.
  // React Native's texts become so for an instant each time their content changes (the accessibility
  // helper it attaches), so a font arriving put focus on every text in turn: each scrolled its row and was
  // left behind as the row guide's remembered control. A text never takes a TV's focus.
  private class VelaRootFrame(context: android.content.Context) : android.widget.FrameLayout(context) {
    override fun focusableViewAvailable(view: android.view.View) {
      if (view !is com.facebook.react.uimanager.ReactCompoundView) super.focusableViewAvailable(view)
    }
  }

  override fun setContentView(view: android.view.View?) {
    if (view == null || !isVelaTelevision()) return super.setContentView(view)
    super.setContentView(VelaRootFrame(this).apply {
      addView(view, android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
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
  // packages/skin/src/render.tsx), whose native ID includes the drawn count. Android finds only drawn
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

  // The container a press goes to in the scroll, if the scroll's own arrow handling would reach it (it only
  // moves focus as far as its longest jump, and scrolls towards anything further).
  private fun velaReachedInScroll(scroll: android.view.ViewGroup, focused: android.view.View, direction: Int): android.view.View? {
    val next = android.view.FocusFinder.getInstance().findNextFocus(scroll, focused, direction)
    if (next !is android.view.ViewGroup || next === scroll || velaContains(next, focused)) return null
    val at = android.graphics.Rect()
    next.getDrawingRect(at)
    scroll.offsetDescendantRectToMyCoords(next, at)
    val y = direction == android.view.View.FOCUS_UP || direction == android.view.View.FOCUS_DOWN
    val size = if (y) scroll.height else scroll.width
    val start = if (y) scroll.scrollY else scroll.scrollX
    val jump = size / 2
    return next.takeIf { (if (y) at.bottom else at.right) + jump >= start && (if (y) at.top else at.left) - jump <= start + size }
  }

  // At the end of a row Android looks for any control further that way, however high: Right after the last
  // card went to a page's close button. Sideways, a row is left only for something beside it.
  private fun velaLeavesRow(view: android.view.View, direction: Int): Boolean {
    val row = velaScrollAround(view, android.view.View.FOCUS_RIGHT) ?: return false
    val next = view.focusSearch(direction)
    if (next == null || next === view) return false
    var parent = next.parent
    while (parent is android.view.View) {
      if (parent === row) return false
      parent = parent.parent
    }
    val from = IntArray(2)
    val to = IntArray(2)
    row.getLocationInWindow(from)
    next.getLocationInWindow(to)
    return to[1] >= from[1] + row.height || to[1] + next.height <= from[1]
  }

  // The start (top, or left) of each shown spacer in the scroll, in its coordinates.
  private fun velaSpacers(scroll: android.view.ViewGroup, prefix: String, view: android.view.View, y: Boolean,
    out: MutableList<Pair<Int, android.view.View>>) {
    val marker = view.getTag(com.facebook.react.R.id.view_tag_native_id) as? String
    if (view !== scroll && marker?.startsWith(prefix) == true && view.isShown) {
      val rect = android.graphics.Rect()
      view.getDrawingRect(rect)
      scroll.offsetDescendantRectToMyCoords(view, rect)
      out.add((if (y) rect.top else rect.left) to view)
    }
    if (view is android.view.ViewGroup && (view === scroll || !(y && view is android.widget.HorizontalScrollView))) {
      for (i in 0 until view.childCount) velaSpacers(scroll, prefix, view.getChildAt(i), y, out)
    }
  }

  private fun velaBlockingSpacer(focused: android.view.View?, direction: Int): android.view.View? {
    if (focused == null) return null
    val scroll = velaScrollAround(focused, direction) as? android.view.ViewGroup ?: return null
    val y = direction == android.view.View.FOCUS_DOWN
    val starts = mutableListOf<Pair<Int, android.view.View>>()
    velaSpacers(scroll, if (y) "vela-lazy-rest-y:" else "vela-lazy-rest-x:", scroll, y, starts)
    if (starts.isEmpty()) return null
    val from = android.graphics.Rect()
    focused.getDrawingRect(from)
    scroll.offsetDescendantRectToMyCoords(focused, from)
    // Only a spacer past the focused control holds what a press from it moves to.
    val spacer = starts.filter { it.first >= (if (y) from.bottom else from.right) }.minByOrNull { it.first } ?: return null
    // As the scroll's own arrow handling finds it: within the scroll.
    val next = android.view.FocusFinder.getInstance().findNextFocus(scroll, focused, direction)
    if (next == null || next === scroll) return spacer.second
    val at = android.graphics.Rect()
    next.getDrawingRect(at)
    scroll.offsetDescendantRectToMyCoords(next, at)
    return if ((if (y) at.top else at.left) >= spacer.first) spacer.second else null
  }

  private var velaAskedOn: java.lang.ref.WeakReference<android.view.View>? = null
  private var velaAskedSpacer: Pair<Int, String>? = null
  private var velaReplayPosted = false

  // Ask once for the exact spacer and count. After that count advances, the same held press
  // can ask again if the added slot still exposes no focusable control.
  private fun velaAskToDraw(focused: android.view.View, spacer: android.view.View) {
    val marker = spacer.getTag(com.facebook.react.R.id.view_tag_native_id) as? String ?: return
    val count = marker.substringAfterLast(':').toIntOrNull() ?: return
    val request = spacer.id to marker
    if (velaAskedOn?.get() === focused && velaAskedSpacer == request) return
    velaAskedOn = java.lang.ref.WeakReference(focused)
    velaAskedSpacer = request
    val data = com.facebook.react.bridge.Arguments.createMap().apply {
      putString("axis", if (velaHeldDirection == android.view.View.FOCUS_DOWN) "y" else "x")
      putInt("spacerTag", spacer.id)
      putInt("count", count)
    }
    reactHost?.currentReactContext?.emitDeviceEvent("velaLazyHeld", data)
  }

  private fun velaReplayHeld() {
    if (velaHeldPresses == 0) return
    val focused = currentFocus
    if (focused == null || focused !== velaHeldOn?.get()) {
      velaHeldPresses = 0
      return
    }
    if (velaHeldDirection == android.view.View.FOCUS_DOWN) velaExposeFocusNeighbours(focused)
    val spacer = velaBlockingSpacer(focused, velaHeldDirection)
    if (spacer != null) {
      velaAskToDraw(focused, spacer)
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
    if (!app.ether.vela.player.WindowFocus.move(focused, next, velaHeldDirection)) {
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
    val within = when (velaGridStep(grid, type)) {
      "up" -> index >= columns
      "down" -> more || index / columns < (total - 1) / columns
      "backward" -> index % columns > 0
      "forward" -> index + 1 < total && (index + 1) % columns != 0
      else -> return false
    }
    return within || velaIntentAnchor?.get() === focused
  }

  // An intent grid lays its columns out from its start edge (packages/skin/src/render-repeat.tsx), so in
  // a right-to-left layout column 0 is on the right. Left and Right resolve against the grid's own layout
  // direction into a step along its rows; the key event reports the same direction (gridRtl) so the
  // shared grid steps the way this reserved it.
  private fun velaGridRtl(grid: android.view.View): Boolean =
    grid.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL

  private fun velaGridStep(grid: android.view.View, type: String): String = when (type) {
    "left" -> if (velaGridRtl(grid)) "forward" else "backward"
    "right" -> if (velaGridRtl(grid)) "backward" else "forward"
    else -> type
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

  private data class VelaLibraryOrigin(val index: Int, val columns: Int, val total: Int, val rtl: Boolean, val strip: Boolean)
  private data class VelaDirectionPress(val id: Int, val origin: VelaLibraryOrigin?)
  private val velaDirectionPresses = mutableMapOf<Pair<Int, Int>, VelaDirectionPress>()
  private var velaDirectionPressId = 0

  private fun velaLibraryOrigin(focused: android.view.View, grid: android.view.View): VelaLibraryOrigin? {
    val bounds = (grid.getTag(com.facebook.react.R.id.view_tag_native_id) as? String)?.split(":") ?: return null
    if (bounds.size !in 4..5 || bounds[0] != "vela-grid-intent") return null
    val columns = bounds[1].toIntOrNull() ?: return null
    val total = bounds[2].toIntOrNull() ?: return null
    val index = velaIntentIndex(focused, grid) ?: return null
    if (columns <= 0 || index !in 0 until total) return null
    return VelaLibraryOrigin(index, columns, total, velaGridRtl(grid), bounds.getOrNull(4) == "1")
  }

  // Keep platform focus search out of the strip. The shared rule decides whether to enter
  // from the press's original card, including when native is currently holding a repeat there.
  private fun isVelaIntentEnd(origin: VelaLibraryOrigin?, grid: android.view.View, type: String): Boolean {
    if (origin == null || !origin.strip || velaGridStep(grid, type) != "forward") return false
    return origin.index + 1 == origin.total || (origin.index + 1) % origin.columns == 0
  }

  private fun velaDirectionFact(event: android.view.KeyEvent, type: String, origin: VelaLibraryOrigin?): com.facebook.react.bridge.WritableMap? {
    val key = event.deviceId to event.keyCode
    val down = event.action == android.view.KeyEvent.ACTION_DOWN
    val began = down && event.repeatCount == 0 && !event.isCanceled
    val press = when {
      began -> VelaDirectionPress(++velaDirectionPressId, origin).also { velaDirectionPresses[key] = it }
      !down || event.isCanceled -> velaDirectionPresses.remove(key)
      else -> velaDirectionPresses[key]
    } ?: return null
    return com.facebook.react.bridge.Arguments.createMap().apply {
      putInt("id", press.id)
      putString("direction", type)
      putString("phase", when {
        event.isCanceled -> "cancelled"
        began -> "began"
        down -> "repeat"
        else -> "ended"
      })
      press.origin?.let { from ->
        putMap("origin", com.facebook.react.bridge.Arguments.createMap().apply {
          putInt("index", from.index)
          putInt("columns", from.columns)
          putInt("total", from.total)
          putBoolean("rtl", from.rtl)
        })
      }
    }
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

  private fun noteVelaNativeRemoteActivity(event: android.view.KeyEvent) {
    if (!event.isCanceled && hasWindowFocus() &&
      (event.action == android.view.KeyEvent.ACTION_UP ||
        event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0)) {
      reactHost?.currentReactContext?.emitDeviceEvent("velaAndroidTVActivity", null)
    }
  }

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

  private val velaGuidePresses = android.util.SparseLongArray()
  private var velaListSelectDown = false

  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    if (event.action == android.view.KeyEvent.ACTION_DOWN || event.action == android.view.KeyEvent.ACTION_UP) {
      if (app.ether.vela.guide.VelaGuideView.takesSpentPress(event)) return true
      if (velaDispatchHomeScroll(event)) return true
      if (event.keyCode == android.view.KeyEvent.KEYCODE_BACK ||
          event.keyCode == android.view.KeyEvent.KEYCODE_ESCAPE) {
        // A list can keep this press to itself; the page must still hear that somebody is there.
        if (isVelaTelevision()) noteVelaNativeRemoteActivity(event)
        val guide = currentFocus as? app.ether.vela.guide.VelaGuideView
        if (guide?.handleGuideBack(event) == true) return true
        if (guide == null && app.ether.vela.guide.VelaGuideView.handleHeldBack(event)) return true
      }
      val listSelect = event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_CENTER ||
          event.keyCode == android.view.KeyEvent.KEYCODE_ENTER ||
          event.keyCode == android.view.KeyEvent.KEYCODE_NUMPAD_ENTER
      val releaseListSelect = listSelect && event.action == android.view.KeyEvent.ACTION_UP && velaListSelectDown
      if (releaseListSelect) velaListSelectDown = false
      var listOwner = currentFocus
      while (listOwner != null) {
        if (listOwner is app.ether.vela.list.VelaListView) {
          if (listOwner.handleListKey(event)) {
            if (listSelect && event.action == android.view.KeyEvent.ACTION_DOWN) velaListSelectDown = true
            return true
          }
          if (event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_UP ||
              event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_DOWN ||
              event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_LEFT ||
              event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_RIGHT) return super.dispatchKeyEvent(event)
          break
        }
        listOwner = listOwner.parent as? android.view.View
      }
      // The down can close its list synchronously. Its up still belongs to the old selection.
      if (releaseListSelect || (listSelect && velaListSelectDown && event.repeatCount > 0)) return true
      if (dispatchVelaSearchKey(event)) return true
      app.ether.vela.player.PlaybackControls.observeKey(window.decorView, event)
      if ((currentFocus as? app.ether.vela.player.PlaybackControls.KeyOwner)?.ownsKeys == true) {
        when (event.keyCode) {
          android.view.KeyEvent.KEYCODE_DPAD_UP, android.view.KeyEvent.KEYCODE_DPAD_DOWN,
          android.view.KeyEvent.KEYCODE_DPAD_LEFT, android.view.KeyEvent.KEYCODE_DPAD_RIGHT,
          android.view.KeyEvent.KEYCODE_DPAD_CENTER, android.view.KeyEvent.KEYCODE_ENTER,
          android.view.KeyEvent.KEYCODE_NUMPAD_ENTER -> {
            if (event.action == android.view.KeyEvent.ACTION_DOWN)
              app.ether.vela.player.PlaybackControls.noteKey(event.eventTime)
            return super.dispatchKeyEvent(event)
          }
        }
      }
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
      // A native collection owns D-pad and select while one of its cards has focus.
      // Media keys and Back keep their existing dispatch paths.
      if (currentFocus?.getTag(com.facebook.react.R.id.view_tag_native_id) == "vela-native-collection-card" &&
        (type == "up" || type == "down" || type == "left" || type == "right" || type == "select" || type == "discMenu")) {
        noteVelaNativeRemoteActivity(event)
        return super.dispatchKeyEvent(event)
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
        // The guide owns these presses on the UI thread. Even if Select or Up has
        // moved focus, don't deliver the remainder of that press to another control.
        when (type) {
          "up", "down", "left", "right", "select", "discMenu" -> {
            val key = event.keyCode
            val guide = focused as? app.ether.vela.guide.VelaGuideView
            val down = event.action == android.view.KeyEvent.ACTION_DOWN
            if (down && event.repeatCount == 0) {
              velaGuidePresses.delete(key)
              if (guide?.hasGuideFocus() == true) velaGuidePresses.put(key, event.downTime)
            }
            val owned = velaGuidePresses.get(key, -1L) == event.downTime
            if (!down) velaGuidePresses.delete(key)
            if (guide?.hasGuideFocus() == true) {
              noteVelaNativeRemoteActivity(event)
              super.dispatchKeyEvent(event)
              return true
            }
            if (owned) {
              noteVelaNativeRemoteActivity(event)
              return true
            }
          }
        }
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
        // With no focus anywhere a press has nothing to move from, and Android can keep handing focus to a
        // guide whose remembered control is on a hidden page. The press shows where focus is instead.
        if (event.action == android.view.KeyEvent.ACTION_DOWN && focused == null
          && type in listOf("up", "down", "left", "right", "select")
          && app.ether.vela.player.WindowFocus.revive(window.decorView)) return true
        // A press moves from where focus is on screen: a control focused as its row was drawn may not be
        // there yet (it is brought on screen before the next frame), and the scroll would jump past it.
        if (event.action == android.view.KeyEvent.ACTION_DOWN && (type == "up" || type == "down") && focused != null) {
          val scroll = velaScrollAround(focused, android.view.View.FOCUS_DOWN)
          if (scroll != null) {
            // Repeated focus moves already animate their reveal. Only recover an
            // entirely hidden Home card so moving shelves can finish each frame.
            val moveImmediately = !velaHomeScroll(scroll) || !focused.getGlobalVisibleRect(android.graphics.Rect())
            if (moveImmediately && focused.width > 0 && focused.height > 0) {
              focused.requestRectangleOnScreen(android.graphics.Rect(0, 0, focused.width, focused.height), true)
            }
            velaExposeFocusNeighbours(focused)
          }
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
        val origin = if (directional && grid != null && focused != null) velaLibraryOrigin(focused, grid) else null
        val gridEnd = !gridIntent && grid != null && isVelaIntentEnd(origin, grid, type)
        val press = if (directional) velaDirectionFact(event, type, origin) else null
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
          // Only an intent grid's rows step in its layout direction; a rail reserves and steps by the key.
          if (gridIntent && grid != null && velaGridRtl(grid) &&
            (grid.getTag(com.facebook.react.R.id.view_tag_native_id) as? String)?.startsWith("vela-grid-intent:") == true)
            putBoolean("gridRtl", true)
          if (gridEnd) putBoolean("gridExit", true)
          if (press != null) putMap("directionPress", press)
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
          val spacer = velaBlockingSpacer(focused, lazyDirection)
          if (focused != null && spacer != null) {
            velaHeldPresses = 1
            velaHeldDirection = lazyDirection
            velaHeldOn = java.lang.ref.WeakReference(focused)
            velaAskedOn = null
            velaAskToDraw(focused, spacer)
            velaReplayHeld()
            return true
          }
          velaHeldPresses = 0
        }
        if (keyDown && focused != null && heroDirection != null && velaLeavesRow(focused, heroDirection)) return true
        if (keyDown && focused != null && type == "down") {
          val scroll = velaScrollAround(focused, android.view.View.FOCUS_DOWN) as? android.view.ViewGroup
          if (scroll != null && velaHomeScroll(scroll)) {
            val next = android.view.FocusFinder.getInstance().findNextFocus(scroll, focused, android.view.View.FOCUS_DOWN)
            // A paging boundary has no destination yet. Keep the last visible
            // shelf in place instead of letting ScrollView scroll onto the spacer.
            if (next == null || next === scroll) return true
          }
        }
        if (directional && keyDown && focused != null) {
          velaArmFocusMove(focused, type)
          val direction = when (type) {
            "up" -> android.view.View.FOCUS_UP
            "down" -> android.view.View.FOCUS_DOWN
            "left" -> android.view.View.FOCUS_LEFT
            else -> android.view.View.FOCUS_RIGHT
          }
          val scroll = velaScrollAround(focused,
            if (type == "up" || type == "down") android.view.View.FOCUS_DOWN else android.view.View.FOCUS_RIGHT) as? android.view.ViewGroup
          val reached = if (scroll != null) velaReachedInScroll(scroll, focused, direction) else null
          val handled = super.dispatchKeyEvent(event)
          if (focused is android.widget.EditText) return handled
          // A scroll consumes a press without moving focus when what lies that way is far off. A guide in
          // reach that left focus where it was is entered here.
          if (scroll != null && reached == null) return handled
          return app.ether.vela.player.WindowFocus.follow(focused, direction)
            || app.ether.vela.player.WindowFocus.enter(focused, direction, reached) || handled
        }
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
        velaHandoffOutline(previous, false)
        velaHandoffOutline(focused, true)
        velaReportFocusMove(previous, focused)
        velaNoteFocus(focused)
        if (focused !== velaIntentAnchor?.get()) velaIntentAnchor = null
        velaRevealGridCard(focused)
      }
      window.decorView.viewTreeObserver.addOnGlobalLayoutListener {
        velaHandoffOutline(currentFocus, true)
        velaReplayHeld()
      }
      window.decorView.viewTreeObserver.addOnPreDrawListener { velaFinishOutlineHandoffs() }
    }
    // A physical keyboard can make Android focus the first button as the tree mounts.
    if (!isVelaTelevision()) {
      findViewById<android.view.ViewGroup>(android.R.id.content)?.apply {
        isFocusableInTouchMode = true
        requestFocus()
      }
    }`;
    mod.modResults.contents = mod.modResults.contents.replace(superCreate, match => `${previewHttpTrace}${match}\n${openingFocus}`);
    return mod;
  });
};
