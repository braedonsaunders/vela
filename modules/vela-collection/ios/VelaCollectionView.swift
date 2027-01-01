import ExpoModulesCore
import os
import React
import UIKit

private final class ShelfCell: UICollectionViewCell {
    private(set) var rail: CollectionRail?
    private let heading = CollectionCell(frame: .zero)
    private var headingHeight: CGFloat = 0
    private var cardHeight: CGFloat = 0
    private var drawnHeading: CollectionLane.Heading?
    private var headingPaint: CollectionPaint?
    private var headingStill: Bool?

    func bind(_ lane: CollectionLane, to surface: VelaCollectionView, reset: Bool) {
        let rail = self.rail ?? CollectionRail(surface: surface)
        let changed = rail.lane?.id != lane.id || reset
        self.rail = rail
        if rail.superview == nil {
            contentView.addSubview(rail)
            contentView.addSubview(heading)
            #if os(iOS)
            heading.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapHeading)))
            #endif
        }
        headingHeight = lane.heading?.height ?? 0
        cardHeight = lane.cardHeight
        let hadWidth = rail.bounds.width > 0
        placeSubviews()
        rail.configure(lane: lane, horizontal: true, top: 0, bottom: 0, reset: reset)
        if !changed && !hadWidth { rail.restoreOffset() }
        heading.isHidden = lane.heading == nil
        guard let value = lane.heading, let model = surface.model else {
            drawnHeading = nil
            heading.releaseDrawing()
            return
        }
        heading.isUserInteractionEnabled = value.pressable == true
        heading.activate = { [weak surface] in
            guard value.pressable == true, let surface else { return false }
            surface.lanePress(lane.id)
            return true
        }
        let paint = CollectionPaint(size: heading.bounds.size, scale: max(1, traitCollection.displayScale),
                                    fontScale: model.fontScale ?? 1, rtl: model.rtl)
        guard drawnHeading != value || headingPaint != paint || headingStill != model.reduceMotion else { return }
        drawnHeading = value
        headingPaint = paint
        headingStill = model.reduceMotion
        let draw = CollectionDraw(parent: -1, kind: "text", style: value.style, text: value.text, lines: 1)
        let card = CollectionCard(id: lane.id, label: value.text, testId: nil, rest: [draw], focused: nil)
        heading.bind(position: nil, label: value.text, testId: nil, style: [:],
                     preparation: CollectionCellPaint(card: card, paint: paint, priority: .high),
                     still: model.reduceMotion, heading: true, pressable: value.pressable == true)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeSubviews()
    }

    private func placeSubviews() {
        heading.frame = CGRect(x: 0, y: 0, width: bounds.width, height: headingHeight)
        rail?.frame = CGRect(x: 0, y: headingHeight, width: bounds.width, height: cardHeight)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { rail?.restoreOffset() }
    }

    #if os(tvOS)
    override var preferredFocusEnvironments: [UIFocusEnvironment] { rail.map { [$0] } ?? [] }
    #endif

    #if os(iOS)
    @objc private func tapHeading() { _ = heading.activate?() }
    #endif
}

final class VelaCollectionView: ExpoView, UICollectionViewDataSource, UICollectionViewDelegate {
    let onApplied = EventDispatcher(), onRange = EventDispatcher(), onItemFocus = EventDispatcher()
    let onItemBlur = EventDispatcher(), onLanePress = EventDispatcher(), onItemPress = EventDispatcher()
    let onItemLongPress = EventDispatcher(), onReachEdge = EventDispatcher(), onCollectionScroll = EventDispatcher()
    let onPull = EventDispatcher()

    var layoutPayload = ""
    var patchPayload: String?
    var commandPayload: String?
    var diagnostics = false
    var pullEnabled = false
    var refreshing = false
    private(set) var model: CollectionLayoutModel?
    var offsets: [String: CGFloat] = [:]
    var remembered: [String: Int] = [:]
    private(set) weak var currentCard: CollectionCell?
    private var returningTop: CGFloat?, returningUntil: CFTimeInterval = 0

    private let parser = DispatchQueue(label: "app.ether.vela.collection.transport", qos: .userInitiated)
    private let instance = UUID().uuidString
    private var submittedLayout = ""
    private var submittedPatches: String?
    private var submittedCommand: String?
    private var sequence = 0
    private var serial = 0
    private var cards: [String: [Int: CollectionCard]] = [:]
    private var laneIndices: [String: Int] = [:]
    private var ranges: [String: Range<Int>] = [:]
    private var rangeQueued = false
    private var reportedFocus: CollectionPosition?
    private var reportedID: String?
    private var lastFocusTime: CFTimeInterval = 0
    private var focusReport: DispatchWorkItem?
    private var pending: CollectionMove?
    private struct ScrollPosition: Equatable {
        let index: Int
        let offset: CGFloat
        var width: CGFloat? = nil
        var contentWidth: CGFloat? = nil
    }
    private var lastScroll: ScrollPosition?
    private var header: UIView?
    private var headerHeight: CGFloat = 0
    private var layered = false
    private let outerGeometry = CollectionGeometry()
    private lazy var outer = UICollectionView(frame: .zero, collectionViewLayout: outerGeometry)
    private lazy var single = CollectionRail(surface: self)
    private var scroller: UICollectionView { layered ? outer : single }
    #if os(iOS)
    private lazy var refresh = UIRefreshControl()
    #endif
    #if os(tvOS)
    private weak var lastHeaderTarget: UIView?
    private var focusRedirect = false
    private var edge: String?
    private var glideLink: CADisplayLink?
    private weak var glideView: UICollectionView?
    private var glideDirection: BrowseDirection?
    private let glideAnchor = BrowseFocusAnchor()
    private weak var glideCard: CollectionCell?
    private var glidePosition: CollectionPosition?
    private var glideCrossAxis: CGFloat = 0
    private var glideSpeed: CGFloat = 0
    private var glideTrace: BrowseGlideTrace?
    private var glideClock: BrowseHoldClock?
    private var glideLane: String?
    private var glideScrollWasEnabled = true
    private var glideOffset: CGPoint?
    private var restoringGlideOffset = false
    #endif
    private lazy var frameMonitor = CollectionFrameMonitor()
    private var keyTimes: [TimeInterval] = []

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        clipsToBounds = true
        outer.dataSource = self
        outer.delegate = self
        outer.backgroundColor = .clear
        outer.showsVerticalScrollIndicator = false
        outer.contentInsetAdjustmentBehavior = .never
        outer.register(ShelfCell.self, forCellWithReuseIdentifier: "shelf")
        #if os(iOS)
        outer.scrollsToTop = false
        refresh.addTarget(self, action: #selector(pulled), for: .valueChanged)
        #else
        outer.indexDisplayMode = .alwaysHidden
        NotificationCenter.default.addObserver(self, selector: #selector(remoteGlide(_:)),
            name: Notification.Name("RCTTVNavigationEventNotification"), object: nil)
        #endif
        addSubview(outer)
        addSubview(single)
        outer.isHidden = true
        NotificationCenter.default.addObserver(self, selector: #selector(motionChanged),
                                               name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    }

    @objc private func motionChanged() { currentCard?.pose(true) }

    override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
        guard index == 0 else { return }
        header?.removeFromSuperview()
        header?.layer.zPosition = 0
        header = childComponentView
        // Drawn under the cards: a page's art reaches below its header, and lay over the first row.
        // Touches still find its controls first, by the order of the views.
        childComponentView.layer.zPosition = -1
        scroller.addSubview(childComponentView)
        setNeedsLayout()
    }

    override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
        if header === childComponentView { header = nil; setNeedsLayout() }
        childComponentView.layer.zPosition = 0
        childComponentView.removeFromSuperview()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let oldSize = scroller.bounds.size
        outer.frame = bounds
        single.frame = bounds
        let measured = header?.bounds.height ?? 0
        if oldSize != bounds.size || headerHeight != measured {
            headerHeight = measured
            configure(reset: false)
            if model?.horizontal == true && oldSize.width == 0 { single.restoreOffset() }
        }
        returnToTop()
        applyPending()
        scheduleRange()
    }

    /// The page's header and cards arrive over a few layouts; hold on until there is room for the old place.
    private func returnToTop() {
        guard let top = returningTop, model != nil, !bounds.isEmpty else { return }
        // The viewer's own scrolling wins, and a page that came back shorter stays where it ends.
        guard CACurrentMediaTime() < returningUntil, !scroller.isTracking, !scroller.isDecelerating else { returningTop = nil; return }
        scroller.layoutIfNeeded()
        let limit = max(0, scroller.contentSize.height - scroller.bounds.height)
        scroller.setContentOffset(CGPoint(x: scroller.contentOffset.x, y: min(top, limit)), animated: false)
        if limit >= top { returningTop = nil }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateDiagnostics()
        if window != nil { setNeedsLayout(); scheduleRange() }
        else {
            #if os(tvOS)
            stopGlide()
            #endif
            if let model {
                CollectionPlace.keep(CollectionPlace(serial: serial, offsets: offsets, remembered: remembered,
                    top: returningTop ?? (model.horizontal == true ? 0 : scroller.contentOffset.y)), for: model.generation)
            }
            focusReport?.cancel()
            focusReport = nil
            reportedFocus = nil
            reportedID = nil
            currentCard = nil
            ranges.removeAll()
        }
    }

    func submit() {
        updatePull()
        updateDiagnostics()
        let layout = layoutPayload == submittedLayout ? nil : layoutPayload
        let patches = patchPayload == submittedPatches ? nil : patchPayload
        let command = commandPayload == submittedCommand ? nil : commandPayload
        submittedLayout = layoutPayload
        submittedPatches = patchPayload
        submittedCommand = commandPayload
        guard layout != nil || patches != nil || command != nil else { return }
        parser.async { [weak self] in
            let interval = collectionSignposts.beginInterval("Decode payload", id: collectionSignposts.makeSignpostID())
            defer { collectionSignposts.endInterval("Decode payload", interval) }
            let decoder = JSONDecoder()
            do {
                let next = try layout.map { try decoder.decode(CollectionLayoutModel.self, from: Data($0.utf8)) }
                let updates = try patches.map { try decoder.decode([CollectionPatch].self, from: Data($0.utf8)) }
                let move = try command.map { try decoder.decode(CollectionMove.self, from: Data($0.utf8)) }
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    if let next { self.apply(next) }
                    if let updates { self.apply(updates) }
                    if let move { self.apply(move) }
                }
            } catch {
                // JSON errors may include authenticated artwork URLs.
                NSLog("Vela native collection invalid payload")
            }
        }
    }

    private func apply(_ model: CollectionLayoutModel) {
        let previous = self.model
        if let previous, model.generation < previous.generation || model == previous { return }
        let reset = previous?.generation != model.generation
        let repaint = previous?.rtl != model.rtl || previous?.fontScale != model.fontScale
            || previous?.reduceMotion != model.reduceMotion || previous?.placeholder != model.placeholder
        let oldIndices = laneIndices
        if reset {
            #if os(tvOS)
            stopGlide()
            #endif
            cards.removeAll()
            offsets.removeAll()
            remembered.removeAll()
            currentCard = nil
            reportedFocus = nil
            reportedID = nil
            sequence = 0
            serial = 0
            pending = nil
            lastScroll = nil
            returningTop = nil
        }
        if reset { ranges.removeAll() }
        self.model = model
        laneIndices = Dictionary(model.lanes.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { first, _ in first })
        for (id, oldIndex) in oldIndices {
            if let index = laneIndices[id], let oldLane = previous?.lanes[oldIndex] {
                let total = model.lanes[index].total
                if oldLane.total != total { ranges[id] = nil }
                if oldLane.total > total {
                    cards[id] = cards[id]?.filter { $0.key < total }
                }
            } else {
                cards[id] = nil
                ranges[id] = nil
            }
        }
        if previous == nil, let place = CollectionPlace.take(model.generation) {
            offsets = place.offsets
            remembered = place.remembered
            serial = place.serial
            if place.top > 0 { returningTop = place.top; returningUntil = CACurrentMediaTime() + 2 }
        }
        configure(reset: reset || repaint)
        if reset, model.horizontal != true { scroller.setContentOffset(.zero, animated: false) }
        returnToTop()
        scheduleRange()
    }

    private func configure(reset: Bool) {
        guard let model else { return }
        let interval = collectionSignposts.beginInterval("Configure geometry", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Configure geometry", interval) }
        let wasLayered = layered
        layered = model.mode == "rows" && model.horizontal != true
        outer.isHidden = !layered
        single.isHidden = layered
        let top = (model.insetTop ?? 0) + headerHeight
        let bottom = model.insetBottom ?? 0
        if let header, header.superview !== scroller { scroller.addSubview(header) }
        if layered {
            let old = outerGeometry.shelves
            let next = model.lanes
            if old != next || outerGeometry.top != top || outerGeometry.bottom != bottom || reset || !wasLayered {
                outerGeometry.top = top
                outerGeometry.bottom = bottom
                if reset || !wasLayered {
                    outerGeometry.shelves = next
                    outerGeometry.invalidateLayout()
                    outer.reloadData()
                } else {
                    let difference = next.map(\.id).difference(from: old.map(\.id))
                    if difference.isEmpty {
                        outerGeometry.shelves = next
                        outerGeometry.invalidateLayout()
                    } else {
                        UIView.performWithoutAnimation {
                            outer.performBatchUpdates {
                                self.outerGeometry.shelves = next
                                self.outerGeometry.invalidateLayout()
                                for change in difference {
                                    switch change {
                                    case .insert(let index, _, _): self.outer.insertItems(at: [IndexPath(item: index, section: 0)])
                                    case .remove(let index, _, _): self.outer.deleteItems(at: [IndexPath(item: index, section: 0)])
                                    }
                                }
                            }
                        }
                    }
                    let oldLanes = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                    for case let cell as ShelfCell in outer.visibleCells {
                        guard let path = outer.indexPath(for: cell), next.indices.contains(path.item) else { continue }
                        let lane = next[path.item]
                        if oldLanes[lane.id] != lane { cell.bind(lane, to: self, reset: false) }
                    }
                }
            }
        } else if let lane = model.lanes.first {
            single.configure(lane: lane, horizontal: model.horizontal == true, top: top, bottom: bottom, reset: reset)
        }
        if wasLayered != layered || reset { updatePull() }
    }

    private func apply(_ patches: [CollectionPatch]) {
        guard let model else { return }
        let interval = collectionSignposts.beginInterval("Apply pages", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Apply pages", interval) }
        var changed: [String: Set<Int>] = [:]
        var accepted = false
        for patch in patches where patch.generation == model.generation && patch.sequence > sequence {
            accepted = true
            guard patch.sequence == sequence + 1 else { break }
            for page in patch.pages {
                guard let lane = laneIndices[page.lane] else { continue }
                let total = model.lanes[lane].total
                for (offset, card) in page.cards.enumerated() {
                    let index = page.start + offset
                    guard index >= 0, index < total else { continue }
                    cards[page.lane, default: [:]][index] = card
                    changed[page.lane, default: []].insert(index)
                }
            }
            sequence = patch.sequence
        }
        for rail in visibleRails() {
            if let lane = rail.lane?.id, let indices = changed[lane] { rail.invalidateCards(indices) }
        }
        #if os(iOS)
        // A late page can supply cards in the warmup range after scrolling stops.
        if model.mode == "grid", !changed.isEmpty { scheduleRange() }
        #endif
        if accepted { onApplied(["generation": model.generation, "sequence": sequence, "instance": instance]) }
        applyPending()
    }

    private func apply(_ move: CollectionMove) {
        guard move.generation == model?.generation, move.serial > serial else { return }
        serial = move.serial
        pending = move
        applyPending()
    }

    private func applyPending() {
        guard let move = pending, let model, !bounds.isEmpty, window != nil else { return }
        pending = nil
        returningTop = nil
        if let offset = move.offset, model.horizontal == true {
            single.layoutIfNeeded()
            let limit = max(0, single.contentSize.width - single.bounds.width)
            let x = min(limit, max(0, offset))
            single.setContentOffset(CGPoint(x: model.rtl ? limit - x : x, y: 0),
                                    animated: move.animated == true && !model.reduceMotion && !UIAccessibility.isReduceMotionEnabled)
        } else if let index = move.index, index >= 0, let lane = move.lane ?? model.lanes.first?.id {
            reveal(CollectionPosition(lane: lane, index: index), takeFocus: move.focus == true, align: move.focus != true)
        } else {
            scroller.setContentOffset(.zero, animated: false)
        }
    }

    private func rail(_ id: String) -> CollectionRail? {
        if !layered { return single.lane?.id == id ? single : nil }
        guard let index = laneIndices[id] else { return nil }
        return (outer.cellForItem(at: IndexPath(item: index, section: 0)) as? ShelfCell)?.rail
    }

    private func visibleRails() -> [CollectionRail] {
        layered ? outer.visibleCells.compactMap { ($0 as? ShelfCell)?.rail } : [single]
    }

    private func reveal(_ position: CollectionPosition, takeFocus: Bool, align: Bool = false, animate: Bool = false) {
        guard let model, let ordinal = laneIndices[position.lane], position.index >= 0,
              position.index < model.lanes[ordinal].total else { return }
        if layered {
            outer.layoutIfNeeded()
            let path = IndexPath(item: ordinal, section: 0)
            if let attributes = outerGeometry.layoutAttributesForItem(at: path),
               align || !outer.bounds.contains(attributes.frame) {
                let frame = attributes.frame
                let target = align ? frame.minY : min(max(outer.contentOffset.y, frame.maxY - outer.bounds.height), frame.minY)
                scroll(outer, y: target, animate: animate)
                outer.layoutIfNeeded()
            }
        }
        guard let rail = rail(position.lane) else { return }
        rail.layoutIfNeeded()
        let path = IndexPath(item: position.index, section: 0)
        guard let attributes = rail.geometry.layoutAttributesForItem(at: path) else { return }
        if align || !rail.bounds.contains(attributes.frame) {
            if rail.geometry.rail {
                let frame = attributes.frame
                let target = align ? (model.rtl ? frame.maxX - rail.bounds.width : frame.minX)
                    : min(max(rail.contentOffset.x, frame.maxX - rail.bounds.width), frame.minX)
                scroll(rail, x: target, animate: animate)
            } else {
                let frame = attributes.frame
                let y = min(max(rail.contentOffset.y, frame.maxY - rail.bounds.height), frame.minY)
                scroll(rail, y: align ? frame.minY : y, animate: animate)
            }
            rail.layoutIfNeeded()
        }
        #if os(tvOS)
        if takeFocus, let cell = rail.cellForItem(at: path) {
            remembered[position.lane] = position.index
            requestFocus(cell)
        }
        #endif
        scheduleRange()
    }

    private func scroll(_ view: UICollectionView, x: CGFloat? = nil, y: CGFloat? = nil, animate: Bool = false) {
        let offset = CGPoint(x: x.map { min(max(0, $0), max(0, view.contentSize.width - view.bounds.width)) } ?? view.contentOffset.x,
                             y: y.map { min(max(0, $0), max(0, view.contentSize.height - view.bounds.height)) } ?? view.contentOffset.y)
        guard offset != view.contentOffset else { return }
        if animate && model?.reduceMotion != true && !UIAccessibility.isReduceMotionEnabled {
            UIView.animate(withDuration: 0.24, delay: 0,
                           options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseOut]) {
                view.contentOffset = offset
            }
        } else {
            view.setContentOffset(offset, animated: false)
        }
    }

    func card(_ position: CollectionPosition) -> CollectionCard? { cards[position.lane]?[position.index] }

    private func selection(_ cell: CollectionCell?, rect: Bool = false) -> [String: Any]? {
        guard let model, let cell, let position = cell.position, let card = card(position) else { return nil }
        var payload: [String: Any] = ["generation": model.generation, "lane": position.lane, "index": position.index, "id": card.id]
        if rect {
            let frame = cell.convert(cell.bounds, to: window)
            payload["rect"] = ["left": frame.minX, "right": frame.maxX, "top": frame.minY, "bottom": frame.maxY]
        }
        return payload
    }

    @discardableResult
    func press(_ cell: CollectionCell?, menu: Bool) -> Bool {
        guard let payload = selection(cell, rect: menu) else { return false }
        if menu { onItemLongPress(payload) } else { onItemPress(payload) }
        return true
    }

    func lanePress(_ id: String) {
        if let model { onLanePress(["generation": model.generation, "lane": id]) }
    }

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
        outerGeometry.shelves.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "shelf", for: path) as! ShelfCell
        let lanes = outerGeometry.shelves
        if lanes.indices.contains(path.item) { cell.bind(lanes[path.item], to: self, reset: false) }
        return cell
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        #if os(tvOS)
        if restoreHeldViewport(scrollView) { return }
        #endif
        scheduleRange()
    }

    func scheduleRange() {
        guard !rangeQueued, window != nil else { return }
        rangeQueued = true
        DispatchQueue.main.async { [weak self] in self?.reportRange() }
    }

    private func reportRange() {
        rangeQueued = false
        guard let model, window != nil else { return }
        let interval = collectionSignposts.beginInterval("Prepare catalogue range", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Prepare catalogue range", interval) }
        for rail in visibleRails() {
            guard let lane = rail.lane else { continue }
            #if os(tvOS)
            let items = glideView === rail
                ? rail.geometry.layoutAttributesForElements(in: rail.bounds).map { $0.indexPath.item }
                : rail.indexPathsForVisibleItems.map(\.item)
            #else
            let items = rail.indexPathsForVisibleItems.map(\.item)
            #endif
            guard let first = items.min(), let last = items.max(), lane.total > 0 else { continue }
            var speed = 0
            #if os(tvOS)
            if glideView === rail, let direction = glideDirection {
                let sign = Int(direction.sign)
                speed = direction.horizontal ? sign * (model.rtl ? -4 : 4) : sign * max(1, lane.columns) * 7
            }
            #else
            speed = rail.rangeLead
            #endif
            rail.prepareNearby(first: first, last: last, direction: speed)
            #if os(iOS)
            let posters = rail.gridPosterLookahead(lane, visible: first..<(last + 1), lead: speed)
            requestCards(lane, first: first, last: last, speed: speed, lookahead: posters)
            #else
            requestCards(lane, first: first, last: last, speed: speed)
            #endif
        }
        #if os(tvOS)
        if glideView === outer, let direction = glideDirection {
            let lookahead = max(outer.bounds.height, glideSpeed * 0.7)
            let front = outer.bounds.union(outer.bounds.offsetBy(dx: 0, dy: lookahead * direction.sign))
            for attributes in outerGeometry.layoutAttributesForElements(in: front) {
                let lane = model.lanes[attributes.indexPath.item]
                guard lane.total > 0 else { continue }
                let first = firstCard(in: lane)
                requestCards(lane, first: first, last: first + shelfCardCount(lane, width: outer.bounds.width) - 1)
            }
        }
        #endif
        if model.horizontal == true, model.pager == true, let lane = single.lane {
            let offset = offsets[lane.id] ?? 0
            let index = single.indexPathsForVisibleItems.map(\.item).min() ?? 0
            let width = single.bounds.width, contentWidth = single.contentSize.width
            let current = ScrollPosition(index: index, offset: offset, width: width, contentWidth: contentWidth)
            if current != lastScroll {
                lastScroll = current
                onCollectionScroll(["generation": model.generation, "offset": offset, "index": index,
                                    "width": width, "contentWidth": contentWidth])
            }
        } else if model.horizontal != true {
            let index = scroller.indexPathsForVisibleItems.map(\.item).min() ?? 0
            let offset = max(0, scroller.contentOffset.y)
            let current = ScrollPosition(index: index, offset: offset)
            if current != lastScroll {
                lastScroll = current
                onCollectionScroll(["generation": model.generation, "offset": offset, "index": index])
            }
        }
    }

    #if os(tvOS)
    private func retryAtVisibleEdge(_ rail: CollectionRail, advance: Int) {
        guard let lane = rail.lane, let last = rail.indexPathsForVisibleItems.map(\.item).max() else { return }
        let next = min(lane.total - 1, last + advance)
        guard next > last, cards[lane.id]?[next] == nil else { return }
        requestCards(lane, first: last, last: next, edge: true)
    }
    #endif

    private func requestCards(_ lane: CollectionLane, first: Int, last: Int, speed: Int = 0, edge: Bool = false,
                              lookahead: Range<Int>? = nil) {
        guard let model else { return }
        let end = min(lane.total, max(last + 1 + max(12, speed), lookahead?.upperBound ?? 0))
        let start = max(0, min(first - max(12, -speed), lookahead?.lowerBound ?? first))
        let next = min(end, start)..<end
        let coversLookahead = { (old: Range<Int>) in
            guard let lookahead, !lookahead.isEmpty else { return true }
            return old.lowerBound <= lookahead.lowerBound && old.upperBound >= lookahead.upperBound
        }
        if !edge, let old = ranges[lane.id], old == next ||
            (first + min(0, speed) >= old.lowerBound + 3 && last + max(0, speed) < old.upperBound - 3 && coversLookahead(old)) { return }
        ranges[lane.id] = next
        onRange(["generation": model.generation, "lane": lane.id, "start": next.lowerBound, "end": next.upperBound,
                 "speed": max(0, speed), "instance": instance, "sequence": sequence, "edge": edge])
    }

    private func updatePull() {
        #if os(iOS)
        let enabled = pullEnabled && model?.horizontal != true
        let alternate = layered ? single : outer
        if alternate.refreshControl != nil { alternate.refreshControl = nil }
        if scroller.refreshControl !== (enabled ? refresh : nil) { scroller.refreshControl = enabled ? refresh : nil }
        scroller.alwaysBounceVertical = enabled
        if refreshing && enabled && !refresh.isRefreshing { refresh.beginRefreshing() }
        if !refreshing && refresh.isRefreshing { refresh.endRefreshing() }
        #endif
    }

    #if os(iOS)
    @objc private func pulled() {
        if let model, pullEnabled { onPull(["generation": model.generation]) }
    }
    #endif

    #if os(tvOS)
    @discardableResult
    func prepareHomeViewport() -> Bool {
        guard model?.horizontal == true, let lane = single.lane, lane.total > 0, bounds.width > 0 else { return false }
        let first = firstCard(in: lane)
        let last = min(lane.total - 1, first + shelfCardCount(lane, width: bounds.width) - 1)
        guard first <= last else { return false }
        single.prepareHomeCards(first...last)
        requestCards(lane, first: first, last: last)
        return true
    }

    var homeViewportHasArtwork: Bool {
        guard let model else { return false }
        guard model.horizontal == true, let lane = single.lane, lane.total > 0 else { return true }
        let first = firstCard(in: lane)
        let end = min(lane.total, first + shelfCardCount(lane, width: bounds.width))
        let visible = first..<end
        return visible.isEmpty || (visible.allSatisfy { cards[lane.id]?[$0] != nil } &&
            visible.contains(where: { single.hasFinishedPicture(at: $0) }))
    }

    @objc private func remoteGlide(_ note: Notification) {
        guard let event = note.object as? [String: Any], let type = event["eventType"] as? String,
              let direction = BrowseDirection(event: type), let action = event["eventKeyAction"] as? Int else { return }
        if action != 0 {
            if glideDirection == direction { glideClock?.end(at: CACurrentMediaTime()) }
            return
        }
        guard glideLink == nil, let model, !model.reduceMotion, !UIAccessibility.isReduceMotionEnabled,
              let focus = UIFocusSystem.focusSystem(for: self)?.focusedItem as? CollectionCell,
              let position = focus.position, focus.isDescendant(of: self), window != nil,
              let lane = laneIndices[position.lane].map({ model.lanes[$0] }) else { return }
        let scroll: UICollectionView
        if direction.horizontal {
            guard let rail = rail(position.lane), rail.geometry.rail else { return }
            scroll = rail
        } else {
            guard model.horizontal != true else { return }
            scroll = scroller
        }
        guard direction.remaining(in: scroll) > 0.5 else { return }
        let frame = scroll.convert(focus.bounds, from: focus)
        glideCrossAxis = direction.crossAxis(of: CGPoint(x: frame.midX, y: frame.midY))
        glideSpeed = direction.horizontal ? (lane.cardWidth + lane.columnGap) * 4
            : (lane.cardHeight + lane.rowGap + (layered ? lane.heading?.height ?? 0 : 0)) * 5
        glideDirection = direction
        glideView = scroll
        glideScrollWasEnabled = scroll.isScrollEnabled
        scroll.setContentOffset(scroll.contentOffset, animated: false)
        glideOffset = scroll.contentOffset
        scroll.isScrollEnabled = false
        glideLane = (scroll as? CollectionRail)?.lane?.id
        glideAnchor.interrupt = { [weak self] press in
            guard let self, press.type == .menu || press.type == .select else { return false }
            let selected = self.stopGlide(restore: true)
            return press.type == .select && self.press(selected, menu: false)
        }
        guard glideAnchor.park(in: self, coverShell: true) else { stopGlide(); return }
        poseGlide(focus)
        glideClock = BrowseHoldClock(start: CACurrentMediaTime())
        if BrowseGlideTrace.enabled { glideTrace = BrowseGlideTrace(direction.horizontal ? "rail" : layered ? "shelves" : "grid") }
        let link = CADisplayLink(target: self, selector: #selector(advanceGlide(_:)))
        glideLink = link
        link.add(to: .main, forMode: .common)
        scheduleRange()
    }

    override func focusItems(in rect: CGRect) -> [any UIFocusItem] {
        if glideDirection != nil {
            return glideAnchor.superview === self && rect.intersects(glideAnchor.frame) ? [glideAnchor] : []
        }
        return super.focusItems(in: rect)
    }

    func restoreHeldViewport(_ scroll: UIScrollView) -> Bool {
        guard scroll === glideView, let glideOffset, scroll.contentOffset != glideOffset else { return false }
        guard !restoringGlideOffset else { return true }
        // UIKit can still bring a focused item into view while scrolling is disabled.
        // Keep the display link's viewport while a held direction owns motion.
        restoringGlideOffset = true
        defer { restoringGlideOffset = false }
        scroll.setContentOffset(glideOffset, animated: false)
        return true
    }

    @objc private func advanceGlide(_ link: CADisplayLink) {
        let interval = collectionSignposts.beginInterval("Advance held direction", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Advance held direction", interval) }
        guard let scroll = glideView, let direction = glideDirection, let model, window != nil,
              !model.reduceMotion, !UIAccessibility.isReduceMotionEnabled, glideAnchor.isFocused,
              scroll.isDescendant(of: self), (scroll as? CollectionRail)?.lane?.id == glideLane else {
            stopGlide()
            return
        }
        guard let frame = glideClock?.tick(at: link.timestamp) else { return }
        guard !frame.ended else {
            glideTrace?.append(frame.interval, 0, "released")
            stopGlide(restore: true)
            return
        }
        let viewport = scroll.bounds
        let remaining = direction.remaining(in: scroll)
        let runway = min(remaining, glideSpeed * 0.35)
        let ready = loadedDistance(runway, in: scroll, direction: direction)
        let step = collectionGlideOffset(from: 0, through: ready, at: glideSpeed, elapsed: frame.elapsed)
        if step > 0 {
            let offset = direction.point(viewport.origin, advancing: step)
            glideOffset = offset
            scroll.setContentOffset(offset, animated: false)
        }
        let moved = direction.axis(of: scroll.bounds.origin) - direction.axis(of: viewport.origin)
        glideTrace?.append(frame.interval, moved, abs(moved) > 0.05 ? "moved" : remaining < 0.5 ? "d" : "a")
        if let glideCard, glideCard.position == glidePosition,
           scroll.bounds.contains(scroll.convert(glideCard.bounds, from: glideCard)) { return }
        poseGlide(glideChoice(in: scroll, direction: direction).target)
    }

    private func loadedDistance(_ proposed: CGFloat, in scroll: UICollectionView, direction: BrowseDirection) -> CGFloat {
        guard proposed > 0 else { return 0 }
        let viewport = scroll.bounds
        let far = direction.edge(of: viewport, ahead: true)
        let start = direction.sign > 0 ? far : far - proposed
        let incoming = direction.horizontal
            ? CGRect(x: start, y: viewport.minY, width: proposed, height: viewport.height)
            : CGRect(x: viewport.minX, y: start, width: viewport.width, height: proposed)
        func distance(_ frame: CGRect) -> CGFloat {
            max(0, (direction.edge(of: frame, ahead: false) - far) * direction.sign)
        }
        if let rail = scroll as? CollectionRail {
            return rail.geometry.layoutAttributesForElements(in: incoming).reduce(proposed) { limit, attribute in
                rail.hasFinishedPicture(at: attribute.indexPath.item) ? limit : min(limit, distance(attribute.frame))
            }
        }
        guard let model else { return 0 }
        return outerGeometry.layoutAttributesForElements(in: incoming).reduce(proposed) { limit, attribute in
            let lane = model.lanes[attribute.indexPath.item]
            let first = firstCard(in: lane)
            let end = min(lane.total, first + shelfCardCount(lane, width: viewport.width))
            return (first..<end).contains { cards[lane.id]?[$0] == nil } ? min(limit, distance(attribute.frame)) : limit
        }
    }

    private func glideChoice(in scroll: UICollectionView, direction: BrowseDirection) -> BrowseFocusChoice<CollectionCell> {
        let viewport = scroll.bounds
        let center = CGPoint(x: viewport.midX, y: viewport.midY)
        let cells = scroll === outer ? visibleRails().flatMap { $0.visibleCells } : scroll.visibleCells
        var choice = BrowseFocusChoice<CollectionCell>()
        for case let cell as CollectionCell in cells {
            guard let position = cell.position, card(position) != nil, cell.canBecomeFocused else { continue }
            let frame = scroll.convert(cell.bounds, from: cell)
            let point = CGPoint(x: frame.midX, y: frame.midY)
            let distance = abs(direction.axis(of: point) - direction.axis(of: center))
                + 2 * abs(direction.crossAxis(of: point) - glideCrossAxis)
            choice.consider(cell, frame: frame, in: viewport, distance: distance)
        }
        return choice
    }

    private func poseGlide(_ card: CollectionCell?) {
        if glideCard !== card, glideCard?.position == glidePosition { glideCard?.pose(false) }
        glideCard = card
        glidePosition = card?.position
        card?.pose(true)
    }

    private func firstCard(in lane: CollectionLane) -> Int {
        var offset = max(0, (offsets[lane.id] ?? 0) - (lane.leading ?? 0))
        if let tracks = lane.tracks, tracks.count == lane.total {
            for (index, track) in tracks.enumerated() {
                offset -= track.width + lane.columnGap
                if offset <= 0 { return index }
            }
            return lane.total
        }
        return min(lane.total, Int(offset / max(1, lane.cardWidth + lane.columnGap)))
    }

    private func shelfCardCount(_ lane: CollectionLane, width: CGFloat) -> Int {
        let cardWidth = lane.tracks?.map(\.width).min() ?? lane.cardWidth
        return Int(ceil(width / max(1, cardWidth + lane.columnGap))) + 1
    }

    @discardableResult
    private func stopGlide(restore: Bool = false) -> CollectionCell? {
        var target: CollectionCell?
        if restore, glideAnchor.isFocused, let scroll = glideView, let direction = glideDirection {
            let outlined = glideCard.flatMap { cell -> CollectionCell? in
                guard let position = cell.position, position == glidePosition, card(position) != nil,
                      cell.isDescendant(of: scroll) else { return nil }
                return cell
            }
            target = glideChoice(in: scroll, direction: direction)
                .handoff(outlined: outlined, frame: outlined.map { scroll.convert($0.bounds, from: $0) }, in: scroll.bounds)
        }
        glideTrace?.finish()
        glideTrace = nil
        glideLink?.invalidate()
        glideLink = nil
        glideOffset = nil
        glideView?.isScrollEnabled = glideScrollWasEnabled
        glideView = nil
        glideLane = nil
        glideDirection = nil
        glideClock = nil
        glideAnchor.unpark()
        poseGlide(nil)
        if let target { requestFocus(target) }
        glideAnchor.removeFromSuperview()
        return target
    }

    override var preferredFocusEnvironments: [UIFocusEnvironment] { [scroller] }

    private func requestFocus(_ view: UIView) {
        focusRedirect = true
        defer { focusRedirect = false }
        BrowseFocusAnchor.request(view)
    }

    func shouldMoveFocus(in rail: CollectionRail, context: UICollectionViewFocusUpdateContext) -> Bool {
        guard !focusRedirect, let model, let lane = rail.lane else { return true }
        let heading = context.focusHeading
        // Entering a rail vertically restores its own cursor even if UIKit's geometric
        // candidate is aligned with the outgoing rail's column.
        if rail.geometry.rail, heading.contains(.up) || heading.contains(.down),
           let next = context.nextFocusedView as? CollectionCell, let to = next.position, to.lane == lane.id,
           (context.previouslyFocusedView as? CollectionCell)?.position?.lane != lane.id,
           let index = remembered[lane.id], index != to.index, index < lane.total {
            redirect(CollectionPosition(lane: lane.id, index: index), generation: model.generation)
            return false
        }
        guard let cell = context.previouslyFocusedView as? CollectionCell, let position = cell.position,
              position.lane == lane.id, let ordinal = laneIndices[position.lane] else { return true }
        let physical = heading.contains(.left) ? -1 : heading.contains(.right) ? 1 : 0
        let vertical = heading.contains(.up) ? -1 : heading.contains(.down) ? 1 : 0
        guard physical != 0 || vertical != 0 else { return true }
        let across = model.rtl ? -physical : physical
        #if os(tvOS)
        if !rail.geometry.rail && vertical > 0 || rail.geometry.rail && across > 0 {
            retryAtVisibleEdge(rail, advance: rail.geometry.rail ? 1 : max(1, lane.columns))
        }
        #endif
        let index = position.index
        var target: CollectionPosition?
        if rail.geometry.rail {
            if across != 0, (0..<lane.total).contains(index + across) {
                target = CollectionPosition(lane: lane.id, index: index + across)
            } else if layered, vertical != 0, model.lanes.indices.contains(ordinal + vertical) {
                let next = model.lanes[ordinal + vertical]
                if next.total > 0 { target = CollectionPosition(lane: next.id, index: min(remembered[next.id] ?? 0, next.total - 1)) }
            }
        } else {
            let columns = max(1, lane.columns)
            let row = index / columns
            if across != 0 {
                let next = index + across
                if next >= 0, next < lane.total, next / columns == row {
                    target = CollectionPosition(lane: lane.id, index: next)
                }
            } else if row + vertical >= 0, (row + vertical) * columns < lane.total {
                target = CollectionPosition(lane: lane.id, index: min(lane.total - 1, index + vertical * columns))
            }
        }
        if let target {
            edge = nil
            if card(target) == nil, let targetLane = laneIndices[target.lane].map({ model.lanes[$0] }) {
                requestCards(targetLane, first: target.index, last: target.index + max(1, targetLane.columns) - 1)
                return false
            }
            if diagnostics { keyTimes.append(CACurrentMediaTime()) }
            if (context.nextFocusedView as? CollectionCell)?.position == target { return true }
            redirect(target, generation: model.generation)
            return false
        }
        let direction = physical < 0 ? "left" : physical > 0 ? "right" : vertical < 0 ? "up" : "down"
        if direction != edge, var payload = selection(cell) {
            edge = direction
            payload["direction"] = direction
            onReachEdge(payload)
        }
        if vertical < 0, model.horizontal != true, let lastHeaderTarget, lastHeaderTarget.window != nil {
            DispatchQueue.main.async { [weak self, weak lastHeaderTarget] in
                guard let self, let lastHeaderTarget else { return }
                self.scroll(self.scroller, y: 0)
                self.requestFocus(lastHeaderTarget)
            }
            return false
        }
        return !(rail.geometry.rail && physical != 0 || !rail.geometry.rail && model.letterExit == true && across > 0)
    }

    override func shouldUpdateFocus(in context: UIFocusUpdateContext) -> Bool {
        guard super.shouldUpdateFocus(in: context) else { return false }
        let heading = context.focusHeading
        if !focusRedirect, glideLink != nil, let direction = glideDirection, !heading.isEmpty {
            if heading.contains(direction.heading) { return false }
            stopGlide(restore: true)
        }
        return true
    }

    private func redirect(_ position: CollectionPosition, generation: Int) {
        let previous = UIFocusSystem.focusSystem(for: self)?.focusedItem as? UIView
        DispatchQueue.main.async { [weak self, weak previous] in
            guard let self, self.model?.generation == generation, previous?.isFocused != false else { return }
            self.reveal(position, takeFocus: true, animate: true)
        }
    }

    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        if let previous = context.previouslyFocusedView, let header, previous.isDescendant(of: header) {
            lastHeaderTarget = previous
        }
        if let next = context.nextFocusedView as? CollectionCell, next.position != nil, next.isDescendant(of: self) { return }
        if currentCard != nil || reportedFocus != nil {
            currentCard?.pose(false)
            currentCard = nil
            focusReport?.cancel()
            focusReport = nil
            reportedFocus = nil
            reportedID = nil
            if let model { onItemBlur(["generation": model.generation]) }
        }
    }

    func cardHasFocus(_ cell: CollectionCell) {
        guard let position = cell.position else { return }
        if currentCard !== cell { edge = nil }
        currentCard = cell
        remembered[position.lane] = position.index
        cell.pose(true)
        focusReport?.cancel()
        let work = DispatchWorkItem { [weak self, weak cell] in
            guard let self, let cell, cell.isFocused, let position = cell.position,
                  let event = self.selection(cell), let id = event["id"] as? String,
                  self.reportedFocus != position || self.reportedID != id else { return }
            self.reportedFocus = position
            self.reportedID = id
            self.lastFocusTime = CACurrentMediaTime()
            self.onItemFocus(event)
        }
        focusReport = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, 0.10 - (CACurrentMediaTime() - lastFocusTime)), execute: work)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if glideLink != nil, presses.contains(where: { $0.type == .menu || $0.type == .select }) {
            stopGlide(restore: true)
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        edge = nil
        if let direction = glideDirection, presses.contains(where: { BrowseDirection(press: $0) == direction }) {
            glideClock?.end(at: CACurrentMediaTime())
        }
        let unhandled = presses.filter { press in
            press.type != .playPause || !self.press(currentCard, menu: false)
        }
        if !unhandled.isEmpty { super.pressesEnded(unhandled, with: event) }
    }
    #endif

    private func updateDiagnostics() {
        if diagnostics, window != nil {
            frameMonitor.start { [weak self] timestamp, frames, worst in
                guard let self else { return }
                let surface = self.model?.mode ?? "grid"
                for key in self.keyTimes {
                    NSLog("Vela native \(surface) key \(Int(key * 1000)) drawn \(Int(timestamp * 1000))")
                }
                self.keyTimes.removeAll(keepingCapacity: true)
                if frames > 0 { NSLog("Vela native \(surface) frames \(frames) worstMs \(worst * 1000)") }
            }
        } else {
            frameMonitor.stop()
            keyTimes.removeAll()
        }
    }
}

private final class CollectionFrameMonitor: NSObject {
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var start: CFTimeInterval = 0
    private var count = 0
    private var worst: CFTimeInterval = 0
    private var report: ((CFTimeInterval, Int, CFTimeInterval) -> Void)?

    func start(_ report: @escaping (CFTimeInterval, Int, CFTimeInterval) -> Void) {
        guard link == nil else { return }
        self.report = report
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        self.link = link
        link.add(to: .main, forMode: .common)
    }

    func stop() {
        link?.invalidate()
        link = nil
        report = nil
        last = 0
        start = 0
        worst = 0
        count = 0
    }

    @objc private func frame(_ link: CADisplayLink) {
        let now = link.timestamp
        if start == 0 { start = now }
        if last > 0 { worst = max(worst, now - last) }
        last = now
        count += 1
        if now - start >= 1 {
            report?(now, count, worst)
            start = now
            count = 0
            worst = 0
        } else { report?(now, 0, 0) }
    }
}
