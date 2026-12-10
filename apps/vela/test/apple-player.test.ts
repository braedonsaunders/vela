import { expect, test } from 'bun:test';
import plugin from '../plugins/apple-player.js';

const { setApplePlayerPodfileProperties, setTvReactCoreSource } = plugin as typeof plugin & {
  setApplePlayerPodfileProperties(properties: Record<string, string>, tv: boolean): void;
  setTvReactCoreSource(contents: string, tv: boolean): string;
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

test('the tvOS Podfile overrides inherited Core settings exactly once, below any prepended lines', () => {
  const gamma = "ENV['RNS_GAMMA_ENABLED'] ||= '1'\n\n";
  const defaults = "ENV['RCT_USE_PREBUILT_RNCORE'] ||= podfile_properties['ios.buildReactNativeFromSource'] == 'true' ? '0' : '1'\n";
  const template = gamma + defaults;
  const tvos = setTvReactCoreSource(template, true);

  expect(tvos).toStartWith(gamma + "ENV['RCT_USE_PREBUILT_RNCORE'] = '0'");
  expect(tvos).toEndWith(defaults);
  expect(setTvReactCoreSource(tvos, true)).toBe(tvos);
  expect(setTvReactCoreSource(tvos, false)).toBe(template);
  expect(() => setTvReactCoreSource(gamma, true)).toThrow('Expo Podfile has no React Core default');
});
