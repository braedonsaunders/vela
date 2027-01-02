import ExpoModulesCore
import UIKit

final class NativeControlsButton: ExpoView, PlaybackControlsFocusTarget {
    let onControlFocus = EventDispatcher()
    let onControlPress = EventDispatcher()
    private static let decoder = DispatchQueue(label: "app.ether.vela.controls.button", qos: .userInitiated)
    private var request = 0
    private var generation = -1
    private var model: Model?
    private var preferred = false
    private var preferredPending = false
    private let face = CALayer()
    private let outline = CALayer()
    private var tooltipView: UILabel?
    private var tooltipDelay: DispatchWorkItem?
    var diagnostics = false
    #if os(tvOS)
    private var stepDown: ControlsFocusStep?
    #endif

    private struct Model: Decodable {
        struct Toggle: Decodable {
            let session: String
            let source: Int
        }

        /// Fills its whole box, with its contents as they are and the outline inside the edge.
        struct Card: Decodable {
            let fill: UInt32
            let focus: UInt32
        }

        let card: Card?
        let id: String
        let toggle: Toggle?
        let label: String
        let ink: UInt32
        let accent: UInt32
        let hover: UInt32
        let popover: UInt32
        let tooltip: Bool
        let tooltipFont: String?
        let tooltipSize: CGFloat
        let radius: CGFloat
        let face: CGFloat
        let outlineWidth: CGFloat
        let outlineOffset: CGFloat
        let filled: Bool
        let selected: Bool
        let disabled: Bool
        let tv: Bool
        let still: Bool
    }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        // Fabric can mount the glyph at subview index zero after these layers.
        // Keep the opaque face behind that content in either mount order.
        face.zPosition = -1
        layer.insertSublayer(face, at: 0)
        layer.insertSublayer(outline, above: face)
        #if os(tvOS)
        stepDown = ControlsFocusStep(.below, of: self, host: appContext)
        #endif
        isAccessibilityElement = true
        accessibilityTraits = .button
        #if os(iOS)
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(activate)))
        #endif
    }

    func submit(_ payload: String) {
        request += 1
        let submitted = request
        Self.decoder.async { [weak self] in
            let decoder = JSONDecoder()
            guard let envelope = try? decoder.decode(ControlsEnvelope.self, from: Data(payload.utf8)),
                  let next = try? decoder.decode(Model.self, from: Data(envelope.body.utf8)) else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.request == submitted, envelope.generation > self.generation else { return }
                self.generation = envelope.generation
                self.model = next
                self.accessibilityIdentifier = next.id
                self.accessibilityLabel = next.label
                self.accessibilityTraits = [.button, next.disabled ? .notEnabled : [], next.selected ? .selected : []]
                self.isUserInteractionEnabled = !next.disabled
                self.alpha = next.disabled ? 0.35 : 1
                self.paintFocus()
                self.claimPreferred()
            }
        }
    }

    func prefer(_ value: Bool) {
        guard preferred != value else { return }
        preferred = value
        preferredPending = value
        claimPreferred()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { hideTooltip() }
        claimPreferred()
    }

    private func claimPreferred() {
        guard preferredPending, model != nil else { return }
        #if os(tvOS)
        if ControlsFocus.waits(for: self, claim: { [weak self] in self?.claimPreferred() }) { return }
        #endif
        focusControl()
        if isFocused { preferredPending = false }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        paintFocus()
    }

    private func paintFocus() {
        guard let model else { return }
        if let card = model.card {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            face.frame = bounds
            face.cornerRadius = min(model.radius, bounds.height / 2)
            face.backgroundColor = ControlsModel.color(isFocused ? card.focus : card.fill).cgColor
            outline.frame = bounds
            outline.cornerRadius = face.cornerRadius
            outline.borderWidth = isFocused ? model.outlineWidth : 0
            outline.borderColor = ControlsModel.color(model.accent).cgColor
            CATransaction.commit()
            return
        }
        let filled = model.filled || model.tv && isFocused
        let width = bounds.width > bounds.height ? bounds.width : model.face
        let radius = min(model.radius, model.face / 2)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        face.frame = CGRect(x: (bounds.width - width) / 2, y: (bounds.height - model.face) / 2, width: width, height: model.face)
        face.cornerRadius = radius
        face.backgroundColor = (filled ? ControlsModel.color(model.ink) : model.selected ? ControlsModel.color(model.hover) : .clear).cgColor
        outline.frame = face.frame.insetBy(dx: -model.outlineOffset, dy: -model.outlineOffset)
        outline.cornerRadius = radius
        outline.borderWidth = isFocused ? model.outlineWidth : 0
        outline.borderColor = ControlsModel.color(model.accent).cgColor
        CATransaction.commit()
        let faces = subviews.count == 1 ? subviews[0].subviews : subviews
        if faces.count >= 2 {
            faces[0].alpha = filled ? 0 : 1
            faces[1].alpha = filled ? 1 : 0
        }
        transform = model.tv && isFocused && !model.still ? CGAffineTransform(scaleX: 1.1, y: 1.1) : .identity
    }

    private func scheduleTooltip() {
        hideTooltip()
        guard let model, model.tv, model.tooltip, isFocused else { return }
        let work = DispatchWorkItem { [weak self] in self?.showTooltip() }
        tooltipDelay = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
    }

    private func showTooltip() {
        guard isFocused, let model, let layer = NativeControlsLayer.containing(self), layer.bounds.width > 0 else { return }
        let tip = UILabel()
        tip.text = model.label
        tip.textColor = ControlsModel.color(model.ink)
        tip.backgroundColor = ControlsModel.color(model.popover)
        tip.font = UIFontMetrics.default.scaledFont(for:
            model.tooltipFont.flatMap { UIFont(name: $0, size: model.tooltipSize) } ?? .systemFont(ofSize: model.tooltipSize))
        tip.textAlignment = .center
        tip.isUserInteractionEnabled = false
        tip.isAccessibilityElement = false
        tip.clipsToBounds = true
        let anchor = convert(bounds, to: layer)
        let width = min(layer.bounds.width, 280, tip.intrinsicContentSize.width + 16)
        let height = tip.intrinsicContentSize.height + 8
        tip.layer.cornerRadius = min(model.radius, height / 2)
        let x = min(max(0, anchor.midX - width / 2), layer.bounds.width - width)
        let y = anchor.minY >= height + 6 ? anchor.minY - height - 6 : anchor.maxY + 6
        tip.frame = CGRect(x: x, y: y, width: width, height: height)
        layer.addSubview(tip)
        tooltipView = tip
    }

    private func hideTooltip() {
        tooltipDelay?.cancel()
        tooltipDelay = nil
        tooltipView?.removeFromSuperview()
        tooltipView = nil
    }

    func requestPlaybackFocus() { focusControl() }

    @objc func activate() {
        guard let model, !model.disabled else { return }
        hideTooltip()
        if let toggle = model.toggle, let clock = PlaybackControls.read(session: toggle.session, source: toggle.source),
           PlaybackControls.perform(session: toggle.session, source: toggle.source, action: clock.running ? "pause" : "play") {
            onControlPress(["id": model.id, "paused": clock.running])
            return
        }
        onControlPress(["id": model.id])
    }

    override func accessibilityActivate() -> Bool {
        guard model?.disabled == false else { return false }
        activate()
        return true
    }

    #if os(tvOS)
    override var canBecomeFocused: Bool { model?.disabled == false }

    func setNextDown(_ value: Int?) { stepDown?.lead(to: value) }

    func focusControl() {
        guard canBecomeFocused, window != nil else { return }
        ControlsFocus.request(self)
    }

    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        stepDown?.update()
        if context.nextFocusedView === self {
            preferredPending = false
            reportFocus(true)
            scheduleTooltip()
        } else if context.previouslyFocusedView === self {
            hideTooltip()
            reportFocus(false)
        }
        paintFocus()
    }

    private func reportFocus(_ focused: Bool) {
        if let id = model?.id, let layer = NativeControlsLayer.containing(self) { layer.moved(id, focused: focused) }
        else { onControlFocus(["focused": focused]) }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.first?.type != .select { super.pressesBegan(presses, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.first?.type == .select {
            if NativeControlsLayer.containing(self) == nil { activate() }
        } else { super.pressesEnded(presses, with: event) }
    }
    #else
    func focusControl() {}
    #endif
}
