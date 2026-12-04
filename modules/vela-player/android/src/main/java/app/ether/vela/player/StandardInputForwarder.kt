package app.ether.vela.player

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Window
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/** Read gamepad events ahead of focused TV buttons, leaving ordinary remote events with RN. */
internal class StandardInputForwarder(
  private val window: Window,
  private val input: (JSONObject) -> Unit,
  private val menu: () -> Unit,
) : AutoCloseable {
  private val previous = window.callback
  private val pressed = BooleanArray(17)
  private val axes = IntArray(4)
  var active = false
    set(value) {
      if (field && !value) reset()
      field = value
    }

  private val callback = object : Window.Callback by previous {
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      if (event.keyCode == KeyEvent.KEYCODE_MENU || event.keyCode == KeyEvent.KEYCODE_BUTTON_MODE) {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) menu()
        return true
      }
      val device = event.device
      if (!active || device == null || (!device.supportsSource(InputDevice.SOURCE_GAMEPAD) && !device.supportsSource(InputDevice.SOURCE_JOYSTICK))) {
        return previous.dispatchKeyEvent(event)
      }
      val button = buttons[event.keyCode] ?: return previous.dispatchKeyEvent(event)
      when (event.action) {
        KeyEvent.ACTION_DOWN -> setButton(button, true)
        KeyEvent.ACTION_UP -> setButton(button, false)
      }
      return true
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
      if (!active || !event.isFromSource(InputDevice.SOURCE_JOYSTICK) || event.action != MotionEvent.ACTION_MOVE) {
        return previous.dispatchGenericMotionEvent(event)
      }
      analog(0, event.getAxisValue(MotionEvent.AXIS_X))
      analog(1, event.getAxisValue(MotionEvent.AXIS_Y))
      val hasRightStick = event.device?.getMotionRange(MotionEvent.AXIS_Z, event.source) != null
      analog(2, event.getAxisValue(if (hasRightStick) MotionEvent.AXIS_Z else MotionEvent.AXIS_RX))
      analog(3, event.getAxisValue(if (hasRightStick) MotionEvent.AXIS_RZ else MotionEvent.AXIS_RY))
      return true
    }
  }

  init { window.callback = callback }

  private fun analog(index: Int, amount: Float) {
    val value = if (amount.isFinite() && abs(amount) >= 0.18f) (amount.coerceIn(-1f, 1f) * 1000).roundToInt() else 0
    if (axes[index] == value) return
    axes[index] = value
    input(JSONObject().put("type", "axis").put("slot", 1).put("axis", axisNames[index]).put("value", value / 1000.0))
  }

  private fun setButton(index: Int, down: Boolean) {
    if (pressed[index] == down) return
    pressed[index] = down
    input(JSONObject().put("type", "standardButton").put("slot", 1).put("index", index).put("down", down))
  }

  private fun reset() {
    pressed.fill(false)
    axes.fill(0)
    input(JSONObject().put("type", "reset").put("slot", 1))
  }

  override fun close() {
    if (window.callback === callback) window.callback = previous
    active = false
  }

  companion object {
    private val axisNames = listOf("lx", "ly", "rx", "ry")
    // W3C standard mapping: face buttons, shoulders, Back/Start, sticks, then directional pad.
    private val buttons = listOf(
      KeyEvent.KEYCODE_BUTTON_A, KeyEvent.KEYCODE_BUTTON_B, KeyEvent.KEYCODE_BUTTON_X, KeyEvent.KEYCODE_BUTTON_Y,
      KeyEvent.KEYCODE_BUTTON_L1, KeyEvent.KEYCODE_BUTTON_R1, KeyEvent.KEYCODE_BUTTON_L2, KeyEvent.KEYCODE_BUTTON_R2,
      KeyEvent.KEYCODE_BUTTON_SELECT, KeyEvent.KEYCODE_BUTTON_START, KeyEvent.KEYCODE_BUTTON_THUMBL, KeyEvent.KEYCODE_BUTTON_THUMBR,
      KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
    ).withIndex().associate { it.value to it.index }
  }
}
