const { createRequire } = require('node:module');
const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const kepler = require.resolve('@amazon-devices/react-native-kepler/package.json');

const local = (...parts) => path.resolve(__dirname, ...parts);
const root = local('../..');
const resolveProtocol = createRequire(local('../../packages/protocol/package.json')).resolve;
const defaults = getDefaultConfig(__dirname);
const aliases = new Map(Object.entries({
  'expo-router': './src/router',
  'expo-blur': './src/presentation',
  'expo-image': './src/presentation',
  'expo-font': './src/fonts',
  'expo-linear-gradient': './src/gradient',
  'expo-asset': './src/presentation',
  'expo': './src/optional',
  'expo/fetch': './src/fetch',
  'expo-modules-core': './src/optional',
  'expo-constants': './src/optional',
  '@vela/core': '../../packages/core/src/index.ts',
  '@vela/core/react': '../../packages/core/src/react.ts',
  '@vela/skin': '../../packages/skin/src/index.ts',
  '@vela/fold': '../../modules/vela-fold/src/index.web.ts',
  '@vela/top-shelf': '../../modules/vela-top-shelf/src/index.web.ts',
  '@vela/collection-native': './src/collection',
  '@vela/controls-native': './src/controls',
  '@vela/guide-native': './src/guide',
  '@vela/search-native': './src/optional',
  '@vela/vega-shaka': './dist/shaka/runtime.js',
  '@vela/player': '../../modules/vela-player/src/vega/index.ts',
  '@vela/player-api': '../../packages/player-api/src/index.ts',
  '@vela/player/src/audio': '../../modules/vela-player/src/audio.ts',
  '@vela/player/src/audio-native': './src/optional',
}));
const systemPackages = new Map(Object.entries({
  'react-native': 'react-native-kepler',
  'react-native-svg': 'react-native-svg',
  'react-native-reanimated': 'react-native-reanimated',
  'react-native-worklets': 'react-native-worklets',
  'react-native-screens': 'react-native-screens',
  'react-native-safe-area-context': 'react-native-safe-area-context',
  '@react-native-masked-view/masked-view': 'react-native-masked-view__masked-view',
  '@react-navigation/native': 'react-navigation__native',
  '@react-navigation/native-stack': 'react-navigation__native-stack',
  'expo-crypto': 'expo-crypto',
}));
const sharedFiles = new Map([
  [local('../vela/src/launch'), './src/launch'],
  [local('../vela/src/document-viewport'), './src/document-viewport'],
  [local('../../packages/skin/src/background-paint'), './src/gradient'],
  [local('../vela/src/data/platform'), './src/platform'],
  [local('../vela/src/data/preferences'), './src/storage'],
  [local('../vela/src/data/config'), './src/config'],
  [local('../vela/src/media/audio-engine'), './src/unsupported-audio'],
]);
const fromHost = local('index.js');

module.exports = mergeConfig(defaults, {
  watchFolders: [local('../vela'), local('../../packages'), local('../../modules')],
  transformer: { babelTransformerPath: local('svg-transformer.js') },
  resolver: {
    assetExts: [...defaults.resolver.assetExts.filter(ext => ext !== 'svg'), 'woff', 'woff2'],
    sourceExts: [...defaults.resolver.sourceExts, 'svg'],
    nodeModulesPaths: [local('node_modules')],
    resolveRequest(context, name, platform) {
      if (name === '@vela/protocol' || name.startsWith('@vela/protocol/')) {
        return context.resolveRequest(context, resolveProtocol(name), platform);
      }
      const requested = name.startsWith('.') && path.resolve(path.dirname(context.originModulePath), name);
      const shared = requested === local('../../modules/vela-list/src') ? './src/collection' :
        requested && sharedFiles.get(requested);
      if (shared || aliases.has(name)) return context.resolveRequest(context, local(shared || aliases.get(name)), platform);
      if (name.startsWith('@vela/skin/src/')) return context.resolveRequest(context, path.join(root, 'packages/skin', name.slice('@vela/skin/'.length)), platform);
      if (name.startsWith('react-native/Libraries/') || name.startsWith('react-native/src/')) {
        const source = path.join(path.dirname(kepler), name.slice('react-native/'.length));
        return context.resolveRequest(context, source, platform);
      }
      if (name === 'react-native' && [local('../vela') + path.sep, local('../../packages/skin') + path.sep].some(
        prefix => context.originModulePath.startsWith(prefix))) {
        return context.resolveRequest(context, local('src/native.js'), platform);
      }
      if (systemPackages.has(name)) return context.resolveRequest({ ...context, originModulePath: fromHost }, `@amazon-devices/${systemPackages.get(name)}`, platform);
      if (name === 'react' || name.startsWith('react/')) return context.resolveRequest({ ...context, originModulePath: fromHost }, name, platform);
      return context.resolveRequest(context, name, platform);
    },
  },
});
