import { AppRegistry } from 'react-native';
import './src/polyfills';
import { App, markBundleReady } from './src/App';
import { config } from './src/config';
import { name } from './app.json';

if (config.guideDiagnostics) markBundleReady();
AppRegistry.registerComponent(name, () => App);
