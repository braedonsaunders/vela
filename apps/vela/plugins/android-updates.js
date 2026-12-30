const { withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');
const { androidUpdateBaseForBuild, androidUpdateBaseMetadata } = require('../../../packages/core/src/android-update-base.js');

const permission = 'android.permission.REQUEST_INSTALL_PACKAGES';
const metadataName = 'app.ether.vela.UPDATE_PUBLIC_KEYS';

module.exports = function withAndroidUpdates(config) {
  const apk = process.env.VELA_ANDROID_DISTRIBUTION === 'apk' && process.env.VELA_PLAY_BUNDLE !== '1';
  if (apk) {
    config = withAppBuildGradle(config, mod => {
      if (mod.modResults.language !== 'groovy') throw new Error('Expected Groovy app build.gradle for the APK build');
      mod.modResults.contents += `
gradle.taskGraph.whenReady { graph ->
  if (graph.allTasks.any { it.project == project && it.name in [
    'bundleRelease', 'packageReleaseBundle', 'signReleaseBundle',
    'bundleDebug', 'packageDebugBundle', 'signDebugBundle'
  ] }) {
    throw new GradleException('Run a clean AAB prebuild before bundling Vela')
  }
}
`;
      return mod;
    });
  }
  return withAndroidManifest(config, mod => {
    const manifest = mod.modResults.manifest;
    const application = manifest.application[0];
    manifest['uses-permission'] = (manifest['uses-permission'] ?? []).filter(entry => entry.$['android:name'] !== permission);
    application['meta-data'] = (application['meta-data'] ?? []).filter(entry =>
      ![metadataName, androidUpdateBaseMetadata].includes(entry.$['android:name']));
    if (apk) {
      // Provided by release configuration as raw 32-byte Ed25519 public pins, comma-separated
      // during rotation. The manifest is the compiled-in trust store for the native module.
      const keys = process.env.VELA_ANDROID_UPDATE_PUBLIC_KEYS?.split(',') ?? [];
      if (!keys.length || keys.some(key => !/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, 'base64').toString('base64') !== key)) {
        throw new Error('APK updates require VELA_ANDROID_UPDATE_PUBLIC_KEYS from production release configuration');
      }
      manifest['uses-permission'].push({ $: { 'android:name': permission } });
      // Prefix the value so Android's resource compiler always treats it as a string.
      application['meta-data'].push(
        { $: { 'android:name': metadataName, 'android:value': 'ed25519:' + keys.join(',') } },
        { $: { 'android:name': androidUpdateBaseMetadata, 'android:value': androidUpdateBaseForBuild(process.env) } },
      );
    }
    return mod;
  });
};
