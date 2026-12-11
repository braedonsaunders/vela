// Lab trace of Apple TV remote presses, installed only by builds with
// EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE=1 (the JavaScript calls traceRemote). Nothing exists otherwise.
// Every line is `[vela-player-remote] {json}` with "src":"native" and `at` in milliseconds of
// ProcessInfo.systemUptime, the clock of UIPress.timestamp; remoteTraceClock gives the JavaScript the same.
#if os(tvOS)
import UIKit
import UIKit.UIGestureRecognizerSubclass
import os

private let traceLog = Logger(subsystem: "app.ether.vela", category: "remote")

private func traceMilliseconds(_ seconds: TimeInterval) -> Double {
    (seconds * 1_000_000).rounded() / 1_000
}

private func traceLine(_ fields: [String: Any]) {
    var fields = fields
    fields["src"] = "native"
    if fields["at"] == nil { fields["at"] = traceMilliseconds(ProcessInfo.processInfo.systemUptime) }
    guard JSONSerialization.isValidJSONObject(fields),
          let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
          let json = String(data: data, encoding: .utf8) else { return }
    traceLog.notice("[vela-player-remote] \(json, privacy: .public)")
}

@MainActor
enum TVRemoteTrace {
    private static var installed = false
    private static var observers: [NSObjectProtocol] = []
    private static var watched: [ObjectIdentifier: NSKeyValueObservation] = [:]

    nonisolated static func now() -> Double {
        traceMilliseconds(ProcessInfo.processInfo.systemUptime)
    }

    static func install() {
        guard !installed else { return }
        installed = true
        let center = NotificationCenter.default
        // RCTTVNavigationEventNotificationName: what the press publisher posts. The JavaScript
        // emitter observes it first; this observer runs right after it on the posting thread.
        observers.append(center.addObserver(forName: Notification.Name("RCTTVNavigationEventNotification"), object: nil, queue: nil) { note in
            published(note.object as? [String: Any])
        })
        observers.append(center.addObserver(forName: UIFocusSystem.didUpdateNotification, object: nil, queue: .main) { note in
            MainActor.assumeIsolated {
                focusUpdated(note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext)
            }
        })
        observers.append(center.addObserver(forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: .main) { note in
            let window = note.object as? UIWindow
            MainActor.assumeIsolated { if let window { attach(window) } }
        })
        var windows = 0
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows {
                attach(window)
                windows += 1
            }
        }
        traceLine(["native": "installed", "windows": windows])
    }

    /// A press as a window's tracer saw it: who UIKit sent it to, the focused item, and every
    /// recognizer the press is delivered to with its state at this moment.
    static func press(_ phase: String, _ press: UIPress, in window: UIWindow?) {
        var fields: [String: Any] = [
            "native": "press-\(phase)",
            "press": pressName(press.type),
            "pressAt": traceMilliseconds(press.timestamp),
            "responder": describe(press.responder),
        ]
        if let key = press.key { fields["hidKey"] = key.keyCode.rawValue }
        if let window {
            fields["window"] = String(describing: type(of: window))
            if let system = UIFocusSystem.focusSystem(for: window) { fields["focus"] = describe(system.focusedItem as AnyObject?) }
        }
        let allowed = NSNumber(value: press.type.rawValue)
        fields["recognizers"] = (press.gestureRecognizers ?? []).compactMap { recognizer -> String? in
            if recognizer is PressTrace { return nil }
            if recognizer.allowedPressTypes.contains(allowed) { watch(recognizer) }
            return "\(label(recognizer)):\(stateName(recognizer.state))"
        }
        traceLine(fields)
    }

    nonisolated private static func published(_ payload: [String: Any]?) {
        guard let payload, let type = payload["eventType"] as? String, type != "pan" else { return }
        var fields: [String: Any] = ["native": "publish", "type": type, "mainThread": Thread.isMainThread]
        if let action = payload["eventKeyAction"] as? NSNumber { fields["keyAction"] = action }
        if let focus = payload["focus"] as? String { fields["focus"] = focus }
        if let tag = payload["tag"] as? NSNumber { fields["tag"] = tag }
        traceLine(fields)
    }

    private static func focusUpdated(_ context: UIFocusUpdateContext?) {
        guard let context else { return }
        var heading: [String] = []
        if context.focusHeading.contains(.up) { heading.append("up") }
        if context.focusHeading.contains(.down) { heading.append("down") }
        if context.focusHeading.contains(.left) { heading.append("left") }
        if context.focusHeading.contains(.right) { heading.append("right") }
        traceLine([
            "native": "focus",
            "from": describe(context.previouslyFocusedItem as AnyObject?),
            "to": describe(context.nextFocusedItem as AnyObject?),
            "heading": heading,
        ])
    }

    private static func attach(_ window: UIWindow) {
        if (window.gestureRecognizers ?? []).contains(where: { $0 is PressTrace }) { return }
        let tracer = PressTrace(target: nil, action: nil)
        tracer.allowedPressTypes = [UIPress.PressType.upArrow, .downArrow, .leftArrow, .rightArrow]
            .map { NSNumber(value: $0.rawValue) }
        tracer.allowedTouchTypes = []
        tracer.cancelsTouchesInView = false
        tracer.delaysTouchesBegan = false
        tracer.delaysTouchesEnded = false
        window.addGestureRecognizer(tracer)
    }

    /// State changes of a recognizer that takes arrow presses (React Native's tap and long-press
    /// recognizers), from key-value observation of `state`.
    private static func watch(_ recognizer: UIGestureRecognizer) {
        let key = ObjectIdentifier(recognizer)
        guard watched[key] == nil else { return }
        let name = label(recognizer)
        watched[key] = recognizer.observe(\.state) { recognizer, _ in
            guard Thread.isMainThread else { return }
            MainActor.assumeIsolated {
                traceLine(["native": "recognizer", "recognizer": name, "state": stateName(recognizer.state)])
            }
        }
    }

    private static func label(_ recognizer: UIGestureRecognizer) -> String {
        let types = recognizer.allowedPressTypes.compactMap { UIPress.PressType(rawValue: $0.intValue).map(pressName) }
        let id = String(UInt(bitPattern: ObjectIdentifier(recognizer).hashValue) & 0xffff, radix: 16)
        let view = recognizer.view.map { String(describing: type(of: $0)) } ?? "nil"
        return "\(String(describing: type(of: recognizer)))#\(id)[\(types.joined(separator: ","))]@\(view)"
    }

    private static func describe(_ item: AnyObject?) -> String {
        guard let item else { return "none" }
        if let view = item as? UIView {
            let id = view.accessibilityIdentifier.flatMap { $0.isEmpty ? nil : $0 } ?? "<\(String(describing: type(of: view)))>"
            return view.window == nil ? "\(id) (detached)" : id
        }
        return "<\(String(describing: type(of: item)))>"
    }

    private static func pressName(_ type: UIPress.PressType) -> String {
        switch type {
        case .upArrow: return "up"
        case .downArrow: return "down"
        case .leftArrow: return "left"
        case .rightArrow: return "right"
        case .select: return "select"
        case .menu: return "menu"
        case .playPause: return "playPause"
        default: return "type\(type.rawValue)"
        }
    }

    private static func stateName(_ state: UIGestureRecognizer.State) -> String {
        switch state {
        case .possible: return "possible"
        case .began: return "began"
        case .changed: return "changed"
        case .ended: return "ended"
        case .cancelled: return "cancelled"
        case .failed: return "failed"
        @unknown default: return "state\(state.rawValue)"
        }
    }
}

/// Sees every arrow press delivered in its window and never recognizes: it cannot prevent or be
/// prevented by another recognizer, delays nothing, and fails once its last press ends so UIKit resets it.
private final class PressTrace: UIGestureRecognizer {
    private var down = Set<ObjectIdentifier>()

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        for press in presses {
            down.insert(ObjectIdentifier(press))
            TVRemoteTrace.press("began", press, in: view as? UIWindow)
        }
    }

    override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        for press in presses { TVRemoteTrace.press("changed", press, in: view as? UIWindow) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        finish("ended", presses)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        finish("cancelled", presses)
    }

    override func reset() {
        super.reset()
        down.removeAll()
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    private func finish(_ phase: String, _ presses: Set<UIPress>) {
        for press in presses {
            down.remove(ObjectIdentifier(press))
            TVRemoteTrace.press(phase, press, in: view as? UIWindow)
        }
        if down.isEmpty { state = .failed }
    }
}
#endif
