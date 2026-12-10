#if os(tvOS)
import UIKit

enum TVFocusMoves {
    static func observeFocus(_ report: @escaping (String) -> Void) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(forName: UIFocusSystem.didUpdateNotification, object: nil, queue: .main) { note in
            MainActor.assumeIsolated {
                guard let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext else { return }
                let id = context.nextFocusedItem == nil ? "none" : context.nextFocusedView?.accessibilityIdentifier ?? ""
                report(id)
            }
        }
    }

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
#endif
