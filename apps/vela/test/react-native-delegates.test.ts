import { expect, test } from 'bun:test';
import plugin from '../plugins/react-native-delegates.js';

test('the Expo activity wraps the two-argument React Native delegate', () => {
  const template = [
    'import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled',
    'import com.facebook.react.defaults.DefaultReactActivityDelegate',
    'return ReactActivityDelegateWrapper(',
    '    this, BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,',
    '    object : DefaultReactActivityDelegate(',
    '        this,',
    '        mainComponentName,',
    '        fabricEnabled',
    '    ){})',
  ].join('\n');
  const updated = plugin.updateActivityDelegate(template);

  expect(updated).toBe([
    'import com.facebook.react.defaults.DefaultReactActivityDelegate',
    'return ReactActivityDelegateWrapper(',
    '    this, BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,',
    '    object : DefaultReactActivityDelegate(',
    '        this,',
    '        mainComponentName',
    '    ){})',
  ].join('\n'));
  expect(plugin.updateActivityDelegate(updated)).toBe(updated);
});

test('the Expo factory keeps the bundle URL override on Apple hosts', () => {
  const bundle = [
    '  override func bundleURL() -> URL? {',
    '    Bundle.main.url(forResource: "main", withExtension: "jsbundle")',
    '  }',
  ].join('\n');
  const template = [
    'class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {',
    '  override func sourceURL(for bridge: RCTBridge) -> URL? {',
    '    bridge.bundleURL ?? bundleURL()',
    '  }',
    '',
    bundle,
    '}',
  ].join('\n');
  const updated = plugin.updateAppDelegate(template);

  expect(updated).toBe(`class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {\n${bundle}\n}`);
  expect(plugin.updateAppDelegate(updated)).toBe(updated);
});
