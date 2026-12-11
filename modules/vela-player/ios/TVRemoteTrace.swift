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
    /// RCTTVRemoteHandler's names for the recognizers that take arrows (RCTTVRemoteHandlerConstants.mm).
    private static let arrowNames: Set<String> = ["up", "down", "left", "right", "longUp", "longDown", "longLeft", "longRight"]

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
            MainActor.assumeIsolated { if let window { scan(window) } }
        })
        for window in windows() { scan(window) }
        trace(["ev": "installed", "sendEvent": application, "emitter": emitter, "recognizers": recognizerCount])
    }

    // MARK: App ingress

    /// Wraps the application's sendEvent: once. Arrow press events are snapshotted before and after
    /// the original runs; the original runs exactly once with the same arguments, and every other
    /// event passes straight on. When the application's class has no sendEvent: of its own, the
    /// wrapper forwards to the superclass's current implementation at each call, so a later hook on
    /// the superclass still runs; when it has its own, that one is replaced and called.
    private static func hookSendEvent() -> Bool {
        let cls: AnyClass = type(of: UIApplication.shared)
        let selector = #selector(UIApplication.sendEvent(_:))
        guard let inherited = class_getInstanceMethod(cls, selector) else { return false }
        typealias Call = @convention(c) (AnyObject, Selector, UIEvent) -> Void
        let own = ownsMethod(cls, selector)
        let replaced = unsafeBitCast(method_getImplementation(inherited), to: Call.self)
        let superclass: AnyClass? = class_getSuperclass(cls)
        let block: @convention(block) (AnyObject, UIEvent) -> Void = { application, event in
            let original: Call
            if !own, let superclass, let current = class_getMethodImplementation(superclass, selector) {
                original = unsafeBitCast(current, to: Call.self)
            } else {
                original = replaced
            }
            guard event.type == .presses, let presses = (event as? UIPressesEvent)?.allPresses,
                  presses.contains(where: { arrow($0.type) }) else {
                original(application, selector, event)
                return
            }
            let ingress = MainActor.assumeIsolated { before(presses) }
            original(application, selector, event)
            MainActor.assumeIsolated { after(ingress) }
        }
        let implementation = imp_implementationWithBlock(block)
        if own {
            method_setImplementation(inherited, implementation)
        } else if !class_addMethod(cls, selector, implementation, method_getTypeEncoding(inherited)) {
            return false
        }
        return true
    }

    private static func ownsMethod(_ cls: AnyClass, _ selector: Selector) -> Bool {
        var count: UInt32 = 0
        guard let methods = class_copyMethodList(cls, &count) else { return false }
        defer { free(methods) }
        for index in 0..<Int(count) where method_getName(methods[index]) == selector { return true }
        return false
    }

    private struct Ingress: @unchecked Sendable {
        let press: UIPress
        let fields: [String: Any]
    }

    /// The press as it enters the app, before UIKit dispatches it.
    private static func before(_ presses: Set<UIPress>) -> [Ingress] {
        let focus = focusedItem()
        return presses.compactMap { press in
            guard arrow(press.type) else { return nil }
            var fields: [String: Any] = [
                "ev": "ingress",
                "pressId": pressId(press),
                "press": pressName(press.type),
                "phase": phaseName(press.phase),
                "pressAt": traceMilliseconds(press.timestamp),
                "before": snapshot(press, focus: focus),
            ]
            if let key = press.key { fields["hidKey"] = key.keyCode.rawValue }
            if press.phase == .began {
                // A React Native arrow recognizer not back to `possible` (not reset), whether or not
                // UIKit puts it on this press.
                fields["unreset"] = watched().filter { $0.state != .possible }.map(recognizerState)
            }
            return Ingress(press: press, fields: fields)
        }
    }

    /// The same press once UIKit has dispatched the event.
    private static func after(_ ingress: [Ingress]) {
        let focus = focusedItem()
        for item in ingress {
            if item.press.phase == .began { discover(item.press) }
            var fields = item.fields
            fields["after"] = snapshot(item.press, focus: focus)
            trace(fields)
        }
    }

    /// Timestamped responder, attachment, focused item and React Native's recognizers on the press.
    private static func snapshot(_ press: UIPress, focus: String) -> [String: Any] {
        let responder = press.responder
        return [
            "at": now(),
            "responder": describe(responder),
            "attached": attached(responder),
            "focus": focus,
            "recognizers": (press.gestureRecognizers ?? []).compactMap { recognizer -> String? in
                labels.object(forKey: recognizer) == nil ? nil : recognizerState(recognizer)
            },
        ]
    }

    private static func pressId(_ press: UIPress) -> Int {
        // UIKit keeps one UIPress for a press's phases; a began phase always starts a new id.
        if press.phase != .began, let known = pressIds.object(forKey: press) { return known.intValue }
        pressCount += 1
        pressIds.setObject(NSNumber(value: pressCount), forKey: press)
        return pressCount
    }

    // MARK: React Native's recognizers and emitter

    /// Every RCTSurfaceHostingProxyRootView in the window: its `tvRemoteHandler`'s arrow recognizers.
    private static func scan(_ view: UIView) {
        watchHandler(of: view)
        for subview in view.subviews { scan(subview) }
    }

    /// A root view that appeared after install: found from a press's responder or recognizers.
    private static func discover(_ press: UIPress) {
        var views: [UIView] = (press.gestureRecognizers ?? []).compactMap(\.view)
        if let view = press.responder as? UIView { views.append(view) }
        for view in views {
            var ancestor: UIView? = view
            while let current = ancestor {
                watchHandler(of: current)
                ancestor = current.superview
            }
        }
    }

    /// React Native's own recognizers, by owner: RCTSurfaceHostingProxyRootView.tvRemoteHandler and
    /// that handler's tvRemoteGestureRecognizers (name -> recognizer). Modal handlers keep theirs in
    /// an instance variable with no getter and are not watched.
    private static func watchHandler(of view: UIView) {
        let owner = NSSelectorFromString("tvRemoteHandler")
        let list = NSSelectorFromString("tvRemoteGestureRecognizers")
        guard view.responds(to: owner),
              let handler = view.perform(owner)?.takeUnretainedValue() as? NSObject,
              handler.responds(to: list),
              let recognizers = handler.perform(list)?.takeUnretainedValue() as? [String: UIGestureRecognizer] else { return }
        for (name, recognizer) in recognizers where arrowNames.contains(name) { watch(recognizer, name) }
    }

    private static func watch(_ recognizer: UIGestureRecognizer, _ name: String) {
        if labels.object(forKey: recognizer) != nil { return }
        recognizerCount += 1
        let view = recognizer.view.map { String(describing: type(of: $0)) } ?? "nil"
        labels.setObject("\(name)#\(recognizerCount)@\(view)" as NSString, forKey: recognizer)
        recognizer.addTarget(target, action: #selector(RecognizerTarget.fired(_:)))
    }

    private static func watched() -> [UIGestureRecognizer] {
        (labels.keyEnumerator().allObjects as? [UIGestureRecognizer]) ?? []
    }

    static func label(_ recognizer: UIGestureRecognizer) -> String {
        (labels.object(forKey: recognizer) as String?) ?? String(describing: type(of: recognizer))
    }

    private static func recognizerState(_ recognizer: UIGestureRecognizer) -> String {
        "\(label(recognizer)):\(stateName(recognizer.state))"
    }

    /// Wraps RCTTVNavigationEventEmitter's sendEventWithName:body: (that subclass only) and logs its
    /// entry with the facts RCTEventEmitter.m checks before calling JavaScript: the listener count and
    /// observation flag (plain instance variables) and the bridge (through its public getter). The
    /// decision itself is not observed. Forwards to the superclass's current implementation.
    private static func hookEmitter() -> Bool {
        guard let cls = NSClassFromString("RCTTVNavigationEventEmitter") else { return false }
        let selector = NSSelectorFromString("sendEventWithName:body:")
        guard let inherited = class_getInstanceMethod(cls, selector) else { return false }
        typealias Call = @convention(c) (AnyObject, Selector, NSString?, AnyObject?) -> Void
        let own = ownsMethod(cls, selector)
        let replaced = unsafeBitCast(method_getImplementation(inherited), to: Call.self)
        let superclass: AnyClass? = class_getSuperclass(cls)
        let listeners = class_getInstanceVariable(cls, "_listenerCount")
        let disabled = class_getInstanceVariable(cls, "_observationDisabled")
        let bridge = NSSelectorFromString("callableJSModules")
        let block: @convention(block) (AnyObject, NSString?, AnyObject?) -> Void = { emitter, name, body in
            if let body = body as? [String: Any], let type = body["eventType"] as? String,
               type != "pan", type != "focus", type != "blur" {
                var fields: [String: Any] = ["ev": "emit", "type": type]
                if let action = body["eventKeyAction"] as? NSNumber { fields["keyAction"] = action }
                if let count = listeners.flatMap({ integerIvar(emitter, $0) }) { fields["listeners"] = count }
                if let off = disabled.flatMap({ integerIvar(emitter, $0) }) { fields["observationDisabled"] = off != 0 }
                if let object = emitter as? NSObject, object.responds(to: bridge) {
                    fields["callable"] = object.perform(bridge) != nil
                }
                trace(fields)
            }
            let original: Call
            if !own, let superclass, let current = class_getMethodImplementation(superclass, selector) {
                original = unsafeBitCast(current, to: Call.self)
            } else {
                original = replaced
            }
            original(emitter, selector, name, body)
        }
        let implementation = imp_implementationWithBlock(block)
        if own {
            method_setImplementation(inherited, implementation)
        } else if !class_addMethod(cls, selector, implementation, method_getTypeEncoding(inherited)) {
            return false
        }
        return true
    }

    /// An NSInteger or BOOL instance variable (no object), read only when its type encoding is one of those.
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

    private static func focusedItem() -> String {
        let window = windows().first(where: \.isKeyWindow)
        return describe(window.flatMap { UIFocusSystem.focusSystem(for: $0)?.focusedItem } as AnyObject?)
    }

    private static func arrow(_ type: UIPress.PressType) -> Bool {
        type == .upArrow || type == .downArrow || type == .leftArrow || type == .rightArrow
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
