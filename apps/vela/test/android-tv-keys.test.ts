import { expect, test } from 'bun:test';
const withAndroidTVKeys = require('../plugins/android-tv-keys.js') as (config: object) => {
  mods: { android: { mainActivity(config: object): Promise<{ modResults: { contents: string } }> } };
};

async function mainActivity(): Promise<string> {
  const config = withAndroidTVKeys({ name: 'vela', slug: 'vela' });
  const result = await config.mods.android.mainActivity({
    ...config,
    modResults: { language: 'kt', contents: 'class MainActivity : ReactActivity() {\n  override fun onCreate(state: Bundle?) {\n    super.onCreate(null)\n  }\n}\n' },
    modRequest: { platform: 'android', modName: 'mainActivity', projectRoot: '.', platformProjectRoot: '.', introspect: false },
    modRawConfig: config,
  });
  return result.modResults.contents;
}

const body = (source: string, name: string) => {
  const start = source.indexOf(`private fun ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('\n  private ', start + 1);
  return source.slice(start, end < 0 ? undefined : end);
};

test('an intent grid resolves Left and Right against its own layout direction for reservation, steps and exit', async () => {
  const source = await mainActivity();
  expect(source.split('{').length).toBe(source.split('}').length);
  const step = body(source, 'velaGridStep');
  expect(step).toContain('"left" -> if (velaGridRtl(grid)) "forward" else "backward"');
  expect(step).toContain('"right" -> if (velaGridRtl(grid)) "backward" else "forward"');
  expect(body(source, 'velaGridRtl')).toContain('grid.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL');
  // Reservation: the grid's rows step forward and back, never by the physical key.
  const reserve = body(source, 'isVelaIntentKey');
  expect(reserve).toContain('when (velaGridStep(grid, type))');
  expect(reserve).toContain('"forward" -> index + 1 < total && (index + 1) % columns != 0');
  expect(reserve).toContain('"backward" -> index % columns > 0');
  // Exit: the forward step from a row's end in either direction; a right-to-left grid is not refused.
  const exit = body(source, 'isVelaIntentEnd');
  expect(exit).toContain('velaGridStep(grid, type) != "forward") return false');
  expect(exit).not.toContain('LAYOUT_DIRECTION_RTL');
  // The host reserves the edge on repeats too, and forwards the press facts to the shared rule.
  const reported = source.slice(source.indexOf('if (gridIntent && grid != null && velaGridRtl(grid)'), source.indexOf('putBoolean("gridRtl", true)') + 30);
  expect(reported).toContain('?.startsWith("vela-grid-intent:") == true');
  // A rail still reserves Left and Right by the key, so it never reports the grid's direction.
  const rail = body(source, 'isVelaIntentKey');
  expect(rail.slice(rail.indexOf('vela-rail-position'), rail.indexOf('vela-grid-intent'))).toContain('"left" -> index > 0');
  expect(source).toContain('if (gridEnd) putBoolean("gridExit", true)');
  const facts = body(source, 'velaDirectionFact');
  expect(facts).toContain('val key = event.deviceId to event.keyCode');
  expect(facts).toContain('VelaDirectionPress(++velaDirectionPressId, origin)');
  expect(facts).toContain('event.isCanceled -> "cancelled"');
  expect(facts).toContain('down -> "repeat"');
  expect(facts).toContain('else -> "ended"');
  expect(source).toContain('if (gridHeld || gridIntent || gridEnd) return true');
});

test('native collection focus uses the platform key path for directions, select and Menu', async () => {
  const source = await mainActivity();
  const routing = source.slice(source.indexOf('override fun dispatchKeyEvent('));
  const collection = routing.indexOf('"vela-native-collection-card"');
  const globalRelay = routing.indexOf('emitDeviceEvent("velaAndroidTVKey"');
  expect(collection).toBeGreaterThan(0);
  expect(globalRelay).toBeGreaterThan(collection);
  const bypass = routing.slice(collection, routing.indexOf('if (!isVelaTelevision())', collection));
  expect(bypass).toContain('"up"');
  expect(bypass).toContain('"select"');
  expect(bypass).toContain('"discMenu"');
  expect(bypass).toContain('return super.dispatchKeyEvent(event)');
  expect(bypass).not.toContain('"playPause"');
});

test('the native guide and collections refresh preview activity without forwarding navigation', async () => {
  const source = await mainActivity();
  const activity = body(source, 'noteVelaNativeRemoteActivity');
  expect(activity).toContain('ACTION_UP');
  expect(activity).toContain('ACTION_DOWN && event.repeatCount == 0');
  expect(activity).toContain('emitDeviceEvent("velaAndroidTVActivity", null)');
  expect(activity).not.toContain('velaAndroidTVKey');
  const guide = source.slice(source.indexOf('val owned = velaGuidePresses'), source.indexOf('if (type in listOf'));
  const collection = source.slice(source.indexOf('"vela-native-collection-card"'), source.indexOf('if (!isVelaTelevision())'));
  expect(guide).toContain('noteVelaNativeRemoteActivity(event)');
  expect(collection).toContain('noteVelaNativeRemoteActivity(event)');
  // Back is noted before a guide or a held press can take it.
  const back = source.slice(source.indexOf('if (velaDispatchHomeScroll(event)) return true'), source.indexOf('val listSelect'));
  expect(back.indexOf('if (isVelaTelevision()) noteVelaNativeRemoteActivity(event)')).toBeGreaterThan(-1);
  expect(back.indexOf('noteVelaNativeRemoteActivity(event)')).toBeLessThan(back.indexOf('handleGuideBack(event)'));
});

test('a press swallowed by a focus guide enters the guide, but a scroll or an editor keeps its press', async () => {
  const source = await mainActivity();
  const tail = source.slice(source.lastIndexOf('velaArmFocusMove(focused, type)'));
  const native = tail.indexOf('val handled = super.dispatchKeyEvent(event)');
  const kept = tail.indexOf('return handled');
  const entered = tail.indexOf('WindowFocus.enter(focused, direction, reached) || handled');
  // A named destination Android passed over comes first.
  expect(tail.indexOf('WindowFocus.follow(focused, direction)')).toBeGreaterThan(native);
  expect(tail.indexOf('WindowFocus.follow(focused, direction)')).toBeLessThan(entered);
  expect(native).toBeGreaterThan(-1);
  expect(kept).toBeGreaterThan(native);
  expect(entered).toBeGreaterThan(kept);
  expect(tail.slice(native, entered)).toContain('if (focused is android.widget.EditText) return handled');
  // Inside a scroll only a guide the press could reach is entered, looked up before the scroll moves.
  expect(tail.indexOf('velaReachedInScroll(scroll, focused, direction)')).toBeLessThan(native);
  expect(tail.slice(native, entered)).toContain('if (scroll != null && reached == null) return handled');
});

test('no press trusts a focus guide that only says it took focus', async () => {
  const source = await mainActivity();
  expect(body(source, 'velaAdvanceHomeScroll')).toContain('WindowFocus.move(focus, next');
  expect(body(source, 'velaReplayHeld')).toContain('WindowFocus.move(focused, next');
});

test('a text that turns focusable for an instant is never offered to the window on a TV', async () => {
  const source = await mainActivity();
  expect(source).toContain('if (view !is com.facebook.react.uimanager.ReactCompoundView) super.focusableViewAvailable(view)');
  const content = source.slice(source.indexOf('override fun setContentView('));
  expect(content).toContain('!isVelaTelevision()) return super.setContentView(view)');
  expect(content).toContain('super.setContentView(VelaRootFrame(this)');
});
