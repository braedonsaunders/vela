import { expect, test } from 'bun:test';
import plugin from '../plugins/android-activity-delegate.js';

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
