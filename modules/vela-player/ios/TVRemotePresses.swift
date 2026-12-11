// Keeps the player's picture focused while a remote press that began on it is down. On Apple TV, moving
// focus away from the view a press began on cancels that press inside UIKit, so a second Left or Right
// press on the picture would be lost when the first one's step brings up the timeline and the timeline
// claims focus. UIKit does not ask shouldUpdateFocusInContext: for programmatic focus updates, so the
// claim is held at its source instead: React Native's own focus requests (RCTViewComponentView
// focusSelf, behind hasTVPreferredFocus and requestTVFocus, and focus, behind ref.focus()) by one of the
// player bar's own controls (the IDs JavaScript passes with the guard), under the same React Native focus
// root as the guarded view, are deferred while the guarded view has focus and a Left, Right or Select
// press that began on it is down. The latest deferred request runs once the last such press ends, and only
// if the guarded view still has focus then; focus leaving it, or the guard changing, drops the request
// (packages/skin/src/widgets/player/stage-input.ts). Every other focus request passes straight through.
//
// Installed once (installFocusGuard at startup). UIApplication.sendEvent: is wrapped, with the same
// method-wrapping pattern TVTextFields uses for UITextField: the original runs exactly once with the same
// arguments, and every event other than an arrow or Select press event passes straight on. For those, the
// wrapper notes the phases (a dictionary write under a lock) and, when the lab trace is on (TVRemoteTrace),
// hands it the event before and after dispatch. The two React Native methods are wrapped the same way;
// each calls the original unchanged unless it defers. Resigning active forgets every press and runs a
// deferred request if the guarded view still has focus; the guard stays armed for as long as the view is
// mounted. A Left or Right step that ended on the still-focused guarded view with nothing deferred asks for
// the hand-off control itself, and a deferred request whose press never ends is run (or dropped) once that
// press's entry is stale.
#if os(tvOS)
import ObjectiveC
import UIKit

/// Presses down now with the uptime ms each was last heard of, the focused control it began on, and
/// whether it is one that steps (Left, Right) or selects; the guarded control, its hand-off control and
/// the controls whose focus requests may wait. Written and read on the main thread, except the guard,
/// which JavaScript sets from its own thread.
private final class PressLedger: @unchecked Sendable {
    private struct Down { let at: Double; let focus: String; let holds: Bool }
    private let lock = NSLock()
    private var down: [ObjectIdentifier: Down] = [:]
    private var guarded: String?
    private var handoff: String?
    private var controls: Set<String> = []
    /// Bumped by every guard change, so held or queued work for an earlier guard is dropped.
    private var generation = 0

    func began(_ press: ObjectIdentifier, at: Double, focus: String, holds: Bool) {
        lock.lock(); defer { lock.unlock() }
        down[press] = Down(at: at, focus: focus, holds: holds)
    }

    /// A press still down (a changed or stationary phase, a key repeat): its age starts over, so the
    /// stale expiry only forgets a press nothing has been heard of for that long.
    func touched(_ press: ObjectIdentifier, at: Double) {
        lock.lock(); defer { lock.unlock() }
        if let known = down[press] { down[press] = Down(at: at, focus: known.focus, holds: known.holds) }
    }

    /// The press is gone; returns whether it was a Left or Right press that began on the guarded control
    /// and ended (`steps`: the caller passes false for a cancelled press, which clears its entry only).
    func finished(_ press: ObjectIdentifier, steps: Bool) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let known = down.removeValue(forKey: press)
        return steps && known != nil && known?.focus == guarded
    }

    /// Resigning active: no press survives it (one interrupted by sleep or Control Center may never end).
    /// The guard stays armed: it belongs to the mounted view, and only JavaScript or the module's end lifts it.
    func clearPresses() {
        lock.lock(); defer { lock.unlock() }
        down.removeAll()
    }

    /// The module going away: no press and no guard.
    func clear() {
        lock.lock(); defer { lock.unlock() }
        down.removeAll()
        guarded = nil
        handoff = nil
        controls = []
        generation += 1
    }

    /// Forgets presses UIKit never finished, older than `stale` ms.
    func prune(now: Double, stale: Double) {
        lock.lock(); defer { lock.unlock() }
        down = down.filter { now - $0.value.at < stale }
    }

    func guardFocus(_ id: String?, handoff next: String?, controls ids: [String]) {
        lock.lock(); defer { lock.unlock() }
        guarded = id
        handoff = id == nil ? nil : next
        controls = id == nil ? [] : Set(ids)
        generation += 1
    }

    /// The guarded control, its hand-off control and the guard's generation, read together.
    var current: (guarded: String?, handoff: String?, generation: Int) {
        lock.lock(); defer { lock.unlock() }
        return (guarded, handoff, generation)
    }

    /// Whether a focus request by the control `id` may wait: the hand-off control or one of the guard's
    /// controls. Nothing else is ever held (sheets, menus, text fields, focus guides).
    func waits(_ id: String?) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard guarded != nil, let id, !id.isEmpty else { return false }
        return id == handoff || controls.contains(id)
    }

    /// Whether a Left, Right or Select press that began on `id` is down. Up and Down are left out: they
    /// move focus into the controls themselves. A press UIKit never finished stops counting after `stale` ms.
    func holds(_ id: String, now: Double, stale: Double) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return down.values.contains { $0.holds && $0.focus == id && now - $0.at < stale }
    }

    /// When the most recently heard of such press on `id` was last heard of; nil without one.
    func latest(_ id: String) -> Double? {
        lock.lock(); defer { lock.unlock() }
        return down.values.filter { $0.holds && $0.focus == id }.map(\.at).max()
    }

    var pressing: Int {
        lock.lock(); defer { lock.unlock() }
        return down.count
    }
}

/// The trace's after-dispatch step, carried across the original call on the main thread.
private struct AfterDispatch: @unchecked Sendable {
    let run: (() -> Void)?
    /// A Left or Right press that began on the guarded control ended in this event.
    let stepped: Bool
}

/// A focus request held back: the view that asked, the original method to run for it, and what it was
/// held for (the guard's ID and generation, and the guarded view that had focus).
private struct Deferred: @unchecked Sendable {
    weak var view: UIView?
    let run: (UIView) -> Void
    let guardId: String
    let generation: Int
    weak var picture: UIView?
}

@MainActor
enum TVRemotePresses {
    private static var installed = false
    private static var observers: [NSObjectProtocol] = []
    private(set) static var hooked = false
    private(set) static var guarding = false
    /// The focused control's ID, `none` without one.
    private static var focused = "none"
    /// The latest focus request held back while a press began on the guarded view is down.
    private static var deferred: Deferred?
    /// A held request whose run is queued (async on main); dropped like a held one.
    private static var queued: Deferred?
    /// Bumped per scheduled stale-expiry check, so only the latest one pending acts.
    private static var expiry = 0
    nonisolated private static let ledger = PressLedger()
    nonisolated private static let staleMs = 10_000.0
    /// The lab trace: called before dispatch, returns what to run after it; and its line writer.
    static var trace: ((Set<UIPress>) -> () -> Void)?
    static var traceLine: (([String: Any]) -> Void)?

    nonisolated static func now() -> Double {
        (ProcessInfo.processInfo.systemUptime * 1_000_000).rounded() / 1_000
    }

    /// Whether the focus guard is in place.
    @discardableResult
    static func install() -> Bool {
        guard !installed else { return hooked && guarding }
        installed = true
        hooked = hookSendEvent()
        guarding = hooked && hookFocusRequests()
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIFocusSystem.didUpdateNotification, object: nil, queue: .main) { note in
            MainActor.assumeIsolated {
                let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext
                focused = identifier(context?.nextFocusedView)
                // Focus has left the guarded view (a move Down, a blur): a held request is no longer wanted.
                if let held = deferred ?? queued, focused != held.guardId { drop(reason: "focus-left") }
            }
        })
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                ledger.clearPresses()
                release(reason: "resign")
            }
        })
        if let window = keyWindow() {
            focused = identifier(UIFocusSystem.focusSystem(for: window)?.focusedItem as? UIView)
        }
        return hooked && guarding
    }

    /// Presses down now and whether a focus request is held back, for the trace.
    static func state() -> [String: Any] {
        ["pressing": ledger.pressing, "deferred": deferred != nil || queued != nil]
    }

    /// The control `id` keeps focus as long as a Left, Right or Select press that began on it is down,
    /// against focus requests by `handoff` (the control asked for after a step on it that left focus where
    /// it was) and `controls`. Any change drops a request held for the previous guard.
    nonisolated static func guardFocus(_ id: String?, handoff: String?, controls: [String]) {
        ledger.guardFocus(id, handoff: handoff, controls: controls)
        onMain { dropIfStale(reason: "guard") }
    }

    /// The module going away (reload, invalidation): forget presses, the guard and a held request.
    nonisolated static func reset() {
        ledger.clear()
        onMain { drop(reason: "reset") }
    }

    nonisolated private static func onMain(_ work: @escaping @MainActor @Sendable () -> Void) {
        if Thread.isMainThread {
            MainActor.assumeIsolated { work() }
        } else {
            DispatchQueue.main.async { MainActor.assumeIsolated { work() } }
        }
    }

    private static func hookSendEvent() -> Bool {
        let cls: AnyClass = type(of: UIApplication.shared)
        let selector = #selector(UIApplication.sendEvent(_:))
        guard let inherited = class_getInstanceMethod(cls, selector) else { return false }
        typealias Call = @convention(c) (AnyObject, Selector, UIEvent) -> Void
        let own = ownsMethod(cls, selector)
        let replaced = unsafeBitCast(method_getImplementation(inherited), to: Call.self)
        let superclass: AnyClass? = class_getSuperclass(cls)
        let block: @convention(block) (AnyObject, UIEvent) -> Void = { application, event in
            // Without its own method the class forwards to the superclass's current one, so a later
            // hook there still runs.
            let original: Call
            if !own, let superclass, let current = class_getMethodImplementation(superclass, selector) {
                original = unsafeBitCast(current, to: Call.self)
            } else {
                original = replaced
            }
            guard event.type == .presses, let presses = (event as? UIPressesEvent)?.allPresses,
                  presses.contains(where: { noted($0.type) }) else {
                original(application, selector, event)
                return
            }
            let after = MainActor.assumeIsolated { () -> AfterDispatch in
                let stepped = note(presses)
                return AfterDispatch(run: trace?(presses), stepped: stepped)
            }
            original(application, selector, event)
            MainActor.assumeIsolated {
                after.run?()
                if presses.contains(where: { $0.phase == .ended || $0.phase == .cancelled }) { ended(stepped: after.stepped) }
            }
        }
        let implementation = imp_implementationWithBlock(block)
        if own {
            method_setImplementation(inherited, implementation)
        } else if !class_addMethod(cls, selector, implementation, method_getTypeEncoding(inherited)) {
            return false
        }
        return true
    }

    /// React Native's programmatic focus requests on RCTViewComponentView: `focusSelf` (hasTVPreferredFocus
    /// on update, layout and mount, and the requestTVFocus command, all through requestFocusSelf) and
    /// `focus` (the ref's focus()). Both set the focus root's preferred view and update focus at once.
    /// Both methods' signatures are checked before either is replaced: both go in, or neither.
    private static func hookFocusRequests() -> Bool {
        guard let cls = NSClassFromString("RCTViewComponentView") else { return false }
        let focusSelfSelector = NSSelectorFromString("focusSelf")
        let focusSelector = NSSelectorFromString("focus")
        // -(BOOL)focusSelf: BOOL is `B` on arm64 and `c` on x86_64 simulators; -(void)focus.
        guard let focusSelfMethod = class_getInstanceMethod(cls, focusSelfSelector), ownsMethod(cls, focusSelfSelector),
              takesNoArguments(focusSelfMethod, returning: ["B", "c"]),
              let focusMethod = class_getInstanceMethod(cls, focusSelector), ownsMethod(cls, focusSelector),
              takesNoArguments(focusMethod, returning: ["v"]) else { return false }
        hookFocusSelf(focusSelfMethod, focusSelfSelector)
        hookFocus(focusMethod, focusSelector)
        return true
    }

    /// Whether `method` takes only self and _cmd and returns one of `returning` (ObjC type encodings).
    nonisolated private static func takesNoArguments(_ method: Method, returning: Set<String>) -> Bool {
        guard method_getNumberOfArguments(method) == 2 else { return false }
        let encoded = method_copyReturnType(method)
        defer { free(encoded) }
        // Drop method qualifiers (const, in, out, oneway, ...) before the type itself.
        let kind = String(cString: encoded).drop(while: { "rnNoORV".contains($0) })
        return returning.contains(String(kind))
    }

    private static func hookFocusSelf(_ method: Method, _ selector: Selector) {
        typealias Call = @convention(c) (AnyObject, Selector) -> Bool
        let original = unsafeBitCast(method_getImplementation(method), to: Call.self)
        let block: @convention(block) (AnyObject) -> Bool = { object in
            let held = MainActor.assumeIsolated { () -> Bool in
                guard let view = object as? UIView else { return false }
                return hold(view) { _ = original($0, selector) }
            }
            // A held request counts as made, so React Native does not queue it again for its mount.
            return held ? true : original(object, selector)
        }
        method_setImplementation(method, imp_implementationWithBlock(block))
    }

    private static func hookFocus(_ method: Method, _ selector: Selector) {
        typealias Call = @convention(c) (AnyObject, Selector) -> Void
        let original = unsafeBitCast(method_getImplementation(method), to: Call.self)
        let block: @convention(block) (AnyObject) -> Void = { object in
            let held = MainActor.assumeIsolated { () -> Bool in
                guard let view = object as? UIView else { return false }
                return hold(view) { original($0, selector) }
            }
            if !held { original(object, selector) }
        }
        method_setImplementation(method, imp_implementationWithBlock(block))
    }

    /// Holds `view`'s request back if it is one of the player's own controls (the hand-off control or a
    /// guard control) under the guarded view's focus root, the guarded view has focus, and a press begun on
    /// it is down. Anything else runs at once.
    private static func hold(_ view: UIView, run: @escaping (UIView) -> Void) -> Bool {
        let guardNow = ledger.current
        guard let id = guardNow.guarded, view.accessibilityIdentifier != id, ledger.waits(view.accessibilityIdentifier),
              ledger.holds(id, now: now(), stale: staleMs),
              let picture = focusedGuarded(id), let root = playerRoot(picture),
              view.isDescendant(of: root) else { return false }
        deferred = Deferred(view: view, run: run, guardId: id, generation: guardNow.generation, picture: picture)
        traceLine?(["ev": "claim-deferred", "focus": id, "target": identifier(view), "pressing": ledger.pressing])
        scheduleExpiry(id)
        return true
    }

    /// One pending stale-expiry check, due when the latest press on `id` heard of goes stale. A press heard
    /// of again since (a key repeat) only moves the check on: it reschedules from the newer time.
    private static func scheduleExpiry(_ id: String) {
        expiry += 1
        let ticket = expiry
        let due = (ledger.latest(id) ?? now()) + staleMs - now()
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, due) / 1_000 + 0.05) {
            MainActor.assumeIsolated {
                guard expiry == ticket, let held = deferred, held.guardId == id else { return }
                ledger.prune(now: now(), stale: staleMs)
                if ledger.holds(id, now: now(), stale: staleMs) {
                    scheduleExpiry(id)
                } else {
                    release(reason: "stale")
                }
            }
        }
    }

    /// A press ended or was cancelled. Once no Left, Right or Select press that began on the guarded view
    /// is down: run the held request, if any; otherwise, after a Left or Right step that ended (not one
    /// cancelled) and left the guarded view focused, ask for its hand-off control if it is there (if not,
    /// its own mount claim comes through the gate later).
    private static func ended(stepped: Bool) {
        let guardNow = ledger.current
        guard let id = guardNow.guarded, !ledger.holds(id, now: now(), stale: staleMs) else { return }
        let generation = guardNow.generation
        if deferred != nil {
            release(reason: "ended")
        } else if stepped {
            DispatchQueue.main.async { MainActor.assumeIsolated { handOff(id, generation: generation) } }
        }
    }

    /// Runs the held request (async on main) if, by then, the guarded view it was held for still has focus
    /// under the same guard, and its view is in a window and can take focus. Otherwise it is dropped.
    private static func release(reason: String) {
        guard let latest = deferred else { return }
        deferred = nil
        queued = latest
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                // Dropped meanwhile (focus left, the guard changed), or already run by an earlier queued run.
                guard let held = queued else { return }
                queued = nil
                guard owns(held) else {
                    traceLine?(["ev": "claim-dropped", "target": identifier(held.view), "reason": "not-owner", "after": reason])
                    return
                }
                // A press begun on the picture since: hold it again until that one ends.
                if ledger.holds(held.guardId, now: now(), stale: staleMs) {
                    // A request held since is newer and wins.
                    if deferred == nil { deferred = held }
                    scheduleExpiry(held.guardId)
                    return
                }
                guard let view = held.view, view.window != nil, view.canBecomeFocused else {
                    traceLine?(["ev": "claim-released", "target": "gone", "reason": reason])
                    return
                }
                held.run(view)
                traceLine?(["ev": "claim-released", "target": identifier(view), "reason": reason, "focus": focused])
            }
        }
    }

    /// Whether the guard a request was held for is still the current one and its guarded view still has focus.
    private static func owns(_ held: Deferred) -> Bool {
        let guardNow = ledger.current
        guard guardNow.guarded == held.guardId, guardNow.generation == held.generation,
              let picture = held.picture else { return false }
        return focusedGuarded(held.guardId) === picture
    }

    /// Forgets a held or queued request (focus left the guarded view, the guard changed, the module ended).
    private static func drop(reason: String) {
        guard let held = deferred ?? queued else { return }
        deferred = nil
        queued = nil
        expiry += 1
        traceLine?(["ev": "claim-dropped", "target": identifier(held.view), "reason": reason, "focus": focused])
    }

    /// Drops a held or queued request made under a guard that is no longer the current one.
    private static func dropIfStale(reason: String) {
        guard let held = deferred ?? queued else { return }
        let guardNow = ledger.current
        if guardNow.guarded != held.guardId || guardNow.generation != held.generation { drop(reason: reason) }
    }

    private static func handOff(_ id: String, generation: Int) {
        let guardNow = ledger.current
        // A press begun on the picture since: its own end asks again.
        guard !ledger.holds(id, now: now(), stale: staleMs) else { return }
        guard guardNow.guarded == id, guardNow.generation == generation, let picture = focusedGuarded(id) else {
            traceLine?(["ev": "claim-dropped", "target": guardNow.handoff ?? "none", "reason": "not-owner", "after": "handoff"])
            return
        }
        guard let next = guardNow.handoff, let root = playerRoot(picture) else { return }
        guard let target = find(next, in: root), target.window != nil, target.canBecomeFocused else {
            traceLine?(["ev": "claim-direct", "focus": id, "target": "absent"])
            return
        }
        // Through the wrapped focusSelf: no press is down, so it runs at once.
        let selector = NSSelectorFromString("focusSelf")
        guard target.responds(to: selector) else { return }
        typealias Call = @convention(c) (AnyObject, Selector) -> Bool
        let call = unsafeBitCast(target.method(for: selector), to: Call.self)
        _ = call(target, selector)
        traceLine?(["ev": "claim-direct", "focus": id, "target": next, "after": focused])
    }

    /// The view with the identifier `id` that has focus now (the focused view or its nearest ancestor
    /// with that identifier), read from the key window's focus system; nil if focus is elsewhere.
    private static func focusedGuarded(_ id: String) -> UIView? {
        guard let window = keyWindow(),
              var view = UIFocusSystem.focusSystem(for: window)?.focusedItem as? UIView else { return nil }
        while view.accessibilityIdentifier != id {
            guard let parent = view.superview else { return nil }
            view = parent
        }
        return view
    }

    /// Where the player's own controls live: the guarded view's focus root, or its window without one.
    private static func playerRoot(_ picture: UIView) -> UIView? {
        if let root = focusRoot(picture) { return root }
        return picture.window
    }

    /// React Native's containingRootView: the nearest view, starting at `view`, that holds the preferred
    /// focus of the views inside it (RCTTVFocusRoot: the root view, or a modal's view).
    private static func focusRoot(_ view: UIView) -> UIView? {
        guard let root = NSProtocolFromString("RCTTVFocusRoot") else { return nil }
        var ancestor: UIView? = view
        while let current = ancestor {
            if current.conforms(to: root) { return current }
            ancestor = current.superview
        }
        return nil
    }

    /// The view under `root` with this accessibility identifier, breadth first.
    private static func find(_ id: String, in root: UIView) -> UIView? {
        var queue: [UIView] = [root]
        var index = 0
        while index < queue.count {
            let view = queue[index]
            index += 1
            if view.accessibilityIdentifier == id { return view }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }

    private static func keyWindow() -> UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).first(where: \.isKeyWindow)
    }

    /// Noted before dispatch: a press begins on the control focused as it arrives. Returns whether a Left
    /// or Right press that began on the guarded control ended (a cancelled one only clears its entry).
    private static func note(_ presses: Set<UIPress>) -> Bool {
        var stepped = false
        for press in presses where noted(press.type) {
            let at = now()
            switch press.phase {
            case .began:
                ledger.began(ObjectIdentifier(press), at: at, focus: focused, holds: press.type != .upArrow && press.type != .downArrow)
            case .changed, .stationary:
                ledger.touched(ObjectIdentifier(press), at: at)
            case .ended, .cancelled:
                let side = press.phase == .ended && (press.type == .leftArrow || press.type == .rightArrow)
                if ledger.finished(ObjectIdentifier(press), steps: side) { stepped = true }
            @unknown default:
                continue
            }
        }
        return stepped
    }

    nonisolated static func ownsMethod(_ cls: AnyClass, _ selector: Selector) -> Bool {
        var count: UInt32 = 0
        guard let methods = class_copyMethodList(cls, &count) else { return false }
        defer { free(methods) }
        for index in 0..<Int(count) where method_getName(methods[index]) == selector { return true }
        return false
    }

    nonisolated static func arrow(_ type: UIPress.PressType) -> Bool {
        type == .upArrow || type == .downArrow || type == .leftArrow || type == .rightArrow
    }

    nonisolated private static func noted(_ type: UIPress.PressType) -> Bool {
        arrow(type) || type == .select
    }

    /// The view's accessibility identifier, or its nearest ancestor's (as TVFocusMoves); `none` without.
    private static func identifier(_ view: UIView?) -> String {
        var ancestor = view
        while let current = ancestor {
            if let id = current.accessibilityIdentifier, !id.isEmpty { return id }
            ancestor = current.superview
        }
        return "none"
    }
}
#endif
