package app.ether.vela.guide

import android.graphics.Rect
import android.os.Bundle
import android.view.View
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.customview.widget.ExploreByTouchHelper

/** Virtual controls are keyed by channel/programme, so scrolling never retargets TalkBack focus. */
internal class GuideTouchAccessibility(
  view: View,
  private val visible: () -> List<Target>,
  private val scroll: (Int) -> Boolean,
  private val timeLabels: () -> Pair<String, String>,
) : ExploreByTouchHelper(view) {
  class Target(
    val channel: String,
    val item: String,
    val label: String,
    val bounds: Rect,
    val selected: Boolean = false,
    val click: (() -> Unit)? = null,
    val hold: (() -> Unit)? = null,
  )

  private data class Key(val channel: String, val item: String)
  private val ids = object : LinkedHashMap<Key, Int>(256, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Key, Int>?) = size > 1024
  }
  private val targets = LinkedHashMap<Int, Target>()
  private var nextId = 0
  private var dirty = true

  fun changed(notify: Boolean) {
    dirty = true
    if (notify) invalidateRoot()
  }

  private fun refresh() {
    if (!dirty) return
    dirty = false
    targets.clear()
    for (target in visible()) {
      val id = ids.getOrPut(Key(target.channel, target.item)) { nextId++ }
      targets[id] = target
    }
  }

  override fun getVisibleVirtualViews(virtualViewIds: MutableList<Int>) {
    refresh()
    virtualViewIds.addAll(targets.keys)
  }

  override fun getVirtualViewAt(x: Float, y: Float): Int {
    refresh()
    var hit = INVALID_ID
    for ((id, target) in targets) if (target.bounds.contains(x.toInt(), y.toInt())) hit = id
    return hit
  }

  override fun onPopulateNodeForVirtualView(virtualViewId: Int, node: AccessibilityNodeInfoCompat) {
    refresh()
    val target = targets[virtualViewId]
    // The framework can query a formerly focused node as it leaves the viewport.
    if (target == null) {
      node.contentDescription = ""
      node.setBoundsInParent(Rect())
      node.isFocusable = false
      return
    }
    node.className = if (target.click == null) "android.widget.TextView" else "android.widget.Button"
    node.contentDescription = target.label
    node.setBoundsInParent(target.bounds)
    node.isSelected = target.selected
    if (target.click != null) {
      node.isClickable = true
      node.addAction(AccessibilityNodeInfoCompat.ACTION_CLICK)
    }
    if (target.hold != null) {
      node.isLongClickable = true
      node.addAction(AccessibilityNodeInfoCompat.ACTION_LONG_CLICK)
    }
  }

  override fun onPerformActionForVirtualView(virtualViewId: Int, action: Int, arguments: Bundle?): Boolean {
    refresh()
    val target = targets[virtualViewId] ?: return false
    val callback = when (action) {
      AccessibilityNodeInfoCompat.ACTION_CLICK -> target.click
      AccessibilityNodeInfoCompat.ACTION_LONG_CLICK -> target.hold
      else -> null
    } ?: return false
    callback()
    return true
  }

  override fun onPopulateNodeForHost(node: AccessibilityNodeInfoCompat) {
    node.className = "android.widget.ScrollView"
    node.isScrollable = true
    for (action in scrollActions) node.addAction(action)
    val (earlier, later) = timeLabels()
    if (earlier.isNotEmpty()) node.addAction(AccessibilityNodeInfoCompat.AccessibilityActionCompat(EARLIER, earlier))
    if (later.isNotEmpty()) node.addAction(AccessibilityNodeInfoCompat.AccessibilityActionCompat(LATER, later))
  }

  override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean =
    scroll(action) || super.performAccessibilityAction(host, action, args)

  companion object {
    const val EARLIER = 0x0102ff01
    const val LATER = 0x0102ff02
    private val scrollActions = listOf(
      AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_FORWARD,
      AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_BACKWARD,
      AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_UP,
      AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_DOWN,
      AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_LEFT,
      AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_SCROLL_RIGHT,
    )
  }
}
