import { expect, jest, mock, test } from 'bun:test';
import { createRequire } from 'node:module';

const Platform = { OS: 'ios', isTV: true };
const changes = new Set<(state: string) => void>();
function change(state: string) {
  AppState.currentState = state;
  changes.forEach(listener => listener(state));
}
const AppState = {
  currentState: 'active',
  addEventListener(type: string, listener: (state: string) => void) {
    expect(type).toBe('change');
    changes.add(listener);
    return { remove: () => changes.delete(listener) };
  },
};
// Use the shared exports without loading the native runtime in Bun.
mock.module('react-native', () => ({
  ...require('react-native-web'),
  Platform, AppState, DeviceEventEmitter: { addListener() {} }, TVEventHandler: { addListener() {} },
}));
mock.module('../../src/render-tier', () => ({ screenArtWidth() {} }));
mock.module('../../../../modules/vela-player/src/vega/index', () => ({ VelaPlayer: {} }));
mock.module('expo-crypto', () => ({ getRandomValues() {} }));
mock.module('expo-constants', () => ({ default: {} }));
mock.module('expo-modules-core', () => ({ requireNativeViewManager() {}, requireOptionalNativeModule: () => null }));
mock.module('@vela/player', () => ({
  canEmbed() {}, canLaunchPluginApp() {}, onPlayerFocusMove() {}, playerPressClaims: {}, PlayerPressScope: {}, PlayerMenuFrame: undefined,
  remoteTraceClock() {}, requestPlayerFocus() {}, traceRemote() {}, VelaPlayer: {}, velaDownloads: {},
  reportsPlayerFocusMoves: () => false, reportsPlayerPressFocus: () => Platform.OS === 'ios',
  onPlayerPressFact: () => () => {},
}));
mock.module('../../src/data/preferences', () => ({ preferences: { get() {} } }));
mock.module('../../src/data/config', () => ({ config: {}, DEVELOPMENT_SERVER: '' }));
mock.module('../../src/data/secrets', () => ({ secrets: {} }));
mock.module('../../../vela-vega/src/config', () => ({ config: {}, DEVELOPMENT_SERVER: '' }));
mock.module('../../../vela-vega/src/storage', () => ({ secrets: {} }));
const { playerRemote } = await import('@vela/skin/src/widgets/player/player-focus');

for (const host of ['tvOS', 'Android TV', 'Fire OS', 'Vega', 'iPhone', 'Android phone']) {
  test(host + ' subscribes to departures only while attached on TV', () => {
    change('active');
    Platform.OS = host === 'tvOS' || host === 'iPhone' ? 'ios' : 'android';
    Platform.isTV = host !== 'iPhone' && host !== 'Android phone';
    const path = require.resolve(host === 'Vega' ? '../../../vela-vega/src/platform' : '../../src/data/platform');
    delete require.cache[path];
    require(path);
    const remote = playerRemote('player', () => {});
    const background = mock(() => {});
    remote.onBackground(background);
    const detach = remote.attach();
    try {
      expect(changes.size).toBe(Platform.isTV ? 1 : 0);
      change('active');
      expect(background).not.toHaveBeenCalled();
      change('inactive');
      change('background');
      expect(background).toHaveBeenCalledTimes(Platform.isTV ? 2 : 0);
    } finally {
      detach();
    }
    expect(changes.size).toBe(0);
  });
}

type Input = (event: { eventType: string; eventKeyAction: number }) => void;
let hook: Input, shared: Input;
let cleanup: () => void;
mock.module('@amazon-devices/react-native-kepler', () => ({
  AppState, useTVEventHandler(handler: Input) { hook = handler; },
  TVEventHandler: class {
    enable(_: unknown, handler: (component: null, event: Parameters<Input>[0]) => void) {
      shared = event => handler(null, event);
    }
    disable() {}
  },
}));
const requireFromVega = createRequire(require.resolve('../../../vela-vega/src/native'));
mock.module(requireFromVega.resolve('react'), () => ({
  useRef: (current: unknown) => ({ current }), useCallback: (fn: Input) => fn,
  useEffect(run: () => () => void) { cleanup = run(); },
}));

test('Vega drops pending holds in both native input paths on background', () => {
  change('active');
  jest.useFakeTimers();
  const native = require('../../../vela-vega/src/native');
  const events: string[] = [];
  const record: Input = event => events.push(event.eventType);
  native.useTVEventHandler(record);
  const subscription = native.TVEventHandler.addListener(record);
  try {
    hook({ eventType: 'right', eventKeyAction: 0 });
    shared({ eventType: 'left', eventKeyAction: 0 });
    jest.advanceTimersByTime(300);
    change('background');
    hook({ eventType: 'right', eventKeyAction: 0 });
    jest.advanceTimersByTime(500);
    expect(events).toEqual([]);
    change('active');
    hook({ eventType: 'right', eventKeyAction: 1 });
    shared({ eventType: 'left', eventKeyAction: 1 });
    expect(events).toEqual([]);
    hook({ eventType: 'right', eventKeyAction: 0 });
    jest.advanceTimersByTime(320);
    expect(events).toEqual(['longRight']);
    change('inactive');
    change('active');
    hook({ eventType: 'right', eventKeyAction: 0 });
    jest.advanceTimersByTime(320);
    hook({ eventType: 'right', eventKeyAction: 1 });
    expect(events).toEqual(['longRight']);

    shared({ eventType: 'left', eventKeyAction: 0 });
    change('inactive');
    shared({ eventType: 'left', eventKeyAction: 1 });
    change('active');
    shared({ eventType: 'left', eventKeyAction: 0 });
    jest.advanceTimersByTime(320);
    expect(events).toEqual(['longRight', 'longLeft']);
  } finally {
    cleanup();
    subscription.remove();
    jest.useRealTimers();
  }
  expect(changes.size).toBe(0);
});
