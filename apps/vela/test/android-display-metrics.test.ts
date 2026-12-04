import { expect, test } from 'bun:test';
const { patchDisplayMetrics } = require('../plugins/android-display-metrics.js') as { patchDisplayMetrics(source: string): string };

test('refreshes the activity metrics on creation and on configuration changes', () => {
  const source = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}`;
  const result = patchDisplayMetrics(source);
  expect(result).toContain('super.onCreate(null)\n    com.facebook.react.uimanager.DisplayMetricsHolder.initDisplayMetrics(this)');
  expect(result).toContain('super.onConfigurationChanged(newConfig)\n    com.facebook.react.uimanager.DisplayMetricsHolder.initDisplayMetrics(this)');
  expect(patchDisplayMetrics(result)).toBe(result);
});

test('the activity publishes the keyboard frame for older and newer Android windows', () => {
  const source = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}`;
  const result = patchDisplayMetrics(source);
  expect(result).toContain('addOnGlobalLayoutListener(velaKeyboardLayout)');
  expect(result).toContain('removeOnGlobalLayoutListener(velaKeyboardLayout)');
  expect(result).toContain('getWindowVisibleDisplayFrame(velaVisibleFrame)');
  expect(result).toContain('insets.getInsets(ime).bottom');
  expect(result).toContain('context.emitDeviceEvent("velaKeyboardFrame", payload)');
});
