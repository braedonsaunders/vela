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
    private struct Place { weak var view: UIView? }
    /// The control that had focus, then the views around it up to its window.
    private static var held: [Place] = []
    private static var borrowed = false
    private static var observer: NSObjectProtocol?

    /// Remember what has focus apart from controls whose identifier begins so, until `giveBack`. Empty: forget it.
    static func borrow(_ ids: String) {
        end()
        guard !ids.isEmpty else { return }
        for scene in UIApplication.shared.connectedScenes {
            guard let window = (scene as? UIWindowScene)?.keyWindow else { continue }
            remember(UIFocusSystem.focusSystem(for: window)?.focusedItem as? UIView, ids)
        }
        observer = NotificationCenter.default.addObserver(forName: UIFocusSystem.didUpdateNotification, object: nil, queue: .main) { note in
            MainActor.assumeIsolated {
                guard let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext,
                      let next = context.nextFocusedView else { return }
                // Its buttons stop taking focus once pressed, which moves it somewhere: that is not the viewer's choice.
                guard !borrowed || !context.focusHeading.isEmpty else { return }
                remember(next, ids)
            }
        }
    }

    /// The notice is about to go. Focus that has left it already stays where the viewer put it.
    static func giveBack() {
        let places = borrowed ? held : []
        end()
        guard !places.isEmpty else { return }
        // After React has removed the notice's buttons, so their going cannot move focus again.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            let standing = standing(places)
            guard let target = standing.first, !target.isFocused else { return }
            if standing.count == places.count { return request(target) }
            // The control is gone (a hero has turned to its next title): the first one left where it was.
            if let next = standing.lazy.compactMap(firstControl).first, !next.isFocused { request(next) }
        }
    }

    /// The first view in reading order that takes focus. The focus engine does not look into React's views itself.
    private static func firstControl(in view: UIView) -> UIView? {
        guard !view.isHidden, view.alpha > 0.01 else { return nil }
        return view.canBecomeFocused ? view : view.subviews.lazy.compactMap(firstControl).first
    }

    /// What is left of the places, innermost first. React uses its views again elsewhere, so each has to be where it was.
    private static func standing(_ places: [Place]) -> [UIView] {
        var views: [UIView] = []
        for place in places.reversed() {
            guard let view = place.view, views.last.map({ view.superview === $0 }) ?? (view is UIWindow) else { break }
            views.append(view)
        }
        return views.reversed()
    }

    private static func end() {
        observer.map(NotificationCenter.default.removeObserver)
        observer = nil
        held = []
        borrowed = false
    }

    private static func remember(_ view: UIView?, _ ids: String) {
        guard let view else { return }
        borrowed = view.accessibilityIdentifier?.hasPrefix(ids) == true
        guard !borrowed else { return }
        held = Array(sequence(first: view, next: \.superview)).map { Place(view: $0) }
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
