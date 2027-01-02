#if os(tvOS)
import ExpoModulesCore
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

    /// While a screen slides in, the focus engine refuses its controls, and afterwards nothing has the focus.
    /// Then `claim` runs once the screen stands, and this is true.
    static func waits(for view: UIView, claim: @escaping () -> Void) -> Bool {
        var responder: UIResponder? = view
        while let next = responder, !(next is UIViewController) { responder = next.next }
        guard let coordinator = (responder as? UIViewController)?.transitionCoordinator else { return false }
        return coordinator.animate(alongsideTransition: nil) { _ in DispatchQueue.main.async(execute: claim) }
    }
}

/// Names the control beyond one edge of a view, where the focus engine would go to whatever lies nearest.
final class ControlsFocusStep {
    enum Edge { case above, below }

    private let guide = UIFocusGuide()
    private weak var view: UIView?
    private weak var host: AppContext?
    private var target: Int?

    init(_ edge: Edge, of view: UIView, host: AppContext?) {
        self.view = view
        self.host = host
        view.addLayoutGuide(guide)
        NSLayoutConstraint.activate([
            edge == .above ? guide.bottomAnchor.constraint(equalTo: view.topAnchor)
                : guide.topAnchor.constraint(equalTo: view.bottomAnchor),
            guide.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            guide.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            guide.heightAnchor.constraint(equalToConstant: 1),
        ])
        guide.isEnabled = false
    }

    func lead(to value: Int?) {
        target = value
        update()
    }

    /// Only the focused view's own step is open: the way back in is the other view's to name.
    func update() {
        let destination = view?.isFocused == true ? target.flatMap { host?.findView(withTag: $0, ofType: UIView.self) } : nil
        guide.preferredFocusEnvironments = destination.map { [$0] } ?? []
        guide.isEnabled = destination != nil
    }
}
#endif
