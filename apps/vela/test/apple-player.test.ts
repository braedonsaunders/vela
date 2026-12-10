import { expect, test } from 'bun:test';
import plugin from '../plugins/apple-player.js';

const { applePlayerPodfile } = plugin as typeof plugin & {
  applePlayerPodfile(contents: string, tv: boolean): string;
};

test('tvOS prebuild compiles the patched React Core before the template can opt into prebuilt Core', () => {
  const template = "ENV['RCT_USE_PREBUILT_RNCORE'] ||= '1'\nplatform :tvos\n";
  const generated = applePlayerPodfile(template, true);
  expect(generated).toStartWith("ENV['RCT_USE_PREBUILT_RNCORE'] = '0'");
  expect(generated).toContain(template);
  expect(applePlayerPodfile(generated, true)).toBe(generated);
  expect(applePlayerPodfile(generated, false)).toBe(applePlayerPodfile(template, false));
  expect(applePlayerPodfile(template.replace(':tvos', ':ios'), false)).toStartWith(
    "ENV['RCT_USE_PREBUILT_RNCORE'] ||= '1'",
  );
});
