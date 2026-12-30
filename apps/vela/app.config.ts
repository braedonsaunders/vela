// The web build is served at /vela (docs/distribution.md), so the web export sets
// VELA_WEB_BASE=/vela. Native builds must not get a base URL: export:embed would copy assets
// into Vela.app/vela/, which on a case-insensitive volume collides with the Vela executable.
import type { ConfigContext, ExpoConfig } from 'expo/config';

import { playVersionCode } from './plugins/play-version.js';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  // TV builds carry the TV version code everywhere (Play bundle and GitHub APK alike), so a TV that
  // installed from Play can still take a newer sideloaded TV APK and the other way round.
  ...((process.env.VELA_PLAY_BUNDLE === '1' || process.env.EXPO_TV === '1') && {
    android: {
      ...config.android,
      versionCode: playVersionCode(config.android?.versionCode, process.env.EXPO_TV === '1'),
    },
  }),
  plugins: [...(config.plugins ?? []), './plugins/android-updates'],
  experiments: { ...config.experiments, ...(process.env.VELA_WEB_BASE ? { baseUrl: process.env.VELA_WEB_BASE } : {}) },
});
