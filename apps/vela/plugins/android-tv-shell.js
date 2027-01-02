// Leanback uses a landscape banner. Match the native launch window to the JS splash.
const fs = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidColors, withAndroidManifest, withAndroidStyles, withDangerousMod, withMainActivity } = require('expo/config-plugins');

const banner = 'vela_tv_banner';
const tile = 'vela_tv_tile';
const background = 'splashscreen_background';

function patchHandsetBars(source) {
  const marker = '    // Vela handset system bars';
  if (source.includes(marker)) return source;
  const onCreate = /^( +)super\.onCreate\([^\n]*\)$/m;
  if (!onCreate.test(source)) throw new Error('System bar styling needs the Expo MainActivity template');
  return source.replace(onCreate, line => `${line}
${marker}
    androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)
    window.navigationBarColor = android.graphics.Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = false`);
}

module.exports = function withAndroidTVShell(config) {
  const tv = process.env.EXPO_TV === '1';
  if (process.env.VELA_PLAY_BUNDLE === '1') {
    config = withAndroidManifest(config, mod => {
      const manifest = mod.modResults.manifest;
      const features = {
        'android.software.leanback': tv,
        'android.hardware.touchscreen': !tv,
      };
      manifest['uses-feature'] = [
        ...(manifest['uses-feature'] ?? []).filter(feature => !Object.hasOwn(features, feature.$['android:name'])),
        ...Object.entries(features).map(([name, required]) => ({
          $: { 'android:name': name, 'android:required': String(required) },
        })),
      ];
      return mod;
    });
  }
  if (!tv) return withMainActivity(config, mod => {
    if (mod.modResults.language !== 'kt') throw new Error('System bar styling requires Kotlin MainActivity');
    mod.modResults.contents = patchHandsetBars(mod.modResults.contents);
    return mod;
  });
  const color = config.android?.backgroundColor ?? config.backgroundColor ?? '#090b0e';

  config = withDangerousMod(config, ['android', async mod => {
    const res = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res');
    const drawable = path.join(res, 'drawable-xhdpi');
    await fs.mkdir(drawable, { recursive: true });
    for (const [name, file] of [[banner, 'vela-tv-banner.png'], [`${tile}_wide`, 'vela-tv-tile.png']]) {
      await fs.copyFile(path.join(__dirname, 'assets', file), path.join(drawable, `${name}.png`));
    }
    for (const [values, target] of [['values', `@drawable/${tile}_wide`], ['values-v31', '@mipmap/ic_launcher']]) {
      await fs.mkdir(path.join(res, values), { recursive: true });
      await fs.writeFile(path.join(res, values, `${tile}.xml`),
        `<resources><item name="${tile}" type="drawable">${target}</item></resources>\n`);
    }
    return mod;
  }]);
  config = withAndroidManifest(config, mod => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults).$['android:banner'] = `@drawable/${banner}`;
    // Fire TV's home takes the launched activity's icon for an app that did not come from Amazon's store, and
    // shows a square one between grey bars. Fire OS is Android 11 or older; Google TV puts the same icon in a
    // circle, where the wide picture is too small, so Android 12 and newer keep the app's own icon.
    AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults).$['android:icon'] = `@drawable/${tile}`;
    return mod;
  });
  config = withAndroidColors(config, mod => {
    mod.modResults = AndroidConfig.Colors.assignColorValue(mod.modResults, { name: background, value: color });
    return mod;
  });
  return withAndroidStyles(config, mod => {
    const splash = mod.modResults.resources.style.find(style => style.$.name === 'Theme.App.SplashScreen');
    if (!splash) throw new Error('Android TV requires Expo’s launch theme');
    for (const name of ['android:windowBackground', 'android:windowSplashScreenBackground']) {
      const items = splash.item ?? [];
      splash.item = [...items.filter(item => item.$.name !== name), { $: { name }, _: `@color/${background}` }];
    }
    return mod;
  });
};
module.exports.patchHandsetBars = patchHandsetBars;
