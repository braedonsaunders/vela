#if os(iOS)
import Foundation
import GameController

/// Forward one physical controller using the W3C standard gamepad positions.
final class StandardInputForwarder {
    private let emit: ([String: Any]) -> Void
    private let menu: () -> Void
    private var profile: GCExtendedGamepad?
    private var previous: GCExtendedGamepadValueChangedHandler?
    private var observers: [NSObjectProtocol] = []
    private var buttons = [Bool](repeating: false, count: 16)
    private var axes = [Int](repeating: 0, count: 4)
    private var menuPressed = false
    var active = false {
        didSet { if oldValue && !active { reset() } }
    }

    init(emit: @escaping ([String: Any]) -> Void, menu: @escaping () -> Void) {
        self.emit = emit
        self.menu = menu
        let center = NotificationCenter.default
        observers = [Notification.Name.GCControllerDidConnect, .GCControllerDidDisconnect].map { name in
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.select() }
        }
        select()
    }

    private func select() {
        let next = GCController.controllers().compactMap(\.extendedGamepad).first
        if next === profile { return }
        restore()
        guard let next else { return }
        profile = next
        previous = next.valueChangedHandler
        next.valueChangedHandler = { [weak self, weak next] _, _ in
            DispatchQueue.main.async {
                if let self, let next, self.profile === next { self.update(next) }
            }
        }
    }

    private func restore() {
        profile?.valueChangedHandler = previous
        profile = nil
        previous = nil
        menuPressed = false
        if active { reset() }
    }

    private func reset() {
        buttons = [Bool](repeating: false, count: 16)
        axes = [Int](repeating: 0, count: 4)
        emit(["type": "reset", "slot": 1])
    }

    private func update(_ controller: GCExtendedGamepad) {
        let pressed = controller.buttonHome?.isPressed == true
        if pressed && !menuPressed { menu() }
        menuPressed = pressed
        guard active else { return }
        let digital: [GCControllerButtonInput?] = [
            controller.buttonA, controller.buttonB, controller.buttonX, controller.buttonY,
            controller.leftShoulder, controller.rightShoulder, controller.leftTrigger, controller.rightTrigger,
            controller.buttonOptions, controller.buttonMenu, controller.leftThumbstickButton, controller.rightThumbstickButton,
            controller.dpad.up, controller.dpad.down, controller.dpad.left, controller.dpad.right,
        ]
        for (index, button) in digital.enumerated() {
            let down = button?.isPressed == true
            if buttons[index] == down { continue }
            buttons[index] = down
            emit(["type": "standardButton", "slot": 1, "index": index, "down": down])
        }
        let positions = [controller.leftThumbstick.xAxis.value, -controller.leftThumbstick.yAxis.value,
                         controller.rightThumbstick.xAxis.value, -controller.rightThumbstick.yAxis.value]
        let axisNames = ["lx", "ly", "rx", "ry"]
        for (axis, strength) in positions.enumerated() {
            let value = abs(strength) >= 0.18 ? Int((min(1, max(-1, strength)) * 1000).rounded()) : 0
            if axes[axis] == value { continue }
            axes[axis] = value
            emit(["type": "axis", "slot": 1, "axis": axisNames[axis], "value": Double(value) / 1000])
        }
    }

    func close() {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        restore()
    }
}
#endif
