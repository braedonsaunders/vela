#if os(tvOS)
import React
import UIKit

enum ControlsFocus {
    /// When the hidden picture's button goes, the focus engine moves to the first control on the screen, the back
    /// arrow, and then refuses another control's own request. The React root contains both, so it is asked instead.
    static func request(_ target: UIView) {
        guard !target.isFocused else { return }
        var ancestor = target.superview
        while let view = ancestor {
            if let root = view as? RCTSurfaceHostingProxyRootView {
                root.reactPreferredFocusEnvironments = nil
                root.reactPreferredFocusedView = target
                root.setNeedsFocusUpdate()
                root.updateFocusIfNeeded()
                if root.reactPreferredFocusedView === target { root.reactPreferredFocusedView = nil }
                break
            }
            ancestor = view.superview
        }
        guard !target.isFocused, let system = UIFocusSystem.focusSystem(for: target) else { return }
        system.requestFocusUpdate(to: target)
        system.updateFocusIfNeeded()
    }
}
#endif
