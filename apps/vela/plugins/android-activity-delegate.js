const { withMainActivity } = require('expo/config-plugins');

// Expo SDK 58 generates the pre-0.89 delegate constructor. Fabric is always enabled in 0.89.
function updateActivityDelegate(contents) {
  return contents
    .replace(/^import com\.facebook\.react\.defaults\.DefaultNewArchitectureEntryPoint\.fabricEnabled\r?\n/m, '')
    .replace(/(DefaultReactActivityDelegate\(\s*this,\s*mainComponentName),\s*fabricEnabled(?=\s*\))/g, '$1')
    .replace(/ We use \[DefaultReactActivityDelegate\]\r?\n *\* which allows you to enable New Architecture with a single boolean flags \[fabricEnabled\]/, '');
}

module.exports = function withAndroidActivityDelegate(config) {
  return withMainActivity(config, mod => {
    mod.modResults.contents = updateActivityDelegate(mod.modResults.contents);
    return mod;
  });
};
module.exports.updateActivityDelegate = updateActivityDelegate;
