import ExpoModulesCore
import React
import UIKit
import os

// Uniform slots allow inverting a rect to an index range without walking the lineup.
private final class ListLayout: UICollectionViewLayout {
    var rowHeight: CGFloat = 44
    var bottom: CGFloat = 0
    var columns = 1
    var rtl = false
    var lineCount: Int { (count + columns - 1) / columns }
    private var count: Int { collectionView?.numberOfItems(inSection: 0) ?? 0 }

    override var collectionViewContentSize: CGSize {
        CGSize(width: collectionView?.bounds.width ?? 0, height: CGFloat(lineCount) * rowHeight + bottom)
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        let start = max(0, Int(floor(rect.minY / rowHeight)) * columns)
        let end = min(count, Int(ceil(rect.maxY / rowHeight)) * columns)
        guard start < end else { return [] }
        return (start..<end).compactMap { layoutAttributesForItem(at: IndexPath(item: $0, section: 0)) }
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard indexPath.item >= 0, indexPath.item < count else { return nil }
        let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        let width = (collectionView?.bounds.width ?? 0) / CGFloat(columns)
        let column = indexPath.item % columns
        attributes.frame = CGRect(x: CGFloat(rtl ? columns - 1 - column : column) * width,
                                  y: CGFloat(indexPath.item / columns) * rowHeight, width: width, height: rowHeight)
        return attributes
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        collectionView?.bounds.width != newBounds.width
    }
}

private final class DecodeRequest: @unchecked Sendable {
    private let lock = NSLock()
    private var latest = 0

    func begin() -> Int {
        lock.lock()
        defer { lock.unlock() }
        latest += 1
        return latest
    }

    func isCurrent(_ ticket: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return latest == ticket
    }
}

final class VelaListView: ExpoView, UICollectionViewDataSource, UICollectionViewDelegate, UIGestureRecognizerDelegate {
    let onPick = EventDispatcher(), onRowFocus = EventDispatcher(), onRowMenu = EventDispatcher()
    let onSide = EventDispatcher()
    var sideKeys = false
    var immediateFocus = false
    let onClose = EventDispatcher(), onWindow = EventDispatcher(), onRowAction = EventDispatcher()
    private let listLayout = ListLayout()
    private lazy var collection = UICollectionView(frame: .zero, collectionViewLayout: listLayout)
    private static let decoder = DispatchQueue(label: "app.ether.vela.list.decode", qos: .userInitiated)
    private var generation = -1
    private var rows: [ListRow] = []
    private var overrides: [Int: ListRow] = [:]
    private var pendingPatch: ListPatch?
    private var patchGeneration = -1
    private let requestedData = DecodeRequest()
    private let requestedPatch = DecodeRequest()
    private func row(at index: Int) -> ListRow { overrides[index] ?? rows[index] }
    private var indices: [String: Int] = [:]
    private var palette = ListPalette([:])
    private var paletteJSON = ""
    private var stylingChanged = false
    private var preferred: IndexPath?
    private weak var opener: UIView?
    private var tookFocus = false
    private var focusAttempts = 0
    private var focusQueued = false
    private var focusWork: DispatchWorkItem?
    private var windowWork: DispatchWorkItem?
    private var lastFocus: CFTimeInterval = 0
    private var lastWindow: CFTimeInterval = 0
    private var visibleRange: ListWindow?
    private var topCommand = 0
    private var lastFrame: CFTimeInterval = 0
    private var started: CFTimeInterval = 0
    private var frameCount = 0
    private var worstFrame: CFTimeInterval = 0
    private var keys: [TimeInterval] = []
    private var displayLink: CADisplayLink?
    private lazy var longPress = UILongPressGestureRecognizer(target: self, action: #selector(openMenu(_:)))
    private var lastFocused: IndexPath?
    #if os(tvOS)
    private static let focusLog = Logger(subsystem: "app.ether.vela", category: "native-list")
    private lazy var menuPress = UITapGestureRecognizer(target: self, action: #selector(handleMenuPress(_:)))
    private var glideLink: CADisplayLink?
    private var glideOffset: CGPoint?
    private var glideTime: CFTimeInterval = 0
    private var lastGlideFocus: CFTimeInterval = 0
    #endif
    var selected = ""
    var initialFocus = ""
    var active = true
    var autoFocus = false
    private var revealPending = false
    #if os(iOS)
    private var revealedMenuChoice: String?
    #endif
    var trap = false
    var columns = 1
    var still = false
    var rtl = false
    var fontScale: CGFloat = 1
    var bottomPadding: CGFloat = 0
    var statusBarTop = false
    var diagnostics = false
    var dismissible = false
    var observeFocus = false
    var observeWindow = false
    var hasRowMenu = false
    private var isMenu: Bool { autoFocus && (trap || dismissible) }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        collection.register(DrawnCell.self, forCellWithReuseIdentifier: "row")
        collection.dataSource = self
        collection.delegate = self
        collection.backgroundColor = .clear
        collection.showsVerticalScrollIndicator = false
        collection.contentInsetAdjustmentBehavior = .never
        #if os(iOS)
        collection.scrollsToTop = false
        #else
        collection.remembersLastFocusedIndexPath = true
        longPress.allowedPressTypes = [NSNumber(value: UIPress.PressType.select.rawValue)]
        menuPress.allowedPressTypes = [NSNumber(value: UIPress.PressType.select.rawValue)]
        menuPress.delegate = self
        menuPress.require(toFail: longPress)
        let sidePressTypes: [UIPress.PressType] = [.leftArrow, .rightArrow]
        for side in sidePressTypes {
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleSidePress(_:)))
            tap.allowedPressTypes = [NSNumber(value: side.rawValue)]
            tap.allowedTouchTypes = []
            tap.delegate = self
            collection.addGestureRecognizer(tap)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(remoteGlide(_:)),
            name: Notification.Name("RCTTVNavigationEventNotification"), object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(focusMovementFailed(_:)),
            name: UIFocusSystem.movementDidFailNotification, object: nil)
        #endif
        longPress.isEnabled = false
        collection.addGestureRecognizer(longPress)
        addSubview(collection)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        collection.frame = bounds
        #if os(iOS)
        revealMenuChoice()
        #endif
        if revealPending, let preferred, collection.bounds.height > 0 {
            reveal(preferred)
            revealPending = false
        }
        acquireFocus()
        requestWindow()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        #if os(tvOS)
        menuPress.view?.removeGestureRecognizer(menuPress)
        #endif
        if window != nil {
            updateDiagnostics()
            acquireFocus()
            requestWindow()
        } else {
            #if os(tvOS)
            finishGlide()
            #endif
            displayLink?.invalidate()
            displayLink = nil
            focusWork?.cancel()
            focusWork = nil
            cancelWindow()
        }
    }

    override func willMove(toWindow newWindow: UIWindow?) {
        if newWindow == nil { restoreFocus() }
        super.willMove(toWindow: newWindow)
    }

    func receive(_ json: String) {
        let request = requestedData
        let ticket = request.begin()
        Self.decoder.async { [weak self] in
            guard request.isCurrent(ticket), let snapshot = try? JSONDecoder().decode(ListSnapshot.self, from: Data(json.utf8)) else { return }
            var index = [String: Int](minimumCapacity: snapshot.rows.count)
            for (position, row) in snapshot.rows.enumerated() { index[row.id] = position }
            let indices = index
            let first = snapshot.rows.firstIndex(where: \.selectable)
            DispatchQueue.main.async {
                if request.isCurrent(ticket) { self?.apply(snapshot, indices, first: first) }
            }
        }
    }

    func receivePatch(_ json: String) {
        let request = requestedPatch
        let ticket = request.begin()
        Self.decoder.async { [weak self] in
            guard request.isCurrent(ticket), let patch = try? JSONDecoder().decode(ListPatch.self, from: Data(json.utf8)) else { return }
            DispatchQueue.main.async {
                if request.isCurrent(ticket) { self?.applyPatch(patch) }
            }
        }
    }

    private func applyPatch(_ patch: ListPatch) {
        if patch.base > generation {
            if patch.generation > (pendingPatch?.generation ?? -1) { pendingPatch = patch }
            return
        }
        guard patch.base == generation, patch.generation > patchGeneration else { return }
        patchGeneration = patch.generation
        let previous = overrides
        overrides.removeAll(keepingCapacity: true)
        for update in patch.updates where rows.indices.contains(update.index) && rows[update.index].id == update.row.id {
            overrides[update.index] = update.row
        }
        for case let cell as DrawnCell in collection.visibleCells {
            guard let path = collection.indexPath(for: cell), previous[path.item] != overrides[path.item] else { continue }
            configure(cell, path)
        }
    }

    private func apply(_ snapshot: ListSnapshot, _ index: [String: Int], first: Int?) {
        guard snapshot.generation > generation else { return }
        let position = lastFocused?.item ?? preferred?.item
        let previous = position.flatMap { rows.indices.contains($0) ? rows[$0].id : nil }
        let initial = rows.isEmpty
        generation = snapshot.generation
        rows = snapshot.rows
        overrides.removeAll()
        indices = index
        let target = (previous.flatMap { index[$0] } ?? index[initialFocus]).flatMap { rows[$0].selectable ? $0 : nil } ?? first
        preferred = target.map { IndexPath(item: $0, section: 0) }
        lastFocused = nil
        collection.reloadData()
        if let patch = pendingPatch, patch.base <= generation {
            pendingPatch = nil
            applyPatch(patch)
        }
        // Menus on touch can stay mounted between opens. Reveal the current
        // selection after laying out the inner collection on each activation.
        #if os(iOS)
        if isMenu {
            setNeedsLayout()
        } else {
            revealInitial(initial)
        }
        #else
        revealInitial(initial)
        #endif
        requestWindow()
        if !tookFocus { acquireFocus() }
    }

    private func revealInitial(_ initial: Bool) {
        // The Expo view can have a height before it has laid out the collection.
        if initial, let preferred, !initialFocus.isEmpty {
            if collection.bounds.height > 0 { reveal(preferred) } else { revealPending = true; setNeedsLayout() }
        }
    }

    func setPalette(_ json: String) {
        guard paletteJSON != json,
              let raw = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { return }
        paletteJSON = json
        palette = ListPalette(raw)
        stylingChanged = true
    }

    func applyProps() {
        let height = max(1, palette.height * max(1, fontScale))
        if height != listLayout.rowHeight || bottomPadding != listLayout.bottom || columns != listLayout.columns || rtl != listLayout.rtl {
            listLayout.rowHeight = height
            listLayout.bottom = bottomPadding
            listLayout.columns = columns
            listLayout.rtl = rtl
            listLayout.invalidateLayout()
        }
        collection.semanticContentAttribute = rtl ? .forceRightToLeft : .forceLeftToRight
        longPress.isEnabled = active && hasRowMenu
        #if os(iOS)
        collection.scrollsToTop = active && statusBarTop
        if !active { revealedMenuChoice = nil }
        if active, isMenu, revealedMenuChoice != initialFocus { setNeedsLayout() }
        #endif
        for case let cell as DrawnCell in collection.visibleCells {
            guard let path = collection.indexPath(for: cell), rows.indices.contains(path.item) else { continue }
            let row = row(at: path.item)
            if stylingChanged || cell.selectedRow != (selected == row.id) || cell.rtl != rtl || cell.fontScale != fontScale {
                configure(cell, path)
            }
        }
        stylingChanged = false
        if !active { restoreFocus() }
        updateDiagnostics()
        acquireFocus()
        if observesAttachedWindow { requestWindow() }
        else { cancelWindow() }
    }

    func toTop(_ serial: Int) {
        guard serial != topCommand else { return }
        topCommand = serial
        collection.setContentOffset(.zero, animated: !still && !UIAccessibility.isReduceMotionEnabled)
    }

    private func reveal(_ path: IndexPath) {
        guard rows.indices.contains(path.item) else { return }
        collection.layoutIfNeeded()
        guard collection.numberOfItems(inSection: 0) > path.item else { return }
        #if os(iOS)
        guard let frame = listLayout.layoutAttributesForItem(at: path)?.frame,
              let y = listRevealOffset(row: frame, viewportHeight: collection.bounds.height,
                                       contentHeight: collection.contentSize.height) else { return }
        collection.setContentOffset(CGPoint(x: collection.contentOffset.x, y: y), animated: false)
        #else
        collection.scrollToItem(at: path, at: .centeredVertically, animated: false)
        #endif
        collection.layoutIfNeeded()
    }

    #if os(iOS)
    private func revealMenuChoice() {
        guard isMenu, active, collection.bounds.height > 0, revealedMenuChoice != initialFocus,
              !rows.isEmpty else { return }
        let target = indices[initialFocus].map { IndexPath(item: $0, section: 0) } ?? preferred
        guard let target else { return }
        revealedMenuChoice = initialFocus
        reveal(target)
    }
    #endif

    #if os(tvOS)
    override var preferredFocusEnvironments: [UIFocusEnvironment] { [collection] }
    #endif

    private func acquireFocus() {
        #if os(tvOS)
        if isMenu, menuPress.view == nil { window?.addGestureRecognizer(menuPress) }
        guard autoFocus, active, !tookFocus, !focusQueued, window != nil, bounds.height > 0, preferred != nil else { return }
        focusQueued = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.focusQueued = false
            guard self.active, self.autoFocus, !self.tookFocus, self.window != nil,
                  let target = self.preferred, let system = UIFocusSystem(for: self) else { return }
            self.reveal(target)
            guard let cell = self.collection.cellForItem(at: target) else { return }
            if let previous = system.focusedItem as? UIView, !previous.isDescendant(of: self) { self.opener = previous }
            self.requestFocus(cell, system)
            self.tookFocus = cell.isFocused
            self.focusAttempts += 1
            if !self.tookFocus && self.focusAttempts < 8 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.acquireFocus() }
            }
        }
        #endif
    }

    private func restoreFocus() {
        #if os(tvOS)
        let hadFocus = tookFocus
        tookFocus = false
        focusAttempts = 0
        guard hadFocus, let opener, opener.window != nil, let system = UIFocusSystem(for: opener) else { return }
        DispatchQueue.main.async { [weak self, weak opener] in
            guard let opener, opener.window != nil else { return }
            self?.requestFocus(opener, system)
            system.requestFocusUpdate(to: opener)
            system.updateFocusIfNeeded()
        }
        self.opener = nil
        #endif
    }

    #if os(tvOS)
    private func requestFocus(_ target: UIView, _ system: UIFocusSystem) {
        var ancestor: UIView? = target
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
        system.requestFocusUpdate(to: target)
        system.updateFocusIfNeeded()
    }

    @objc private func focusMovementFailed(_ notification: Notification) {
        guard active, isMenu, columns == 1, glideLink == nil,
              let context = notification.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext,
              let cell = context.previouslyFocusedItem as? DrawnCell,
              collection.indexPath(for: cell) != nil else { return }
        let step: Int
        if context.focusHeading.contains(.down) { step = 1 }
        else if context.focusHeading.contains(.up) { step = -1 }
        else { return }

        // UIKit's directional search can miss rows in a popover outside its
        // trigger's bounds. Wait until that search finishes before moving focus.
        DispatchQueue.main.async { [weak self, weak cell] in
            guard let self, self.active, self.glideLink == nil, let cell, cell.isFocused,
                  let path = self.collection.indexPath(for: cell),
                  let system = UIFocusSystem(for: self) else { return }
            let end = step > 0 ? self.rows.count : -1
            guard let next = stride(from: path.item + step, to: end, by: step)
                .first(where: { self.row(at: $0).selectable }) else { return }
            let target = IndexPath(item: next, section: 0)
            if let frame = self.listLayout.layoutAttributesForItem(at: target)?.frame,
               !self.collection.bounds.contains(frame) {
                let collection = self.collection
                let offset = collection.contentOffset
                let y = min(max(offset.y, frame.maxY - collection.bounds.height), frame.minY)
                let position = CGPoint(x: offset.x, y: max(0, min(y, collection.contentSize.height - collection.bounds.height)))
                if self.still || UIAccessibility.isReduceMotionEnabled {
                    collection.setContentOffset(position, animated: false)
                } else {
                    UIView.animate(withDuration: 0.28, delay: 0,
                                   options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseOut]) {
                        collection.contentOffset = position
                    }
                }
                collection.layoutIfNeeded()
            }
            guard let nextCell = self.collection.cellForItem(at: target) else { return }
            self.requestFocus(nextCell, system)
            if self.diagnostics {
                Self.focusLog.notice("Vela native menu recover from=\(path.item, privacy: .public) to=\(next, privacy: .public) focused=\(nextCell.isFocused, privacy: .public)")
            }
        }
    }

    private var focusedMenuRow: IndexPath? {
        guard active, isMenu,
              let cell = UIFocusSystem(for: self)?.focusedItem as? DrawnCell else { return nil }
        return collection.indexPath(for: cell)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive press: UIPress) -> Bool {
        guard focusedMenuRow != nil else { return false }
        if gestureRecognizer === menuPress { return press.type == .select }
        return sideKeys && (press.type == .leftArrow || press.type == .rightArrow)
    }

    @objc private func handleSidePress(_ recognizer: UITapGestureRecognizer) {
        guard sideKeys, focusedMenuRow != nil else { return }
        onSide(["side": recognizer.allowedPressTypes.first?.intValue == UIPress.PressType.leftArrow.rawValue ? "left" : "right"])
    }

    @objc private func handleMenuPress(_ recognizer: UITapGestureRecognizer) {
        guard let path = focusedMenuRow, let event = fact(path) else { return }
        if diagnostics { Self.focusLog.notice("Vela native menu activate row=\(path.item, privacy: .public)") }
        onPick(event)
    }
    #endif

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int { rows.count }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "row", for: path) as! DrawnCell
        configure(cell, path)
        return cell
    }

    private func configure(_ cell: DrawnCell, _ path: IndexPath) {
        let row = row(at: path.item)
        cell.bind(row: row, palette: palette, selected: selected == row.id, rtl: rtl, fontScale: fontScale)
        cell.activateAccessory = { [weak self, weak cell] action in
            guard let self, let cell, let index = self.collection.indexPath(for: cell), var event = self.fact(index) else { return }
            if action == .menu {
                self.onRowMenu(event)
            } else {
                event["action"] = action.rawValue
                self.onRowAction(event)
            }
        }
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt path: IndexPath) {
        (cell as? DrawnCell)?.loadImage()
    }

    func collectionView(_ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt path: IndexPath) {
        (cell as? DrawnCell)?.cancelImage()
    }

    func indexPathForPreferredFocusedView(in collectionView: UICollectionView) -> IndexPath? { preferred }

    func collectionView(_ collectionView: UICollectionView, canFocusItemAt path: IndexPath) -> Bool {
        active && rows.indices.contains(path.item) && rows[path.item].selectable
    }

    #if os(tvOS)
    func collectionView(_ collectionView: UICollectionView, shouldUpdateFocusIn context: UICollectionViewFocusUpdateContext) -> Bool {
        if glideLink != nil, context.focusHeading.contains(.down) { return false }
        if glideLink != nil, !context.focusHeading.isEmpty { finishGlide() }
        return !active || !(trap || isMenu) || context.previouslyFocusedIndexPath == nil || context.nextFocusedIndexPath != nil
            || context.focusHeading.isEmpty
    }

    func collectionView(_ collectionView: UICollectionView, didUpdateFocusIn context: UICollectionViewFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        (context.previouslyFocusedView as? DrawnCell)?.highlight(false)
        lastFocused = context.nextFocusedIndexPath
        guard let path = lastFocused else { focusWork?.cancel(); return }
        preferred = path
        (context.nextFocusedView as? DrawnCell)?.highlight(true)
        if diagnostics, isMenu {
            Self.focusLog.notice("Vela native menu focus row=\(path.item, privacy: .public)")
        }
        guard observeFocus else { return }
        let now = CACurrentMediaTime()
        if immediateFocus { focusWork?.cancel(); reportFocus(path, now); return }
        if now - lastFocus >= 0.1 { reportFocus(path, now) }
        focusWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.reportFocus(path, CACurrentMediaTime()) }
        focusWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    @objc private func remoteGlide(_ note: Notification) {
        guard let event = note.object as? [String: Any], event["eventType"] as? String == "longDown",
              let action = event["eventKeyAction"] as? Int else { return }
        guard action == 0 else { finishGlide(); return }
        guard glideLink == nil, active, !still, !UIAccessibility.isReduceMotionEnabled,
              let focus = UIFocusSystem.focusSystem(for: self)?.focusedItem as? DrawnCell,
              collection.indexPath(for: focus) != nil,
              collection.contentOffset.y < collection.contentSize.height - collection.bounds.height else { return }
        collection.isScrollEnabled = false
        glideOffset = collection.contentOffset
        glideTime = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(advanceGlide(_:)))
        link.add(to: .main, forMode: .common)
        glideLink = link
    }

    @objc private func advanceGlide(_ link: CADisplayLink) {
        guard active, window != nil, !still, !UIAccessibility.isReduceMotionEnabled else {
            finishGlide()
            return
        }
        let now = link.timestamp
        let elapsed = min(0.04, max(0, now - glideTime))
        glideTime = now
        let limit = max(0, collection.contentSize.height - collection.bounds.height)
        let offset = collection.contentOffset
        let next = min(limit, offset.y + collection.bounds.height * 1.1 * elapsed)
        if next > offset.y {
            let position = CGPoint(x: offset.x, y: next)
            glideOffset = position
            collection.setContentOffset(position, animated: false)
        }
        guard now - lastGlideFocus >= 0.09, let system = UIFocusSystem.focusSystem(for: self) else { return }
        let band = collection.bounds.minY + collection.bounds.height * 0.75
        let previous = (system.focusedItem as? DrawnCell).flatMap { collection.indexPath(for: $0) }
        let minimumRow = previous.map { $0.item / max(1, columns) } ?? -1
        let choice = collection.indexPathsForVisibleItems.filter {
            $0.item / max(1, columns) > minimumRow && row(at: $0.item).selectable &&
                (listLayout.layoutAttributesForItem(at: $0)?.frame.midY ?? .infinity) <= band
        }.max(by: { $0.item < $1.item })
        if let choice, let cell = collection.cellForItem(at: choice) {
            lastGlideFocus = now
            requestFocus(cell, system)
        }
    }

    private func finishGlide() {
        guard let link = glideLink else { return }
        link.invalidate(); glideLink = nil
        glideOffset = nil
        collection.isScrollEnabled = true
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if diagnostics {
            for press in presses {
                switch press.type {
                case .upArrow, .downArrow, .leftArrow, .rightArrow, .select: keys.append(press.timestamp)
                default: break
                }
            }
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if active && dismissible && presses.contains(where: { $0.type == .menu }) {
            finishGlide()
            onClose([:])
            return
        }
        super.pressesEnded(presses, with: event)
    }
    #endif

    private func reportFocus(_ path: IndexPath, _ now: CFTimeInterval) {
        guard let payload = fact(path) else { return }
        lastFocus = now
        onRowFocus(payload)
    }

    private func fact(_ path: IndexPath) -> [String: Any]? {
        guard active, rows.indices.contains(path.item), rows[path.item].selectable else { return nil }
        let rect = collection.cellForItem(at: path).map { $0.convert($0.bounds, to: window) } ?? convert(bounds, to: window)
        return ["id": rows[path.item].id, "index": path.item, "x": rect.minX, "y": rect.minY,
                "width": rect.width, "height": rect.height]
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: false)
        if let event = fact(path) { onPick(event) }
    }

    @objc private func openMenu(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began else { return }
        #if os(tvOS)
        let path = lastFocused
        #else
        let path = collection.indexPathForItem(at: gesture.location(in: collection))
        #endif
        if let path, let event = fact(path) { onRowMenu(event) }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        #if os(tvOS)
        if let glideOffset, abs(scrollView.contentOffset.y - glideOffset.y) > 0.5 {
            scrollView.setContentOffset(glideOffset, animated: false)
            return
        }
        #endif
        requestWindow()
    }

    private struct ListWindow: Equatable {
        let first: Int, last: Int
        let offset: CGFloat, height: CGFloat
    }

    private var observesAttachedWindow: Bool { active && observeWindow && window != nil }

    private func cancelWindow() {
        windowWork?.cancel()
        windowWork = nil
        visibleRange = nil
    }

    private func requestWindow() {
        guard observesAttachedWindow, windowWork == nil, !rows.isEmpty else { return }
        let work = DispatchWorkItem { [weak self] in self?.reportWindow() }
        windowWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, 0.1 - (CACurrentMediaTime() - lastWindow)), execute: work)
    }

    private func reportWindow() {
        windowWork = nil
        guard observesAttachedWindow, !rows.isEmpty, collection.bounds.height > 0 else { return }
        let y = max(0, collection.contentOffset.y)
        let first = min(rows.count - 1, Int(y / listLayout.rowHeight) * columns)
        let last = max(first, min(rows.count - 1, Int((y + collection.bounds.height) / listLayout.rowHeight) * columns + columns - 1))
        let value = ListWindow(first: first, last: last, offset: y, height: collection.bounds.height)
        guard visibleRange != value else { return }
        visibleRange = value
        lastWindow = CACurrentMediaTime()
        onWindow(["first": first, "last": last, "offset": y, "height": value.height])
    }

    private func updateDiagnostics() {
        if diagnostics, active, displayLink == nil, window != nil {
            lastFrame = 0; started = 0; frameCount = 0; worstFrame = 0
            let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
            displayLink = link
            link.add(to: .main, forMode: .common)
        } else if !diagnostics || !active {
            displayLink?.invalidate()
            displayLink = nil
        }
    }

    @objc private func frame(_ frame: CADisplayLink) {
        if started == 0 { started = frame.timestamp }
        if lastFrame > 0 { worstFrame = max(worstFrame, frame.timestamp - lastFrame) }
        lastFrame = frame.timestamp
        frameCount += 1
        let drawn = Int(frame.timestamp * 1000)
        for key in keys where key <= frame.timestamp { print("Vela native list key \(Int(key * 1000)) drawn \(drawn)") }
        keys.removeAll { $0 <= frame.timestamp }
        if frame.timestamp - started >= 1 {
            print("Vela native list frames \(frameCount) worst \(worstFrame * 1000) ms")
            started = frame.timestamp; worstFrame = 0; frameCount = 0
        }
    }
}
