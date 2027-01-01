#if os(iOS)
import ExpoModulesCore
import UIKit

private struct GuideHit: Equatable {
    let row: Int
    let minute: CGFloat
    let id: String
    var watch = false
}

final class VelaGuideCollectionView: ExpoView, UIScrollViewDelegate, UIContextMenuInteractionDelegate, UIGestureRecognizerDelegate {
    let onWindow = EventDispatcher(), onProgramme = EventDispatcher(), onExit = EventDispatcher()
    let onDataApplied = EventDispatcher()
    private let scroll = UIScrollView()
    private let timeline = UIView(), railHost = UIView(), ruler = UIView(), corner = UILabel()
    private let top = UIButton(type: .custom), clock = UILabel(), times = UILabel()
    private let topClearance = CAShapeLayer()
    private let line = UIView(), rulerEdge = UIView(), cornerBackground = UIView()
    private var ticks: [GuideTouchTick] = []
    private var gridLines: [UIView] = []
    private var slots: [GuideTouchRow] = []
    private var channels: [[String: Any]] = [], indices: [String: Int] = [:]
    private var selectedChannel = "", selectedProgramme = ""
    private var retainedRows: [String: Int] = [:]
    private var details: [String: [String: Any]] = [:], drawings: [String: [String: Any]] = [:]
    private var flingGoal: CGPoint?
    private var flingX: CGFloat?
    private var dragDirection: String?
    private var guideOffset: CGPoint {
        CGPoint(x: flingX ?? scroll.contentOffset.x, y: scroll.contentOffset.y)
    }
    private var flingLink: CADisplayLink?
    private var flingClock: CFTimeInterval = 0
    private var flingSpeed: CGFloat = 0
    private var horizontalFling: Bool { flingGoal.map { abs($0.x - guideOffset.x) > 0.5 } ?? false }
    private var flingStart: (offset: CGPoint, time: CFTimeInterval)?
    private var dragPosition: CGPoint?
    private var labels: [Int: (String, Bool)] = [:]
    private var style = GuideTouchStyle()
    private var minutes: CGFloat = 1440, scale: CGFloat = 6, row: CGFloat = 58, rail: CGFloat = 84
    private let nameMotion = GuideNameMotion()
    private var canMoveName = false
    private var calendar = GuideViewportCalendar()
    private var shownDayLabel: String?
    private var startsAt: Double = 0, now: CGFloat = -1
    private var listingClock: GuideListingClock?
    private var selected: GuideHit?, hovered: GuideHit?
    /// The channel of the viewer's last pick here, until the page answers with it.
    private var unanswered: (channel: String, at: CFTimeInterval)?
    private weak var menuSource: UIView?
    private var menuIdentifier: NSUUID?
    private var oldWindow: Window?, lastWindowTime: CFTimeInterval = 0
    private var windowWork: DispatchWorkItem?, focusWork: DispatchWorkItem?, timesWork: DispatchWorkItem?
    private var rowOffsets = GuideRowOffsets()
    private var lineupAnchor: (String, CGFloat)?
    private var lineupChanged = false
    private var clockSize: CGSize = .zero
    private var timesWidth: CGFloat = 0
    private var rulerHeight: CGFloat { max(style.ruler, clockSize.height + 14) }
    private var groupPan: UIPanGestureRecognizer!
    private var pendingCommand: [String: Any]?, serial = -1, placeId: String?
    /// The channel to open at, until the lineup reaches far enough to stand there. A viewer who moves is left alone.
    private var awaited: (channel: String, minute: CGFloat)?
    private var enabled = true, ready = false, applying = false, folded = false, timesRested = true
    private var keyboardFocus = false
    private var nameKeys = Set<UIKeyboardHIDUsage>()
    private var repeatingKey: UIKeyboardHIDUsage?
    private var repeatTimer: DispatchSourceTimer?
    private var lastFocusTime: CFTimeInterval = 0
    private var rtl = false
    private var styleVersion = 0, slotVersion = 0, revision = 0
    private var renderedY: CGFloat?
    private var renderedRows = 0..<0
    private var renderedSlotCount = 0
    var diagnostics = false
    private lazy var diagnosticsProbe = GuideNativeDiagnostics(surface: "guide")
    private lazy var bridge = GuideBridge(lineup: { [weak self] in self?.setChannels($0) },
        data: { [weak self] in self?.apply($0) }, acknowledge: { [weak self] delivery, needsFull in
            self?.onDataApplied(["delivery": delivery, "needsFull": needsFull])
        })

    private struct Window: Equatable {
        let first: Int, last: Int, from: CGFloat, to: CGFloat, folded: Bool
        let requestedMinute: CGFloat?, drive: String?, day: Int?
        let moving: Bool
        let landingFirst: Int?, landingLast: Int?
    }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = guideInitialBackground
        scroll.delegate = self
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.showsHorizontalScrollIndicator = false
        scroll.showsVerticalScrollIndicator = false
        scroll.isDirectionalLockEnabled = true
        scroll.bounces = false
        scroll.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
        scroll.addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(pointerMoved(_:))))
        scroll.addInteraction(UIContextMenuInteraction(delegate: self))
        let group = UIPanGestureRecognizer(target: self, action: #selector(openGroups(_:)))
        group.maximumNumberOfTouches = 1
        group.delegate = self
        scroll.addGestureRecognizer(group)
        scroll.panGestureRecognizer.require(toFail: group)
        groupPan = group
        addSubview(scroll)
        for view in [timeline, railHost, ruler, cornerBackground, corner] {
            view.isUserInteractionEnabled = false
            view.clipsToBounds = true
            addSubview(view)
        }
        ruler.accessibilityElementsHidden = true
        corner.accessibilityElementsHidden = true
        timeline.addSubview(line)
        ruler.addSubview(clock); ruler.addSubview(times); ruler.addSubview(rulerEdge)
        clock.textAlignment = .center; clock.clipsToBounds = true; clock.numberOfLines = 1
        times.numberOfLines = 1
        top.addTarget(self, action: #selector(goToTop), for: .touchUpInside)
        top.accessibilityIdentifier = "guide-back-to-top"
        topClearance.fillRule = .evenOdd
        topClearance.fillColor = UIColor.black.cgColor
        top.layer.borderWidth = 1
        top.layer.shadowOpacity = 1; top.layer.shadowRadius = 16
        top.layer.shadowOffset = CGSize(width: 0, height: 12)
        addSubview(top)
        isAccessibilityElement = false
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            nameMotion.stop()
            diagnosticsProbe.stop()
            stopFling()
            stopRepeating()
            windowWork?.cancel(); windowWork = nil
            focusWork?.cancel(); focusWork = nil
            timesWork?.cancel(); timesWork = nil
            keepPlace()
        } else { setNeedsLayout() }
    }

    func setLineupJSON(_ json: String) { bridge.setLineup(json) }
    func setDataJSON(_ json: String) { bridge.setData(json) }
    func setActive(_ active: Bool) {
        enabled = active
        isUserInteractionEnabled = active
        accessibilityElementsHidden = !active
        if active {
            oldWindow = nil
            reportWindow(rest: true)
        } else {
            nameMotion.stop()
            nameKeys.removeAll()
            stopFling()
            stopRepeating()
            if isFirstResponder { resignFirstResponder() }
            windowWork?.cancel(); windowWork = nil
            focusWork?.cancel(); focusWork = nil
        }
    }

    private func setChannels(_ lineup: GuideLineup) {
        nameMotion.stop()
        let oldFirst = firstRow
        let oldOffset = scroll.contentOffset.y
        let hit = selected
        let cursor = hit.map { item in
            GuideLineupCursor(channel: channels.indices.contains(item.row) ? channels[item.row]["id"] as? String : nil, row: item.row)
        }
        let selectedRow = cursor?.restoredRow(in: lineup.indices, count: lineup.channels.count, previousCount: channels.count) {
            channels[$0]["id"] as? String
        }
        let followsSelection = hit.map { rowTop($0.row + 1) > oldOffset && rowTop($0.row) < oldOffset + scroll.bounds.height } ?? false
        let oldAnchor = followsSelection ? hit?.row ?? oldFirst : oldFirst
        let nextAnchor = followsSelection ? selectedRow : GuideLineupCursor(
            channel: channels.indices.contains(oldFirst) ? channels[oldFirst]["id"] as? String : nil, row: oldFirst
        ).restoredRow(in: lineup.indices, count: lineup.channels.count, previousCount: channels.count,
            previousChannel: { channels[$0]["id"] as? String })
        lineupAnchor = nextAnchor.flatMap { lineup.channels[$0]["id"] as? String }.map { ($0, oldOffset - rowTop(oldAnchor)) }
        lineupChanged = true
        channels = lineup.channels; indices = lineup.indices
        if let hit, let index = selectedRow {
            selected = GuideHit(row: index, minute: hit.minute, id: hit.id, watch: hit.watch)
        } else { selected = nil }
        oldWindow = nil
        hovered = nil
        details.removeAll(); drawings.removeAll(); retainedRows.removeAll()
        for slot in slots { slot.invalidate() }
    }

    func setSelection(_ state: [String: String]) {
        let channel = state["channel"] ?? ""
        let programme = state["programme"] ?? ""
        if let hit = selected, channel == selectedChannel, channels.indices.contains(hit.row),
           channels[hit.row]["id"] as? String == channel, hit.id == selectedProgramme, hit.id != programme {
            // A shared live-clock rollover updates the ring without moving the viewport.
            selected = GuideHit(row: hit.row, minute: now, id: programme)
        }
        if unanswered?.channel == channel { unanswered = nil }
        let picking = unanswered.map { CACurrentMediaTime() - $0.at < 1 } ?? false
        if let hit = selected, channel != selectedChannel, !picking, channels.indices.contains(hit.row),
           channels[hit.row]["id"] as? String != channel {
            // The page moved on by itself, as after channels were flicked past in full screen: one ring, on its channel.
            selected = keyboardFocus ? indices[channel].map { self.programme(at: $0, minute: max(0, now)) } : nil
        }
        selectedChannel = channel
        selectedProgramme = programme
        times.text = state["times"] ?? ""
        timesWidth = times.intrinsicContentSize.width + 12
        render()
    }

    private func apply(_ data: [String: Any]) {
        guard let touch = data["touch"] as? [String: Any] else { return }
        let began = CACurrentMediaTime()
        applying = true
        let oldOffset = guideOffset
        let oldStart = startsAt, oldScale = scale, oldRow = row
        let oldFirst = firstRow, oldInset = oldOffset.y - rowTop(oldFirst)
        let oldMode = style.nowList
        let oldStyle = style
        let oldVersion = styleVersion
        let next = GuideTouchStyle(touch, chrome: data["chrome"] as? [String: Any] ?? [:],
            star: data["logoStar"], favouriteLabel: data["favouriteLabel"] as? String ?? "", failures: data["channelFailures"])
        revision += 1
        if style.appearance != next.appearance || row != guideNumber(data["row"], 58) { styleVersion += 1 }
        if styleVersion != oldVersion || style.tapLabels != next.tapLabels { slotVersion += 1 }
        style = next
        row = max(1, guideNumber(data["row"], 58))
        rail = guideNumber(data["rail"], 84)
        scale = max(0.01, guideNumber(data["scale"], 6))
        minutes = max(1, guideNumber(data["minutes"], 1440))
        startsAt = (data["startsAt"] as? NSNumber)?.doubleValue ?? 0
        now = guideNumber(data["now"], -1)
        listingClock = GuideListingClock(data)
        let delta = oldStart > 0 && startsAt > 0 ? CGFloat((oldStart - startsAt) / 60000) : 0
        if oldScale != scale || oldRow != row || styleVersion != oldVersion {
            drawings.removeAll(keepingCapacity: true)
            labels.removeAll(keepingCapacity: true)
        } else if delta != 0 {
            // A sliding date range changes coordinates even when the programme
            // pictures at the current absolute time are still usable.
            let shift = delta * scale
            for id in Array(drawings.keys) {
                guard var drawing = drawings[id] else { continue }
                drawing["originX"] = guideNumber(drawing["originX"], 0) + shift
                drawings[id] = drawing
            }
            labels = Dictionary(uniqueKeysWithValues: labels.map { ($0.key + Int(delta.rounded()), $0.value) })
        }
        for tick in data["ticks"] as? [[String: Any]] ?? [] {
            labels[Int(guideNumber(tick["minute"], 0))] = (tick["label"] as? String ?? "", tick["hour"] as? Bool ?? false)
        }
        if lineupChanged || row != oldRow || oldMode != style.nowList || (style.nowList && oldStyle.appearance != style.appearance) {
            rowOffsets.reset(count: channels.count, base: row)
        }
        let facts = listingClock.map { clock in
            (data["rows"] as? [[String: Any]] ?? []).map(clock.touchFacts)
        } ?? (touch["rows"] as? [[String: Any]] ?? [])
        for raw in facts {
            guard let id = raw["id"] as? String else { continue }
            details[id] = raw; retainedRows[id] = revision
            if style.nowList && !style.compactRows, let index = indices[id] { rowOffsets.update(index, height: style.nowHeight(raw)) }
        }
        for raw in data["drawings"] as? [[String: Any]] ?? [] {
            guard let id = raw["channelId"] as? String else { continue }
            if let revision = raw["rowRevision"] as? Int, drawings[id]?["rowRevision"] as? Int == revision { continue }
            let cells = raw["cells"] as? [[String: Any]] ?? []
            if cells.isEmpty, drawings[id] != nil,
               details[id]?["empty"] as? Bool != true, details[id]?["unavailable"] as? Bool != true { continue }
            drawings[id] = raw
        }
        if retainedRows.count > 256 {
            let evicted = retainedRows.sorted { $0.value < $1.value }.prefix(retainedRows.count - 256)
            for (id, _) in evicted { retainedRows.removeValue(forKey: id); details.removeValue(forKey: id); drawings.removeValue(forKey: id) }
        }
        calendar = GuideViewportCalendar(data)
        canMoveName = data["nameMotion"] as? Bool == true
        if !canMoveName { nameMotion.stop() }
        shownDayLabel = nil
        clock.text = data["nowLabel"] as? String
        accessibilityLabel = style.label("guide")
        applyStyle()
        if oldMode != style.nowList || lineupChanged && !horizontalFling { stopFling() }
        else if let goal = flingGoal, oldStart != startsAt || oldScale != scale {
            flingGoal = CGPoint(x: (goal.x / oldScale + delta) * scale, y: goal.y)
        }
        ready = true
        if oldMode != style.nowList { oldWindow = nil; folded = false }
        updateGeometry()
        if let command = pendingCommand, bounds.width > 0 {
            pendingCommand = nil
            position(command)
        } else {
            let index = lineupAnchor.flatMap { indices[$0.0] } ?? oldFirst
            let inset = lineupAnchor?.1 ?? oldInset
            if let hit = selected, !style.nowList, channels.indices.contains(hit.row) {
                selected = programme(at: hit.row, minute: hit.minute + delta)
            }
            let nextOffset = clamped(CGPoint(x: (oldOffset.x / oldScale + delta) * scale,
                y: rowTop(index) + min(rowHeight(index) - 1, inset)))
            if flingX != nil {
                flingX = nextOffset.x
                if nextOffset.y != scroll.contentOffset.y { scroll.contentOffset.y = nextOffset.y }
            }
            if flingX == nil, nextOffset != scroll.contentOffset { scroll.setContentOffset(nextOffset, animated: false) }
            if dragPosition != nil, nextOffset != oldOffset { dragPosition = nextOffset }
        }
        awaited?.minute += delta
        if lineupChanged { reachAwaitedChannel() }
        lineupChanged = false; lineupAnchor = nil
        applying = false
        render()
        reportWindow()
        if diagnostics {
            print("Vela native guide data \((CACurrentMediaTime() - began) * 1000)ms channels \(channels.count) rows \(details.count)")
            diagnosticsProbe.sample()
        }
    }

    private func updateDayLabel(_ day: String) {
        let label = style.compactHeader ? day : day.uppercased()
        guard label != shownDayLabel else { return }
        shownDayLabel = label
        corner.attributedText = NSAttributedString(string: label, attributes: [
            .kern: style.compactHeader ? 0 : 1.6, .font: style.font(12, 650), .foregroundColor: style.colour("secondary")
        ])
    }

    private func applyStyle() {
        accessibilityCustomActions = style.nowList ? nil : [
            UIAccessibilityCustomAction(name: style.label("earlier"), target: self, selector: #selector(earlierListings)),
            UIAccessibilityCustomAction(name: style.label("later"), target: self, selector: #selector(laterListings)),
        ]

        backgroundColor = style.colour("background")
        railHost.backgroundColor = style.colour("rail")
        cornerBackground.backgroundColor = style.colour("rail"); corner.textColor = style.colour("secondary")
        corner.font = style.font(12, 650)
        ruler.backgroundColor = style.colour("ruler")
        rulerEdge.backgroundColor = style.colour("edge")
        clock.backgroundColor = style.colour("now"); clock.textColor = style.colour("liveInk"); clock.font = style.font(12, 700)
        times.textColor = style.colour("ink"); times.font = style.font(12, 650)
        clockSize = CGSize(width: ceil(clock.intrinsicContentSize.width) + 16, height: ceil(clock.font.lineHeight) + 6)
        clock.layer.cornerRadius = clockSize.height / 2
        timesWidth = times.intrinsicContentSize.width + 12
        line.backgroundColor = style.colour("now")
        let popover = style.colour("popover")
        top.backgroundColor = popover.cgColor.alpha > 0 ? popover.withAlphaComponent(1) : guideInitialSurface
        top.layer.borderColor = style.colour("edge").cgColor
        top.layer.shadowColor = style.colour("shadow").cgColor
        top.accessibilityLabel = style.label("top")
        top.tintColor = style.colour("ink")
        top.setImage(UIImage(systemName: style.phone ? "arrow.up" : "chevron.up"), for: .normal)
        top.titleLabel?.font = style.font(14, 600)
        top.setTitleColor(style.colour("ink"), for: .normal)
        top.setTitle(style.phone ? nil : "  " + style.label("top"), for: .normal)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard ready else { return }
        applying = true
        updateGeometry()
        if let command = pendingCommand, bounds.width > 0 {
            pendingCommand = nil; position(command)
        }
        applying = false
        render()
        reportWindow()
    }

    private func updateGeometry() {
        rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
        let header = style.nowList ? 0 : rulerHeight
        let width = max(0, bounds.width - rail), height = max(0, bounds.height - header)
        let x = rtl ? 0 : rail
        timeline.frame = CGRect(x: x, y: header, width: width, height: height)
        railHost.frame = CGRect(x: rtl ? width : 0, y: header, width: rail, height: height)
        ruler.frame = CGRect(x: x, y: 0, width: width, height: header)
        let pad: CGFloat = style.small ? 6 : 20
        cornerBackground.frame = CGRect(x: railHost.frame.minX, y: 0, width: rail, height: header)
        corner.frame = CGRect(x: railHost.frame.minX + pad, y: 0, width: max(0, rail - 2 * pad), height: header)
        corner.textAlignment = rtl ? .right : .left
        ruler.isHidden = style.nowList; corner.isHidden = style.nowList; railHost.isHidden = style.nowList
        scroll.transform = rtl ? CGAffineTransform(scaleX: -1, y: 1) : .identity
        scroll.bounds.size = CGSize(width: bounds.width, height: height)
        scroll.center = CGPoint(x: bounds.midX, y: header + height / 2)
        updateContentExtent()
        if groupPan.isEnabled != (style.groupSwipe && !style.nowList) { groupPan.isEnabled = style.groupSwipe && !style.nowList }
        let safeGutter = rtl ? style.leading : style.trailing
        let offset = clamped(scroll.contentOffset)
        if offset != scroll.contentOffset { scroll.contentOffset = offset }
        if flingX != nil { flingX = clamped(guideOffset).x }
        let topWidth: CGFloat = style.phone ? 44 : top.intrinsicContentSize.width + 28
        let gutter: CGFloat = style.phone ? 8 : 16
        top.frame = CGRect(x: rtl ? safeGutter + gutter : max(0, bounds.width - safeGutter - gutter - topWidth),
            y: max(0, bounds.height - style.bottom - gutter - 44), width: topWidth, height: 44)
        // Exclude the floating control from the tablet drawing area. A programme
        // label must never be visible through the control, even with translucent skins.
        let clearance = timeline.convert(top.frame.insetBy(dx: -3, dy: -3), from: self)
        let path = UIBezierPath(rect: timeline.bounds)
        path.append(UIBezierPath(roundedRect: clearance, cornerRadius: top.layer.cornerRadius + 3))
        CATransaction.begin(); CATransaction.setDisableActions(true)
        topClearance.frame = timeline.bounds
        topClearance.path = path.cgPath
        CATransaction.commit()
        top.layer.cornerRadius = style.phone ? 22 : min(style.controlRadius, top.bounds.height / 2)
    }

    private func clamped(_ point: CGPoint) -> CGPoint {
        guideViewportOffset(point, content: scroll.contentSize, viewport: scroll.bounds.size)
    }

    private func updateContentExtent() {
        let footer = style.bottom + (style.phone ? (folded && !style.fixedPreview ? 60 + style.reserve : style.nowList ? 24 : 60) : 24)
        let size = CGSize(width: style.nowList ? bounds.width : max(bounds.width, rail + minutes * scale),
                          height: rowTop(channels.count) + footer)
        if size != scroll.contentSize { scroll.contentSize = size }
    }

    private func rowTop(_ index: Int) -> CGFloat { style.nowList ? rowOffsets.offset(index) : CGFloat(index) * row }
    private func rowHeight(_ index: Int) -> CGFloat { style.nowList ? rowOffsets.height(index) : row }
    private func rowAt(_ y: CGFloat) -> Int {
        if style.nowList { return rowOffsets.row(at: y) }
        return max(0, Int(y / row))
    }
    private var firstRow: Int { min(max(0, channels.count - 1), rowAt(scroll.contentOffset.y)) }

    func navigate(_ command: [String: Any]) {
        guard ready, bounds.width > 0, !channels.isEmpty else { pendingCommand = command; return }
        stopFling()
        position(command)
        render()
        scrollSettled()
    }

    private func keepPlace() {
        guard let placeId, ready, serial >= 0, startsAt != 0, !channels.isEmpty, !lineupChanged else { return }
        let top = firstRow
        let hit = selected.flatMap { channels.indices.contains($0.row) ? $0 : nil }
        GuidePlace.keep(GuidePlace(serial: serial, topChannel: channels[top]["id"] as? String ?? "",
            inset: scroll.contentOffset.y - rowTop(top),
            left: GuidePlace.moment(guideOffset.x / scale, startsAt: startsAt),
            channel: hit.flatMap { channels[$0.row]["id"] as? String },
            minute: GuidePlace.moment(hit?.minute ?? 0, startsAt: startsAt), programme: hit?.id ?? "",
            nowList: style.nowList, folded: folded), for: placeId)
    }

    private func restorePlace(_ id: String) {
        guard let place = GuidePlace.take(id), place.nowList == style.nowList, let top = indices[place.topChannel] else { return }
        serial = place.serial
        if folded != place.folded { folded = place.folded; updateContentExtent() }
        let x = style.nowList ? 0 : GuidePlace.minute(place.left, startsAt: startsAt) * scale
        scroll.setContentOffset(clamped(CGPoint(x: x, y: rowTop(top) + place.inset)), animated: false)
        if let index = place.channel.flatMap({ indices[$0] }) {
            selected = GuideHit(row: index, minute: GuidePlace.minute(place.minute, startsAt: startsAt), id: place.programme)
        }
    }

    private func position(_ command: [String: Any]) {
        nameMotion.stop()
        if let id = command["place"] as? String, id != placeId {
            placeId = id
            if serial < 0 { restorePlace(id) }
        }
        let next = (command["serial"] as? NSNumber)?.intValue ?? 0
        guard next > serial else { return }
        serial = next
        stopFling()
        let id = command["channel"] as? String ?? ""
        let index = indices[id]
        let minute = guideNumber(command["minute"], 0)
        let focus = command["focus"] as? Bool == true
        let left = guideNumber(command["left"], minute - timeline.bounds.width / scale / 3)
        let x = style.nowList ? 0 : left * scale
        let top = index.map(landingTop)
        scroll.setContentOffset(clamped(CGPoint(x: x, y: top ?? scroll.contentOffset.y)), animated: false)
        awaited = id.isEmpty || top.map { scroll.contentOffset.y >= $0 - 0.5 } == true ? nil : (id, minute)
        if let index, !style.nowList {
            selected = programme(at: index, minute: minute)
            if focus { emitFocus(rest: true) }
        }
    }

    private func landingTop(_ index: Int) -> CGFloat { rowTop(max(0, index - (style.nowList ? 0 : 1))) }

    /// The rest of a large lineup arrives after the guide opened.
    private func reachAwaitedChannel() {
        guard let awaited, let index = indices[awaited.channel] else { return }
        let top = landingTop(index)
        scroll.setContentOffset(clamped(CGPoint(x: scroll.contentOffset.x, y: top)), animated: false)
        if !style.nowList { selected = programme(at: index, minute: awaited.minute) }
        if scroll.contentOffset.y >= top - 0.5 { self.awaited = nil }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard ready, !applying else { return }
        trackDrag()
        if style.phone && !style.fixedPreview {
            let next = folded ? scroll.contentOffset.y > 2 : scroll.contentOffset.y >= 48
            if next != folded {
                folded = next
                applying = true; updateContentExtent(); applying = false
            }
        }
        paintScroll()
        reportWindow()
        if diagnostics { diagnosticsProbe.sample() }
    }

    private func paintScroll() {
        nameMotion.stop()
        timesRested = false
        let offset = guideOffset
        if style.phone, !style.nowList, renderedY == offset.y, renderedSlotCount > 0 {
            // Horizontal travel changes positions inside the programme rows.
            // The rail, slots, placeholders and their hit geometry stay put.
            for index in renderedRows {
                let id = channels[index]["id"] as? String ?? ""
                let selection = selected?.row == index ? selected?.id ?? "" : selectedChannel == id ? selectedProgramme : ""
                slots[index % renderedSlotCount].positionProgrammes(offset: offset.x, selected: selection,
                    hovered: hovered?.row == index ? hovered?.id : nil)
            }
            renderRuler()
        } else {
            render(allowNameMotion: false)
        }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        nameMotion.stop()
        stopFling()
        dragPosition = scrollView.contentOffset
        dragDirection = nil
        hovered = nil
        awaited = nil
    }

    private func trackDrag() {
        guard scroll.isDragging, let previous = dragPosition else { return }
        let proposed = scroll.contentOffset
        let dx = proposed.x - previous.x, dy = proposed.y - previous.y
        guard max(abs(dx), abs(dy)) > 0.01 else { return }
        dragPosition = proposed
        dragDirection = !style.nowList && abs(dx) > abs(dy)
            ? (dx > 0 ? "right" : "left")
            : (dy > 0 ? "down" : "up")
    }

    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint,
                                  targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        let position = scrollView.contentOffset
        dragPosition = nil
        dragDirection = nil
        let natural = clamped(targetContentOffset.pointee)
        let dx = abs(natural.x - position.x), dy = abs(natural.y - position.y)
        guard max(dx, dy) > 4 else { return }
        targetContentOffset.pointee = position
        guard !style.reduceMotion, !UIAccessibility.isReduceMotionEnabled else { return }
        let horizontal = !style.nowList && dx > dy
        flingGoal = horizontal ? CGPoint(x: natural.x, y: position.y) : CGPoint(x: position.x, y: natural.y)
        // The scroll view continues to handle the finger. Once it lifts,
        // the phone timeline can translate directly on the display link.
        if horizontal, style.phone { flingX = position.x }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if flingGoal != nil {
            let link = CADisplayLink(target: self, selector: #selector(advanceFling(_:)))
            flingClock = CACurrentMediaTime()
            if diagnostics { flingStart = (scroll.contentOffset, flingClock) }
            flingLink = link
            link.add(to: .main, forMode: .common)
            reportWindow(rest: true)
        } else if !decelerate { scrollSettled() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        if flingLink == nil { scrollSettled() }
    }
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { scrollSettled() }
    func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { scrollSettled() }

    @objc private func advanceFling(_ link: CADisplayLink) {
        guard ready, enabled, window != nil, !style.reduceMotion, !UIAccessibility.isReduceMotionEnabled,
              let target = flingGoal else { stopFling(); return }
        let offset = guideOffset
        let goal = clamped(target)
        let horizontal = abs(goal.x - offset.x) > 0.5
        let distance = horizontal ? goal.x - offset.x : goal.y - offset.y
        guard abs(distance) > 0.5 else { stopFling(); scrollSettled(); return }
        let step = guideTouchFlingStep(distance: distance, speed: flingSpeed, elapsed: link.timestamp - flingClock,
            unit: horizontal ? scale : row, horizontal: horizontal)
        flingClock = link.timestamp
        flingSpeed = step.speed
        let proposed = horizontal ? CGPoint(x: offset.x + step.delta, y: offset.y)
            : CGPoint(x: offset.x, y: offset.y + step.delta)
        if proposed != offset {
            if flingX != nil {
                flingX = proposed.x
                paintScroll()
                if diagnostics { diagnosticsProbe.sample() }
            } else { scroll.setContentOffset(proposed, animated: false) }
        }
        reportWindow()
    }

    private func stopFling() {
        flingLink?.invalidate(); flingLink = nil
        let offset = guideOffset
        if flingX != nil {
            flingX = nil
            let wasApplying = applying
            applying = true
            scroll.setContentOffset(clamped(offset), animated: false)
            applying = wasApplying
        }
        if let start = flingStart {
            GuideNativeDiagnostics.trace("Vela native guide glide touch rows=\((offset.y - start.offset.y) / row) minutes=\((offset.x - start.offset.x) / scale) duration=\(CACurrentMediaTime() - start.time)")
        }
        flingStart = nil
        flingGoal = nil; flingSpeed = 0
    }

    private func scrollSettled() {
        reportWindow(rest: true, settled: true)
        restName()
        timesWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.timesRested = true
            self?.renderRuler()
        }
        timesWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45, execute: work)
    }

    private func reportWindow(rest: Bool = false, settled: Bool = false) {
        guard enabled, ready, window != nil, timeline.bounds.width > 0, !channels.isEmpty else { return }
        let y = firstRow / 4 * 4
        let x = guideOffset.x / scale
        let width = timeline.bounds.width / scale
        var requestedMinute: CGFloat?, drive: String?
        var landingFirst: Int?, landingLast: Int?
        if let goal = flingGoal {
            let target = goal.x / scale
            if abs(target - x) > 0.5 {
                drive = target > x ? "right" : "left"
                requestedMinute = target > x ? min(minutes, ceil((x + width + 120) / 30) * 30)
                    : max(0, floor((x - 120) / 30) * 30)
            } else if abs(goal.y - scroll.contentOffset.y) > 0.5 {
                drive = goal.y > scroll.contentOffset.y ? "down" : "up"
                let top = clamped(goal).y
                // A downward phone gesture can fold the preview before it lands.
                let height = style.phone && drive == "down" ? bounds.height : scroll.bounds.height
                landingFirst = max(0, min(channels.count - 1, rowAt(top)))
                landingLast = min(channels.count, rowAt(top + height) + 1)
            }
        }
        if scroll.isDragging, drive == nil { drive = dragDirection }
        if let drive, requestedMinute == nil {
            if drive == "right" { requestedMinute = min(minutes, ceil((x + width + 120) / 30) * 30) }
            if drive == "left" { requestedMinute = max(0, floor((x - 120) / 30) * 30) }
        }
        // Keep an extra time buffer ready to paint on a fast phone fling.
        // The ruler and hit testing still use the real scroll viewport.
        let forwardRead: CGFloat = style.phone && drive == "right" ? 180 : 0
        let next = Window(first: y, last: min(channels.count, rowAt(scroll.contentOffset.y + scroll.bounds.height) + 1),
            from: floor(x / 30) * 30, to: min(minutes, ceil((x + width) / 30) * 30 + forwardRead), folded: folded,
            requestedMinute: requestedMinute, drive: drive,
            day: calendar.day(startsAt: startsAt, left: Double(x), now: Double(now))?.offset,
            moving: !settled && (scroll.isDragging || scroll.isDecelerating || flingGoal != nil),
            landingFirst: landingFirst, landingLast: landingLast)
        if rest { windowWork?.cancel(); windowWork = nil }
        guard next != oldWindow else { return }
        let time = CACurrentMediaTime()
        if rest || time - lastWindowTime >= 0.1 {
            windowWork?.cancel(); windowWork = nil
            oldWindow = next; lastWindowTime = time
            var event: [String: Any] = ["first": next.first, "last": next.last, "from": next.from, "to": next.to,
                "folded": next.folded, "moving": next.moving, "channel": channels[next.first]["id"] as? String ?? ""]
            if let requestedMinute { event["requestedMinute"] = requestedMinute }
            if let drive { event["drive"] = drive }
            if let day = next.day { event["day"] = day }
            if let first = next.landingFirst, let last = next.landingLast {
                event["landingFirst"] = first; event["landingLast"] = last
            }
            onWindow(event)
        } else if windowWork == nil {
            let work = DispatchWorkItem { [weak self] in self?.windowWork = nil; self?.reportWindow(rest: true) }
            windowWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0, 0.1 - (time - lastWindowTime)), execute: work)
        }
    }

    private func render(allowNameMotion: Bool = true) {
        guard ready, timeline.bounds.width > 0 else { return }
        let visible = Int(ceil(scroll.bounds.height / row)) + 2
        while slots.count < visible {
            let slot = GuideTouchRow(activate: { [weak self] index, cell, origin in
                guard let self else { return }
                let minute = (origin + cell.x - 2) / self.scale + 0.001
                self.activate(GuideHit(row: index, minute: minute, id: cell.id))
            }, watch: { [weak self] index in
                self?.activate(GuideHit(row: index, minute: 0, id: "", watch: true))
            })
            timeline.insertSubview(slot.programmes, belowSubview: line)
            railHost.addSubview(slot.rail)
            slots.append(slot)
        }
        let first = firstRow, end = min(channels.count, rowAt(scroll.contentOffset.y + scroll.bounds.height) + 2)
        // Rotation can change the modulo used to assign slots even when the
        // same channel remains visible. Retire its old slot before redrawing.
        for (i, slot) in slots.enumerated() where !(first..<end).contains(slot.index) || i != slot.index % visible {
            slot.hide()
        }
        let offset = guideOffset
        renderedY = offset.y
        renderedRows = first..<end
        renderedSlotCount = visible
        for index in first..<end {
            let slot = slots[index % visible], channel = channels[index]
            guard let id = channel["id"] as? String else { continue }
            let y = rowTop(index) - offset.y, height = rowHeight(index)
            let hit = selected?.row == index ? selected : nil
            if style.nowList {
                slot.showNow(index: index, channel: channel, facts: details[id], style: style, version: slotVersion, revision: revision,
                    frame: CGRect(x: 0, y: y, width: timeline.bounds.width, height: height), rtl: rtl,
                    highlighted: keyboardFocus && hit != nil || hovered?.row == index)
            } else {
                slot.showGrid(index: index, channel: channel, facts: details[id], drawing: drawings[id], style: style, version: slotVersion, revision: revision,
                    railFrame: CGRect(x: 0, y: y, width: rail, height: height),
                    frame: CGRect(x: 0, y: y, width: timeline.bounds.width, height: height), clock: listingClock,
                    offset: offset.x, rtl: rtl,
                    selected: hit?.id ?? (selectedChannel == id ? selectedProgramme : ""),
                    channelSelected: hit != nil || selectedChannel == id,
                    hovered: hovered?.row == index ? hovered?.id : nil)
            }
        }
        top.isHidden = style.topInToolbar || !(style.phone && !style.fixedPreview ? folded : offset.y >= scroll.bounds.height)
        let needsClearance = !top.isHidden && !style.phone
        if needsClearance != (timeline.layer.mask != nil) {
            timeline.layer.mask = needsClearance ? topClearance : nil
        }
        if !style.nowList { renderRuler() }
        if allowNameMotion { restName() }
    }

    private func restName() {
        guard canMoveName, enabled, window != nil, !style.nowList, !scroll.isTracking, !scroll.isDragging,
              !scroll.isDecelerating, flingGoal == nil, nameKeys.isEmpty, renderedSlotCount > 0,
              let index = hovered?.row ?? selected?.row ?? indices[selectedChannel], renderedRows.contains(index) else {
            nameMotion.stop()
            return
        }
        let slot = slots[index % renderedSlotCount]
        guard slot.rail.frame.minY >= 0, slot.rail.frame.maxY <= railHost.bounds.height else { nameMotion.stop(); return }
        nameMotion.rest(slot.nameLabel)
    }

    private func renderRuler() {
        let width = ruler.bounds.width
        guard width > 0, !style.nowList else { return }
        let left = guideOffset.x
        let day = calendar.day(startsAt: startsAt, left: Double(left / scale), now: Double(now))
        updateDayLabel((style.small ? day?.shortLabel : day?.label) ?? calendar.fallback)
        let slot = scale * 30
        let start = Int(floor(left / slot)) * 30
        let count = Int(ceil(width / slot)) + 2
        while ticks.count < count {
            let tick = GuideTouchTick()
            let grid = UIView()
            ruler.insertSubview(tick, belowSubview: clock)
            timeline.insertSubview(grid, belowSubview: timeline.subviews.first ?? line)
            ticks.append(tick); gridLines.append(grid)
        }
        let nowX = now * scale - left
        let clockWidth = min(width, clockSize.width)
        let margin = min(4, (width - clockWidth) / 2)
        let pin = max(margin, min(width - clockWidth - margin, nowX - clockWidth / 2))
        clock.frame = CGRect(x: guideX(pin, clockWidth, width, rtl), y: rulerHeight - clockSize.height - 7,
                             width: clockWidth, height: clockSize.height)
        clock.isHidden = now < 0 || nowX < 0 || nowX > width
        // A phone keeps the last time inside the edge, where the one before it may already stand.
        var taken = -CGFloat.infinity
        for index in ticks.indices {
            let tick = ticks[index], grid = gridLines[index], minute = start + index * 30
            let logicalX = CGFloat(minute) * scale - left
            let labelLeft = logicalX + 10
            let entry = labels[minute]
            let hour = entry?.1 ?? (minute % 60 == 0)
            let hide = index >= count || CGFloat(minute) >= minutes
            tick.isHidden = hide; grid.isHidden = hide
            guard !hide else { continue }
            tick.frame = CGRect(x: guideX(logicalX, slot, width, rtl), y: 0, width: slot, height: rulerHeight)
            let full = entry?.0 ?? ""
            tick.update(full, hour: hour, style: style, version: styleVersion, rtl: rtl)
            var labelWidth = ceil(tick.label.intrinsicContentSize.width)
            func leading(_ w: CGFloat) -> CGFloat { style.small ? min(labelLeft, width - w) : labelLeft }
            func fits(_ x: CGFloat, _ w: CGFloat) -> Bool {
                w <= 82 && x >= max(0, taken + 6) && x + w <= width && logicalX < width &&
                    (clock.isHidden || x >= pin + clockWidth + 4 || x + w + 4 <= pin)
            }
            if !fits(leading(labelWidth), labelWidth), let range = full.range(of: #"\p{Nd}.*\p{Nd}"#, options: .regularExpression) {
                tick.update(String(full[range]), hour: hour, style: style, version: styleVersion, rtl: rtl)
                labelWidth = ceil(tick.label.intrinsicContentSize.width)
            }
            let labelX = leading(labelWidth)
            tick.label.isHidden = !fits(labelX, labelWidth)
            if !tick.label.isHidden {
                if labelWidth > 0 { taken = labelX + labelWidth }
                let absolute = guideX(labelX, labelWidth, width, rtl)
                tick.label.frame = CGRect(x: absolute - tick.frame.minX, y: 0, width: labelWidth, height: rulerHeight)
            }
            grid.backgroundColor = style.colour(hour ? "hour" : "half")
            grid.frame = CGRect(x: guideX(logicalX, 1, width, rtl), y: 0, width: 1, height: timeline.bounds.height)
        }
        times.isHidden = true
        if !clock.isHidden, timesRested, times.text?.isEmpty == false {
            for logicalX in [pin + clockWidth + 4, pin - timesWidth - 4] where logicalX >= 0 && logicalX + timesWidth <= width {
                let frame = CGRect(x: guideX(logicalX, timesWidth, width, rtl), y: 0, width: timesWidth, height: rulerHeight)
                let hitsTick = ticks.contains { tick in
                    !tick.isHidden && !tick.label.isHidden && tick.label.text?.isEmpty == false &&
                    frame.intersects(tick.convert(tick.label.frame, to: ruler))
                }
                if !hitsTick { times.frame = frame; times.isHidden = false; break }
            }
        }
        line.frame = CGRect(x: guideX(nowX, 1, width, rtl), y: 0, width: 1, height: timeline.bounds.height)
        line.isHidden = now < 0 || nowX < 0 || nowX > width
        rulerEdge.frame = CGRect(x: 0, y: rulerHeight - 1, width: width, height: 1)
    }

    private func hit(at point: CGPoint) -> GuideHit? {
        guard enabled, ready, scroll.frame.contains(point) else { return nil }
        let y = point.y - scroll.frame.minY + scroll.contentOffset.y
        guard y >= 0, y < rowTop(channels.count) else { return nil }
        let index = rowAt(y)
        guard channels.indices.contains(index) else { return nil }
        if style.nowList || railHost.frame.contains(point) {
            return GuideHit(row: index, minute: 0, id: "", watch: true)
        }
        let top = min(5, floor((row - 40) / 2))
        let localY = y - rowTop(index)
        guard localY >= top, localY < row - top - 1 else { return nil }
        let x = rtl ? timeline.frame.maxX - point.x : point.x - timeline.frame.minX
        let id = channels[index]["id"] as? String ?? ""
        let hit = programme(at: index, minute: (x + guideOffset.x) / scale)
        if hit.id.isEmpty {
            return details[id]?["empty"] as? Bool == true ? GuideHit(row: index, minute: 0, id: "", watch: true) : nil
        }
        return hit
    }

    private func programme(at index: Int, minute: CGFloat) -> GuideHit {
        let id = channels[index]["id"] as? String ?? ""
        let drawing = drawings[id]
        // A start minute lies on the edge shared with the programme before; rounding must not pick that one.
        let x = minute * scale - guideNumber(drawing?["originX"], 0) + 0.01
        for cell in drawing?["cells"] as? [[String: Any]] ?? [] {
            let left = guideNumber(cell["x"], 0), width = guideNumber(cell["width"], 0)
            if x >= left - 2, x < left + width + 2 {
                return GuideHit(row: index, minute: minute, id: cell["id"] as? String ?? "")
            }
        }
        return GuideHit(row: index, minute: minute, id: "")
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === groupPan else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
        guard enabled, style.groupSwipe,
              let gesture = gestureRecognizer as? UIPanGestureRecognizer else { return false }
        let movement = gesture.translation(in: self), point = gesture.location(in: self)
        let start = CGPoint(x: point.x - movement.x, y: point.y - movement.y)
        let fromEdge = rtl ? bounds.width - start.x : start.x
        return fromEdge >= 20 && railHost.frame.contains(start) &&
            (rtl ? -movement.x : movement.x) >= 10 &&
            abs(movement.x) > abs(movement.y) * 1.5
    }

    @objc private func openGroups(_ gesture: UIPanGestureRecognizer) {
        guard gesture.state == .ended else { return }
        let sign: CGFloat = rtl ? -1 : 1
        let distance = gesture.translation(in: self).x * sign
        let velocity = gesture.velocity(in: self).x * sign
        let width = min(420, self.bounds.width - 56)
        if velocity > -450 && (distance >= width * 0.35 || (distance >= 12 && velocity >= 450)) {
            onProgramme(["channel": "", "minute": 0, "press": false, "action": "groups"])
        }
    }

    @objc private func earlierListings() -> Bool { shiftAccessibility("earlier") }
    @objc private func laterListings() -> Bool { shiftAccessibility("later") }

    private func shiftAccessibility(_ direction: String) -> Bool {
        guard enabled, !style.nowList else { return false }
        onProgramme(["channel": "", "minute": 0, "press": false, "action": direction])
        return true
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard gesture.state == .ended else { return }
        let point = gesture.location(in: self)
        if !style.nowList, ruler.frame.contains(point) {
            onProgramme(["channel": "", "minute": 0, "press": false, "action": "now"])
            return
        }
        guard let hit = hit(at: point) else { return }
        awaited = nil
        becomeFirstResponder()
        activate(hit)
    }

    @objc private func pointerMoved(_ gesture: UIHoverGestureRecognizer) {
        let next = gesture.state == .ended || gesture.state == .cancelled ? nil : hit(at: gesture.location(in: self))
        guard next?.row != hovered?.row || next?.id != hovered?.id || next?.watch != hovered?.watch else { return }
        hovered = next
        render()
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        let point = scroll.convert(location, to: self)
        guard let hit = hit(at: point),
              let id = channels[hit.row]["id"] as? String else { return nil }
        let identifier = NSUUID()
        menuIdentifier = identifier
        menuSource = slots.first { $0.index == hit.row }?.menuSource(
            programme: hit.id, inRail: railHost.frame.contains(point), now: style.nowList)
        let watch = style.label("watch"), details = style.label("details")
        return UIContextMenuConfiguration(identifier: identifier, previewProvider: nil) { [weak self] _ in
            let tune = UIAction(title: watch, image: UIImage(systemName: "play")) { [weak self] _ in
                self?.onProgramme(["channel": id, "minute": hit.minute, "press": true, "action": "watch"])
            }
            guard !hit.watch else { return UIMenu(children: [tune]) }
            let info = UIAction(title: details, image: UIImage(systemName: "info.circle")) { [weak self] _ in
                guard let self, let index = self.indices[id] else { return }
                let selection = GuideHit(row: index, minute: hit.minute, id: hit.id)
                self.selected = selection; self.render()
                self.send(selection, press: false, action: "details")
            }
            return UIMenu(children: [info, tune])
        }
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        menuPreview(for: configuration)
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                dismissalPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        menuPreview(for: configuration)
    }

    private func menuPreview(for configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
        guard let identifier = configuration.identifier as? NSUUID, identifier == menuIdentifier,
              let source = menuSource, source.window != nil, let parent = source.superview else { return nil }
        let visible = source.bounds.intersection(source.convert(parent.bounds, from: parent))
        guard !visible.isEmpty else { return nil }
        let parameters = UIPreviewParameters()
        parameters.backgroundColor = .clear
        parameters.visiblePath = UIBezierPath(roundedRect: visible, cornerRadius: source.layer.cornerRadius)
        return UITargetedPreview(view: source, parameters: parameters)
    }

    private func activate(_ hit: GuideHit) {
        if !hit.watch || style.nowList { selected = hit; render() }
        focusWork?.cancel(); focusWork = nil
        send(hit, press: true, action: hit.watch ? (style.fixedPreview ? "channelTap" : "watch") : nil)
    }

    private func send(_ hit: GuideHit, press: Bool, action: String? = nil) {
        guard enabled, channels.indices.contains(hit.row) else { return }
        var payload: [String: Any] = ["channel": channels[hit.row]["id"] as? String ?? "",
            "minute": hit.minute, "id": hit.id, "press": press]
        if action == nil || action == "details" {
            unanswered = (channels[hit.row]["id"] as? String ?? "", CACurrentMediaTime())
        }
        if let action { payload["action"] = action }
        onProgramme(payload)
    }

    @objc private func goToTop() {
        stopFling()
        awaited = nil
        if style.nowList {
            selected = nil
            scroll.setContentOffset(.zero, animated: !style.reduceMotion && !UIAccessibility.isReduceMotionEnabled)
        } else {
            // Move immediately, then let TS load today's listings if the timeline does not contain them.
            scroll.setContentOffset(clamped(CGPoint(x: max(0, now * scale - timeline.bounds.width / 3), y: 0)), animated: false)
            onProgramme(["channel": "", "minute": max(0, now), "press": true, "action": "top"])
        }
    }

    override var canBecomeFocused: Bool { enabled }
    override var canBecomeFirstResponder: Bool { enabled }
    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        if context.nextFocusedView === self {
            keyboardFocus = true
            becomeFirstResponder()
            if !channels.isEmpty { selected = navigationHit() }
            emitFocus(rest: true)
        } else if context.previouslyFocusedView === self {
            keyboardFocus = false
            nameKeys.removeAll()
            stopRepeating()
            resignFirstResponder()
            emitFocus(rest: true)
            onExit(["toolbar": false])
        }
        render()
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        guard enabled, !channels.isEmpty, let press = presses.first, let key = press.key else {
            super.pressesBegan(presses, with: event); return
        }
        let current = navigationHit()
        switch key.keyCode {
        case .keyboardReturnOrEnter, .keypadEnter, .keyboardSpacebar:
            if current.watch || style.nowList { activate(GuideHit(row: current.row, minute: current.minute, id: "", watch: true)) }
            else if !current.id.isEmpty { activate(current) }
            else if let id = channels[current.row]["id"] as? String, details[id]?["empty"] as? Bool == true {
                activate(GuideHit(row: current.row, minute: current.minute, id: "", watch: true))
            } else { return }
        case .keyboardUpArrow, .keyboardDownArrow, .keyboardLeftArrow, .keyboardRightArrow:
            nameKeys.insert(key.keyCode)
            guard repeatingKey != key.keyCode else { return }
            nameMotion.stop()
            stopRepeating()
            guard move(key.keyCode) else { super.pressesBegan(presses, with: event); return }
            repeatingKey = key.keyCode
            nameMotion.stop()
            let timer = DispatchSource.makeTimerSource(queue: .main)
            timer.schedule(deadline: .now() + 0.33, repeating: .milliseconds(74), leeway: .milliseconds(4))
            timer.setEventHandler { [weak self] in
                guard let self, let code = self.repeatingKey, self.enabled else { return }
                if self.move(code) {
                    if self.diagnostics { self.diagnosticsProbe.key(ProcessInfo.processInfo.systemUptime) }
                } else { self.stopRepeating(); self.emitFocus(rest: true) }
            }
            repeatTimer = timer
            timer.resume()
        default:
            super.pressesBegan(presses, with: event); return
        }
        if diagnostics { diagnosticsProbe.key(press.timestamp) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        for press in presses { if let code = press.key?.keyCode { nameKeys.remove(code) } }
        defer { restName() }
        if let key = repeatingKey, presses.contains(where: { $0.key?.keyCode == key }) {
            stopRepeating()
            emitFocus(rest: true)
            return
        }
        super.pressesEnded(presses, with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        for press in presses { if let code = press.key?.keyCode { nameKeys.remove(code) } }
        defer { restName() }
        stopRepeating()
        emitFocus(rest: true)
        super.pressesCancelled(presses, with: event)
    }

    private func stopRepeating() {
        repeatTimer?.cancel(); repeatTimer = nil
        repeatingKey = nil
        restName()
    }

    private func move(_ key: UIKeyboardHIDUsage) -> Bool {
        guard !channels.isEmpty else { return false }
        awaited = nil
        let current = navigationHit()
        let vertical = key == .keyboardUpArrow || key == .keyboardDownArrow
        let direction = vertical ? (key == .keyboardUpArrow ? -1 : 1) : ((key == .keyboardLeftArrow) != rtl ? -1 : 1)
        let index = current.row + (vertical ? direction : 0)
        guard channels.indices.contains(index), vertical || !style.nowList else { return false }
        let minute = vertical ? current.minute : adjacentMinute(current, direction: direction)
        guard minute >= 0, minute < minutes || vertical else { return false }
        selected = programme(at: index, minute: max(0, min(minutes - 0.001, minute)))
        keyboardFocus = true
        revealSelection()
        emitFocus(rest: false)
        return true
    }

    private func navigationHit() -> GuideHit {
        let left = guideOffset.x / scale
        let duration = timeline.bounds.width / scale
        let bottom = scroll.contentOffset.y + scroll.bounds.height
        if let selected, selected.row >= firstRow, rowTop(selected.row) < bottom,
           style.nowList || selected.minute >= left && selected.minute < left + duration {
            return selected
        }
        return programme(at: firstRow, minute: style.nowList ? 0 : left + duration / 3)
    }

    private func adjacentMinute(_ hit: GuideHit, direction: Int) -> CGFloat {
        let id = channels[hit.row]["id"] as? String ?? ""
        guard !hit.id.isEmpty, let drawing = drawings[id],
              let cells = drawing["cells"] as? [[String: Any]],
              let cell = cells.first(where: { $0["id"] as? String == hit.id }) else { return hit.minute + CGFloat(direction * 60) }
        let start = guideNumber(drawing["originX"], 0) + guideNumber(cell["x"], 0) - 2
        return direction < 0 ? start / scale - 0.01 : (start + guideNumber(cell["width"], 0) + 4) / scale + 0.01
    }

    private func revealSelection() {
        guard let selected else { return }
        stopFling()
        var offset = scroll.contentOffset
        let y = rowTop(selected.row), height = rowHeight(selected.row), x = selected.minute * scale
        if y < offset.y { offset.y = y }
        else if y + height > offset.y + scroll.bounds.height { offset.y = y + height - scroll.bounds.height }
        if !style.nowList {
            if x < offset.x { offset.x = x - 8 }
            else if x > offset.x + timeline.bounds.width - 8 { offset.x = x - timeline.bounds.width + 8 }
        }
        scroll.setContentOffset(clamped(offset), animated: false)
        render()
    }

    private func emitFocus(rest: Bool) {
        if rest { focusWork?.cancel(); focusWork = nil }
        guard !style.nowList, let selected else { return }
        let now = CACurrentMediaTime()
        if rest || now - lastFocusTime >= 0.1 {
            lastFocusTime = now
            send(selected, press: false)
        }
        if !rest {
            focusWork?.cancel()
            let work = DispatchWorkItem { [weak self] in self?.emitFocus(rest: true) }
            focusWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: work)
        }
    }

    override var accessibilityElements: [Any]? {
        get {
            guard enabled, ready else { return [] }
            let visible = Int(ceil(scroll.bounds.height / row)) + 2
            let end = min(channels.count, rowAt(scroll.contentOffset.y + max(0, scroll.bounds.height - 1)) + 1)
            guard slots.count >= visible, firstRow < end else { return [] }
            var elements: [Any] = []
            for index in firstRow..<end {
                let slot = slots[index % visible]
                if slot.index == index { slot.appendAccessibility(to: &elements, now: style.nowList) }
            }
            if !top.isHidden { elements.append(top) }
            return elements
        }
        set { super.accessibilityElements = newValue }
    }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        awaited = nil
        stopFling()
        var next = scroll.contentOffset
        switch direction {
        case .up: next.y -= scroll.bounds.height
        case .down: next.y += scroll.bounds.height
        case .left: next.x += rtl ? -timeline.bounds.width : timeline.bounds.width
        case .right: next.x += rtl ? timeline.bounds.width : -timeline.bounds.width
        default: return false
        }
        next = clamped(next)
        guard next != scroll.contentOffset else { return false }
        scroll.setContentOffset(next, animated: false)
        reportWindow(rest: true)
        UIAccessibility.post(notification: .pageScrolled, argument: nil)
        return true
    }
}
#endif
