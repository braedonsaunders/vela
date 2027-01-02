import ExpoModulesCore
import UIKit

struct ControlsEnvelope: Decodable {
    let generation: Int
    let body: String
}

struct ControlsModel: Decodable {
    let session: String
    let source: Int
    let label: String
    let back: Double
    let forward: Double
    let marks: [Double]
    let segments: [Segment]
    let live: Bool
    let liveLabel: String
    let livePrefix: String
    let endsAt: String
    let liveColor: UInt32
    let wallOffset: Double
    let barThickness: CGFloat
    let focusThickness: CGFloat
    let halo: UInt32
    let previewWidth: CGFloat
    let popover: UInt32

    struct Segment: Decodable {
        let start: Double
        let end: Double
        let color: UInt32

        init(from decoder: Decoder) throws {
            var values = try decoder.unkeyedContainer()
            start = try values.decode(Double.self)
            end = try values.decode(Double.self)
            color = try values.decode(UInt32.self)
        }
    }
    let font: String?
    let fontSize: CGFloat
    let trackHeight: CGFloat
    let labelHeight: CGFloat
    let thumbRadius: CGFloat
    let strong: UInt32
    let track: UInt32
    let ink: UInt32
    let secondary: UInt32
    let accent: UInt32
    let page: UInt32

    // React Native processColor supplies ARGB on native hosts.
    static func color(_ value: UInt32) -> UIColor {
        UIColor(red: CGFloat((value >> 16) & 255) / 255, green: CGFloat((value >> 8) & 255) / 255,
                blue: CGFloat(value & 255) / 255, alpha: CGFloat(value >> 24) / 255)
    }
}

final class NativePlayerControls: ExpoView, PlaybackControlsFocusTarget {
    let onTimelineFocus = EventDispatcher()
    let onCommit = EventDispatcher()
    let onPreview = EventDispatcher()
    private static let decoder = DispatchQueue(label: "app.ether.vela.controls.decode", qos: .userInitiated)
    private var request = 0
    private var generation = -1
    private var model: ControlsModel?
    private var clock: PlaybackControls.Clock?
    private let track = CALayer()
    private let buffered = CALayer()
    private let played = CALayer()
    private let markers = CALayer()
    private let thumb = CALayer()
    private let halo = CALayer()
    private let liveDot = CALayer()
    private let segmentLayer = CALayer()
    private let previewImage = CALayer()
    private let previewLabel = UILabel()
    private lazy var preview = ControlsPreview(layer: previewImage) { [weak self] in self?.placeTimeline() }
    private var previewRequest = 0
    private var requestedPreview = false
    private var previewDelay: DispatchWorkItem?
    private let wallClock: DateFormatter = {
        let format = DateFormatter()
        format.timeStyle = .short
        return format
    }()
    private var start: Double { model?.live == true ? clock?.liveStart ?? 0 : 0 }
    private var end: Double { max(start, model?.live == true ? clock?.liveEdge ?? 0 : clock?.duration ?? 0) }
    private var activeInk: CGColor?
    private var normalInk: CGColor?
    private let elapsed = UILabel()
    private let duration = UILabel()
    private let finish = UILabel()
    private var finishMinute = -1
    private struct MarkLayout: Equatable {
        let width: CGFloat
        let start: Double
        let end: Double
        let height: CGFloat
        let rtl: Bool
    }

    private var markLayout: MarkLayout?
    private var lastElapsed = -1
    private var lastDuration = -1
    private var active = false
    private var ticking = false
    private var preferred = false
    private var preferredPending = false
    private var target: Double?
    private var choice = ScrubChoice()
    private var timer: Timer?
    private var settle: DispatchWorkItem?
    private var pendingKey: Double?
    private var displayLink: CADisplayLink?
    private var frameCount = 0
    private var worstFrame = 0.0
    private var frameStart = 0.0
    private var lastFrame = 0.0
    var diagnostics = false { didSet { updateDisplayLink() } }

    #if os(tvOS)
    private let upGuide = UIFocusGuide()
    private weak var hostContext: AppContext?
    private var nextUp: Int?
    #endif

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .clear
        #if os(tvOS)
        hostContext = appContext
        addLayoutGuide(upGuide)
        NSLayoutConstraint.activate([
            upGuide.bottomAnchor.constraint(equalTo: topAnchor),
            upGuide.leadingAnchor.constraint(equalTo: leadingAnchor),
            upGuide.trailingAnchor.constraint(equalTo: trailingAnchor),
            upGuide.heightAnchor.constraint(equalToConstant: 1),
        ])
        upGuide.isEnabled = false
        #endif
        for item in [track, buffered, played, markers, segmentLayer, liveDot, halo, thumb, previewImage] { layer.addSublayer(item) }
        for label in [elapsed, duration, finish] {
            addSubview(label)
            label.isUserInteractionEnabled = false
        }
        previewLabel.isUserInteractionEnabled = false
        previewLabel.textAlignment = .center
        previewLabel.clipsToBounds = true
        previewLabel.layer.cornerRadius = 4
        previewLabel.isHidden = true
        addSubview(previewLabel)
        accessibilityIdentifier = "player-scrub"
        isAccessibilityElement = true
        accessibilityTraits = .adjustable
    }

    func submit(_ payload: String) {
        request += 1
        let submitted = request
        Self.decoder.async { [weak self] in
            let decoder = JSONDecoder()
            guard let envelope = try? decoder.decode(ControlsEnvelope.self, from: Data(payload.utf8)),
                  let next = try? decoder.decode(ControlsModel.self, from: Data(envelope.body.utf8)) else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.request == submitted, envelope.generation > self.generation else { return }
                self.generation = envelope.generation
                self.apply(next)
            }
        }
    }

    private func apply(_ next: ControlsModel) {
        if model?.session != next.session || model?.source != next.source { cancel() }
        model = next
        accessibilityLabel = next.label
        track.backgroundColor = ControlsModel.color(next.track).cgColor
        buffered.backgroundColor = ControlsModel.color(next.strong).cgColor
        normalInk = ControlsModel.color(next.ink).cgColor
        activeInk = ControlsModel.color(next.accent).cgColor
        thumb.backgroundColor = normalInk
        halo.backgroundColor = ControlsModel.color(next.halo).cgColor
        liveDot.backgroundColor = ControlsModel.color(next.liveColor).cgColor
        previewLabel.backgroundColor = ControlsModel.color(next.popover)
        previewLabel.textColor = ControlsModel.color(next.ink)
        lastElapsed = -1
        lastDuration = -1
        let font = next.font.flatMap { UIFont(name: $0, size: next.fontSize) }
            ?? UIFont.monospacedDigitSystemFont(ofSize: next.fontSize, weight: .regular)
        for label in [elapsed, duration, finish] {
            label.font = UIFontMetrics.default.scaledFont(for: font)
            label.textColor = ControlsModel.color(next.secondary)
        }
        previewLabel.font = elapsed.font
        segmentLayer.sublayers?.forEach { $0.removeFromSuperlayer() }
        for segment in next.segments {
            let lane = CALayer()
            lane.backgroundColor = ControlsModel.color(segment.color).cgColor
            segmentLayer.addSublayer(lane)
        }
        markLayout = nil
        markers.sublayers?.forEach { $0.removeFromSuperlayer() }
        for _ in next.marks {
            let mark = CALayer()
            mark.backgroundColor = ControlsModel.color(next.page).cgColor
            markers.addSublayer(mark)
        }
        refresh()
        claimFocus()
    }

    func setControlsEnabled(_ value: Bool) {
        guard active != value else { return }
        active = value
        isUserInteractionEnabled = value
        accessibilityElementsHidden = !value
        if !active { cancel() }
        schedule()
        claimFocus()
    }

    /// The clock runs while the timeline is on screen, also under an open menu that takes its input.
    func setTicking(_ value: Bool) {
        guard ticking != value else { return }
        ticking = value
        schedule()
    }

    func preferTimeline(_ value: Bool) {
        guard preferred != value else { return }
        preferred = value
        preferredPending = value
        claimFocus()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        #if os(tvOS)
        let events = Notification.Name("RCTTVNavigationEventNotification")
        NotificationCenter.default.removeObserver(self, name: events, object: nil)
        NotificationCenter.default.removeObserver(self, name: UIApplication.willResignActiveNotification, object: nil)
        if window != nil {
            NotificationCenter.default.addObserver(self, selector: #selector(interrupted), name: UIApplication.willResignActiveNotification, object: nil)
            NotificationCenter.default.addObserver(self, selector: #selector(remoteHoldEvent(_:)), name: events, object: nil)
        }
        #endif
        if window == nil { cancel() }
        schedule()
        claimFocus()
    }

    private func schedule() {
        timer?.invalidate()
        timer = nil
        if ticking && window != nil {
            let update = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.refresh() }
            }
            RunLoop.main.add(update, forMode: .common)
            timer = update
        }
        refresh()
        updateDisplayLink()
    }

    private func refresh() {
        guard let model else { return }
        clock = PlaybackControls.read(session: model.session, source: model.source)
        let position = second(model.live ? start : target ?? clock?.position ?? 0)
        let length = second(model.live ? end : end - (target ?? clock?.position ?? 0))
        if position != lastElapsed {
            lastElapsed = position
            elapsed.text = (model.live ? model.livePrefix : "") + label(Double(position))
            accessibilityValue = elapsed.text
        }
        if length != lastDuration {
            lastDuration = length
            duration.text = model.live ? label(end) + " · " + model.liveLabel : end > 0 ? "-" + time(length) : ""
        }
        let rate = clock?.speed ?? 0
        let finishAt = !model.live && end > 0 && rate > 0
            ? Int((Date().timeIntervalSince1970 + max(0, end - (target ?? clock?.position ?? 0)) / rate) / 60) : -1
        if finishAt != finishMinute {
            finishMinute = finishAt
            finish.text = finishAt < 0 ? nil : model.endsAt.replacingOccurrences(of: "{time}",
                with: wallClock.string(from: Date(timeIntervalSince1970: Double(finishAt) * 60)))
        }
        placeTimeline()
    }

    private func endpoint(_ seconds: Double) -> CGFloat {
        let length = end - start
        let fraction = length > 0 ? min(1, max(0, (seconds - start) / length)) : 0
        return bounds.width * (effectiveUserInterfaceLayoutDirection == .rightToLeft ? 1 - fraction : fraction)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeTimeline()
    }

    private func placeTimeline(layoutLabels: Bool = true) {
        guard let model, let clock else { return }
        let selected = isFocused || target != nil
        let bar = selected ? model.focusThickness : model.barThickness
        let center = model.trackHeight / 2
        let head = endpoint(target ?? clock.position)
        let start = endpoint(clock.bufferStart)
        let end = endpoint(clock.bufferEnd)
        let origin = endpoint(self.start)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        track.frame = CGRect(x: 0, y: center - bar / 2, width: bounds.width, height: bar)
        track.cornerRadius = bar / 2
        buffered.frame = CGRect(x: min(start, end), y: track.frame.minY, width: abs(end - start), height: bar)
        played.frame = CGRect(x: min(origin, head), y: track.frame.minY, width: abs(head - origin), height: bar)
        played.backgroundColor = selected || model.live ? activeInk : normalInk
        let geometry = MarkLayout(width: bounds.width, start: self.start, end: self.end, height: bar,
                                  rtl: effectiveUserInterfaceLayoutDirection == .rightToLeft)
        if geometry != markLayout {
            markLayout = geometry
            if let lanes = segmentLayer.sublayers {
                for (index, lane) in lanes.enumerated() {
                    let segment = model.segments[index]
                    let left = endpoint(segment.start)
                    let right = endpoint(segment.end)
                    lane.frame = CGRect(x: min(left, right), y: track.frame.maxY, width: abs(right - left), height: 1)
                }
            }
            if let layers = markers.sublayers {
                for (index, mark) in layers.enumerated() {
                    mark.frame = CGRect(x: endpoint(model.marks[index]), y: track.frame.minY, width: 1, height: bar)
                }
            }
        }
        let radius = model.thumbRadius
        thumb.frame = CGRect(x: head - radius, y: center - radius, width: 2 * radius, height: 2 * radius)
        thumb.cornerRadius = radius
        let haloRadius = radius + model.focusThickness
        halo.frame = CGRect(x: head - haloRadius, y: center - haloRadius, width: haloRadius * 2, height: haloRadius * 2)
        halo.cornerRadius = haloRadius
        halo.isHidden = !selected
        let edge = endpoint(self.end)
        let dotRadius = radius * 0.6
        liveDot.frame = CGRect(x: edge - dotRadius, y: center - dotRadius, width: dotRadius * 2, height: dotRadius * 2)
        liveDot.cornerRadius = dotRadius
        liveDot.isHidden = !model.live
        previewLabel.isHidden = target == nil
        if target != nil {
            let labelWidth = min(bounds.width, previewLabel.intrinsicContentSize.width + 12)
            let labelX = min(max(0, head - labelWidth / 2), bounds.width - labelWidth)
            previewLabel.frame = CGRect(x: labelX, y: center - radius - 4 - model.labelHeight, width: labelWidth, height: model.labelHeight)
            preview.position(head: head, above: previewLabel.frame.minY, width: min(bounds.width, model.previewWidth), available: bounds.width)
        }
        CATransaction.commit()
        guard layoutLabels else { return }
        let leftWidth = min(bounds.width / 2, elapsed.intrinsicContentSize.width)
        let rightWidth = min(bounds.width / 2, duration.intrinsicContentSize.width)
        let finishWidth = max(0, finish.intrinsicContentSize.width)
        let rtl = geometry.rtl
        elapsed.frame = CGRect(x: rtl ? bounds.width - leftWidth : 0, y: model.trackHeight,
                               width: leftWidth, height: model.labelHeight)
        duration.frame = CGRect(x: rtl ? 0 : bounds.width - rightWidth, y: model.trackHeight,
                                width: rightWidth, height: model.labelHeight)
        let gap: CGFloat = 4
        finish.isHidden = finish.text == nil || leftWidth + rightWidth + finishWidth + 3 * gap > bounds.width
        finish.frame = CGRect(x: rtl ? rightWidth + gap : bounds.width - rightWidth - finishWidth - gap,
                              y: model.trackHeight, width: finishWidth, height: model.labelHeight)
    }

    private func step(_ direction: Double) {
        guard let model, let clock, end > start else { return }
        let amount = direction > 0 ? model.forward : -model.back
        choice.step()
        showTarget(min(end, max(start, (target ?? clock.position) + amount)))
        if choice.release() == .commit { scheduleCommit() }
        refresh()
    }

    private func scheduleCommit() {
        settle?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.commit() }
        settle = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65, execute: work)
    }

    func submitPreview(_ payload: String) {
        let request = previewRequest
        guard let model else { return }
        preview.decode(payload, width: model.previewWidth * (window?.screen.scale ?? 1)) { [weak self] frame in
            guard let self, let current = self.model, self.target != nil, self.previewRequest == request,
                  frame.request == request, frame.session == current.session, frame.source == current.source else { return false }
            return true
        }
    }

    private func showTarget(_ seconds: Double) {
        target = seconds
        previewLabel.text = label(seconds)
        preview.clear()
        previewDelay?.cancel()
        previewRequest += 1
        if let model, model.live {
            // Live has no thumbnail request. Use the preview lifecycle to keep
            // the controls visible from the first movement until commit or cancel.
            if !requestedPreview {
                requestedPreview = true
                onPreview(["request": previewRequest, "seconds": seconds, "session": model.session, "source": model.source])
            }
            return
        }
        schedulePreview()
    }

    private func schedulePreview() {
        #if os(tvOS)
        guard hold == nil else { return }
        #endif
        guard let model, !model.live, let seconds = target else { return }
        previewDelay?.cancel()
        let request = previewRequest
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.target != nil, self.previewRequest == request else { return }
            self.requestedPreview = true
            self.onPreview(["request": request, "seconds": seconds, "session": model.session, "source": model.source])
        }
        previewDelay = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
    }

    private func label(_ seconds: Double) -> String {
        if let model, model.live {
            return wallClock.string(from: Date(timeIntervalSince1970: model.wallOffset + seconds))
        }
        return time(second(seconds))
    }

    private func commit() {
        let seconds = target
        let reason = choice.reason
        cancel()
        if let model, let seconds, abs(seconds - (clock?.position ?? 0)) > 0.01 {
            let handled = !model.live && PlaybackControls.perform(session: model.session, source: model.source, action: "seek", seconds: seconds)
            onCommit(["session": model.session, "source": model.source, "seconds": seconds, "handled": handled, "reason": reason])
        }
        refresh()
    }

    private func cancel() {
        settle?.cancel()
        settle = nil
        target = nil
        previewDelay?.cancel()
        previewDelay = nil
        preview.clear()
        if requestedPreview {
            requestedPreview = false
            previewRequest += 1
            if let model {
                onPreview(["request": previewRequest, "session": model.session, "source": model.source])
            }
        }
        #if os(tvOS)
        stopRemoteHold()
        #endif
        choice = ScrubChoice()
    }

    override func accessibilityIncrement() { step(1); commit() }
    override func accessibilityDecrement() { step(-1); commit() }

    #if os(tvOS)
    override var canBecomeFocused: Bool { active && model != nil }

    func setNextUp(_ value: Int?) {
        nextUp = value
        updateUpGuide()
    }

    private func updateUpGuide() {
        let destination = isFocused ? nextUp.flatMap { hostContext?.findView(withTag: $0, ofType: UIView.self) } : nil
        upGuide.preferredFocusEnvironments = destination.map { [$0] } ?? []
        upGuide.isEnabled = destination != nil
    }

    private func claimFocus() {
        guard preferredPending, !ControlsFocus.waits(for: self, claim: { [weak self] in self?.claimFocus() }) else { return }
        requestPlaybackFocus()
    }

    func requestPlaybackFocus() {
        guard active, model != nil, window != nil else { return }
        ControlsFocus.request(self)
    }

    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        updateUpGuide()
        if context.nextFocusedView === self {
            preferredPending = false
            reportFocus(true)
        } else if context.previouslyFocusedView === self {
            if choice.leave(holding: hold != nil) == .cancel { cancel() } else if target != nil { commit() }
            reportFocus(false)
        }
        refresh()
    }

    private func reportFocus(_ focused: Bool) {
        if let layer = NativeControlsLayer.containing(self) { layer.moved("player-scrub", focused: focused) }
        else { onTimelineFocus(["focused": focused]) }
    }

    override func shouldUpdateFocus(in context: UIFocusUpdateContext) -> Bool {
        if context.previouslyFocusedView === self &&
            (context.focusHeading.contains(.left) || context.focusHeading.contains(.right)) { return false }
        return super.shouldUpdateFocus(in: context)
    }

    private var hold: CADisplayLink?
    private var holdPress: UIPress.PressType?
    /// UIKit keeps this object up to date after the press was taken from this view, and reuses it for a later one.
    private var heldPress: (press: UIPress, began: TimeInterval)?
    private var holdRecognized = false
    private var cancelledStep: (type: UIPress.PressType, at: CFTimeInterval)?
    private var holdDirection = 0.0
    private var holdStart = 0.0
    private var holdFrame = 0.0

    private func remoteStep(_ direction: Double, press: UIPress) {
        guard holdPress != press.type else { return }
        heldPress = (press, press.timestamp)
        startRemoteHold(direction, type: press.type, timestamp: press.timestamp)
    }

    /// Siri, Control Center or the system took the remote: the release of a held key may never come.
    @objc private func interrupted() {
        guard hold != nil else { return }
        cancel()
        refresh()
    }

    @objc private func remoteHoldEvent(_ note: Notification) {
        guard let event = note.object as? [String: Any], let key = event["eventType"] as? String,
              let action = event["eventKeyAction"] as? Int, key == "longLeft" || key == "longRight" else { return }
        let type: UIPress.PressType = key == "longLeft" ? .leftArrow : .rightArrow
        if action == 0 {
            guard isFocused, active, window != nil else { return }
            if holdPress != type {
                // The long press takes the press away from this view just before it reports itself:
                // the same press goes on, with the step it has already made.
                let goesOn = target != nil && cancelledStep.map { $0.type == type && CACurrentMediaTime() - $0.at < 0.25 } == true
                if !goesOn { heldPress = nil }
                startRemoteHold(type == .leftArrow ? -1 : 1, type: type, timestamp: CACurrentMediaTime(), steps: !goesOn)
            }
            holdRecognized = true
        } else if holdPress == type, holdRecognized {
            finishRemoteHold()
        }
    }

    private func startRemoteHold(_ direction: Double, type: UIPress.PressType, timestamp: CFTimeInterval, steps: Bool = true) {
        stopRemoteHold()
        cancelledStep = nil
        let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
        holdDirection = rtl ? -direction : direction
        holdPress = type
        holdStart = CACurrentMediaTime()
        holdFrame = holdStart
        pendingKey = timestamp
        let link = CADisplayLink(target: self, selector: #selector(advanceRemoteHold(_:)))
        hold = link
        if steps { step(holdDirection) }
        settle?.cancel()
        settle = nil
        link.add(to: .main, forMode: .common)
    }

    @objc private func advanceRemoteHold(_ link: CADisplayLink) {
        guard isFocused, active, window != nil, let model, let position = target else {
            finishRemoteHold()
            return
        }
        if let heldPress, heldPress.press.phase == .ended || heldPress.press.timestamp > heldPress.began && heldPress.press.phase == .began {
            finishRemoteHold()
            return
        }
        let now = link.timestamp
        let held = now - holdStart
        let elapsed = now - holdFrame
        holdFrame = now
        guard holdRecognized || remoteHoldRuns(held) else { return }
        let delta = holdDirection > 0 ? model.forward : -model.back
        let next = scrubTravel(position: position, start: start, end: end, step: delta, held: held, elapsed: elapsed)
        guard position != next else { return }
        target = next
        if choice.run(to: next, start: start, live: model.live) { waitForSelect() }
        if second(position) != second(next) { previewLabel.text = label(next) }
        placeTimeline(layoutLabels: false)
    }

    /// The thumb ran to the oldest moment: it stands there for a while and goes back unless Select takes it.
    private func waitForSelect() {
        stopRemoteHold()
        settle?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.cancel()
            self?.refresh()
        }
        settle = work
        DispatchQueue.main.asyncAfter(deadline: .now() + ScrubChoice.wait, execute: work)
    }

    private func stopRemoteHold() {
        hold?.invalidate()
        hold = nil
        holdPress = nil
        holdRecognized = false
    }

    private func finishRemoteHold() {
        stopRemoteHold()
        schedulePreview()
        guard target != nil else { return }
        if choice.release() == .commit { scheduleCommit() } else if choice.fleeting { waitForSelect() }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        guard let press = presses.first, isFocused, active else { super.pressesBegan(presses, with: event); return }
        switch press.type {
        case .leftArrow: remoteStep(-1, press: press)
        case .rightArrow: remoteStep(1, press: press)
        case .select: break
        default: super.pressesBegan(presses, with: event)
        }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        switch presses.first?.type {
        case .leftArrow, .rightArrow:
            if presses.first?.type == holdPress, !holdRecognized { finishRemoteHold() }
        case .select:
            pendingKey = presses.first?.timestamp
            if target != nil {
                if choice.select() == .cancel { cancel(); refresh() } else { commit() }
            } else if let clock { choice.grab(); showTarget(clock.position); refresh() }
        default: super.pressesEnded(presses, with: event)
        }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        // The app's own remote recognizers claim every click as they recognize it, and UIKit then
        // cancels the press here. Its step stands: it ends like a press that was let go.
        if !holdRecognized, let type = holdPress, presses.contains(where: { $0.type == type }) {
            finishRemoteHold()
            cancelledStep = (type, CACurrentMediaTime())
        }
        super.pressesCancelled(presses, with: event)
    }
    #else
    private func claimFocus() {}
    func requestPlaybackFocus() {}

    private func drag(_ touches: Set<UITouch>, finish: Bool) {
        choice.step()
        guard active, let x = touches.first?.location(in: self).x, bounds.width > 0,
              end > start else { return }
        let fraction = min(1, max(0, x / bounds.width))
        showTarget(start + (end - start) * (effectiveUserInterfaceLayoutDirection == .rightToLeft ? 1 - fraction : fraction))
        if finish { commit() }
        else if model?.live == true { placeTimeline(layoutLabels: false) }
        else { refresh() }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) { drag(touches, finish: false) }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) { drag(touches, finish: false) }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { drag(touches, finish: true) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { cancel(); refresh() }
    #endif

    private func updateDisplayLink() {
        displayLink?.invalidate()
        displayLink = nil
        if diagnostics, active, window != nil {
            let link = CADisplayLink(target: self, selector: #selector(diagnosticFrame(_:)))
            link.add(to: .main, forMode: .common)
            displayLink = link
        }
    }

    @objc private func diagnosticFrame(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        if let pendingKey {
            print("Vela native controls key \(Int(pendingKey * 1000)) drawn \(Int(now * 1000))")
            self.pendingKey = nil
        }
        if frameStart == 0 { frameStart = now }
        if lastFrame > 0 { worstFrame = max(worstFrame, now - lastFrame) }
        frameCount += 1
        lastFrame = now
        if now - frameStart >= 1 {
            print("Vela native controls frames \(frameCount) worst \(Int(worstFrame * 1000))ms")
            frameStart = now
            frameCount = 0
            worstFrame = 0
        }
    }

    private func second(_ value: Double) -> Int { value.isFinite ? Int(min(100_000_000, max(0, value))) : 0 }

    private func time(_ total: Int) -> String {
        let minutes = total / 60
        if minutes < 60 { return String(format: "%d:%02d", minutes, total % 60) }
        return String(format: "%d:%02d:%02d", minutes / 60, minutes % 60, total % 60)
    }
}
