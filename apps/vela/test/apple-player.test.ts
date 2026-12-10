import { expect, test } from 'bun:test';
import plugin from '../plugins/apple-player.js';

const { setApplePlayerPodfileProperties } = plugin as typeof plugin & {
  setApplePlayerPodfileProperties(properties: Record<string, string>, tv: boolean): void;
};

test('repeated Apple prebuilds select React Core source for tvOS and restore the iOS default', () => {
  const properties = { 'expo.jsEngine': 'hermes' };
  const ios = {
    ...properties,
    'ios.deploymentTarget': '18.0',
    EXPO_USE_PRECOMPILED_MODULES: 'false',
  };
  const tvos = { ...ios, 'ios.buildReactNativeFromSource': 'true' };
  for (const [tv, expected] of [[true, tvos], [true, tvos], [false, ios], [false, ios], [true, tvos]] as const) {
    setApplePlayerPodfileProperties(properties, tv);
    expect(properties).toEqual(expected);
  }
});
