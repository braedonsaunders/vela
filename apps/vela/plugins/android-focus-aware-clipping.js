// The scroll container opts in with a neighbour count supplied by the skin. Use RN's logical
// child list to expose the clipped destinations before Android runs its normal focus search.
module.exports = `
  private fun velaHomeScroll(view: android.view.View): Boolean =
    (view.getTag(com.facebook.react.R.id.view_tag_native_id) as? String)?.startsWith("vela-focus-clip:") == true

  private val velaClippedChildren = com.facebook.react.views.view.ReactViewManager()

  private fun velaExposeFocusNeighbours(focused: android.view.View?) {
    if (focused == null) return
    val scroll = velaScrollAround(focused, android.view.View.FOCUS_DOWN)
      as? com.facebook.react.views.scroll.ReactScrollView ?: return
    val marker = scroll.getTag(com.facebook.react.R.id.view_tag_native_id) as? String ?: return
    val prefix = "vela-focus-clip:"
    if (!marker.startsWith(prefix) || !scroll.removeClippedSubviews) return
    val neighbours = marker.substring(prefix.length).toIntOrNull()?.takeIf { it > 0 } ?: return
    val content = scroll.getChildAt(0) as? com.facebook.react.views.view.ReactViewGroup ?: return
    if (!content.removeClippedSubviews) return
    var child: android.view.View = focused
    while (child.parent !== content) child = child.parent as? android.view.View ?: return
    val count = velaClippedChildren.getChildCount(content)
    val index = (0 until count).firstOrNull { velaClippedChildren.getChildAt(content, it) === child } ?: return
    val retain = mutableSetOf<Int>()
    var needsAttachment = false
    for (step in intArrayOf(-1, 1)) {
      var remaining = neighbours
      var slot = index + step
      while (remaining > 0 && slot in 0 until count) {
        val candidate = velaClippedChildren.getChildAt(content, slot) ?: break
        val id = candidate.getTag(com.facebook.react.R.id.view_tag_native_id) as? String
        // The lazy spacer can accept the next Down even when that shelf has yet to mount.
        val spacer = id?.startsWith("vela-lazy-rest-y:") == true
        if (spacer || candidate.hasFocusable()) {
          retain.add(candidate.id)
          needsAttachment = needsAttachment || candidate.parent == null
          remaining--
        }
        slot += step
      }
    }
    if (needsAttachment) scroll.updateClippingRect(retain)
  }
`;
