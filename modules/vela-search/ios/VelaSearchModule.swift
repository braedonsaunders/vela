import ExpoModulesCore
import UIKit
import os

#if os(tvOS)
import ObjectiveC
import React

/// Apple TV search: the system's search screen (UISearchController in a
/// UISearchContainerViewController) with its keyboard, dictation and the iPhone remote keyboard.
/// The results below it stay React: the view's React children are mounted in the search
/// controller's results view, sized by the frame `onResultsLayout` reports.
public final class VelaSearchModule: Module {
    private var requestObserver: NSObjectProtocol?

    public func definition() -> ModuleDefinition {
        Name("VelaSearch")
        // The system's in-app search (the app's search intent) handed over a term: JS takes it.
        Events("onSearchRequest")
        Function("takeSearchRequest") { () -> String? in VelaSearchRequests.take() }
        OnCreate {
            requestObserver = NotificationCenter.default.addObserver(forName: VelaSearchRequests.delivered, object: nil, queue: nil) { [weak self] _ in
                self?.sendEvent("onSearchRequest", [:])
            }
        }
        OnDestroy {
            if let requestObserver { NotificationCenter.default.removeObserver(requestObserver) }
        }
        View(VelaSearchView.self) {
            Events("onChangeText", "onSubmit", "onResultsLayout", "onLeave")
            Prop("placeholder") { (view: VelaSearchView, placeholder: String) in view.placeholder = placeholder }
            Prop("appearance") { (view: VelaSearchView, appearance: String) in view.setAppearance(appearance) }
            Prop("active") { (view: VelaSearchView, active: Bool) in view.setActive(active) }
            // A new number asks for focus to move into the results (after Return found something).
            Prop("focusResults") { (view: VelaSearchView, serial: Int) in view.focusResults(serial) }
            // A new serial puts its text in the field once (a query that arrived from outside);
            // typing and dictation are never overwritten.
            Prop("seed") { (view: VelaSearchView, seed: SearchSeed) in view.seed(seed.text, serial: seed.serial) }
        }
    }
}

struct SearchSeed: Record {
    @Field var text: String = ""
    @Field var serial: Int = 0
}

/// Terms the system's in-app search hands the app (a short press of the remote's Siri button, then
/// dictation). The app target's search intent delivers them, possibly before React has started:
/// the latest waits here until JS takes it.
public enum VelaSearchRequests {
    static let delivered = Notification.Name("VelaSearchRequestDelivered")
    private static let lock = NSLock()
    private static var pending: String?

    public static func deliver(_ term: String) {
        lock.lock()
        pending = term
        lock.unlock()
        log.debug("in-app search request delivered")
        NotificationCenter.default.post(name: delivered, object: nil)
    }

    static func take() -> String? {
        lock.lock()
        defer { pending = nil; lock.unlock() }
        return pending
    }
}

/// The results area: React's children go in its view.
final class VelaSearchResultsController: UIViewController {
    var onLayout: (() -> Void)?
    override func loadView() {
        view = UIView()
        view.backgroundColor = .clear
    }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        onLayout?()
    }
}

/// The container, with a one-shot preferred focus so focus can be sent into the results.
final class VelaSearchContainerController: UISearchContainerViewController {
    weak var host: VelaSearchView?
    var preferred: [UIFocusEnvironment]?
    override var preferredFocusEnvironments: [UIFocusEnvironment] {
        if let preferred {
            self.preferred = nil
            return preferred
        }
        return super.preferredFocusEnvironments
    }
}

final class VelaSearchController: UISearchController {
    weak var host: VelaSearchView?

    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        host?.installSelectFilters()
        host?.noteKeyboard(context.nextFocusedItem)
    }
}

/// Reject individual presses before React's Select recognizers can cancel the keyboard's press. React
/// puts them on its root and on every selectable view, focus guides included, so any view around this
/// one can hold them (the boundary around the app's screens does).
/// The recognizer retains this filter for its lifetime. UIKit's delegate reference and our
/// reference to React's original delegate are both weak.
private final class KeyboardSelectFilter: NSObject, UIGestureRecognizerDelegate {
    private static var association: UInt8 = 0
    private weak var original: UIGestureRecognizerDelegate?

    private init(original: UIGestureRecognizerDelegate?) {
        self.original = original
    }

    static func install(on view: UIView) {
        for case let recognizer as RCTTVRemoteSelectGestureRecognizer in view.gestureRecognizers ?? [] {
            guard !(recognizer.delegate is KeyboardSelectFilter) else { continue }
            let filter = KeyboardSelectFilter(original: recognizer.delegate)
            objc_setAssociatedObject(recognizer, &association, filter, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
            recognizer.delegate = filter
        }
    }

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive press: UIPress) -> Bool {
        if press.type == .select, let window = recognizer.view?.window, keyboardHasFocus(in: window) {
            return false
        }
        return original?.gestureRecognizer?(recognizer, shouldReceive: press) ?? true
    }

    private func keyboardHasFocus(in window: UIWindow) -> Bool {
        guard UIApplication.shared.applicationState == .active else { return false }
        var environment: UIFocusEnvironment? = UIFocusSystem.focusSystem(for: window)?.focusedItem
        while let current = environment {
            if current is VelaSearchResultsController { return false }
            if let search = current as? VelaSearchController {
                return search.host?.hasVisibleKeyboard(in: window) == true
            }
            if let container = current as? VelaSearchContainerController {
                return container.host?.hasVisibleKeyboard(in: window) == true
            }
            environment = current.parentFocusEnvironment
        }
        return false
    }

    // UIKit can cache delegate capabilities. Keep this selector callable even after
    // React releases its handler and detaches the recognizers.
    func gestureRecognizer(
        _ recognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
        original?.gestureRecognizer?(recognizer, shouldRecognizeSimultaneouslyWith: other) ?? false
    }
}

private let log = Logger(subsystem: "app.ether.vela", category: "search")

final class VelaSearchView: ExpoView, UISearchResultsUpdating, UISearchBarDelegate, UIGestureRecognizerDelegate {
    let onChangeText = EventDispatcher()
    let onSubmit = EventDispatcher()
    let onResultsLayout = EventDispatcher()
    /// Menu on the keyboard: the viewer is leaving search (React pops the route).
    let onLeave = EventDispatcher()

    private let results = VelaSearchResultsController()
    private let search: VelaSearchController
    private let container: VelaSearchContainerController
    private var text = ""
    private var reported = CGRect.null
    private var serial = 0
    private var active = true
    private var openedFocus = false
    private weak var observed: UIScrollView?
    private let menu = UITapGestureRecognizer()
    private var insetSettled = false
    /// Results come and go with the query (React mounts a new scroll view): checked while shown.
    private var watch: Timer?

    var placeholder: String {
        get { search.searchBar.placeholder ?? "" }
        set { search.searchBar.placeholder = newValue }
    }

    required init(appContext: AppContext? = nil) {
        search = VelaSearchController(searchResultsController: results)
        container = VelaSearchContainerController(searchController: search)
        super.init(appContext: appContext)
        backgroundColor = .clear
        search.host = self
        container.host = self
        search.searchResultsUpdater = self
        let bar = search.searchBar
        bar.delegate = self
        bar.autocapitalizationType = .none
        bar.autocorrectionType = .no
        bar.returnKeyType = .search
        setAppearance("dark")
        container.view.backgroundColor = .clear
        results.onLayout = { [weak self] in self?.resultsLaidOut() }
        menu.addTarget(self, action: #selector(menuPressed))
        menu.allowedPressTypes = [NSNumber(value: UIPress.PressType.menu.rawValue)]
        menu.delegate = self
        addGestureRecognizer(menu)
    }

    func setAppearance(_ appearance: String) {
        let light = appearance == "light"
        let style: UIUserInterfaceStyle = light ? .light : .dark
        search.searchBar.keyboardAppearance = light ? .light : .dark
        search.overrideUserInterfaceStyle = style
        container.overrideUserInterfaceStyle = style
    }

    // MARK: React children live in the results view

    override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
        results.loadViewIfNeeded()
        results.view.insertSubview(childComponentView, at: min(index, results.view.subviews.count))
        setNeedsLayout()
    }

    override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
        childComponentView.removeFromSuperview()
    }

    // MARK: Hosting the container

    override func didMoveToWindow() {
        super.didMoveToWindow()
        watch?.invalidate()
        watch = nil
        guard window != nil else { return }
        attach()
        installSelectFilters()
        watch = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.observeResultsScroll() }
        if !openedFocus {
            openedFocus = true
            DispatchQueue.main.async { [weak self] in self?.openOnKeyboard(attempt: 0) }
        }
    }

    override func removeFromSuperview() {
        watch?.invalidate()
        watch = nil
        detach()
        super.removeFromSuperview()
    }

    private func attach() {
        guard container.parent == nil, let parent = owningController() else { return }
        parent.addChild(container)
        container.view.frame = bounds
        container.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(container.view)
        container.didMove(toParent: parent)
    }

    private func detach() {
        guard container.parent != nil else { return }
        container.willMove(toParent: nil)
        container.view.removeFromSuperview()
        container.removeFromParent()
    }

    private func owningController() -> UIViewController? {
        var responder: UIResponder? = superview
        while let current = responder {
            if let controller = current as? UIViewController { return controller }
            responder = current.next
        }
        return nil
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        container.view.frame = bounds
        resultsLaidOut()
    }

    /// React lays its results out in the frame the system gives the results view.
    private func resultsLaidOut() {
        guard results.isViewLoaded, container.parent != nil else { return }
        let frame = results.view.convert(results.view.bounds, to: self)
        if frame != reported, frame.width > 0, frame.height > 0 {
            reported = frame
            onResultsLayout(["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height])
        }
        observeResultsScroll()
    }

    /// The keyboard scrolls away as the results scroll, as in the system's own search screens.
    /// Observing a scroll view makes the results view full screen with the field and keyboard as
    /// its top safe area: the results' scroll view (React's, which ignores safe areas by default)
    /// takes that inset, so the results start below the keyboard and scroll up under it.
    private func observeResultsScroll() {
        guard results.isViewLoaded, let scroll = firstScrollView(in: results.view) else { return }
        // React recycles native views: a new results scroll can be the last one, its props reset
        // (no inset adjustment), so the keyboard's inset is taken again then too.
        if observed !== scroll || scroll.contentInsetAdjustmentBehavior != .scrollableAxes {
            observed = scroll
            insetSettled = false
            scroll.contentInsetAdjustmentBehavior = .scrollableAxes
            search.searchControllerObservedScrollView = scroll
        }
        let top = scroll.adjustedContentInset.top
        if !insetSettled, top > 0 {
            insetSettled = true
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: -top), animated: false)
        }
    }

    private func firstScrollView(in root: UIView) -> UIScrollView? {
        var queue = root.subviews
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if let scroll = view as? UIScrollView { return scroll }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }

    // MARK: Text

    private var seeded = 0

    /// A query from outside the field (the search address, the system's in-app search) shown in it.
    /// React has already searched it; the text is noted first so the field's update is not reported
    /// back as typing.
    func seed(_ value: String, serial next: Int) {
        guard next != seeded else { return }
        seeded = next
        text = value
        search.searchBar.text = value
    }

    func updateSearchResults(for searchController: UISearchController) {
        let next = searchController.searchBar.text ?? ""
        guard next != text else { return }
        text = next
        onChangeText(["text": next, "emittedAt": Date().timeIntervalSince1970 * 1000])
    }

    /// Return on the iPhone remote keyboard: tvOS ends editing and moves focus down into the
    /// results itself (the search button callback is for a hardware keyboard). Either way the
    /// text is searched at once; `focused` says whether focus already reached the results, else
    /// React asks for it once the results for this text have drawn.
    func searchBarSearchButtonClicked(_ searchBar: UISearchBar) { finishedTyping() }
    func searchBarTextDidEndEditing(_ searchBar: UISearchBar) { finishedTyping() }

    private func finishedTyping() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let self, self.window != nil else { return }
            let value = self.search.searchBar.text ?? ""
            self.text = value
            self.onSubmit(["text": value, "focused": self.focusInResults()])
        }
    }

    /// Whether focus is on what was found. tvOS's own move on Return lands on whatever is nearest
    /// under the keyboard, which can be the screen's Back: that does not count.
    private func focusInResults() -> Bool {
        guard results.isViewLoaded, let focused = UIFocusSystem(for: self)?.focusedItem as? UIView else { return false }
        return focused.isDescendant(of: results.view) && !isBack(focused)
    }

    private static let backID = "search-back"

    private func isBack(_ view: UIView) -> Bool {
        var current: UIView? = view
        while let next = current, next !== results.view {
            if next.accessibilityIdentifier == Self.backID { return true }
            current = next.superview
        }
        return false
    }

    // MARK: Menu

    /// Where focus is on this screen.
    private enum Place { case results, keyboard, elsewhere }

    private func focusPlace() -> Place {
        guard let item = UIFocusSystem(for: self)?.focusedItem else { return .elsewhere }
        if results.isViewLoaded, within(item, results) { return .results }
        // The search controller is presented over the container (its own presentation, beside the
        // container's view in this one), so the keyboard's keys sit under it, not the container.
        if within(item, search) || within(item, container) { return .keyboard }
        return .elsewhere
    }

    /// Whether a focus item lies in an environment (the keyboard's keys need not be views).
    private func within(_ item: UIFocusEnvironment, _ environment: UIFocusEnvironment) -> Bool {
        var current: UIFocusEnvironment? = item
        while let next = current {
            if next === environment { return true }
            current = next.parentFocusEnvironment
        }
        return false
    }

    /// Menu steps back one level, as in the system's search screens: from the results up to the
    /// keyboard, and from the keyboard out of search. Left alone, tvOS dismisses the screen's modal
    /// in UIKit underneath React Navigation (the route stays mounted) or, with the press unclaimed,
    /// leaves the app; so this recognizer takes every Menu while focus is on this screen, and the
    /// navigation stack's own Menu recognizers wait for it to fail. Leaving is React's: it pops
    /// the route, which dismisses the screen.
    @objc private func menuPressed() {
        switch focusPlace() {
        case .results:
            log.debug("menu: results to keyboard")
            // The keyboard must be back on screen before focus can move to it.
            if let observed { observed.setContentOffset(CGPoint(x: 0, y: -observed.adjustedContentInset.top), animated: false) }
            DispatchQueue.main.async { [weak self] in self?.returnToKeyboard(attempt: 0) }
        case .keyboard:
            log.debug("menu: leave search")
            onLeave([:])
        case .elsewhere:
            break
        }
    }

    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard recognizer === menu else { return super.gestureRecognizerShouldBegin(recognizer) }
        return active && window != nil && focusPlace() != .elsewhere
    }

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        recognizer === menu && other.allowedPressTypes.contains(NSNumber(value: UIPress.PressType.menu.rawValue))
    }

    // MARK: Focus

    func setActive(_ on: Bool) {
        let returning = on && !active
        active = on
        container.view.isUserInteractionEnabled = on
        if returning { restoreFocus(attempt: 0) }
    }

    fileprivate func installSelectFilters() {
        var ancestor = window == nil ? nil : superview
        while let view = ancestor {
            KeyboardSelectFilter.install(on: view)
            ancestor = view.superview
        }
    }

    fileprivate func hasVisibleKeyboard(in host: UIWindow) -> Bool {
        guard active, window === host else { return false }
        // React Activity can hide an ancestor while this view stays mounted and active.
        var ancestor: UIView? = self
        while let view = ancestor {
            guard !view.isHidden, view.isUserInteractionEnabled, view.alpha > 0.01 else { return false }
            ancestor = view.superview
        }
        return true
    }

    /// What had focus here last: a title page opened from the results takes focus away, and when
    /// it closes focus must come back here, or the remote's presses go nowhere (Menu then leaves
    /// search). React's own request lands while the screen still refuses focus, so retry briefly.
    private weak var lastFocused: UIView?

    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        installSelectFilters()
        noteKeyboard(context.nextFocusedItem)
        if let next = context.nextFocusedView, next.isDescendant(of: self) { lastFocused = next }
    }

    /// The screen opens on the keyboard. The system refuses focus while the screen is still coming
    /// in, and with no other control on it nothing would take focus afterwards: ask until it has it.
    private func openOnKeyboard(attempt: Int) {
        guard active, window != nil, focusPlace() == .elsewhere else { return }
        requestFocus(container)
        guard attempt < 30 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.openOnKeyboard(attempt: attempt + 1) }
    }

    /// The system's keyboard as it last had focus. Asked for by the field, focus goes nowhere, and the
    /// container prefers what was found; only the keyboard itself brings it back to its keys.
    private weak var keyboard: UIFocusItem?

    fileprivate func noteKeyboard(_ item: UIFocusItem?) {
        guard let item, !within(item, results), within(item, search) || within(item, container) else { return }
        keyboard = item
    }

    private func returnToKeyboard(attempt: Int) {
        guard active, window != nil, focusPlace() != .keyboard else { return }
        requestFocus(keyboard ?? container)
        guard attempt < 10 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.returnToKeyboard(attempt: attempt + 1) }
    }

    private func restoreFocus(attempt: Int) {
        guard active, window != nil else { return }
        if let focused = UIFocusSystem(for: self)?.focusedItem as? UIView, focused.isDescendant(of: self) { return }
        if let target = lastFocused, target.window != nil { requestFocus(target) } else { requestFocus(keyboard ?? container) }
        guard attempt < 10 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.restoreFocus(attempt: attempt + 1) }
    }

    func focusResults(_ next: Int) {
        guard next != serial else { return }
        serial = next
        if next > 0 { focusResults(serial: next, attempt: 0) }
    }

    private func focusResults(serial request: Int, attempt: Int) {
        guard request == serial, window != nil, active else { return }
        results.view.layoutIfNeeded()
        if let target = firstFocusable(in: results.view) {
            container.preferred = [target]
            requestFocus(target)
            if target.isFocused { return }
        }
        // Results may still be laying out: try again briefly.
        guard attempt < 15 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            self?.focusResults(serial: request, attempt: attempt + 1)
        }
    }

    /// The top-left-most focusable view showing in the results, past the screen's own Back (React's
    /// `search-back`): Return goes to what was found.
    private func firstFocusable(in root: UIView) -> UIView? {
        var best: (view: UIView, frame: CGRect)?
        func walk(_ view: UIView) {
            if view.isHidden || view.alpha < 0.01 || view.accessibilityIdentifier == Self.backID { return }
            if view.canBecomeFocused {
                let frame = view.convert(view.bounds, to: root)
                guard frame.intersects(root.bounds) else { return }
                if let current = best {
                    // One row is what overlaps vertically (a chip inset in its group sits a little
                    // lower than the drop-downs beside it): there, the leftmost; else the higher.
                    let sameRow = frame.minY < current.frame.maxY && current.frame.minY < frame.maxY
                    if sameRow ? frame.minX >= current.frame.minX : frame.minY >= current.frame.minY { return }
                }
                best = (view, frame)
                return
            }
            view.subviews.forEach(walk)
        }
        walk(root)
        return best?.view
    }

    /// react-native-tvos keeps an explicit preferred focus on its hosting root; ask through it,
    /// then through the focus system.
    private func requestFocus(_ environment: UIFocusEnvironment) {
        var ancestor: UIView? = self
        while let view = ancestor {
            if let root = view as? RCTSurfaceHostingProxyRootView {
                root.reactPreferredFocusEnvironments = [environment]
                root.setNeedsFocusUpdate()
                root.updateFocusIfNeeded()
                break
            }
            ancestor = view.superview
        }
        if let system = UIFocusSystem(for: self) {
            system.requestFocusUpdate(to: environment)
            system.updateFocusIfNeeded()
        }
    }
}

#else

/// Search uses the platform's own text fields outside tvOS.
public final class VelaSearchModule: Module {
    public func definition() -> ModuleDefinition {
        Name("VelaSearch")
    }
}

#endif
