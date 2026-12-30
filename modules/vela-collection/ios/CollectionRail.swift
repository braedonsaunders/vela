import os
import UIKit

final class CollectionRail: UICollectionView, UICollectionViewDataSource, UICollectionViewDataSourcePrefetching, UICollectionViewDelegate {
    let geometry = CollectionGeometry()
    weak var surface: VelaCollectionView?
    var lane: CollectionLane?
    private var prepared: [Int: CollectionCellPaint] = [:]
    private var prefetched: Set<Int> = []
    private var generation: Int?
    private var fontScale: CGFloat?
    private var still: Bool?
    private var reloading = false
    private var previousFirst: Int?
    private var warming: Range<Int>?
    private var previousWarmWindow: Range<Int>?
    #if os(iOS)
    private var movementSample: (offset: CGPoint, time: CFTimeInterval)?
    private(set) var rangeLead = 0
    private var posterDirection = 1
    private var posterWork: [Int: CollectionArtwork.Warmup] = [:]
    private var warmsGridPosters: Bool { !geometry.rail && surface?.model?.mode != "rows" }
    #endif

    init(surface: VelaCollectionView) {
        self.surface = surface
        super.init(frame: .zero, collectionViewLayout: geometry)
        dataSource = self
        delegate = self
        prefetchDataSource = self
        backgroundColor = .clear
        contentInsetAdjustmentBehavior = .never
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        register(CollectionCell.self, forCellWithReuseIdentifier: "card")
        #if os(iOS)
        scrollsToTop = false
        #endif
        #if os(tvOS)
        remembersLastFocusedIndexPath = false
        indexDisplayMode = .alwaysHidden
        #endif
        let menu = UILongPressGestureRecognizer(target: self, action: #selector(longPress(_:)))
        #if os(tvOS)
        menu.allowedPressTypes = [NSNumber(value: UIPress.PressType.select.rawValue)]
        #endif
        addGestureRecognizer(menu)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func configure(lane: CollectionLane, horizontal: Bool, top: CGFloat, bottom: CGFloat, reset: Bool) {
        let previous = self.lane
        let rtl = surface?.model?.rtl ?? false
        let model = surface?.model
        let nextGeneration = model?.generation
        let nextFontScale = model?.fontScale
        let nextStill = model?.reduceMotion
        let paintChanged = fontScale != nextFontScale || still != nextStill || geometry.rtl != rtl
        let replace = reset || lane.id != previous?.id || generation != nextGeneration
        let changed = previous != lane || geometry.top != top || geometry.bottom != bottom || geometry.rail != horizontal
        guard changed || replace || paintChanged else { return }
        generation = nextGeneration
        fontScale = nextFontScale
        still = nextStill
        reloading = true
        defer { reloading = false }
        self.lane = lane
        geometry.lane = lane
        geometry.rail = horizontal
        geometry.top = top
        geometry.bottom = bottom
        geometry.rtl = rtl
        // Geometry already mirrors physical frames. UIKit should interpret physical offsets as supplied.
        semanticContentAttribute = rtl ? .forceRightToLeft : .forceLeftToRight
        if replace || paintChanged || lane.cardWidth != previous?.cardWidth || lane.cardHeight != previous?.cardHeight
            || lane.tracks != previous?.tracks {
            prepared.removeAll()
            prefetched.removeAll()
            previousWarmWindow = nil
            #if os(iOS)
            posterWork.removeAll()
            #endif
        }
        if replace {
            previousFirst = nil
            warming = nil
            #if os(iOS)
            movementSample = nil
            rangeLead = 0
            posterDirection = 1
            #endif
        }
        geometry.invalidateLayout()
        reloadData()
        if replace {
            layoutIfNeeded()
            restoreOffset()
        }
    }

    func restoreOffset() {
        guard geometry.rail, let lane, bounds.width > 0 else { return }
        let saved = surface?.offsets[lane.id] ?? 0
        let limit = max(0, contentSize.width - bounds.width)
        setContentOffset(CGPoint(x: geometry.rtl ? max(0, limit - saved) : min(limit, saved), y: 0), animated: false)
    }

    func invalidateCards(_ indices: Set<Int>) {
        for index in indices {
            prepared[index] = nil
            #if os(iOS)
            posterWork[index] = nil
            #endif
        }
        for case let cell as CollectionCell in visibleCells {
            if let index = indexPath(for: cell)?.item, indices.contains(index) { bind(cell, index) }
        }
        if let warming {
            for index in warming where indices.contains(index) { _ = preparation(index, priority: .normal) }
        }
    }

    private func preparation(_ index: Int, priority: Operation.QueuePriority) -> CollectionCellPaint? {
        if let existing = prepared[index] {
            if priority == .high { existing.prioritize() }
            return existing
        }
        guard let surface, let lane, let item = surface.card(CollectionPosition(lane: lane.id, index: index)),
              let paint = paintContext(for: index, in: lane) else { return nil }
        #if os(iOS)
        let result = CollectionCellPaint(card: item, paint: paint, priority: priority,
                                         progressive: warmsGridPosters, diagnostics: surface.diagnostics)
        #else
        let result = CollectionCellPaint(card: item, paint: paint, priority: priority)
        #endif
        prepared[index] = result
        return result
    }

    private func paintContext(for index: Int, in lane: CollectionLane) -> CollectionPaint? {
        let track = lane.tracks.flatMap { $0.indices.contains(index) ? $0[index] : nil }
        let size = CGSize(width: track?.width ?? lane.cardWidth, height: track?.height ?? lane.cardHeight)
        guard size.width > 0, size.height > 0 else { return nil }
        var paint = CollectionPaint(size: size, scale: max(1, traitCollection.displayScale),
                                    fontScale: surface?.model?.fontScale ?? 1, rtl: geometry.rtl)
        #if os(iOS)
        if warmsGridPosters {
            paint.missingPosterColor = CollectionPaint.color(surface?.model?.placeholder.string("backgroundColor") ?? "",
                                                              default: UIColor.secondarySystemBackground.cgColor)
        }
        #endif
        return paint
    }

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
        max(0, lane?.total ?? 0)
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
        let cell = dequeueReusableCell(withReuseIdentifier: "card", for: path) as! CollectionCell
        bind(cell, path.item)
        return cell
    }

    private func bind(_ cell: CollectionCell, _ index: Int) {
        guard let surface, let model = surface.model, let lane else { return }
        let interval = collectionSignposts.beginInterval("Bind card", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Bind card", interval) }
        let position = CollectionPosition(lane: lane.id, index: index)
        let item = surface.card(position)
        #if os(iOS)
        if warmsGridPosters {
            cell.setPosterFallback(item, style: model.placeholder, fontScale: model.fontScale ?? 1, rtl: model.rtl)
        }
        #endif
        cell.bind(position: position, label: item?.label, testId: item?.testId, style: model.placeholder,
                  preparation: preparation(index, priority: .high), still: model.reduceMotion)
        #if os(iOS)
        if warmsGridPosters, indexPathsForVisibleItems.contains(IndexPath(item: index, section: 0)) {
            prepared[index]?.canUpgrade = !isDragging && !isDecelerating && !isTracking
        }
        #endif
        cell.activate = { [weak surface, weak cell] in surface?.press(cell, menu: false) ?? false }
        cell.menu = { [weak surface, weak cell] in surface?.press(cell, menu: true) ?? false }
        #if os(tvOS)
        if cell.isFocused { surface.cardHasFocus(cell) }
        #endif
    }

    func collectionView(_ collectionView: UICollectionView, prefetchItemsAt paths: [IndexPath]) {
        #if os(iOS)
        if warmsGridPosters {
            surface?.scheduleRange()
            return
        }
        #endif
        for path in paths {
            prefetched.insert(path.item)
            _ = preparation(path.item, priority: .low)
        }
        surface?.scheduleRange()
    }

    func collectionView(_ collectionView: UICollectionView, cancelPrefetchingForItemsAt paths: [IndexPath]) {
        for path in paths {
            prefetched.remove(path.item)
            if cellForItem(at: path) == nil, warming?.contains(path.item) != true { prepared[path.item] = nil }
        }
    }

    #if os(iOS)
    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt path: IndexPath) {
        if warmsGridPosters { prepared[path.item]?.canUpgrade = !isDragging && !isDecelerating && !isTracking }
    }

    private func upgradeVisiblePosters(_ settled: Bool) {
        guard warmsGridPosters else { return }
        for path in indexPathsForVisibleItems { prepared[path.item]?.canUpgrade = settled }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { upgradeVisiblePosters(false) }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { upgradeVisiblePosters(true) }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        rangeLead = 0
        upgradeVisiblePosters(true)
        surface?.scheduleRange()
    }
    #endif

    func collectionView(_ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt path: IndexPath) {
        (cell as? CollectionCell)?.releaseDrawing()
        #if os(iOS)
        if warmsGridPosters { posterWork[path.item] = nil }
        #endif
        if !prefetched.contains(path.item) && warming?.contains(path.item) != true { prepared[path.item] = nil }
    }

    func hasFinishedPicture(at index: Int) -> Bool {
        prepared[index]?.picture?.artworkSettled == true
    }

    #if os(tvOS)
    func prepareHomeCards(_ indices: ClosedRange<Int>) {
        for index in indices { _ = preparation(index, priority: .normal) }
    }
    #endif

    func prepareNearby(first: Int, last: Int, direction: Int) {
        guard let lane, first >= 0, last < lane.total else { return }
        #if os(iOS)
        if warmsGridPosters {
            prepareGridPosters(lane, visible: first..<(last + 1), lead: direction)
            return
        }
        #endif
        let oldWarm = warming
        let window = first..<(last + 1)
        #if os(tvOS)
        let lead = max(12, min(42, abs(direction)))
        #else
        let lead = max(12, min(30, abs(direction)))
        #endif
        defer { previousFirst = first }
        if direction > 0 || (direction == 0 && first > (previousFirst ?? first)) {
            warming = (last + 1)..<min(lane.total, last + 1 + lead)
        } else if direction < 0 || first < (previousFirst ?? first) {
            warming = max(0, first - lead)..<first
        } else if warming == nil {
            warming = (last + 1)..<min(lane.total, last + 13)
        }
        guard window != previousWarmWindow || oldWarm != warming else { return }
        previousWarmWindow = window
        let keep = min(max(0, first - 12), warming?.lowerBound ?? first)..<max(last + 13, warming?.upperBound ?? last + 1)
        for key in Array(prepared.keys) where !keep.contains(key) { prepared[key] = nil }
        prefetched = prefetched.filter(keep.contains)
        if let warming {
            if warming.upperBound <= first {
                for index in warming.reversed() { _ = preparation(index, priority: .normal) }
            } else {
                for index in warming { _ = preparation(index, priority: .normal) }
            }
        }
    }

    #if os(iOS)
    func gridPosterLookahead(_ lane: CollectionLane, visible: Range<Int>, lead: Int) -> Range<Int>? {
        guard warmsGridPosters else { return nil }
        return collectionPosterRange(first: visible.lowerBound, end: visible.upperBound,
                                     columns: max(1, lane.columns), total: lane.total,
                                     lead: lead == 0 ? posterDirection : lead)
    }

    private func prepareGridPosters(_ lane: CollectionLane, visible: Range<Int>, lead: Int) {
        guard let ahead = gridPosterLookahead(lane, visible: visible, lead: lead) else { return }
        if lead != 0 { posterDirection = lead.signum() }
        for index in Array(posterWork.keys) where !visible.contains(index) && !ahead.contains(index) {
            posterWork[index] = nil
        }
        let ordered = posterDirection > 0 ? Array(ahead) : Array(ahead.reversed())
        for index in ordered where posterWork[index] == nil {
            guard let card = surface?.card(CollectionPosition(lane: lane.id, index: index)),
                  let paint = paintContext(for: index, in: lane) else { continue }
            posterWork[index] = CollectionArtwork.Warmup(card: card, paint: paint, diagnostics: surface?.diagnostics == true)
        }
    }
    #endif

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        deselectItem(at: path, animated: false)
        _ = surface?.press(cellForItem(at: path) as? CollectionCell, menu: false)
    }

    @objc private func longPress(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began else { return }
        #if os(tvOS)
        let cell = surface?.currentCard
        #else
        let cell = indexPathForItem(at: gesture.location(in: self)).flatMap { cellForItem(at: $0) } as? CollectionCell
        #endif
        _ = surface?.press(cell, menu: true)
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        #if os(tvOS)
        if surface?.restoreHeldViewport(self) == true { return }
        #endif
        #if os(iOS)
        let now = CACurrentMediaTime()
        let previous = movementSample
        movementSample = (contentOffset, now)
        if !reloading, isTracking || isDragging || isDecelerating, let previous, let lane, now > previous.time {
            let step = geometry.rail ? lane.cardWidth + lane.columnGap : lane.cardHeight + lane.rowGap
            let distance = geometry.rail
                ? (contentOffset.x - previous.offset.x) * (geometry.rtl ? -1 : 1)
                : contentOffset.y - previous.offset.y
            let cardsPerStep = geometry.rail ? 1 : max(1, lane.columns)
            rangeLead = collectionRangeLead(distance: distance, pitch: step, cardsPerStep: cardsPerStep,
                                            elapsed: now - previous.time)
        } else {
            rangeLead = 0
        }
        #endif
        if !reloading, geometry.rail, let lane, bounds.width > 0 {
            let limit = max(0, contentSize.width - bounds.width)
            surface?.offsets[lane.id] = max(0, min(limit, geometry.rtl ? limit - contentOffset.x : contentOffset.x))
        }
        surface?.scheduleRange()
    }

    #if os(tvOS)
    func indexPathForPreferredFocusedView(in collectionView: UICollectionView) -> IndexPath? {
        guard let lane, lane.total > 0 else { return nil }
        let index = surface?.remembered[lane.id] ?? 0
        return IndexPath(item: min(index, lane.total - 1), section: 0)
    }

    func collectionView(_ collectionView: UICollectionView, canFocusItemAt path: IndexPath) -> Bool { true }

    func collectionView(_ collectionView: UICollectionView, shouldUpdateFocusIn context: UICollectionViewFocusUpdateContext) -> Bool {
        surface?.shouldMoveFocus(in: self, context: context) ?? true
    }

    func collectionView(_ collectionView: UICollectionView, didUpdateFocusIn context: UICollectionViewFocusUpdateContext,
                        with coordinator: UIFocusAnimationCoordinator) {
        (context.previouslyFocusedView as? CollectionCell)?.pose(false)
        if let cell = context.nextFocusedView as? CollectionCell, cell.position?.lane == lane?.id {
            surface?.cardHasFocus(cell)
        }
    }
    #endif
}
