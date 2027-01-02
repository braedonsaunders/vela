package app.ether.vela.controls

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class VelaControlsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VelaControls")
    View(NativePlayerControls::class) {
      Events("onTimelineFocus", "onPreview", "onCommit")
      Prop("payload") { view: NativePlayerControls, value: String -> view.submit(value) }
      Prop("enabled") { view: NativePlayerControls, value: Boolean -> view.setControlsEnabled(value) }
      Prop("ticking") { view: NativePlayerControls, value: Boolean -> view.setTicking(value) }
      Prop("preferred") { view: NativePlayerControls, value: Boolean -> view.preferTimeline(value) }
      Prop("diagnostics") { view: NativePlayerControls, value: Boolean -> view.diagnostics = value }
      Prop("preview") { view: NativePlayerControls, value: String -> view.submitPreview(value) }
      Prop("nextUp") { view: NativePlayerControls, value: Int? -> view.nextFocusUpId = value ?: -1 }
    }
    View(NativeControlsLayer::class) {
      Events("onControlMove")
      Prop("shown") { view: NativeControlsLayer, value: Boolean -> view.show(value) }
      Prop("armed") { view: NativeControlsLayer, value: Boolean -> view.arm(value) }
      Prop("quietKeys") { view: NativeControlsLayer, value: List<String>? -> view.quietKeys = value ?: emptyList() }
      Prop("still") { view: NativeControlsLayer, value: Boolean -> view.still = value }
      Prop("diagnostics") { view: NativeControlsLayer, value: Boolean -> view.diagnostics = value }
    }
    View(NativeControlsVolume::class) {
      Events("onVolume")
      Prop("level") { view: NativeControlsVolume, value: Float -> view.applyLevel(value) }
      Prop("label") { view: NativeControlsVolume, value: String -> view.contentDescription = value }
      Prop("track") { view: NativeControlsVolume, value: Float ->
        view.track = value
        view.invalidate()
      }
      Prop("knob") { view: NativeControlsVolume, value: Float ->
        view.knob = value
        view.invalidate()
      }
      Prop("trackColor") { view: NativeControlsVolume, value: Int ->
        view.trackColor = value
        view.invalidate()
      }
      Prop("ink") { view: NativeControlsVolume, value: Int ->
        view.ink = value
        view.invalidate()
      }
    }
    View(NativeControlsButton::class) {
      Events("onControlFocus", "onControlPress")
      Prop("payload") { view: NativeControlsButton, value: String -> view.submit(value) }
      Prop("preferred") { view: NativeControlsButton, value: Boolean -> view.prefer(value) }
      Prop("diagnostics") { view: NativeControlsButton, value: Boolean -> view.diagnostics = value }
      Prop("nextForward") { view: NativeControlsButton, value: Int? -> view.nextFocusForwardId = value ?: -1 }
      Prop("nextDown") { view: NativeControlsButton, value: Int? -> view.nextFocusDownId = value ?: -1 }
      AsyncFunction("focusControl") { view: NativeControlsButton -> view.focusControl() }
    }
  }
}
