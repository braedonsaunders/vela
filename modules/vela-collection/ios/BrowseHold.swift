#if os(tvOS)
import ExpoModulesCore
import React
import UIKit

public enum BrowseDirection: String {
    case up, down, left, right

    public init?(event: String) {
        guard event.hasPrefix("long") else { return nil }
        self.init(rawValue: event.dropFirst(4).lowercased())
    }

    public init?(press: UIPress) {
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

    public var horizontal: Bool { self == .left || self == .right }
    var sign: CGFloat { self == .left || self == .up ? -1 : 1 }
    public var heading: UIFocusHeading {
        switch self {
        case .up: return .up
        case .down: return .down
        case .left: return .left
        case .right: return .right
        }
    }

    func edge(of rect: CGRect, ahead: Bool) -> CGFloat {
        let high = (sign > 0) == ahead
        if horizontal { return high ? rect.maxX : rect.minX }
        return high ? rect.maxY : rect.minY
    }

    public func point(_ origin: CGPoint, advancing by: CGFloat) -> CGPoint {
        horizontal ? CGPoint(x: origin.x + by * sign, y: origin.y)
            : CGPoint(x: origin.x, y: origin.y + by * sign)
    }

    func axis(of point: CGPoint) -> CGFloat { horizontal ? point.x : point.y }
    func crossAxis(of point: CGPoint) -> CGFloat { horizontal ? point.y : point.x }

    public func remaining(in scroll: UIScrollView) -> CGFloat {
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
public final class BrowseFocusAnchor: UIView {
    private weak var shell: VelaHomeFocusScope?
    var interrupt: ((UIPress) -> Bool)?
    public override var canBecomeFocused: Bool { true }
    public override var canBecomeFirstResponder: Bool { isFocused }

    public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = presses.filter { interrupt?($0) != true && BrowseDirection(press: $0) == nil }
        if !unhandled.isEmpty { super.pressesBegan(unhandled, with: event) }
    }

    public override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = presses.filter { BrowseDirection(press: $0) == nil }
        if !unhandled.isEmpty { super.pressesChanged(unhandled, with: event) }
    }

    public func park(in viewport: UIView, coverShell: Bool = false) -> Bool {
        var ancestor = viewport.superview
        while let view = ancestor {
            if let scope = view as? VelaHomeFocusScope {
                scope.parkedAnchor = self
                shell = scope
                break
            }
            ancestor = view.superview
        }
        // A focus search starts at the edge of the focused view. When the
        // shell owns the viewport, include its fixed controls in that area.
        let host = coverShell ? (shell ?? viewport) : viewport
        frame = host.bounds
        host.addSubview(self)
        if let system = UIFocusSystem.focusSystem(for: self) {
            system.requestFocusUpdate(to: self)
            system.updateFocusIfNeeded()
        }
        if !isFocused { Self.request(self) }
        if isFocused { becomeFirstResponder(); return true }
        return false
    }

    public func unpark() {
        if shell?.parkedAnchor === self { shell?.parkedAnchor = nil }
        shell = nil
        interrupt = nil
        resignFirstResponder()
    }

    public override func shouldUpdateFocus(in context: UIFocusUpdateContext) -> Bool {
        if context.previouslyFocusedView === self, !context.focusHeading.isEmpty { return false }
        return super.shouldUpdateFocus(in: context)
    }

    public static func request(_ view: UIView) {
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
        guard !view.isFocused else { return }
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
