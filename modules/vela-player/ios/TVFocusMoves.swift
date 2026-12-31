#if os(tvOS)
import React
import UIKit

enum TVFocusMoves {
    static func observe(_ report: @escaping ([String: String]) -> Void) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(forName: UIFocusSystem.didUpdateNotification, object: nil, queue: .main) { note in
            MainActor.assumeIsolated {
                guard let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext,
                      let from = identifier(context.previouslyFocusedView) else { return }
                let to = identifier(context.nextFocusedView) ?? ""
                guard from != to else { return }
                let direction: String
                let heading = context.focusHeading
                switch heading {
                case _ where heading.contains(.down) && heading.intersection([.left, .right]).isEmpty: direction = "down"
                case _ where heading.contains(.up): direction = "up"
                case _ where heading.contains(.left): direction = "left"
                case _ where heading.contains(.right): direction = "right"
                default: return
                }
                report(["direction": direction, "from": from, "to": to])
            }
        }
    }

    @MainActor private static func identifier(_ view: UIView?) -> String? {
        var ancestor = view
        while let current = ancestor {
            if let id = current.accessibilityIdentifier, !id.isEmpty { return id }
            ancestor = current.superview
        }
        return nil
    }
}

/// A notice over a page borrows focus and gives it back to the control that had it.
@MainActor
enum TVFocusLoan {
    private static weak var held: UIView?
    private static var borrowed = false
    private static var observer: NSObjectProtocol?

    /// Remember what has focus outside the view with this identifier, until `giveBack`. Empty: forget it.
    static func borrow(_ notice: String) {
        end()
        guard !notice.isEmpty else { return }
        for scene in UIApplication.shared.connectedScenes {
            guard let window = (scene as? UIWindowScene)?.keyWindow else { continue }
            remember(UIFocusSystem.focusSystem(for: window)?.focusedItem as? UIView, notice)
        }
        observer = NotificationCenter.default.addObserver(forName: UIFocusSystem.didUpdateNotification, object: nil, queue: .main) { note in
            MainActor.assumeIsolated {
                guard let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext,
                      let next = context.nextFocusedView else { return }
                // Its buttons stop taking focus once pressed, which moves it somewhere: that is not the viewer's choice.
                guard !borrowed || !context.focusHeading.isEmpty else { return }
                remember(next, notice)
            }
        }
    }

    /// The notice is about to go. Focus that has left it already stays where the viewer put it.
    static func giveBack() {
        let target = borrowed ? held : nil
        end()
        guard let target else { return }
        // After React has removed the notice's buttons, so their going cannot move focus again.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak target] in
            guard let target, target.window != nil, !target.isFocused else { return }
            request(target)
        }
    }

    private static func end() {
        observer.map(NotificationCenter.default.removeObserver)
        observer = nil
        held = nil
        borrowed = false
    }

    private static func remember(_ view: UIView?, _ notice: String) {
        guard let view else { return }
        var ancestor: UIView? = view
        while let current = ancestor {
            if current.accessibilityIdentifier == notice { borrowed = true; return }
            ancestor = current.superview
        }
        borrowed = false
        held = view
    }

    private static func request(_ target: UIView) {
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
