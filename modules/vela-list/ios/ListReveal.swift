import CoreGraphics

/// Centre a row when there is room and clamp the first and last rows to the scrollable bounds.
func listRevealOffset(row: CGRect, viewportHeight: CGFloat, contentHeight: CGFloat) -> CGFloat? {
    guard viewportHeight > 0, row.height > 0 else { return nil }
    return max(0, min(row.midY - viewportHeight / 2, contentHeight - viewportHeight))
}
