import ExpoModulesCore
import UIKit
import React

#if os(tvOS)

private final class GuideGeometry {
    var rows: [Int: GuideItems] = [:]
    var rowCount = 0
    var row: CGFloat = 96
    var scale: CGFloat = 6
    private var gaps = GuideItems([], minutes: 1440)
    var minutes: CGFloat = 1440 {
        didSet { if minutes != oldValue { gaps = GuideItems([], minutes: minutes) } }
    }
    var contentSize: CGSize { CGSize(width: minutes * scale, height: CGFloat(rowCount) * row) }
    func entries(in row: Int) -> GuideItems { rows[row] ?? gaps }
    func metadata(at path: IndexPath) -> GuideItem {
        let minute = CGFloat(path.item), entries = entries(in: path.section)
        if let i = entries.overlapping(minute, minute + 0.001).first { return entries[i] }
        return GuideItem(id: "", minute: minute, span: 1)
    }
    func horizontalNeighbour(of path: IndexPath, step: Int) -> GuideItem? {
        let items = entries(in: path.section)
        let minute = CGFloat(path.item)
        guard let at = items.overlapping(minute, minute + 0.001).first else { return nil }
        let next = at + step
        return items.indices.contains(next) ? items[next] : nil
    }
}

/// A clipped drawing surface with an app-owned offset. It has no scroll or
/// focus behaviour of its own, so tvOS cannot change the time on a Down hold.
private final class GuideCanvas: UIView {
    var offset: CGPoint {
        get { bounds.origin }
        set { bounds.origin = newValue }
    }
}

private final class GuidePaintSlot {
    let view = VelaGuideRowView(appContext: nil)
    let watch = UILabel()
    let placeholder = CALayer()
    var channel = "", version = -1
    var drawing: NSDictionary?
    var clockTime: Double?
    init() {
        view.accessibilityElementsHidden = true
        placeholder.cornerRadius = 8
        placeholder.borderWidth = 1
        placeholder.zPosition = 0.25
        watch.isAccessibilityElement = false
        watch.isUserInteractionEnabled = false
        watch.lineBreakMode = .byTruncatingTail
        // Keep the transparent label above the raised drawing for the focused row.
        watch.layer.zPosition = 3
    }
}

/// The rail is recycled separately from programme focus, and follows native scrolling per frame.
private final class GuideRail: UIView {
    let image = UIImageView(), title = UILabel(), number = UILabel()
    private let star = GuideLogoStarLayer(), initials = CATextLayer()
    private var artwork: GuideLogoStar?
    private var status: GuideChannelFailure?
    private let failure = GuideFailureBadge()
    private let subtitle = UILabel()
    private let separator = CALayer(), logoTile = UIView()
    private lazy var logo = GuideLogoRequest(image)
    private var colourVersion = -1
    private var lastPaintedFocus = false
    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = guideInitialBackground
        image.backgroundColor = guideInitialBackground
        image.contentMode = .scaleAspectFit; image.clipsToBounds = true
        title.font = .systemFont(ofSize: 18, weight: .semibold); title.textColor = .white
        title.numberOfLines = 2; title.lineBreakMode = .byTruncatingTail
        subtitle.font = .systemFont(ofSize: 15.6); subtitle.lineBreakMode = .byTruncatingTail
        subtitle.adjustsFontSizeToFitWidth = true; subtitle.minimumScaleFactor = 0.75
        subtitle.isHidden = true
        number.font = .monospacedDigitSystemFont(ofSize: 14, weight: .regular); number.textColor = .lightGray
        logoTile.layer.cornerRadius = 10; logoTile.clipsToBounds = true
        initials.fontSize = 17
        initials.alignmentMode = .center
        initials.contentsScale = traitCollection.displayScale
        logoTile.layer.addSublayer(initials)
        logoTile.addSubview(image)
        star.zPosition = 1
        logoTile.layer.addSublayer(star)
        logoTile.addSubview(failure)
        [logoTile, title, number, subtitle].forEach(addSubview)
        layer.addSublayer(separator)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func cancel() { logo.cancel() }
    func colours(_ palette: [String: UIColor], version: Int, focused: Bool) {
        guard version != colourVersion || focused != lastPaintedFocus else { return }
        colourVersion = version; lastPaintedFocus = focused
        backgroundColor = palette[focused ? "railOn" : "rail"]; image.backgroundColor = .clear
        logoTile.backgroundColor = palette["logo"]; separator.backgroundColor = palette["separator"]?.cgColor
        title.textColor = palette["ink"]; number.textColor = palette["secondary"]
        subtitle.textColor = focused ? status?.railOnInk : status?.railInk
        initials.foregroundColor = palette["secondary"]?.cgColor
    }
    func show(_ channel: [String: Any], artwork: GuideLogoStar?, status: GuideChannelFailure?) {
        self.artwork = artwork
        if self.status != status {
            self.status = status
            subtitle.text = status?.label
            subtitle.textColor = lastPaintedFocus ? status?.railOnInk : status?.railInk
            subtitle.isHidden = status == nil
            setNeedsLayout()
        }
        failure.show(status, in: logoTile.bounds)
        star.show(artwork, in: logoTile.bounds)
        let nextTitle = channel["name"] as? String, nextNumber = channel["number"] as? String
        let missingLogo = (channel["logo"] as? String ?? "").isEmpty
        if missingLogo && (title.text != nextTitle || initials.isHidden || initials.string == nil) {
            initials.string = String((nextTitle ?? "").prefix(2)).uppercased()
        }
        if initials.isHidden == missingLogo { initials.isHidden = !missingLogo }
        if title.text != nextTitle { title.text = nextTitle }
        if number.text != nextNumber { number.text = nextNumber }
        logo.show(channel, size: CGSize(width: 52, height: 36), scale: window?.screen.scale ?? traitCollection.displayScale)
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        number.frame = CGRect(x: 10, y: 0, width: 46, height: bounds.height)
        logoTile.frame = CGRect(x: 62, y: (bounds.height - 48) / 2, width: 64, height: 48)
        image.frame = logoTile.bounds.insetBy(dx: 6, dy: 6)
        failure.show(status, in: logoTile.bounds)
        star.show(artwork, in: logoTile.bounds)
        initials.frame = CGRect(x: 0, y: 13, width: logoTile.bounds.width, height: 22)
        separator.frame = CGRect(x: 0, y: bounds.height - 1, width: bounds.width, height: 1)
        let right = bounds.width - 8
        let subtitleHeight = subtitle.isHidden ? 0 : ceil(subtitle.font.lineHeight)
        let gap: CGFloat = subtitle.isHidden ? 0 : 3
        let nameHeight = max(0, min(bounds.height - subtitleHeight - gap, ceil(title.font.lineHeight * 2)))
        let x: CGFloat = 132, width = max(0, right - x)
        title.frame = CGRect(x: x, y: (bounds.height - nameHeight - subtitleHeight - gap) / 2, width: width, height: nameHeight)
        subtitle.frame = CGRect(x: x, y: title.frame.maxY + gap, width: width, height: subtitleHeight)
    }
}

// Keep the Expo view name for installed JavaScript bundles. The TV grid is
// a single focus host with recycled, passive row painters.
final class VelaGuideCollectionView: ExpoView {
    let onWindow = EventDispatcher(), onProgramme = EventDispatcher(), onExit = EventDispatcher()
    let onDataApplied = EventDispatcher()
    private let layout = GuideGeometry()
    private let canvas = GuideCanvas()
    private let gapRing = CALayer()
    private var channels: [[String: Any]] = []
    private lazy var bridge = GuideBridge(lineup: { [weak self] in self?.setChannels($0) },
        data: { [weak self] in self?.setData($0) }, acknowledge: { [weak self] delivery, needsFull in
            self?.onDataApplied(["delivery": delivery, "needsFull": needsFull])
        }, canReplace: { [weak self] in
            guard let self else { return false }
            return self.held == nil && self.destination == nil && self.drive == nil
        })
    private var emptyLabel = "", watchLabel = ""
    private var colours: [String: UIColor] = [:]
    private var colourVersion = 0
    private var previousCells: [String: NSArray] = [:]
    private var channelIndices: [String: Int] = [:]
    private var cacheOrder: [String] = []
    private var drawings: [String: [String: Any]] = [:]
    private var coverage: [String: GuideLoadedSpans] = [:]
    private var drawingOrder: [String] = []
    private var rails: [GuideRail] = [], ticks: [UILabel] = []
    private var paints: [GuidePaintSlot] = []
    private var paintVersion = 0
    private var emptyRows: [String: String] = [:]
    private var star: GuideLogoStar?
    private var favouriteLabel = ""
    private var channelFailures: [String: GuideChannelFailure] = [:]
    private var accent: CGColor = UIColor.white.cgColor
    private var placeholderColor = guideInitialSurface.cgColor
    private var placeholderBorder = UIColor.lightGray.withAlphaComponent(0.22).cgColor
    private let ruler = UIView(), railHost = GuideCanvas()
    private let openingCover = UIView()
    private var openingFallback: DispatchWorkItem?
    private var openingPainted = false
    private let dayLabel = UILabel(), nowPill = UILabel()
    private var timeLabels: [Int: (String, Bool)] = [:]
    private var rail: CGFloat = 320, rulerHeight: CGFloat = 44
    private var startsAt: Double = 0, now: CGFloat = -1
    private var listingClock: GuideListingClock?
    private let nameMotion = GuideNameMotion()
    private var canMoveName = false
    private var nameSlotCount = 0
    private var calendar = GuideViewportCalendar()
    private let nowLine = UIView()
    private struct Window: Equatable {
        let first: Int, last: Int, from: CGFloat, to: CGFloat
        let requestedMinute: CGFloat?
        let drive: Drive?
        let day: Int?
    }
    private enum Drive: String { case left, right }
    private var lastWindow: Window?, serial = -1
    private var requestedMinute: CGFloat?
    private var loadedTime: [Range<CGFloat>]?
    private var lastWindowTime: CFTimeInterval = 0
    private var windowWork: DispatchWorkItem?
    private var drive: Drive?
    private var driveUntil: CFTimeInterval = 0
    private var driveWork: DispatchWorkItem?
    private struct LineupAnchor {
        let channel: String?
        let inset: CGFloat
        let offset: CGPoint
        let followsSelection: Bool
    }
    private var lineupAnchor: LineupAnchor?
    private var focusedWindowWork: DispatchWorkItem?
    private var lastFocusTime: CFTimeInterval = 0
    private var pendingProgramme: IndexPath?
    private lazy var nativeDiagnostics = GuideNativeDiagnostics(surface: "guide")
    private var target: IndexPath?
    private var displacedCursor: GuideLineupCursor?
    private var groupLeft: DispatchWorkItem?
    private var canOpenGroups: Bool {
        guard now >= 0, let target else { return false }
        return focusMinute <= now || layout.metadata(at: target).minute <= now
    }
    private var focusMinute: CGFloat = -1
    var diagnostics = false { didSet { traceMount() } }
    private var tracedMount = false
    private var traceLineupLayout = false
    private var enabled = true
    private var hasPosition = false
    private var pendingFocus: Int?
    private var accessibilityRevision = 0
    private var accessibilitySnapshot: (revision: Int, elements: [ProgrammeElement])?

    private var selecting = false
    private var lastActivation: CFTimeInterval = -.infinity
    private var repeatRow: CGFloat?
    private var held: GuideTVDirection?
    private var remoteHold: GuideTVDirection?
    private var repeatAt: CFTimeInterval = 0
    private var lastInput: (direction: GuideTVDirection, time: CFTimeInterval)?
    private var pressDirections = Set<GuideTVDirection>()
    private var destination: CGPoint?
    private var glide: CADisplayLink?
    private var lastFrame: CFTimeInterval = 0
    private var verticalWait = GuideRunwayWait()
    private var panDirection: GuideTVDirection?
    private var panRemainder: CGFloat = 0
    private var motionStart: CGPoint?
    private var motionStartTime: CFTimeInterval = 0
    private var pendingCommand: [String: Any]?
    private var placeId: String?
    private var frameLink: CADisplayLink?
    private var frameDeadline: CFTimeInterval = 0
    private let verboseFrameDiagnostics = ProcessInfo.processInfo.arguments.contains("--vela-guide-frame-state")

    private func probeFrames() {
        guard diagnostics, verboseFrameDiagnostics, window != nil else { return }
        frameDeadline = CACurrentMediaTime() + 0.8
        guard frameLink == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(probeFrame(_:)))
        link.add(to: .main, forMode: .common); frameLink = link
    }
    @objc private func probeFrame(_ link: CADisplayLink) {
        guard diagnostics, window != nil, CACurrentMediaTime() < frameDeadline else {
            link.invalidate(); frameLink = nil; return
        }
        let rows = paints.filter { !$0.view.isHidden }.map { $0.view.frameState }
        let state: [String: Any] = ["t": link.timestamp, "x": canvas.offset.x, "y": canvas.offset.y,
            "rows": rows, "focused": isFocused]
        if let data = try? JSONSerialization.data(withJSONObject: state), let json = String(data: data, encoding: .utf8) {
            print("[vela-guide-frame] \(json)")
        }
    }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = guideInitialBackground
        canvas.backgroundColor = guideInitialBackground
        canvas.clipsToBounds = true
        canvas.accessibilityElementsHidden = true
        railHost.backgroundColor = guideInitialBackground
        railHost.accessibilityElementsHidden = true
        ruler.accessibilityElementsHidden = true
        dayLabel.accessibilityElementsHidden = true
        NotificationCenter.default.addObserver(self, selector: #selector(remoteDirection(_:)),
            name: Notification.Name("RCTTVNavigationEventNotification"), object: nil)

        let pan = UIPanGestureRecognizer(target: self, action: #selector(remotePan(_:)))
        pan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirect.rawValue)]
        pan.allowedPressTypes = []
        pan.cancelsTouchesInView = false
        addGestureRecognizer(pan)
        let select = UITapGestureRecognizer(target: self, action: #selector(selectProgramme))
        select.allowedPressTypes = [NSNumber(value: UIPress.PressType.select.rawValue)]
        select.allowedTouchTypes = []
        let options = UILongPressGestureRecognizer(target: self, action: #selector(selectOptions(_:)))
        options.allowedPressTypes = select.allowedPressTypes
        options.allowedTouchTypes = []
        options.minimumPressDuration = 0.35
        select.require(toFail: options)
        addGestureRecognizer(options)
        addGestureRecognizer(select)

        addSubview(canvas); addSubview(railHost); addSubview(ruler)
        dayLabel.font = .systemFont(ofSize: 14, weight: .semibold); addSubview(dayLabel)
        nowPill.font = .monospacedDigitSystemFont(ofSize: 14, weight: .semibold); nowPill.textAlignment = .center
        nowPill.layer.cornerRadius = 12; nowPill.clipsToBounds = true; ruler.addSubview(nowPill)
        ruler.backgroundColor = guideInitialBackground; ruler.clipsToBounds = true
        railHost.clipsToBounds = true
        gapRing.borderWidth = 2
        gapRing.zPosition = 2
        gapRing.isHidden = true
        canvas.layer.addSublayer(gapRing)
        nowLine.backgroundColor = .systemRed; nowLine.isUserInteractionEnabled = false; canvas.addSubview(nowLine)
        openingCover.backgroundColor = guideInitialBackground
        openingCover.isUserInteractionEnabled = false
        addSubview(openingCover)
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { traceMount(); setNeedsLayout(); fulfillFocus() }
        else {
            keepPlace()
            frameLink?.invalidate(); frameLink = nil
            nativeDiagnostics.stop()
            openingFallback?.cancel(); openingFallback = nil
            windowWork?.cancel(); windowWork = nil
            stopGlide()
            resetDrive()
            focusedWindowWork?.cancel(); focusedWindowWork = nil; pendingProgramme = nil
        }
    }
    private func traceMount() {
        guard diagnostics, !tracedMount, window != nil else { return }
        tracedMount = true
        GuideNativeDiagnostics.trace("Vela native guide opening mounted")
    }
    private var panelOpen = false

    func setPanelOpen(_ value: Bool) {
        guard panelOpen != value else { return }
        panelOpen = value
        if value { nameMotion.stop() }
        updateChrome()
        if !value { fulfillFocus() }
    }

    override var canBecomeFocused: Bool { enabled && !panelOpen && hasPosition && target != nil }
    override var canBecomeFirstResponder: Bool { canBecomeFocused && isFocused }
    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(selectProgramme))]
    }

    private func fulfillFocus() {
        guard let ticket = pendingFocus, enabled, window != nil, canBecomeFocused else { return }
        pendingFocus = nil
        DispatchQueue.main.async { [weak self] in
            guard let self, self.canBecomeFocused, self.serial == ticket,
                  self.window != nil, !self.isFocused else { return }
            // The React root can have a preferred toolbar view. Override its
            // preference for this single entry request, never for grid movement.
            var ancestor = self.superview
            while let view = ancestor {
                if let root = view as? RCTSurfaceHostingProxyRootView {
                    root.reactPreferredFocusEnvironments = nil
                    root.reactPreferredFocusedView = self
                    root.setNeedsFocusUpdate()
                    root.updateFocusIfNeeded()
                    if root.reactPreferredFocusedView === self { root.reactPreferredFocusedView = nil }
                    break
                }
                ancestor = view.superview
            }
            if !self.isFocused, let system = UIFocusSystem.focusSystem(for: self) {
                system.requestFocusUpdate(to: self)
                system.updateFocusIfNeeded()
            }
        }
    }

    func setActive(_ active: Bool) {
        enabled = active
        accessibilityElementsHidden = !active
        updateChrome()
        if active {
            lastWindow = nil
            reportWindow()
            fulfillFocus()
        } else {
            resignFirstResponder()
            windowWork?.cancel(); windowWork = nil
            stopGlide()
            resetDrive()
            focusedWindowWork?.cancel(); focusedWindowWork = nil; pendingProgramme = nil
            nativeDiagnostics.stop()
        }
    }
    override func layoutSubviews() {
        let began = CACurrentMediaTime()
        super.layoutSubviews()
        canvas.frame = CGRect(x: rail, y: rulerHeight, width: max(0, bounds.width - rail), height: max(0, bounds.height - rulerHeight))
        ruler.frame = CGRect(x: rail, y: 0, width: max(0, bounds.width - rail), height: rulerHeight)
        dayLabel.frame = CGRect(x: 20, y: 0, width: max(0, rail - 30), height: rulerHeight)
        let railFrame = CGRect(x: 0, y: rulerHeight, width: rail, height: max(0, bounds.height - rulerHeight))
        if railHost.frame != railFrame { nameMotion.stop() }
        railHost.frame = railFrame
        if !openingCover.isHidden { openingCover.frame = bounds }
        if let command = pendingCommand, bounds.width > 0 { pendingCommand = nil; navigate(command) }
        updateChrome(); reportWindow(); fulfillFocus()
        if traceLineupLayout {
            traceLineupLayout = false
            GuideNativeDiagnostics.trace("Vela native guide opening layout channels=\(channels.count) ms=\((CACurrentMediaTime() - began) * 1000)")
        }
    }
    func setLineupJSON(_ json: String) { bridge.setLineup(json) }
    func setDataJSON(_ json: String) { bridge.setData(json) }

    private func setChannels(_ lineup: GuideLineup) {
        let began = CACurrentMediaTime()
        let oldCursor = target.flatMap { path -> GuideLineupCursor? in
            guard channels.indices.contains(path.section) else { return nil }
            return GuideLineupCursor(channel: channels[path.section]["id"] as? String, row: path.section)
        } ?? displacedCursor
        let nextRow = oldCursor?.restoredRow(in: lineup.indices, count: lineup.channels.count, previousCount: channels.count) {
            channels[$0]["id"] as? String
        }
        if nextRow == nil, isFocused { pendingFocus = serial }
        displacedCursor = nextRow == nil ? oldCursor : nil
        if hasPosition, !channels.isEmpty {
            let offset = canvas.offset
            let first = max(0, Int(offset.y / layout.row))
            let selected = oldCursor?.row
            let followsSelection = selected.map {
                CGFloat($0 + 1) * layout.row > offset.y && CGFloat($0) * layout.row < offset.y + canvas.bounds.height
            } ?? false
            let row = followsSelection ? selected ?? first : first
            let channel = channels.indices.contains(row) ? channels[row]["id"] as? String : nil
            lineupAnchor = LineupAnchor(channel: channel, inset: offset.y - CGFloat(row) * layout.row,
                offset: offset, followsSelection: followsSelection)
        }
        stopGlide()
        channels = lineup.channels; channelIndices = lineup.indices
        lastWindow = nil; pendingProgramme = nil; requestedMinute = nil
        resetDrive()
        previousCells.removeAll(); cacheOrder.removeAll()
        layout.rows.removeAll(); layout.rowCount = channels.count
        target = nextRow.map { path(section: $0, minute: focusMinute) }
        setNeedsLayout()
        if diagnostics {
            traceLineupLayout = true
            nativeDiagnostics.sample()
            GuideNativeDiagnostics.trace("Vela native guide opening lineup channels=\(channels.count) applyMs=\((CACurrentMediaTime() - began) * 1000)")
        }
    }

    func setData(_ data: [String: Any]) {
        let began = CACurrentMediaTime()
        guard !channels.isEmpty else { return }
        let nextScale = CGFloat((data["scale"] as? NSNumber)?.doubleValue ?? 6)
        let nextRow = CGFloat((data["row"] as? NSNumber)?.doubleValue ?? 96)
        let nextStart = (data["startsAt"] as? NSNumber)?.doubleValue ?? 0
        let paintGeometryChanged = nextScale != layout.scale || nextRow != layout.row || nextStart != startsAt
        let oldStart = startsAt, oldScale = layout.scale, oldMinutes = layout.minutes, oldRow = layout.row
        let replacingLineup = lineupAnchor != nil
        let oldOffset = lineupAnchor?.offset ?? canvas.offset
        rail = CGFloat((data["rail"] as? NSNumber)?.doubleValue ?? 320)
        layout.row = nextRow
        layout.scale = nextScale
        layout.minutes = CGFloat((data["minutes"] as? NSNumber)?.doubleValue ?? 1440)
        startsAt = nextStart
        now = CGFloat((data["now"] as? NSNumber)?.doubleValue ?? -1)
        listingClock = GuideListingClock(data)
        loadedTime = (data["loadedRanges"] as? [[String: NSNumber]])?.compactMap { range in
            guard let from = range["from"], let to = range["to"], from.doubleValue < to.doubleValue else { return nil }
            return CGFloat(from.doubleValue)..<CGFloat(to.doubleValue)
        }
        if let requestedMinute, timeLoaded(requestedMinute) { self.requestedMinute = nil }
        timeLabels = Dictionary((data["ticks"] as? [[String: Any]] ?? []).map { tick in
            (Int((tick["minute"] as? NSNumber)?.doubleValue ?? 0), (tick["label"] as? String ?? "", tick["hour"] as? Bool ?? false))
        }, uniquingKeysWith: { _, b in b })
        calendar = GuideViewportCalendar(data)
        canMoveName = data["nameMotion"] as? Bool == true
        if !canMoveName || layout.row != oldRow { nameMotion.stop() }
        nowPill.text = data["nowLabel"] as? String
        let palette = (data["chrome"] as? [String: Any] ?? [:]).mapValues { guideColour($0) }
        star = GuideLogoStar.artwork(data["logoStar"], accent: palette["accent"] ?? .clear)
        favouriteLabel = data["favouriteLabel"] as? String ?? ""
        channelFailures = GuideChannelFailure.decode(data["channelFailures"])
        if palette != colours {
            colours = palette; colourVersion += 1
            backgroundColor = colours["background"]
            canvas.backgroundColor = backgroundColor
            if !openingCover.isHidden { openingCover.backgroundColor = backgroundColor }
            railHost.backgroundColor = colours["rail"]
            ruler.backgroundColor = colours["rail"]; dayLabel.textColor = colours["secondary"]
            nowPill.backgroundColor = colours["liveNow"] ?? colours["now"]
            nowLine.backgroundColor = nowPill.backgroundColor
            nowPill.textColor = colours["liveNowInk"] ?? colours["ink"]
            accent = (colours["accent"] ?? .white).cgColor
            placeholderColor = (colours["surface"] ?? guideInitialSurface).cgColor
            placeholderBorder = (colours["secondary"] ?? .lightGray).withAlphaComponent(0.22).cgColor
        }
        probeFrames()
        if paintGeometryChanged {
            drawings.removeAll(keepingCapacity: true); coverage.removeAll(keepingCapacity: true)
            drawingOrder.removeAll(keepingCapacity: true); emptyRows.removeAll(keepingCapacity: true)
        }
        storeDrawings(data)
        var changed = IndexSet()
        if oldMinutes != layout.minutes || oldStart != startsAt && oldStart > 0 {
            previousCells.removeAll(); cacheOrder.removeAll()
            layout.rows.removeAll(keepingCapacity: true)
        }
        for row in data["rows"] as? [[String: Any]] ?? [] {
            let id = row["id"] as? String ?? ""
            guard let index = channelIndices[id] else { continue }
            let cells = (row["cells"] as? [[String: Any]] ?? []) as NSArray
            cacheOrder.removeAll { $0 == id }; cacheOrder.append(id)
            if previousCells[id]?.isEqual(cells) == true { continue }
            previousCells[id] = cells
            let items = (row["cells"] as? [[String: Any]] ?? []).map { cell in
                GuideItem(id: cell["id"] as? String ?? "", minute: CGFloat((cell["at"] as? NSNumber)?.doubleValue ?? 0), span: CGFloat((cell["span"] as? NSNumber)?.doubleValue ?? 30))
            }.sorted { $0.minute < $1.minute }
            layout.rows[index] = GuideItems(items, minutes: layout.minutes); changed.insert(index)
        }
        while cacheOrder.count > 256 {
            let id = cacheOrder.removeFirst(); previousCells.removeValue(forKey: id)
            if let index = channelIndices[id] { layout.rows.removeValue(forKey: index); changed.insert(index) }
        }
        if let target, oldStart > 0, startsAt > 0, oldStart != startsAt {
            focusMinute += CGFloat((oldStart - startsAt) / 60000)
            self.target = path(section: target.section, minute: focusMinute)
        }
        if let anchor = lineupAnchor {
            let index = anchor.followsSelection ? target?.section : anchor.channel.flatMap { channelIndices[$0] }
            var y = index.map { CGFloat($0) * layout.row + anchor.inset } ?? anchor.offset.y
            if let target {
                let top = CGFloat(target.section) * layout.row
                y = min(max(y, top + layout.row - canvas.bounds.height), top)
            }
            let delta = oldStart > 0 && startsAt > 0 ? CGFloat((oldStart - startsAt) / 60000) : 0
            let x = (oldOffset.x / oldScale + delta) * layout.scale
            let extent = layout.contentSize
            canvas.offset = CGPoint(
                x: min(max(0, x), max(0, extent.width - canvas.bounds.width)),
                y: min(max(0, y), max(0, extent.height - canvas.bounds.height)))
            lineupAnchor = nil
        } else if oldStart > 0, startsAt > 0, oldStart != startsAt || oldScale != layout.scale {
            let x = (oldOffset.x / oldScale + CGFloat((oldStart - startsAt) / 60000)) * layout.scale
            let limit = max(0, layout.contentSize.width - canvas.bounds.width)
            let rebased = min(max(0, x), limit)
            if let destination {
                let shift = rebased - oldOffset.x
                self.destination = clamped(CGPoint(x: destination.x + shift, y: destination.y))
            }
            canvas.offset = CGPoint(x: rebased, y: oldOffset.y)
        }
        setNeedsLayout()
        if isFocused, let target, changed.contains(target.section) { emit(target, press: false) }
        if diagnostics, replacingLineup {
            GuideNativeDiagnostics.trace("Vela native guide opening rebase channels=\(channels.count) ms=\((CACurrentMediaTime() - began) * 1000)")
        }
        if diagnostics { print("[vela-guide-data] ms=\((CACurrentMediaTime() - began) * 1000) rows=\((data["rows"] as? [Any])?.count ?? 0) sections=\(changed.count)") }
    }

    private func storeDrawings(_ data: [String: Any]) {
        paintVersion += 1
        emptyLabel = data["emptyLabel"] as? String ?? ""
        watchLabel = data["watchLabel"] as? String ?? ""
        var resolved = Set<String>()
        var updated: [String] = []
        for row in data["rows"] as? [[String: Any]] ?? [] {
            guard let id = row["id"] as? String else { continue }
            let loaded = row["loaded"] as? Bool == true
            let unavailable = row["unavailable"] as? Bool == true
            if loaded || unavailable {
                resolved.insert(id)
                let label = unavailable ? watchLabel : row["listed"] as? Bool == true ? nil : "\(emptyLabel) · \(watchLabel)"
                emptyRows[id] = label
                if label != nil {
                    drawings.removeValue(forKey: id); coverage.removeValue(forKey: id)
                    updated.append(id)
                }
            }
        }
        for drawing in data["drawings"] as? [[String: Any]] ?? [] {
            guard let id = drawing["channelId"] as? String else { continue }
            if let revision = drawing["rowRevision"] as? Int, drawings[id]?["rowRevision"] as? Int == revision { continue }
            let cells = drawing["cells"] as? [[String: Any]] ?? []
            guard !cells.isEmpty || resolved.contains(id) || drawings[id] == nil else { continue }
            drawings[id] = drawing
            coverage[id] = GuideLoadedSpans(drawing)
            if emptyRows[id] == nil { updated.append(id) }
        }
        let current = Set(updated)
        drawingOrder.removeAll(where: current.contains)
        drawingOrder.append(contentsOf: updated)
        if drawingOrder.count > 256 {
            let excess = drawingOrder.count - 256
            for id in drawingOrder.prefix(excess) {
                drawings.removeValue(forKey: id); coverage.removeValue(forKey: id); emptyRows.removeValue(forKey: id)
            }
            drawingOrder.removeFirst(excess)
        }
    }

    private func path(section: Int, minute: CGFloat) -> IndexPath {
        IndexPath(item: max(0, min(Int(ceil(layout.minutes)) - 1, Int(floor(minute)))), section: section)
    }
    private func keepPlace() {
        guard let placeId, hasPosition, lineupAnchor == nil, startsAt != 0, let target, channels.indices.contains(target.section) else { return }
        let top = max(0, min(channels.count - 1, Int(canvas.offset.y / layout.row)))
        GuidePlace.keep(GuidePlace(serial: serial, topChannel: channels[top]["id"] as? String ?? "",
            inset: canvas.offset.y - CGFloat(top) * layout.row,
            left: GuidePlace.moment(canvas.offset.x / layout.scale, startsAt: startsAt),
            channel: channels[target.section]["id"] as? String,
            minute: GuidePlace.moment(focusMinute, startsAt: startsAt)), for: placeId)
    }
    private func restorePlace(_ id: String) {
        guard let place = GuidePlace.take(id), let top = channelIndices[place.topChannel],
              let section = place.channel.flatMap({ channelIndices[$0] }) else { return }
        let minute = GuidePlace.minute(place.minute, startsAt: startsAt)
        guard minute >= 0, minute < layout.minutes else { return }
        serial = place.serial
        focusMinute = minute
        target = path(section: section, minute: minute)
        hasPosition = true
        canvas.offset = clamped(CGPoint(x: GuidePlace.minute(place.left, startsAt: startsAt) * layout.scale,
            y: CGFloat(top) * layout.row + place.inset))
        updateChrome(); reportWindow()
    }
    func navigate(_ command: [String: Any]) {
        guard bounds.width > 0, !channels.isEmpty, startsAt != 0 else { pendingCommand = command; return }
        if let id = command["place"] as? String, id != placeId {
            placeId = id
            if !hasPosition { restorePlace(id) }
        }
        if diagnostics { print("[vela-guide] navigate rows=\(channels.count) focus=\(command["focus"] as? Bool ?? false) bounds=\(bounds.size)") }
        let next = (command["serial"] as? NSNumber)?.intValue ?? 0
        guard next > serial else { return }
        if command["retainPosition"] as? Bool == true, hasPosition, target != nil {
            serial = next
            if command["restoreSelection"] as? Bool == true,
               let section = channelIndices[command["channel"] as? String ?? ""] {
                let delta = ((command["startsAt"] as? NSNumber)?.doubleValue ?? startsAt) - startsAt
                let minute = CGFloat((command["minute"] as? NSNumber)?.doubleValue ?? 0) + CGFloat(delta / 60000)
                focusMinute = max(0, min(layout.minutes - 0.01, minute))
                target = path(section: section, minute: focusMinute)
                updateChrome()
            }
            if command["focus"] as? Bool == true { pendingFocus = next; fulfillFocus() }
            return
        }
        let delta = ((command["startsAt"] as? NSNumber)?.doubleValue ?? startsAt) - startsAt
        let minute = CGFloat((command["minute"] as? NSNumber)?.doubleValue ?? 0) + CGFloat(delta / 60000)
        guard minute >= 0, minute < layout.minutes else { pendingCommand = command; return }
        let id = command["channel"] as? String ?? ""
        if command["awaitChannel"] as? Bool == true, channelIndices[id] == nil {
            pendingCommand = command
            return
        }
        stopGlide()
        serial = next
        let section = channelIndices[id] ?? 0
        let left = (command["left"] as? NSNumber).map { CGFloat($0.doubleValue + delta / 60000) } ?? (minute - 60)
        focusMinute = minute
        target = path(section: section, minute: minute)
        hasPosition = true
        nameMotion.stop()
        let top = (command["topRow"] as? NSNumber)?.intValue ?? section - 1
        canvas.offset = clamped(CGPoint(x: left * layout.scale, y: CGFloat(max(0, top)) * layout.row))
        pendingFocus = nil
        if command["focus"] as? Bool == true { pendingFocus = next; fulfillFocus() }
        updateChrome(); reportWindow()
        // Focus that is already here does not arrive again, so the page hears of the new place now.
        if isFocused, let target { emit(target, press: false) }
    }
    override func shouldUpdateFocus(in context: UIFocusUpdateContext) -> Bool {
        guard context.previouslyFocusedView === self, context.nextFocusedView !== self,
              let direction = direction(for: context.focusHeading) else {
            return super.shouldUpdateFocus(in: context)
        }
        // UIKit chooses the next external control only at a real grid edge.
        // It never owns the programme-to-programme motion.
        return !enabled || atEdge(direction)
    }

    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        if context.nextFocusedView === self, let target {
            becomeFirstResponder()
            emit(target, press: false)
        } else if context.previouslyFocusedView === self {
            resignFirstResponder()
            groupLeft?.cancel(); groupLeft = nil
            stopGlide()
            resetDrive()
            reportWindow()
            flushProgramme()
            onExit(["toolbar": false])
        }
        updateChrome()
    }

    private func direction(for heading: UIFocusHeading) -> GuideTVDirection? {
        if heading.contains(.up) { return .up }
        if heading.contains(.down) { return .down }
        if heading.contains(.left) { return .left }
        if heading.contains(.right) { return .right }
        return nil
    }

    private func direction(for press: UIPress) -> GuideTVDirection? {
        switch press.key?.keyCode {
        case .keyboardUpArrow: return .up
        case .keyboardDownArrow: return .down
        case .keyboardLeftArrow: return .left
        case .keyboardRightArrow: return .right
        default: break
        }
        switch press.type {
        case .upArrow: return .up
        case .downArrow: return .down
        case .leftArrow: return .left
        case .rightArrow: return .right
        default: return nil
        }
    }

    private func atEdge(_ direction: GuideTVDirection) -> Bool {
        guard let target else { return true }
        if direction.vertical { return !channels.indices.contains(target.section + direction.step) }
        return layout.horizontalNeighbour(of: target, step: direction.step) == nil
    }

    private func isSelect(_ press: UIPress) -> Bool {
        press.type == .select || press.key?.keyCode == .keyboardReturnOrEnter || press.key?.keyCode == .keypadEnter
    }

    @objc private func selectOptions(_ recognizer: UILongPressGestureRecognizer) {
        guard recognizer.state == .ended, enabled, isFocused, let target else { return }
        selecting = false
        lastActivation = CACurrentMediaTime()
        sendProgramme(target, press: false, action: "options")
    }

    @objc private func selectProgramme() {
        guard enabled, isFocused, let target else { return }
        let clock = CACurrentMediaTime()
        guard clock - lastActivation > 0.15 else { return }
        lastActivation = clock
        if diagnostics { nativeDiagnostics.key(clock) }
        emit(target, press: true)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = presses.filter { press in
            guard isFocused, enabled, lineupAnchor == nil else { return true }
            if isSelect(press), target != nil {
                selecting = true
                if diagnostics { nativeDiagnostics.key(press.timestamp) }
                return false
            }
            guard let direction = direction(for: press) else { return true }
            nameMotion.stop()
            if direction == .left, canOpenGroups {
                let pending = DispatchWorkItem { [weak self] in
                    guard let self, self.groupLeft != nil else { return }
                    self.groupLeft = nil
                    if self.isFocused, self.enabled, !self.atEdge(.left) {
                        self.beginGlide(.left, time: CACurrentMediaTime())
                    }
                }
                groupLeft = pending
                pressDirections.insert(direction)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: pending)
                return false
            }
            guard !atEdge(direction) else { return true }
            pressDirections.insert(direction)
            beginGlide(direction, time: press.timestamp)
            return false
        }
        if !unhandled.isEmpty { super.pressesBegan(unhandled, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = endPresses(presses, activate: true)
        if !unhandled.isEmpty { super.pressesEnded(unhandled, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let unhandled = endPresses(presses, activate: false)
        if !unhandled.isEmpty { super.pressesCancelled(unhandled, with: event) }
    }

    private func endPresses(_ presses: Set<UIPress>, activate: Bool) -> Set<UIPress> {
        presses.filter { press in
            if isSelect(press), selecting {
                selecting = false
                if activate { selectProgramme() }
                return false
            }
            guard let direction = direction(for: press), pressDirections.remove(direction) != nil else { return true }
            if direction == .left, groupLeft != nil {
                // The page's own recognizer took the press: its event, which follows, opens the groups.
                if activate { openGroups() } else { groupLeft?.cancel(); groupLeft = nil }
                return false
            }
            lastInput = (direction, CACurrentMediaTime())
            if remoteHold != direction { endHold(direction) }
            return false
        }
    }

    private func openGroups() {
        groupLeft?.cancel(); groupLeft = nil
        lastInput = (.left, CACurrentMediaTime())
        onExit(["toolbar": false, "groups": true])
    }

    // An ancestor's remote recognizer can take a press away from the responder.
    // Keep the same hold alive until that recognizer reports release.
    @objc private func remoteDirection(_ note: Notification) {
        guard isFocused, enabled, lineupAnchor == nil, panDirection == nil,
              let event = note.object as? [String: Any], let type = event["eventType"] as? String else { return }
        let action = event["eventKeyAction"] as? Int
        let long = type.hasPrefix("long")
        let name = long ? String(type.dropFirst(4)).lowercased() : type
        guard let direction = GuideTVDirection(rawValue: name) else { return }
        let time = CACurrentMediaTime()
        // tvOS 27 sends this event before it cancels the press, earlier systems after the press has ended.
        if direction == .left, groupLeft != nil {
            if !long, action == 1 { openGroups() }
            return
        }
        if direction == .left, !long, action == 1, held != .left, canOpenGroups,
           lastInput.map({ $0.direction != direction || time - $0.time > 0.12 }) ?? true {
            openGroups()
            return
        }
        if long {
            if action == 0, !atEdge(direction) {
                remoteHold = direction
                let alreadyStepped = lastInput.map { $0.direction == direction && time - $0.time < 0.8 } ?? false
                beginGlide(direction, time: time, initialStep: !alreadyStepped)
                repeatAt = min(repeatAt, time)
            } else if remoteHold == direction {
                remoteHold = nil
                lastInput = (direction, time)
                endHold(direction)
            }
        } else if action == 1, !atEdge(direction), held != direction,
                  lastInput.map({ $0.direction != direction || time - $0.time > 0.12 }) ?? true {
            beginGlide(direction, time: time)
            endHold(direction)
        }
    }

    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pan = recognizer as? UIPanGestureRecognizer else { return super.gestureRecognizerShouldBegin(recognizer) }
        guard isFocused, enabled, held == nil else { return false }
        let velocity = pan.velocity(in: self)
        let direction: GuideTVDirection = abs(velocity.y) >= abs(velocity.x)
            ? (velocity.y < 0 ? .up : .down) : (velocity.x < 0 ? .left : .right)
        guard !atEdge(direction) else { return false }
        panDirection = direction
        return true
    }

    @objc private func remotePan(_ pan: UIPanGestureRecognizer) {
        guard let direction = panDirection else { return }
        switch pan.state {
        case .began:
            cancelMotion()
            resetDrive()
            panRemainder = 0
            startMotion(at: CACurrentMediaTime())
            step(direction)
            startGlide()
        case .changed:
            let translation = pan.translation(in: self)
            pan.setTranslation(.zero, in: self)
            let delta = direction.vertical ? translation.y : translation.x
            let threshold: CGFloat = direction.vertical ? 28 : 35
            panRemainder = max(0, panRemainder + delta * CGFloat(direction.step))
            if panRemainder >= threshold {
                step(direction)
                panRemainder = panRemainder.truncatingRemainder(dividingBy: threshold)
                startGlide()
            }
        case .ended, .cancelled, .failed:
            panDirection = nil
            lastInput = (direction, CACurrentMediaTime())
            if destination == nil { cancelMotion(); restName() }
        default: break
        }
    }

    private func beginGlide(_ direction: GuideTVDirection, time: CFTimeInterval, initialStep: Bool = true) {
        guard held != direction else { return }
        cancelMotion()
        resetDrive()
        requestedMinute = nil
        held = direction
        let now = CACurrentMediaTime()
        repeatAt = now + 0.15
        lastInput = (direction, now)
        startMotion(at: now)
        if diagnostics { nativeDiagnostics.key(time) }
        if initialStep { step(direction) }
        startGlide()
    }

    private func endHold(_ direction: GuideTVDirection) {
        guard held == direction else { return }
        held = nil
        if direction.vertical, repeatRow != nil {
            let offset = canvas.offset
            let y = (offset.y / layout.row).rounded() * layout.row
            let settled = clamped(CGPoint(x: offset.x, y: y))
            if settled != offset { destination = settled }
        }
        if let target { emit(target, press: false) }
        flushProgramme()
        if destination == nil { cancelMotion(); restName() }
    }

    private func startMotion(at time: CFTimeInterval) {
        motionStart = canvas.offset
        motionStartTime = time
        repeatRow = nil
    }

    private func startGlide() {
        nameMotion.stop()
        guard glide == nil else { return }
        lastFrame = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(advanceGlide(_:)))
        link.add(to: .main, forMode: .common)
        glide = link
    }

    private func cancelMotion() {
        held = nil
        destination = nil
        repeatRow = nil
        glide?.invalidate()
        glide = nil
        verticalWait.reset()
        if diagnostics, let origin = motionStart {
            let offset = canvas.offset
            GuideNativeDiagnostics.trace("Vela native guide glide rows=\((offset.y - origin.y) / layout.row) minutes=\((offset.x - origin.x) / layout.scale) duration=\(CACurrentMediaTime() - motionStartTime)")
        }
        motionStart = nil
        bridge.publish()
    }

    private func stopGlide() {
        cancelMotion()
        remoteHold = nil
        panDirection = nil
        selecting = false
        pressDirections.removeAll()
        nameMotion.stop()
    }

    private func clamped(_ point: CGPoint) -> CGPoint {
        guideViewportOffset(point, content: layout.contentSize, viewport: canvas.bounds.size)
    }

    private func programmeRect(_ item: GuideItem, row: Int) -> CGRect {
        CGRect(x: item.minute * layout.scale + 2, y: CGFloat(row) * layout.row + 5,
               width: max(2, item.span * layout.scale - 4), height: layout.row - 11)
    }

    private func setCursor(_ next: IndexPath) {
        guard next != target else { return }
        let previous = target
        if previous?.section != next.section { nameMotion.stop() }
        target = next
        focusMinute = CGFloat(next.item)
        if let previous, previous.section == next.section {
            let oldItem = layout.metadata(at: previous)
            let newItem = layout.metadata(at: next)
            if oldItem.id == newItem.id, oldItem.minute == newItem.minute { return }
        }
        emit(next, press: false)
    }

    private func step(_ direction: GuideTVDirection) {
        guard let target, !atEdge(direction) else { return }
        var wanted = destination ?? canvas.offset
        let size = canvas.bounds.size
        if direction.vertical {
            let row = target.section + direction.step
            let top = CGFloat(row) * layout.row
            let margin = min(layout.row, size.height / 4)
            wanted.y = min(max(wanted.y, top + layout.row + margin - size.height), top - margin)
            setCursor(IndexPath(item: target.item, section: row))
        } else if let item = layout.horizontalNeighbour(of: target, step: direction.step) {
            trackDrive(direction == .right ? .right : .left)
            let next = path(section: target.section, minute: ceil(item.minute))
            if !timeLoaded(CGFloat(next.item)) { requestedMinute = CGFloat(next.item) }
            let x = CGFloat(next.item) * layout.scale
            let margin = min(size.width * 0.7, max(30 * layout.scale, item.span * layout.scale))
            wanted.x = direction == .right ? max(wanted.x, x - size.width + margin) : min(wanted.x, x - margin)
            setCursor(next)
        }
        let next = clamped(wanted)
        destination = next == canvas.offset ? nil : next
        updateChrome()
        reportWindow()
    }

    private func timeLoaded(_ minute: CGFloat) -> Bool {
        loadedTime?.contains { $0.contains(minute) } ?? true
    }

    @objc private func advanceGlide(_ link: CADisplayLink) {
        guard isFocused, enabled, window != nil, lineupAnchor == nil else { stopGlide(); return }
        let time = CACurrentMediaTime()
        let elapsed = time - lastFrame
        let previous = target
        lastFrame = time
        let offset = canvas.offset
        var next = offset
        if let direction = held, time >= repeatAt, let target {
            destination = nil
            let distance = direction.distance(elapsed: elapsed, heldFor: time - repeatAt, row: layout.row, scale: layout.scale)
            if direction.vertical {
                next.y = clamped(CGPoint(x: offset.x, y: offset.y + distance)).y
                next.y = verticalRunway(from: offset, towards: next.y, at: time)
                let travel = next.y - offset.y
                let end = max(0, layout.contentSize.height - canvas.bounds.height)
                let atEnd = direction == .down ? offset.y >= end : offset.y <= 0
                let rowPosition = (repeatRow ?? CGFloat(target.section)) + (atEnd ? distance : travel) / layout.row
                repeatRow = min(CGFloat(channels.count - 1), max(0, rowPosition))
                if let repeatRow {
                    let row = Int(repeatRow.rounded())
                    setCursor(IndexPath(item: target.item, section: row))
                }
            } else {
                trackDrive(direction == .right ? .right : .left)
                next.x = clamped(CGPoint(x: offset.x + distance, y: offset.y)).x
                let limit = max(0, layout.contentSize.width - canvas.bounds.width)
                let atEnd = direction == .right ? offset.x >= limit : offset.x <= 0
                // Keep the sub-minute remainder so rounding at 60 Hz cannot
                // move the cursor slower than the ruler.
                let minute = focusMinute + (atEnd ? distance : next.x - offset.x) / layout.scale
                let moved = path(section: target.section, minute: minute)
                setCursor(moved)
                focusMinute = min(max(0, minute), max(0, layout.minutes - 1))
            }
        } else if let destination {
            // A short press eases to its selected neighbour. Repeated presses
            // take over on this same clock, with no UIKit animation to interrupt.
            let fraction = CGFloat(min(1, max(0, elapsed) / 0.075))
            next.x += (destination.x - offset.x) * fraction
            next.y += (destination.y - offset.y) * fraction
            if abs(destination.x - next.x) < 1 { next.x = destination.x }
            if abs(destination.y - next.y) < 1 { next.y = destination.y }
            let y = verticalRunway(from: offset, towards: next.y, at: time)
            next.y = y
            if next == destination { self.destination = nil }
        }
        if next != offset {
            // Updating bounds translates the existing layers directly. Drawing
            // and focus feedback use the same offset in this frame.
            canvas.offset = next
            if next.y != offset.y { railHost.offset = CGPoint(x: 0, y: next.y) }
            probeFrames()
            if diagnostics { nativeDiagnostics.sample() }
        }
        let rowChanged = Int(next.y / layout.row) != Int(offset.y / layout.row)
        if next.x != offset.x || rowChanged || target != previous {
            updateChrome()
        }
        reportWindow()
        if held == nil, destination == nil { cancelMotion(); restName() }
    }

    private func rowHasRunway(_ row: Int, left: CGFloat, right: CGFloat) -> Bool {
        guard channels.indices.contains(row), let id = channels[row]["id"] as? String else { return false }
        if emptyRows[id] != nil { return true }
        guard coverage[id]?.intersects(left, right) == true else { return false }
        guard !paints.isEmpty else { return false }
        let slot = paints[row % paints.count]
        return slot.channel == id && slot.view.hasPicture
    }

    private func verticalRunway(from offset: CGPoint, towards wanted: CGFloat, at time: CFTimeInterval) -> CGFloat {
        guard wanted != offset.y else { return wanted }
        let size = canvas.bounds.size
        let forward = wanted > offset.y
        let first = max(0, Int(floor(min(wanted, offset.y) / layout.row)) - (forward ? 0 : 1))
        let end = min(channels.count, Int(ceil((max(wanted, offset.y) + size.height) / layout.row)) + (forward ? 1 : 0))
        let rows = first..<max(first, end)
        let missing = forward
            ? rows.first { !rowHasRunway($0, left: offset.x, right: offset.x + size.width) }
            : rows.reversed().first { !rowHasRunway($0, left: offset.x, right: offset.x + size.width) }
        guard let missing else { verticalWait.reset(); return wanted }
        let edge = CGFloat(missing) * layout.row
        if verticalWait.mayPass(edge: edge, now: time) { return wanted }
        let safe = forward ? edge - size.height - layout.row : edge + layout.row * 2
        return forward ? max(offset.y, min(wanted, safe)) : min(offset.y, max(wanted, safe))
    }

    override var accessibilityElements: [Any]? {
        get {
            guard enabled, hasPosition, window != nil else { return [] }
            if let snapshot = accessibilitySnapshot, snapshot.revision == accessibilityRevision { return snapshot.elements }
            let previous = Dictionary((accessibilitySnapshot?.elements ?? []).compactMap { element in
                element.accessibilityIdentifier.map { ($0, element) }
            }, uniquingKeysWith: { first, _ in first })
            let first = max(0, Int(floor(canvas.bounds.minY / layout.row)))
            let end = min(channels.count, Int(ceil(canvas.bounds.maxY / layout.row)))
            var elements: [ProgrammeElement] = []
            for row in first..<max(first, end) {
                let entries = layout.entries(in: row)
                for index in entries.overlapping(canvas.bounds.minX / layout.scale, canvas.bounds.maxX / layout.scale) {
                    let item = entries[index]
                    let rect = programmeRect(item, row: row).intersection(canvas.bounds)
                    guard !rect.isNull, rect.width > 0, rect.height > 0 else { continue }
                    let channel = channels[row]
                    let id = channel["id"] as? String ?? ""
                    let key = item.id.isEmpty ? "\(id):gap:\(item.minute)" : "\(id):\(item.id)"
                    let element = previous[key] ?? ProgrammeElement(accessibilityContainer: self)
                    let cells = drawings[id]?["cells"] as? [[String: Any]]
                    let programme = cells?.first { $0["id"] as? String == item.id }
                    let clock = programme?["clock"] as? [String: Any]
                    let name = channel["name"] as? String ?? ""
                    let fallback = emptyRows[id].map { "\(name), \($0)" } ?? "\(name), \(emptyLabel)"
                    element.accessibilityIdentifier = key
                    let label = GuideListingClock.accessibilityLabel(channel: name, name: clock?["name"] as? String ?? "",
                        start: clock?["startLabel"] as? String ?? "", end: clock?["endLabel"] as? String ?? "",
                        legacy: programme?["label"] as? String ?? fallback,
                        reminder: programme?["reminder"] as? Bool == true ? drawings[id]?["reminderLabel"] as? String : nil)
                    let favourite = channel["favourite"] as? Bool == true ? favouriteLabel : nil
                    let status = channelFailures[channel["failing"] as? String ?? ""]
                    element.accessibilityLabel = [label, favourite, status?.label]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
                    element.accessibilityFrameInContainerSpace = convert(rect, from: canvas)
                    element.accessibilityTraits = target.map { $0.section == row && layout.metadata(at: $0).minute == item.minute } == true
                        ? [.button, .selected] : .button
                    element.focus = { [weak self] in _ = self?.accessibilitySelect(item, channel: id, press: false) }
                    element.press = { [weak self] in self?.accessibilitySelect(item, channel: id, press: true) ?? false }
                    elements.append(element)
                }
            }
            accessibilitySnapshot = (accessibilityRevision, elements)
            return elements
        }
        set { super.accessibilityElements = newValue }
    }

    private func accessibilitySelect(_ announced: GuideItem, channel: String, press: Bool) -> Bool {
        guard enabled, window != nil, let row = channelIndices[channel],
              let item = layout.entries(in: row).accessibilityItem(announced: announced) else { return false }
        stopGlide()
        focusedWindowWork?.cancel(); focusedWindowWork = nil; pendingProgramme = nil
        focusMinute = item.minute
        target = path(section: row, minute: ceil(item.minute))
        var event: [String: Any] = ["channel": channel, "minute": item.minute, "startsAt": startsAt, "press": press]
        if !item.id.isEmpty { event["id"] = item.id }
        onProgramme(event)
        updateChrome()
        return true
    }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        var next = canvas.offset
        switch direction {
        case .up: next.y -= canvas.bounds.height
        case .down: next.y += canvas.bounds.height
        case .left: next.x += canvas.bounds.width
        case .right: next.x -= canvas.bounds.width
        default: return false
        }
        next = clamped(next)
        guard enabled, next != canvas.offset else { return false }
        stopGlide()
        canvas.offset = next
        setCursor(path(section: max(0, Int(next.y / layout.row)), minute: next.x / layout.scale))
        updateChrome()
        reportWindow()
        UIAccessibility.post(notification: .pageScrolled, argument: nil)
        return true
    }

    private func emit(_ p: IndexPath, press: Bool) {
        guard enabled, channels.indices.contains(p.section) else { return }
        focusedWindowWork?.cancel(); focusedWindowWork = nil
        if press {
            pendingProgramme = nil
            sendProgramme(p, press: true)
            return
        }
        pendingProgramme = p
        if CACurrentMediaTime() - lastFocusTime >= 0.1 { flushProgramme() }
        let rest = DispatchWorkItem { [weak self] in self?.flushProgramme() }
        focusedWindowWork = rest
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: rest)
    }
    private func flushProgramme() {
        focusedWindowWork = nil
        guard let path = pendingProgramme else { return }
        pendingProgramme = nil
        sendProgramme(path, press: false)
    }
    private func sendProgramme(_ p: IndexPath, press: Bool, action: String = "") {
        guard enabled, channels.indices.contains(p.section) else { return }
        lastFocusTime = CACurrentMediaTime()
        if diagnostics { print("[vela-guide] focus t=\(lastFocusTime) row=\(p.section) item=\(p.item) press=\(press)") }
        onProgramme(["channel": channels[p.section]["id"] as? String ?? "", "minute": CGFloat(p.item), "startsAt": startsAt, "press": press, "action": action, "focused": isFocused && !panelOpen])
    }
    private func trackDrive(_ next: Drive) {
        drive = next
        driveUntil = CACurrentMediaTime() + 0.45
        if driveWork == nil { scheduleDriveRest() }
    }
    private func resetDrive() {
        driveWork?.cancel(); driveWork = nil
        drive = nil
    }
    private func scheduleDriveRest() {
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.driveWork = nil
            if CACurrentMediaTime() < self.driveUntil { self.scheduleDriveRest(); return }
            self.drive = nil
            self.bridge.publish()
            self.reportWindow()
        }
        driveWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, driveUntil - CACurrentMediaTime()), execute: work)
    }
    private func reportWindow() {
        guard enabled, hasPosition, lineupAnchor == nil, window != nil, canvas.bounds.width > 0, !channels.isEmpty else { return }
        let first = max(0, Int(canvas.offset.y / layout.row / 4) * 4)
        let last = min(channels.count, first + Int(ceil(canvas.bounds.height / layout.row)) + 4)
        let from = max(0, floor(canvas.offset.x / layout.scale / 30) * 30)
        // The read window may look ahead during a hold, while the painted
        // window remains at the offset used by the ruler. A row at the far
        // edge must be able to keep an extra loaded programme in reserve.
        let forwardRead: CGFloat = drive == .right ? 180 : 0
        let to = min(layout.minutes, ceil((canvas.offset.x + canvas.bounds.width) / layout.scale / 30) * 30 + forwardRead)
        let next = Window(first: first, last: last, from: from, to: to, requestedMinute: requestedMinute, drive: drive,
                          day: calendar.day(startsAt: startsAt, left: Double(canvas.offset.x / layout.scale), now: Double(now))?.offset)
        guard next != lastWindow else { return }
        let time = CACurrentMediaTime()
        if time - lastWindowTime >= 0.1 {
            windowWork?.cancel(); windowWork = nil
            lastWindow = next; lastWindowTime = time
            let channel = channels.indices.contains(first) ? channels[first]["id"] as? String ?? "" : ""
            var event: [String: Any] = ["first": first, "last": last, "from": from, "to": to, "channel": channel]
            if let day = next.day { event["day"] = day }
            if let drive { event["drive"] = drive.rawValue }
            if let requestedMinute { event["requestedMinute"] = requestedMinute }
            onWindow(event)
        } else if windowWork == nil {
            let work = DispatchWorkItem { [weak self] in self?.windowWork = nil; self?.reportWindow() }
            windowWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0.001, 0.1 - (time - lastWindowTime)), execute: work)
        }
    }
    private func updateChrome() {
        guard !channels.isEmpty else { return }
        let offset = canvas.offset, size = canvas.bounds.size
        let day = calendar.day(startsAt: startsAt, left: Double(offset.x / layout.scale), now: Double(now))?.label ?? calendar.fallback
        if dayLabel.text != day { dayLabel.text = day }
        let visibleLeft = offset.x
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        railHost.offset = CGPoint(x: 0, y: offset.y)
        // Warm two recycled rasters ahead in either direction. Only the
        // visible slice is clipped into the viewport and exposed to VoiceOver.
        let overscan = 2
        let count = Int(ceil(size.height / layout.row)) + 2 + overscan * 2
        nameSlotCount = count
        while rails.count < count { let v = GuideRail(); railHost.addSubview(v); rails.append(v) }
        let first = max(0, min(channels.count, Int(offset.y / layout.row) - overscan))
        while paints.count < count {
            let slot = GuidePaintSlot()
            if !openingPainted { slot.view.onPictureReady = { [weak self] in self?.revealOpeningPage() } }
            canvas.addSubview(slot.watch)
            paints.append(slot)
        }
        let focusedPath = isFocused && !panelOpen ? target : nil
        var used = Set<Int>()
        for index in first..<min(channels.count, first + count) {
            let slot = index % count; used.insert(slot)
            let v = rails[slot], paint = paints[slot], channel = channels[index]
            if paint.placeholder.superlayer !== canvas.layer { canvas.layer.addSublayer(paint.placeholder) }
            if paint.view.layer.superlayer !== canvas.layer { canvas.layer.addSublayer(paint.view.layer) }
            let id = channel["id"] as? String ?? ""
            v.isHidden = false
            v.frame = CGRect(x: 0, y: CGFloat(index) * layout.row, width: rail, height: layout.row)
            v.colours(colours, version: colourVersion, focused: target?.section == index)
            v.show(channel, artwork: channel["favourite"] as? Bool == true ? star : nil,
                   status: channelFailures[channel["failing"] as? String ?? ""])
            let drawing = drawings[id]
            paint.view.layer.zPosition = focusedPath?.section == index ? 1 : 0.5
            if paint.channel != id || paint.version != paintVersion {
                paint.channel = id; paint.version = paintVersion
                if let focusFill = colours["focusFill"] { paint.view.focusFill = focusFill.cgColor }
                let cells = drawing?["cells"] as? [Any] ?? []
                let empty = cells.isEmpty ? emptyRows[id] : nil
                paint.watch.text = empty
                paint.watch.isHidden = empty == nil
                let palette = drawing?["colours"] as? [String: Any] ?? [:]
                if empty != nil {
                    paint.watch.font = guideFont(drawing?["font"] as? String, size: (drawing?["titleSize"] as? NSNumber) ?? 18.2, weight: "600")
                    paint.watch.textColor = palette["ink"].map { guideColour($0) } ?? colours["ink"]
                }
                if let drawing {
                    let next = drawing as NSDictionary
                    if paint.drawing != next || paint.clockTime != listingClock?.time {
                        paint.drawing = next
                        paint.clockTime = listingClock?.time
                        // Keep the native row frame visible behind holes in a partial listing window.
                        paint.view.drawRow(listingClock?.drawing(drawing, touch: false) ?? drawing,
                            scale: canvas.traitCollection.displayScale, showsPendingFrame: true)
                    }
                    let x = (drawing["originX"] as? NSNumber)?.doubleValue ?? 0
                    let width = (drawing["width"] as? NSNumber)?.doubleValue ?? 1
                    paint.view.frame = CGRect(x: x, y: CGFloat(index) * layout.row, width: width, height: layout.row)
                }
            }
            let origin = paint.view.frame.origin
            // Clamp selection clipping to this row. Interior rows can keep
            // their layers unchanged throughout a vertical translation.
            let top = max(-3, offset.y - origin.y)
            let bottom = min(layout.row + 3, offset.y - origin.y + size.height)
            let viewport = CGRect(x: offset.x - origin.x, y: top, width: size.width, height: max(0, bottom - top))
            let showsProgrammes = drawing != nil && paint.view.hasProgrammes(in: viewport)
            paint.view.isHidden = !showsProgrammes
            paint.placeholder.isHidden = false
            paint.placeholder.backgroundColor = placeholderColor
            paint.placeholder.borderColor = placeholderBorder
            paint.placeholder.frame = CGRect(x: visibleLeft + 2, y: CGFloat(index) * layout.row + 5,
                width: max(2, size.width - 4), height: max(1, layout.row - 11))
            // This label belongs to the visible viewport even between listings windows.
            if paint.watch.text != nil {
                paint.watch.isHidden = false
                paint.watch.frame = CGRect(x: offset.x + 16, y: CGFloat(index) * layout.row,
                    width: max(0, size.width - 32), height: layout.row)
            }
            if showsProgrammes {
                paint.view.setVisibleOffset(offset.x, viewport: viewport)
            }
            paint.view.select(focusedPath.flatMap { $0.section == index ? layout.metadata(at: $0).id : nil } ?? "")

        }
        for i in rails.indices where !used.contains(i) && !rails[i].isHidden {
            rails[i].isHidden = true; rails[i].cancel()
        }
        for i in paints.indices where !used.contains(i) {
            paints[i].view.isHidden = true; paints[i].watch.isHidden = true; paints[i].placeholder.isHidden = true
        }
        gapRing.isHidden = true
        if let focusedPath, channels.indices.contains(focusedPath.section) {
            let item = layout.metadata(at: focusedPath)
            if item.id.isEmpty {
                let id = channels[focusedPath.section]["id"] as? String ?? ""
                gapRing.borderColor = accent
                gapRing.cornerRadius = (drawings[id]?["radius"] as? NSNumber)?.doubleValue ?? 8
                gapRing.frame = programmeRect(item, row: focusedPath.section)
                gapRing.isHidden = false
            }
        }
        accessibilityRevision += 1
        let tickCount = Int(ceil(canvas.bounds.width / layout.scale / 30)) + 2
        while ticks.count < tickCount { let v = UILabel(); v.font = .systemFont(ofSize: 15, weight: .semibold); v.textColor = .lightGray; ruler.addSubview(v); ticks.append(v) }
        let start = floor(canvas.offset.x / layout.scale / 30) * 30
        let end = ceil((canvas.offset.x + canvas.bounds.width) / layout.scale / 30) * 30
        for (i, v) in ticks.enumerated() {
            let minute = start + CGFloat(i) * 30
            v.isHidden = i >= tickCount || minute <= start || minute >= min(end - 30, layout.minutes)
            v.frame = CGRect(x: minute * layout.scale - canvas.offset.x + 8, y: 0, width: 150, height: rulerHeight)
            let tick = timeLabels[Int(minute)]
            let ink = colours[tick?.1 == true ? "ink" : "secondary"]
            if v.textColor != ink { v.textColor = ink }
            let full = tick?.0 ?? ""
            v.text = full
            let room = min(v.bounds.width, layout.scale * 30 - 12, ruler.bounds.width - v.frame.minX)
            if v.intrinsicContentSize.width > room,
               let digits = full.range(of: #"\p{Nd}.*\p{Nd}"#, options: .regularExpression) {
                v.text = String(full[digits])
            }
            if v.intrinsicContentSize.width > room { v.isHidden = true }
        }
        let nowX = now * layout.scale - canvas.offset.x
        let pillX = max(4, min(max(4, ruler.bounds.width - 92), nowX - 44))
        nowPill.frame = CGRect(x: pillX, y: 8, width: 88, height: 26)
        nowPill.isHidden = now < 0 || nowX < 0 || nowX > ruler.bounds.width; ruler.bringSubviewToFront(nowPill)
        let pillCover = nowPill.frame.insetBy(dx: -4, dy: 0)
        for label in ticks where !label.isHidden {
            var overlaps = false
            if !nowPill.isHidden, label.frame.intersects(pillCover) {
                let textWidth = min(label.bounds.width, label.intrinsicContentSize.width + 8)
                let textFrame = CGRect(x: label.frame.minX, y: label.frame.minY, width: textWidth, height: label.frame.height)
                overlaps = textFrame.intersects(pillCover)
            }
            label.alpha = overlaps ? 0 : 1
        }
        nowLine.frame = CGRect(x: now * layout.scale, y: 0, width: 1, height: CGFloat(channels.count) * layout.row)
        nowLine.isHidden = now < 0; canvas.bringSubviewToFront(nowLine)
        revealOpeningPage()
        restName()
    }

    private func restName() {
        guard canMoveName, enabled, window != nil, isFocused, glide == nil, held == nil,
              destination == nil, pressDirections.isEmpty, panDirection == nil,
              let index = target?.section, nameSlotCount > 0, rails.count >= nameSlotCount else {
            nameMotion.stop()
            return
        }
        let view = rails[index % nameSlotCount]
        guard !view.isHidden, view.frame.minY == CGFloat(index) * layout.row,
              view.frame.minY >= railHost.bounds.minY,
              view.frame.maxY <= railHost.bounds.maxY else { nameMotion.stop(); return }
        nameMotion.rest(view.title)
    }

    private func revealOpeningPage(allowPending: Bool = false) {
        guard !openingPainted, hasPosition, window != nil, !paints.isEmpty,
              canvas.bounds.height > 0 else { return }
        let first = max(0, Int(floor(canvas.bounds.minY / layout.row)))
        let end = min(channels.count, Int(ceil(canvas.bounds.maxY / layout.row)))
        guard first < end else { return }
        let complete = (first..<end).allSatisfy { index in
            let slot = paints[index % paints.count]
            return slot.channel == channels[index]["id"] as? String
                && (emptyRows[slot.channel] != nil || drawings[slot.channel] != nil && slot.view.hasPicture)
        }
        if !complete, !openingCover.isHidden, !allowPending, openingFallback == nil {
            let fallback = DispatchWorkItem { [weak self] in
                self?.openingFallback = nil
                self?.revealOpeningPage(allowPending: true)
            }
            openingFallback = fallback
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: fallback)
        }
        guard complete || allowPending else { return }
        openingFallback?.cancel(); openingFallback = nil
        if !complete, !openingCover.isHidden, diagnostics {
            GuideNativeDiagnostics.trace("Vela native guide opening shows pending row frames rows=\(end - first)")
        }
        openingCover.isHidden = true
        guard complete else { return }
        openingPainted = true
        for slot in paints { slot.view.onPictureReady = nil }
        if diagnostics { nativeDiagnostics.firstDraw(rows: end - first) }
    }
}

#endif
