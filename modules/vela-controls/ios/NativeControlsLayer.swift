import ExpoModulesCore
import UIKit

final class NativeControlsLayer: ExpoView, UIGestureRecognizerDelegate {
    let onControlMove = EventDispatcher()
    private var currentFocus: String?
    private var reportedFocus: String?
    private var reportedAt = -0.1
    private var pendingFocus: DispatchWorkItem?
    private var shown = false

    func moved(_ id: String, focused: Bool) {
        if focused { currentFocus = id }
        else if currentFocus == id { currentFocus = nil }
        else { return }
        pendingFocus?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.currentFocus != self.reportedFocus else { return }
            var payload: [String: Any] = [:]
            if let old = self.reportedFocus { payload["previous"] = old }
            if let next = self.currentFocus { payload["id"] = next }
            self.reportedFocus = self.currentFocus
            self.reportedAt = ProcessInfo.processInfo.systemUptime
            self.onControlMove(payload)
        }
        pendingFocus = work
        let delay = max(0, reportedAt + 0.1 - ProcessInfo.processInfo.systemUptime)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    static func containing(_ view: UIView) -> NativeControlsLayer? {
        var node = view.superview
        while let parent = node {
            if let layer = parent as? NativeControlsLayer { return layer }
            node = parent.superview
        }
        return nil
    }
    /// A press paints the controls before the player has answered it. When the remote goes elsewhere instead
    /// (a panel opened), no later `shown` takes them away again: they go back to what the player last said.
    var armed = false {
        didSet {
            guard !armed, woken, !shown else { return }
            woken = false
            paint(false, instant: true)
        }
    }
    /// Presses that open something else from the bare picture: they leave the controls away.
    var quietKeys: [String] = []
    private var woken = false
    var still = false
    var diagnostics = false

    #if os(tvOS)
    private lazy var selectButton: UITapGestureRecognizer = {
        let gesture = UITapGestureRecognizer(target: self, action: #selector(activateFocusedButton))
        gesture.allowedPressTypes = [NSNumber(value: UIPress.PressType.select.rawValue)]
        gesture.delegate = self
        return gesture
    }()

    private var focusedButton: NativeControlsButton? {
        guard shown, let button = UIFocusSystem(for: self)?.focusedItem as? NativeControlsButton,
              Self.containing(button) === self else { return nil }
        return button
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive press: UIPress) -> Bool {
        gestureRecognizer === selectButton && press.type == .select && focusedButton != nil
    }

    @objc private func activateFocusedButton() { focusedButton?.activate() }

    private func quiet(_ press: UIPress) -> Bool {
        switch press.type {
        case .leftArrow: return quietKeys.contains("left")
        case .rightArrow: return quietKeys.contains("right")
        default: return false
        }
    }

    private lazy var listener = ControlsWakeRecognizer { [weak self] press in
        guard let self, self.armed, self.alpha < 1 || self.isHidden, !self.quiet(press) else { return }
        if !self.shown { self.woken = true }
        self.paint(true, instant: true)
        if self.diagnostics {
            CATransaction.begin()
            CATransaction.setCompletionBlock {
                print("Vela native controls key \(Int(press.timestamp * 1000)) drawn \(Int(ProcessInfo.processInfo.systemUptime * 1000))")
            }
            CATransaction.commit()
        }
    }
    #endif

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        isHidden = true
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            pendingFocus?.cancel()
            currentFocus = nil
            reportedFocus = nil
        }
        #if os(tvOS)
        if let view = listener.view { view.removeGestureRecognizer(listener) }
        if let view = selectButton.view { view.removeGestureRecognizer(selectButton) }
        window?.addGestureRecognizer(listener)
        window?.addGestureRecognizer(selectButton)
        #endif
    }

    deinit {
        #if os(tvOS)
        MainActor.assumeIsolated {
            listener.view?.removeGestureRecognizer(listener)
            selectButton.view?.removeGestureRecognizer(selectButton)
        }
        #endif
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }

    func show(_ value: Bool) {
        shown = value
        woken = false
        paint(value, instant: value)
    }

    private func paint(_ value: Bool, instant: Bool) {
        if value && !isHidden && alpha == 1 { return }
        layer.removeAllAnimations()
        if value { isHidden = false }
        accessibilityElementsHidden = !value
        isUserInteractionEnabled = value
        if instant || still {
            alpha = value ? 1 : 0
            isHidden = !value
        } else {
            UIView.animate(withDuration: 0.42, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
                self.alpha = 0
            } completion: { finished in
                if finished && !self.shown { self.isHidden = true }
            }
        }
    }
}

#if os(tvOS)
private final class ControlsWakeRecognizer: UIGestureRecognizer {
    private let wake: (UIPress) -> Void

    init(wake: @escaping (UIPress) -> Void) {
        self.wake = wake
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        allowedTouchTypes = []
        let types: [UIPress.PressType] = [.upArrow, .downArrow, .leftArrow, .rightArrow, .select, .playPause]
        allowedPressTypes = types.map { NSNumber(value: $0.rawValue) }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        if let press = presses.first { wake(press) }
        state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}
#endif
