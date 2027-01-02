import ExpoModulesCore
import UIKit

public final class VelaControlsModule: Module {
    public func definition() -> ModuleDefinition {
        Name("VelaControls")
        View(NativePlayerControls.self) {
            Events("onTimelineFocus", "onPreview", "onCommit")
            Prop("payload") { (view: NativePlayerControls, value: String) in view.submit(value) }
            Prop("enabled") { (view: NativePlayerControls, value: Bool) in view.setControlsEnabled(value) }
            Prop("ticking") { (view: NativePlayerControls, value: Bool) in view.setTicking(value) }
            Prop("preferred") { (view: NativePlayerControls, value: Bool) in view.preferTimeline(value) }
            #if os(tvOS)
            Prop("nextUp") { (view: NativePlayerControls, value: Int?) in view.setNextUp(value) }
            #endif
            Prop("preview") { (view: NativePlayerControls, value: String) in view.submitPreview(value) }
            Prop("diagnostics") { (view: NativePlayerControls, value: Bool) in view.diagnostics = value }
        }
        View(NativeControlsLayer.self) {
            Events("onControlMove")
            Prop("shown") { (view: NativeControlsLayer, value: Bool) in view.show(value) }
            Prop("armed") { (view: NativeControlsLayer, value: Bool) in view.armed = value }
            Prop("quietKeys") { (view: NativeControlsLayer, value: [String]?) in view.quietKeys = value ?? [] }
            Prop("still") { (view: NativeControlsLayer, value: Bool) in view.still = value }
            Prop("diagnostics") { (view: NativeControlsLayer, value: Bool) in view.diagnostics = value }
        }
        View(NativeControlsVolume.self) {
            Events("onVolume")
            Prop("level") { (view: NativeControlsVolume, value: Double) in view.applyLevel(value) }
            Prop("label") { (view: NativeControlsVolume, value: String) in view.accessibilityLabel = value }
            Prop("track") { (view: NativeControlsVolume, value: Double) in view.track = CGFloat(value) }
            Prop("knob") { (view: NativeControlsVolume, value: Double) in view.knob = CGFloat(value) }
            Prop("trackColor") { (view: NativeControlsVolume, value: Int) in view.applyTrackColor(UInt32(truncatingIfNeeded: value)) }
            Prop("ink") { (view: NativeControlsVolume, value: Int) in view.applyInk(UInt32(truncatingIfNeeded: value)) }
        }
        View(NativeControlsButton.self) {
            Events("onControlFocus", "onControlPress")
            Prop("payload") { (view: NativeControlsButton, value: String) in view.submit(value) }
            Prop("preferred") { (view: NativeControlsButton, value: Bool) in view.prefer(value) }
            Prop("diagnostics") { (view: NativeControlsButton, value: Bool) in view.diagnostics = value }
            #if os(tvOS)
            Prop("nextDown") { (view: NativeControlsButton, value: Int?) in view.setNextDown(value) }
            #endif
            AsyncFunction("focusControl") { (view: NativeControlsButton) in view.focusControl() }
        }
    }
}
