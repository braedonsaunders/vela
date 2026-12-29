// Apple TV: the player's press scope. The host renders it as the native ancestor of the player's picture
// and controls (packages/skin/src/widgets/player/chrome.tsx), so every remote press that begins inside the
// player passes its recognizers. They only watch: they note, for each press, when it began, ended or was
// cancelled, and the view it began on. The facts go to JavaScript (onPressFact), and requestFocus declines
// a focus request while a press that began inside the player is down. The lab trace (TVRemoteTrace) logs
// them.
#if os(tvOS)
import ExpoModulesCore
import UIKit
import VelaControls

/// One remote press's phase, as the scope's recognizer saw it. `id` is assigned when the press begins and
/// is the same for its end; `origin` is the identifier of the view it began on; `at` is the press's own
/// UIPress timestamp in milliseconds of system uptime.
struct TVPressFact {
    let id: Int
    let type: String
    let phase: String
    let origin: String
    let at: Double
    /// The token of the scope the press began in (the player's own; empty until the player sets it).
    var scope = ""
    /// Claim facts only (type `claim`, TVPressClaim.swift): the generation they belong to.
    var claim = 0
    /// A claim's terminal fact: the owner's state then (`listening`, `released` or `superseded`).
    var reason = ""
    /// A claim's terminal fact: whether the press's screen still took Menu then.
    var takesMenu = true
    /// A Left or Right `began`: the arrow claim took it (TVArrowClaim).
    var claimed = false
    /// A `key` fact (a claimed arrow's React Native event): its key action.
    var keyAction = -1

    var body: [String: Any] {
        var body: [String: Any] = ["id": id, "type": type, "phase": phase, "origin": origin, "at": at, "scope": scope]
        if type == "claim" { body["claim"] = claim }
        if !reason.isEmpty { body["reason"] = reason; body["takesMenu"] = takesMenu }
        if claimed { body["claimed"] = true }
        if phase == "key" { body["keyAction"] = keyAction }
        return body
    }
}

/// Observes the presses that reach its view and never takes part in them.
///
/// It must stay passive, or it would start eating presses for the whole player:
/// - `cancelsTouchesInView = false`, `delaysTouchesBegan = false`, `delaysTouchesEnded = false`. In UIKit
///   these three cover presses as well as touches (UIGestureRecognizer.h); `delaysTouchesEnded` defaults to
///   true, which would hold every press's end back until this recognizer fails.
/// - It recognizes simultaneously with every other recognizer and neither prevents nor can be prevented by one.
/// - It never sets its own state (UIKit resets it once its presses are over). Moving it to began or
///   recognized would cancel presses in the player's views.
/// Changing any of these makes UIKit delay or cancel presses meant for the player.
final class TVPressRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private struct Down {
        let id: Int
        let type: String
        let origin: String
        /// Retained while listed, so its address cannot be reused by another press under the same key.
        let press: UIPress
    }

    /// Presses that began inside the scope and have not ended or been cancelled.
    private var down: [ObjectIdentifier: Down] = [:]
    private static var count = 0
    var onFact: ((TVPressFact, UIPress) -> Void)?
    /// UIKit reset the recognizer with this many presses still listed (see reset()).
    var onReset: ((Int) -> Void)?

    init(types: [UIPress.PressType]) {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        requiresExclusiveTouchType = false
        allowedTouchTypes = []
        allowedPressTypes = types.map { NSNumber(value: $0.rawValue) }
        delegate = self
    }

    /// Presses that were still listed when UIKit reset the recognizer: their end will not reach it. UIKit
    /// keeps updating each UIPress object as its press goes on, so the retained object alone says when it is
    /// over; the scope's own responder methods only say when to look again (`wake`).
    private var lost: [ObjectIdentifier: Down] = [:]

    /// Presses inside the scope that are down now: the listed ones, and lost ones whose UIPress is not over.
    var pressing: Int {
        prune()
        return down.count + lost.count
    }

    /// Drops lost presses whose UIPress reads over (run on every read and every press this recognizer hears).
    private func prune() {
        lost = lost.filter { $0.value.press.phase != .ended && $0.value.press.phase != .cancelled }
    }

    /// The scope view's responder methods saw an end or cancel for this press. If it is a lost press, a
    /// `reset` fact with its id tells JavaScript to ask again; it stays lost (and down) until its UIPress reads
    /// over, because a responder cancel is not a release: a focus move cancels a press that is still held.
    func wake(_ press: UIPress) {
        // Looked up before pruning: by now the UIPress may already read over (a responder cancel), and that is
        // exactly when JavaScript must ask again.
        guard let known = lost[ObjectIdentifier(press)] else { return }
        prune()
        let at = (ProcessInfo.processInfo.systemUptime * 1_000_000).rounded() / 1_000
        onFact?(TVPressFact(id: known.id, type: known.type, phase: "reset", origin: known.origin, at: at), press)
    }

    /// Lab trace only: each lost press still retained, with the phase its UIPress reads now.
    var lostPhases: String {
        lost.values.map { "\($0.type):\(TVPressRecognizer.phaseName($0.press.phase))" }.sorted().joined(separator: ",")
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        prune()
        for press in presses {
            Self.count += 1
            let known = Down(id: Self.count, type: Self.name(press.type), origin: Self.identifier(press.responder), press: press)
            down[ObjectIdentifier(press)] = known
            lost[ObjectIdentifier(press)] = nil
            report(known, phase: "began", press)
        }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        finish(presses, phase: "ended")
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent) {
        finish(presses, phase: "cancelled")
    }

    /// UIKit is done with this recognizer. A press still listed was never reported as over and its end will
    /// not reach this recognizer now: it is kept as lost, not taken to be up, and counts as down until its own
    /// UIPress reads ended or cancelled. No end is invented and no timer runs.
    override func reset() {
        let listed = down.count
        super.reset()
        prune()
        lost.merge(down) { _, new in new }
        down.removeAll()
        onReset?(listed)
    }

    /// Forgets every press without reporting it: the scope left its window, or the app resigned active
    /// (a press interrupted by sleep or Control Center may never end; none survives backgrounding).
    func forget() {
        down.removeAll()
        lost.removeAll()
    }

    private func finish(_ presses: Set<UIPress>, phase: String) {
        prune()
        for press in presses {
            guard let known = down.removeValue(forKey: ObjectIdentifier(press)) else { continue }
            report(known, phase: phase, press)
        }
    }

    private func report(_ known: Down, phase: String, _ press: UIPress) {
        if press.type == .menu, phase == "ended" || phase == "cancelled" {
            MainActor.assumeIsolated { TVClaimLedger.shared.finished(press, phase: phase) }
        }
        let at = (press.timestamp * 1_000_000).rounded() / 1_000
        onFact?(TVPressFact(id: known.id, type: known.type, phase: phase, origin: known.origin, at: at), press)
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    /// Lets the claim decide a Menu press as soon as any recognizer meets it (TVPressClaim.swift); every press
    /// is still received.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive press: UIPress) -> Bool {
        if press.type == .menu { MainActor.assumeIsolated { _ = TVClaimLedger.shared.decide(press, asker: "scope") } }
        return true
    }

    static func phaseName(_ phase: UIPress.Phase) -> String {
        switch phase {
        case .began: return "began"
        case .changed: return "changed"
        case .stationary: return "stationary"
        case .ended: return "ended"
        case .cancelled: return "cancelled"
        @unknown default: return "phase\(phase.rawValue)"
        }
    }

    static func name(_ type: UIPress.PressType) -> String {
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

    /// The responder's accessibility identifier, or its nearest ancestor's (a view controller's view counts);
    /// `none` without one, which means unknown, not any particular control.
    static func identifier(_ responder: UIResponder?) -> String {
        var ancestor = responder as? UIView ?? (responder as? UIViewController)?.viewIfLoaded
        while let current = ancestor {
            if let id = current.accessibilityIdentifier, !id.isEmpty { return id }
            ancestor = current.superview
        }
        return "none"
    }
}

/// React Native's view command entry (RCTComponentViewProtocol handleCommand:args:), declared here so the
/// call is typed; `requestTVFocus` is the command a JavaScript ref's requestTVFocus() sends.
@objc private protocol ReactViewCommands {
    func handleCommand(_ commandName: NSString, args: NSArray)
}

/// The player's press scope view: a plain container holding the recognizers.
final class TVPressScope: ExpoView {
    /// Lab trace only (TVRemoteTrace): every fact of every scope, with the press it came from; resets; requests.
    @MainActor static var trace: ((TVPressFact, UIPress, UIGestureRecognizer) -> Void)?
    @MainActor static var traceReset: ((UIGestureRecognizer, Int) -> Void)?
    @MainActor static var traceRequest: ((String, String, Int, String) -> Void)?
    @MainActor static var traceResponder: ((Set<UIPress>, String) -> Void)?
    /// The module's JavaScript, while it listens for press facts.
    @MainActor static var emit: ((TVPressFact) -> Void)?
    /// The module instance that set `emit` (a reload makes a new one; the old one must not clear it).
    @MainActor static var emitOwner: ObjectIdentifier?
    @MainActor private static let scopes = NSHashTable<TVPressScope>.weakObjects()

    /// Two recognizers, both with the same passive settings (TVPressRecognizer), because Menu needs its own:
    /// UIKit resets a recognizer right after it sees a Menu press end, and a reset recognizer never hears the
    /// end or cancel of an arrow that was held across that Menu press. With one recognizer for every key, that
    /// arrow (the Back, Right hand-off) would never get its ended or cancelled fact, and only its retained
    /// UIPress would show when it is up. Seen on the tvOS 26.5 simulator in 4 of 4 such presses; with Menu
    /// apart, 0 of 18.
    private let recognizers = [
        TVPressRecognizer(types: [.upArrow, .downArrow, .leftArrow, .rightArrow, .select, .playPause]),
        TVPressRecognizer(types: [.menu]),
    ]
    private var resign: NSObjectProtocol?
    /// The mounted player's token (its `scope` prop): every fact carries it, and requests resolve their
    /// target only inside the scope that has it.
    @MainActor var scope = ""

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        for recognizer in recognizers {
            recognizer.onFact = { [weak self, weak recognizer] fact, press in
                MainActor.assumeIsolated {
                    var fact = fact
                    fact.scope = self?.scope ?? ""
                    if fact.phase == "began", press.type == .leftArrow || press.type == .rightArrow {
                        fact.claimed = TVArrowClaim.shared.decide(press)
                        TVArrowClaim.shared.note(press, id: fact.id, scope: fact.scope)
                    }
                    TVPressScope.emit?(fact)
                    guard let recognizer else { return }
                    TVPressScope.trace?(fact, press, recognizer)
                }
            }
            // A reset with a press still listed: JavaScript hears a `reset` fact, a moment to ask again (the lost
            // press stays down for requestFocus until its UIPress is over).
            recognizer.onReset = { [weak self, weak recognizer] listed in
                MainActor.assumeIsolated {
                    if let recognizer { TVPressScope.traceReset?(recognizer, listed) }
                    guard listed > 0 else { return }
                    let at = (ProcessInfo.processInfo.systemUptime * 1_000_000).rounded() / 1_000
                    TVPressScope.emit?(TVPressFact(id: 0, type: "none", phase: "reset", origin: "none", at: at, scope: self?.scope ?? ""))
                }
            }
            addGestureRecognizer(recognizer)
        }
        MainActor.assumeIsolated { TVPressScope.scopes.add(self) }
        // No press survives resigning active (one interrupted by sleep or Control Center may never end).
        resign = NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.forget() }
        }
    }

    private func forget() {
        recognizers.forEach { $0.forget() }
    }

    deinit {
        if let resign { NotificationCenter.default.removeObserver(resign) }
    }

    // Presses reach this view through the responder chain when the focused control inside it passes them on
    // (UIKit's default). Only used to wake JavaScript for a press a recognizer lost; every press is passed on.
    // This cannot deliver once the control the press began on has left the window.
    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        for press in presses { recognizers.forEach { $0.wake(press) } }
        TVPressScope.traceResponder?(presses, "ended")
        super.pressesEnded(presses, with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        for press in presses { recognizers.forEach { $0.wake(press) } }
        TVPressScope.traceResponder?(presses, "cancelled")
        super.pressesCancelled(presses, with: event)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            forget()
            TVClaimLedger.shared.scopeLeft()
        } else {
            TVClaimLedger.shared.retryWaiting()
        }
    }

    /// The scope in a window with this token, if exactly one has it (TVPressClaim.swift arms on it).
    @MainActor
    static func live(_ token: String) -> TVPressScope? {
        let found = scopes.allObjects.filter { $0.window != nil && $0.scope == token }
        return found.count == 1 ? found[0] : nil
    }

    /// Presses that began inside this scope and are down, both recognizers together (lost ones included).
    var pressing: Int { recognizers.reduce(0) { $0 + $1.pressing } }
    /// Lab trace only: the lost presses of both recognizers with their UIPress phase now.
    var lostPhases: String { recognizers.map(\.lostPhases).filter { !$0.isEmpty }.joined(separator: ",") }

    /// Asks focus for the player control whose identifier (testID) is `target`, inside the scope whose token
    /// is `scope` (every live scope when none is given). Declined while a press that began inside that scope
    /// is down, or may be: moving focus then would cancel it. Read on the main thread, where the recognizers
    /// write, in the same call that sends the command. Otherwise React Native's own requestTVFocus command is
    /// sent to that control and the request is granted (asked, not landed). No queue, timer or retry here:
    /// JavaScript asks again on the next ended, cancelled or reset fact. A target that is not mounted in that
    /// scope, or found in two, is an error.
    @MainActor
    static func requestFocus(_ target: String, scope token: String? = nil) throws -> String {
        let live = scopes.allObjects.filter { $0.window != nil && (token == nil || $0.scope == token) }
        let found = live.compactMap { scope in find(target, in: scope).map { (scope, $0) } }
        guard let first = found.first else {
            traceRequest?(target, "missing", 0, "")
            throw Exception(name: "PlayerFocusTargetMissing", description: "No mounted player control \(target)")
        }
        // Without a token (or with two scopes sharing one), a control found in two mounted scopes is not guessed between.
        guard found.count == 1 else {
            traceRequest?(target, "ambiguous", 0, "")
            throw Exception(name: "PlayerFocusTargetAmbiguous", description: "Player control \(target) is mounted in \(found.count) players")
        }
        let (scope, view) = first
        let pressing = scope.pressing
        // Lab trace only: read only while tracing.
        let lost = traceRequest == nil ? "" : scope.lostPhases
        if pressing > 0 {
            traceRequest?(target, "declined", pressing, lost)
            return "declined"
        }
        if let native = view as? PlaybackControlsFocusTarget {
            native.requestPlaybackFocus()
        } else if view.responds(to: #selector(ReactViewCommands.handleCommand(_:args:))) {
            (view as AnyObject).handleCommand?("requestTVFocus", args: [])
        } else {
            traceRequest?(target, "missing", 0, lost)
            throw Exception(name: "PlayerFocusTargetMissing", description: "Player control \(target) takes no focus command")
        }
        traceRequest?(target, "granted", 0, lost)
        return "granted"
    }

    /// The view under `root` with this accessibility identifier, breadth first.
    @MainActor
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
}
#endif
