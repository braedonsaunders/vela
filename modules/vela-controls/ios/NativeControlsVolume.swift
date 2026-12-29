import ExpoModulesCore
import UIKit

final class NativeControlsVolume: ExpoView {
    let onVolume = EventDispatcher()
    private let rail = CALayer()
    private let fill = CALayer()
    private let thumb = CALayer()
    private var level = 0.0
    private var drag: Double?
    private var lastSent = 0.0
    var track: CGFloat = 0 { didSet { setNeedsLayout() } }
    var knob: CGFloat = 0 { didSet { setNeedsLayout() } }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        for child in [rail, fill, thumb] { layer.addSublayer(child) }
        isAccessibilityElement = true
        accessibilityTraits = .adjustable
    }

    func applyLevel(_ next: Double) {
        level = min(1, max(0, next))
        if drag == nil { place() }
    }

    func applyInk(_ color: UInt32) {
        let rgba = ControlsModel.color(color).cgColor
        fill.backgroundColor = rgba
        thumb.backgroundColor = rgba
    }

    func applyTrackColor(_ color: UInt32) { rail.backgroundColor = ControlsModel.color(color).cgColor }

    override func layoutSubviews() {
        super.layoutSubviews()
        place()
    }

    private func place() {
        let value = drag ?? level
        let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
        let x = bounds.width * (rtl ? 1 - value : value)
        let y = (bounds.height - track) / 2
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        rail.frame = CGRect(x: 0, y: y, width: bounds.width, height: track)
        rail.cornerRadius = track / 2
        fill.frame = CGRect(x: rtl ? x : 0, y: y, width: rtl ? bounds.width - x : x, height: track)
        fill.cornerRadius = track / 2
        thumb.frame = CGRect(x: x - knob / 2, y: (bounds.height - knob) / 2, width: knob, height: knob)
        thumb.cornerRadius = knob / 2
        CATransaction.commit()
    }

    override var accessibilityValue: String? {
        get { (drag ?? level).formatted(.percent.precision(.fractionLength(0))) }
        set {}
    }

    override func accessibilityIncrement() { adjust(0.1) }
    override func accessibilityDecrement() { adjust(-0.1) }

    private func adjust(_ delta: Double) {
        applyLevel(level + delta)
        emit(level, "end")
    }

    private func emit(_ value: Double, _ phase: String) { onVolume(["value": value, "phase": phase]) }

    #if os(iOS)
    private func target(_ touches: Set<UITouch>) -> Double? {
        guard let point = touches.first?.location(in: self), bounds.width > 0 else { return nil }
        let fraction = min(1, max(0, point.x / bounds.width))
        return effectiveUserInterfaceLayoutDirection == .rightToLeft ? 1 - fraction : fraction
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let next = target(touches) else { return }
        drag = next
        lastSent = event?.timestamp ?? 0
        place()
        emit(next, "begin")
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard drag != nil, let next = target(touches) else { return }
        drag = next
        place()
        let stamp = event?.timestamp ?? 0
        if stamp - lastSent >= 0.1 {
            lastSent = stamp
            emit(next, "move")
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard drag != nil else { return }
        let next = target(touches) ?? level
        drag = nil
        applyLevel(next)
        emit(next, "end")
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        drag = nil
        place()
        emit(level, "cancel")
    }
    #endif
}
