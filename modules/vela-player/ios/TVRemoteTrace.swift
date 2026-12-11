// Lab trace of Apple TV remote presses, installed only by builds with
// EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE=1 (the JavaScript calls traceRemote). Nothing exists otherwise.
// Every line is `[vela-player-remote] {json}` with "src":"native" and `at` in milliseconds of
// ProcessInfo.systemUptime, the clock of UIPress.timestamp; remoteTraceClock gives the JavaScript the same.
// The input path only captures values; JSON and logging run on a utility queue.
#if os(tvOS)
import ObjectiveC
import UIKit
import os

private let traceLog = Logger(subsystem: "app.ether.vela", category: "remote")
private let traceQueue = DispatchQueue(label: "app.ether.vela.remote-trace", qos: .utility)

private func traceMilliseconds(_ seconds: TimeInterval) -> Double {
    (seconds * 1_000_000).rounded() / 1_000
}

/// Values captured on the input path (strings, numbers, Booleans and string arrays only).
private struct TraceEntry: @unchecked Sendable {
    let fields: [String: Any]
}

private func trace(_ fields: [String: Any]) {
    var fields = fields
    if fields["at"] == nil { fields["at"] = traceMilliseconds(ProcessInfo.processInfo.systemUptime) }
    let entry = TraceEntry(fields: fields)
    traceQueue.async {
        var fields = entry.fields
        fields["src"] = "native"
        guard JSONSerialization.isValidJSONObject(fields),
              let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8) else { return }
        traceLog.notice("[vela-player-remote] \(json, privacy: .public)")
    }
}

/// The observe-only target added to React Native's arrow recognizers. Its action runs after
/// React Native's own, so after that recognizer's publish.
@MainActor
private final class RecognizerTarget: NSObject {
    @objc func fired(_ recognizer: UIGestureRecognizer) {
        trace([
            "ev": "action",
            "recognizer": TVRemoteTrace.label(recognizer),
            "state": TVRemoteTrace.stateName(recognizer.state),
        ])
    }
}

@MainActor
enum TVRemoteTrace {
    private static var installed = false
    private static var observers: [NSObjectProtocol] = []
    private static let target = RecognizerTarget()
    // Weak keys: an object that goes away drops out, so a new one at the same address is new.
    private static let labels = NSMapTable<UIGestureRecognizer, NSString>.weakToStrongObjects()
    private static let pressIds = NSMapTable<UIPress, NSNumber>.weakToStrongObjects()
    private static var recognizerCount = 0
    private static var pressCount = 0

    nonisolated static func now() -> Double {
        traceMilliseconds(ProcessInfo.processInfo.systemUptime)
    }

    static func install() {
        guard !installed else { return }
        installed = true
        let application = hookSendEvent()
        let emitter = hookEmitter()
        let center = NotificationCenter.default
        // RCTTVNavigationEventNotificationName: what the press publisher posts. Observer order
        // relative to the emitter's own observer is not specified; the `emit` line is the emitter's.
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
            MainActor.assumeIsolated { if let window { watchRecognizers(in: window) } }
        })
        for window in windows() { watchRecognizers(in: window) }
        trace(["ev": "installed", "sendEvent": application, "emitter": emitter, "recognizers": recognizerCount])
    }

    // MARK: App ingress

    /// Wraps the application's sendEvent: once: arrow press events are captured before and after the
    /// original runs (it runs exactly once, with the same arguments); all other events pass straight on.
    private static func hookSendEvent() -> Bool {
        let cls: AnyClass = type(of: UIApplication.shared)
        let selector = #selector(UIApplication.sendEvent(_:))
        guard let inherited = class_getInstanceMethod(cls, selector) else { return false }
        typealias Call = @convention(c) (AnyObject, Selector, UIEvent) -> Void
        let previous = unsafeBitCast(method_getImplementation(inherited), to: Call.self)
        let block: @convention(block) (AnyObject, UIEvent) -> Void = { application, event in
            guard event.type == .presses, let presses = (event as? UIPressesEvent)?.allPresses,
                  presses.contains(where: { arrow($0.type) && $0.phase != .stationary }) else {
                previous(application, selector, event)
                return
            }
            let ingress = MainActor.assumeIsolated { before(presses) }
            previous(application, selector, event)
            MainActor.assumeIsolated { after(ingress) }
        }
        let implementation = imp_implementationWithBlock(block)
        // Added to the application's own class, or replacing that class's own method.
        if !class_addMethod(cls, selector, implementation, method_getTypeEncoding(inherited)) {
            method_setImplementation(inherited, implementation)
        }
        return true
    }

    private struct Ingress: @unchecked Sendable {
        let press: UIPress
        let id: Int
        let phase: UIPress.Phase
        let fields: [String: Any]
    }

    private static func before(_ presses: Set<UIPress>) -> [Ingress] {
        let at = now()
        let focus = describe(keyWindow().flatMap { UIFocusSystem.focusSystem(for: $0)?.focusedItem } as AnyObject?)
        return presses.compactMap { press in
            guard arrow(press.type), press.phase != .stationary else { return nil }
            let id = pressId(press)
            var fields: [String: Any] = [
                "ev": "ingress",
                "at": at,
                "pressId": id,
                "press": pressName(press.type),
                "phase": phaseName(press.phase),
                "pressAt": traceMilliseconds(press.timestamp),
                "focusBefore": focus,
            ]
            if let key = press.key { fields["hidKey"] = key.keyCode.rawValue }
            return Ingress(press: press, id: id, phase: press.phase, fields: fields)
        }
    }

    /// After UIKit dispatched the event: who got each press, whether that responder is still in a
    /// window, the focused item now, and React Native's arrow recognizers on the press with their state.
    private static func after(_ ingress: [Ingress]) {
        let done = now()
        let focus = describe(keyWindow().flatMap { UIFocusSystem.focusSystem(for: $0)?.focusedItem } as AnyObject?)
        for item in ingress {
            var fields = item.fields
            fields["dispatchMs"] = ((done - (fields["at"] as? Double ?? done)) * 1000).rounded() / 1000
            fields["focusAfter"] = focus
            let responder = item.press.responder
            fields["responder"] = describe(responder)
            fields["attached"] = attached(responder)
            fields["recognizers"] = (item.press.gestureRecognizers ?? []).compactMap { recognizer -> String? in
                guard takesArrows(recognizer) else { return nil }
                watch(recognizer)
                return "\(label(recognizer)):\(stateName(recognizer.state))"
            }
            trace(fields)
        }
    }

    private static func pressId(_ press: UIPress) -> Int {
        // UIKit keeps one UIPress for a press's phases; a began phase always starts a new id.
        if press.phase != .began, let known = pressIds.object(forKey: press) { return known.intValue }
        pressCount += 1
        pressIds.setObject(NSNumber(value: pressCount), forKey: press)
        return pressCount
    }

    // MARK: React Native's recognizers and emitter

    private static func watchRecognizers(in view: UIView) {
        for recognizer in view.gestureRecognizers ?? [] where takesArrows(recognizer) { watch(recognizer) }
        for subview in view.subviews { watchRecognizers(in: subview) }
    }

    private static func watch(_ recognizer: UIGestureRecognizer) {
        if labels.object(forKey: recognizer) != nil { return }
        recognizerCount += 1
        let types = recognizer.allowedPressTypes.compactMap { UIPress.PressType(rawValue: $0.intValue).map(pressName) }
        let view = recognizer.view.map { String(describing: type(of: $0)) } ?? "nil"
        let name = "\(String(describing: type(of: recognizer)))#\(recognizerCount)[\(types.joined(separator: ","))]@\(view)"
        labels.setObject(name as NSString, forKey: recognizer)
        recognizer.addTarget(target, action: #selector(RecognizerTarget.fired(_:)))
    }

    static func label(_ recognizer: UIGestureRecognizer) -> String {
        (labels.object(forKey: recognizer) as String?) ?? String(describing: type(of: recognizer))
    }

    /// Wraps RCTTVNavigationEventEmitter's sendEventWithName:body: (that subclass only): logs the
    /// emitter's own conditions for sending to JavaScript (RCTEventEmitter.m), then runs it once.
    private static func hookEmitter() -> Bool {
        guard let cls = NSClassFromString("RCTTVNavigationEventEmitter") else { return false }
        let selector = NSSelectorFromString("sendEventWithName:body:")
        guard let inherited = class_getInstanceMethod(cls, selector) else { return false }
        typealias Call = @convention(c) (AnyObject, Selector, NSString?, AnyObject?) -> Void
        let previous = unsafeBitCast(method_getImplementation(inherited), to: Call.self)
        let listeners = class_getInstanceVariable(cls, "_listenerCount")
        let disabled = class_getInstanceVariable(cls, "_observationDisabled")
        let callable = class_getInstanceVariable(cls, "_callableJSModules")
        let block: @convention(block) (AnyObject, NSString?, AnyObject?) -> Void = { emitter, name, body in
            if let body = body as? [String: Any], let type = body["eventType"] as? String,
               type != "pan", type != "focus", type != "blur" {
                var fields: [String: Any] = ["ev": "emit", "type": type]
                if let action = body["eventKeyAction"] as? NSNumber { fields["keyAction"] = action }
                let count = listeners.flatMap { integerIvar(emitter, $0) }
                let off = disabled.flatMap { integerIvar(emitter, $0) }
                let bridge = callable.map { object_getIvar(emitter, $0) != nil }
                if let count { fields["listeners"] = count }
                if let bridge { fields["callable"] = bridge }
                if let count, let bridge { fields["sends"] = bridge && ((off ?? 0) != 0 || count > 0) }
                trace(fields)
            }
            previous(emitter, selector, name, body)
        }
        let implementation = imp_implementationWithBlock(block)
        if !class_addMethod(cls, selector, implementation, method_getTypeEncoding(inherited)) {
            method_setImplementation(inherited, implementation)
        }
        return true
    }

    /// An NSInteger or BOOL instance variable, read only when its type encoding is one of those.
    nonisolated private static func integerIvar(_ object: AnyObject, _ ivar: Ivar) -> Int? {
        guard let encoding = ivar_getTypeEncoding(ivar) else { return nil }
        let base = UnsafeRawPointer(Unmanaged.passUnretained(object).toOpaque()).advanced(by: ivar_getOffset(ivar))
        switch String(cString: encoding) {
        case "q": return base.load(as: Int.self)
        case "B", "c": return Int(base.load(as: UInt8.self))
        default: return nil
        }
    }

    // MARK: Publish and focus

    nonisolated private static func published(_ payload: [String: Any]?) {
        guard let payload, let type = payload["eventType"] as? String, type != "pan" else { return }
        var fields: [String: Any] = ["ev": "publish", "type": type, "mainThread": Thread.isMainThread]
        if let action = payload["eventKeyAction"] as? NSNumber { fields["keyAction"] = action }
        if let focus = payload["focus"] as? String { fields["focus"] = focus }
        trace(fields)
    }

    private static func focusUpdated(_ context: UIFocusUpdateContext?) {
        guard let context else { return }
        var heading: [String] = []
        if context.focusHeading.contains(.up) { heading.append("up") }
        if context.focusHeading.contains(.down) { heading.append("down") }
        if context.focusHeading.contains(.left) { heading.append("left") }
        if context.focusHeading.contains(.right) { heading.append("right") }
        trace([
            "ev": "focus",
            "from": describe(context.previouslyFocusedItem as AnyObject?),
            "to": describe(context.nextFocusedItem as AnyObject?),
            "heading": heading,
        ])
    }

    // MARK: Descriptions

    private static func windows() -> [UIWindow] {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    }

    private static func keyWindow() -> UIWindow? {
        windows().first(where: \.isKeyWindow)
    }

    private static func arrow(_ type: UIPress.PressType) -> Bool {
        type == .upArrow || type == .downArrow || type == .leftArrow || type == .rightArrow
    }

    private static func takesArrows(_ recognizer: UIGestureRecognizer) -> Bool {
        recognizer.allowedPressTypes.contains { UIPress.PressType(rawValue: $0.intValue).map(arrow) ?? false }
    }

    private static func attached(_ responder: UIResponder?) -> Bool {
        if let view = responder as? UIView { return view.window != nil }
        if let controller = responder as? UIViewController { return controller.viewIfLoaded?.window != nil }
        return responder != nil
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

    private static func phaseName(_ phase: UIPress.Phase) -> String {
        switch phase {
        case .began: return "began"
        case .changed: return "changed"
        case .stationary: return "stationary"
        case .ended: return "ended"
        case .cancelled: return "cancelled"
        @unknown default: return "phase\(phase.rawValue)"
        }
    }

    static func stateName(_ state: UIGestureRecognizer.State) -> String {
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
#endif
