#if os(tvOS)
import ExpoModulesCore
import os
import UIKit

final class VelaHomeScroll: ExpoView {
    var headerBottom = 0.0
    var reduceMotion = false {
        didSet { if reduceMotion { finish(restoreFocus: true) } }
    }

    private weak var scroll: UIScrollView?
    private var focusIsParked = false
    private weak var shellFocus: VelaHomeFocusScope?
    private weak var selected: UIView?
    private let anchor = BrowseFocusAnchor()
    private let outline = CAShapeLayer()
    private var display: CADisplayLink?
    private var direction: BrowseDirection?
    private var released: CFTimeInterval?
    private var previousTime: CFTimeInterval = 0
    private var couldScroll = true
    private var transverse: CGFloat = 0
    private var speed: CGFloat = 0
    private var shelves: [VelaCollectionView] = []
    private var shelfContentHeight: CGFloat = 0
    private var trace: BrowseGlideTrace?
    private var initialWarmQueued = false
    private var initialWarmDone = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        let name = Notification.Name("RCTTVNavigationEventNotification")
        let center = NotificationCenter.default
        center.removeObserver(self, name: name, object: nil)
        if window != nil {
            center.addObserver(self, selector: #selector(remote(_:)), name: name, object: nil)
        } else {
            finish(restoreFocus: false)
            initialWarmDone = false
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard window != nil, !initialWarmQueued, !initialWarmDone, display == nil else { return }
        initialWarmQueued = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.initialWarmQueued = false
            guard self.window != nil, self.display == nil,
                  let scroll = self.firstVerticalScroll(in: self) else { return }
            self.findShelves(in: scroll)
            let viewport = scroll.bounds
            let prepared = CGRect(x: viewport.minX, y: viewport.minY, width: viewport.width, height: viewport.height * 3)
            for shelf in self.shelves where scroll.convert(shelf.bounds, from: shelf).intersects(prepared) {
                if shelf.prepareHomeViewport() { self.initialWarmDone = true }
            }
            self.shelves.removeAll(keepingCapacity: true)
        }
    }

    private func firstVerticalScroll(in view: UIView) -> UIScrollView? {
        if let scroll = view as? UIScrollView, scroll.contentSize.height > scroll.bounds.height + 1 {
            return scroll
        }
        for child in view.subviews {
            if let scroll = firstVerticalScroll(in: child) { return scroll }
        }
        return nil
    }

    private func enclosingScroll(for focus: UIView, direction: BrowseDirection) -> UIScrollView? {
        var ancestor = focus.superview
        while let view = ancestor, view !== self {
            if let scroll = view as? UIScrollView, direction.remaining(in: scroll) > 0.5 {
                // An inner native rail already owns horizontal motion.
                if direction.horizontal && scroll is CollectionRail { return nil }
                return scroll
            }
            ancestor = view.superview
        }
        return nil
    }

    @objc private func remote(_ notification: Notification) {
        guard let event = notification.object as? [String: Any],
              let name = event["eventType"] as? String,
              let direction = BrowseDirection(event: name),
              let action = event["eventKeyAction"] as? Int else { return }
        if action != 0 {
            if self.direction == direction { released = CACurrentMediaTime() }
            return
        }
        guard display == nil, !reduceMotion, !UIAccessibility.isReduceMotionEnabled,
              let focus = UIFocusSystem.focusSystem(for: self)?.focusedItem as? UIView,
              focus.isDescendant(of: self),
              let scroll = enclosingScroll(for: focus, direction: direction) else { return }

        self.scroll = scroll
        self.direction = direction
        let frame = scroll.convert(focus.bounds, from: focus)
        transverse = direction.horizontal ? frame.midY : frame.midX
        let cardWidth = max(frame.width, min(scroll.bounds.width / 3, focus.superview?.bounds.width ?? frame.width))
        speed = direction.horizontal ? cardWidth * 4 : scroll.bounds.height * 1.1
        couldScroll = scroll.isScrollEnabled
        scroll.setContentOffset(scroll.contentOffset, animated: false)
        scroll.isScrollEnabled = false
        // The viewport is the focus item during travel. Repeated presses start
        // their directional search beyond its edge.
        anchor.frame = bounds
        addSubview(anchor)
        focusIsParked = true
        var parent = superview
        while let view = parent {
            if let scope = view as? VelaHomeFocusScope {
                scope.parkedAnchor = anchor
                shellFocus = scope
                break
            }
            parent = view.superview
        }
        BrowseFocusAnchor.request(anchor)
        guard anchor.isFocused else { finish(restoreFocus: false); return }
        anchor.becomeFirstResponder()
        select(focus)

        refreshShelves(in: scroll)
        previousTime = CACurrentMediaTime()
        if BrowseGlideTrace.enabled { trace = BrowseGlideTrace(direction.horizontal ? "home-rail" : "home") }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        display = link
        link.add(to: .main, forMode: .common)
    }

    override func focusItems(in rect: CGRect) -> [any UIFocusItem] {
        // Exclude the authored scroll hierarchy at enumeration, before UIKit scores it.
        if focusIsParked {
            return rect.intersects(anchor.frame) ? [anchor] : []
        }
        return super.focusItems(in: rect)
    }

    override func shouldUpdateFocus(in context: UIFocusUpdateContext) -> Bool {
        if display != nil, context.previouslyFocusedView === anchor, !context.focusHeading.isEmpty {
            return false
        }
        return super.shouldUpdateFocus(in: context)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if display != nil, presses.contains(where: { press in
            if let next = BrowseDirection(press: press) { return next != direction }
            return press.type == .menu || press.type == .select
        }) {
            finish(restoreFocus: true)
        }
        super.pressesBegan(presses, with: event)
    }

    private func findShelves(in view: UIView) {
        if let shelf = view as? VelaCollectionView {
            shelves.append(shelf)
            return
        }
        for child in view.subviews { findShelves(in: child) }
    }

    private func refreshShelves(in scroll: UIScrollView) {
        shelfContentHeight = scroll.contentSize.height
        shelves.removeAll(keepingCapacity: true)
        findShelves(in: scroll)
    }

    @objc private func tick(_ link: CADisplayLink) {
        let measure = collectionSignposts.beginInterval("Advance held Home")
        defer { collectionSignposts.endInterval("Advance held Home", measure) }
        guard anchor.isFocused, window != nil, let scroll, let direction, !UIAccessibility.isReduceMotionEnabled else {
            finish(restoreFocus: false)
            return
        }
        let interval = link.timestamp - previousTime
        guard interval > 0 else { return }
        let elapsed = min(0.04, interval)
        previousTime = link.timestamp
        let throttle = released.map { max(0, 1 - (link.timestamp - $0) / 0.12) } ?? 1
        if throttle <= 0 {
            trace?.append(interval, 0, "released")
            finish(restoreFocus: true)
            return
        }
        let viewport = scroll.bounds
        let edge = direction.edge(of: viewport, ahead: true)
        let remaining = direction.remaining(in: scroll)
        var room = min(remaining, speed * 0.7)
        if scroll.contentSize.height != shelfContentHeight { refreshShelves(in: scroll) }
        for shelf in shelves where shelf.window === window {
            let frame = scroll.convert(shelf.bounds, from: shelf)
            let entrance = (direction.edge(of: frame, ahead: false) - edge) * direction.sign
            guard entrance >= -0.5, entrance <= speed * 0.7 else { continue }
            shelf.prepareHomeViewport()
            if !shelf.homeViewportHasArtwork { room = min(room, max(0, entrance)) }
        }
        let distance = min(room, speed * elapsed * throttle)
        if distance > 0 {
            scroll.setContentOffset(direction.point(viewport.origin, advancing: distance), animated: false)
        }
        let moved = direction.axis(of: scroll.bounds.origin) - direction.axis(of: viewport.origin)
        trace?.append(interval, moved, abs(moved) > 0.05 ? "moved" : remaining < 0.5 ? "edge" : "a")
        let visible = visibleViewport(in: scroll)
        if let frame = outlinedFrame(in: scroll),
           HomeGlideVisibility(frame: frame, in: visible) == .full {
            updateOutline()
        } else if let next = candidates(in: scroll, direction: direction).target {
            select(next)
        }
    }

    private func visibleViewport(in scroll: UIScrollView) -> CGRect {
        let frame = scroll.convert(scroll.bounds, to: window)
        return homeGlideVisibleBounds(scroll.bounds, coveredFromTop: CGFloat(headerBottom) - frame.minY)
    }

    private func outlinedFrame(in scroll: UIScrollView) -> CGRect? {
        guard let selected, selected.isDescendant(of: scroll), selected.window === window else { return nil }
        let frame = scroll.convert(selected.bounds, from: selected)
        var clip = visibleViewport(in: scroll)
        var ancestor: UIView? = selected
        while let view = ancestor, view !== scroll {
            guard !view.isHidden, view.alpha > 0.01 else { return nil }
            if view.clipsToBounds, view !== selected { clip = clip.intersection(scroll.convert(view.bounds, from: view)) }
            ancestor = view.superview
        }
        return clip.intersects(frame) ? frame : nil
    }

    private func candidates(in scroll: UIScrollView, direction: BrowseDirection) -> HomeGlideFocusChoice<UIView> {
        let viewport = visibleViewport(in: scroll)
        var choice = HomeGlideFocusChoice<UIView>()
        func visit(_ view: UIView, visible: CGRect) {
            guard !view.isHidden, view.alpha > 0.01, view.isUserInteractionEnabled else { return }
            let frame = scroll.convert(view.bounds, from: view)
            if view.clipsToBounds && !visible.intersects(frame) { return }
            if isFocusable(view), visible.intersects(frame) {
                let distance = direction.horizontal
                    ? abs(frame.midX - viewport.midX) + 2 * abs(frame.midY - transverse)
                    : abs(frame.midY - viewport.midY) + abs(frame.midX - transverse) * 0.5
                choice.consider(view, frame: frame, in: visible, distance: distance)
            }
            let clip = view.clipsToBounds ? visible.intersection(frame) : visible
            // Fabric parents can place children outside their own bounds.
            for child in view.subviews { visit(child, visible: clip) }
        }
        for child in scroll.subviews { visit(child, visible: viewport) }
        return choice
    }

    private func select(_ view: UIView) {
        if selected !== view {
            (selected as? CollectionCell)?.pose(false)
            selected = view
            (view as? CollectionCell)?.pose(true)
        }
        updateOutline()
    }

    private func updateOutline() {
        guard let selected, !(selected is CollectionCell) else { outline.removeFromSuperlayer(); return }
        let frame = convert(selected.bounds, from: selected).insetBy(dx: -2, dy: -2)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        outline.fillColor = nil
        outline.strokeColor = UIColor.white.cgColor
        outline.lineWidth = 3
        outline.path = UIBezierPath(roundedRect: frame, cornerRadius: 10).cgPath
        if outline.superlayer == nil { layer.addSublayer(outline) }
        CATransaction.commit()
    }

    private func finish(restoreFocus: Bool) {
        let scroller = scroll
        focusIsParked = false
        if shellFocus?.parkedAnchor === anchor { shellFocus?.parkedAnchor = nil }
        shellFocus = nil
        var target: UIView?
        if restoreFocus, anchor.isFocused, let scroll = scroller, let direction {
            let viewport = visibleViewport(in: scroll)
            let outlined = selected.flatMap { isFocusable($0) ? $0 : nil }
            target = candidates(in: scroll, direction: direction)
                .handoff(outlined: outlined, frame: outlinedFrame(in: scroll), in: viewport)
        }
        display?.invalidate()
        display = nil
        trace?.finish()
        trace = nil
        direction = nil
        released = nil
        outline.removeFromSuperlayer()
        (selected as? CollectionCell)?.pose(false)
        selected = nil
        anchor.resignFirstResponder()
        if let target { BrowseFocusAnchor.request(target) }
        anchor.removeFromSuperview()
        scroller?.isScrollEnabled = couldScroll
        scroll = nil
        shelves.removeAll(keepingCapacity: true)
    }

    private func isFocusable(_ view: UIView) -> Bool {
        view.canBecomeFocused && (view as? CollectionCell).map { $0.accessibilityLabel != nil } != false
    }
}
#endif
