#if os(tvOS)
import ExpoModulesCore
import React
import UIKit

enum BrowseDirection: String {
    case up, down, left, right

    init?(event: String) {
        guard event.hasPrefix("long") else { return nil }
        self.init(rawValue: event.dropFirst(4).lowercased())
    }

    init?(press: UIPress) {
        switch press.key?.keyCode {
        case .keyboardUpArrow: self = .up; return
        case .keyboardDownArrow: self = .down; return
        case .keyboardLeftArrow: self = .left; return
        case .keyboardRightArrow: self = .right; return
        default: break
        }
        switch press.type {
        case .upArrow: self = .up
        case .downArrow: self = .down
        case .leftArrow: self = .left
        case .rightArrow: self = .right
        default: return nil
        }
    }

    var horizontal: Bool { self == .left || self == .right }
    var sign: CGFloat { self == .left || self == .up ? -1 : 1 }

    func edge(of rect: CGRect, ahead: Bool) -> CGFloat {
        let high = (sign > 0) == ahead
        if horizontal { return high ? rect.maxX : rect.minX }
        return high ? rect.maxY : rect.minY
    }

    func point(_ origin: CGPoint, advancing by: CGFloat) -> CGPoint {
        horizontal ? CGPoint(x: origin.x + by * sign, y: origin.y)
            : CGPoint(x: origin.x, y: origin.y + by * sign)
    }

    func axis(of point: CGPoint) -> CGFloat { horizontal ? point.x : point.y }

    func remaining(in scroll: UIScrollView) -> CGFloat {
        let inset = scroll.adjustedContentInset
        let origin = horizontal ? scroll.bounds.minX : scroll.bounds.minY
        let minimum = horizontal ? -inset.left : -inset.top
        let maximum = horizontal ? scroll.contentSize.width - scroll.bounds.width + inset.right
            : scroll.contentSize.height - scroll.bounds.height + inset.bottom
        return max(0, sign > 0 ? maximum - origin : origin - minimum)
    }
}

/// Keep UIKit focus in the same viewport during a hold. Moving it to a new card is a
/// separate operation, performed when travel ends.
final class BrowseFocusAnchor: UIView {
    override var canBecomeFocused: Bool { true }
    override var canBecomeFirstResponder: Bool { isFocused }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = presses.filter { BrowseDirection(press: $0) == nil }
        if !unhandled.isEmpty { super.pressesBegan(unhandled, with: event) }
    }

    override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = presses.filter { BrowseDirection(press: $0) == nil }
        if !unhandled.isEmpty { super.pressesChanged(unhandled, with: event) }
    }

    static func request(_ view: UIView) {
        guard let system = UIFocusSystem.focusSystem(for: view) else { return }
        var ancestor = view.superview
        while let parent = ancestor {
            if let root = parent as? RCTSurfaceHostingProxyRootView {
                root.reactPreferredFocusEnvironments = nil
                root.reactPreferredFocusedView = view
                root.setNeedsFocusUpdate()
                root.updateFocusIfNeeded()
                if root.reactPreferredFocusedView === view { root.reactPreferredFocusedView = nil }
                break
            }
            ancestor = parent.superview
        }
        system.requestFocusUpdate(to: view)
        system.updateFocusIfNeeded()
    }
}

/// The shared shell draws both Home and its fixed navigation as siblings.
final class VelaHomeFocusScope: ExpoView {
    weak var parkedAnchor: BrowseFocusAnchor?

    override func focusItems(in rect: CGRect) -> [any UIFocusItem] {
        guard let parkedAnchor else { return super.focusItems(in: rect) }
        let frame = convert(parkedAnchor.bounds, from: parkedAnchor)
        return rect.intersects(frame) ? [parkedAnchor] : []
    }
}
#endif
