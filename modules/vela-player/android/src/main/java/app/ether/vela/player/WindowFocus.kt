package app.ether.vela.player

import android.view.View
import android.view.ViewGroup
import java.lang.ref.WeakReference

/** Finds focus a place when a route or a press finds none. The app's activity calls [revive]. */
object WindowFocus {
  /** The route scope last entered: where a press that finds no focus looks for some. */
  private var route: WeakReference<View>? = null

  private fun contains(scope: View, view: View): Boolean {
    var current: View? = view
    while (current != null) {
      if (current === scope) return true
      val parent = current.parent as? ViewGroup ?: return false
      // Clipped children can still have a parent reference during removal.
      if (parent.indexOfChild(current) < 0) return false
      current = parent
    }
    return false
  }

  private fun available(view: View, root: View): Boolean =
    view.isAttachedToWindow && view.isShown && contains(root, view)

  private fun eligible(view: View, root: View): Boolean {
    if (!available(view, root)) return false
    var current: View? = view
    while (current != null) {
      if (current.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS) return false
      if (current === root) return true
      current = current.parent as? View
    }
    return false
  }

  /** The first control under [view], in drawing order, that takes focus. A focus guide lists only itself as
   * focusable and answers for a remembered control even when that one is on a hidden page, so the views are
   * walked here, children before the containers around them. */
  private fun focusWithin(view: View, root: View, focused: () -> Boolean): Boolean {
    if (view.visibility != View.VISIBLE ||
      view.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS) return false
    if (view is ViewGroup) {
      if (view.descendantFocusability == ViewGroup.FOCUS_BLOCK_DESCENDANTS) return false
      for (index in 0 until view.childCount) if (focusWithin(view.getChildAt(index), root, focused)) return true
    }
    return view.isFocusable && view.isEnabled && view.width > 0 && view.height > 0 &&
      eligible(view, root) && view.requestFocus() && focused()
  }

  /** A press found no focus anywhere in [window]: give it to the route on show, or to the first control on
   * screen where no route was entered yet (the start pages: sign-in, or a server that does not answer).
   * False where there is none to give. */
  fun revive(window: View): Boolean {
    val root = window.rootView
    if (!window.hasWindowFocus() || root.findFocus() != null) return false
    route?.get()?.takeIf { it.isAttachedToWindow && it.rootView === root }?.let { recover(it, null, true) }
    fun hasFocus() = root.findFocus()?.let { it.isFocusable && available(it, root) } == true
    return hasFocus() || focusWithin(root, root, ::hasFocus)
  }

  /** A press in [direction] left focus on [from], or put it on a control that isn't shown. A focus guide
   * reports success for its remembered control even when that one can no longer take focus, so every further
   * press does the same. Enter the guide, [next] or else what the press looks for, at its first control on
   * show instead. */
  @JvmOverloads
  fun enter(from: View, direction: Int, next: View? = null): Boolean {
    val root = from.rootView
    val current = root.findFocus()
    if (!from.hasWindowFocus() || !from.isAttachedToWindow) return false
    if (current != null && current !== from && current.isShown) return false
    val target = (next ?: from.focusSearch(direction)) as? ViewGroup ?: return false
    if (contains(target, from) || !eligible(target, root)) return false
    fun moved() = root.findFocus()?.let { it !== from && it.isFocusable && available(it, root) } == true
    for (index in 0 until target.childCount) if (focusWithin(target.getChildAt(index), root, ::moved)) return true
    return false
  }

  /** Move focus from [from] to [next], a control or a guide a press found. False where neither takes it. */
  fun move(from: View, next: View, direction: Int): Boolean {
    if (!next.requestFocus(direction)) return false
    val current = from.rootView.findFocus()
    return current != null && current !== from && current.isShown || enter(from, direction, next)
  }

  /** A press in [direction] from a control that names where it goes (nextFocusDown and the like). Android
   * passes over a named view that isn't focusable, and React Native TV leaves a focus guide so for good once
   * a focused control inside it was removed: Down from the bar over a page then found nothing. The named
   * guide still takes focus for its controls, so it is asked itself. */
  fun follow(from: View, direction: Int): Boolean {
    val id = when (direction) {
      View.FOCUS_UP -> from.nextFocusUpId
      View.FOCUS_DOWN -> from.nextFocusDownId
      View.FOCUS_LEFT -> from.nextFocusLeftId
      View.FOCUS_RIGHT -> from.nextFocusRightId
      else -> View.NO_ID
    }
    if (id == View.NO_ID || !from.hasWindowFocus()) return false
    val root = from.rootView
    if (root.findFocus() !== from) return false
    val named = root.findViewById<View>(id) ?: return false
    if (named.isFocusable || contains(named, from) || !eligible(named, root)) return false
    return move(from, named, direction)
  }

  /** Give the route [scope] focus where none is on show. Once the page before it has [settled] behind it, a
   * control kept on that hidden page no longer counts: every press would go to it. */
  internal fun recover(scope: View, preferred: View?, settled: Boolean) {
    route = WeakReference(scope)
    val root = scope.rootView
    if (!scope.hasWindowFocus() || !eligible(scope, root)) return
    fun hasFocus() = root.findFocus()?.let { it.isFocusable && if (settled) eligible(it, root) else available(it, root) } == true
    if (hasFocus()) return
    if (preferred != null && contains(scope, preferred) && eligible(preferred, root)) {
      preferred.requestFocus()
      if (hasFocus()) return
    }
    // The boundary's native guide can enter its remembered child. If that child has
    // since become hidden or detached, try the focusable controls still in the route.
    if (scope is ViewGroup) scope.requestFocus()
    if (hasFocus()) return
    if (scope is ViewGroup) {
      for (index in 0 until scope.childCount) if (focusWithin(scope.getChildAt(index), root, ::hasFocus)) return
    }
  }

  /** Move focus outside a player that is about to remove its native picture. */
  internal fun relinquish(player: View) {
    if (!player.hasFocus() || !player.hasWindowFocus()) return
    val root = player.rootView
    val old = root.findFocus() ?: return
    if (!contains(player, old)) return
    for (target in root.getFocusables(View.FOCUS_FORWARD)) {
      if (target === root || contains(player, target) || !eligible(target, root)) continue
      if (!target.requestFocus()) continue
      val focused = root.findFocus()
      if (focused != null && !contains(player, focused) && eligible(focused, root)) return
    }
  }
}
